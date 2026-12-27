package configsig

import (
	"strings"
	"testing"
	"time"

	"openplayer.dev/go/jose"
	"openplayer.dev/go/keyset"
)

func gen(t *testing.T, kid string, ec bool) jose.JWK {
	t.Helper()
	var k jose.JWK
	var err error
	if ec {
		k, err = jose.GenerateP256(kid)
	} else {
		k, err = jose.GenerateEd25519(kid)
	}
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestVerify(t *testing.T) {
	root := gen(t, "root-1", false)
	cfg := gen(t, "cfg-1", false)
	cfgEC := gen(t, "cfg-ec", true)
	cmd := gen(t, "cmd-1", false)
	ks := &keyset.Keyset{Keys: []keyset.Key{
		{JWK: cfg.Public(), Nbf: 1000, Exp: 2000, Op: keyset.Claims{Purposes: []string{"config"}, Tenants: []string{"t1"}}},
		{JWK: cfgEC.Public(), Nbf: 1000, Exp: 2000, Op: keyset.Claims{Purposes: []string{"config", "overlay"}, Tenants: []string{"t1", "t2"}}},
		{JWK: cmd.Public(), Nbf: 1000, Exp: 2000, Op: keyset.Claims{Purposes: []string{"command"}, Tenants: []string{"t1"}, Issuers: []string{"i"}, Types: []string{"*"}}},
	}}
	trust := &keyset.Trust{Roots: []jose.JWK{root.Public()}, Keyset: ks}
	body := []byte("{\"version\": 1}\r\n")
	now := time.Unix(1500, 0)
	sign := func(k jose.JWK) string {
		s, err := jose.NewSigner(k)
		if err != nil {
			t.Fatal(err)
		}
		sig, err := Sign(body, s)
		if err != nil {
			t.Fatal(err)
		}
		return sig
	}
	for _, k := range []jose.JWK{cfg, cfgEC} {
		if r := Verify(body, sign(k), trust, "t1", now); !r.OK() || r.Root || r.Kid != k.Kid || len(r.Warnings) != 0 {
			t.Fatalf("%s: %+v", k.Kid, r)
		}
	}
	if r := Verify(body, sign(root), trust, "t1", now); !r.OK() || !r.Root {
		t.Fatalf("root: %+v", r)
	}
	if r := Verify(body, sign(cfgEC), trust, "t2", now); !r.OK() {
		t.Fatalf("second tenant: %+v", r)
	}
	cases := []struct {
		name, sig, tenant string
		now               time.Time
		trust             *keyset.Trust
		reason            string
	}{
		{"missing", "", "t1", now, trust, ReasonSignatureMissing},
		{"garbage", "x.y.z", "t1", now, trust, ReasonSignatureInvalid},
		{"other tenant", sign(cfg), "t2", now, trust, ReasonKeyNotAuthorised},
		{"command key", sign(cmd), "t1", now, trust, ReasonKeyNotAuthorised},
		{"not yet valid", sign(cfg), "t1", time.Unix(999, 0), trust, ReasonKeyExpired},
		{"expired", sign(cfg), "t1", time.Unix(2000, 0), trust, ReasonKeyExpired},
		{"revoked", sign(cfg), "t1", now, &keyset.Trust{Roots: trust.Roots, Keyset: ks, Revoked: []string{"cfg-1"}}, ReasonKeyRevoked},
		{"no keyset", sign(cfg), "t1", now, &keyset.Trust{Roots: trust.Roots}, ReasonKeyUnknown},
		{"unknown kid", sign(gen(t, "cfg-x", false)), "t1", now, trust, ReasonKeyUnknown},
	}
	for _, c := range cases {
		if r := Verify(body, c.sig, c.trust, c.tenant, c.now); r.Reason != c.reason {
			t.Errorf("%s: got %+v, want %s", c.name, r, c.reason)
		}
	}
	// One changed byte, an attached payload.
	if r := Verify(append([]byte{}, body[:len(body)-1]...), sign(cfg), trust, "t1", now); r.Reason != ReasonSignatureInvalid {
		t.Fatalf("modified body: %+v", r)
	}
	s, _ := jose.NewSigner(cfg)
	attached, _ := jose.SignCompact(s, body)
	if r := Verify(body, attached, trust, "t1", now); r.Reason != ReasonSignatureInvalid {
		t.Fatalf("attached: %+v", r)
	}
	// A detached JWS without b64 (encoded payload) is accepted with a warning, like the packages do.
	p := strings.Split(attached, ".")
	if r := Verify(body, p[0]+".."+p[2], trust, "t1", now); !r.OK() || len(r.Warnings) != 1 {
		t.Fatalf("encoded payload: %+v", r)
	}
}
