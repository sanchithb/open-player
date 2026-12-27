package jose

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/asn1"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strings"

	"openplayer.dev/go/strictjson"
)

// Errors of parsing and verification. They wrap the details, so use errors.Is.
var (
	ErrMalformed    = errors.New("malformed JWS")
	ErrAlgorithm    = errors.New("unsupported JWS alg")
	ErrCritical     = errors.New("unsupported or inconsistent JWS crit")
	ErrKeyMismatch  = errors.New("the key cannot verify this alg")
	ErrBadSignature = errors.New("JWS signature does not verify")
)

// Signer signs JWS signing input. File-based keys use NewSigner; a KMS or HSM implements the
// same interface.
type Signer interface {
	Algorithm() string // EdDSA or ES256
	KeyID() string
	Sign(signingInput []byte) ([]byte, error)
}

type keySigner struct {
	alg, kid string
	ed       ed25519.PrivateKey
	ec       *ecdsa.PrivateKey
}

// NewSigner returns a Signer for a private JWK.
func NewSigner(k JWK) (Signer, error) {
	if err := k.Check(); err != nil {
		return nil, err
	}
	if !k.IsPrivate() {
		return nil, fmt.Errorf("key %q has no private part (d)", k.Kid)
	}
	s := &keySigner{alg: k.Algorithm(), kid: k.Kid}
	var err error
	if k.Kty == "OKP" {
		s.ed, err = k.ed25519Private()
	} else {
		s.ec, err = k.ecdsaPrivate()
	}
	if err != nil {
		return nil, err
	}
	return s, nil
}

func (s *keySigner) Algorithm() string { return s.alg }
func (s *keySigner) KeyID() string     { return s.kid }

// Sign returns an Ed25519 signature, or a deterministic (RFC 6979) ES256 signature as the
// 64-byte R‖S that JWS uses (RFC 7518 §3.4).
func (s *keySigner) Sign(input []byte) ([]byte, error) {
	if s.ed != nil {
		return ed25519.Sign(s.ed, input), nil
	}
	digest := sha256.Sum256(input)
	der, err := s.ec.Sign(nil, digest[:], crypto.SHA256)
	if err != nil {
		return nil, err
	}
	var rs struct{ R, S *big.Int }
	if rest, err := asn1.Unmarshal(der, &rs); err != nil || len(rest) != 0 {
		return nil, errors.New("ES256: unexpected signature encoding")
	}
	out := make([]byte, 64)
	rs.R.FillBytes(out[:32])
	rs.S.FillBytes(out[32:])
	return out, nil
}

// VerifySignature checks sig over input with the public part of k, for alg.
func (k JWK) VerifySignature(alg string, input, sig []byte) error {
	if alg != k.Algorithm() {
		return fmt.Errorf("%w: key %q is %s, the JWS says %s", ErrKeyMismatch, k.Kid, k.Algorithm(), alg)
	}
	switch k.Kty {
	case "OKP":
		pub, err := k.ed25519Public()
		if err != nil {
			return err
		}
		if len(sig) != ed25519.SignatureSize || !ed25519.Verify(pub, input, sig) {
			return ErrBadSignature
		}
		return nil
	case "EC":
		pub, err := k.ecdsaPublic()
		if err != nil {
			return err
		}
		if len(sig) != 64 {
			return ErrBadSignature
		}
		digest := sha256.Sum256(input)
		r, s := new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])
		if !ecdsa.Verify(pub, digest[:], r, s) {
			return ErrBadSignature
		}
		return nil
	}
	return fmt.Errorf("%w: kty %q", ErrKeyMismatch, k.Kty)
}

// Header is the protected header OpenPlayer writes: alg and kid, plus b64 false and crit
// ["b64"] for detached, unencoded payloads. Member order is alg, kid, b64, crit (the order of
// the signed examples in schemas/examples).
type Header struct {
	Alg  string   `json:"alg"`
	Kid  string   `json:"kid,omitempty"`
	B64  *bool    `json:"b64,omitempty"`
	Crit []string `json:"crit,omitempty"`
}

func marshalHeader(h Header) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(h); err != nil {
		return "", err
	}
	return b64.EncodeToString(bytes.TrimSuffix(buf.Bytes(), []byte("\n"))), nil
}

// SignDetached signs payload as a compact JWS with a detached, unencoded payload (RFC 7515
// Appendix F, RFC 7797): BASE64URL(header) + ".." + BASE64URL(signature), where the signing
// input is ASCII(BASE64URL(header)) || "." || payload.
func SignDetached(s Signer, payload []byte) (string, error) {
	f := false
	h, err := marshalHeader(Header{Alg: s.Algorithm(), Kid: s.KeyID(), B64: &f, Crit: []string{"b64"}})
	if err != nil {
		return "", err
	}
	input := make([]byte, 0, len(h)+1+len(payload))
	input = append(append(append(input, h...), '.'), payload...)
	sig, err := s.Sign(input)
	if err != nil {
		return "", err
	}
	return h + ".." + b64.EncodeToString(sig), nil
}

