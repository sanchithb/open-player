package jose

import (
	"bytes"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
)

// RFC 8037 Appendix A.1–A.4.
const (
	rfc8037Private = `{"kty":"OKP","crv":"Ed25519","d":"nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"}`
	rfc8037JWS     = "eyJhbGciOiJFZERTQSJ9.RXhhbXBsZSBvZiBFZDI1NTE5IHNpZ25pbmc.hgyY0il_MGCjP0JzlnLWG1PPOt7-09PGcvMg3AIbQR6dWbhijcNR4ki4iylGjg5BhVsPt9g7sVvpAr_MuM0KAg"
)

func TestRFC8037(t *testing.T) {
	k, err := ParseJWK([]byte(rfc8037Private))
	if err != nil {
		t.Fatal(err)
	}
	if got := k.Thumbprint(); got != "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k" {
		t.Fatalf("thumbprint %s", got)
	}
	if k.Algorithm() != EdDSA || !k.IsPrivate() || k.Public().IsPrivate() {
		t.Fatal("algorithm or private part")
	}
	j, err := Parse(rfc8037JWS)
	if err != nil {
		t.Fatal(err)
	}
	if string(j.Payload) != "Example of Ed25519 signing" || j.Detached() {
		t.Fatalf("payload %q", j.Payload)
	}
	if err := j.Verify(k.Public(), nil); err != nil {
		t.Fatal(err)
	}
	// Ed25519 is deterministic: signing the same input gives the RFC's signature.
	s, err := NewSigner(k)
	if err != nil {
		t.Fatal(err)
	}
	sig, _ := s.Sign([]byte("eyJhbGciOiJFZERTQSJ9.RXhhbXBsZSBvZiBFZDI1NTE5IHNpZ25pbmc"))
	if EncodeSegment(sig) != strings.Split(rfc8037JWS, ".")[2] {
		t.Fatal("Ed25519 signature differs from RFC 8037 A.4")
	}
}

// RFC 7515 Appendix A.3 (ES256).
func TestRFC7515ES256(t *testing.T) {
	k, err := ParseJWK([]byte(`{"kty":"EC","crv":"P-256","x":"f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU","y":"x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0","d":"jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI"}`))
	if err != nil {
		t.Fatal(err)
	}
	compact := "eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.DtEhU3ljbEg8L38VWAfUAqOyKAM6-Xx-F4GawxaepmXFCgfTjDxw5djxLa8ISlSApmWQxfKTUJqPP3-Kg6NU1Q"
	j, err := Parse(compact)
	if err != nil {
		t.Fatal(err)
	}
	if err := j.Verify(k.Public(), nil); err != nil {
		t.Fatal(err)
	}
	j.Signature[5] ^= 1
	if err := j.Verify(k.Public(), nil); !errors.Is(err, ErrBadSignature) {
		t.Fatalf("tampered signature: %v", err)
	}
}

func testKeys(t *testing.T) []JWK {
	t.Helper()
	ed, err := GenerateEd25519("cfg-test-ed")
	if err != nil {
		t.Fatal(err)
	}
	ec, err := GenerateP256("cfg-test-ec")
	if err != nil {
		t.Fatal(err)
	}
	return []JWK{ed, ec}
}

