// Package store keeps the configuration documents of config-svc (BE-1): per tenant, platform
// and app-version selector, every version ever published, which one is active, and an
// append-only, hash-chained audit log. Store is the interface; FileStore is the file-backed
// implementation used in G1 (PostgreSQL and object storage come later, plan.md BE-1).
package store

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// Errors.
var (
	ErrNotFound = errors.New("not found")
	ErrInvalid  = errors.New("invalid key")
	ErrConflict = errors.New("conflict")
)

// Key names a document: tenant, platform (§S1 PlatformId) and app-version selector. The
// selector is an exact version ("4.2.0") or a prefix wildcard ("4.2.*", "4.*", "*").
type Key struct {
	Tenant     string `json:"tenant"`
	Platform   string `json:"platform"`
	AppVersion string `json:"appVersion"`
}

func (k Key) String() string { return k.Tenant + "/" + k.Platform + "/" + k.AppVersion }

var (
	tenantPattern   = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,64}$`) // config schema app.tenantId
	platformPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	versionPattern  = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$`)
	wildcardPattern = regexp.MustCompile(`^([0-9A-Za-z+_-]+\.)*\*$`)
)

// ValidTenant reports whether s can be a tenant ID (the pattern of app.tenantId).
func ValidTenant(s string) bool { return tenantPattern.MatchString(s) }

// Check validates the key's syntax (the platform enum is checked by the service).
func (k Key) Check() error {
	switch {
	case !tenantPattern.MatchString(k.Tenant):
		return fmt.Errorf("%w: tenant %q (1–64 characters from [A-Za-z0-9._:-])", ErrInvalid, k.Tenant)
	case !platformPattern.MatchString(k.Platform):
		return fmt.Errorf("%w: platform %q", ErrInvalid, k.Platform)
	case versionPattern.MatchString(k.AppVersion) && !strings.HasSuffix(k.AppVersion, "."):
	case len(k.AppVersion) <= 64 && wildcardPattern.MatchString(k.AppVersion):
	default:
		return fmt.Errorf("%w: app version %q (a version, or a prefix ending in * such as 4.2.* or *)", ErrInvalid, k.AppVersion)
	}
	return nil
}

// Candidates returns the selectors that serve a requested app version, most specific first:
// the version itself, then its dot-separated prefixes (itself included, since missing
// components count as 0, §S4.4) followed by *, then *.
// 4.2 → 4.2, 4.2.*, 4.*, *.
func Candidates(version string) []string {
	out := []string{version}
	if version == "*" {
		return out
	}
	parts := strings.Split(version, ".")
	for i := len(parts); i >= 1; i-- {
		out = append(out, strings.Join(parts[:i], ".")+".*")
	}
	return append(out, "*")
}

// Version is one stored version of a document.
type Version struct {
	Number    int       `json:"version"`
	SHA256    string    `json:"sha256"`
	Size      int       `json:"size"`
	CreatedAt time.Time `json:"createdAt"`
	Actor     string    `json:"actor,omitempty"`
	Comment   string    `json:"comment,omitempty"`
}

// Document is a key with its versions and the active one.
type Document struct {
	Key
	Active    int       `json:"activeVersion"`
	UpdatedAt time.Time `json:"updatedAt"`
	Versions  []Version `json:"versions"`
}

// ActiveVersion returns the active version.
func (d *Document) ActiveVersion() (Version, bool) {
	for _, v := range d.Versions {
		if v.Number == d.Active {
			return v, true
		}
	}
	return Version{}, false
}

// Meta describes who changed what, for the audit log.
type Meta struct {
	Actor   string
	Comment string
	Remote  string // truncated client address
	Kid     string // key that signs the document
}

// AuditRecord is one line of the append-only audit log. Hash chains it: the SHA-256 of the
// previous line (hex), "" for the first record.
type AuditRecord struct {
	Seq        int64     `json:"seq"`
	Time       time.Time `json:"time"`
	Action     string    `json:"action"`
	Actor      string    `json:"actor,omitempty"`
	Tenant     string    `json:"tenant,omitempty"`
	Platform   string    `json:"platform,omitempty"`
	AppVersion string    `json:"appVersion,omitempty"`
	Version    int       `json:"version,omitempty"`
	From       int       `json:"from,omitempty"` // previously active version (rollback)
	SHA256     string    `json:"sha256,omitempty"`
	Kid        string    `json:"kid,omitempty"`
	Comment    string    `json:"comment,omitempty"`
	Remote     string    `json:"remote,omitempty"`
	Prev       string    `json:"prev"`
}

// Audit actions.
const (
	ActionPut      = "config.put"
	ActionRollback = "config.rollback"
)

// Store keeps documents and the audit log. Every change is recorded in the audit log in the
// same operation; a change whose audit record cannot be written is undone.
type Store interface {
	// Put stores body as a new version of key and activates it. When body equals the active
	// version nothing changes and created is false.
	Put(ctx context.Context, key Key, body []byte, meta Meta) (v Version, created bool, err error)
	// Activate makes an existing version active (a rollback).
	Activate(ctx context.Context, key Key, number int, meta Meta) (Version, error)
	// Get returns a document with all its versions (ErrNotFound when absent).
	Get(ctx context.Context, key Key) (Document, error)
	// Active returns the active version and its bytes (ErrNotFound when absent).
	Active(ctx context.Context, key Key) (Version, []byte, error)
	// Body returns the bytes of a version.
	Body(ctx context.Context, key Key, number int) ([]byte, error)
	// List returns the documents of a tenant, sorted by platform and selector.
	List(ctx context.Context, tenant string) ([]Document, error)
	// Tenants returns the tenants that have documents, sorted.
	Tenants(ctx context.Context) ([]string, error)
	// Audit returns the last limit audit records (all when limit ≤ 0), optionally of one tenant.
	Audit(ctx context.Context, tenant string, limit int) ([]AuditRecord, error)
	Close() error
}
