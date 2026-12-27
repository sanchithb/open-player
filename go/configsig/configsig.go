// Package configsig signs and verifies remote configuration documents (spec §S4.3): a compact
// JWS with a detached, unencoded payload (RFC 7797 b64:false) over the exact response bytes,
// delivered in X-OpenPlayer-Signature or at <url>.jws, verified with the trusted root keys and
// the verified keyset (§S16.2).
package configsig

import (
	"errors"
	"fmt"
	"time"

	"openplayer.dev/go/jose"
	"openplayer.dev/go/keyset"
)

// Reasons, as in schemas/commands/README.md (configurations report them with 7002).
const (
	ReasonSignatureMissing = "signature-missing"
	ReasonSignatureInvalid = "signature-invalid"
	ReasonKeyUnknown       = "key-unknown"
	ReasonKeyRevoked       = "key-revoked"
	ReasonKeyExpired       = "key-expired"
	ReasonKeyNotAuthorised = "key-not-authorised"
)

// Sign returns the detached JWS of the exact document bytes.
func Sign(body []byte, s jose.Signer) (string, error) { return jose.SignDetached(s, body) }

// Result is the outcome of Verify.
type Result struct {
	Kid      string
	Root     bool     // signed by a trusted root key, not a keyset key
	Reason   string   // empty when the signature is accepted
	Err      error    // details when rejected
	Warnings []string // accepted, but not as §S4.3 specifies
}

// OK reports whether the signature was accepted.
func (r Result) OK() bool { return r.Reason == "" }

// Verify checks the signature compact over body for tenant at now:
//  1. a detached compact JWS with alg EdDSA or ES256 (b64 false per §S4.3; an encoded detached
//     payload is accepted with a warning, as the reference packages do);
//  2. kid not revoked, then found among the root keys or in the keyset;
//  3. a keyset key must be valid at now (nbf ≤ now < exp) and grant purpose config for tenant;
//     a root key needs no claims (§S16.2: root keys may sign configurations);
//  4. the signature verifies.
func Verify(body []byte, compact string, trust *keyset.Trust, tenant string, now time.Time) Result {
	if compact == "" {
		return Result{Reason: ReasonSignatureMissing, Err: errors.New("no signature")}
	}
	j, err := jose.Parse(compact)
	if err != nil {
		return Result{Reason: ReasonSignatureInvalid, Err: err}
	}
	r := Result{Kid: j.Kid}
	if !j.Detached() {
		r.Reason, r.Err = ReasonSignatureInvalid, fmt.Errorf("%w: a configuration signature has a detached payload", jose.ErrMalformed)
		return r
	}
	if j.B64 {
		r.Warnings = append(r.Warnings, `the payload was signed base64url-encoded; §S4.3 specifies "b64": false`)
	}
	res, err := trust.Lookup(j.Kid)
	if err != nil {
		r.Reason, r.Err = reasonOf(err), err
		return r
	}
	r.Root = res.Root
	if !res.Root {
		if !res.Key.ValidAt(now) {
			r.Reason = ReasonKeyExpired
			r.Err = keyset.Errorf(keyset.ErrKeyExpired, "key %q is valid from %s to %s", j.Kid,
				time.Unix(res.Key.Nbf, 0).UTC().Format(time.RFC3339), time.Unix(res.Key.Exp, 0).UTC().Format(time.RFC3339))
			return r
		}
		if err := res.Key.Op.AuthorizeConfig(tenant); err != nil {
			r.Reason, r.Err = ReasonKeyNotAuthorised, err
			return r
		}
	}
	if err := j.Verify(res.JWK, body); err != nil {
		r.Reason, r.Err = ReasonSignatureInvalid, err
		return r
	}
	return r
}

func reasonOf(err error) string {
	switch {
	case errors.Is(err, keyset.ErrKeyRevoked):
		return ReasonKeyRevoked
	case errors.Is(err, keyset.ErrKeyUnknown):
		return ReasonKeyUnknown
	case errors.Is(err, keyset.ErrKeyExpired):
		return ReasonKeyExpired
	case errors.Is(err, keyset.ErrNotAuthorised):
		return ReasonKeyNotAuthorised
	}
	return ReasonSignatureInvalid
}
