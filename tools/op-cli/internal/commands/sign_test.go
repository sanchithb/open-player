package commands

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"openplayer.dev/go/configsig"
	"openplayer.dev/go/jose"
	"openplayer.dev/go/keyset"

	"openplayer.dev/tools/op-cli/internal/cli"
)

func write(t *testing.T, path, content string) string {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func mustRun(t *testing.T, args ...string) string {
	t.Helper()
	code, out, stderr := run(t, nil, args...)
	if code != 0 {
		t.Fatalf("%v: exit %d\n%s%s", args, code, out, stderr)
	}
	return out
}

func TestKeysGenerateES256(t *testing.T) {
	dir := t.TempDir()
	out := mustRun(t, "keys", "generate", "--kid", "ovl-2027-01", "--alg", "ES256", "--out", dir)
	data, err := os.ReadFile(filepath.Join(dir, "ovl-2027-01.private.jwk.json"))
	if err != nil {
		t.Fatal(err)
	}
	k, err := jose.ParseJWK(data)
	if err != nil || k.Kty != "EC" || k.Crv != "P-256" || k.Alg != "ES256" || !k.IsPrivate() || !strings.Contains(out, k.Thumbprint()) {
		t.Fatalf("%+v %v\n%s", k, err, out)
	}
	pub, _ := os.ReadFile(filepath.Join(dir, "ovl-2027-01.public.jwk.json"))
	if strings.Contains(string(pub), `"d"`) {
		t.Fatal("public file holds d")
	}
	if code, _, _ := run(t, nil, "keys", "generate", "--kid", "x", "--alg", "RS256", "--out", dir); code != cli.ExitUsage {
		t.Fatalf("RS256: exit %d", code)
	}
	if code, _, _ := run(t, nil, "keys", "generate", "--kid", "a b", "--alg", "ES256", "--out", dir); code != cli.ExitUsage {
		t.Fatalf("bad kid: exit %d", code)
	}
}

// signingSetup creates a root key, an ES256 config key and an Ed25519 command key, and the
// keyset that authorises them for tenant example-in.
func signingSetup(t *testing.T) (dir string) {
	t.Helper()
	dir = t.TempDir()
	mustRun(t, "keys", "generate", "--kid", "root-t", "--out", dir)
	mustRun(t, "keys", "generate", "--kid", "cfg-t", "--alg", "ES256", "--out", dir)
	mustRun(t, "keys", "generate", "--kid", "cmd-t", "--out", dir)
	write(t, filepath.Join(dir, "keyset.json"), `{ "iat": "2026-12-26T00:00:00Z", "keys": [
  { "jwk": "cfg-t.public.jwk.json", "nbf": "2026-12-01T00:00:00Z", "exp": "2027-12-01T00:00:00Z",
    "op": { "purposes": ["config"], "tenants": ["example-in"] } },
  { "jwk": "cmd-t.private.jwk.json", "nbf": 1796083200, "exp": 1827619200,
    "op": { "purposes": ["command"], "tenants": ["example-in"], "issuers": ["sms.example.com"], "types": ["overlay.*", "ping"] } } ] }`)
	code, out, stderr := run(t, nil, "keys", "keyset", "--root", filepath.Join(dir, "root-t.private.jwk.json"), "--out", filepath.Join(dir, "keyset.jws"), filepath.Join(dir, "keyset.json"))
	if code != 0 || !strings.Contains(out, "keyset of 2 keys signed by root key root-t") || !strings.Contains(stderr, "only its public half is used") {
		t.Fatalf("keys keyset: exit %d\n%s%s", code, out, stderr)
	}
	return dir
}

func TestKeysKeyset(t *testing.T) {
	dir := signingSetup(t)
	data, _ := os.ReadFile(filepath.Join(dir, "keyset.jws"))
	if strings.HasSuffix(string(data), "\n") {
		t.Fatal("keyset.jws ends with a newline")
	}
	root, _ := os.ReadFile(filepath.Join(dir, "root-t.public.jwk.json"))
	rk, _ := jose.ParseJWK(root)
	ks, err := keyset.Verify(string(data), []jose.JWK{rk})
	if err != nil {
		t.Fatal(err)
	}
	if *ks.Iat != 1798243200 || ks.Find("cfg-t").Kty != "EC" || ks.Find("cmd-t").Exp != 1827619200 {
		t.Fatalf("%+v", ks)
	}
	// To stdout (with a newline), the summary on stderr.
	code, out, stderr := run(t, nil, "keys", "keyset", "--root", filepath.Join(dir, "root-t.private.jwk.json"), "--iat", "1798243200", filepath.Join(dir, "keyset.json"))
	if code != 0 || strings.TrimSpace(out) != string(data) || !strings.Contains(stderr, "cfg-t (ES256)") {
		t.Fatalf("stdout: exit %d\n%q\n%s", code, out, stderr)
	}
}

func TestKeysKeysetErrors(t *testing.T) {
	dir := signingSetup(t)
	root := filepath.Join(dir, "root-t.private.jwk.json")
	cases := map[string]struct {
		spec string
		code int
	}{
		"duplicate kid": {`{"keys":[{"jwk":"cfg-t.public.jwk.json","nbf":1,"exp":2,"op":{"purposes":["config"],"tenants":["t"]}},{"jwk":"cfg-t.public.jwk.json","nbf":1,"exp":2,"op":{"purposes":["config"],"tenants":["t"]}}]}`, cli.ExitInvalid},
		"no op":         {`{"keys":[{"jwk":"cfg-t.public.jwk.json","nbf":1,"exp":2}]}`, cli.ExitInvalid},
		"no issuers":    {`{"keys":[{"jwk":"cfg-t.public.jwk.json","nbf":1,"exp":2,"op":{"purposes":["command"],"tenants":["t"],"types":["*"]}}]}`, cli.ExitInvalid},
		"jwk and x":     {`{"keys":[{"jwk":"cfg-t.public.jwk.json","x":"AA","nbf":1,"exp":2,"op":{"purposes":["config"],"tenants":["t"]}}]}`, cli.ExitInvalid},
		"exp <= nbf":    {`{"keys":[{"jwk":"cfg-t.public.jwk.json","nbf":5,"exp":5,"op":{"purposes":["config"],"tenants":["t"]}}]}`, cli.ExitInvalid},
		"bad date":      {`{"keys":[{"jwk":"cfg-t.public.jwk.json","nbf":"yesterday","exp":5,"op":{"purposes":["config"],"tenants":["t"]}}]}`, cli.ExitInvalid},
		"unknown":       {`{"keys":[],"extra":1}`, cli.ExitInvalid},
		"missing jwk":   {`{"keys":[{"jwk":"nope.json","nbf":1,"exp":2,"op":{"purposes":["config"],"tenants":["t"]}}]}`, cli.ExitOperational},
	}
	for name, c := range cases {
		spec := write(t, filepath.Join(dir, "spec.json"), c.spec)
		if code, out, stderr := run(t, nil, "keys", "keyset", "--root", root, spec); code != c.code {
			t.Errorf("%s: exit %d, want %d\n%s%s", name, code, c.code, out, stderr)
		}
	}
	if code, _, _ := run(t, nil, "keys", "keyset", "--root", filepath.Join(dir, "root-t.public.jwk.json"), filepath.Join(dir, "keyset.json")); code != cli.ExitOperational {
		t.Errorf("public root key: exit %d", code)
	}
	if code, _, _ := run(t, nil, "keys", "keyset", filepath.Join(dir, "keyset.json")); code != cli.ExitUsage {
		t.Errorf("no --root: exit %d", code)
	}
}

func TestConfigSignVerify(t *testing.T) {
	dir := signingSetup(t)
	cfg := write(t, filepath.Join(dir, "web.json"), "{\n  \"version\": 1,\n  \"app\": { \"tenantId\": \"example-in\" }\n}\n")
	key := filepath.Join(dir, "cfg-t.private.jwk.json")
	out := mustRun(t, "config", "sign", "--key", key, "--out", cfg+".jws", cfg)
	if !strings.Contains(out, "with cfg-t (ES256)") {
		t.Fatalf("sign: %s", out)
	}
	jws, _ := os.ReadFile(cfg + ".jws")
	if strings.Count(string(jws), ".") != 2 || strings.Contains(string(jws), "\n") {
		t.Fatalf("jws %q", jws)
	}
	verify := func(extra ...string) (int, string) {
		args := append([]string{"config", "verify", "--trusted", filepath.Join(dir, "root-t.public.jwk.json"), "--keyset", filepath.Join(dir, "keyset.jws"), "--now", "2027-01-01T00:00:00Z"}, extra...)
		code, o, e := run(t, nil, args...)
		return code, o + e
	}
	if code, o := verify("--tenant", "example-in", cfg); code != 0 || !strings.Contains(o, "valid, signed by cfg-t (keyset key)") {
		t.Fatalf("verify: exit %d\n%s", code, o)
	}
	if code, o := verify("--tenant", "example-in", "--json", cfg); code != 0 {
		t.Fatalf("verify --json: exit %d\n%s", code, o)
	} else {
		var r verifyResult
		if err := json.Unmarshal([]byte(o), &r); err != nil || !r.Valid || r.Kid != "cfg-t" || r.KeyKind != "keyset" {
			t.Fatalf("json %q: %+v %v", o, r, err)
		}
	}
	for _, c := range []struct {
		args   []string
		reason string
	}{
		{[]string{"--tenant", "example-us", cfg}, "key-not-authorised"},
		{[]string{"--tenant", "example-in", "--revoked", "x,cfg-t", cfg}, "key-revoked"},
		{[]string{"--tenant", "example-in", "--now", "2028-01-01T00:00:00Z", cfg}, "key-expired"},
	} {
		if code, o := verify(c.args...); code != cli.ExitInvalid || !strings.Contains(o, "rejected: "+c.reason) {
			t.Errorf("%v: exit %d\n%s", c.args, code, o)
		}
	}
	// One more byte breaks the signature.
	tampered := write(t, filepath.Join(dir, "tampered.json"), "{\n  \"version\": 1,\n  \"app\": { \"tenantId\": \"example-in\" }\n} \n")
	if code, o := verify("--tenant", "example-in", "--sig", cfg+".jws", tampered); code != cli.ExitInvalid || !strings.Contains(o, "signature-invalid") {
		t.Fatalf("tampered: exit %d\n%s", code, o)
	}
	// Usage: a keyset needs --tenant; nothing trusted at all.
	if code, _, _ := run(t, nil, "config", "verify", "--trusted", filepath.Join(dir, "root-t.public.jwk.json"), "--keyset", filepath.Join(dir, "keyset.jws"), cfg); code != cli.ExitUsage {
		t.Errorf("no tenant: exit %d", code)
	}
	if code, _, _ := run(t, nil, "config", "verify", cfg); code != cli.ExitUsage {
		t.Errorf("no trust: exit %d", code)
	}
	// A root-signed configuration verifies with the root key alone.
	rootSig := filepath.Join(dir, "web.root.jws")
	mustRun(t, "config", "sign", "--key", filepath.Join(dir, "root-t.private.jwk.json"), "--out", rootSig, cfg)
	if code, o, e := run(t, nil, "config", "verify", "--trusted", filepath.Join(dir, "root-t.public.jwk.json"), "--sig", rootSig, cfg); code != 0 || !strings.Contains(o, "(root key)") {
		t.Fatalf("root: exit %d\n%s%s", code, o, e)
	}
	// Invalid documents are not signed unless --no-validate.
	bad := write(t, filepath.Join(dir, "bad.json"), `{"version": 2}`)
	if code, _, e := run(t, nil, "config", "sign", "--key", key, bad); code != cli.ExitInvalid || !strings.Contains(e, "not signed") {
		t.Fatalf("invalid config: exit %d %s", code, e)
	}
	dup := write(t, filepath.Join(dir, "dup.json"), `{"version": 1, "version": 1}`)
	if code, _, _ := run(t, nil, "config", "sign", "--key", key, dup); code != cli.ExitInvalid {
		t.Fatalf("duplicate keys: exit %d", code)
	}
	code, o, _ := run(t, nil, "config", "sign", "--key", key, "--no-validate", bad)
	if code != 0 || strings.Count(strings.TrimSpace(o), ".") != 2 {
		t.Fatalf("--no-validate: exit %d %q", code, o)
	}
	// The stdout form verifies the same way (trailing newline ignored by verifiers).
	rk, _ := os.ReadFile(filepath.Join(dir, "root-t.public.jwk.json"))
	root, _ := jose.ParseJWK(rk)
	ksData, _ := os.ReadFile(filepath.Join(dir, "keyset.jws"))
	ks, _ := keyset.Verify(string(ksData), []jose.JWK{root})
	body, _ := os.ReadFile(bad)
	if r := configsig.Verify(body, strings.TrimSpace(o), &keyset.Trust{Roots: []jose.JWK{root}, Keyset: ks}, "example-in", time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)); !r.OK() {
		t.Fatalf("stdout signature: %+v", r)
	}
}

