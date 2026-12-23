package keys

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestGenerateSignVerifyRoundTrip(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "conformance", "fixtures", "keys") // created on demand
	priv, pub, err := Generate("test-cfg-2026", rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	privPath, pubPath, err := WriteFiles(dir, priv, pub)
	if err != nil {
		t.Fatal(err)
	}
	privData, _ := os.ReadFile(privPath)
	pubData, _ := os.ReadFile(pubPath)
	pk, err := Parse(privData)
	if err != nil {
		t.Fatal(err)
	}
	pubk, err := Parse(pubData)
	if err != nil {
		t.Fatal(err)
	}
	if pubk.D != "" || strings.Contains(string(pubData), `"d"`) {
		t.Fatal("public JWK contains d")
	}
	for _, k := range []JWK{pk, pubk} {
		if k.Kty != "OKP" || k.Crv != "Ed25519" || k.Alg != "EdDSA" || k.Kid != "test-cfg-2026" || k.Use != "sig" {
			t.Fatalf("unexpected JWK members: %+v", k)
		}
	}
	b64url := regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	if !b64url.MatchString(pk.X) || !b64url.MatchString(pk.D) || len(pk.X) != 43 || len(pk.D) != 43 {
		t.Fatalf("x/d must be unpadded base64url of 32 bytes: %q %q", pk.X, pk.D)
	}
	signer, err := pk.PrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := pubk.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	msg := []byte("detached JWS signing input")
	sig := ed25519.Sign(signer, msg)
	if !ed25519.Verify(verifier, msg, sig) {
		t.Fatal("signature does not verify with the public JWK")
	}
	if ed25519.Verify(verifier, append(msg, '!'), sig) {
		t.Fatal("signature verifies a different message")
	}
	if pk.Thumbprint() != pubk.Thumbprint() || len(pk.Thumbprint()) != 43 {
		t.Fatal("thumbprint must depend on the public members only")
	}
}

func TestWriteFilesRefusesToOverwrite(t *testing.T) {
	dir := t.TempDir()
	priv, pub, _ := Generate("test-root-2026", rand.Reader)
	if _, _, err := WriteFiles(dir, priv, pub); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(filepath.Join(dir, "test-root-2026.private.jwk.json"))
	priv2, pub2, _ := Generate("test-root-2026", rand.Reader)
	if _, _, err := WriteFiles(dir, priv2, pub2); !errors.Is(err, ErrExists) {
		t.Fatalf("expected ErrExists, got %v", err)
	}
	after, _ := os.ReadFile(filepath.Join(dir, "test-root-2026.private.jwk.json"))
	if string(before) != string(after) {
		t.Fatal("existing private key was modified")
	}
	// Only the public half present: still refused, nothing written.
	dir2 := t.TempDir()
	_, pubName := FileNames("k1")
	os.WriteFile(filepath.Join(dir2, pubName), []byte("{}"), 0o644)
	p, q, _ := Generate("k1", rand.Reader)
	if _, _, err := WriteFiles(dir2, p, q); !errors.Is(err, ErrExists) {
		t.Fatalf("expected ErrExists, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir2, "k1.private.jwk.json")); err == nil {
		t.Fatal("private key written although the public file existed")
	}
}

func TestKidValidation(t *testing.T) {
	for _, kid := range []string{"", "-x", ".hidden", "a/b", `a\b`, "a:b", "with space", strings.Repeat("a", 65)} {
		if _, _, err := Generate(kid, rand.Reader); err == nil {
			t.Errorf("kid %q accepted", kid)
		}
	}
	for _, kid := range []string{"cfg-2027-01", "test-ovl-2026", "A.b_c-9", strings.Repeat("a", 64)} {
		if _, _, err := Generate(kid, rand.Reader); err != nil {
			t.Errorf("kid %q rejected: %v", kid, err)
		}
	}
}

func TestParseRejectsMismatchedPrivateKey(t *testing.T) {
	a, _, _ := Generate("a", rand.Reader)
	b, _, _ := Generate("b", rand.Reader)
	a.D = b.D
	if _, err := a.PrivateKey(); err == nil {
		t.Fatal("d of another key accepted")
	}
	if _, err := Parse([]byte(`{"kty":"EC","crv":"P-256","alg":"ES256","use":"sig","kid":"x","x":"AA"}`)); err == nil {
		t.Fatal("non-Ed25519 key accepted")
	}
}
