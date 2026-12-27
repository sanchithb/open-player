package ingest

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"openplayer.dev/services/collector/internal/writer"
)

type fakeWriter struct {
	mu      sync.Mutex
	rows    writer.Rows
	writes  int
	fail    error
	pingErr error
	block   chan struct{}
}

func (f *fakeWriter) Write(_ context.Context, r *writer.Rows) error {
	if f.block != nil {
		<-f.block
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.writes++
	if f.fail != nil {
		return f.fail
	}
	f.rows.Batches = append(f.rows.Batches, r.Batches...)
	f.rows.Events = append(f.rows.Events, r.Events...)
	f.rows.Logs = append(f.rows.Logs, r.Logs...)
	f.rows.Crashes = append(f.rows.Crashes, r.Crashes...)
	f.rows.Bundles = append(f.rows.Bundles, r.Bundles...)
	return nil
}

func (f *fakeWriter) Ping(context.Context) error { return f.pingErr }
func (f *fakeWriter) Close() error               { return nil }

func newServer(t *testing.T, mutate func(*Config)) (*Server, *fakeWriter, http.Handler) {
	t.Helper()
	cfg := DefaultConfig()
	if mutate != nil {
		mutate(&cfg)
	}
	if err := cfg.Check(); err != nil {
		t.Fatal(err)
	}
	fw := &fakeWriter{}
	s, err := New(cfg, fw, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	s.SetClock(func() time.Time { return time.Date(2026, 12, 18, 10, 0, 11, 0, time.UTC) })
	return s, fw, s.Handler()
}

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func compact(t *testing.T, b []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := json.Compact(&buf, b); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func gz(b []byte) []byte {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	zw.Write(b)
	zw.Close()
	return buf.Bytes()
}

func post(t *testing.T, h http.Handler, path, contentType string, body []byte, headers ...string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	req := httptest.NewRequest("POST", path, bytes.NewReader(body))
	req.RemoteAddr = "203.0.113.77:51000"
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var m map[string]any
	json.Unmarshal(rec.Body.Bytes(), &m)
	return rec, m
}

func TestEventsBatch(t *testing.T) {
	_, fw, h := newServer(t, nil)
	rec, m := post(t, h, "/v1/events", "application/json", fixture(t, "analytics-batch.json"), "X-OpenPlayer-Schema", "openplayer.analytics/1.0")
	if rec.Code != 200 || m["accepted"] != 1.0 || m["duplicates"] != 0.0 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if len(fw.rows.Events) != 1 || len(fw.rows.Batches) != 1 {
		t.Fatalf("rows %+v", fw.rows)
	}
	ev := fw.rows.Events[0]
	if ev.Event != "pause" || ev.Seq != "42" || ev.TenantID != "example-in" || ev.ClientIP != "203.0.113.0" || ev.ContentID != "live-ch-101" ||
		ev.PositionS != json.Number("1234.5") || ev.Data != `{"reason":"user"}` || ev.ReceivedAt != "2026-12-18T10:00:11.000Z" || ev.Platform != "tizen" ||
		ev.UserID == nil || ev.Experiments != `{"abr-v2":"treatment"}` || ev.ClockOffsetMs != json.Number("-42") || ev.PreviousSessionID != nil {
		t.Fatalf("event row %+v", ev)
	}
	b := fw.rows.Batches[0]
	if b.Kind != "analytics" || b.DroppedEvents != "0" || b.DroppedCriticalEvents != "0" || !strings.Contains(b.Context, `"tenant_id":"example-in"`) {
		t.Fatalf("batch row %+v", b)
	}
	// A resend is acknowledged (2xx) and stores nothing (§S10.7 rule 5).
	rec, m = post(t, h, "/v1/events", "application/json", fixture(t, "analytics-batch.json"))
	if rec.Code != 200 || m["accepted"] != 0.0 || m["duplicates"] != 1.0 || len(fw.rows.Events) != 1 || len(fw.rows.Batches) != 1 {
		t.Fatalf("resend: %d %s %+v", rec.Code, rec.Body, fw.rows)
	}
}

func TestEventsNDJSONGzipAndSniffing(t *testing.T) {
	_, fw, h := newServer(t, nil)
	l1 := compact(t, fixture(t, "event-line.json"))
	l2 := bytes.Replace(l1, []byte(`"event_id":"`), []byte(`"event_id":"0`), 1)
	var m1 map[string]any
	json.Unmarshal(l1, &m1)
	id := m1["event_id"].(string)
	l2 = bytes.Replace(l1, []byte(id), []byte(id[:len(id)-4]+"ffff"), 1)
	body := append(append(append(append([]byte{}, l1...), '\n'), l2...), []byte("\r\n\n")...)
	rec, m := post(t, h, "/v1/events", "application/x-ndjson", gz(body), "Content-Encoding", "gzip")
	if rec.Code != 200 || m["accepted"] != 2.0 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if len(fw.rows.Events) != 2 || len(fw.rows.Batches) != 1 {
		t.Fatalf("drop counters must be counted once per batch_id: %d events, %d batches", len(fw.rows.Events), len(fw.rows.Batches))
	}
	// Without a JSON Content-Type (sendBeacon sends text/plain) the body is sniffed.
	batch := bytes.Replace(fixture(t, "analytics-batch.json"), []byte("0193d6c1-6f10-7c2d-8e3f-4a5b6c7d8e9f"), []byte("0193d6c1-6f10-7c2d-8e3f-4a5b6c7d8eaa"), 1)
	if rec, m := post(t, h, "/v1/events", "text/plain;charset=UTF-8", batch); rec.Code != 200 || m["accepted"] != 1.0 {
		t.Fatalf("sniffed batch: %d %s", rec.Code, rec.Body)
	}
	l3 := bytes.Replace(l1, []byte(id), []byte(id[:len(id)-4]+"eeee"), 1)
	if rec, m := post(t, h, "/v1/events", "", l3); rec.Code != 200 || m["accepted"] != 1.0 {
		t.Fatalf("sniffed line: %d %s", rec.Code, rec.Body)
	}
}

func TestRejections(t *testing.T) {
	_, fw, h := newServer(t, func(c *Config) {
		c.MaxBodyBytes, c.MaxDecodedBytes, c.MaxRecords = 4096, 8192, 1
		c.Tenants = []string{"example-in"}
	})
	batch := fixture(t, "analytics-batch.json")
	var doc map[string]any
	json.Unmarshal(batch, &doc)
	mutated := func(f func(map[string]any)) []byte {
		var d map[string]any
		json.Unmarshal(batch, &d)
		f(d)
		b, _ := json.Marshal(d)
		return b
	}
	twoEvents := mutated(func(d map[string]any) {
		evs := d["events"].([]any)
		e2 := map[string]any{}
		for k, v := range evs[0].(map[string]any) {
			e2[k] = v
		}
		e2["event_id"] = "0193d6c1-6f10-7c2d-8e3f-4a5b6c7d8eab"
		d["events"] = append(evs, e2)
	})
	cases := []struct {
		name, ct string
		body     []byte
		headers  []string
		status   int
		code     string
	}{
		{"invalid json", "application/json", []byte(`{"schema":`), nil, 400, "invalid-json"},
		{"trailing data", "application/json", append(append([]byte{}, batch...), []byte(" {}")...), nil, 400, "invalid-json"},
		{"array", "application/json", []byte(`[1]`), nil, 400, "invalid-json"},
		{"schema", "application/json", mutated(func(d map[string]any) { delete(d, "context") }), nil, 400, "schema-invalid"},
		{"major 2", "application/json", mutated(func(d map[string]any) { d["schema"] = "openplayer.analytics/2.0" }), nil, 400, "schema-invalid"},
		{"unknown event in 1.0", "application/json", mutated(func(d map[string]any) { d["events"].([]any)[0].(map[string]any)["event"] = "teleport" }), nil, 400, "schema-invalid"},
		{"tenant", "application/json", mutated(func(d map[string]any) {
			d["context"].(map[string]any)["app"].(map[string]any)["tenant_id"] = "example-us"
		}), nil, 400, "tenant-not-accepted"},
		{"too many records", "application/json", twoEvents, nil, 413, "too-many-records"},
		{"too large", "application/json", bytes.Repeat([]byte(" "), 5000), nil, 413, "too-large"},
		{"gzip bomb", "application/json", gz(bytes.Repeat([]byte(" "), 20000)), []string{"Content-Encoding", "gzip"}, 413, "too-large"},
		{"bad gzip", "application/json", []byte("not gzip"), []string{"Content-Encoding", "gzip"}, 400, "invalid-gzip"},
		{"brotli", "application/json", batch, []string{"Content-Encoding", "br"}, 415, "unsupported-encoding"},
		{"protobuf", "application/x-protobuf", []byte{1, 2}, nil, 415, "unsupported-media-type"},
		{"ndjson bad line", "application/x-ndjson", []byte("{}\nnot json\n"), nil, 400, "invalid-json"},
		{"ndjson empty", "application/x-ndjson", []byte("\n\n"), nil, 400, "empty"},
	}
	for _, c := range cases {
		rec, m := post(t, h, "/v1/events", c.ct, c.body, c.headers...)
		if rec.Code != c.status || m["error"] != c.code {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
		if c.status == 415 && rec.Header().Get("Accept-Post") == "" {
			t.Errorf("%s: no Accept-Post", c.name)
		}
	}
	if fw.writes != 0 {
		t.Fatalf("%d writes for rejected batches", fw.writes)
	}
	rec, m := post(t, h, "/v1/events", "application/json", mutated(func(d map[string]any) { delete(d, "sent_at") }))
	issues, _ := m["issues"].([]any)
	if rec.Code != 400 || len(issues) == 0 || !strings.Contains(rec.Body.String(), `"pointer":""`) {
		t.Fatalf("issues: %s", rec.Body)
	}
}

// Minor versions are additive (§S20): a 1.1 batch may carry members and enum values that a
// 1.0 collector does not know.
func TestForwardCompatibility(t *testing.T) {
	_, fw, h := newServer(t, nil)
	var d map[string]any
	json.Unmarshal(fixture(t, "analytics-batch.json"), &d)
	d["context"].(map[string]any)["device"].(map[string]any)["hdmi_cec"] = true
	d["events"].([]any)[0].(map[string]any)["data"] = map[string]any{"reason": "voice-assistant"}
	body, _ := json.Marshal(d)
	if rec, _ := post(t, h, "/v1/events", "application/json", body); rec.Code != 400 {
		t.Fatalf("1.0 with unknown members: %d", rec.Code)
	}
	d["schema"] = "openplayer.analytics/1.1"
	body, _ = json.Marshal(d)
	if rec, _ := post(t, h, "/v1/events", "application/json", body); rec.Code != 200 || len(fw.rows.Events) != 1 {
		t.Fatalf("1.1: %d %s", rec.Code, rec.Body)
	}
	// Type errors still reject a later minor.
	d["events"].([]any)[0].(map[string]any)["seq"] = "forty-two"
	body, _ = json.Marshal(d)
	if rec, _ := post(t, h, "/v1/events", "application/json", body); rec.Code != 400 {
		t.Fatalf("1.1 with a type error: %d", rec.Code)
	}
}

func TestOverloadAndRateLimit(t *testing.T) {
	s, fw, h := newServer(t, func(c *Config) { c.MaxInFlight = 1; c.RetryAfter = 7 * time.Second })
	fw.block = make(chan struct{})
	done := make(chan int)
	go func() {
		rec, _ := post(t, h, "/v1/events", "application/json", fixture(t, "analytics-batch.json"))
		done <- rec.Code
	}()
	// Wait until the first request holds the only slot.
	for i := 0; len(s.sem) == 0; i++ {
		if i > 1000 {
			t.Fatal("first request never started")
		}
		time.Sleep(time.Millisecond)
	}
	rec, m := post(t, h, "/v1/crash", "application/json", fixture(t, "crash-report.json"))
	if rec.Code != 503 || m["error"] != "overloaded" || rec.Header().Get("Retry-After") != "7" {
		t.Fatalf("overload: %d %v %s", rec.Code, rec.Header(), rec.Body)
	}
	close(fw.block)
	if code := <-done; code != 200 {
		t.Fatalf("first request: %d", code)
	}
	_, _, h2 := newServer(t, func(c *Config) { c.RateLimit = RateLimit{RequestsPerSecond: 1, Burst: 1} })
	if rec, _ := post(t, h2, "/v1/crash", "application/json", fixture(t, "crash-report.json")); rec.Code != 200 {
		t.Fatalf("first: %d", rec.Code)
	}
	rec, m = post(t, h2, "/v1/crash", "application/json", fixture(t, "crash-report.json"))
	if rec.Code != 429 || m["error"] != "rate-limited" || rec.Header().Get("Retry-After") != "10" {
		t.Fatalf("rate limit: %d %v", rec.Code, rec.Header())
	}
}

func TestWriterFailureIsRetryable(t *testing.T) {
	_, fw, h := newServer(t, nil)
	fw.fail = errors.New("clickhouse down")
	rec, m := post(t, h, "/v1/events", "application/json", fixture(t, "analytics-batch.json"))
	if rec.Code != 503 || m["error"] != "storage-unavailable" || rec.Header().Get("Retry-After") != "10" {
		t.Fatalf("failure: %d %s", rec.Code, rec.Body)
	}
	fw.fail = nil
	// The resend is stored: the failed attempt released its IDs.
	if rec, m := post(t, h, "/v1/events", "application/json", fixture(t, "analytics-batch.json")); rec.Code != 200 || m["accepted"] != 1.0 {
		t.Fatalf("resend: %d %s", rec.Code, rec.Body)
	}
}

func TestLogs(t *testing.T) {
	_, fw, h := newServer(t, nil)
	rec, m := post(t, h, "/v1/logs", "application/json", gz(fixture(t, "log-batch.json")), "Content-Encoding", "gzip")
	if rec.Code != 200 || m["accepted"] != 2.0 || len(fw.rows.Logs) != 2 || len(fw.rows.Batches) != 1 || fw.rows.Batches[0].Kind != "logs" {
		t.Fatalf("%d %s %+v", rec.Code, rec.Body, fw.rows)
	}
	lr := fw.rows.Logs[0]
	if lr.Level != "error" || lr.Cat != "net" || lr.BatchID != "0193d6d8-0c1d-7e2f-8a3b-4c5d6e7f8a9b" || len(lr.RecordHash) != 64 || lr.TenantID != "example-in" {
		t.Fatalf("log row %+v", lr)
	}
	if rec, m := post(t, h, "/v1/logs", "application/json", fixture(t, "log-batch.json")); rec.Code != 200 || m["duplicates"] != 2.0 {
		t.Fatalf("resend: %d %s", rec.Code, rec.Body)
	}
	// The same records as NDJSON lines (each with its context) are the same records.
	var batch map[string]any
	json.Unmarshal(fixture(t, "log-batch.json"), &batch)
	var lines bytes.Buffer
	for _, r := range batch["records"].([]any) {
		rm := r.(map[string]any)
		rm["context"] = batch["context"]
		b, _ := json.Marshal(rm)
		lines.Write(append(b, '\n'))
	}
	rec, m = post(t, h, "/v1/logs", "application/x-ndjson", lines.Bytes())
	if rec.Code != 200 || m["duplicates"] != 2.0 {
		t.Fatalf("ndjson duplicates: %d %s", rec.Code, rec.Body)
	}
	newLine := bytes.Replace(lines.Bytes(), []byte(`"seq":4106`), []byte(`"seq":4108`), 1)
	if rec, m := post(t, h, "/v1/logs", "application/x-ndjson", newLine); rec.Code != 200 || m["accepted"] != 1.0 || fw.rows.Logs[2].BatchID != nil {
		t.Fatalf("ndjson: %d %s", rec.Code, rec.Body)
	}
	noContext := bytes.Replace(bytes.SplitN(lines.Bytes(), []byte("\n"), 2)[0], []byte(`"context"`), []byte(`"ctx"`), 1)
	if rec, _ := post(t, h, "/v1/logs", "application/x-ndjson", noContext); rec.Code != 400 {
		t.Fatalf("line without context: %d", rec.Code)
	}
}

func TestDiagnosticsBundle(t *testing.T) {
	_, fw, h := newServer(t, nil)
	rec, m := post(t, h, "/v1/logs", "application/json", fixture(t, "diagnostics-bundle.json"))
	ticket, _ := m["ticketId"].(string)
	if rec.Code != 200 || !regexp.MustCompile(`^[A-Za-z0-9-]{4,64}$`).MatchString(ticket) || len(m) != 1 || len(fw.rows.Bundles) != 1 || fw.rows.Bundles[0].TicketID != ticket {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	// A resent bundle gets the same ticket and is stored once.
	rec, m = post(t, h, "/v1/logs", "application/json", fixture(t, "diagnostics-bundle.json"))
	if rec.Code != 200 || m["ticketId"] != ticket || len(fw.rows.Bundles) != 1 {
		t.Fatalf("resend: %d %s", rec.Code, rec.Body)
	}
	bad := bytes.Replace(fixture(t, "diagnostics-bundle.json"), []byte(`"trigger"`), []byte(`"trigger_"`), 1)
	if rec, _ := post(t, h, "/v1/logs", "application/json", bad); rec.Code != 400 {
		t.Fatalf("invalid bundle: %d", rec.Code)
	}
}

func TestCrash(t *testing.T) {
	_, fw, h := newServer(t, func(c *Config) { c.IP = "drop" })
	rec, m := post(t, h, "/v1/crash", "application/json", fixture(t, "crash-report.json"))
	if rec.Code != 200 || m["accepted"] != 1.0 || len(fw.rows.Crashes) != 1 || fw.rows.Crashes[0].ClientIP != "" || fw.rows.Crashes[0].Kind == "" {
		t.Fatalf("%d %s %+v", rec.Code, rec.Body, fw.rows.Crashes)
	}
	if rec, m := post(t, h, "/v1/crash", "application/json", fixture(t, "crash-report.json")); rec.Code != 200 || m["duplicates"] != 1.0 {
		t.Fatalf("resend: %d %s", rec.Code, rec.Body)
	}
	if rec, _ := post(t, h, "/v1/crash", "application/x-ndjson", fixture(t, "crash-report.json")); rec.Code != 415 {
		t.Fatalf("ndjson crash: %d", rec.Code)
	}
}

func TestTrustedProxyAndCORS(t *testing.T) {
	_, fw, h := newServer(t, func(c *Config) { c.TrustedProxies = []string{"203.0.113.0/24"} })
	post(t, h, "/v1/events", "application/json", fixture(t, "analytics-batch.json"), "X-Forwarded-For", "2001:db8:abcd:12::7")
	if len(fw.rows.Events) != 1 || fw.rows.Events[0].ClientIP != "2001:db8:abcd::" {
		t.Fatalf("rows %+v", fw.rows.Events)
	}
	req := httptest.NewRequest("OPTIONS", "/v1/events", nil)
	req.Header.Set("Origin", "https://app.example.com")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "content-type, content-encoding, x-openplayer-batch")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 204 || !strings.Contains(rec.Header().Get("Access-Control-Allow-Headers"), "Content-Encoding") || !strings.Contains(rec.Header().Get("Access-Control-Allow-Methods"), "POST") {
		t.Fatalf("preflight %d %v", rec.Code, rec.Header())
	}
	resp := httptest.NewRecorder()
	r2 := httptest.NewRequest("POST", "/v1/events", bytes.NewReader([]byte("{")))
	r2.Header.Set("Origin", "https://app.example.com")
	h.ServeHTTP(resp, r2)
	if resp.Header().Get("Access-Control-Expose-Headers") != "Retry-After" {
		t.Fatalf("expose %v", resp.Header())
	}
}

func TestReadinessFollowsTheWriter(t *testing.T) {
	s, fw, h := newServer(t, nil)
	get := func() int {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", "/readyz", nil))
		return rec.Code
	}
	if get() != 200 {
		t.Fatal("not ready")
	}
	fw.pingErr = errors.New("down")
	s.SetClock(func() time.Time { return time.Date(2026, 12, 18, 10, 1, 0, 0, time.UTC) }) // past the 5 s cache
	if get() != 503 {
		t.Fatal("ready although storage is down")
	}
}

// Every example of the schemas is accepted, every invalid example rejected.
func TestSchemaExamples(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..", "schemas", "examples")
	if _, err := os.Stat(root); err != nil {
		t.Skip("schemas/examples not available")
	}
	_, _, h := newServer(t, nil)
	check := func(dir, path, contentType string, line bool) {
		valid, _ := filepath.Glob(filepath.Join(root, dir, "*.json"))
		invalid, _ := filepath.Glob(filepath.Join(root, dir, "invalid", "*.json"))
		if len(valid) == 0 {
			t.Errorf("no examples in %s", dir)
		}
		for _, list := range [][]string{valid, invalid} {
			for _, f := range list {
				b, _ := os.ReadFile(f)
				if line {
					b = compact(t, b)
				}
				rec, _ := post(t, h, path, contentType, b)
				want := 200
				if strings.Contains(filepath.ToSlash(f), "/invalid/") {
					want = 400
				}
				if rec.Code != want {
					t.Errorf("%s/%s: %d, want %d: %s", dir, filepath.Base(f), rec.Code, want, rec.Body)
				}
			}
		}
	}
	check("analytics-batch", "/v1/events", "application/json", false)
	check("analytics-event", "/v1/events", "application/x-ndjson", true)
	check("log-batch", "/v1/logs", "application/json", false)
	check("diagnostics-bundle", "/v1/logs", "application/json", false)
	check("crash-report", "/v1/crash", "application/json", false)
}

func TestLoadConfig(t *testing.T) {
	p := filepath.Join(t.TempDir(), "c.yaml")
	os.WriteFile(p, []byte("listen: \":9001\"\nwriter:\n  type: clickhouse\n  clickhouse:\n    url: http://clickhouse:8123\n    settings: {async_insert_busy_timeout_ms: \"200\"}\nrateLimit: {requestsPerSecond: 100, burst: 200}\n"), 0o644)
	env := map[string]string{EnvPrefix + "CLICKHOUSE_PASSWORD": "pw", EnvPrefix + "TENANTS": "a,b", EnvPrefix + "IP": "drop"}
	c, err := LoadConfig(p, func(k string) string { return env[k] })
	if err != nil {
		t.Fatal(err)
	}
	if c.Listen != ":9001" || c.Writer.Type != "clickhouse" || c.Writer.ClickHouse.Password != "pw" || len(c.Tenants) != 2 || c.IP != "drop" ||
		c.RateLimit.Burst != 200 || c.Writer.ClickHouse.Settings["async_insert_busy_timeout_ms"] != "200" || c.MaxBodyBytes != 1<<20 {
		t.Fatalf("%+v", c)
	}
	env[EnvPrefix+"IP"] = "keep"
	if _, err := LoadConfig(p, func(k string) string { return env[k] }); err == nil {
		t.Fatal("ip keep accepted")
	}
}

func TestTicketID(t *testing.T) {
	a, b := TicketID("0193d6d8-0c1d-7e2f-8a3b-4c5d6e7f8a9b"), TicketID("0193d6d8-0c1d-7e2f-8a3b-4c5d6e7f8a9c")
	if a == b || len(a) != 13 || !strings.HasPrefix(a, "OP-") || a != TicketID("0193d6d8-0c1d-7e2f-8a3b-4c5d6e7f8a9b") {
		t.Fatal(a, b)
	}
}

func TestDedupeGenerations(t *testing.T) {
	d := NewDedupe(2)
	if got := d.Reserve([]string{"a", "b", "a"}); !got[0] || !got[1] || got[2] {
		t.Fatal(got)
	}
	d.Reserve([]string{"c"}) // a, b move to the previous generation
	if got := d.Reserve([]string{"a", "c"}); got[0] || got[1] {
		t.Fatal("remembered IDs reported new", got)
	}
	d.Reserve([]string{"d", "e"}) // a, b are forgotten
	if got := d.Reserve([]string{"a"}); !got[0] {
		t.Fatal("oldest generation not dropped")
	}
	d.Release([]string{"a"})
	if got := d.Reserve([]string{"a"}); !got[0] {
		t.Fatal("released ID still remembered")
	}
}
