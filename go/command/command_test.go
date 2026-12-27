package command

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"openplayer.dev/go/jcs"
	"openplayer.dev/go/jose"
	"openplayer.dev/go/keyset"
	"openplayer.dev/go/strictjson"
)

const ping = `{ "v": 1, "id": "ping-1", "seq": 7, "issuer": "sms.example.com", "type": "ping",
  "issuedAt": "2026-12-18T18:00:00.000Z", "expiresAt": "2026-12-18T18:05:00Z",
  "target": { "devices": ["stb-1"] }, "payload": {}, "ack": { "required": true, "levels": ["received"] } }`

type fixture struct {
	root, cmd jose.JWK
	trust     *keyset.Trust
	now       time.Time
}

func setup(t *testing.T) fixture {
	t.Helper()
	root, err := jose.GenerateEd25519("root-1")
	if err != nil {
		t.Fatal(err)
	}
	cmd, err := jose.GenerateP256("cmd-1")
	if err != nil {
		t.Fatal(err)
	}
	ks := &keyset.Keyset{Keys: []keyset.Key{{JWK: cmd.Public(), Nbf: 1796083200, Exp: 1811808000, Op: keyset.Claims{
		Purposes: []string{"command"}, Tenants: []string{"example-in"}, Issuers: []string{"sms.example.com"},
		Types: []string{"overlay.*", "ping", "player.stop"}}}}}
	now, _ := time.Parse(time.RFC3339, "2026-12-18T18:00:30Z")
	return fixture{root: root, cmd: cmd, trust: &keyset.Trust{Roots: []jose.JWK{root.Public()}, Keyset: ks}, now: now}
}

