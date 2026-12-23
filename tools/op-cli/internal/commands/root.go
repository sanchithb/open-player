// Package commands wires every op-cli command into the command tree (plan.md Part IV,
// op-cli table). Implemented commands live next to their feature packages; commands of the
// table that later phases deliver are registered as planned stubs so the tree is complete.
package commands

import "openplayer.dev/tools/op-cli/internal/cli"

// Main runs op-cli with args (without the program name) and returns the exit code.
func Main(info BuildInfo, args []string, env *cli.Env) int {
	return cli.Run(Root(info), env, args)
}

// Root returns the command tree.
func Root(info BuildInfo) *cli.Command {
	return &cli.Command{
		Name: "op-cli",
		Help: "op-cli: OpenPlayer tooling for configuration, keys, icons, stream assets and conformance (plan.md Part IV).",
		Sub: []*cli.Command{
			versionCommand(info),
			configCommand(),
			keysCommand(),
			iconsCommand(),
			conformanceCommand(),
			{Name: "command", Summary: "Sign and send commands (§S12)", Sub: []*cli.Command{
				planned("sign", "Sign a command envelope (§S12.2)", "BE-2"),
				planned("send", "Send a command to command-svc (§S12)", "BE-2"),
			}},
			{Name: "overlay", Summary: "In-band overlay injection (§S7.5)", Sub: []*cli.Command{
				planned("inject", "Inject overlay events (--format dash|hls|id3|ts)", "BE-7"),
			}},
			{Name: "marker", Summary: "In-band marker injection (§S8.2)", Sub: []*cli.Command{
				planned("inject", "Inject timeline markers into a stream", "BE-7"),
			}},
			{Name: "thumbnails", Summary: "Scrubbing thumbnails (§S8.4)", Sub: []*cli.Command{
				planned("build", "Build thumbnails (--format sprite|bif|vtt|dash|hls)", "BE-7"),
			}},
			{Name: "fingerprint", Summary: "Covert fingerprint tools (§S7.11)", Sub: []*cli.Command{
				planned("detect", "Decode covert marks from a capture", "BE-4"),
			}},
			{Name: "streams", Summary: "Test-stream recipes (BE-7)", Sub: []*cli.Command{
				planned("build", "Build the BE-7 stream recipes", "BE-7"),
			}},
		},
	}
}

func planned(name, summary, phase string) *cli.Command {
	return &cli.Command{Name: name, Summary: summary, Usage: "[flags]", Planned: phase}
}
