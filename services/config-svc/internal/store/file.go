package store

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// FileStore keeps everything below one directory:
//
//	blobs/<sha256>          the exact bytes of every version (content-addressed, write-once)
//	tenants/<tenant>.json   the documents of a tenant: versions and the active one
//	audit.ndjson            the audit log, one hash-chained JSON record per line
//
// Tenant file names escape every byte outside [a-z0-9.-] as _xx, so case-insensitive file
// systems and Windows reserved names cannot collide. Files are replaced atomically (write to
// a temporary file, then rename). One process owns the directory.
type FileStore struct {
	dir string
	now func() time.Time

	mu       sync.RWMutex
	docs     map[Key]*Document
	bodies   map[string][]byte // sha256 → bytes of active versions
	auditSeq int64
	auditTip string // hex SHA-256 of the last audit line
}

// OpenFile opens (creating it when needed) a file store in dir. It loads every tenant and
// checks the audit chain; a torn last audit line (crash during a write) is cut off and
// reported in warnings, any other break of the chain is an error.
func OpenFile(dir string) (*FileStore, []string, error) {
	s := &FileStore{dir: dir, now: time.Now, docs: map[Key]*Document{}, bodies: map[string][]byte{}}
	for _, d := range []string{dir, filepath.Join(dir, "blobs"), filepath.Join(dir, "tenants")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return nil, nil, err
		}
	}
	entries, err := os.ReadDir(filepath.Join(dir, "tenants"))
	if err != nil {
		return nil, nil, err
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, "tenants", e.Name()))
		if err != nil {
			return nil, nil, err
		}
		var tf tenantFile
		if err := json.Unmarshal(data, &tf); err != nil {
			return nil, nil, fmt.Errorf("tenants/%s: %w", e.Name(), err)
		}
		for i := range tf.Documents {
			d := tf.Documents[i]
			if d.Tenant != tf.Tenant {
				return nil, nil, fmt.Errorf("tenants/%s: document of tenant %q", e.Name(), d.Tenant)
			}
			s.docs[d.Key] = &d
		}
	}
	warnings, err := s.loadAudit()
	if err != nil {
		return nil, nil, err
	}
	return s, warnings, nil
}

type tenantFile struct {
	Tenant    string     `json:"tenant"`
	Documents []Document `json:"documents"`
}

// SetClock replaces the clock (tests).
func (s *FileStore) SetClock(now func() time.Time) { s.now = now }

// Close releases nothing: every write is complete when it returns.
func (s *FileStore) Close() error { return nil }

// FileName returns the file name a tenant's state is kept in (without .json).
func FileName(tenant string) string {
	var b strings.Builder
	for i := 0; i < len(tenant); i++ {
		c := tenant[i]
		keep := c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '.' && i > 0 && i < len(tenant)-1
		if keep && i == 0 && reservedName(tenant) {
			keep = false
		}
		if keep {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "_%02x", c)
		}
	}
	return b.String()
}

// reservedName reports Windows device names (CON, NUL, COM1, …), which may not be file names
// even with an extension.
func reservedName(s string) bool {
	base, _, _ := strings.Cut(strings.ToLower(s), ".")
	switch base {
	case "con", "prn", "aux", "nul", "conin$", "conout$":
		return true
	}
	if len(base) == 4 && (strings.HasPrefix(base, "com") || strings.HasPrefix(base, "lpt")) && base[3] >= '0' && base[3] <= '9' {
		return true
	}
	return false
}

func digest(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// writeAtomic replaces path with data.
func writeAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	_, werr := tmp.Write(data)
	if werr == nil {
		werr = tmp.Sync()
	}
	if cerr := tmp.Close(); werr == nil {
		werr = cerr
	}
	if werr == nil {
		werr = os.Rename(name, path)
	}
	if werr != nil {
		os.Remove(name)
	}
	return werr
}

func (s *FileStore) blobPath(sha string) string { return filepath.Join(s.dir, "blobs", sha) }

func (s *FileStore) writeBlob(sha string, body []byte) error {
	if _, err := os.Stat(s.blobPath(sha)); err == nil {
		return nil
	}
	return writeAtomic(s.blobPath(sha), body)
}

func (s *FileStore) readBlob(sha string) ([]byte, error) {
	if b, ok := s.bodies[sha]; ok {
		return b, nil
	}
	b, err := os.ReadFile(s.blobPath(sha))
	if err != nil {
		return nil, err
	}
	if digest(b) != sha {
		return nil, fmt.Errorf("blob %s is corrupt", sha)
	}
	return b, nil
}

// tenantDocs returns the documents of tenant with doc replacing (or adding) its key.
func (s *FileStore) tenantDocs(tenant string, replace *Document) []Document {
	var out []Document
	for k, d := range s.docs {
		if k.Tenant != tenant || (replace != nil && k == replace.Key) {
			continue
		}
		out = append(out, *d)
	}
	if replace != nil {
		out = append(out, *replace)
	}
	sortDocs(out)
	return out
}

