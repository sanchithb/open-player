package signing

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestParseTime(t *testing.T) {
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	for in, want := range map[string]int64{
		"now": now.Unix(), "1798243200": 1798243200, "2026-12-26T00:00:00Z": 1798243200, " 2026-12-26T05:30:00+05:30 ": 1798243200,
	} {
		got, err := ParseTime(in, now)
		if err != nil || got.Unix() != want {
			t.Errorf("%q: %v %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "tomorrow", "2026-12-26", "1.5"} {
		if _, err := ParseTime(bad, now); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestWriteOutput(t *testing.T) {
	var buf bytes.Buffer
	if err := WriteOutput("", []byte("a.b.c"), &buf); err != nil || buf.String() != "a.b.c\n" {
		t.Fatalf("stdout %q %v", buf.String(), err)
	}
	p := filepath.Join(t.TempDir(), "x.jws")
	if err := WriteOutput(p, []byte("a.b.c"), &buf); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(p); string(data) != "a.b.c" {
		t.Fatalf("file %q", data)
	}
}

func TestLoadTrustNeedsRoots(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "keyset.jws")
	os.WriteFile(p, []byte("x.y.z"), 0o644)
	if _, err := LoadTrust(TrustOptions{Keyset: p}); err == nil {
		t.Fatal("a keyset without trusted roots was accepted")
	}
	if _, err := LoadTrust(TrustOptions{Keyset: p, KeysetJSON: p}); err == nil {
		t.Fatal("both keyset forms accepted")
	}
}
