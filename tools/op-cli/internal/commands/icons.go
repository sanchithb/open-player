package commands

import "openplayer.dev/tools/op-cli/internal/cli"

func iconsCommand() *cli.Command {
	return &cli.Command{
		Name:    "icons",
		Summary: "Icon sets (§S14.3)",
		Help:    "Icon sets (spec §S14.3): lint SVGs against the sanitising rules and build platform assets.",
		Sub:     []*cli.Command{iconsLintCommand(), iconsBuildCommand()},
	}
}
