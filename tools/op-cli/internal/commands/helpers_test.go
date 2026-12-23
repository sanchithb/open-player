package commands

import "os/exec"

func lookNode() (string, error) { return exec.LookPath("node") }
