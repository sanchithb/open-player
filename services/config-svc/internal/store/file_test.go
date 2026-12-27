package store

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

var ctx = context.Background()

func open(t *testing.T, dir string) *FileStore {
	t.Helper()
	s, warnings, err := OpenFile(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(warnings) > 0 {
		t.Fatalf("warnings: %v", warnings)
	}
	return s
}

func TestPutActivateAndReload(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	k := Key{Tenant: "example-in", Platform: "web", AppVersion: "4.2.0"}
	v1, created, err := s.Put(ctx, k, []byte(`{"version":1}`), Meta{Actor: "alice", Comment: "first", Kid: "cfg-1", Remote: "203.0.113.0"})
	if err != nil || !created || v1.Number != 1 || v1.Size != 13 {
		t.Fatalf("%+v %v %v", v1, created, err)
	}
	// The same bytes again: no new version.
	if v, created, err := s.Put(ctx, k, []byte(`{"version":1}`), Meta{}); err != nil || created || v.Number != 1 {
		t.Fatalf("idempotent put: %+v %v %v", v, created, err)
	}
	v2, _, err := s.Put(ctx, k, []byte(`{"version":1,"ui":{}}`), Meta{Actor: "bob"})
	if err != nil || v2.Number != 2 {
		t.Fatal(err)
	}
	if v, body, err := s.Active(ctx, k); err != nil || v.Number != 2 || string(body) != `{"version":1,"ui":{}}` {
		t.Fatalf("active %+v %s %v", v, body, err)
	}
	if _, err := s.Activate(ctx, k, 1, Meta{Actor: "carol", Comment: "rollback"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Activate(ctx, k, 1, Meta{}); !errors.Is(err, ErrConflict) {
		t.Fatalf("activate active: %v", err)
	}
	if _, err := s.Activate(ctx, k, 9, Meta{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("activate missing: %v", err)
	}
	// Putting version 2's bytes again creates version 3 (history is append-only).
	if v, created, _ := s.Put(ctx, k, []byte(`{"version":1,"ui":{}}`), Meta{}); !created || v.Number != 3 {
		t.Fatalf("re-put: %+v", v)
	}
	k2 := Key{Tenant: "Example:IN", Platform: "tizen", AppVersion: "*"}
	if _, _, err := s.Put(ctx, k2, []byte(`{"version":1}`), Meta{}); err != nil {
		t.Fatal(err)
	}
	// Reopen: everything is on disk.
	s2 := open(t, dir)
	d, err := s2.Get(ctx, k)
	if err != nil || d.Active != 3 || len(d.Versions) != 3 || d.Versions[0].Actor != "alice" {
		t.Fatalf("reloaded %+v %v", d, err)
	}
	if b, err := s2.Body(ctx, k, 1); err != nil || string(b) != `{"version":1}` {
		t.Fatalf("body %s %v", b, err)
	}
	if v, b, err := s2.Active(ctx, k2); err != nil || v.Number != 1 || string(b) != `{"version":1}` {
		t.Fatalf("active k2: %+v %s %v", v, b, err)
	}
	tenants, _ := s2.Tenants(ctx)
	if strings.Join(tenants, ",") != "Example:IN,example-in" {
		t.Fatalf("tenants %v", tenants)
	}
	list, _ := s2.List(ctx, "example-in")
	if len(list) != 1 || list[0].Key != k {
		t.Fatalf("list %+v", list)
	}
	audit, err := s2.Audit(ctx, "", 0)
	if err != nil || len(audit) != 5 {
		t.Fatalf("audit %d %v", len(audit), err)
	}
	if audit[0].Action != ActionPut || audit[0].Prev != "" || audit[0].Kid != "cfg-1" || audit[0].Remote != "203.0.113.0" {
		t.Fatalf("first record %+v", audit[0])
	}
	if audit[2].Action != ActionRollback || audit[2].Version != 1 || audit[2].From != 2 || audit[2].Actor != "carol" {
		t.Fatalf("rollback record %+v", audit[2])
	}
	if last, _ := s2.Audit(ctx, "Example:IN", 1); len(last) != 1 || last[0].Seq != 5 {
		t.Fatalf("filtered %+v", last)
	}
	if _, err := s2.Get(ctx, Key{Tenant: "x", Platform: "web", AppVersion: "1"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
}

func TestAuditChain(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	k := Key{Tenant: "t", Platform: "web", AppVersion: "1.0.0"}
	for i := 0; i < 3; i++ {
		if _, _, err := s.Put(ctx, k, []byte(fmt.Sprintf(`{"version":1,"n":%d}`, i)), Meta{}); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(dir, "audit.ndjson")
	data, _ := os.ReadFile(path)
	// A torn last line is cut off with a warning.
	os.WriteFile(path, append(append([]byte{}, data...), []byte(`{"seq":4,"time":`)...), 0o644)
	if _, warnings, err := OpenFile(dir); err != nil || len(warnings) != 1 {
		t.Fatalf("torn line: %v %v", warnings, err)
	}
	if after, _ := os.ReadFile(path); string(after) != string(data) {
		t.Fatal("torn line not removed")
	}
	// An edited record breaks the chain: the store refuses to open.
	os.WriteFile(path, []byte(strings.Replace(string(data), `"seq":2`, `"seq":2,"actor":"mallory"`, 1)), 0o644)
	if _, _, err := OpenFile(dir); err == nil || !strings.Contains(err.Error(), "chain is broken at seq 3") {
		t.Fatalf("edited record: %v", err)
	}
	// A removed record too.
	lines := strings.SplitAfter(string(data), "\n")
	os.WriteFile(path, []byte(lines[0]+lines[2]), 0o644)
	if _, _, err := OpenFile(dir); err == nil {
		t.Fatal("removed record not detected")
	}
}

func TestAuditFailureUndoesTheChange(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	k := Key{Tenant: "t", Platform: "web", AppVersion: "1.0.0"}
	if _, _, err := s.Put(ctx, k, []byte(`{"version":1}`), Meta{}); err != nil {
		t.Fatal(err)
	}
	// Make the audit log unwritable: replace it with a directory.
	path := filepath.Join(dir, "audit.ndjson")
	os.Rename(path, path+".bak")
	os.Mkdir(path, 0o755)
	if _, _, err := s.Put(ctx, k, []byte(`{"version":1,"x":1}`), Meta{}); err == nil {
		t.Fatal("put without audit succeeded")
	}
	os.Remove(path)
	os.Rename(path+".bak", path)
	s2 := open(t, dir)
	if d, _ := s2.Get(ctx, k); d.Active != 1 || len(d.Versions) != 1 {
		t.Fatalf("the unaudited change persisted: %+v", d)
	}
}

func TestConcurrentPuts(t *testing.T) {
	s := open(t, t.TempDir())
	k := Key{Tenant: "t", Platform: "android", AppVersion: "2.*"}
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if _, _, err := s.Put(ctx, k, []byte(fmt.Sprintf(`{"version":1,"i":%d}`, i)), Meta{}); err != nil {
				t.Error(err)
			}
			s.Active(ctx, k)
		}(i)
	}
	wg.Wait()
	d, _ := s.Get(ctx, k)
	if len(d.Versions) != 20 || d.Active != 20 {
		t.Fatalf("%d versions, active %d", len(d.Versions), d.Active)
	}
	if a, _ := s.Audit(ctx, "", 0); len(a) != 20 {
		t.Fatalf("%d audit records", len(a))
	}
}

func TestKeyCheckAndCandidates(t *testing.T) {
	good := []Key{{"example-in", "web", "4.2.0"}, {"a:b.c_d", "androidtv", "4.2.*"}, {"t", "web", "*"}, {"t", "web", "4.*"}, {"t", "web", "4.2.0-beta.1+b7"}}
	for _, k := range good {
		if err := k.Check(); err != nil {
			t.Errorf("%v: %v", k, err)
		}
	}
	bad := []Key{{"", "web", "1"}, {"a b", "web", "1"}, {"t", "Web", "1"}, {"t", "web", ""}, {"t", "web", "4.*.1"}, {"t", "web", "4*"}, {"t", "web", "../x"}, {"t", "web", "4."}, {"t", "web", strings.Repeat("1", 65)}}
	for _, k := range bad {
		if err := k.Check(); !errors.Is(err, ErrInvalid) {
			t.Errorf("%v accepted", k)
		}
	}
	if got := strings.Join(Candidates("4.2.0"), " "); got != "4.2.0 4.2.0.* 4.2.* 4.* *" {
		t.Error(got)
	}
	if got := strings.Join(Candidates("7"), " "); got != "7 7.* *" {
		t.Error(got)
	}
	if got := strings.Join(Candidates("*"), " "); got != "*" {
		t.Error(got)
	}
}

func TestFileName(t *testing.T) {
	for in, want := range map[string]string{
		"example-in": "example-in", "Example-IN": "_45xample-_49_4e", "a:b": "a_3ab", "con": "_63on", "CON": "_43_4f_4e",
		"com1.x": "_63om1.x", "a.": "a_2e", ".a": "_2ea", "a_b": "a_5fb", "x.y": "x.y",
	} {
		if got := FileName(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
	seen := map[string]string{}
	for _, s := range []string{"ab", "AB", "aB", "a_42", "a:", "a_3a"} {
		f := strings.ToLower(FileName(s))
		if prev, dup := seen[f]; dup {
			t.Errorf("%q and %q share file %q", prev, s, f)
		}
		seen[f] = s
	}
}

func TestClock(t *testing.T) {
	s := open(t, t.TempDir())
	fixed := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	s.SetClock(func() time.Time { return fixed })
	v, _, _ := s.Put(ctx, Key{"t", "web", "1"}, []byte(`{"version":1}`), Meta{})
	if !v.CreatedAt.Equal(fixed) {
		t.Fatal(v.CreatedAt)
	}
}