func sortDocs(docs []Document) {
	sort.Slice(docs, func(i, j int) bool {
		if docs[i].Platform != docs[j].Platform {
			return docs[i].Platform < docs[j].Platform
		}
		return docs[i].AppVersion < docs[j].AppVersion
	})
}

func (s *FileStore) saveTenant(tenant string, docs []Document) error {
	data, err := json.MarshalIndent(tenantFile{Tenant: tenant, Documents: docs}, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(filepath.Join(s.dir, "tenants", FileName(tenant)+".json"), append(data, '\n'))
}

// commit persists doc, then appends the audit record; when the record cannot be written the
// tenant file is restored.
func (s *FileStore) commit(doc *Document, rec AuditRecord) error {
	if err := s.saveTenant(doc.Tenant, s.tenantDocs(doc.Tenant, doc)); err != nil {
		return err
	}
	if err := s.appendAudit(rec); err != nil {
		if rerr := s.saveTenant(doc.Tenant, s.tenantDocs(doc.Tenant, nil)); rerr != nil {
			return fmt.Errorf("audit: %v; restoring the tenant file: %w", err, rerr)
		}
		return fmt.Errorf("audit: %w", err)
	}
	s.docs[doc.Key] = doc
	return nil
}

func cloneDoc(d *Document) *Document {
	c := *d
	c.Versions = slices.Clone(d.Versions)
	return &c
}

// Put implements Store.
func (s *FileStore) Put(_ context.Context, key Key, body []byte, meta Meta) (Version, bool, error) {
	if err := key.Check(); err != nil {
		return Version{}, false, err
	}
	sha := digest(body)
	s.mu.Lock()
	defer s.mu.Unlock()
	doc := &Document{Key: key}
	if old, ok := s.docs[key]; ok {
		if v, ok := old.ActiveVersion(); ok && v.SHA256 == sha {
			return v, false, nil
		}
		doc = cloneDoc(old)
	}
	if err := s.writeBlob(sha, body); err != nil {
		return Version{}, false, err
	}
	now := s.now().UTC()
	number := 1
	for _, v := range doc.Versions {
		number = max(number, v.Number+1)
	}
	v := Version{Number: number, SHA256: sha, Size: len(body), CreatedAt: now, Actor: meta.Actor, Comment: meta.Comment}
	doc.Versions = append(doc.Versions, v)
	from := doc.Active
	doc.Active, doc.UpdatedAt = number, now
	rec := AuditRecord{Time: now, Action: ActionPut, Actor: meta.Actor, Tenant: key.Tenant, Platform: key.Platform, AppVersion: key.AppVersion,
		Version: number, From: from, SHA256: sha, Kid: meta.Kid, Comment: meta.Comment, Remote: meta.Remote}
	if err := s.commit(doc, rec); err != nil {
		return Version{}, false, err
	}
	s.cacheActive(doc, body)
	return v, true, nil
}

// cacheActive keeps the bytes of the active versions in memory.
func (s *FileStore) cacheActive(doc *Document, body []byte) {
	v, _ := doc.ActiveVersion()
	s.bodies[v.SHA256] = body
	live := map[string]bool{}
	for _, d := range s.docs {
		if av, ok := d.ActiveVersion(); ok {
			live[av.SHA256] = true
		}
	}
	for sha := range s.bodies {
		if !live[sha] {
			delete(s.bodies, sha)
		}
	}
}

// Activate implements Store.
func (s *FileStore) Activate(_ context.Context, key Key, number int, meta Meta) (Version, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	old, ok := s.docs[key]
	if !ok {
		return Version{}, fmt.Errorf("%w: %s", ErrNotFound, key)
	}
	var target *Version
	for i := range old.Versions {
		if old.Versions[i].Number == number {
			target = &old.Versions[i]
		}
	}
	if target == nil {
		return Version{}, fmt.Errorf("%w: version %d of %s", ErrNotFound, number, key)
	}
	if old.Active == number {
		return Version{}, fmt.Errorf("%w: version %d is already active", ErrConflict, number)
	}
	body, err := s.readBlob(target.SHA256)
	if err != nil {
		return Version{}, err
	}
	doc := cloneDoc(old)
	now := s.now().UTC()
	rec := AuditRecord{Time: now, Action: ActionRollback, Actor: meta.Actor, Tenant: key.Tenant, Platform: key.Platform, AppVersion: key.AppVersion,
		Version: number, From: doc.Active, SHA256: target.SHA256, Kid: meta.Kid, Comment: meta.Comment, Remote: meta.Remote}
	doc.Active, doc.UpdatedAt = number, now
	if err := s.commit(doc, rec); err != nil {
		return Version{}, err
	}
	s.cacheActive(doc, body)
	return *target, nil
}

// Get implements Store.
func (s *FileStore) Get(_ context.Context, key Key) (Document, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	d, ok := s.docs[key]
	if !ok {
		return Document{}, fmt.Errorf("%w: %s", ErrNotFound, key)
	}
	return *cloneDoc(d), nil
}

// Active implements Store.
func (s *FileStore) Active(_ context.Context, key Key) (Version, []byte, error) {
	s.mu.RLock()
	v, body, err := s.activeLocked(key)
	s.mu.RUnlock()
	if err != nil || body != nil {
		return v, body, err
	}
	s.mu.Lock() // the bytes are not cached yet
	defer s.mu.Unlock()
	if v, body, err = s.activeLocked(key); err != nil || body != nil {
		return v, body, err
	}
	if body, err = s.readBlob(v.SHA256); err != nil {
		return Version{}, nil, err
	}
	s.bodies[v.SHA256] = body
	return v, body, nil
}

// activeLocked returns the active version and its cached bytes (nil when not cached).
func (s *FileStore) activeLocked(key Key) (Version, []byte, error) {
	d, ok := s.docs[key]
	if !ok {
		return Version{}, nil, fmt.Errorf("%w: %s", ErrNotFound, key)
	}
	v, ok := d.ActiveVersion()
	if !ok {
		return Version{}, nil, fmt.Errorf("%w: %s has no active version", ErrNotFound, key)
	}
	return v, s.bodies[v.SHA256], nil
}

// Body implements Store.
func (s *FileStore) Body(_ context.Context, key Key, number int) ([]byte, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	d, ok := s.docs[key]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, key)
	}
	for _, v := range d.Versions {
		if v.Number == number {
			return s.readBlob(v.SHA256)
		}
	}
	return nil, fmt.Errorf("%w: version %d of %s", ErrNotFound, number, key)
}

