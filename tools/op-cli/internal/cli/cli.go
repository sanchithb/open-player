// Package cli is the small command framework of op-cli: a tree of commands built on the
// standard library flag package, with interspersed flags, uniform help and exit codes.
package cli

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
)

// Exit codes of op-cli (README "Exit codes").
const (
	ExitOK             = 0 // success
	ExitInvalid        = 1 // the input failed a check: lint findings, schema errors, unsupported SVG
	ExitUsage          = 2 // bad command line
	ExitOperational    = 3 // I/O error or a missing prerequisite
	ExitNotImplemented = 4 // the command is planned but not implemented in this build
)

// Env is the process environment a command runs in; tests substitute their own.
type Env struct {
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
	Getenv func(string) string
	Getwd  func() (string, error)
}

// StdEnv returns the environment of the current process.
func StdEnv() *Env {
	return &Env{Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr, Getenv: os.Getenv, Getwd: os.Getwd}
}

// Context is passed to a running command.
type Context struct {
	*Env
	Cmd  *Command
	Path string // e.g. "op-cli icons build"
}

// Command is a node of the command tree. A command either has subcommands or a Run func.
type Command struct {
	Name    string
	Summary string // one line, shown in the parent's command list
	Usage   string // arguments after the command path, e.g. "[flags] <dir>"
	Help    string // longer description shown by -h
	Run     func(ctx *Context, args []string) error
	Sub     []*Command
	// Planned marks a command of the Part IV op-cli table that is not implemented yet;
	// the text names the phase that delivers it. Running it exits with ExitNotImplemented.
	Planned string
	// RawArgs passes every argument to Run unparsed (used by pass-through commands).
	RawArgs bool
}

// ExitError carries an exit code; Err is printed to stderr unless it is nil.
type ExitError struct {
	Code int
	Err  error
}

func (e *ExitError) Error() string {
	if e.Err == nil {
		return fmt.Sprintf("exit status %d", e.Code)
	}
	return e.Err.Error()
}

func (e *ExitError) Unwrap() error { return e.Err }

// Errorf returns an ExitError with the given code and message.
func Errorf(code int, format string, args ...any) error {
	return &ExitError{Code: code, Err: fmt.Errorf(format, args...)}
}

// Exit returns an ExitError that prints nothing (the command already reported).
func Exit(code int) error { return &ExitError{Code: code} }

// ErrHelp is returned by ParseFlags when help was printed.
var ErrHelp = errors.New("help requested")

// Run dispatches args (without the program name) through the tree rooted at root and
// returns the process exit code.
func Run(root *Command, env *Env, args []string) int {
	cmd, path, rest := root, root.Name, args
	for len(cmd.Sub) > 0 {
		if len(rest) == 0 {
			printGroupHelp(env.Stderr, cmd, path)
			return ExitUsage
		}
		a := rest[0]
		if a == "-h" || a == "-help" || a == "--help" || a == "help" {
			target, tpath, ok := find(cmd, path, rest[1:])
			if !ok {
				fmt.Fprintf(env.Stderr, "%s: unknown command %q\n", path, strings.Join(rest[1:], " "))
				return ExitUsage
			}
			printHelp(env.Stdout, target, tpath)
			return ExitOK
		}
		next := child(cmd, a)
		if next == nil {
			fmt.Fprintf(env.Stderr, "%s: unknown command %q\n\n", path, a)
			printGroupHelp(env.Stderr, cmd, path)
			return ExitUsage
		}
		cmd, path, rest = next, path+" "+a, rest[1:]
	}
	if cmd.Planned != "" {
		fmt.Fprintf(env.Stderr, "%s is not implemented yet: planned for %s (plan.md Part IV, op-cli table).\n", path, cmd.Planned)
		return ExitNotImplemented
	}
	ctx := &Context{Env: env, Cmd: cmd, Path: path}
	err := cmd.Run(ctx, rest)
	return report(env, path, err)
}

func report(env *Env, path string, err error) int {
	if err == nil {
		return ExitOK
	}
	if errors.Is(err, ErrHelp) {
		return ExitOK
	}
	var ee *ExitError
	if errors.As(err, &ee) {
		if ee.Err != nil {
			fmt.Fprintf(env.Stderr, "%s: %v\n", path, ee.Err)
		}
		return ee.Code
	}
	fmt.Fprintf(env.Stderr, "%s: %v\n", path, err)
	return ExitOperational
}

