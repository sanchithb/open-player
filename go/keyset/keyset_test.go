package keyset

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"openplayer.dev/go/jose"
)

func mustKey(k jose.JWK, err error) jose.JWK {
	if err != nil {
		panic(err)
	}
	return k
}

func sample(t *testing.T) (root jose.JWK, ks *Keyset) {
	t.Helper()
	root = mustKey(jose.GenerateEd25519("root-test"))
	cfg := mustKey(jose.GenerateEd25519("cfg-test"))
	cmd := mustKey(jose.GenerateP256("cmd-test"))
	iat := int64(1797314400)
	return root, &Keyset{Iat: &iat, Keys: []Key{
		{JWK: cfg.Public(), Nbf: 1796083200, Exp: 1827619200, Op: Claims{Purposes: []string{"config"}, Tenants: []string{"example-in"}}},
		{JWK: cmd.Public(), Nbf: 1796083200, Exp: 1811808000, Op: Claims{Purposes: []string{"command"}, Tenants: []string{"example-in"},
			Issuers: []string{"sms.example.com"}, Types: []string{"overlay.*", "message.*", "markers.*", "ping"}}},
	}}
}

func TestSignVerify(t *testing.T) {
	root, ks := sample(t)
	s, _ := jose.NewSigner(root)
	compact, err := Sign(ks, s)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Verify(compact, []jose.JWK{root.Public()})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Keys) != 2 || *got.Iat != *ks.Iat || got.Find("cmd-test").Op.Issuers[0] != "sms.example.com" || got.Find("nope") != nil {
		t.Fatalf("round trip: %+v", got)
	}
	// The payload is canonical JSON.
	_, j, err := Decode(compact)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(j.Payload), `{"iat":1797314400,"keys":[{"alg":"EdDSA","crv":"Ed25519","exp":1827619200,"kid":"cfg-test","kty":"OKP","nbf":1796083200,"op":{"purposes":["config"],"tenants":["example-in"]},"use":"sig","x":"`) {
		t.Fatalf("payload %s", j.Payload)
	}
	// Another root, an unknown root kid, a tampered payload.
	other := mustKey(jose.GenerateEd25519("root-test"))
	if _, err := Verify(compact, []jose.JWK{other.Public()}); !errors.Is(err, jose.ErrBadSignature) {
		t.Fatalf("other root: %v", err)
	}
	if _, err := Verify(compact, nil); !errors.Is(err, ErrKeyUnknown) {
		t.Fatalf("no root: %v", err)
	}
	parts := strings.Split(compact, ".")
	tampered := parts[0] + "." + jose.EncodeSegment([]byte(strings.Replace(string(j.Payload), "example-in", "example-xx", 1))) + "." + parts[2]
	if _, err := Verify(tampered, []jose.JWK{root.Public()}); !errors.Is(err, jose.ErrBadSignature) {
		t.Fatalf("tampered: %v", err)
	}
	if _, err := Verify(parts[0]+".."+parts[2], []jose.JWK{root.Public()}); !errors.Is(err, jose.ErrMalformed) {
		t.Fatalf("detached keyset: %v", err)
	}
}

