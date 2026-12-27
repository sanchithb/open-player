package commands

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"openplayer.dev/tools/op-cli/internal/cli"
)

const repoRoot = "../../../.."

// run executes op-cli in-process and returns exit code, stdout and stderr.
func run(t *testing.T, env map[string]string, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	e := &cli.Env{
		Stdin:  strings.NewReader(""),
		Stdout: &out,
		Stderr: &errb,
		Getenv: func(k string) string { return env[k] },
		Getwd:  func() (string, error) { return filepath.Abs(".") },
	}
	if d, ok := env["WD"]; ok {
		e.Getwd = func() (string, error) { return d, nil }
	}
	code := Main(BuildInfo{Version: "1.2.3", Commit: "abc"}, args, e)
	return code, out.String(), errb.String()
}

func TestVersion(t *testing.T) {
	code, out, _ := run(t, nil, "version")
	if code != 0 || !strings.HasPrefix(out, "op-cli 1.2.3 (commit abc, go") {
		t.Fatalf("code %d, out %q", code, out)
	}
	code, out, _ = run(t, nil, "version", "--json")
	var v VersionInfo
	if code != 0 || json.Unmarshal([]byte(out), &v) != nil || v.Version != "1.2.3" || v.Go == "" || v.Platform == "" {
		t.Fatalf("code %d, out %q", code, out)
	}
	if got := (BuildInfo{}).Resolve(); got.Version == "" || got.Commit == "" {
		t.Fatalf("fallback version info is empty: %+v", got)
	}
}

func TestUsageAndHelp(t *testing.T) {
	if code, _, _ := run(t, nil); code != cli.ExitUsage {
		t.Errorf("no arguments: exit %d", code)
	}
	if code, _, _ := run(t, nil, "nope"); code != cli.ExitUsage {
		t.Errorf("unknown command: exit %d", code)
	}
	if code, out, _ := run(t, nil, "help", "keys", "generate"); code != 0 || !strings.Contains(out, "--kid") {
		t.Errorf("help keys generate: exit %d, %q", code, out)
	}
	if code, out, _ := run(t, nil, "config", "validate", "-h"); code != 0 || !strings.Contains(out, "-schemas") {
		t.Errorf("config validate -h: exit %d, %q", code, out)
	}
	if code, _, _ := run(t, nil, "keys", "generate", "--bogus"); code != cli.ExitUsage {
		t.Errorf("unknown flag: exit %d", code)
	}
}

func TestPlannedCommands(t *testing.T) {
	for _, args := range [][]string{{"config", "lint"}, {"config", "migrate"}, {"command", "send"}, {"overlay", "inject"}, {"thumbnails", "build"}, {"fingerprint", "detect"}, {"streams", "build"}, {"marker", "inject"}} {
		code, _, stderr := run(t, nil, args...)
		if code != cli.ExitNotImplemented || !strings.Contains(stderr, "planned for") {
			t.Errorf("%v: exit %d, %q", args, code, stderr)
		}
	}
}

func TestKeysGenerate(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "conformance", "fixtures", "keys")
	code, out, stderr := run(t, nil, "keys", "generate", "--kid", "test-cmd-2026", "--out", dir)
	if code != 0 || !strings.Contains(out, "thumbprint") {
		t.Fatalf("exit %d, %q %q", code, out, stderr)
	}
	for _, f := range []string{"test-cmd-2026.private.jwk.json", "test-cmd-2026.public.jwk.json"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Fatal(err)
		}
	}
	code, _, stderr = run(t, nil, "keys", "generate", "--out", dir, "--kid", "test-cmd-2026")
	if code != cli.ExitOperational || !strings.Contains(stderr, "refusing to overwrite") {
		t.Fatalf("overwrite: exit %d, %q", code, stderr)
	}
	if code, _, _ := run(t, nil, "keys", "generate", "--kid", "a:b", "--out", dir); code != cli.ExitUsage {
		t.Fatalf("bad kid: exit %d", code)
	}
	if code, _, _ := run(t, nil, "keys", "generate", "--kid", "x"); code != cli.ExitUsage {
		t.Fatalf("missing --out: exit %d", code)
	}
}

