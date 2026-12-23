package commands

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"openplayer.dev/tools/op-cli/internal/cli"
)

// RunnerRelPath is the conformance runner built by conformance/runner (G0.9).
const RunnerRelPath = "conformance/runner/dist/cli.js"

func conformanceCommand() *cli.Command {
	return &cli.Command{
		Name:    "conformance",
		Summary: "Run conformance vectors (§S19) through the TypeScript runner",
		Help:    "Conformance suite (spec §S19). op-cli passes the arguments to the TypeScript runner.",
		Sub: []*cli.Command{
			{
				Name:    "run",
				Summary: "Run vectors against a conformance agent (pass-through to the runner)",
				Usage:   "[runner arguments, e.g. --platform <p> --agent <url>]",
				Help: `Runs: node ` + RunnerRelPath + ` run <arguments>
The arguments after "conformance" are passed unchanged and the runner's exit code is returned.
The runner is found through $OP_CONFORMANCE_RUNNER (path to cli.js) or by searching
` + RunnerRelPath + ` upwards from the current directory. Node.js must be on PATH
($OP_NODE overrides the node executable). If the runner is not built yet (it is delivered
by G0.9: pnpm --filter @openplayer/conformance-runner build), op-cli exits with code 3.`,
				RawArgs: true,
				Run:     runConformance,
			},
		},
	}
}

func runConformance(ctx *cli.Context, args []string) error {
	if len(args) > 0 && (args[0] == "-h" || args[0] == "--help" || args[0] == "-help") {
		fmt.Fprintf(ctx.Stdout, "Usage: %s %s\n\n%s\n", ctx.Path, ctx.Cmd.Usage, ctx.Cmd.Help)
		return cli.ErrHelp
	}
	runner, err := findRunner(ctx)
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	node := ctx.Getenv("OP_NODE")
	if node == "" {
		node = "node"
	}
	nodePath, err := exec.LookPath(node)
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "Node.js not found (%s): install Node 22 or set OP_NODE", node)
	}
	cmd := exec.Command(nodePath, append([]string{runner, "run"}, args...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = ctx.Stdin, ctx.Stdout, ctx.Stderr
	if err := cmd.Run(); err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			return cli.Exit(ee.ExitCode())
		}
		return cli.Errorf(cli.ExitOperational, "run %s: %v", runner, err)
	}
	return nil
}

func findRunner(ctx *cli.Context) (string, error) {
	if p := ctx.Getenv("OP_CONFORMANCE_RUNNER"); p != "" {
		if _, err := os.Stat(p); err != nil {
			return "", fmt.Errorf("OP_CONFORMANCE_RUNNER=%s: %v", p, err)
		}
		return p, nil
	}
	wd, err := ctx.Getwd()
	if err != nil {
		return "", err
	}
	for dir := wd; ; dir = filepath.Dir(dir) {
		candidate := filepath.Join(dir, filepath.FromSlash(RunnerRelPath))
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
		if _, err := os.Stat(filepath.Join(dir, "conformance", "runner", "package.json")); err == nil {
			return "", fmt.Errorf("the conformance runner is not built (%s is missing below %s). It is delivered by G0.9; build it with: pnpm --filter @openplayer/conformance-runner build", RunnerRelPath, dir)
		}
		if filepath.Dir(dir) == dir {
			return "", fmt.Errorf("the conformance runner (%s) was not found above %s and $OP_CONFORMANCE_RUNNER is not set; it is built in G0.9", RunnerRelPath, wd)
		}
	}
}
