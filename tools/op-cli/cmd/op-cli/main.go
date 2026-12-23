// Command op-cli is the OpenPlayer command-line tool (plan.md Part IV, "op-cli (tools)").
//
// Build with version information:
//
//	go build -ldflags "-X main.version=1.2.3 -X main.commit=$(git rev-parse HEAD)" ./cmd/op-cli
package main

import (
	"os"

	"openplayer.dev/tools/op-cli/internal/cli"
	"openplayer.dev/tools/op-cli/internal/commands"
)

// Set at link time with -ldflags "-X main.version=… -X main.commit=…". When empty, the
// version and VCS revision recorded by the Go toolchain are used instead.
var (
	version = ""
	commit  = ""
)

func main() {
	os.Exit(commands.Main(commands.BuildInfo{Version: version, Commit: commit}, os.Args[1:], cli.StdEnv()))
}