// SignCompact signs payload as a compact JWS with an attached, base64url-encoded payload
// (protected header {"alg", "kid"}); keyset.jws uses this form (§S16.2).
func SignCompact(s Signer, payload []byte) (string, error) {
	h, err := marshalHeader(Header{Alg: s.Algorithm(), Kid: s.KeyID()})
	if err != nil {
		return "", err
	}
	input := h + "." + b64.EncodeToString(payload)
	sig, err := s.Sign([]byte(input))
	if err != nil {
		return "", err
	}
	return input + "." + b64.EncodeToString(sig), nil
}

// JWS is a parsed compact serialisation.
type JWS struct {
	Alg          string
	Kid          string
	B64          bool           // false for an unencoded payload (RFC 7797)
	Header       map[string]any // the whole protected header
	ProtectedB64 string
	PayloadB64   string // "" when the payload is detached
	Payload      []byte // the decoded attached payload, nil when detached
	Signature    []byte
}

// Detached reports whether the payload is not carried in the serialisation.
func (j *JWS) Detached() bool { return j.PayloadB64 == "" }

// Parse parses a compact JWS (surrounding whitespace is ignored) and checks the protected
// header: strict JSON without duplicate members, alg EdDSA or ES256, b64 a boolean, crit a
// non-empty list of understood names that are present in the header (only b64 is
// understood), and b64 false only together with crit ["b64"] (RFC 7797 §6). An unencoded
// payload must be detached.
func Parse(compact string) (*JWS, error) {
	parts := strings.Split(strings.TrimSpace(compact), ".")
	if len(parts) != 3 || parts[0] == "" || parts[2] == "" {
		return nil, fmt.Errorf("%w: expected three dot-separated parts", ErrMalformed)
	}
	hb, err := b64.DecodeString(parts[0])
	if err != nil {
		return nil, fmt.Errorf("%w: protected header is not base64url: %v", ErrMalformed, err)
	}
	hv, err := strictjson.DecodeObject(hb)
	if err != nil {
		return nil, fmt.Errorf("%w: protected header: %v", ErrMalformed, err)
	}
	sig, err := b64.DecodeString(parts[2])
	if err != nil {
		return nil, fmt.Errorf("%w: signature is not base64url: %v", ErrMalformed, err)
	}
	j := &JWS{Header: hv, ProtectedB64: parts[0], PayloadB64: parts[1], Signature: sig, B64: true}
	alg, _ := hv["alg"].(string)
	if alg != EdDSA && alg != ES256 {
		return nil, fmt.Errorf("%w: %v", ErrAlgorithm, hv["alg"])
	}
	j.Alg = alg
	if kid, ok := hv["kid"]; ok {
		s, ok := kid.(string)
		if !ok {
			return nil, fmt.Errorf("%w: kid must be a string", ErrMalformed)
		}
		j.Kid = s
	}
	if v, ok := hv["b64"]; ok {
		b, ok := v.(bool)
		if !ok {
			return nil, fmt.Errorf("%w: b64 must be a boolean", ErrCritical)
		}
		j.B64 = b
	}
	var crit []string
	if v, ok := hv["crit"]; ok {
		list, ok := v.([]any)
		if !ok || len(list) == 0 {
			return nil, fmt.Errorf("%w: crit must be a non-empty array", ErrCritical)
		}
		for _, e := range list {
			name, ok := e.(string)
			if !ok || slices.Contains(crit, name) {
				return nil, fmt.Errorf("%w: crit entries must be unique strings", ErrCritical)
			}
			if name != "b64" {
				return nil, fmt.Errorf("%w: extension %q is not understood", ErrCritical, name)
			}
			if _, present := hv[name]; !present {
				return nil, fmt.Errorf("%w: crit lists %q, which the header lacks", ErrCritical, name)
			}
			crit = append(crit, name)
		}
	}
	if !j.B64 && !slices.Contains(crit, "b64") {
		return nil, fmt.Errorf(`%w: b64 false requires crit ["b64"] (RFC 7797 §6)`, ErrCritical)
	}
	if j.PayloadB64 != "" {
		if !j.B64 {
			return nil, fmt.Errorf("%w: an unencoded payload must be detached", ErrMalformed)
		}
		if j.Payload, err = b64.DecodeString(j.PayloadB64); err != nil {
			return nil, fmt.Errorf("%w: payload is not base64url: %v", ErrMalformed, err)
		}
	}
	return j, nil
}

// SigningInput returns the JWS signing input. For a detached JWS, payload is the detached
// payload; for an attached one it is ignored.
func (j *JWS) SigningInput(payload []byte) []byte {
	var body []byte
	switch {
	case !j.Detached():
		body = []byte(j.PayloadB64)
	case j.B64:
		body = []byte(b64.EncodeToString(payload))
	default:
		body = payload
	}
	out := make([]byte, 0, len(j.ProtectedB64)+1+len(body))
	return append(append(append(out, j.ProtectedB64...), '.'), body...)
}

// Verify checks the signature with key. payload is the detached payload (ignored when the
// payload is attached).
func (j *JWS) Verify(key JWK, payload []byte) error {
	return key.VerifySignature(j.Alg, j.SigningInput(payload), j.Signature)
}

// EncodeSegment returns BASE64URL(b) without padding.
func EncodeSegment(b []byte) string { return b64.EncodeToString(b) }

// DecodeSegment decodes base64url without padding (strict).
func DecodeSegment(s string) ([]byte, error) { return b64.DecodeString(s) }
