package commands

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"openplayer.dev/tools/op-cli/internal/cli"
	"openplayer.dev/tools/op-cli/internal/svg"
)

func iconsLintCommand() *cli.Command {
	return &cli.Command{
		Name:    "lint",
		Summary: "Check SVG icons against the sanitising rules (§S14.3)",
		Usage:   "[--strict] [--json] <file.svg|dir>...",
		Help: `Applies the sanitising rules that packages apply to remote icons (§S14.3) to each file,
and to each *.svg file of each directory (not recursive):
  xml                 well-formed UTF-8 XML, root <svg>, no DTD/entities, no processing instructions
  size                at most 16384 bytes
  script              no <script>
  foreign-object      no <foreignObject>
  event-attribute     no on* attributes, and no animation that sets one
  external-reference  href/xlink:href only as "#id"; no <?xml-stylesheet?>, no CSS @import
  css-url             CSS url() only as url(#id); no image-set()/image()/cross-fade()/element(); no CSS escapes
  viewbox             the root has a viewBox with a positive width and height
--strict also requires the renderable subset of op-cli icons build (svg, g, path, rect, circle,
ellipse, polygon, polyline, title, desc; fills without gradients; no strokes; see README).

Exit codes: 0 no findings, 1 findings, 3 a file could not be read.`,
		Run: runIconsLint,
	}
}

type lintResult struct {
	File     string        `json:"file"`
	Findings []svg.Finding `json:"findings"`
}

func runIconsLint(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	strict := fs.Bool("strict", false, "also require the renderable subset of icons build")
	asJSON := fs.Bool("json", false, "print results as JSON")
	paths, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(paths) == 0 {
		return ctx.UsageErrorf("no files or directories given")
	}
	var files []string
	for _, p := range paths {
		st, err := os.Stat(p)
		if err != nil {
			return cli.Errorf(cli.ExitOperational, "%v", err)
		}
		if st.IsDir() {
			matches, _ := filepath.Glob(filepath.Join(p, "*.svg"))
			sort.Strings(matches)
			if len(matches) == 0 {
				return cli.Errorf(cli.ExitOperational, "%s contains no *.svg files", p)
			}
			files = append(files, matches...)
		} else {
			files = append(files, p)
		}
	}
	var results []lintResult
	total := 0
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			return cli.Errorf(cli.ExitOperational, "%v", err)
		}
		findings := svg.Lint(data)
		if len(findings) == 0 && *strict {
			if _, err := svg.ParseIcon(data); err != nil {
				findings = append(findings, svg.Finding{Rule: "renderable", Msg: err.Error()})
			}
		}
		total += len(findings)
		results = append(results, lintResult{File: filepath.ToSlash(f), Findings: findings})
	}
	if *asJSON {
		enc := json.NewEncoder(ctx.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(results); err != nil {
			return err
		}
	} else {
		for _, r := range results {
			for _, fd := range r.Findings {
				fmt.Fprintf(ctx.Stdout, "%s: %s\n", r.File, fd)
			}
		}
		mode := ""
		if *strict {
			mode = " (strict)"
		}
		fmt.Fprintf(ctx.Stderr, "%d %s checked%s, %d %s\n", len(files), plural(len(files), "file", "files"), mode, total, plural(total, "finding", "findings"))
	}
	if total > 0 {
		return cli.Exit(cli.ExitInvalid)
	}
	return nil
}

func splitList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
