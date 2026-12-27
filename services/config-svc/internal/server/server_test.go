package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"openplayer.dev/go/configsig"
	"openplayer.dev/go/jose"
	"openplayer.dev/go/keyset"

	"openplayer.dev/services/config-svc/internal/store"
	"openplayer.dev/services/internal/svc"
)

const token = "test-admin-token-0123456789"

var now = time.Date(2027, 1, 15, 12, 0, 0, 0, time.UTC)

type env struct {
	dir   string
	cfg   Config
	srv   *Server
	ts    *httptest.Server
	trust *keyset.Trust
	logs  *bytes.Buffer
}

func writeKey(t *testing.T, dir string, k jose.JWK) string {
	t.Helper()
	p := filepath.Join(dir, k.Kid+".jwk.json")
	if err := os.WriteFile(p, k.Marshal(), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func gen(t *testing.T, kid string, ec bool) jose.JWK {
	t.Helper()
	var k jose.JWK
	var err error
	if ec {
		k, err = jose.GenerateP256(kid)
	} else {
		k, err = jose.GenerateEd25519(kid)
	}
	if err != nil {
		t.Fatal(err)
	}
	return k
}

// setup creates a root key, an ES256 config key authorised for example-in and example-us, a
// signed keyset, and config-svc with defaultTenant example-in and host config.example.us →
// example-us.
func setup(t *testing.T, mutate func(*Config)) *env {
	t.Helper()
	dir := t.TempDir()
	root, cfgKey := gen(t, "root-t", false), gen(t, "cfg-t", true)
	ks := &keyset.Keyset{Keys: []keyset.Key{{JWK: cfgKey.Public(), Nbf: now.Add(-time.Hour).Unix(), Exp: now.Add(90 * 24 * time.Hour).Unix(),
		Op: keyset.Claims{Purposes: []string{"config"}, Tenants: []string{"example-in", "example-us"}}}}}
	rs, _ := jose.NewSigner(root)
	compact, err := keyset.Sign(ks, rs)
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, "keyset.jws"), []byte(compact+"\n"), 0o644)
	cfg := DefaultConfig()
	cfg.DataDir = filepath.Join(dir, "data")
	cfg.Signing.KeyFile = writeKey(t, dir, cfgKey)
	cfg.Keyset.File = filepath.Join(dir, "keyset.jws")
	cfg.Keyset.RootKeys = []string{writeKey(t, dir, root.Public())}
	cfg.DefaultTenant = "example-in"
	cfg.Tenants = []TenantConfig{{ID: "example-us", Hosts: []string{"Config.Example.US"}}}
	cfg.AdminToken = token
	if mutate != nil {
		mutate(&cfg)
	}
	e := &env{dir: dir, cfg: cfg, logs: &bytes.Buffer{}, trust: &keyset.Trust{Roots: []jose.JWK{root.Public()}, Keyset: ks}}
	st, _, err := store.OpenFile(cfg.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewJSONHandler(e.logs, nil))
	if e.srv, err = New(cfg, st, log); err != nil {
		t.Fatal(err)
	}
	e.srv.SetClock(func() time.Time { return now })
	e.ts = httptest.NewServer(e.srv.PublicHandler())
	t.Cleanup(e.ts.Close)
	return e
}

