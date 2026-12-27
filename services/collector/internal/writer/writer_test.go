package writer

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func sampleRows() *Rows {
	return &Rows{
		Batches: []BatchRow{{BatchID: "0193d6c1-7a3e-7b2c-9d4e-5f6a7b8c9d0e", Kind: "analytics", DroppedEvents: "0", DroppedCriticalEvents: "0", Context: `{"a":1}`}},
		Events: []EventRow{
			{EventID: "0193d6c1-6f10-7c2d-8e3f-4a5b6c7d8e9f", Event: "pause", Seq: "42", MonoMs: "812345", Data: `{"reason":"user"}`, SessionID: nil},
			{EventID: "0193d6c1-6f10-7c2d-8e3f-4a5b6c7d8ea0", Event: "resume", Seq: "43", MonoMs: "812999", Data: `{"reason":"<b>"}`},
		},
		Logs:    []LogRow{{RecordHash: "ab", Seq: "1", MonoMs: "5", Msg: "hello"}},
		Crashes: []CrashRow{{ReportID: "0193d6d8-0c1d-7e2f-8a3b-4c5d6e7f8a9b", Report: "{}"}},
		Bundles: []BundleRow{{BundleID: "0193d6d8-0c1d-7e2f-8a3b-4c5d6e7f8a9c", TicketID: "OP-ABCDEFGHIJ", Bundle: "{}"}},
	}
}

func TestTables(t *testing.T) {
	r := sampleRows()
	if r.Len() != 6 {
		t.Fatal(r.Len())
	}
	tables, err := r.Tables()
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, tb := range tables {
		names = append(names, tb.Name)
	}
	if strings.Join(names, ",") != "batches,events,logs,crashes,diagnostics_bundles" {
		t.Fatal(names)
	}
	ev := tables[1]
	if ev.Rows != 2 || bytes.Count(ev.NDJSON, []byte("\n")) != 2 || !bytes.Contains(ev.NDJSON, []byte(`"seq":42`)) || !bytes.Contains(ev.NDJSON, []byte(`"session_id":null`)) || !bytes.Contains(ev.NDJSON, []byte(`\"<b>\"`)) {
		t.Fatalf("%s", ev.NDJSON)
	}
	if tables, _ := (&Rows{}).Tables(); len(tables) != 0 {
		t.Fatal("empty rows produce tables")
	}
}

func TestNDJSON(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "out")
	w, err := NewNDJSON(NDJSONConfig{Dir: dir, Fsync: true})
	if err != nil {
		t.Fatal(err)
	}
	day := time.Date(2026, 12, 26, 23, 59, 0, 0, time.UTC)
	w.SetClock(func() time.Time { return day })
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); w.Write(context.Background(), sampleRows()) }()
	}
	wg.Wait()
	day = day.Add(2 * time.Minute)
	if err := w.Write(context.Background(), &Rows{Events: sampleRows().Events}); err != nil {
		t.Fatal(err)
	}
	if err := w.Ping(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	count := func(name string) int {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		sc := bufio.NewScanner(bytes.NewReader(data))
		for sc.Scan() {
			var m map[string]any
			if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			n++
		}
		return n
	}
	if n := count("events-2026-12-26.ndjson"); n != 20 {
		t.Fatalf("events: %d", n)
	}
	if n := count("events-2026-12-27.ndjson"); n != 2 {
		t.Fatalf("next day: %d", n)
	}
	if n := count("diagnostics_bundles-2026-12-26.ndjson"); n != 10 {
		t.Fatalf("bundles: %d", n)
	}
}

type fakeClickHouse struct {
	mu       sync.Mutex
	requests []*http.Request
	bodies   [][]byte
	fail     int // answer the next n inserts with an error
	header   bool
}

func (f *fakeClickHouse) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	f.requests = append(f.requests, r)
	f.bodies = append(f.bodies, body)
	if r.URL.Path == "/ping" {
		io.WriteString(w, "Ok.\n")
		return
	}
	if f.fail > 0 {
		f.fail--
		w.WriteHeader(500)
		io.WriteString(w, "Code: 241. DB::Exception: Memory limit exceeded")
		return
	}
	if f.header {
		w.Header().Set("X-ClickHouse-Exception-Code", "27")
		io.WriteString(w, "Cannot parse input")
		return
	}
	w.WriteHeader(200)
}

