package commands

import (
	"encoding/json"
	"fmt"
	"runtime"
	"runtime/debug"

	"openplayer.dev/tools/op-cli/internal/cli"
)

// BuildInfo is injected by package main (-ldflags "-X main.version=… -X main.commit=…").
type BuildInfo struct {
	Version string
	Commit  string
}

// VersionInfo is what `op-cli version` reports.
type VersionInfo struct {
	Version  string `json:"version"`
	Commit   string `json:"commit"`
	Go       string `json:"go"`
	Platform string `json:"platform"`
}

// Resolve fills missing fields from the build information recorded by the Go toolchain:
// the module version (go install …@v1.2.3) and the VCS revision (builds inside a git
// checkout). Without either, the version is "0.0.0-dev" and the commit "unknown".
func (b BuildInfo) Resolve() VersionInfo {
	v := VersionInfo{Version: b.Version, Commit: b.Commit, Go: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH}
	if bi, ok := debug.ReadBuildInfo(); ok {
		if v.Version == "" && bi.Main.Version != "" && bi.Main.Version != "(devel)" {
			v.Version = bi.Main.Version
		}
		if v.Commit == "" {
			rev, dirty := "", false
			for _, s := range bi.Settings {
				switch s.Key {
				case "vcs.revision":
					rev = s.Value
				case "vcs.modified":
					dirty = s.Value == "true"
				}
			}
			if rev != "" {
				if dirty {
					rev += "-dirty"
				}
				v.Commit = rev
			}
		}
	}
	if v.Version == "" {
		v.Version = "0.0.0-dev"
	}
	if v.Commit == "" {
		v.Commit = "unknown"
	}
	return v
}

func versionCommand(info BuildInfo) *cli.Command {
	return &cli.Command{
		Name:    "version",
		Summary: "Print the op-cli version, commit and Go version",
		Usage:   "[--json]",
		Run: func(ctx *cli.Context, args []string) error {
			fs := ctx.NewFlagSet()
			asJSON := fs.Bool("json", false, "print a JSON object {version, commit, go, platform}")
			pos, err := ctx.ParseFlags(fs, args)
			if err != nil {
				return err
			}
			if len(pos) > 0 {
				return ctx.UsageErrorf("unexpected argument %q", pos[0])
			}
			v := info.Resolve()
			if *asJSON {
				enc := json.NewEncoder(ctx.Stdout)
				enc.SetIndent("", "  ")
				return enc.Encode(v)
			}
			_, err = fmt.Fprintf(ctx.Stdout, "op-cli %s (commit %s, %s, %s)\n", v.Version, v.Commit, v.Go, v.Platform)
			return err
		},
	}
}