func (e *env) do(t *testing.T, method, path string, body []byte, headers ...string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, e.ts.URL+path, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		if headers[i] == "Host" {
			req.Host = headers[i+1]
		} else {
			req.Header.Set(headers[i], headers[i+1])
		}
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

func (e *env) put(t *testing.T, path string, body string, headers ...string) *http.Response {
	t.Helper()
	return e.do(t, "PUT", "/admin/v1/tenants/"+path, []byte(body), append([]string{"Authorization", "Bearer " + token}, headers...)...)
}

func read(t *testing.T, r *http.Response) []byte {
	t.Helper()
	b, err := io.ReadAll(r.Body)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func decode(t *testing.T, r *http.Response) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(read(t, r), &m); err != nil {
		t.Fatal(err)
	}
	return m
}

const doc1 = "{\n  \"version\": 1,\n  \"app\": { \"tenantId\": \"example-in\" },\n  \"remote\": { \"refreshIntervalSec\": 600 }\n}\n"

func TestPublishAndServe(t *testing.T) {
	e := setup(t, nil)
	resp := e.put(t, "example-in/configs/web/4.2.0", doc1, "X-OpenPlayer-Actor", "alice", "X-OpenPlayer-Comment", "first")
	if resp.StatusCode != 201 {
		t.Fatalf("put: %d %s", resp.StatusCode, read(t, resp))
	}
	put := decode(t, resp)
	if put["version"] != 1.0 || put["kid"] != "cfg-t" || put["created"] != true {
		t.Fatalf("put %v", put)
	}
	// GET serves the exact bytes with a signature that verifies as packages verify it (§S4.3).
	resp = e.do(t, "GET", "/v1/player/web/4.2.0.json", nil, "Origin", "https://app.example.com")
	body := read(t, resp)
	if resp.StatusCode != 200 || string(body) != doc1 || resp.Header.Get("Content-Type") != "application/json" || resp.Header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("get: %d %q %v", resp.StatusCode, body, resp.Header)
	}
	sig, etag := resp.Header.Get("X-OpenPlayer-Signature"), resp.Header.Get("ETag")
	if r := configsig.Verify(body, sig, e.trust, "example-in", now); !r.OK() || r.Kid != "cfg-t" {
		t.Fatalf("signature: %+v", r)
	}
	if etag != put["etag"] || !strings.Contains(resp.Header.Get("Access-Control-Expose-Headers"), "X-OpenPlayer-Signature") || resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("headers %v", resp.Header)
	}
	// <url>.jws holds the same signature; conditional requests answer 304.
	resp = e.do(t, "GET", "/v1/player/web/4.2.0.json.jws", nil)
	if jws := read(t, resp); string(jws) != sig || resp.Header.Get("Content-Type") != "application/jose" {
		t.Fatalf("jws %q %v", jws, resp.Header)
	}
	jwsETag := resp.Header.Get("ETag")
	for _, inm := range []string{etag, "W/" + etag, `"x", ` + etag, "*"} {
		if resp := e.do(t, "GET", "/v1/player/web/4.2.0.json", nil, "If-None-Match", inm); resp.StatusCode != 304 || resp.Header.Get("ETag") != etag || len(read(t, resp)) != 0 {
			t.Fatalf("If-None-Match %s: %d", inm, resp.StatusCode)
		}
	}
	if resp := e.do(t, "GET", "/v1/player/web/4.2.0.json", nil, "If-None-Match", `"stale"`); resp.StatusCode != 200 {
		t.Fatalf("stale etag: %d", resp.StatusCode)
	}
	if resp := e.do(t, "GET", "/v1/player/web/4.2.0.json.jws", nil, "If-None-Match", jwsETag); resp.StatusCode != 304 {
		t.Fatalf("jws 304: %d", resp.StatusCode)
	}
	if resp := e.do(t, "HEAD", "/v1/player/web/4.2.0.json", nil); resp.StatusCode != 200 || len(read(t, resp)) != 0 || resp.Header.Get("Content-Length") != strconv.Itoa(len(doc1)) {
		t.Fatalf("HEAD: %d %v", resp.StatusCode, resp.Header)
	}
	// The keyset verifies with the root key.
	resp = e.do(t, "GET", "/v1/keyset.jws", nil)
	ksBody := read(t, resp)
	if _, err := keyset.Verify(string(ksBody), e.trust.Roots); err != nil || resp.Header.Get("Content-Type") != "application/jose" || strings.HasSuffix(string(ksBody), "\n") {
		t.Fatalf("keyset: %v %q", err, ksBody)
	}
	if resp := e.do(t, "GET", "/v1/keyset.jws", nil, "If-None-Match", resp.Header.Get("ETag")); resp.StatusCode != 304 {
		t.Fatalf("keyset 304: %d", resp.StatusCode)
	}
	// Selectors: 4.* serves 4.3.1; the exact document still serves 4.2.0; * serves the rest.
	doc4 := `{"version":1,"ui":{"layout":"auto"}}`
	if resp := e.put(t, "example-in/configs/web/4.*", doc4); resp.StatusCode != 201 {
		t.Fatalf("put 4.*: %d %s", resp.StatusCode, read(t, resp))
	}
	for path, want := range map[string]string{"/v1/player/web/4.3.1.json": doc4, "/v1/player/web/4.2.0.json": doc1, "/v1/player/web/4.json": doc4} {
		if got := read(t, e.do(t, "GET", path, nil)); string(got) != want {
			t.Errorf("%s: %s", path, got)
		}
	}
	for path, code := range map[string]string{"/v1/player/web/5.0.0.json": "not-found", "/v1/player/smartfridge/4.2.0.json": "unknown-platform", "/v1/player/web/4.2.0.xml": "not-found", "/v1/other": "not-found"} {
		resp := e.do(t, "GET", path, nil)
		if m := decode(t, resp); resp.StatusCode != 404 || m["error"] != code {
			t.Errorf("%s: %d %v", path, resp.StatusCode, m)
		}
	}
	// CORS preflight of a conditional request.
	resp = e.do(t, "OPTIONS", "/v1/player/web/4.2.0.json", nil, "Origin", "https://app.example.com", "Access-Control-Request-Method", "GET", "Access-Control-Request-Headers", "if-none-match")
	if resp.StatusCode != 204 || !strings.Contains(resp.Header.Get("Access-Control-Allow-Headers"), "If-None-Match") {
		t.Fatalf("preflight: %d %v", resp.StatusCode, resp.Header)
	}
	// Health and readiness.
	if resp := e.do(t, "GET", "/readyz", nil); resp.StatusCode != 200 {
		t.Fatalf("readyz %d", resp.StatusCode)
	}
	e.srv.Readiness().SetShuttingDown()
	if resp := e.do(t, "GET", "/readyz", nil); resp.StatusCode != 503 {
		t.Fatalf("readyz while shutting down: %d", resp.StatusCode)
	}
	if resp := e.do(t, "GET", "/healthz", nil); resp.StatusCode != 200 {
		t.Fatalf("healthz %d", resp.StatusCode)
	}
}

