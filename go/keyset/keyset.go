// Package keyset implements keyset.jws and key authorisation (spec §S16.2): the JWKS of
// operational keys signed by an offline root key, the validity window of each key (nbf ≤ now <
// exp), its op claims (purposes, tenants, issuers, command-type patterns with the
// privileged-type rule) and revocation.
package keyset

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"time"

	"openplayer.dev/go/jcs"
	"openplayer.dev/go/jose"
	"openplayer.dev/go/strictjson"
)

// MaxKeys is the largest number of keys a keyset may hold (§S16.2).
const MaxKeys = 64

// Purposes a key may sign for (keyset schema KeyPurpose).
const (
	PurposeConfig  = "config"
	PurposeCommand = "command"
	PurposeOverlay = "overlay"
)

// Verification failures, named after the reasons of schemas/commands/README.md. Errors
// returned by this package match them with errors.Is; their text is the detail only.
var (
	ErrKeyUnknown    = errors.New("key-unknown")
	ErrKeyRevoked    = errors.New("key-revoked")
	ErrKeyExpired    = errors.New("key-expired")
	ErrNotAuthorised = errors.New("key-not-authorised")
	ErrInvalid       = errors.New("invalid keyset")
)

type kindError struct {
	kind error
	msg  string
}

func (e *kindError) Error() string { return e.msg }
func (e *kindError) Unwrap() error { return e.kind }

// Errorf returns an error that matches kind (errors.Is) and reads as the formatted detail.
func Errorf(kind error, format string, args ...any) error {
	return &kindError{kind: kind, msg: fmt.Sprintf(format, args...)}
}

// Claims is the op member of a key: what it may sign (keyset schema KeyAuthorisation).
type Claims struct {
	Purposes []string `json:"purposes"`
	Tenants  []string `json:"tenants"`
	Issuers  []string `json:"issuers,omitempty"`
	Types    []string `json:"types,omitempty"`
}

// Key is an operational key of a keyset.
type Key struct {
	jose.JWK
	Nbf int64  `json:"nbf"`
	Exp int64  `json:"exp"`
	Op  Claims `json:"op"`
}

// Keyset is the payload of keyset.jws (schemas/security/keyset.schema.json).
type Keyset struct {
	Keys []Key  `json:"keys"`
	Iat  *int64 `json:"iat,omitempty"`
}

