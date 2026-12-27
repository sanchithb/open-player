// Package jose implements the JSON Web Key and JSON Web Signature subset that OpenPlayer uses
// (spec §S4.3, §S12.2, §S16.2): Ed25519 (alg EdDSA, RFC 8037) and ECDSA P-256 with SHA-256
// (alg ES256, RFC 7518, raw R‖S signatures), compact serialisation with an attached payload
// (keyset.jws) or a detached, unencoded payload (RFC 7797 b64:false, for configurations,
// commands and overlays).
package jose

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"

	"openplayer.dev/go/strictjson"
)

// Algorithms (§S16.2).
const (
	EdDSA = "EdDSA"
	ES256 = "ES256"
)

// b64 is base64url without padding; Strict rejects non-zero trailing bits, so each value has
// exactly one encoding.
var b64 = base64.RawURLEncoding.Strict()

// JWK is a public or private signing key (RFC 7517): kty OKP + crv Ed25519 or kty EC + crv
// P-256. D is set only in private keys. Members other than these are ignored when parsing.
type JWK struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	Alg string `json:"alg,omitempty"`
	Use string `json:"use,omitempty"`
	Kid string `json:"kid,omitempty"`
	X   string `json:"x"`
	Y   string `json:"y,omitempty"`
	D   string `json:"d,omitempty"`
}

// ParseJWK decodes a JWK (strict JSON) and checks it (Check). A missing kty is inferred from
// crv or alg, as security.trustedKeys allows (config schema ConfigTrustedKey).
func ParseJWK(data []byte) (JWK, error) {
	obj, err := strictjson.DecodeObject(data)
	if err != nil {
		return JWK{}, fmt.Errorf("decode JWK: %w", err)
	}
	return JWKFromMap(obj)
}

// JWKFromMap reads the key members of a decoded JSON object (other members are ignored).
func JWKFromMap(obj map[string]any) (JWK, error) {
	str := func(name string) (string, error) {
		v, ok := obj[name]
		if !ok || v == nil {
			return "", nil
		}
		s, ok := v.(string)
		if !ok {
			return "", fmt.Errorf("JWK member %q must be a string", name)
		}
		return s, nil
	}
	var k JWK
	for _, f := range []struct {
		name string
		dst  *string
	}{{"kty", &k.Kty}, {"crv", &k.Crv}, {"alg", &k.Alg}, {"use", &k.Use}, {"kid", &k.Kid}, {"x", &k.X}, {"y", &k.Y}, {"d", &k.D}} {
		s, err := str(f.name)
		if err != nil {
			return JWK{}, err
		}
		*f.dst = s
	}
	if k.Kty == "" {
		switch {
		case k.Crv == "Ed25519" || (k.Crv == "" && k.Alg == EdDSA):
			k.Kty = "OKP"
		case k.Crv == "P-256" || (k.Crv == "" && k.Alg == ES256):
			k.Kty = "EC"
		}
	}
	if err := k.Check(); err != nil {
		return JWK{}, err
	}
	return k, nil
}