func TestTenantByHost(t *testing.T) {
	e := setup(t, nil)
	us := strings.Replace(doc1, "example-in", "example-us", 1)
	if resp := e.put(t, "example-us/configs/android/1.0.0", us); resp.StatusCode != 201 {
		t.Fatalf("put: %d %s", resp.StatusCode, read(t, resp))
	}
	resp := e.do(t, "GET", "/v1/player/android/1.0.0.json", nil, "Host", "config.example.us:443")
	body := read(t, resp)
	if string(body) != us {
		t.Fatalf("by host: %d %s", resp.StatusCode, body)
	}
	if r := configsig.Verify(body, resp.Header.Get("X-OpenPlayer-Signature"), e.trust, "example-us", now); !r.OK() {
		t.Fatalf("signature: %+v", r)
	}
	// Another host falls back to the default tenant, which has no such document.
	if resp := e.do(t, "GET", "/v1/player/android/1.0.0.json", nil, "Host", "elsewhere.example"); resp.StatusCode != 404 {
		t.Fatalf("default tenant: %d", resp.StatusCode)
	}
	// Without a default tenant an unknown host is not served.
	e2 := setup(t, func(c *Config) { c.DefaultTenant = "" })
	resp = e2.do(t, "GET", "/v1/player/android/1.0.0.json", nil)
	if m := decode(t, resp); resp.StatusCode != 404 || m["error"] != "unknown-tenant" {
		t.Fatalf("no default: %d %v", resp.StatusCode, m)
	}
}