func signWith(t *testing.T, k jose.JWK, doc string) []byte {
	t.Helper()
	s, err := jose.NewSigner(k)
	if err != nil {
		t.Fatal(err)
	}
	out, err := SignDocument([]byte(doc), s)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestSignAndVerify(t *testing.T) {
	f := setup(t)
	signed := signWith(t, f.cmd, ping)
	// The output is canonical JSON with sig.
	if c, err := jcs.Canonicalize(signed); err != nil || string(c) != string(signed) || !strings.Contains(string(signed), `"sig":"eyJ`) {
		t.Fatalf("not canonical: %s", signed)
	}
	r := Verify(signed, Options{Trust: f.trust, Tenant: "example-in", Now: f.now})
	if !r.Accepted || !r.Signed || r.Kid != "cmd-1" || r.Held {
		t.Fatalf("%+v", r)
	}
	// Re-signing replaces sig; whitespace and member order of the input do not matter.
	again := signWith(t, f.cmd, string(signed))
	if string(again) != string(signed) {
		t.Fatal("re-signing changed the envelope (ES256 signatures are deterministic, RFC 6979)")
	}
}

func TestVerifyRejections(t *testing.T) {
	f := setup(t)
	mod := func(old, new string) string { return strings.Replace(ping, old, new, 1) }
	tamper := func(b []byte) []byte { return []byte(strings.Replace(string(b), `"seq":7`, `"seq":8`, 1)) }
	cases := []struct {
		name   string
		data   []byte
		opts   Options
		reason string
		code   int
	}{
		{"tampered", tamper(signWith(t, f.cmd, ping)), Options{}, ReasonSignatureInvalid, 6101},
		{"version 2", []byte(mod(`"v": 1`, `"v": 2`)), Options{}, ReasonUnsupportedVersion, 6107},
		{"not json", []byte(`{"v":1,`), Options{}, ReasonSchemaInvalid, 6107},
		{"unsigned, required", []byte(ping), Options{RequireSignature: true}, ReasonSignatureMissing, 6101},
		{"unsigned player.stop", []byte(mod(`"ping"`, `"player.stop"`)), Options{}, ReasonSignatureMissing, 6101},
		{"root key", signWith(t, f.root, ping), Options{}, ReasonKeyNotAuthorised, 6101},
		{"other tenant", signWith(t, f.cmd, ping), Options{Tenant: "example-us"}, ReasonKeyNotAuthorised, 6101},
		{"other issuer", signWith(t, f.cmd, mod(`"sms.example.com"`, `"other.example.com"`)), Options{}, ReasonKeyNotAuthorised, 6101},
		{"type not granted", signWith(t, f.cmd, mod(`"ping"`, `"markers.add"`)), Options{}, ReasonKeyNotAuthorised, 6101},
		{"privileged by wildcard", signWith(t, f.cmd, mod(`"ping"`, `"player.tune"`)), Options{}, ReasonKeyNotAuthorised, 6101},
		{"issued in future", signWith(t, f.cmd, mod(`18:00:00.000Z`, `18:06:00.000Z`)), Options{}, ReasonIssuedInFuture, 6102},
		{"expired", signWith(t, f.cmd, mod(`18:05:00Z`, `18:00:10Z`)), Options{}, ReasonExpired, 6102},
		{"schema hook", signWith(t, f.cmd, ping), Options{Validate: func(any) error { return errors.New("nope") }}, ReasonSchemaInvalid, 6107},
		{"revoked", signWith(t, f.cmd, ping), Options{Trust: &keyset.Trust{Keyset: f.trust.Keyset, Revoked: []string{"cmd-1"}}}, ReasonKeyRevoked, 6101},
		{"no keyset", signWith(t, f.cmd, ping), Options{Trust: &keyset.Trust{Roots: f.trust.Roots}}, ReasonKeyUnknown, 6101},
		{"key not yet valid", signWith(t, f.cmd, ping), Options{Now: time.Unix(1796083199, 0)}, ReasonKeyExpired, 6101},
	}
	for _, c := range cases {
		o := c.opts
		if o.Trust == nil {
			o.Trust = f.trust
		}
		if o.Tenant == "" {
			o.Tenant = "example-in"
		}
		if o.Now.IsZero() {
			o.Now = f.now
		}
		r := Verify(c.data, o)
		if r.Accepted || r.Reason != c.reason || r.Code != c.code {
			t.Errorf("%s: got %+v, want %s (%d)", c.name, r, c.reason, c.code)
		}
	}
	// player.stop is granted by name.
	if r := Verify(signWith(t, f.cmd, mod(`"ping"`, `"player.stop"`)), Options{Trust: f.trust, Tenant: "example-in", Now: f.now}); !r.Accepted {
		t.Fatalf("player.stop: %+v", r)
	}
	// An unsigned ping is accepted when signatures are not required.
	if r := Verify([]byte(ping), Options{Tenant: "example-in", Now: f.now}); !r.Accepted || r.Signed {
		t.Fatalf("unsigned ping: %+v", r)
	}
	// notBefore beyond the skew: held.
	held := signWith(t, f.cmd, mod(`"expiresAt"`, `"notBefore": "2026-12-18T18:04:00Z", "expiresAt"`))
	if r := Verify(held, Options{Trust: f.trust, Tenant: "example-in", Now: f.now, MaxClockSkew: time.Minute}); !r.Accepted || !r.Held {
		t.Fatalf("held: %+v", r)
	}
	// A signature with an encoded payload (b64 absent) is not the profile.
	doc, _ := strictjson.DecodeObject([]byte(ping))
	payload, _ := SigningPayload(doc)
	s, _ := jose.NewSigner(f.cmd)
	full, _ := jose.SignCompact(s, payload)
	p := strings.Split(full, ".")
	doc["sig"] = p[0] + ".." + p[2]
	encoded, _ := jcs.Marshal(doc)
	if r := Verify(encoded, Options{Trust: f.trust, Tenant: "example-in", Now: f.now}); r.Reason != ReasonSignatureInvalid {
		t.Fatalf("encoded payload: %+v", r)
	}
}

// The signed examples of schemas/examples were made by another implementation with the keys of
// three-keys.json (schemas/commands/README.md): every signature verifies, and the authorisation
// outcome follows the key's claims.
func TestSchemaExamples(t *testing.T) {
	dir := filepath.Join("..", "..", "schemas", "examples")
	ksData, err := os.ReadFile(filepath.Join(dir, "keyset", "three-keys.json"))
	if err != nil {
		t.Skip("schemas/examples not available")
	}
	ks, err := keyset.Parse(ksData)
	if err != nil {
		t.Fatal(err)
	}
	trust := &keyset.Trust{Keyset: ks}
	files, _ := filepath.Glob(filepath.Join(dir, "command-envelope", "*.json"))
	signed, accepted := 0, 0
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		doc, err := strictjson.DecodeObject(data)
		if err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		if _, ok := doc["sig"]; !ok {
			continue
		}
		signed++
		issuedAt, _ := time.Parse(time.RFC3339Nano, doc["issuedAt"].(string))
		if _, reason, err := VerifySignature(doc, trust, issuedAt); reason != "" {
			t.Errorf("%s: signature: %s: %v", filepath.Base(f), reason, err)
			continue
		}
		typ := doc["type"].(string)
		payload, _ := doc["payload"].(map[string]any)
		r := Verify(data, Options{Trust: trust, Tenant: "example-in", Now: issuedAt.Add(time.Second)})
		// cmd-2026-1: issuer sms.example.com, types overlay.*, message.*, markers.*, ping (§S16.2 example).
		authorised := doc["issuer"] == "sms.example.com" && !keyset.IsPrivileged(typ, payload) &&
			(strings.HasPrefix(typ, "overlay.") || strings.HasPrefix(typ, "message.") || strings.HasPrefix(typ, "markers.") || typ == "ping")
		if authorised != r.Accepted || (!r.Accepted && r.Reason != ReasonKeyNotAuthorised) {
			t.Errorf("%s (%s): %+v", filepath.Base(f), typ, r)
		}
		if r.Accepted {
			accepted++
		}
	}
	if signed < 10 || accepted == 0 {
		t.Fatalf("only %d signed examples (%d accepted)", signed, accepted)
	}
	t.Logf("%d signed envelope examples verified, %d authorised by cmd-2026-1", signed, accepted)
	// The overlay example is signed with the ES256 key ovl-2026-1.
	data, err := os.ReadFile(filepath.Join(dir, "overlay-command", "s7-3-example.json"))
	if err != nil {
		t.Fatal(err)
	}
	now, _ := time.Parse(time.RFC3339, "2026-12-18T10:00:00Z")
	if reason, err := VerifyOverlay(data, trust, "example-in", now); reason != "" {
		t.Fatalf("s7-3-example: %s: %v", reason, err)
	}
	if reason, _ := VerifyOverlay(data, trust, "example-us", now); reason != ReasonKeyNotAuthorised {
		t.Fatalf("overlay for another tenant: %q", reason)
	}
}
