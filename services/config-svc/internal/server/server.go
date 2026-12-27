// Package server is config-svc (plan.md Part IV, BE-1, G1 scope): it serves signed remote
// configurations (§S4.3) and the keyset (§S16.2), and offers an admin API to publish, list
// and roll back documents with an audit log.
//
// Public API:
//
//	GET /v1/player/{platform}/{appVersion}.json      the document; X-OpenPlayer-Signature, ETag
//	GET /v1/player/{platform}/{appVersion}.json.jws  its detached JWS (<url>.jws, §S4.3)
//	GET /v1/keyset.jws                               keyset.jws of the tenant
//	GET /healthz, GET /readyz
//
// The tenant of a public request comes from its Host (tenants[].hosts), else defaultTenant.
// A request for app version 4.2.1 is served by the most specific document among 4.2.1,
// 4.2.1.*, 4.2.*, 4.* and * (store.Candidates).
package server

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"openplayer.dev/go/configsig"
	"openplayer.dev/go/jose"
	"openplayer.dev/go/keyset"
	"openplayer.dev/go/schemas"
	"openplayer.dev/go/strictjson"

	"openplayer.dev/services/config-svc/internal/store"
	"openplayer.dev/services/internal/svc"
)

type signerConf struct {
	file   string
	signer jose.Signer
	public jose.JWK
}

type keysetConf struct {
	file     string
	jws      string
	etag     string
	ks       *keyset.Keyset
	verified bool
}

type tenantConf struct {
	id     string
	signer *signerConf
	keyset *keysetConf
}

type served struct {
	sha     string
	version int
	body    []byte
	etag    string
	jws     string
	jwsETag string
	kid     string
}

// Server is config-svc.
type Server struct {
	cfg       Config
	store     store.Store
	log       *slog.Logger
	ip        *svc.ClientIP
	ready     *svc.Readiness
	now       func() time.Time
	schema    *jsonschema.Schema
	platforms map[string]bool
	roots     []jose.JWK
	tenants   map[string]*tenantConf // configured tenants
	hosts     map[string]string      // lower-case host → tenant
	fallback  *tenantConf            // default signer and keyset, for tenants not configured
	adminHash [32]byte

	mu    sync.Mutex
	cache map[store.Key]*served
}