func TestCheck(t *testing.T) {
	cases := map[string]func(ks *Keyset){
		"no keys":          func(ks *Keyset) { ks.Keys = nil },
		"duplicate kid":    func(ks *Keyset) { ks.Keys[1].Kid = ks.Keys[0].Kid },
		"private key":      func(ks *Keyset) { k := mustKey(jose.GenerateEd25519("x")); ks.Keys[0].JWK = k },
		"no use":           func(ks *Keyset) { ks.Keys[0].Use = "" },
		"no alg":           func(ks *Keyset) { ks.Keys[0].Alg = "" },
		"exp before nbf":   func(ks *Keyset) { ks.Keys[0].Exp = ks.Keys[0].Nbf },
		"no purposes":      func(ks *Keyset) { ks.Keys[0].Op.Purposes = nil },
		"unknown purpose":  func(ks *Keyset) { ks.Keys[0].Op.Purposes = []string{"everything"} },
		"no tenants":       func(ks *Keyset) { ks.Keys[0].Op.Tenants = nil },
		"command, no type": func(ks *Keyset) { ks.Keys[1].Op.Types = nil },
		"bad pattern":      func(ks *Keyset) { ks.Keys[1].Op.Types = []string{"Overlay.*"} },
		"bad issuer":       func(ks *Keyset) { ks.Keys[1].Op.Issuers = []string{"sms example"} },
		"dup tenant":       func(ks *Keyset) { ks.Keys[0].Op.Tenants = []string{"a", "a"} },
		"too many": func(ks *Keyset) {
			for i := 0; len(ks.Keys) <= MaxKeys; i++ {
				k := ks.Keys[0]
				k.Kid = "k" + string(rune('a'+i%26)) + strings.Repeat("x", i/26)
				ks.Keys = append(ks.Keys, k)
			}
		},
	}
	for name, mutate := range cases {
		_, ks := sample(t)
		mutate(ks)
		if err := ks.Check(); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestParseRejectsUnknownMembers(t *testing.T) {
	_, ks := sample(t)
	payload, _ := ks.Payload()
	if _, err := Parse(payload); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		strings.Replace(string(payload), `"iat"`, `"extra":1,"iat"`, 1),
		strings.Replace(string(payload), `"nbf"`, `"d":"x","nbf"`, 1),
		strings.Replace(string(payload), `"purposes"`, `"scopes":[],"purposes"`, 1),
		strings.Replace(string(payload), `"nbf":1796083200`, `"nbf":1.5`, 1),
		strings.Replace(string(payload), `"iat":1797314400`, `"iat":"now"`, 1),
	} {
		if _, err := Parse([]byte(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

// The example keyset of the schemas (three-keys.json) parses and passes the checks.
func TestSchemaExample(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "schemas", "examples", "keyset", "three-keys.json"))
	if err != nil {
		t.Skip("schemas/examples not available")
	}
	ks, err := Parse(data)
	if err != nil {
		t.Fatal(err)
	}
	if k := ks.Find("ovl-2026-1"); k == nil || k.Kty != "EC" || k.Algorithm() != jose.ES256 {
		t.Fatalf("ovl key: %+v", k)
	}
}

func TestValidity(t *testing.T) {
	k := Key{Nbf: 100, Exp: 200}
	for s, want := range map[int64]bool{99: false, 100: true, 199: true, 200: false} {
		if k.ValidAt(time.Unix(s, 0)) != want {
			t.Errorf("t=%d: want %v", s, want)
		}
	}
}

func TestMatchType(t *testing.T) {
	cases := []struct {
		pattern, typ string
		privileged   bool
		want         bool
	}{
		{"overlay.*", "overlay.show", false, true},
		{"overlay.*", "overlay", false, false},
		{"overlay.*", "overlay.a.b", false, true},
		{"overlay.show", "overlay.show", false, true},
		{"overlay.show", "overlay.hide", false, false},
		{"*", "ping", false, true},
		{"*", "overlay.show", false, true},
		{"*.show", "overlay.show", false, true},
		{"*.show", "overlay.show.x", false, false},
		{"ping", "ping", false, true},
		{"ping", "ping.x", false, false},
		{"x-acme.*", "x-acme.reboot", false, true},
		// Privileged types: only patterns naming their first segment literally.
		{"*", "player.stop", true, false},
		{"*.stop", "player.stop", true, false},
		{"player.*", "player.stop", true, true},
		{"player.stop", "player.stop", true, true},
		{"player.tune", "player.stop", true, false},
		{"device.*", "device.block", true, true},
		{"logs.upload", "logs.upload", true, true},
		{"logs.*", "logs.upload", true, true},
		{"emergency.alert", "emergency.alert", true, true},
		{"emergency.*", "emergency.alert", true, true},
		{"*.alert", "emergency.alert", true, false},
	}
	for _, c := range cases {
		if got := MatchType(c.pattern, c.typ, c.privileged); got != c.want {
			t.Errorf("MatchType(%q, %q, %v) = %v", c.pattern, c.typ, c.privileged, got)
		}
	}
}

func TestIsPrivileged(t *testing.T) {
	for typ, want := range map[string]bool{
		"player.stop": true, "device.block": true, "config.patch": true, "logs.upload": true, "diagnostics.set": true,
		"parental.update": true, "analytics.set": true, "analytics.flush": false, "overlay.show": false, "ping": false,
		"emergency.alert": false, "markers.add": false,
	} {
		if IsPrivileged(typ, map[string]any{}) != want {
			t.Errorf("%s: want %v", typ, want)
		}
	}
	if !IsPrivileged("emergency.alert", map[string]any{"tuneTo": map[string]any{"channelId": "ch-1"}}) {
		t.Error("emergency.alert with tuneTo is privileged")
	}
	if IsPrivileged("emergency.alert", map[string]any{"tuneTo": nil}) {
		t.Error("emergency.alert with tuneTo null is not privileged")
	}
}

func TestAuthorize(t *testing.T) {
	_, ks := sample(t)
	cfg, cmd := ks.Keys[0].Op, ks.Keys[1].Op
	if err := cfg.AuthorizeConfig("example-in"); err != nil {
		t.Fatal(err)
	}
	for _, err := range []error{
		cfg.AuthorizeConfig("example-us"),
		cmd.AuthorizeConfig("example-in"),
		cfg.AuthorizeOverlay("example-in"),
		cmd.AuthorizeCommand("example-in", "other.example.com", "ping", false),
		cmd.AuthorizeCommand("example-us", "sms.example.com", "ping", false),
		cmd.AuthorizeCommand("example-in", "sms.example.com", "player.stop", true),
		cmd.AuthorizeCommand("example-in", "sms.example.com", "ads.break", false),
		cfg.AuthorizeCommand("example-in", "sms.example.com", "ping", false),
	} {
		if !errors.Is(err, ErrNotAuthorised) {
			t.Errorf("expected key-not-authorised, got %v", err)
		}
	}
	if err := cmd.AuthorizeCommand("example-in", "sms.example.com", "overlay.show", false); err != nil {
		t.Fatal(err)
	}
}

func TestTrustLookup(t *testing.T) {
	root, ks := sample(t)
	tr := &Trust{Roots: []jose.JWK{root.Public()}, Keyset: ks, Revoked: []string{"cmd-test"}}
	if r, err := tr.Lookup("root-test"); err != nil || !r.Root || r.Key != nil {
		t.Fatalf("root: %+v %v", r, err)
	}
	if r, err := tr.Lookup("cfg-test"); err != nil || r.Root || r.Key == nil {
		t.Fatalf("keyset key: %+v %v", r, err)
	}
	if _, err := tr.Lookup("cmd-test"); !errors.Is(err, ErrKeyRevoked) {
		t.Fatalf("revoked: %v", err)
	}
	if _, err := tr.Lookup("missing"); !errors.Is(err, ErrKeyUnknown) {
		t.Fatalf("unknown: %v", err)
	}
	if _, err := tr.Lookup(""); !errors.Is(err, ErrKeyUnknown) {
		t.Fatalf("empty kid: %v", err)
	}
}