const envelope = `{ "v": 1, "id": "ping-20270101", "seq": 11, "issuer": "sms.example.com", "type": "ping",
  "issuedAt": "2027-01-01T00:00:00.000Z", "expiresAt": "2027-01-01T00:05:00.000Z",
  "target": { "devices": ["stb-7f3a9c21"] }, "payload": {}, "ack": { "required": true, "levels": ["received"] } }`

func TestCommandSignVerify(t *testing.T) {
	dir := signingSetup(t)
	env := write(t, filepath.Join(dir, "ping.json"), envelope)
	trust := []string{"--trusted", filepath.Join(dir, "root-t.public.jwk.json"), "--keyset", filepath.Join(dir, "keyset.jws"), "--tenant", "example-in"}
	signed := filepath.Join(dir, "ping.signed.json")
	out := mustRun(t, append([]string{"command", "sign", "--key", filepath.Join(dir, "cmd-t.private.jwk.json"), "--out", signed, env}, trust...)...)
	if !strings.Contains(out, "signed with cmd-t (EdDSA)") {
		t.Fatalf("sign: %s", out)
	}
	data, _ := os.ReadFile(signed)
	if !strings.HasPrefix(string(data), `{"ack":{"levels":["received"],"required":true},"expiresAt":`) || !strings.Contains(string(data), `"sig":"eyJ`) {
		t.Fatalf("signed envelope %s", data)
	}
	verify := func(file string, extra ...string) (int, string) {
		args := append(append([]string{"command", "verify"}, trust...), extra...)
		code, o, e := run(t, nil, append(args, file)...)
		return code, o + e
	}
	if code, o := verify(signed, "--now", "2027-01-01T00:00:01Z"); code != 0 || !strings.Contains(o, "valid, signed by cmd-t") {
		t.Fatalf("verify: exit %d\n%s", code, o)
	}
	for _, c := range []struct {
		now, reason string
	}{
		{"2027-01-01T00:05:00Z", "expired (6102)"},
		{"2026-12-31T23:54:00Z", "issued-in-future (6102)"},
		{"2028-01-01T00:00:00Z", "key-expired (6101)"},
	} {
		if code, o := verify(signed, "--now", c.now); code != cli.ExitInvalid || !strings.Contains(o, "rejected: "+c.reason) {
			t.Errorf("now %s: exit %d\n%s", c.now, code, o)
		}
	}
	tampered := write(t, filepath.Join(dir, "tampered.json"), strings.Replace(string(data), `"seq":11`, `"seq":12`, 1))
	if code, o := verify(tampered, "--now", "2027-01-01T00:00:01Z"); code != cli.ExitInvalid || !strings.Contains(o, "signature-invalid (6101)") {
		t.Fatalf("tampered: exit %d\n%s", code, o)
	}
	// An unsigned envelope: accepted unless signatures are required.
	if code, o := verify(env, "--now", "2027-01-01T00:00:01Z"); code != 0 || !strings.Contains(o, "valid, unsigned") {
		t.Fatalf("unsigned: exit %d\n%s", code, o)
	}
	if code, o := verify(env, "--now", "2027-01-01T00:00:01Z", "--require-signature"); code != cli.ExitInvalid || !strings.Contains(o, "signature-missing") {
		t.Fatalf("unsigned, required: exit %d\n%s", code, o)
	}
	// The keyset does not grant player.stop (privileged): sign refuses.
	stop := write(t, filepath.Join(dir, "stop.json"), strings.Replace(strings.Replace(envelope, `"ping"`, `"player.stop"`, 1), `"payload": {}`, `"payload": {"reason": "operator"}`, 1))
	code, _, e := run(t, nil, append([]string{"command", "sign", "--key", filepath.Join(dir, "cmd-t.private.jwk.json"), stop}, trust...)...)
	if code != cli.ExitInvalid || !strings.Contains(e, "privileged") {
		t.Fatalf("player.stop: exit %d %s", code, e)
	}
	// Schema-invalid envelopes are not signed.
	bad := write(t, filepath.Join(dir, "bad.json"), strings.Replace(envelope, `"v": 1`, `"v": 1, "extra": true`, 1))
	if code, _, e := run(t, nil, "command", "sign", "--key", filepath.Join(dir, "cmd-t.private.jwk.json"), bad); code != cli.ExitInvalid || !strings.Contains(e, "schema-invalid") {
		t.Fatalf("schema: exit %d %s", code, e)
	}
	// The cfg key is not in the keyset as a command key: refused before signing.
	if code, _, e := run(t, nil, append([]string{"command", "sign", "--key", filepath.Join(dir, "cfg-t.private.jwk.json"), env}, trust...)...); code != cli.ExitInvalid {
		t.Fatalf("cfg key: exit %d %s", code, e)
	}
}