func TestAdminValidation(t *testing.T) {
	e := setup(t, func(c *Config) { c.MaxDocumentBytes = 2048 })
	cases := []struct {
		name, path, body string
		status           int
		code             string
	}{
		{"not json", "example-in/configs/web/1.0.0", `{"version": 1,}`, 422, "invalid-json"},
		{"duplicate member", "example-in/configs/web/1.0.0", `{"version": 1, "version": 1}`, 422, "invalid-json"},
		{"lone surrogate", "example-in/configs/web/1.0.0", `{"version": 1, "app": {"name": "\ud800"}}`, 422, "invalid-json"},
		{"not an object", "example-in/configs/web/1.0.0", `[1]`, 422, "invalid-json"},
		{"schema", "example-in/configs/web/1.0.0", `{"version": 2}`, 422, "schema-invalid"},
		{"unknown member", "example-in/configs/web/1.0.0", `{"version": 1, "colour": "red"}`, 422, "schema-invalid"},
		{"tenant mismatch", "example-in/configs/web/1.0.0", `{"version": 1, "app": {"tenantId": "example-us"}}`, 422, "tenant-mismatch"},
		{"tenant not in keyset", "example-eu/configs/web/1.0.0", `{"version": 1}`, 422, "tenant-not-authorised"},
		{"too large", "example-in/configs/web/1.0.0", `{"version": 1, "app": {"name": "` + strings.Repeat("x", 3000) + `"}}`, 413, "too-large"},
		{"bad platform", "example-in/configs/fridge/1.0.0", `{"version": 1}`, 400, "invalid-key"},
		{"bad selector", "example-in/configs/web/1.*.0", `{"version": 1}`, 400, "invalid-key"},
		{"bad tenant", "a%20b/configs/web/1.0.0", `{"version": 1}`, 400, "invalid-key"},
	}
	for _, c := range cases {
		resp := e.put(t, c.path, c.body)
		m := decode(t, resp)
		if resp.StatusCode != c.status || m["error"] != c.code {
			t.Errorf("%s: %d %v", c.name, resp.StatusCode, m)
		}
	}
	// $delete markers of keyed arrays are consumed by the merge (§S4.2), not validated.
	withDelete := `{"version": 1, "analytics": {"sinks": [{"id": "old", "$delete": true}]}, "security": {"trustedKeys": [{"id": "k", "$delete": true}]}}`
	if resp := e.put(t, "example-in/configs/web/1.0.0", withDelete); resp.StatusCode != 201 {
		t.Fatalf("$delete: %d %s", resp.StatusCode, read(t, resp))
	}
	// A dry run validates without storing.
	resp := e.put(t, "example-in/configs/web/2.0.0?dryRun=true", `{"version": 1}`)
	if m := decode(t, resp); resp.StatusCode != 200 || m["valid"] != true {
		t.Fatalf("dry run: %d %v", resp.StatusCode, m)
	}
	if resp := e.do(t, "GET", "/v1/player/web/2.0.0.json", nil); resp.StatusCode != 404 {
		t.Fatalf("dry run stored the document: %d", resp.StatusCode)
	}
	// The same bytes again: 200, no new version.
	resp = e.put(t, "example-in/configs/web/1.0.0", withDelete)
	if m := decode(t, resp); resp.StatusCode != 200 || m["created"] != false || m["version"] != 1.0 {
		t.Fatalf("idempotent: %d %v", resp.StatusCode, m)
	}
}

func TestAdminAuth(t *testing.T) {
	e := setup(t, nil)
	for _, auth := range []string{"", "Bearer wrong-token-0123456789", "Basic " + token, token} {
		resp := e.do(t, "GET", "/admin/v1/tenants", nil, "Authorization", auth)
		if resp.StatusCode != 401 || resp.Header.Get("WWW-Authenticate") == "" {
			t.Errorf("%q: %d", auth, resp.StatusCode)
		}
	}
	if resp := e.do(t, "GET", "/admin/v1/tenants", nil, "Authorization", "Bearer "+token); resp.StatusCode != 200 {
		t.Fatalf("valid token: %d", resp.StatusCode)
	}
	off := setup(t, func(c *Config) { c.AdminToken = "" })
	resp := off.do(t, "GET", "/admin/v1/tenants", nil, "Authorization", "Bearer "+token)
	if m := decode(t, resp); resp.StatusCode != 403 || m["error"] != "admin-disabled" {
		t.Fatalf("disabled: %d %v", resp.StatusCode, m)
	}
}

