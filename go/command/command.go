// Package command signs and verifies command envelopes (spec §S12.2) and in-band overlay
// commands (§S7.4 rule 9) with the OpenPlayer signature profile: a compact JWS with a detached,
// unencoded payload (RFC 7797: b64 false, crit ["b64"]) whose payload is JCS (RFC 8785) of the
// object without its "sig" member.
//
// Verify runs the steps of §S12.2 that need no device state: 1 schema and version, 2 signature,
// 3 key authorisation, 4 time. Ordering (5), targeting (6), allowed types (7) and dispatch (8)
// are client-side.
package command

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"openplayer.dev/go/jcs"
	"openplayer.dev/go/jose"
	"openplayer.dev/go/keyset"
	"openplayer.dev/go/strictjson"
)

// Error codes (§S13.3) and rejection reasons (schemas/commands/README.md).
const (
	CodeSignatureInvalid = 6101
	CodeExpired          = 6102
	CodeInvalid          = 6107

	ReasonSchemaInvalid      = "schema-invalid"
	ReasonUnsupportedVersion = "unsupported-version"
	ReasonSignatureMissing   = "signature-missing"
	ReasonSignatureInvalid   = "signature-invalid"
	ReasonKeyUnknown         = "key-unknown"
	ReasonKeyRevoked         = "key-revoked"
	ReasonKeyExpired         = "key-expired"
	ReasonKeyNotAuthorised   = "key-not-authorised"
	ReasonIssuedInFuture     = "issued-in-future"
	ReasonExpired            = "expired"
)

// DefaultMaxClockSkew is the default of commands.maxClockSkewSec (300 s).
const DefaultMaxClockSkew = 300 * time.Second

// AlwaysSigned reports the types that need a valid signature whatever the configuration says
// (§S12.2): player.*, device.* and config.*.
func AlwaysSigned(typ string) bool {
	return strings.HasPrefix(typ, "player.") || strings.HasPrefix(typ, "device.") || strings.HasPrefix(typ, "config.")
}

// SigningPayload returns JCS(doc without its "sig" member): the bytes the signature covers.
func SigningPayload(doc map[string]any) ([]byte, error) {
	clone := make(map[string]any, len(doc))
	for k, v := range doc {
		if k != "sig" {
			clone[k] = v
		}
	}
	return jcs.Marshal(clone)
}

// Sign signs doc (an envelope or an overlay command) and returns the value of its sig member.
func Sign(doc map[string]any, s jose.Signer) (string, error) {
	payload, err := SigningPayload(doc)
	if err != nil {
		return "", err
	}
	return jose.SignDetached(s, payload)
}

// SignDocument parses a JSON object strictly, replaces its sig member with a new signature and
// returns the canonical JSON (RFC 8785) of the signed object. Canonical output keeps every
// receiver's re-canonicalisation byte-identical.
func SignDocument(data []byte, s jose.Signer) ([]byte, error) {
	doc, err := strictjson.DecodeObject(data)
	if err != nil {
		return nil, err
	}
	sig, err := Sign(doc, s)
	if err != nil {
		return nil, err
	}
	doc["sig"] = sig
	return jcs.Marshal(doc)
}

// VerifySignature checks the sig member of doc (an envelope or an overlay command): the JWS
// profile, the key named by kid (revocation, root key or keyset key, validity at now) and the
// signature over JCS(doc without sig). It returns the resolved key, or a reason and an error.
func VerifySignature(doc map[string]any, trust *keyset.Trust, now time.Time) (keyset.Resolved, string, error) {
	raw, present := doc["sig"]
	if !present || raw == nil {
		return keyset.Resolved{}, ReasonSignatureMissing, errors.New("no sig member")
	}
	compact, ok := raw.(string)
	if !ok {
		return keyset.Resolved{}, ReasonSignatureInvalid, errors.New("sig must be a string")
	}
	j, err := jose.Parse(compact)
	if err != nil {
		return keyset.Resolved{}, ReasonSignatureInvalid, err
	}
	if !j.Detached() || j.B64 {
		return keyset.Resolved{}, ReasonSignatureInvalid, errors.New(`sig must be a detached JWS with "b64": false (signature profile, §S12.2)`)
	}
	res, err := trust.Lookup(j.Kid)
	if err != nil {
		if errors.Is(err, keyset.ErrKeyRevoked) {
			return res, ReasonKeyRevoked, err
		}
		return res, ReasonKeyUnknown, err
	}
	if !res.Root && !res.Key.ValidAt(now) {
		return res, ReasonKeyExpired, keyset.Errorf(keyset.ErrKeyExpired, "key %q is valid from %s to %s", j.Kid,
			time.Unix(res.Key.Nbf, 0).UTC().Format(time.RFC3339), time.Unix(res.Key.Exp, 0).UTC().Format(time.RFC3339))
	}
	payload, err := SigningPayload(doc)
	if err != nil {
		return res, ReasonSignatureInvalid, err
	}
	if err := j.Verify(res.JWK, payload); err != nil {
		return res, ReasonSignatureInvalid, err
	}
	return res, "", nil
}