// New loads the keys and keysets named by cfg, checks that every configured tenant's signing
// key is in its keyset and authorised for the tenant (otherwise packages would reject every
// configuration with 7002), and returns the service.
func New(cfg Config, st store.Store, log *slog.Logger) (*Server, error) {
	s := &Server{cfg: cfg, store: st, log: log, ready: &svc.Readiness{}, now: time.Now,
		tenants: map[string]*tenantConf{}, hosts: map[string]string{}, cache: map[store.Key]*served{}}
	var err error
	if s.ip, err = svc.NewClientIP(cfg.TrustedProxies); err != nil {
		return nil, err
	}
	set, err := schemas.Embedded()
	if err != nil {
		return nil, err
	}
	if s.schema, err = set.Compile(schemas.ConfigID); err != nil {
		return nil, fmt.Errorf("compile %s: %w", schemas.ConfigID, err)
	}
	s.platforms = map[string]bool{}
	for _, p := range set.Enum(schemas.CommonID, "PlatformId") {
		s.platforms[p] = true
	}
	if len(s.platforms) == 0 {
		return nil, errors.New("the embedded common schema has no PlatformId enum")
	}
	for _, f := range cfg.Keyset.RootKeys {
		k, err := readJWK(f)
		if err != nil {
			return nil, err
		}
		if k.Kid == "" {
			return nil, fmt.Errorf("root key %s has no kid", f)
		}
		s.roots = append(s.roots, k.Public())
	}
	signers := map[string]*signerConf{}
	loadSigner := func(file string) (*signerConf, error) {
		if file == "" {
			return nil, nil
		}
		if sc, ok := signers[file]; ok {
			return sc, nil
		}
		k, err := readJWK(file)
		if err != nil {
			return nil, err
		}
		if !k.IsPrivate() || k.Kid == "" {
			return nil, fmt.Errorf("%s: the signing key must be a private JWK with a kid", file)
		}
		signer, err := jose.NewSigner(k)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", file, err)
		}
		sc := &signerConf{file: file, signer: signer, public: k.Public()}
		signers[file] = sc
		return sc, nil
	}
	keysets := map[string]*keysetConf{}
	loadKeyset := func(file string) (*keysetConf, error) {
		if file == "" {
			return nil, nil
		}
		if kc, ok := keysets[file]; ok {
			return kc, nil
		}
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		compact := strings.TrimSpace(string(data))
		kc := &keysetConf{file: file, jws: compact, etag: etagOf([]byte(compact))}
		if len(s.roots) > 0 {
			if kc.ks, err = keyset.Verify(compact, s.roots); err != nil {
				return nil, fmt.Errorf("%s: %w", file, err)
			}
			kc.verified = true
		} else {
			if kc.ks, _, err = keyset.Decode(compact); err != nil {
				return nil, fmt.Errorf("%s: %w", file, err)
			}
			log.Warn("keyset signature not verified: no keyset.rootKeys configured", "file", file)
		}
		keysets[file] = kc
		return kc, nil
	}
	fbSigner, err := loadSigner(cfg.Signing.KeyFile)
	if err != nil {
		return nil, err
	}
	fbKeyset, err := loadKeyset(cfg.Keyset.File)
	if err != nil {
		return nil, err
	}
	s.fallback = &tenantConf{signer: fbSigner, keyset: fbKeyset}
	for _, t := range cfg.Tenants {
		tc := &tenantConf{id: t.ID, signer: fbSigner, keyset: fbKeyset}
		if t.SigningKeyFile != "" {
			if tc.signer, err = loadSigner(t.SigningKeyFile); err != nil {
				return nil, err
			}
		}
		if t.KeysetFile != "" {
			if tc.keyset, err = loadKeyset(t.KeysetFile); err != nil {
				return nil, err
			}
		}
		s.tenants[t.ID] = tc
		for _, h := range t.Hosts {
			h = normalizeHost(h)
			if prev, dup := s.hosts[h]; dup && prev != t.ID {
				return nil, fmt.Errorf("host %s is mapped to tenants %s and %s", h, prev, t.ID)
			}
			s.hosts[h] = t.ID
		}
	}
	check := slices.Sorted(maps.Keys(s.tenants))
	if cfg.DefaultTenant != "" && s.tenants[cfg.DefaultTenant] == nil {
		check = append(check, cfg.DefaultTenant)
	}
	for _, id := range check {
		if err := s.checkTenant(id); err != nil {
			return nil, err
		}
	}
	if cfg.AdminToken != "" {
		s.adminHash = sha256.Sum256([]byte(cfg.AdminToken))
	}
	return s, nil
}

func readJWK(file string) (jose.JWK, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return jose.JWK{}, err
	}
	k, err := jose.ParseJWK(data)
	if err != nil {
		return jose.JWK{}, fmt.Errorf("%s: %w", file, err)
	}
	return k, nil
}

// SetClock replaces the clock (tests).
func (s *Server) SetClock(now func() time.Time) { s.now = now }

// Readiness returns the readiness state (the shutdown sequence marks it).
func (s *Server) Readiness() *svc.Readiness { return s.ready }

// ClientIP returns the client-address resolver (access logs).
func (s *Server) ClientIP() *svc.ClientIP { return s.ip }

func (s *Server) tenantConf(id string) *tenantConf {
	if tc, ok := s.tenants[id]; ok {
		return tc
	}
	tc := *s.fallback
	tc.id = id
	return &tc
}

func (s *Server) isRoot(k jose.JWK) bool {
	for _, r := range s.roots {
		if r.SamePublicKey(k) {
			return true
		}
	}
	return false
}

// authorise reports why packages would reject configurations of tenant signed by its key.
func (s *Server) authorise(tenant string) error {
	tc := s.tenantConf(tenant)
	if tc.signer == nil {
		return fmt.Errorf("tenant %s has no signing key", tenant)
	}
	if tc.keyset == nil {
		return nil // root keys only: packages trust the key through security.trustedKeys
	}
	kid := tc.signer.public.Kid
	k := tc.keyset.ks.Find(kid)
	if k == nil {
		if s.isRoot(tc.signer.public) {
			return nil // a root key may sign configurations (§S16.2)
		}
		return fmt.Errorf("signing key %s is not in keyset %s", kid, tc.keyset.file)
	}
	if !k.SamePublicKey(tc.signer.public) {
		return fmt.Errorf("signing key %s differs from the key with that kid in keyset %s", kid, tc.keyset.file)
	}
	if err := k.Op.AuthorizeConfig(tenant); err != nil {
		return fmt.Errorf("signing key %s in keyset %s: %v", kid, tc.keyset.file, err)
	}
	return nil
}