func TestRollbackListAndAudit(t *testing.T) {
	e := setup(t, nil)
	path := "example-in/configs/tizen/6.0.0"
	v1, v2 := `{"version":1,"ui":{}}`, `{"version":1,"ui":{"layout":"tv"}}`
	e.put(t, path, v1, "X-OpenPlayer-Actor", "alice")
	resp := e.put(t, path, v2, "X-OpenPlayer-Actor", "bob")
	etag2 := decode(t, resp)["etag"].(string)
	admin := func(method, p, body string, headers ...string) *http.Response {
		return e.do(t, method, "/admin/v1/"+p, []byte(body), append([]string{"Authorization", "Bearer " + token}, headers...)...)
	}
	// Rollback without a body: the previous version.
	resp = admin("POST", "tenants/"+path+"/rollback", "", "X-OpenPlayer-Actor", "carol", "X-OpenPlayer-Comment", "v2 broke\tthe UI")
	if m := decode(t, resp); resp.StatusCode != 200 || m["activeVersion"] != 1.0 {
		t.Fatalf("rollback: %d %v", resp.StatusCode, m)
	}
	if got := read(t, e.do(t, "GET", "/v1/player/tizen/6.0.0.json", nil)); string(got) != v1 {
		t.Fatalf("after rollback: %s", got)
	}
	if resp := admin("POST", "tenants/"+path+"/rollback", ""); resp.StatusCode != 409 {
		t.Fatalf("nothing older: %d", resp.StatusCode)
	}
	if resp := admin("POST", "tenants/"+path+"/rollback", `{"version": 1}`); resp.StatusCode != 409 {
		t.Fatalf("already active: %d", resp.StatusCode)
	}
	if resp := admin("POST", "tenants/"+path+"/rollback", `{"version": 7}`); resp.StatusCode != 404 {
		t.Fatalf("missing version: %d", resp.StatusCode)
	}
	if resp := admin("POST", "tenants/"+path+"/rollback", `{"version": 2}`); resp.StatusCode != 200 {
		t.Fatalf("roll forward: %d", resp.StatusCode)
	}
	// If-Match guards concurrent edits.
	if resp := e.put(t, path, `{"version":1,"ui":{"layout":"mobile"}}`, "If-Match", `"stale"`); resp.StatusCode != 412 {
		t.Fatalf("stale If-Match: %d", resp.StatusCode)
	}
	if resp := e.put(t, path, `{"version":1,"ui":{"layout":"mobile"}}`, "If-Match", etag2); resp.StatusCode != 201 {
		t.Fatalf("If-Match: %d %s", resp.StatusCode, read(t, resp))
	}
	if resp := e.put(t, "example-in/configs/tizen/7.0.0", `{"version":1}`, "If-Match", "*"); resp.StatusCode != 412 {
		t.Fatalf("If-Match * without a document: %d", resp.StatusCode)
	}
	// Listing and versions.
	resp = admin("GET", "tenants/example-in/configs", "")
	list := decode(t, resp)
	configs := list["configs"].([]any)
	if len(configs) != 1 || configs[0].(map[string]any)["activeVersion"] != 3.0 || configs[0].(map[string]any)["kid"] != "cfg-t" {
		t.Fatalf("list %v", list)
	}
	resp = admin("GET", "tenants/"+path, "")
	if d := decode(t, resp); len(d["versions"].([]any)) != 3 {
		t.Fatalf("doc %v", d)
	}
	if got := read(t, admin("GET", "tenants/"+path+"/versions/1", "")); string(got) != v1 {
		t.Fatalf("version 1: %s", got)
	}
	if resp := admin("GET", "tenants/"+path+"/versions/9", ""); resp.StatusCode != 404 {
		t.Fatalf("version 9: %d", resp.StatusCode)
	}
	if resp := admin("GET", "tenants/example-in/configs/tizen/1.0.0", ""); resp.StatusCode != 404 {
		t.Fatalf("missing doc: %d", resp.StatusCode)
	}
	tenants := decode(t, admin("GET", "tenants", ""))
	if len(tenants["tenants"].([]any)) != 1 {
		t.Fatalf("tenants %v", tenants)
	}
	// The audit log records every change with actor, comment, key and the truncated address.
	audit := decode(t, admin("GET", "audit?tenant=example-in&limit=10", ""))
	recs := audit["records"].([]any)
	if len(recs) != 5 {
		t.Fatalf("audit %v", audit)
	}
	rb := recs[2].(map[string]any)
	if rb["action"] != "config.rollback" || rb["actor"] != "carol" || rb["comment"] != "v2 brokethe UI" || rb["version"] != 1.0 || rb["from"] != 2.0 || rb["remote"] != "127.0.0.0" || rb["kid"] != "cfg-t" {
		t.Fatalf("rollback record %v", rb)
	}
	if resp := admin("GET", "audit?limit=0", ""); resp.StatusCode != 400 {
		t.Fatalf("limit 0: %d", resp.StatusCode)
	}
}

