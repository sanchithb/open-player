package svc

import (
	"bytes"
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type sample struct {
	Listen  string        `yaml:"listen"`
	Timeout time.Duration `yaml:"timeout"`
	Hosts   []string      `yaml:"hosts"`
	Max     int           `yaml:"max"`
	Flag    bool          `yaml:"flag"`
	Log     LogConfig     `yaml:"log"`
}

func TestLoadYAMLAndEnv(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "c.yaml")
	os.WriteFile(p, []byte("listen: \":9000\"\ntimeout: 15s\nhosts: [a, b]\nmax: 3\nlog:\n  level: debug\n"), 0o644)
	c := sample{Listen: ":8080"}
	if err := LoadYAML(p, &c); err != nil {
		t.Fatal(err)
	}
	if c.Listen != ":9000" || c.Timeout != 15*time.Second || len(c.Hosts) != 2 || c.Max != 3 || c.Log.Level != "debug" {
		t.Fatalf("%+v", c)
	}
	env := map[string]string{"X_LISTEN": ":7000", "X_TIMEOUT": "2m", "X_HOSTS": " c , d ", "X_MAX": "9", "X_FLAG": "true"}
	err := ApplyEnv(func(k string) string { return env[k] }, []EnvVar{
		String("X_LISTEN", &c.Listen), Duration("X_TIMEOUT", &c.Timeout), List("X_HOSTS", &c.Hosts), Int("X_MAX", &c.Max), Bool("X_FLAG", &c.Flag), String("X_UNSET", &c.Log.Level),
	})
	if err != nil || c.Listen != ":7000" || c.Timeout != 2*time.Minute || strings.Join(c.Hosts, ",") != "c,d" || c.Max != 9 || !c.Flag || c.Log.Level != "debug" {
		t.Fatalf("%+v %v", c, err)
	}
	if err := ApplyEnv(func(string) string { return "x" }, []EnvVar{Int("X_MAX", &c.Max)}); err == nil || !strings.Contains(err.Error(), "X_MAX") {
		t.Fatalf("bad int: %v", err)
	}
	os.WriteFile(p, []byte("listen: x\ntypo: 1\n"), 0o644)
	if err := LoadYAML(p, &c); err == nil {
		t.Fatal("unknown key accepted")
	}
	os.WriteFile(p, []byte("timeout: 15\n"), 0o644)
	if err := LoadYAML(p, &c); err == nil {
		t.Fatal("a duration without unit accepted")
	}
	os.WriteFile(p, nil, 0o644)
	if err := LoadYAML(p, &c); err != nil {
		t.Fatalf("empty file: %v", err)
	}
	if err := LoadYAML("", &c); err != nil {
		t.Fatal(err)
	}
}

func TestLogger(t *testing.T) {
	var buf bytes.Buffer
	l, err := NewLogger(&buf, LogConfig{Level: "warn"})
	if err != nil {
		t.Fatal(err)
	}
	l.Info("hidden")
	l.Warn("shown", "k", 1)
	if strings.Contains(buf.String(), "hidden") || !strings.Contains(buf.String(), `"msg":"shown"`) {
		t.Fatalf("%s", buf.String())
	}
	if _, err := NewLogger(&buf, LogConfig{Level: "loud"}); err == nil {
		t.Fatal("bad level accepted")
	}
	if _, err := NewLogger(&buf, LogConfig{Format: "xml"}); err == nil {
		t.Fatal("bad format accepted")
	}
}

func TestTruncate(t *testing.T) {
	for in, want := range map[string]string{
		"203.0.113.77":                "203.0.113.0",
		"::ffff:198.51.100.9":         "198.51.100.0",
		"2001:db8:1234:5678::1":       "2001:db8:1234::",
		"fe80::1%eth0":                "fe80::",
		"2001:0db8:ffff:ffff:ffff::1": "2001:db8:ffff::",
	} {
		if got := TruncateString(netip.MustParseAddr(in)); got != want {
			t.Errorf("%s: %s, want %s", in, got, want)
		}
	}
	if TruncateString(netip.Addr{}) != "" {
		t.Error("invalid address")
	}
}