func TestDetachedRoundTrip(t *testing.T) {
	payload := []byte("{\"version\":1}\n")
	for _, k := range testKeys(t) {
		if err := k.Check(); err != nil {
			t.Fatal(err)
		}
		s, err := NewSigner(k)
		if err != nil {
			t.Fatal(err)
		}
		compact, err := SignDetached(s, payload)
		if err != nil {
			t.Fatal(err)
		}
		parts := strings.Split(compact, ".")
		if len(parts) != 3 || parts[1] != "" {
			t.Fatalf("not detached: %s", compact)
		}
		hdr, _ := base64.RawURLEncoding.DecodeString(parts[0])
		want := `{"alg":"` + k.Algorithm() + `","kid":"` + k.Kid + `","b64":false,"crit":["b64"]}`
		if string(hdr) != want {
			t.Fatalf("header %s, want %s", hdr, want)
		}
		j, err := Parse(compact)
		if err != nil {
			t.Fatal(err)
		}
		if j.B64 || !j.Detached() || j.Kid != k.Kid {
			t.Fatalf("parsed %+v", j)
		}
		// The signing input is the header, a dot and the raw payload bytes.
		if !bytes.Equal(j.SigningInput(payload), append([]byte(parts[0]+"."), payload...)) {
			t.Fatal("signing input")
		}
		if err := j.Verify(k.Public(), payload); err != nil {
			t.Fatalf("%s: %v", k.Algorithm(), err)
		}
		if err := j.Verify(k.Public(), append(payload, ' ')); !errors.Is(err, ErrBadSignature) {
			t.Fatalf("modified payload: %v", err)
		}
		other := testKeys(t)
		for _, o := range other {
			if o.Algorithm() == k.Algorithm() {
				if err := j.Verify(o.Public(), payload); !errors.Is(err, ErrBadSignature) {
					t.Fatalf("other key: %v", err)
				}
			} else if err := j.Verify(o.Public(), payload); !errors.Is(err, ErrKeyMismatch) {
				t.Fatalf("other alg: %v", err)
			}
		}
		// Deterministic signatures (Ed25519; RFC 6979 for ES256).
		again, _ := SignDetached(s, payload)
		if again != compact {
			t.Fatalf("%s signatures are not deterministic", k.Algorithm())
		}
	}
}

func TestCompactRoundTrip(t *testing.T) {
	for _, k := range testKeys(t) {
		s, _ := NewSigner(k)
		compact, err := SignCompact(s, []byte(`{"keys":[]}`))
		if err != nil {
			t.Fatal(err)
		}
		j, err := Parse(compact)
		if err != nil {
			t.Fatal(err)
		}
		if string(j.Payload) != `{"keys":[]}` || !j.B64 {
			t.Fatalf("payload %q", j.Payload)
		}
		if err := j.Verify(k.Public(), nil); err != nil {
			t.Fatal(err)
		}
		hdr, _ := DecodeSegment(j.ProtectedB64)
		if string(hdr) != `{"alg":"`+k.Algorithm()+`","kid":"`+k.Kid+`"}` {
			t.Fatalf("header %s", hdr)
		}
	}
}

func TestDetachedWithEncodedPayload(t *testing.T) {
	// A detached JWS without b64 signs BASE64URL(payload), as RFC 7515 Appendix F does.
	k := testKeys(t)[0]
	s, _ := NewSigner(k)
	payload := []byte("abc")
	full, _ := SignCompact(s, payload)
	p := strings.Split(full, ".")
	j, err := Parse(p[0] + ".." + p[2])
	if err != nil {
		t.Fatal(err)
	}
	if err := j.Verify(k.Public(), payload); err != nil {
		t.Fatal(err)
	}
}

func header(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }

func TestParseRejects(t *testing.T) {
	sig := base64.RawURLEncoding.EncodeToString(make([]byte, 64))
	cases := map[string]struct {
		compact string
		err     error
	}{
		"two parts":           {header(`{"alg":"EdDSA"}`) + "." + sig, ErrMalformed},
		"empty header":        {".." + sig, ErrMalformed},
		"padding":             {header(`{"alg":"EdDSA"}`) + "=.." + sig, ErrMalformed},
		"not json":            {header(`{alg}`) + ".." + sig, ErrMalformed},
		"duplicate member":    {header(`{"alg":"EdDSA","alg":"ES256"}`) + ".." + sig, ErrMalformed},
		"alg none":            {header(`{"alg":"none"}`) + ".." + sig, ErrAlgorithm},
		"alg HS256":           {header(`{"alg":"HS256"}`) + ".." + sig, ErrAlgorithm},
		"no alg":              {header(`{"kid":"x"}`) + ".." + sig, ErrAlgorithm},
		"b64 false, no crit":  {header(`{"alg":"EdDSA","b64":false}`) + ".." + sig, ErrCritical},
		"b64 not bool":        {header(`{"alg":"EdDSA","b64":"false","crit":["b64"]}`) + ".." + sig, ErrCritical},
		"crit unknown":        {header(`{"alg":"EdDSA","b64":false,"crit":["b64","exp"],"exp":1}`) + ".." + sig, ErrCritical},
		"crit not in header":  {header(`{"alg":"EdDSA","crit":["b64"]}`) + ".." + sig, ErrCritical},
		"crit empty":          {header(`{"alg":"EdDSA","crit":[]}`) + ".." + sig, ErrCritical},
		"crit duplicate":      {header(`{"alg":"EdDSA","b64":false,"crit":["b64","b64"]}`) + ".." + sig, ErrCritical},
		"kid not string":      {header(`{"alg":"EdDSA","kid":1}`) + ".." + sig, ErrMalformed},
		"unencoded, attached": {header(`{"alg":"EdDSA","b64":false,"crit":["b64"]}`) + ".e30." + sig, ErrMalformed},
		"bad signature b64":   {header(`{"alg":"EdDSA"}`) + "..a+b", ErrMalformed},
	}
	for name, c := range cases {
		if _, err := Parse(c.compact); !errors.Is(err, c.err) {
			t.Errorf("%s: got %v, want %v", name, err, c.err)
		}
	}
}

func TestJWKChecks(t *testing.T) {
	ed, _ := GenerateEd25519("a")
	ec, _ := GenerateP256("b")
	bad := []string{
		`{"kty":"RSA","n":"x","e":"AQAB"}`,
		`{"kty":"OKP","crv":"X25519","x":"` + ed.X + `"}`,
		`{"kty":"OKP","crv":"Ed25519","x":"AA"}`,
		`{"kty":"OKP","crv":"Ed25519","alg":"ES256","x":"` + ed.X + `"}`,
		`{"kty":"OKP","crv":"Ed25519","x":"` + ed.X + `","d":"` + ec.D + `"}`,
		`{"kty":"OKP","crv":"Ed25519","x":"` + ed.X + `","use":"enc"}`,
		`{"kty":"EC","crv":"P-256","x":"` + ec.X + `"}`,
		`{"kty":"EC","crv":"P-256","x":"` + ec.X + `","y":"` + ec.X + `"}`,
		`{"kty":"EC","crv":"P-384","x":"` + ec.X + `","y":"` + ec.Y + `"}`,
		`{"kty":"EC","crv":"P-256","x":"` + ec.X + `","y":"` + ec.Y + `","d":"` + ed.D + `"}`,
		`{"kty":"OKP","crv":"Ed25519","x":1}`,
		`[]`,
	}
	for _, s := range bad {
		if _, err := ParseJWK([]byte(s)); err == nil {
			t.Errorf("accepted %s", s)
		}
	}
	// kty may be omitted (security.trustedKeys), members other than the key's are ignored.
	k, err := ParseJWK([]byte(`{"id":"root","kid":"root-2026","alg":"ES256","crv":"P-256","x":"` + ec.X + `","y":"` + ec.Y + `"}`))
	if err != nil || k.Kty != "EC" || k.Kid != "root-2026" {
		t.Fatalf("%+v %v", k, err)
	}
	if _, err := ParseJWK([]byte(`{"alg":"EdDSA","x":"` + ed.X + `"}`)); err == nil {
		t.Fatal("key without crv accepted")
	}
	if !ec.SamePublicKey(ec.Public()) || ec.SamePublicKey(ed) {
		t.Fatal("SamePublicKey")
	}
	if len(ec.Thumbprint()) != 43 || ec.Thumbprint() == ed.Thumbprint() {
		t.Fatal("thumbprint")
	}
	if _, err := NewSigner(ec.Public()); err == nil {
		t.Fatal("signer without d")
	}
	if !bytes.Contains(ec.Marshal(), []byte(`"y"`)) || bytes.Contains(ed.Marshal(), []byte(`"y"`)) {
		t.Fatal("marshal")
	}
}