func TestStartupChecks(t *testing.T) {
	// A signing key that the keyset does not list.
	_, err := tryNew(t, func(c *Config, dir string) { c.Signing.KeyFile = writeKey(t, dir, gen(t, "cfg-other", false)) })
	if err == nil || !strings.Contains(err.Error(), "not in keyset") {
		t.Fatalf("unknown key: %v", err)
	}
	// A configured tenant the key does not serve.
	_, err = tryNew(t, func(c *Config, dir string) { c.Tenants = append(c.Tenants, TenantConfig{ID: "example-eu"}) })
	if err == nil || !strings.Contains(err.Error(), `tenant "example-eu" is not granted`) {
		t.Fatalf("unauthorised tenant: %v", err)
	}
	// A keyset signed by another root.
	_, err = tryNew(t, func(c *Config, dir string) {
		c.Keyset.RootKeys = []string{writeKey(t, dir, gen(t, "root-t", false).Public())}
	})
	if err == nil {
		t.Fatal("keyset of another root accepted")
	}
	// Without a keyset the operational key is trusted as configured (root keys only).
	if _, err := tryNew(t, func(c *Config, dir string) { c.Keyset.File = "" }); err != nil {
		t.Fatal(err)
	}
	// A host mapped twice.
	_, err = tryNew(t, func(c *Config, dir string) {
		c.Tenants = append(c.Tenants, TenantConfig{ID: "example-in", Hosts: []string{"config.example.us"}})
	})
	if err == nil {
		t.Fatal("duplicate host accepted")
	}
}

func tryNew(t *testing.T, mutate func(*Config, string)) (*Server, error) {
	t.Helper()
	var dir string
	e := setup(t, func(c *Config) { dir = filepath.Dir(c.DataDir) })
	cfg := e.cfg
	mutate(&cfg, dir)
	st, _, err := store.OpenFile(cfg.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	return New(cfg, st, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func TestSeparateAdminListenerAndRun(t *testing.T) {
	e := setup(t, func(c *Config) { c.AdminListen = "127.0.0.1:0" })
	if resp := e.do(t, "GET", "/admin/v1/tenants", nil, "Authorization", "Bearer "+token); resp.StatusCode != 404 {
		t.Fatalf("admin on the public listener: %d", resp.StatusCode)
	}
	pub, _ := net.Listen("tcp", "127.0.0.1:0")
	adm, _ := net.Listen("tcp", "127.0.0.1:0")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- svc.Run(ctx, svc.RunOptions{Ready: e.srv.Readiness(), Listeners: []svc.Listener{
			{Name: "public", Handler: e.srv.PublicHandler(), Listener: pub}, {Name: "admin", Handler: e.srv.AdminHandler(), Listener: adm}}})
	}()
	req, _ := http.NewRequest("PUT", "http://"+adm.Addr().String()+"/admin/v1/tenants/example-in/configs/web/1.0.0", strings.NewReader(`{"version":1}`))
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 201 {
		t.Fatalf("admin listener: %v %v", resp, err)
	}
	resp.Body.Close()
	resp, err = http.Get("http://" + pub.Addr().String() + "/v1/player/web/1.0.0.json")
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("public listener: %v %v", resp, err)
	}
	resp.Body.Close()
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no shutdown")
	}
}

func TestLoadConfig(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "c.yaml")
	os.WriteFile(p, []byte(`listen: ":9000"
dataDir: /var/lib/openplayer
signing:
  keyFile: /keys/cfg.jwk.json
keyset:
  file: /keys/keyset.jws
  rootKeys: [/keys/root.jwk.json]
defaultTenant: example-in
tenants:
  - id: example-us
    hosts: [config.example.us]
cors:
  allowOrigins: ["https://app.example.com"]
`), 0o644)
	env := map[string]string{EnvPrefix + "LISTEN": ":7000", EnvPrefix + "ADMIN_TOKEN": token, EnvPrefix + "ROOT_KEYS": "/a.json,/b.json"}
	c, err := LoadConfig(p, func(k string) string { return env[k] })
	if err != nil {
		t.Fatal(err)
	}
	if c.Listen != ":7000" || c.DataDir != "/var/lib/openplayer" || c.AdminToken != token || len(c.Keyset.RootKeys) != 2 || c.Tenants[0].Hosts[0] != "config.example.us" || c.MaxDocumentBytes != 262144 {
		t.Fatalf("%+v", c)
	}
	env[EnvPrefix+"CONFIG"] = p
	if c, err := LoadConfig("", func(k string) string { return env[k] }); err != nil || c.DefaultTenant != "example-in" {
		t.Fatalf("$%sCONFIG: %v", EnvPrefix, err)
	}
	env[EnvPrefix+"ADMIN_TOKEN"] = "short"
	if _, err := LoadConfig(p, func(k string) string { return env[k] }); err == nil {
		t.Fatal("short admin token accepted")
	}
	if _, err := LoadConfig("", func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "signing.keyFile") {
		t.Fatalf("no key: %v", err)
	}
}