// TestConfigExamples validates schemas/examples/config: valid examples pass, invalid/ fail.
func TestConfigExamples(t *testing.T) {
	dir := filepath.Join(repoRoot, "schemas", "examples", "config")
	valid, _ := filepath.Glob(filepath.Join(dir, "*.json"))
	invalid, _ := filepath.Glob(filepath.Join(dir, "invalid", "*.json"))
	if len(valid) == 0 {
		t.Skip("schemas/examples/config not available")
	}
	for _, f := range valid {
		if code, out, stderr := run(t, nil, "config", "validate", f); code != 0 {
			t.Errorf("%s: exit %d\n%s%s", f, code, out, stderr)
		}
	}
	for _, f := range invalid {
		if code, out, _ := run(t, nil, "config", "validate", f); code != cli.ExitInvalid {
			t.Errorf("%s: expected exit 1, got %d\n%s", f, code, out)
		}
	}
	// The repository folder gives the same verdicts as the embedded copy.
	if code, _, _ := run(t, nil, "config", "validate", "--schemas", filepath.Join(repoRoot, "schemas"), valid[0]); code != 0 {
		t.Errorf("--schemas: exit %d", code)
	}
}

func TestConfigValidateFixtures(t *testing.T) {
	fixture := filepath.Join("testdata", "fixture-config.schema.json")
	code, out, _ := run(t, nil, "config", "validate", "--schema", fixture, "--json", filepath.Join("testdata", "fixture-valid.json"), filepath.Join("testdata", "fixture-invalid.json"))
	var results []struct {
		File   string
		Valid  bool
		Issues []struct{ Pointer, Message string }
	}
	if err := json.Unmarshal([]byte(out), &results); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if code != cli.ExitInvalid || len(results) != 2 || !results[0].Valid || results[1].Valid {
		t.Fatalf("exit %d, %+v", code, results)
	}
	pointers := map[string]bool{}
	for _, is := range results[1].Issues {
		pointers[is.Pointer] = true
	}
	for _, p := range []string{"/theme/primary", "/autoHideMs", "/unknownKey"} {
		if !pointers[p] && !pointers[""] {
			t.Errorf("missing issue at %s: %+v", p, results[1].Issues)
		}
	}
	if !pointers["/theme/primary"] || !pointers["/autoHideMs"] {
		t.Errorf("issues: %+v", results[1].Issues)
	}

	tmp := t.TempDir()
	write := func(name, content string) string {
		p := filepath.Join(tmp, name)
		os.WriteFile(p, []byte(content), 0o644)
		return p
	}
	for name, content := range map[string]string{
		"dup.json":     `{"version":1,"version":1}`,
		"array.json":   `[1]`,
		"comment.json": "{\"version\":1 /* no */}",
	} {
		if code, _, _ := run(t, nil, "config", "validate", "--schema", fixture, write(name, content)); code != cli.ExitInvalid {
			t.Errorf("%s: exit %d", name, code)
		}
	}
	big := write("big.json", `{"version":1,"pad":"`+strings.Repeat("x", 300*1024)+`"}`)
	if code, out, _ := run(t, nil, "config", "validate", "--schema", fixture, big); code != cli.ExitInvalid || !strings.Contains(out, "exceeds") {
		t.Errorf("oversized: exit %d %q", code, out)
	}
	if code, _, _ := run(t, nil, "config", "validate", filepath.Join(tmp, "missing.json")); code != cli.ExitOperational {
		t.Errorf("missing file: exit %d", code)
	}
	if code, _, _ := run(t, nil, "config", "validate", "--schema", "https://openplayer.dev/schemas/nope/v1.json", big); code != cli.ExitOperational {
		t.Errorf("unknown schema: exit %d", code)
	}
}

func TestConformanceWithoutRunner(t *testing.T) {
	root := t.TempDir()
	os.MkdirAll(filepath.Join(root, "conformance", "runner"), 0o755)
	os.WriteFile(filepath.Join(root, "conformance", "runner", "package.json"), []byte("{}"), 0o644)
	code, _, stderr := run(t, map[string]string{"WD": root}, "conformance", "run", "--platform", "web")
	if code != cli.ExitOperational || !strings.Contains(stderr, "G0.9") {
		t.Fatalf("exit %d, %q", code, stderr)
	}
	code, _, stderr = run(t, map[string]string{"OP_CONFORMANCE_RUNNER": filepath.Join(root, "nope.js")}, "conformance", "run")
	if code != cli.ExitOperational || !strings.Contains(stderr, "OP_CONFORMANCE_RUNNER") {
		t.Fatalf("exit %d, %q", code, stderr)
	}
}

func TestConformancePassThrough(t *testing.T) {
	if _, err := lookNode(); err != nil {
		t.Skip("node not on PATH")
	}
	script := filepath.Join(t.TempDir(), "cli.js")
	os.WriteFile(script, []byte(`console.log(JSON.stringify(process.argv.slice(2))); process.exit(7);`), 0o644)
	code, out, _ := run(t, map[string]string{"OP_CONFORMANCE_RUNNER": script}, "conformance", "run", "--platform", "web", "--agent", "ws://x")
	if code != 7 || strings.TrimSpace(out) != `["run","--platform","web","--agent","ws://x"]` {
		t.Fatalf("exit %d, %q", code, out)
	}
}