// Check verifies the members: key type, curve and algorithm agree, coordinates have the right
// size and lie on the curve, use is sig when present, and d (if any) matches the public key.
func (k JWK) Check() error {
	if k.Use != "" && k.Use != "sig" {
		return fmt.Errorf("JWK use %q: only sig keys are supported", k.Use)
	}
	switch k.Kty {
	case "OKP":
		if k.Crv != "Ed25519" {
			return fmt.Errorf("JWK kty OKP needs crv Ed25519, got %q", k.Crv)
		}
		if k.Alg != "" && k.Alg != EdDSA {
			return fmt.Errorf("an Ed25519 JWK has alg EdDSA, got %q", k.Alg)
		}
		if k.Y != "" {
			return errors.New("an Ed25519 JWK has no y")
		}
		if _, err := k.ed25519Public(); err != nil {
			return err
		}
		if k.D != "" {
			if _, err := k.ed25519Private(); err != nil {
				return err
			}
		}
	case "EC":
		if k.Crv != "P-256" {
			return fmt.Errorf("JWK kty EC needs crv P-256, got %q", k.Crv)
		}
		if k.Alg != "" && k.Alg != ES256 {
			return fmt.Errorf("a P-256 JWK has alg ES256, got %q", k.Alg)
		}
		if _, err := k.ecdsaPublic(); err != nil {
			return err
		}
		if k.D != "" {
			if _, err := k.ecdsaPrivate(); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("unsupported JWK kty %q (OKP/Ed25519 or EC/P-256)", k.Kty)
	}
	return nil
}

// Algorithm returns alg, or the algorithm implied by the key type.
func (k JWK) Algorithm() string {
	if k.Alg != "" {
		return k.Alg
	}
	switch k.Kty {
	case "OKP":
		return EdDSA
	case "EC":
		return ES256
	}
	return ""
}

// IsPrivate reports whether the key holds its private part.
func (k JWK) IsPrivate() bool { return k.D != "" }

// Public returns the key without its private part.
func (k JWK) Public() JWK {
	k.D = ""
	return k
}

// Thumbprint is the RFC 7638 JWK thumbprint (SHA-256, base64url) of the public key.
func (k JWK) Thumbprint() string {
	var canon string
	if k.Kty == "EC" {
		canon = fmt.Sprintf(`{"crv":%q,"kty":%q,"x":%q,"y":%q}`, k.Crv, k.Kty, k.X, k.Y)
	} else {
		canon = fmt.Sprintf(`{"crv":%q,"kty":%q,"x":%q}`, k.Crv, k.Kty, k.X)
	}
	sum := sha256.Sum256([]byte(canon))
	return b64.EncodeToString(sum[:])
}

// SamePublicKey reports whether two keys have the same public key material.
func (k JWK) SamePublicKey(o JWK) bool {
	return k.Kty == o.Kty && k.Crv == o.Crv && k.X == o.X && k.Y == o.Y
}

// Marshal returns the indented JSON of the key with a trailing newline.
func (k JWK) Marshal() []byte {
	b, _ := json.MarshalIndent(k, "", "  ")
	return append(b, '\n')
}

func decodeCoord(name, v string) ([]byte, error) {
	b, err := b64.DecodeString(v)
	if err != nil || len(b) != 32 {
		return nil, fmt.Errorf("JWK %s must be 32 bytes of base64url without padding", name)
	}
	return b, nil
}

func (k JWK) ed25519Public() (ed25519.PublicKey, error) {
	x, err := decodeCoord("x", k.X)
	if err != nil {
		return nil, err
	}
	return ed25519.PublicKey(x), nil
}

func (k JWK) ed25519Private() (ed25519.PrivateKey, error) {
	d, err := decodeCoord("d", k.D)
	if err != nil {
		return nil, err
	}
	priv := ed25519.NewKeyFromSeed(d)
	if b64.EncodeToString(priv.Public().(ed25519.PublicKey)) != k.X {
		return nil, errors.New("JWK d does not match x")
	}
	return priv, nil
}

func (k JWK) ecdsaPublic() (*ecdsa.PublicKey, error) {
	x, err := decodeCoord("x", k.X)
	if err != nil {
		return nil, err
	}
	y, err := decodeCoord("y", k.Y)
	if err != nil {
		return nil, err
	}
	pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), append(append([]byte{4}, x...), y...))
	if err != nil {
		return nil, fmt.Errorf("JWK x/y is not a P-256 point: %w", err)
	}
	return pub, nil
}

func (k JWK) ecdsaPrivate() (*ecdsa.PrivateKey, error) {
	d, err := decodeCoord("d", k.D)
	if err != nil {
		return nil, err
	}
	priv, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), d)
	if err != nil {
		return nil, fmt.Errorf("JWK d: %w", err)
	}
	pub, err := priv.PublicKey.Bytes()
	if err != nil {
		return nil, err
	}
	if b64.EncodeToString(pub[1:33]) != k.X || b64.EncodeToString(pub[33:]) != k.Y {
		return nil, errors.New("JWK d does not match x and y")
	}
	return priv, nil
}

// GenerateEd25519 creates an Ed25519 key pair (alg EdDSA, use sig).
func GenerateEd25519(kid string) (JWK, error) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return JWK{}, err
	}
	return Ed25519FromSeed(kid, priv.Seed())
}

// Ed25519FromSeed builds the private JWK of an Ed25519 seed (32 bytes).
func Ed25519FromSeed(kid string, seed []byte) (JWK, error) {
	if len(seed) != ed25519.SeedSize {
		return JWK{}, errors.New("an Ed25519 seed is 32 bytes")
	}
	priv := ed25519.NewKeyFromSeed(seed)
	return JWK{Kty: "OKP", Crv: "Ed25519", Alg: EdDSA, Use: "sig", Kid: kid,
		X: b64.EncodeToString(priv.Public().(ed25519.PublicKey)), D: b64.EncodeToString(seed)}, nil
}

// GenerateP256 creates an ECDSA P-256 key pair (alg ES256, use sig).
func GenerateP256(kid string) (JWK, error) {
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return JWK{}, err
	}
	d, err := priv.Bytes()
	if err != nil {
		return JWK{}, err
	}
	return P256FromScalar(kid, d)
}

// P256FromScalar builds the private JWK of a P-256 private scalar (32 bytes, big-endian).
func P256FromScalar(kid string, d []byte) (JWK, error) {
	priv, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), d)
	if err != nil {
		return JWK{}, err
	}
	pub, err := priv.PublicKey.Bytes()
	if err != nil {
		return JWK{}, err
	}
	return JWK{Kty: "EC", Crv: "P-256", Alg: ES256, Use: "sig", Kid: kid,
		X: b64.EncodeToString(pub[1:33]), Y: b64.EncodeToString(pub[33:]), D: b64.EncodeToString(d)}, nil
}
