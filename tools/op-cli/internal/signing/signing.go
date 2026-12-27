// Package signing holds the file-level helpers of op-cli's signing commands (keys keyset,
// config sign/verify, command sign/verify): reading keys and keysets, building the trust a
// verifier uses, parsing times, and the keyset specification read by `keys keyset`. The
// cryptography and the signature profiles live in the shared module openplayer.dev/go.
package signing

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"openplayer.dev/go/jose"
	"openplayer.dev/go/keyset"
	"openplayer.dev/go/strictjson"
)

// ParseTime reads "now", Unix seconds, or an RFC 3339 date-time.
func ParseTime(s string, now time.Time) (time.Time, error) {
	s = strings.TrimSpace(s)
	if s == "now" {
		return now, nil
	}
	if n, err := strconv.ParseInt(s, 10, 64); err == nil {
		return time.Unix(n, 0).UTC(), nil
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, fmt.Errorf("%q is neither \"now\", Unix seconds nor an RFC 3339 date-time", s)
	}
	return t, nil
}

// ReadJWK reads a JWK file.
func ReadJWK(path string) (jose.JWK, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return jose.JWK{}, err
	}
	k, err := jose.ParseJWK(data)
	if err != nil {
		return jose.JWK{}, fmt.Errorf("%s: %w", path, err)
	}
	return k, nil
}

// ReadSigner reads a private JWK file and returns its signer.
func ReadSigner(path string) (jose.Signer, jose.JWK, error) {
	k, err := ReadJWK(path)
	if err != nil {
		return nil, jose.JWK{}, err
	}
	if !k.IsPrivate() {
		return nil, jose.JWK{}, fmt.Errorf("%s: not a private key (no d)", path)
	}
	if k.Kid == "" {
		return nil, jose.JWK{}, fmt.Errorf("%s: the key has no kid", path)
	}
	s, err := jose.NewSigner(k)
	if err != nil {
		return nil, jose.JWK{}, fmt.Errorf("%s: %w", path, err)
	}
	return s, k, nil
}

// TrustOptions name the files a verifier trusts.
type TrustOptions struct {
	Trusted     []string // public JWK files of root keys (security.trustedKeys)
	Keyset      string   // keyset.jws, verified with the trusted keys
	KeysetJSON  string   // an unsigned keyset document, trusted as is (testing only)
	Revoked     []string // kids (security.revokedKids)
	ValidateSet func(payload []byte) error
}

// LoadTrust builds the trust of a verifier from files.
func LoadTrust(o TrustOptions) (*keyset.Trust, error) {
	t := &keyset.Trust{Revoked: o.Revoked}
	for _, p := range o.Trusted {
		k, err := ReadJWK(p)
		if err != nil {
			return nil, err
		}
		if k.Kid == "" {
			return nil, fmt.Errorf("%s: a trusted key needs a kid", p)
		}
		t.Roots = append(t.Roots, k.Public())
	}
	switch {
	case o.Keyset != "" && o.KeysetJSON != "":
		return nil, errors.New("give either a keyset.jws or an unsigned keyset document, not both")
	case o.Keyset != "":
		data, err := os.ReadFile(o.Keyset)
		if err != nil {
			return nil, err
		}
		if len(t.Roots) == 0 {
			return nil, fmt.Errorf("%s: a keyset is verified with the root keys: give them as trusted keys", o.Keyset)
		}
		ks, err := keyset.Verify(string(data), t.Roots)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", o.Keyset, err)
		}
		if o.ValidateSet != nil {
			_, j, _ := keyset.Decode(string(data))
			if err := o.ValidateSet(j.Payload); err != nil {
				return nil, fmt.Errorf("%s: %w", o.Keyset, err)
			}
		}
		t.Keyset = ks
	case o.KeysetJSON != "":
		data, err := os.ReadFile(o.KeysetJSON)
		if err != nil {
			return nil, err
		}
		if o.ValidateSet != nil {
			if err := o.ValidateSet(data); err != nil {
				return nil, fmt.Errorf("%s: %w", o.KeysetJSON, err)
			}
		}
		ks, err := keyset.Parse(data)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", o.KeysetJSON, err)
		}
		t.Keyset = ks
	}
	return t, nil
}

// SpecError is a problem in a keyset specification.
type SpecError struct{ Msg string }

func (e *SpecError) Error() string { return e.Msg }

func specErrorf(format string, args ...any) error {
	return &SpecError{Msg: fmt.Sprintf(format, args...)}
}