// List implements Store.
func (s *FileStore) List(_ context.Context, tenant string) ([]Document, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.tenantDocs(tenant, nil), nil
}

// Tenants implements Store.
func (s *FileStore) Tenants(context.Context) ([]string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	seen := map[string]bool{}
	var out []string
	for k := range s.docs {
		if !seen[k.Tenant] {
			seen[k.Tenant] = true
			out = append(out, k.Tenant)
		}
	}
	sort.Strings(out)
	return out, nil
}

// ---------------------------------------------------------------- audit log

func (s *FileStore) auditPath() string { return filepath.Join(s.dir, "audit.ndjson") }

func (s *FileStore) loadAudit() ([]string, error) {
	data, err := os.ReadFile(s.auditPath())
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var warnings []string
	off := 0
	for off < len(data) {
		end := bytes.IndexByte(data[off:], '\n')
		if end < 0 { // torn last line
			warnings = append(warnings, fmt.Sprintf("audit.ndjson: removed an incomplete last record (%d bytes)", len(data)-off))
			if err := os.Truncate(s.auditPath(), int64(off)); err != nil {
				return nil, err
			}
			break
		}
		line := data[off : off+end]
		var rec AuditRecord
		if err := json.Unmarshal(line, &rec); err != nil {
			return nil, fmt.Errorf("audit.ndjson: record after seq %d is not JSON: %v", s.auditSeq, err)
		}
		if rec.Prev != s.auditTip || rec.Seq != s.auditSeq+1 {
			return nil, fmt.Errorf("audit.ndjson: the hash chain is broken at seq %d", rec.Seq)
		}
		s.auditSeq, s.auditTip = rec.Seq, digest(line)
		off += end + 1
	}
	return warnings, nil
}

func (s *FileStore) appendAudit(rec AuditRecord) error {
	rec.Seq, rec.Prev = s.auditSeq+1, s.auditTip
	line, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(s.auditPath(), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	_, werr := f.Write(append(line, '\n'))
	if werr == nil {
		werr = f.Sync()
	}
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	if werr != nil {
		return werr
	}
	s.auditSeq, s.auditTip = rec.Seq, digest(line)
	return nil
}

// Audit implements Store.
func (s *FileStore) Audit(_ context.Context, tenant string, limit int) ([]AuditRecord, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	f, err := os.Open(s.auditPath())
	if errors.Is(err, fs.ErrNotExist) {
		return []AuditRecord{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := []AuditRecord{}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), 4<<20)
	for sc.Scan() {
		var rec AuditRecord
		if err := json.Unmarshal(sc.Bytes(), &rec); err != nil {
			return nil, err
		}
		if tenant == "" || rec.Tenant == tenant {
			out = append(out, rec)
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	if limit > 0 && len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out, nil
}

var _ Store = (*FileStore)(nil)