func (s *Server) checkTenant(id string) error {
	if err := s.authorise(id); err != nil {
		return fmt.Errorf("tenant %s: %w: packages would reject its configurations (7002)", id, err)
	}
	tc := s.tenantConf(id)
	attrs := []any{"tenant", id, "kid", tc.signer.public.Kid, "alg", tc.signer.public.Algorithm()}
	if tc.keyset != nil {
		if k := tc.keyset.ks.Find(tc.signer.public.Kid); k != nil {
			attrs = append(attrs, "notBefore", time.Unix(k.Nbf, 0).UTC(), "expires", time.Unix(k.Exp, 0).UTC())
			if !k.ValidAt(s.now()) {
				s.log.Error("signing key is outside its validity period: packages reject the configurations (7002)", attrs...)
				return nil
			}
		}
	}
	s.log.Info("signing configurations", attrs...)
	return nil
}

// WatchKeys logs, now and then every interval, signing keys that are invalid or expire within
// two weeks.
func (s *Server) WatchKeys(ctx context.Context, interval time.Duration) {
	check := func() {
		seen := map[*signerConf]bool{}
		for _, tc := range append(slices.Collect(maps.Values(s.tenants)), s.fallback) {
			if tc.signer == nil || tc.keyset == nil || seen[tc.signer] {
				continue
			}
			seen[tc.signer] = true
			k := tc.keyset.ks.Find(tc.signer.public.Kid)
			if k == nil {
				continue
			}
			now := s.now()
			switch exp := time.Unix(k.Exp, 0); {
			case !k.ValidAt(now):
				s.log.Error("signing key is not valid now", "kid", k.Kid, "expires", exp.UTC())
			case exp.Sub(now) < 14*24*time.Hour:
				s.log.Warn("signing key expires soon: rotate it (§S16.2)", "kid", k.Kid, "expires", exp.UTC())
			}
		}
	}
	check()
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			check()
		}
	}
}

func normalizeHost(h string) string {
	h = strings.ToLower(strings.TrimSpace(h))
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	return strings.TrimSuffix(strings.Trim(h, "[]"), ".")
}

func (s *Server) tenantForHost(host string) string {
	if t, ok := s.hosts[normalizeHost(host)]; ok {
		return t
	}
	return s.cfg.DefaultTenant
}

func etagOf(parts ...[]byte) string {
	h := sha256.New()
	for i, p := range parts {
		if i > 0 {
			h.Write([]byte{0})
		}
		h.Write(p)
	}
	return `"` + hex.EncodeToString(h.Sum(nil))[:32] + `"`
}

// etagMatch implements If-None-Match (weak comparison, RFC 9110 §13.1.2).
func etagMatch(header, etag string) bool {
	if header == "" {
		return false
	}
	if strings.TrimSpace(header) == "*" {
		return true
	}
	want := strings.TrimPrefix(etag, "W/")
	for _, t := range strings.Split(header, ",") {
		if strings.TrimPrefix(strings.TrimSpace(t), "W/") == want {
			return true
		}
	}
	return false
}

// ifMatch implements If-Match (strong comparison, RFC 9110 §13.1.1); current is "" when the
// document does not exist.
func ifMatch(header, current string) bool {
	if strings.TrimSpace(header) == "*" {
		return current != ""
	}
	for _, t := range strings.Split(header, ",") {
		if t = strings.TrimSpace(t); !strings.HasPrefix(t, "W/") && t == current && current != "" {
			return true
		}
	}
	return false
}

// resolve finds the most specific active document for a requested app version and returns it
// signed (signatures are cached per document version).
func (s *Server) resolve(ctx context.Context, tenant, platform, version string) (*served, store.Key, error) {
	for _, sel := range store.Candidates(version) {
		key := store.Key{Tenant: tenant, Platform: platform, AppVersion: sel}
		if key.Check() != nil {
			continue
		}
		v, body, err := s.store.Active(ctx, key)
		if errors.Is(err, store.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, key, err
		}
		sv, err := s.served(key, v, body)
		return sv, key, err
	}
	return nil, store.Key{}, store.ErrNotFound
}