func TestClientIP(t *testing.T) {
	c, err := NewClientIP([]string{"10.0.0.0/8", "192.0.2.1"})
	if err != nil {
		t.Fatal(err)
	}
	req := func(remote, xff string) *http.Request {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = remote
		if xff != "" {
			r.Header.Set("X-Forwarded-For", xff)
		}
		return r
	}
	cases := []struct{ remote, xff, want string }{
		{"203.0.113.5:1234", "", "203.0.113.5"},
		{"203.0.113.5:1234", "198.51.100.1", "203.0.113.5"},                  // untrusted peer: XFF ignored
		{"10.1.2.3:443", "198.51.100.1", "198.51.100.1"},                     // trusted proxy
		{"10.1.2.3:443", "198.51.100.1, 10.9.9.9", "198.51.100.1"},           // proxies skipped from the right
		{"10.1.2.3:443", "1.2.3.4, 198.51.100.1, 192.0.2.1", "198.51.100.1"}, // spoofed left-most ignored
		{"10.1.2.3:443", "garbage", "10.1.2.3"},
		{"[2001:db8::1]:80", "", "2001:db8::1"},
	}
	for _, cs := range cases {
		if got := c.Addr(req(cs.remote, cs.xff)); got.String() != cs.want {
			t.Errorf("%s %q: %s, want %s", cs.remote, cs.xff, got, cs.want)
		}
	}
	if got := c.Truncated(req("10.1.2.3:443", "198.51.100.77")); got != "198.51.100.0" {
		t.Errorf("truncated %s", got)
	}
	if _, err := NewClientIP([]string{"not-an-ip"}); err == nil {
		t.Error("bad proxy accepted")
	}
}

func TestCORS(t *testing.T) {
	h := CORS(CORSConfig{AllowOrigins: []string{"https://app.example.com"}}, []string{"GET"}, []string{"If-None-Match"}, []string{"ETag"}, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(299) }))
	pre := httptest.NewRequest("OPTIONS", "/x", nil)
	pre.Header.Set("Origin", "https://app.example.com")
	pre.Header.Set("Access-Control-Request-Method", "GET")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, pre)
	if rec.Code != 204 || rec.Header().Get("Access-Control-Allow-Origin") != "https://app.example.com" || rec.Header().Get("Access-Control-Allow-Headers") != "If-None-Match" {
		t.Fatalf("preflight %d %v", rec.Code, rec.Header())
	}
	get := httptest.NewRequest("GET", "/x", nil)
	get.Header.Set("Origin", "https://evil.example.com")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, get)
	if rec.Code != 299 || rec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("other origin %d %v", rec.Code, rec.Header())
	}
	star := CORS(CORSConfig{}, nil, nil, []string{"ETag"}, http.NotFoundHandler())
	get.Header.Set("Origin", "https://any.example")
	rec = httptest.NewRecorder()
	star.ServeHTTP(rec, get)
	if rec.Header().Get("Access-Control-Allow-Origin") != "*" || rec.Header().Get("Access-Control-Expose-Headers") != "ETag" {
		t.Fatalf("wildcard %v", rec.Header())
	}
}

func TestRunAndShutdown(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ready := &Readiness{}
	healthy := true
	ready.Add("db", func(context.Context) error {
		if !healthy {
			return errors.New("down")
		}
		return nil
	})
	mux := http.NewServeMux()
	mux.Handle("GET /healthz", HealthHandler())
	mux.Handle("GET /readyz", ready.Handler())
	mux.HandleFunc("GET /panic", func(http.ResponseWriter, *http.Request) { panic("boom") })
	ip, _ := NewClientIP(nil)
	var logs bytes.Buffer
	log, _ := NewLogger(&logs, LogConfig{})
	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan error, 1)
	var flushed bool
	go func() {
		stopped <- Run(ctx, RunOptions{Listeners: []Listener{{Name: "public", Handler: Common(log, ip, mux), Listener: ln}}, Logger: log, Ready: ready,
			OnStop: func(context.Context) error { flushed = true; return nil }})
	}()
	base := "http://" + ln.Addr().String()
	if err := Probe(context.Background(), base+"/readyz"); err != nil {
		t.Fatal(err)
	}
	healthy = false
	if err := Probe(context.Background(), base+"/readyz"); err == nil {
		t.Fatal("ready although a check fails")
	}
	if err := Probe(context.Background(), base+"/healthz"); err != nil {
		t.Fatal(err)
	}
	resp, err := http.Get(base + "/panic")
	if err != nil || resp.StatusCode != 500 || resp.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("panic: %v %v", resp, err)
	}
	resp.Body.Close()
	cancel()
	select {
	case err := <-stopped:
		if err != nil || !flushed {
			t.Fatalf("stop: %v, flushed %v", err, flushed)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no shutdown")
	}
	if !strings.Contains(logs.String(), `"msg":"panic"`) || !strings.Contains(logs.String(), `"client":"127.0.0.0"`) {
		t.Fatalf("logs: %s", logs.String())
	}
	if f := ready.Check(context.Background()); f["shutdown"] == "" {
		t.Fatal("still ready after shutdown")
	}
}

func TestProbeURL(t *testing.T) {
	for in, want := range map[string]string{
		":8080": "http://127.0.0.1:8080/readyz", "0.0.0.0:9000": "http://127.0.0.1:9000/readyz",
		"[::]:80": "http://127.0.0.1:80/readyz", "10.0.0.5:81": "http://10.0.0.5:81/readyz", "[::1]:82": "http://[::1]:82/readyz",
	} {
		if got := ProbeURL(in, "/readyz"); got != want {
			t.Errorf("%s: %s", in, got)
		}
	}
}