func child(cmd *Command, name string) *Command {
	for _, c := range cmd.Sub {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func find(cmd *Command, path string, names []string) (*Command, string, bool) {
	for _, n := range names {
		c := child(cmd, n)
		if c == nil {
			return nil, "", false
		}
		cmd, path = c, path+" "+n
	}
	return cmd, path, true
}

func printGroupHelp(w io.Writer, cmd *Command, path string) {
	if cmd.Help != "" {
		fmt.Fprintf(w, "%s\n\n", strings.TrimSpace(cmd.Help))
	}
	fmt.Fprintf(w, "Usage: %s <command> [flags] [arguments]\n\nCommands:\n", path)
	subs := append([]*Command(nil), cmd.Sub...)
	sort.SliceStable(subs, func(i, j int) bool { return subs[i].Planned == "" && subs[j].Planned != "" })
	width := 0
	for _, c := range subs {
		width = max(width, len(c.Name))
	}
	for _, c := range subs {
		summary := c.Summary
		if c.Planned != "" {
			summary += " (planned: " + c.Planned + ")"
		}
		fmt.Fprintf(w, "  %-*s  %s\n", width, c.Name, summary)
	}
	fmt.Fprintf(w, "\nRun '%s help <command>' for details.\n", path)
}

func printHelp(w io.Writer, cmd *Command, path string) {
	if len(cmd.Sub) > 0 {
		printGroupHelp(w, cmd, path)
		return
	}
	fmt.Fprintf(w, "Usage: %s %s\n", path, cmd.Usage)
	if cmd.Summary != "" {
		fmt.Fprintf(w, "\n%s\n", cmd.Summary)
	}
	if cmd.Help != "" {
		fmt.Fprintf(w, "\n%s\n", strings.TrimRight(cmd.Help, "\n"))
	}
	if cmd.Planned != "" {
		fmt.Fprintf(w, "\nNot implemented yet: planned for %s.\n", cmd.Planned)
	}
}

// NewFlagSet returns a flag set for the running command; parse it with ParseFlags.
func (ctx *Context) NewFlagSet() *flag.FlagSet {
	fs := flag.NewFlagSet(ctx.Path, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	return fs
}

// ParseFlags parses args with flags allowed before, between and after positional
// arguments ("--" ends flag parsing). It handles -h/--help by printing the command help
// and the flag defaults to stdout (returning ErrHelp) and turns flag errors into usage
// errors.
func (ctx *Context) ParseFlags(fs *flag.FlagSet, args []string) ([]string, error) {
	for _, a := range args {
		if a == "--" {
			break
		}
		if a == "-h" || a == "-help" || a == "--help" {
			printHelp(ctx.Stdout, ctx.Cmd, ctx.Path)
			if hasFlags(fs) {
				fmt.Fprintln(ctx.Stdout, "\nFlags:")
				fs.SetOutput(ctx.Stdout)
				fs.PrintDefaults()
				fs.SetOutput(io.Discard)
			}
			return nil, ErrHelp
		}
	}
	var positional []string
	rest := args
	for {
		if err := fs.Parse(rest); err != nil {
			return nil, Errorf(ExitUsage, "%v (usage: %s %s)", err, ctx.Path, ctx.Cmd.Usage)
		}
		remaining := fs.Args()
		consumed := len(rest) - len(remaining)
		if consumed > 0 && rest[consumed-1] == "--" { // flag consumed the terminator
			positional = append(positional, remaining...)
			break
		}
		rest = remaining
		if len(rest) == 0 {
			break
		}
		positional = append(positional, rest[0])
		rest = rest[1:]
	}
	return positional, nil
}

func hasFlags(fs *flag.FlagSet) bool {
	n := 0
	fs.VisitAll(func(*flag.Flag) { n++ })
	return n > 0
}

// UsageErrorf reports a usage error of the running command.
func (ctx *Context) UsageErrorf(format string, args ...any) error {
	return Errorf(ExitUsage, "%s (usage: %s %s)", fmt.Sprintf(format, args...), ctx.Path, ctx.Cmd.Usage)
}