func (s *Server) served(key store.Key, v store.Version, body []byte) (*served, error) {
	s.mu.Lock()
	sv, ok := s.cache[key]
	s.mu.Unlock()
	if ok && sv.sha == v.SHA256 {
		return sv, nil
	}
	tc := s.tenantConf(key.Tenant)
	if tc.signer == nil {
		return nil, fmt.Errorf("tenant %s has no signing key", key.Tenant)
	}
	jws, err := configsig.Sign(body, tc.signer.signer)
	if err != nil {
		return nil, err
	}
	kid := tc.signer.public.Kid
	sv = &served{sha: v.SHA256, version: v.Number, body: body, etag: etagOf(body, []byte(kid)), jws: jws, jwsETag: etagOf([]byte(jws)), kid: kid}
	s.mu.Lock()
	s.cache[key] = sv
	s.mu.Unlock()
	return sv, nil
}

func (s *Server) invalidate(key store.Key) {
	s.mu.Lock()
	delete(s.cache, key)
	s.mu.Unlock()
}

// ---------------------------------------------------------------- public API

var (
	publicMethods = []string{"GET", "HEAD", "OPTIONS"}
	publicHeaders = []string{"If-None-Match", "Authorization"}
	publicExpose  = []string{"ETag", "X-OpenPlayer-Signature", "Cache-Control"}
)

// PublicHandler returns the public API (and the admin API when no adminListen is set).
func (s *Server) PublicHandler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /healthz", svc.HealthHandler())
	mux.Handle("GET /readyz", s.ready.Handler())
	mux.HandleFunc("GET /v1/player/{platform}/{file}", s.handleConfig)
	mux.HandleFunc("GET /v1/keyset.jws", s.handleKeyset)
	if s.cfg.AdminListen == "" {
		s.routeAdmin(mux)
	}
	mux.Handle("/", svc.NotFound())
	return svc.Common(s.log, s.ip, svc.CORS(s.cfg.CORS, publicMethods, publicHeaders, publicExpose, mux))
}