// LoadKeysetSpec reads the keyset specification of `keys keyset`: a keyset document
// (schemas/security/keyset.schema.json) in which
//   - a key may give "jwk": "<file>" (relative to the specification) instead of its key members;
//     the public half of that file supplies kty, crv, x, y, kid and alg, and use is "sig";
//   - nbf, exp and iat may be RFC 3339 date-times as well as Unix seconds; iat may be "now".
//
// iatOverride, when not empty, replaces iat. It returns the keyset and warnings.
func LoadKeysetSpec(path, iatOverride string, now time.Time) (*keyset.Keyset, []string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, err
	}
	spec, err := strictjson.DecodeObject(data)
	if err != nil {
		return nil, nil, specErrorf("%s: %v", path, err)
	}
	var warnings []string
	base := filepath.Dir(path)
	for k := range spec {
		if k != "keys" && k != "iat" {
			return nil, nil, specErrorf("%s: unknown member %q", path, k)
		}
	}
	iatValue := spec["iat"]
	if iatOverride != "" {
		iatValue = iatOverride
	}
	if iatValue == nil {
		iatValue = "now"
	}
	iat, err := numericDate(iatValue, now)
	if err != nil {
		return nil, nil, specErrorf("%s: iat: %v", path, err)
	}
	entries, ok := spec["keys"].([]any)
	if !ok {
		return nil, nil, specErrorf("%s: keys must be an array", path)
	}
	out := map[string]any{"iat": json.Number(strconv.FormatInt(iat, 10))}
	var keys []any
	for i, e := range entries {
		entry, ok := e.(map[string]any)
		if !ok {
			return nil, nil, specErrorf("%s: keys[%d] must be an object", path, i)
		}
		key := map[string]any{}
		for k, v := range entry {
			key[k] = v
		}
		if ref, has := entry["jwk"]; has {
			file, ok := ref.(string)
			if !ok || file == "" {
				return nil, nil, specErrorf("%s: keys[%d].jwk must be a file name", path, i)
			}
			if !filepath.IsAbs(file) {
				file = filepath.Join(base, file)
			}
			for _, m := range []string{"kty", "crv", "x", "y", "d"} {
				if _, dup := entry[m]; dup {
					return nil, nil, specErrorf("%s: keys[%d] gives both jwk and %q", path, i, m)
				}
			}
			jwk, err := ReadJWK(file)
			if err != nil {
				return nil, nil, fmt.Errorf("keys[%d]: %w", i, err)
			}
			if jwk.IsPrivate() {
				warnings = append(warnings, fmt.Sprintf("keys[%d]: %s is a private key; only its public half is used", i, file))
			}
			if jwk.Kid == "" {
				return nil, nil, specErrorf("keys[%d]: %s has no kid", i, file)
			}
			if kid, has := entry["kid"]; has && kid != jwk.Kid {
				return nil, nil, specErrorf("keys[%d]: kid %v differs from the kid of %s (%s)", i, kid, file, jwk.Kid)
			}
			delete(key, "jwk")
			key["kty"], key["crv"], key["x"], key["kid"], key["alg"], key["use"] = jwk.Kty, jwk.Crv, jwk.X, jwk.Kid, jwk.Algorithm(), "sig"
			if jwk.Y != "" {
				key["y"] = jwk.Y
			}
		}
		for _, m := range []string{"nbf", "exp"} {
			v, has := key[m]
			if !has {
				return nil, nil, specErrorf("%s: keys[%d]: %s is required", path, i, m)
			}
			n, err := numericDate(v, now)
			if err != nil {
				return nil, nil, specErrorf("%s: keys[%d].%s: %v", path, i, m, err)
			}
			key[m] = json.Number(strconv.FormatInt(n, 10))
		}
		keys = append(keys, key)
	}
	out["keys"] = keys
	payload, err := json.Marshal(out)
	if err != nil {
		return nil, nil, err
	}
	ks, err := keyset.Parse(payload)
	if err != nil {
		return nil, nil, specErrorf("%s: %v", path, err)
	}
	for _, k := range ks.Keys {
		if !k.ValidAt(now) && now.Unix() >= k.Exp {
			warnings = append(warnings, fmt.Sprintf("key %s expired at %s", k.Kid, time.Unix(k.Exp, 0).UTC().Format(time.RFC3339)))
		}
	}
	return ks, warnings, nil
}

func numericDate(v any, now time.Time) (int64, error) {
	switch x := v.(type) {
	case json.Number:
		n, err := strconv.ParseInt(string(x), 10, 64)
		if err != nil || n < 0 {
			return 0, fmt.Errorf("%s is not a non-negative integer", x)
		}
		return n, nil
	case string:
		t, err := ParseTime(x, now)
		if err != nil {
			return 0, err
		}
		if t.Unix() < 0 {
			return 0, errors.New("dates before 1970 are not NumericDates")
		}
		return t.Unix(), nil
	}
	return 0, errors.New("expected Unix seconds or an RFC 3339 date-time")
}

// WriteOutput writes data to path, or to stdout (with a trailing newline) when path is "" or
// "-". Files get no trailing newline: a .jws file is served byte for byte.
func WriteOutput(path string, data []byte, stdout interface{ Write([]byte) (int, error) }) error {
	if path == "" || path == "-" {
		_, err := stdout.Write(append(append([]byte{}, data...), '\n'))
		return err
	}
	return os.WriteFile(path, data, 0o644)
}