// Options configure Verify.
type Options struct {
	Trust            *keyset.Trust
	Tenant           string        // app.tenantId
	Now              time.Time     // zero: time.Now()
	MaxClockSkew     time.Duration // zero: DefaultMaxClockSkew
	RequireSignature bool          // commands.requireSignature
	// Validate checks the envelope against the command-envelope schema (step 1); nil skips it.
	Validate func(doc any) error
}

// Result is the outcome of Verify. A rejected envelope has a Code and a Reason; an accepted one
// whose notBefore lies beyond the clock skew is Held (acked received, verified again later).
type Result struct {
	Accepted bool
	Held     bool
	Signed   bool
	Kid      string
	Code     int
	Reason   string
	Err      error
}

func reject(code int, reason string, err error) Result {
	return Result{Code: code, Reason: reason, Err: err}
}

// Verify runs §S12.2 steps 1–4 on the envelope text.
func Verify(data []byte, o Options) Result {
	now := o.Now
	if now.IsZero() {
		now = time.Now()
	}
	skew := o.MaxClockSkew
	if skew == 0 {
		skew = DefaultMaxClockSkew
	}
	doc, err := strictjson.DecodeObject(data)
	if err != nil {
		return reject(CodeInvalid, ReasonSchemaInvalid, err)
	}
	// Step 1: version, then schema.
	if v, ok := doc["v"].(json.Number); ok && v != "1" {
		return reject(CodeInvalid, ReasonUnsupportedVersion, fmt.Errorf("envelope version %s is not supported", v))
	}
	if o.Validate != nil {
		if err := o.Validate(doc); err != nil {
			return reject(CodeInvalid, ReasonSchemaInvalid, err)
		}
	}
	typ, _ := doc["type"].(string)
	issuer, _ := doc["issuer"].(string)
	payload, _ := doc["payload"].(map[string]any)
	r := Result{}
	fail := func(code int, reason string, err error) Result {
		r.Code, r.Reason, r.Err = code, reason, err
		return r
	}
	// Step 2: signature.
	if _, signed := doc["sig"]; signed {
		trust := o.Trust
		if trust == nil {
			trust = &keyset.Trust{}
		}
		res, reason, err := VerifySignature(doc, trust, now)
		if reason != "" {
			return reject(CodeSignatureInvalid, reason, err)
		}
		r.Signed, r.Kid = true, res.JWK.Kid
		// Step 3: key authorisation. Root keys carry no claims: they sign only the keyset and
		// configurations (§S16.2).
		if res.Root {
			return fail(CodeSignatureInvalid, ReasonKeyNotAuthorised, keyset.Errorf(keyset.ErrNotAuthorised, "%q is a root key; commands need a keyset key with purpose command", r.Kid))
		}
		if err := res.Key.Op.AuthorizeCommand(o.Tenant, issuer, typ, keyset.IsPrivileged(typ, payload)); err != nil {
			return fail(CodeSignatureInvalid, ReasonKeyNotAuthorised, err)
		}
	} else if o.RequireSignature || AlwaysSigned(typ) {
		return fail(CodeSignatureInvalid, ReasonSignatureMissing, fmt.Errorf("type %q needs a signature", typ))
	}
	// Step 4: time.
	issuedAt, err := timeMember(doc, "issuedAt")
	if err != nil {
		return fail(CodeInvalid, ReasonSchemaInvalid, err)
	}
	expiresAt, err := timeMember(doc, "expiresAt")
	if err != nil {
		return fail(CodeInvalid, ReasonSchemaInvalid, err)
	}
	if issuedAt.After(now.Add(skew)) {
		return fail(CodeExpired, ReasonIssuedInFuture, fmt.Errorf("issuedAt %s is later than now + %s", issuedAt.Format(time.RFC3339), skew))
	}
	if !expiresAt.After(now) {
		return fail(CodeExpired, ReasonExpired, fmt.Errorf("expiresAt %s has passed", expiresAt.Format(time.RFC3339)))
	}
	if nb, ok := doc["notBefore"]; ok && nb != nil {
		notBefore, err := timeMember(doc, "notBefore")
		if err != nil {
			return fail(CodeInvalid, ReasonSchemaInvalid, err)
		}
		r.Held = notBefore.After(now.Add(skew))
	}
	r.Accepted = true
	return r
}

// VerifyOverlay checks the signature of an in-band overlay command or one carried in a license
// response (§S7.4 rule 9): a keyset key with purpose overlay for tenant.
func VerifyOverlay(data []byte, trust *keyset.Trust, tenant string, now time.Time) (string, error) {
	doc, err := strictjson.DecodeObject(data)
	if err != nil {
		return "", err
	}
	res, reason, err := VerifySignature(doc, trust, now)
	if reason != "" {
		return reason, err
	}
	if res.Root {
		return ReasonKeyNotAuthorised, keyset.Errorf(keyset.ErrNotAuthorised, "root keys do not sign overlays")
	}
	if err := res.Key.Op.AuthorizeOverlay(tenant); err != nil {
		return ReasonKeyNotAuthorised, err
	}
	return "", nil
}

func timeMember(doc map[string]any, name string) (time.Time, error) {
	s, ok := doc[name].(string)
	if !ok {
		return time.Time{}, fmt.Errorf("%s must be a UTC date-time", name)
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, fmt.Errorf("%s: %v", name, err)
	}
	return t, nil
}