// AdminHandler returns the admin API for a separate listener (adminListen).
func (s *Server) AdminHandler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /healthz", svc.HealthHandler())
	mux.Handle("GET /readyz", s.ready.Handler())
	s.routeAdmin(mux)
	mux.Handle("/", svc.NotFound())
	return svc.Common(s.log, s.ip, mux)
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	platform, file := r.PathValue("platform"), r.PathValue("file")
	var version string
	wantJWS := false
	switch {
	case strings.HasSuffix(file, ".json.jws"):
		version, wantJWS = strings.TrimSuffix(file, ".json.jws"), true
	case strings.HasSuffix(file, ".json"):
		version = strings.TrimSuffix(file, ".json")
	default:
		svc.WriteError(w, http.StatusNotFound, "not-found", "expected <appVersion>.json or <appVersion>.json.jws")
		return
	}
	tenant := s.tenantForHost(r.Host)
	if tenant == "" {
		svc.WriteError(w, http.StatusNotFound, "unknown-tenant", "no tenant for host "+normalizeHost(r.Host))
		return
	}
	if !s.platforms[platform] {
		svc.WriteError(w, http.StatusNotFound, "unknown-platform", "unknown platform "+strconv.Quote(platform))
		return
	}
	sv, _, err := s.resolve(r.Context(), tenant, platform, version)
	if errors.Is(err, store.ErrNotFound) {
		svc.WriteError(w, http.StatusNotFound, "not-found", "no configuration for this platform and app version")
		return
	}
	if err != nil {
		s.log.Error("serve configuration", "tenant", tenant, "platform", platform, "version", version, "error", err)
		svc.WriteError(w, http.StatusInternalServerError, "internal", "configuration unavailable")
		return
	}
	h := w.Header()
	h.Set("Cache-Control", s.cfg.CacheControl)
	if wantJWS {
		h.Set("ETag", sv.jwsETag)
		if etagMatch(r.Header.Get("If-None-Match"), sv.jwsETag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		h.Set("Content-Type", "application/jose")
		h.Set("Content-Length", strconv.Itoa(len(sv.jws)))
		io.WriteString(w, sv.jws)
		return
	}
	h.Set("ETag", sv.etag)
	if etagMatch(r.Header.Get("If-None-Match"), sv.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	h.Set("Content-Type", "application/json")
	h.Set("Content-Length", strconv.Itoa(len(sv.body)))
	h.Set("X-OpenPlayer-Signature", sv.jws)
	w.Write(sv.body)
}

func (s *Server) handleKeyset(w http.ResponseWriter, r *http.Request) {
	tenant := s.tenantForHost(r.Host)
	kc := s.fallback.keyset
	if tenant != "" {
		kc = s.tenantConf(tenant).keyset
	}
	if kc == nil {
		svc.WriteError(w, http.StatusNotFound, "no-keyset", "no keyset is published (keyset.file)")
		return
	}
	w.Header().Set("Cache-Control", s.cfg.CacheControl)
	w.Header().Set("ETag", kc.etag)
	if etagMatch(r.Header.Get("If-None-Match"), kc.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/jose")
	w.Header().Set("Content-Length", strconv.Itoa(len(kc.jws)))
	io.WriteString(w, kc.jws)
}

// ---------------------------------------------------------------- admin API

func (s *Server) routeAdmin(mux *http.ServeMux) {
	a := func(pattern string, h http.HandlerFunc) { mux.Handle(pattern, s.requireAdmin(h)) }
	a("GET /admin/v1/tenants", s.adminTenants)
	a("GET /admin/v1/tenants/{tenant}/configs", s.adminList)
	a("PUT /admin/v1/tenants/{tenant}/configs/{platform}/{appVersion}", s.adminPut)
	a("GET /admin/v1/tenants/{tenant}/configs/{platform}/{appVersion}", s.adminGet)
	a("GET /admin/v1/tenants/{tenant}/configs/{platform}/{appVersion}/versions/{version}", s.adminBody)
	a("POST /admin/v1/tenants/{tenant}/configs/{platform}/{appVersion}/rollback", s.adminRollback)
	a("GET /admin/v1/audit", s.adminAudit)
}

func (s *Server) requireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.AdminToken == "" {
			svc.WriteError(w, http.StatusForbidden, "admin-disabled", "the admin API is disabled: set "+EnvPrefix+"ADMIN_TOKEN")
			return
		}
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		got := sha256.Sum256([]byte(strings.TrimSpace(token)))
		if !ok || subtle.ConstantTimeCompare(got[:], s.adminHash[:]) != 1 {
			w.Header().Set("WWW-Authenticate", `Bearer realm="openplayer-admin"`)
			svc.WriteError(w, http.StatusUnauthorized, "unauthorized", "a valid bearer token is required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) meta(r *http.Request, kid string) store.Meta {
	clean := func(v string, n int) string {
		v = strings.Map(func(r rune) rune {
			if r < 0x20 || r == 0x7f {
				return -1
			}
			return r
		}, strings.TrimSpace(v))
		if len(v) > n {
			v = v[:n]
		}
		return v
	}
	actor := clean(r.Header.Get("X-OpenPlayer-Actor"), 128)
	if actor == "" {
		actor = "admin"
	}
	return store.Meta{Actor: actor, Comment: clean(r.Header.Get("X-OpenPlayer-Comment"), 512), Remote: s.ip.Truncated(r), Kid: kid}
}

func (s *Server) adminKey(w http.ResponseWriter, r *http.Request) (store.Key, bool) {
	key := store.Key{Tenant: r.PathValue("tenant"), Platform: r.PathValue("platform"), AppVersion: r.PathValue("appVersion")}
	if err := key.Check(); err != nil {
		svc.WriteError(w, http.StatusBadRequest, "invalid-key", err.Error())
		return key, false
	}
	if !s.platforms[key.Platform] {
		svc.WriteError(w, http.StatusBadRequest, "invalid-key", "unknown platform "+strconv.Quote(key.Platform)+" (common schema PlatformId)")
		return key, false
	}
	return key, true
}

type docView struct {
	store.Document
	ETag string `json:"etag,omitempty"`
	Kid  string `json:"kid,omitempty"`
}

func (s *Server) view(ctx context.Context, d store.Document) docView {
	dv := docView{Document: d}
	if v, body, err := s.store.Active(ctx, d.Key); err == nil {
		if sv, err := s.served(d.Key, v, body); err == nil {
			dv.ETag, dv.Kid = sv.etag, sv.kid
		}
	}
	return dv
}

func (s *Server) adminTenants(w http.ResponseWriter, r *http.Request) {
	ids, err := s.store.Tenants(r.Context())
	if err != nil {
		s.internal(w, "list tenants", err)
		return
	}
	if ids == nil {
		ids = []string{}
	}
	svc.WriteJSON(w, http.StatusOK, map[string]any{"tenants": ids})
}

func (s *Server) adminList(w http.ResponseWriter, r *http.Request) {
	tenant := r.PathValue("tenant")
	if !store.ValidTenant(tenant) {
		svc.WriteError(w, http.StatusBadRequest, "invalid-key", "invalid tenant")
		return
	}
	docs, err := s.store.List(r.Context(), tenant)
	if err != nil {
		s.internal(w, "list", err)
		return
	}
	out := make([]docView, 0, len(docs))
	for _, d := range docs {
		out = append(out, s.view(r.Context(), d))
	}
	svc.WriteJSON(w, http.StatusOK, map[string]any{"tenant": tenant, "configs": out})
}

func (s *Server) adminGet(w http.ResponseWriter, r *http.Request) {
	key, ok := s.adminKey(w, r)
	if !ok {
		return
	}
	d, err := s.store.Get(r.Context(), key)
	if errors.Is(err, store.ErrNotFound) {
		svc.WriteError(w, http.StatusNotFound, "not-found", err.Error())
		return
	}
	if err != nil {
		s.internal(w, "get", err)
		return
	}
	svc.WriteJSON(w, http.StatusOK, s.view(r.Context(), d))
}

func (s *Server) adminBody(w http.ResponseWriter, r *http.Request) {
	key, ok := s.adminKey(w, r)
	if !ok {
		return
	}
	n, err := strconv.Atoi(r.PathValue("version"))
	if err != nil || n < 1 {
		svc.WriteError(w, http.StatusBadRequest, "invalid-version", "the version is a positive integer")
		return
	}
	body, err := s.store.Body(r.Context(), key, n)
	if errors.Is(err, store.ErrNotFound) {
		svc.WriteError(w, http.StatusNotFound, "not-found", err.Error())
		return
	}
	if err != nil {
		s.internal(w, "body", err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.Write(body)
}

// keyedArrays are the arrays merged by id (§S4.2), whose {"id", "$delete": true} markers the
// merge consumes before validation.
var keyedArrays = [][]string{{"analytics", "sinks"}, {"overrides"}, {"plugins"}, {"ads", "schedule", "breaks"}, {"security", "trustedKeys"}}

func stripDeleteMarkers(doc map[string]any) {
	for _, path := range keyedArrays {
		obj := doc
		for _, p := range path[:len(path)-1] {
			next, ok := obj[p].(map[string]any)
			if !ok {
				obj = nil
				break
			}
			obj = next
		}
		if obj == nil {
			continue
		}
		last := path[len(path)-1]
		arr, ok := obj[last].([]any)
		if !ok {
			continue
		}
		kept := arr[:0:0]
		for _, e := range arr {
			if m, ok := e.(map[string]any); ok && m["$delete"] == true {
				continue
			}
			kept = append(kept, e)
		}
		obj[last] = kept
	}
}

func (s *Server) adminPut(w http.ResponseWriter, r *http.Request) {
	key, ok := s.adminKey(w, r)
	if !ok {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, int64(s.cfg.MaxDocumentBytes)))
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			svc.WriteError(w, http.StatusRequestEntityTooLarge, "too-large", fmt.Sprintf("a configuration document has at most %d bytes (§S4.1)", s.cfg.MaxDocumentBytes))
			return
		}
		svc.WriteError(w, http.StatusBadRequest, "read-failed", err.Error())
		return
	}
	// Strict JSON (§S4.1), then the schema; the document is validated on its own, after the
	// merge's $delete markers are consumed (§S4.2).
	doc, err := strictjson.DecodeObject(body)
	if err != nil {
		svc.WriteError(w, http.StatusUnprocessableEntity, "invalid-json", err.Error())
		return
	}
	app, _ := doc["app"].(map[string]any)
	if tid, ok := app["tenantId"].(string); ok && tid != key.Tenant {
		svc.WriteError(w, http.StatusUnprocessableEntity, "tenant-mismatch", fmt.Sprintf("app.tenantId is %q, the document is published for tenant %q", tid, key.Tenant))
		return
	}
	stripDeleteMarkers(doc)
	if issues := schemas.Validate(s.schema, doc); len(issues) > 0 {
		svc.WriteJSON(w, http.StatusUnprocessableEntity, svc.ErrorBody{Error: "schema-invalid", Message: fmt.Sprintf("%d schema violations (%s)", len(issues), schemas.ConfigID), Issues: issues})
		return
	}
	if err := s.authorise(key.Tenant); err != nil {
		svc.WriteError(w, http.StatusUnprocessableEntity, "tenant-not-authorised", err.Error()+": packages would reject this configuration (7002)")
		return
	}
	if cond := r.Header.Get("If-Match"); cond != "" {
		current := ""
		if v, b, err := s.store.Active(r.Context(), key); err == nil {
			if sv, err := s.served(key, v, b); err == nil {
				current = sv.etag
			}
		}
		if !ifMatch(cond, current) {
			svc.WriteError(w, http.StatusPreconditionFailed, "precondition-failed", "the active version is not the one in If-Match")
			return
		}
	}
	kid := s.tenantConf(key.Tenant).signer.public.Kid
	if dry, _ := strconv.ParseBool(r.URL.Query().Get("dryRun")); dry {
		svc.WriteJSON(w, http.StatusOK, map[string]any{"valid": true, "kid": kid, "size": len(body)})
		return
	}
	v, created, err := s.store.Put(r.Context(), key, body, s.meta(r, kid))
	if err != nil {
		s.internal(w, "put", err)
		return
	}
	s.invalidate(key)
	sv, err := s.served(key, v, body)
	if err != nil {
		s.internal(w, "sign", err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
		s.log.Info("configuration published", "tenant", key.Tenant, "platform", key.Platform, "appVersion", key.AppVersion, "version", v.Number, "sha256", v.SHA256)
	}
	w.Header().Set("ETag", sv.etag)
	svc.WriteJSON(w, status, map[string]any{"tenant": key.Tenant, "platform": key.Platform, "appVersion": key.AppVersion,
		"version": v.Number, "sha256": v.SHA256, "size": v.Size, "etag": sv.etag, "kid": sv.kid, "created": created})
}

func (s *Server) adminRollback(w http.ResponseWriter, r *http.Request) {
	key, ok := s.adminKey(w, r)
	if !ok {
		return
	}
	var req struct {
		Version int `json:"version"`
	}
	if data, _ := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096)); len(strings.TrimSpace(string(data))) > 0 {
		if err := json.Unmarshal(data, &req); err != nil {
			svc.WriteError(w, http.StatusBadRequest, "invalid-json", `the body is {"version": <n>} or empty`)
			return
		}
	}
	d, err := s.store.Get(r.Context(), key)
	if errors.Is(err, store.ErrNotFound) {
		svc.WriteError(w, http.StatusNotFound, "not-found", err.Error())
		return
	}
	if err != nil {
		s.internal(w, "get", err)
		return
	}
	target := req.Version
	if target == 0 { // the newest version older than the active one
		for _, v := range d.Versions {
			if v.Number < d.Active && v.Number > target {
				target = v.Number
			}
		}
		if target == 0 {
			svc.WriteError(w, http.StatusConflict, "no-previous-version", "there is no version older than the active one")
			return
		}
	}
	kid := s.tenantConf(key.Tenant).signer.public.Kid
	v, err := s.store.Activate(r.Context(), key, target, s.meta(r, kid))
	switch {
	case errors.Is(err, store.ErrNotFound):
		svc.WriteError(w, http.StatusNotFound, "not-found", err.Error())
		return
	case errors.Is(err, store.ErrConflict):
		svc.WriteError(w, http.StatusConflict, "already-active", err.Error())
		return
	case err != nil:
		s.internal(w, "rollback", err)
		return
	}
	s.invalidate(key)
	s.log.Info("configuration rolled back", "tenant", key.Tenant, "platform", key.Platform, "appVersion", key.AppVersion, "version", v.Number, "from", d.Active)
	d, _ = s.store.Get(r.Context(), key)
	svc.WriteJSON(w, http.StatusOK, s.view(r.Context(), d))
}

func (s *Server) adminAudit(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if l := r.URL.Query().Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil || n < 1 || n > 10000 {
			svc.WriteError(w, http.StatusBadRequest, "invalid-limit", "limit is 1–10000")
			return
		}
		limit = n
	}
	recs, err := s.store.Audit(r.Context(), r.URL.Query().Get("tenant"), limit)
	if err != nil {
		s.internal(w, "audit", err)
		return
	}
	svc.WriteJSON(w, http.StatusOK, map[string]any{"records": recs})
}

func (s *Server) internal(w http.ResponseWriter, what string, err error) {
	s.log.Error(what, "error", err)
	svc.WriteError(w, http.StatusInternalServerError, "internal", what+" failed")
}
