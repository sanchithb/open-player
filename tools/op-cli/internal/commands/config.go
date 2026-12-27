package commands

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"openplayer.dev/tools/op-cli/internal/cli"
	"openplayer.dev/tools/op-cli/internal/configcheck"
	"openplayer.dev/tools/op-cli/internal/schemas"
)

func configCommand() *cli.Command {
	return &cli.Command{
		Name:    "config",
		Summary: "Configuration documents (§S4)",
		Help:    "Configuration documents (spec §S4): validation, signing and signature verification now; lint, migration and diff later.",
		Sub: []*cli.Command{
			{
				Name:    "validate",
				Summary: "Validate configuration documents against the config schema",
				Usage:   "[--schema <file|$id>] [--schemas <dir>] [--max-bytes <n>] [--json] <file>...",
				Help: `Checks each file the way packages load it (§S4.1): strict JSON (UTF-8 without a
byte-order mark, no comments, no trailing commas, no duplicate keys), a root object, at most
--max-bytes bytes (default 262144 = 256 KB), then JSON Schema 2020-12 validation against
` + schemas.ConfigID + ` with format assertions.

Schemas come from the copy compiled into op-cli, or from --schemas <dir> (for example the
repository's schemas/ folder while editing a schema). --schema selects another schema: a $id
from that set, or a schema file, which is added to the set (replacing a schema with the same
$id). A document whose "$schema" names a different schema is validated against the selected
one with a warning.

Exit codes: 0 all valid, 1 at least one document invalid, 3 a file or schema could not be read.`,
				Run: runConfigValidate,
			},
			configSignCommand(),
			configVerifyCommand(),
			planned("lint", "Lint a configuration (privacy, secrets, deprecated keys)", "BE-1"),
			planned("migrate", "Migrate a configuration to the current schema version (§S20)", "BE-1"),
			planned("diff", "Show the effective difference between two configurations", "BE-1"),
		},
	}
}

type fileResult struct {
	File   string              `json:"file"`
	Valid  bool                `json:"valid"`
	Error  string              `json:"error,omitempty"`
	Issues []configcheck.Issue `json:"issues,omitempty"`
}

func runConfigValidate(ctx *cli.Context, args []string) error {
	fs := ctx.NewFlagSet()
	schemaFlag := fs.String("schema", "", "schema $id or schema file (default "+schemas.ConfigID+")")
	schemasDir := fs.String("schemas", "", "load schemas from this folder instead of the embedded copy")
	maxBytes := fs.Int("max-bytes", configcheck.MaxConfigBytes, "maximum document size in bytes (0 = unlimited)")
	asJSON := fs.Bool("json", false, "print results as JSON")
	files, err := ctx.ParseFlags(fs, args)
	if err != nil {
		return err
	}
	if len(files) == 0 {
		return ctx.UsageErrorf("no files given")
	}
	sch, id, err := loadSchema(*schemaFlag, *schemasDir)
	if err != nil {
		return cli.Errorf(cli.ExitOperational, "%v", err)
	}
	results := make([]fileResult, 0, len(files))
	exit := cli.ExitOK
	for _, f := range files {
		r := validateFile(ctx, sch, id, f, *maxBytes)
		if r.Error != "" && strings.HasPrefix(r.Error, "read: ") {
			exit = cli.ExitOperational
		} else if !r.Valid && exit == cli.ExitOK {
			exit = cli.ExitInvalid
		}
		results = append(results, r)
	}
	if *asJSON {
		enc := json.NewEncoder(ctx.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(results); err != nil {
			return err
		}
	} else {
		for _, r := range results {
			switch {
			case r.Valid:
				fmt.Fprintf(ctx.Stdout, "%s: valid\n", r.File)
			case r.Error != "":
				fmt.Fprintf(ctx.Stdout, "%s: %s\n", r.File, r.Error)
			default:
				fmt.Fprintf(ctx.Stdout, "%s: invalid (%d %s)\n", r.File, len(r.Issues), plural(len(r.Issues), "error", "errors"))
				for _, is := range r.Issues {
					p := is.Pointer
					if p == "" {
						p = "(root)"
					}
					fmt.Fprintf(ctx.Stdout, "  %s: %s\n", p, is.Message)
				}
			}
		}
	}
	if exit != cli.ExitOK {
		return cli.Exit(exit)
	}
	return nil
}

func validateFile(ctx *cli.Context, sch *jsonschema.Schema, id, file string, maxBytes int) fileResult {
	r := fileResult{File: file}
	data, err := os.ReadFile(file)
	if err != nil {
		r.Error = "read: " + err.Error()
		return r
	}
	if maxBytes > 0 && len(data) > maxBytes {
		r.Error = fmt.Sprintf("%d bytes exceeds the limit of %d bytes (§S4.1)", len(data), maxBytes)
		return r
	}
	doc, err := configcheck.Decode(data)
	if err != nil {
		r.Error = "not strict JSON: " + err.Error()
		return r
	}
	obj, ok := doc.(map[string]any)
	if !ok {
		r.Error = "the root must be a JSON object (§S4.1)"
		return r
	}
	if s, ok := obj["$schema"].(string); ok && s != id {
		fmt.Fprintf(ctx.Stderr, "%s: warning: \"$schema\" is %s; validated against %s\n", file, s, id)
	}
	r.Issues = configcheck.Validate(sch, doc)
	r.Valid = len(r.Issues) == 0
	return r
}

// loadSchema compiles the selected schema from the embedded set or a folder.
func loadSchema(selector, dir string) (*jsonschema.Schema, string, error) {
	var set *schemas.Set
	var err error
	if dir != "" {
		set, err = schemas.Dir(dir)
	} else {
		set, err = schemas.Embedded()
	}
	if err != nil {
		return nil, "", fmt.Errorf("load schemas: %w", err)
	}
	id := schemas.ConfigID
	switch {
	case selector == "":
	case strings.HasPrefix(selector, "https://") || strings.HasPrefix(selector, "http://"):
		id = selector
	default:
		data, err := os.ReadFile(selector)
		if err != nil {
			return nil, "", fmt.Errorf("read schema: %w", err)
		}
		if id, err = set.Add(selector, data, true); err != nil {
			return nil, "", err
		}
	}
	if !set.Has(id) {
		return nil, "", fmt.Errorf("unknown schema %s (available: %s)", id, strings.Join(set.IDs(), ", "))
	}
	sch, err := set.Compile(id)
	if err != nil {
		var se *jsonschema.SchemaValidationError
		if errors.As(err, &se) {
			return nil, "", fmt.Errorf("schema %s is invalid: %v", id, se)
		}
		return nil, "", fmt.Errorf("compile %s: %w", id, err)
	}
	return sch, id, nil
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}
