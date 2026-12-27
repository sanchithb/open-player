// Package keys generates and reads the Ed25519 signing keys of OpenPlayer (spec §S16.2) as
// JSON Web Keys: RFC 8037 (OKP, Ed25519), alg EdDSA, base64url without padding.
package keys

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
)

// JWK is an Ed25519 JSON Web Key. D is empty in a public key.
type JWK struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	Alg string `json:"alg"`
	Use string `json:"use"`
	Kid string `json:"kid"`
	X   string `json:"x"`
	D   string `json:"d,omitempty"`
}

// KidPattern restricts key IDs to characters that are safe in file names on every OS:
// 1–64 characters from [A-Za-z0-9._-], starting with a letter or digit.
var KidPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

var b64 = base64.RawURLEncoding

// Generate creates a key pair with entropy from rand (crypto/rand.Reader in production).
func Generate(kid string, rand io.Reader) (private, public JWK, err error) {
	if !KidPattern.MatchString(kid) {
		return JWK{}, JWK{}, fmt.Errorf("invalid kid %q: use 1-64 characters from [A-Za-z0-9._-], starting with a letter or digit", kid)
	}
	pub, priv, err := ed25519.GenerateKey(rand)
	if err != nil {
		return JWK{}, JWK{}, fmt.Errorf("generate Ed25519 key: %w", err)
	}
	public = JWK{Kty: "OKP", Crv: "Ed25519", Alg: "EdDSA", Use: "sig", Kid: kid, X: b64.EncodeToString(pub)}
	private = public
	private.D = b64.EncodeToString(priv.Seed())
	return private, public, nil
}

// Thumbprint is the RFC 7638 JWK thumbprint (SHA-256, base64url) of the public key.
func (k JWK) Thumbprint() string {
	canon := fmt.Sprintf(`{"crv":%q,"kty":%q,"x":%q}`, k.Crv, k.Kty, k.X)
	sum := sha256.Sum256([]byte(canon))
	return b64.EncodeToString(sum[:])
}

// Marshal returns the indented JSON of the key with a trailing newline.
func (k JWK) Marshal() []byte {
	b, _ := json.MarshalIndent(k, "", "  ")
	return append(b, '\n')
}

// FileNames returns the private and public key file names for kid.
func FileNames(kid string) (private, public string) {
	return kid + ".private.jwk.json", kid + ".public.jwk.json"
}

// ErrExists reports that a key file is already present; nothing was written.
var ErrExists = errors.New("key file already exists")

// WriteFiles writes <kid>.private.jwk.json (mode 0600) and <kid>.public.jwk.json (0644)
// into dir, creating dir when needed. It never overwrites: if either file exists, it
// writes nothing and returns an error wrapping ErrExists.
func WriteFiles(dir string, private, public JWK) (privatePath, publicPath string, err error) {
	return WritePair(dir, private.Kid, private.Marshal(), public.Marshal())
}

// WritePair writes the serialised private and public halves of key kid like WriteFiles does
// (used for keys of every algorithm).
func WritePair(dir, kid string, private, public []byte) (privatePath, publicPath string, err error) {
	privName, pubName := FileNames(kid)
	privatePath, publicPath = filepath.Join(dir, privName), filepath.Join(dir, pubName)
	for _, p := range []string{privatePath, publicPath} {
		if _, err := os.Lstat(p); err == nil {
			return "", "", fmt.Errorf("%w: %s (refusing to overwrite)", ErrExists, p)
		} else if !errors.Is(err, fs.ErrNotExist) {
			return "", "", err
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", "", err
	}
	if err := writeExclusive(privatePath, private, 0o600); err != nil {
		return "", "", err
	}
	if err := writeExclusive(publicPath, public, 0o644); err != nil {
		_ = os.Remove(privatePath) // keep the pair atomic from the caller's point of view
		return "", "", err
	}
	return privatePath, publicPath, nil
}

func writeExclusive(path string, data []byte, perm fs.FileMode) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("%w: %s (refusing to overwrite)", ErrExists, path)
		}
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// Parse decodes a JWK and checks that it is an Ed25519 signing key.
func Parse(data []byte) (JWK, error) {
	var k JWK
	dec := json.NewDecoder(bytesReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&k); err != nil {
		return JWK{}, fmt.Errorf("decode JWK: %w", err)
	}
	if k.Kty != "OKP" || k.Crv != "Ed25519" || k.Alg != "EdDSA" {
		return JWK{}, fmt.Errorf("not an Ed25519 EdDSA key (kty %q, crv %q, alg %q)", k.Kty, k.Crv, k.Alg)
	}
	if x, err := b64.DecodeString(k.X); err != nil || len(x) != ed25519.PublicKeySize {
		return JWK{}, fmt.Errorf("x must be %d bytes of base64url without padding", ed25519.PublicKeySize)
	}
	if k.D != "" {
		if d, err := b64.DecodeString(k.D); err != nil || len(d) != ed25519.SeedSize {
			return JWK{}, fmt.Errorf("d must be %d bytes of base64url without padding", ed25519.SeedSize)
		}
	}
	return k, nil
}

// PublicKey returns the Ed25519 public key.
func (k JWK) PublicKey() (ed25519.PublicKey, error) {
	x, err := b64.DecodeString(k.X)
	if err != nil || len(x) != ed25519.PublicKeySize {
		return nil, errors.New("invalid x")
	}
	return ed25519.PublicKey(x), nil
}

// PrivateKey returns the Ed25519 private key and checks that it matches x.
func (k JWK) PrivateKey() (ed25519.PrivateKey, error) {
	d, err := b64.DecodeString(k.D)
	if err != nil || len(d) != ed25519.SeedSize {
		return nil, errors.New("invalid or missing d")
	}
	priv := ed25519.NewKeyFromSeed(d)
	if b64.EncodeToString(priv.Public().(ed25519.PublicKey)) != k.X {
		return nil, errors.New("d does not match x")
	}
	return priv, nil
}