func TestClickHouse(t *testing.T) {
	fake := &fakeClickHouse{}
	srv := httptest.NewServer(fake)
	defer srv.Close()
	w, err := NewClickHouse(ClickHouseConfig{URL: srv.URL, User: "collector", Password: "secret", Settings: map[string]string{"insert_deduplicate": "1"}}, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Write(context.Background(), sampleRows()); err != nil {
		t.Fatal(err)
	}
	if len(fake.requests) != 5 {
		t.Fatalf("%d inserts", len(fake.requests))
	}
	r := fake.requests[1]
	q := r.URL.Query()
	if r.Method != "POST" || q.Get("query") != "INSERT INTO openplayer.events FORMAT JSONEachRow" || q.Get("async_insert") != "1" || q.Get("wait_for_async_insert") != "1" ||
		q.Get("date_time_input_format") != "best_effort" || q.Get("insert_deduplicate") != "1" {
		t.Fatalf("request %s %v", r.Method, q)
	}
	if r.Header.Get("X-ClickHouse-User") != "collector" || r.Header.Get("X-ClickHouse-Key") != "secret" {
		t.Fatalf("auth %v", r.Header)
	}
	lines := strings.Split(strings.TrimSpace(string(fake.bodies[1])), "\n")
	var row map[string]any
	if len(lines) != 2 || json.Unmarshal([]byte(lines[0]), &row) != nil || row["event"] != "pause" || row["seq"] != 42.0 {
		t.Fatalf("body %q", fake.bodies[1])
	}
	if err := w.Ping(context.Background()); err != nil || fake.requests[5].URL.Path != "/ping" {
		t.Fatalf("ping: %v", err)
	}
	fake.fail = 1
	if err := w.Write(context.Background(), sampleRows()); err == nil || !strings.Contains(err.Error(), "Memory limit exceeded") || !strings.Contains(err.Error(), "batches") {
		t.Fatalf("500: %v", err)
	}
	fake.header = true
	if err := w.Write(context.Background(), sampleRows()); err == nil || !strings.Contains(err.Error(), "exception 27") {
		t.Fatalf("exception header: %v", err)
	}
	srv.Close()
	if err := w.Ping(context.Background()); err == nil {
		t.Fatal("ping of a closed server")
	}
	for _, bad := range []ClickHouseConfig{{URL: "clickhouse:8123"}, {URL: "ftp://x"}, {URL: "http://x", Database: "a;DROP"}} {
		if _, err := NewClickHouse(bad, nil); err == nil {
			t.Errorf("%+v accepted", bad)
		}
	}
	if _, err := New(Config{Type: "kafka"}); err == nil {
		t.Error("unknown writer type accepted")
	}
}

// The DDL in services/clickhouse declares exactly the columns of the rows.
func TestDDLMatchesRows(t *testing.T) {
	ddl, err := os.ReadFile(filepath.Join("..", "..", "..", "clickhouse", "001_openplayer.sql"))
	if err != nil {
		t.Fatal(err)
	}
	tables := map[string][]string{}
	re := regexp.MustCompile(`(?s)CREATE TABLE IF NOT EXISTS openplayer\.(\w+)\s*\((.*?)\n\)\nENGINE`)
	col := regexp.MustCompile("^\\s*`?(\\w+)`?\\s+\\S")
	for _, m := range re.FindAllStringSubmatch(string(ddl), -1) {
		for _, line := range strings.Split(m[2], "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "--") || strings.HasPrefix(line, "INDEX") {
				continue
			}
			if c := col.FindStringSubmatch(line); c != nil {
				tables[m[1]] = append(tables[m[1]], c[1])
			}
		}
	}
	for name, typ := range map[string]reflect.Type{
		TableBatches: reflect.TypeOf(BatchRow{}), TableEvents: reflect.TypeOf(EventRow{}), TableLogs: reflect.TypeOf(LogRow{}),
		TableCrashes: reflect.TypeOf(CrashRow{}), TableBundles: reflect.TypeOf(BundleRow{}),
	} {
		var fields []string
		for i := 0; i < typ.NumField(); i++ {
			fields = append(fields, strings.Split(typ.Field(i).Tag.Get("json"), ",")[0])
		}
		got := append([]string(nil), tables[name]...)
		sort.Strings(got)
		sort.Strings(fields)
		if strings.Join(got, ",") != strings.Join(fields, ",") {
			t.Errorf("table %s:\n DDL  %v\n rows %v", name, got, fields)
		}
	}
	if len(tables) != 5 {
		t.Fatalf("tables in the DDL: %v", tables)
	}
}