// The test keys of conformance/fixtures/keys sign and verify (§S16.2 test hierarchy).
func TestConformanceTestKeys(t *testing.T) {
	keys := filepath.Join(repoRoot, "conformance", "fixtures", "keys")
	if _, err := os.Stat(filepath.Join(keys, "test-root-2026.private.jwk.json")); err != nil {
		t.Skip("conformance/fixtures/keys not available")
	}
	dir := t.TempDir()
	abs, _ := filepath.Abs(keys)
	spec := write(t, filepath.Join(dir, "keyset.json"), `{"keys":[{"jwk":`+jsonString(filepath.Join(abs, "test-cfg-2026.public.jwk.json"))+`,"nbf":"2026-12-01T00:00:00Z","exp":"2027-12-01T00:00:00Z","op":{"purposes":["config"],"tenants":["example-in"]}}]}`)
	mustRun(t, "keys", "keyset", "--root", filepath.Join(keys, "test-root-2026.private.jwk.json"), "--out", filepath.Join(dir, "keyset.jws"), spec)
	cfg := filepath.Join(repoRoot, "schemas", "examples", "config", "web-ott.json")
	mustRun(t, "config", "sign", "--key", filepath.Join(keys, "test-cfg-2026.private.jwk.json"), "--out", filepath.Join(dir, "web-ott.json.jws"), cfg)
	out := mustRun(t, "config", "verify", "--trusted", filepath.Join(keys, "test-root-2026.public.jwk.json"), "--keyset", filepath.Join(dir, "keyset.jws"),
		"--tenant", "example-in", "--now", "2027-01-01T00:00:00Z", "--sig", filepath.Join(dir, "web-ott.json.jws"), cfg)
	if !strings.Contains(out, "signed by test-cfg-2026") {
		t.Fatal(out)
	}
}

func jsonString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
