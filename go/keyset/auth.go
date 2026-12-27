package keyset

import (
	"slices"
	"strings"

	"openplayer.dev/go/jose"
)

// Allows reports whether purpose is among the key's purposes.
func (c Claims) Allows(purpose string) bool { return slices.Contains(c.Purposes, purpose) }

// AuthorizeConfig checks that the claims cover a configuration of tenant (§S16.2: purpose
// config and the app's tenant).
func (c Claims) AuthorizeConfig(tenant string) error {
	if !c.Allows(PurposeConfig) {
		return Errorf(ErrNotAuthorised, "purpose config is not granted")
	}
	if !slices.Contains(c.Tenants, tenant) {
		return Errorf(ErrNotAuthorised, "tenant %q is not granted", tenant)
	}
	return nil
}

// AuthorizeOverlay checks that the claims cover an in-band overlay of tenant (purpose overlay).
func (c Claims) AuthorizeOverlay(tenant string) error {
	if !c.Allows(PurposeOverlay) {
		return Errorf(ErrNotAuthorised, "purpose overlay is not granted")
	}
	if !slices.Contains(c.Tenants, tenant) {
		return Errorf(ErrNotAuthorised, "tenant %q is not granted", tenant)
	}
	return nil
}

// AuthorizeCommand checks that the claims cover a command (§S12.2 step 3): purpose command,
// the envelope's issuer, the app's tenant and a type pattern matching typ (privileged types
// only by patterns that name their first segment literally).
func (c Claims) AuthorizeCommand(tenant, issuer, typ string, privileged bool) error {
	if !c.Allows(PurposeCommand) {
		return Errorf(ErrNotAuthorised, "purpose command is not granted")
	}
	if !slices.Contains(c.Tenants, tenant) {
		return Errorf(ErrNotAuthorised, "tenant %q is not granted", tenant)
	}
	if !slices.Contains(c.Issuers, issuer) {
		return Errorf(ErrNotAuthorised, "issuer %q is not granted", issuer)
	}
	for _, p := range c.Types {
		if MatchType(p, typ, privileged) {
			return nil
		}
	}
	if privileged {
		return Errorf(ErrNotAuthorised, "no type pattern names the privileged type %q explicitly", typ)
	}
	return Errorf(ErrNotAuthorised, "no type pattern matches %q", typ)
}

// MatchType reports whether a command-type pattern matches typ (§S16.2, CommandTypePattern):
// segments are separated by dots, * matches exactly one segment, a final * matches one or
// more remaining segments, and * alone matches every non-privileged type. A privileged type
// matches only a pattern whose first segment is literally its own.
func MatchType(pattern, typ string, privileged bool) bool {
	ps, ts := strings.Split(pattern, "."), strings.Split(typ, ".")
	if privileged && (ps[0] == "*" || ps[0] != ts[0]) {
		return false
	}
	for i, p := range ps {
		if p == "*" && i == len(ps)-1 {
			return len(ts) > i
		}
		if i >= len(ts) || (p != "*" && p != ts[i]) {
			return false
		}
	}
	return len(ts) == len(ps)
}

// IsPrivileged reports whether a command type is privileged (§S12.2 step 3): player.*,
// device.*, config.*, logs.upload, diagnostics.set, parental.update, analytics.set, and
// emergency.alert when its payload carries tuneTo.
func IsPrivileged(typ string, payload map[string]any) bool {
	switch {
	case strings.HasPrefix(typ, "player."), strings.HasPrefix(typ, "device."), strings.HasPrefix(typ, "config."):
		return true
	case typ == "logs.upload", typ == "diagnostics.set", typ == "parental.update", typ == "analytics.set":
		return true
	case typ == "emergency.alert":
		v, ok := payload["tuneTo"]
		return ok && v != nil
	}
	return false
}

// Trust is what a verifier trusts (§S16.2): root keys (security.trustedKeys), the verified
// keyset (nil when unavailable) and revoked kids (security.revokedKids).
type Trust struct {
	Roots   []jose.JWK
	Keyset  *Keyset
	Revoked []string
}

// Resolved is the key a kid names.
type Resolved struct {
	JWK  jose.JWK // public key
	Root bool     // a trusted root key (no op claims)
	Key  *Key     // the keyset entry; nil for a root key
}

// Lookup resolves kid: revoked kids fail first, then root keys, then the keyset.
func (t *Trust) Lookup(kid string) (Resolved, error) {
	if kid == "" {
		return Resolved{}, Errorf(ErrKeyUnknown, "the JWS has no kid")
	}
	if slices.Contains(t.Revoked, kid) {
		return Resolved{}, Errorf(ErrKeyRevoked, "kid %q is revoked", kid)
	}
	for _, r := range t.Roots {
		if r.Kid == kid {
			return Resolved{JWK: r.Public(), Root: true}, nil
		}
	}
	if t.Keyset != nil {
		if k := t.Keyset.Find(kid); k != nil {
			return Resolved{JWK: k.JWK, Key: k}, nil
		}
	}
	return Resolved{}, Errorf(ErrKeyUnknown, "kid %q is neither a trusted key nor in the keyset", kid)
}