var (
	issuerPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,253}$`)
	typePattern   = regexp.MustCompile(`^(\*|[a-z][a-z0-9]*(-[a-z0-9]+)*)(\.(\*|[a-z][a-z0-9]*(-[a-z0-9]+)*))*$`)
)

// ValidAt reports whether the key is valid at t: nbf ≤ t < exp (seconds).
func (k *Key) ValidAt(t time.Time) bool {
	s := t.Unix()
	return k.Nbf <= s && s < k.Exp
}

// Find returns the key with kid, or nil.
func (ks *Keyset) Find(kid string) *Key {
	for i := range ks.Keys {
		if ks.Keys[i].Kid == kid {
			return &ks.Keys[i]
		}
	}
	return nil
}

// Check applies the keyset rules of §S16.2 and the keyset schema: 1–64 keys, unique kids (a
// duplicate voids the whole keyset), public signing keys with alg and use sig, nbf < exp, and
// op claims with known purposes, tenants, and issuers and type patterns for command keys.
func (ks *Keyset) Check() error {
	if len(ks.Keys) == 0 || len(ks.Keys) > MaxKeys {
		return Errorf(ErrInvalid, "a keyset holds 1 to %d keys, not %d", MaxKeys, len(ks.Keys))
	}
	if ks.Iat != nil && *ks.Iat < 0 {
		return Errorf(ErrInvalid, "iat must not be negative")
	}
	seen := map[string]bool{}
	for i := range ks.Keys {
		k := &ks.Keys[i]
		where := fmt.Sprintf("keys[%d] (kid %q)", i, k.Kid)
		if k.Kid == "" || len(k.Kid) > 128 {
			return Errorf(ErrInvalid, "%s: kid must be 1–128 characters", where)
		}
		if seen[k.Kid] {
			return Errorf(ErrInvalid, "duplicate kid %q voids the keyset (§S16.2)", k.Kid)
		}
		seen[k.Kid] = true
		if k.Alg == "" || k.Use != "sig" {
			return Errorf(ErrInvalid, "%s: alg and use \"sig\" are required", where)
		}
		if k.IsPrivate() {
			return Errorf(ErrInvalid, "%s: a keyset holds public keys only (d present)", where)
		}
		if err := k.JWK.Check(); err != nil {
			return Errorf(ErrInvalid, "%s: %v", where, err)
		}
		if k.Nbf < 0 || k.Exp <= k.Nbf {
			return Errorf(ErrInvalid, "%s: exp must be later than nbf", where)
		}
		if err := k.Op.check(); err != nil {
			return Errorf(ErrInvalid, "%s: op: %v", where, err)
		}
	}
	return nil
}

func (c Claims) check() error {
	if len(c.Purposes) == 0 || len(c.Tenants) == 0 {
		return errors.New("purposes and tenants are required")
	}
	if err := unique("purposes", c.Purposes); err != nil {
		return err
	}
	for _, p := range c.Purposes {
		if p != PurposeConfig && p != PurposeCommand && p != PurposeOverlay {
			return fmt.Errorf("unknown purpose %q", p)
		}
	}
	if err := unique("tenants", c.Tenants); err != nil {
		return err
	}
	for _, t := range c.Tenants {
		if t == "" {
			return errors.New("empty tenant")
		}
	}
	if slices.Contains(c.Purposes, PurposeCommand) && (len(c.Issuers) == 0 || len(c.Types) == 0) {
		return errors.New("a command key needs issuers and types")
	}
	if c.Issuers != nil && len(c.Issuers) == 0 || c.Types != nil && len(c.Types) == 0 {
		return errors.New("issuers and types must not be empty lists")
	}
	if err := unique("issuers", c.Issuers); err != nil {
		return err
	}
	for _, is := range c.Issuers {
		if !issuerPattern.MatchString(is) {
			return fmt.Errorf("invalid issuer %q", is)
		}
	}
	if err := unique("types", c.Types); err != nil {
		return err
	}
	for _, ty := range c.Types {
		if len(ty) > 64 || !typePattern.MatchString(ty) {
			return fmt.Errorf("invalid command-type pattern %q", ty)
		}
	}
	return nil
}

func unique(name string, list []string) error {
	for i, v := range list {
		if slices.Contains(list[:i], v) {
			return fmt.Errorf("%s: duplicate %q", name, v)
		}
	}
	return nil
}

// Payload returns the canonical JSON (RFC 8785) of the keyset: the bytes keyset.jws carries.
func (ks *Keyset) Payload() ([]byte, error) {
	raw, err := json.Marshal(ks)
	if err != nil {
		return nil, err
	}
	return jcs.Canonicalize(raw)
}

// Sign checks the keyset and signs its canonical JSON with a root key as a compact JWS with an
// attached payload and the protected header {"alg", "kid"} (§S16.2).
func Sign(ks *Keyset, root jose.Signer) (string, error) {
	if err := ks.Check(); err != nil {
		return "", err
	}
	payload, err := ks.Payload()
	if err != nil {
		return "", err
	}
	return jose.SignCompact(root, payload)
}

// Parse decodes a keyset payload strictly (unknown members are rejected, as by the schema's
// additionalProperties false) and checks it.
func Parse(payload []byte) (*Keyset, error) {
	obj, err := strictjson.DecodeObject(payload)
	if err != nil {
		return nil, Errorf(ErrInvalid, "%v", err)
	}
	ks, err := fromMap(obj)
	if err != nil {
		return nil, Errorf(ErrInvalid, "%v", err)
	}
	if err := ks.Check(); err != nil {
		return nil, err
	}
	return ks, nil
}

// Decode parses keyset.jws without verifying its signature (for inspection).
func Decode(compact string) (*Keyset, *jose.JWS, error) {
	j, err := jose.Parse(compact)
	if err != nil {
		return nil, nil, err
	}
	if j.Detached() {
		return nil, nil, fmt.Errorf("%w: keyset.jws carries its payload (attached)", jose.ErrMalformed)
	}
	ks, err := Parse(j.Payload)
	if err != nil {
		return nil, nil, err
	}
	return ks, j, nil
}

// Verify parses keyset.jws, verifies its signature with the root key named by its kid, and
// checks the payload. roots are public keys (security.trustedKeys).
func Verify(compact string, roots []jose.JWK) (*Keyset, error) {
	j, err := jose.Parse(compact)
	if err != nil {
		return nil, err
	}
	if j.Detached() {
		return nil, fmt.Errorf("%w: keyset.jws carries its payload (attached)", jose.ErrMalformed)
	}
	var root *jose.JWK
	for i := range roots {
		if roots[i].Kid != "" && roots[i].Kid == j.Kid {
			root = &roots[i]
			break
		}
	}
	if root == nil {
		return nil, Errorf(ErrKeyUnknown, "keyset signed by %q, which is not a trusted root key", j.Kid)
	}
	if err := j.Verify(*root, nil); err != nil {
		return nil, err
	}
	return Parse(j.Payload)
}

func fromMap(obj map[string]any) (*Keyset, error) {
	for k := range obj {
		if k != "keys" && k != "iat" {
			return nil, fmt.Errorf("unknown member %q", k)
		}
	}
	ks := &Keyset{}
	if v, ok := obj["iat"]; ok {
		n, err := integer("iat", v)
		if err != nil {
			return nil, err
		}
		ks.Iat = &n
	}
	list, ok := obj["keys"].([]any)
	if !ok {
		return nil, errors.New("keys must be an array")
	}
	for i, e := range list {
		m, ok := e.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("keys[%d] must be an object", i)
		}
		for k := range m {
			switch k {
			case "kty", "crv", "x", "y", "kid", "alg", "use", "nbf", "exp", "op":
			default:
				return nil, fmt.Errorf("keys[%d]: unknown member %q", i, k)
			}
		}
		jwk, err := jose.JWKFromMap(m)
		if err != nil {
			return nil, fmt.Errorf("keys[%d]: %v", i, err)
		}
		key := Key{JWK: jwk}
		if key.Nbf, err = integer("nbf", m["nbf"]); err != nil {
			return nil, fmt.Errorf("keys[%d]: %v", i, err)
		}
		if key.Exp, err = integer("exp", m["exp"]); err != nil {
			return nil, fmt.Errorf("keys[%d]: %v", i, err)
		}
		op, ok := m["op"].(map[string]any)
		if !ok {
			return nil, fmt.Errorf("keys[%d]: op must be an object", i)
		}
		if key.Op, err = claimsFromMap(op); err != nil {
			return nil, fmt.Errorf("keys[%d]: op: %v", i, err)
		}
		ks.Keys = append(ks.Keys, key)
	}
	return ks, nil
}

func claimsFromMap(m map[string]any) (Claims, error) {
	var c Claims
	for k, v := range m {
		var dst *[]string
		switch k {
		case "purposes":
			dst = &c.Purposes
		case "tenants":
			dst = &c.Tenants
		case "issuers":
			dst = &c.Issuers
		case "types":
			dst = &c.Types
		default:
			return c, fmt.Errorf("unknown member %q", k)
		}
		list, ok := v.([]any)
		if !ok {
			return c, fmt.Errorf("%s must be an array of strings", k)
		}
		*dst = []string{}
		for _, e := range list {
			s, ok := e.(string)
			if !ok {
				return c, fmt.Errorf("%s must be an array of strings", k)
			}
			*dst = append(*dst, s)
		}
	}
	return c, nil
}

func integer(name string, v any) (int64, error) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, fmt.Errorf("%s must be an integer (NumericDate)", name)
	}
	i, err := strconv.ParseInt(string(n), 10, 64)
	if err != nil || i < 0 {
		return 0, fmt.Errorf("%s must be a non-negative integer (NumericDate), got %s", name, n)
	}
	return i, nil
}
