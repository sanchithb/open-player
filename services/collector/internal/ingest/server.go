// Package ingest is the collector (plan.md Part IV, BE-3, G1 scope): it receives analytics
// batches (§S10.2), remote logs, diagnostics bundles and crash reports (§S11), validates them
// against the embedded schemas, de-duplicates them, truncates client addresses (§S17.5) and
// stores them through a writer.
//
//	POST /v1/events  AnalyticsBatch (application/json) or expanded events (application/x-ndjson)
//	POST /v1/logs    LogBatch or DiagnosticsBundle (JSON; the bundle is answered {"ticketId"}),
//	                 or log records (NDJSON)
//	POST /v1/crash   CrashReport (JSON)
//	GET  /healthz, GET /readyz
//
// Answers follow §S10.7 rule 3: 2xx when stored (duplicates included), 400 when the batch is
// rejected (invalid JSON or schema), 413 too large, 415 unsupported Content-Type or
// Content-Encoding, 429 (rate limit) or 503 (overload, storage down) with Retry-After.
package ingest

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"mime"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"openplayer.dev/go/jcs"
	"openplayer.dev/go/schemas"

	"openplayer.dev/services/collector/internal/writer"
	"openplayer.dev/services/internal/svc"
)

// Server is the collector.
type Server struct {
	cfg     Config
	w       writer.Writer
	log     *slog.Logger
	ip      *svc.ClientIP
	ready   *svc.Readiness
	now     func() time.Time
	schemas map[string]*jsonschema.Schema
	seen    *Dedupe
	sem     chan struct{}
	limiter *bucket
	tenants map[string]bool

	pingMu  sync.Mutex
	pingAt  time.Time
	pingErr error
}

// New compiles the schemas and returns the collector.
func New(cfg Config, w writer.Writer, log *slog.Logger) (*Server, error) {
	s := &Server{cfg: cfg, w: w, log: log, ready: &svc.Readiness{}, now: time.Now, seen: NewDedupe(cfg.DedupeCapacity),
		sem: make(chan struct{}, cfg.MaxInFlight), tenants: map[string]bool{}}
	var err error
	if s.ip, err = svc.NewClientIP(cfg.TrustedProxies); err != nil {
		return nil, err
	}
	set, err := schemas.Embedded()
	if err != nil {
		return nil, err
	}
	if s.schemas, err = set.CompileAll(schemas.AnalyticsBatchID, schemas.AnalyticsEventID, schemas.LogBatchID,
		schemas.LogRecordID, schemas.DiagnosticsBundleID, schemas.CrashReportID); err != nil {
		return nil, err
	}
	if cfg.RateLimit.RequestsPerSecond > 0 {
		s.limiter = newBucket(cfg.RateLimit.RequestsPerSecond, cfg.RateLimit.Burst, func() time.Time { return s.now() })
	}
	for _, t := range cfg.Tenants {
		s.tenants[t] = true
	}
	s.ready.Add("storage", s.ping)
	return s, nil
}

// SetClock replaces the clock (tests).
func (s *Server) SetClock(now func() time.Time) { s.now = now }

// Readiness returns the readiness state (the shutdown sequence marks it).
func (s *Server) Readiness() *svc.Readiness { return s.ready }

// Close closes the writer.
func (s *Server) Close() error { return s.w.Close() }

// ping checks the storage at most every 5 seconds.
func (s *Server) ping(ctx context.Context) error {
	s.pingMu.Lock()
	defer s.pingMu.Unlock()
	if !s.pingAt.IsZero() && s.now().Sub(s.pingAt) < 5*time.Second {
		return s.pingErr
	}
	s.pingErr, s.pingAt = s.w.Ping(ctx), s.now()
	return s.pingErr
}

var (
	ingestMethods = []string{"POST", "OPTIONS"}
	ingestHeaders = []string{"Content-Type", "Content-Encoding", "Authorization", "X-OpenPlayer-Schema", "X-OpenPlayer-Batch"}
	ingestExpose  = []string{"Retry-After"}
)

// Handler returns the HTTP API.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /healthz", svc.HealthHandler())
	mux.Handle("GET /readyz", s.ready.Handler())
	mux.Handle("POST /v1/events", s.admit(s.events))
	mux.Handle("POST /v1/logs", s.admit(s.logs))
	mux.Handle("POST /v1/crash", s.admit(s.crash))
	mux.Handle("/", svc.NotFound())
	return svc.Common(s.log, s.ip, svc.CORS(s.cfg.CORS, ingestMethods, ingestHeaders, ingestExpose, mux))
}

func (s *Server) retryAfter(w http.ResponseWriter) {
	w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(s.cfg.RetryAfter.Seconds()))))
}

// admit applies the rate limit (429) and the in-flight limit (503), both with Retry-After.
func (s *Server) admit(h func(http.ResponseWriter, *http.Request)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.limiter != nil && !s.limiter.Allow() {
			s.retryAfter(w)
			svc.WriteError(w, http.StatusTooManyRequests, "rate-limited", "too many requests")
			return
		}
		select {
		case s.sem <- struct{}{}:
			defer func() { <-s.sem }()
		default:
			s.retryAfter(w)
			svc.WriteError(w, http.StatusServiceUnavailable, "overloaded", "too many requests in flight")
			return
		}
		h(w, r)
	})
}

// reply is an error answer.
type reply struct {
	status int
	body   svc.ErrorBody
}

func fail(status int, code, format string, args ...any) *reply {
	return &reply{status: status, body: svc.ErrorBody{Error: code, Message: fmt.Sprintf(format, args...)}}
}

func (s *Server) send(w http.ResponseWriter, rep *reply) {
	if rep.status == http.StatusServiceUnavailable || rep.status == http.StatusTooManyRequests {
		s.retryAfter(w)
	}
	if rep.status == http.StatusUnsupportedMediaType {
		w.Header().Set("Accept-Post", "application/json, application/x-ndjson")
	}
	svc.WriteJSON(w, rep.status, rep.body)
}

type format int

const (
	formatJSON format = iota
	formatNDJSON
	formatSniff
)

// read returns the decoded request body and its format.
func (s *Server) read(w http.ResponseWriter, r *http.Request, ndjsonAllowed bool) ([]byte, format, *reply) {
	f := formatSniff
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	switch strings.ToLower(mt) {
	case "application/json":
		f = formatJSON
	case "application/x-ndjson", "application/ndjson", "application/jsonl", "application/x-jsonlines", "application/jsonlines":
		f = formatNDJSON
	case "", "text/plain": // sendBeacon and simple CORS requests
	default:
		return nil, f, fail(http.StatusUnsupportedMediaType, "unsupported-media-type", "Content-Type %q is not accepted (JSON or NDJSON; protobuf and OTLP come later)", mt)
	}
	if f == formatNDJSON && !ndjsonAllowed {
		return nil, f, fail(http.StatusUnsupportedMediaType, "unsupported-media-type", "this endpoint accepts JSON only")
	}
	var body io.Reader = http.MaxBytesReader(w, r.Body, s.cfg.MaxBodyBytes)
	switch enc := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding"))); enc {
	case "", "identity":
	case "gzip", "x-gzip":
		zr, err := gzip.NewReader(body)
		if err != nil {
			return nil, f, s.readError(err, true)
		}
		defer zr.Close()
		body = zr
	default:
		return nil, f, fail(http.StatusUnsupportedMediaType, "unsupported-encoding", "Content-Encoding %q is not accepted (gzip)", enc)
	}
	data, err := io.ReadAll(io.LimitReader(body, s.cfg.MaxDecodedBytes+1))
	if err != nil {
		return nil, f, s.readError(err, r.Header.Get("Content-Encoding") != "")
	}
	if int64(len(data)) > s.cfg.MaxDecodedBytes {
		return nil, f, fail(http.StatusRequestEntityTooLarge, "too-large", "the decoded body exceeds %d bytes", s.cfg.MaxDecodedBytes)
	}
	return data, f, nil
}

func (s *Server) readError(err error, gz bool) *reply {
	var mbe *http.MaxBytesError
	if errors.As(err, &mbe) {
		return fail(http.StatusRequestEntityTooLarge, "too-large", "the body exceeds %d bytes", s.cfg.MaxBodyBytes)
	}
	if gz {
		return fail(http.StatusBadRequest, "invalid-gzip", "the body is not valid gzip: %v", err)
	}
	return fail(http.StatusBadRequest, "read-failed", "%v", err)
}

// decodeJSON decodes one JSON value; numbers stay json.Number.
func decodeJSON(data []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	if rest := bytes.TrimSpace(data[dec.InputOffset():]); len(rest) > 0 {
		return nil, errors.New("unexpected data after the JSON value")
	}
	return v, nil
}

type line struct {
	no  int
	doc map[string]any
}

// decodeLines decodes NDJSON: one JSON object per non-empty line.
func decodeLines(data []byte) ([]line, *reply) {
	var out []line
	for i, raw := range bytes.Split(data, []byte("\n")) {
		raw = bytes.TrimSpace(raw)
		if len(raw) == 0 {
			continue
		}
		v, err := decodeJSON(raw)
		if err != nil {
			return nil, fail(http.StatusBadRequest, "invalid-json", "line %d: %v", i+1, err)
		}
		obj, ok := v.(map[string]any)
		if !ok {
			return nil, fail(http.StatusBadRequest, "invalid-json", "line %d: not a JSON object", i+1)
		}
		out = append(out, line{no: i + 1, doc: obj})
	}
	if len(out) == 0 {
		return nil, fail(http.StatusBadRequest, "empty", "no records")
	}
	return out, nil
}

// decodeBody decodes a JSON or NDJSON body. sniff decides for bodies without a JSON or NDJSON
// Content-Type: one object with member batchKey is a batch, anything else NDJSON lines.
func decodeBody(data []byte, f format, batchKeys ...string) (map[string]any, []line, *reply) {
	if f != formatNDJSON {
		v, err := decodeJSON(data)
		if err == nil {
			if obj, ok := v.(map[string]any); ok && (f == formatJSON || hasAny(obj, batchKeys)) {
				return obj, nil, nil
			}
			if f == formatJSON {
				return nil, nil, fail(http.StatusBadRequest, "invalid-json", "the body must be a JSON object")
			}
		} else if f == formatJSON {
			return nil, nil, fail(http.StatusBadRequest, "invalid-json", "%v", err)
		}
	}
	lines, rep := decodeLines(data)
	return nil, lines, rep
}

func hasAny(obj map[string]any, keys []string) bool {
	for _, k := range keys {
		if _, ok := obj[k]; ok {
			return true
		}
	}
	return false
}

var schemaMinor = regexp.MustCompile(`^openplayer\.[a-z]+/1\.(0|[1-9][0-9]*)$`)

// issueLine is a schema violation of an NDJSON line.
type issueLine struct {
	Line int `json:"line,omitempty"`
	schemas.Issue
}

// validate checks doc against the schema id. Documents of a later 1.x minor version may carry
// members and enum values this collector does not know (§S20: minor versions are additive):
// for them additionalProperties and enum violations are ignored.
func (s *Server) validate(id string, doc map[string]any) []schemas.Issue {
	issues := schemas.Validate(s.schemas[id], doc)
	if len(issues) == 0 {
		return nil
	}
	name, _ := doc["schema"].(string)
	if m := schemaMinor.FindStringSubmatch(name); m != nil && m[1] != "0" {
		issues = slices.DeleteFunc(issues, func(is schemas.Issue) bool {
			return strings.HasSuffix(is.Keyword, "/additionalProperties") || strings.HasSuffix(is.Keyword, "/enum")
		})
	}
	return issues
}

func rejectIssues(issues []issueLine) *reply {
	n := len(issues)
	if len(issues) > 20 {
		issues = issues[:20]
	}
	return &reply{status: http.StatusBadRequest, body: svc.ErrorBody{Error: "schema-invalid", Message: fmt.Sprintf("%d schema violations: the batch is rejected", n), Issues: issues}}
}

func lineIssues(no int, issues []schemas.Issue) []issueLine {
	out := make([]issueLine, len(issues))
	for i, is := range issues {
		out[i] = issueLine{Line: no, Issue: is}
	}
	return out
}

// ---------------------------------------------------------------- value helpers

func get(m map[string]any, path ...string) any {
	var v any = m
	for _, p := range path {
		obj, ok := v.(map[string]any)
		if !ok {
			return nil
		}
		v = obj[p]
	}
	return v
}

func str(m map[string]any, path ...string) string {
	s, _ := get(m, path...).(string)
	return s
}

// opt returns a string or number member, or nil.
func opt(m map[string]any, path ...string) any {
	switch v := get(m, path...).(type) {
	case string, json.Number:
		return v
	}
	return nil
}

func num(m map[string]any, path ...string) json.Number {
	if n, ok := get(m, path...).(json.Number); ok {
		return n
	}
	return "0"
}

func jsonText(v any) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return "null"
	}
	return strings.TrimSuffix(buf.String(), "\n")
}

func (s *Server) clientIP(r *http.Request) string {
	if s.cfg.IP == "drop" {
		return ""
	}
	return s.ip.Truncated(r)
}

func (s *Server) receivedAt() string { return s.now().UTC().Format("2006-01-02T15:04:05.000Z") }

func (s *Server) tenantAccepted(ctxObj map[string]any) *reply {
	if len(s.tenants) == 0 {
		return nil
	}
	if t := str(ctxObj, "app", "tenant_id"); !s.tenants[t] {
		return fail(http.StatusBadRequest, "tenant-not-accepted", "tenant %q is not accepted by this collector", t)
	}
	return nil
}

func (s *Server) write(ctx context.Context, rows *writer.Rows, reserved []string) *reply {
	if rows.Len() == 0 {
		return nil
	}
	if err := s.w.Write(ctx, rows); err != nil {
		s.seen.Release(reserved)
		s.log.Error("write failed", "error", err, "rows", rows.Len())
		return fail(http.StatusServiceUnavailable, "storage-unavailable", "the records could not be stored; retry later")
	}
	return nil
}

// dedupe reserves the IDs and returns which are new, plus the reserved list for Release.
func (s *Server) dedupe(ids []string) ([]bool, []string) {
	isNew := s.seen.Reserve(ids)
	var reserved []string
	for i, ok := range isNew {
		if ok {
			reserved = append(reserved, ids[i])
		}
	}
	return isNew, reserved
}

// ---------------------------------------------------------------- POST /v1/events

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	data, f, rep := s.read(w, r, true)
	if rep != nil {
		s.send(w, rep)
		return
	}
	batch, lines, rep := decodeBody(data, f, "events")
	if rep != nil {
		s.send(w, rep)
		return
	}
	received, ip := s.receivedAt(), s.clientIP(r)
	type item struct {
		batch map[string]any // batch members (schema, batch_id, sent_at, counters, context)
		ev    map[string]any
	}
	var items []item
	if batch != nil {
		if issues := s.validate(schemas.AnalyticsBatchID, batch); len(issues) > 0 {
			s.send(w, rejectIssues(lineIssues(0, issues)))
			return
		}
		evs, _ := batch["events"].([]any)
		for _, e := range evs {
			ev, _ := e.(map[string]any)
			items = append(items, item{batch, ev})
		}
	} else {
		var all []issueLine
		for _, l := range lines {
			if issues := s.validate(schemas.AnalyticsEventID, l.doc); len(issues) > 0 {
				all = append(all, lineIssues(l.no, issues)...)
			}
			items = append(items, item{l.doc, l.doc})
		}
		if len(all) > 0 {
			s.send(w, rejectIssues(all))
			return
		}
	}
	if len(items) > s.cfg.MaxRecords {
		s.send(w, fail(http.StatusRequestEntityTooLarge, "too-many-records", "%d events; at most %d per request", len(items), s.cfg.MaxRecords))
		return
	}
	for _, it := range items {
		ctxObj, _ := it.batch["context"].(map[string]any)
		if rep := s.tenantAccepted(ctxObj); rep != nil {
			s.send(w, rep)
			return
		}
	}
	// Batch rows (drop counters once per batch_id), then the events.
	var ids []string
	var batchRows []writer.BatchRow
	seenBatch := map[string]bool{}
	for _, it := range items {
		id := str(it.batch, "batch_id")
		if seenBatch[id] {
			continue
		}
		seenBatch[id] = true
		ctxObj, _ := it.batch["context"].(map[string]any)
		batchRows = append(batchRows, writer.BatchRow{BatchID: id, Kind: "analytics", ReceivedAt: received, SentAt: str(it.batch, "sent_at"),
			Schema: str(it.batch, "schema"), TenantID: str(ctxObj, "app", "tenant_id"), AppID: str(ctxObj, "app", "id"),
			Platform: str(ctxObj, "device", "platform"), DeviceID: str(ctxObj, "device", "id"), DroppedEvents: num(it.batch, "dropped_events"),
			DroppedCriticalEvents: num(it.batch, "dropped_critical_events"), ClientIP: ip, Context: jsonText(ctxObj)})
		ids = append(ids, "b:"+id)
	}
	nBatch := len(ids)
	for _, it := range items {
		ids = append(ids, "e:"+str(it.ev, "event_id"))
	}
	isNew, reserved := s.dedupe(ids)
	rows := &writer.Rows{}
	for i, b := range batchRows {
		if isNew[i] {
			rows.Batches = append(rows.Batches, b)
		}
	}
	accepted, dups := 0, 0
	for i, it := range items {
		if !isNew[nBatch+i] {
			dups++
			continue
		}
		accepted++
		rows.Events = append(rows.Events, eventRow(it.batch, it.ev, received, ip))
	}
	if rep := s.write(r.Context(), rows, reserved); rep != nil {
		s.send(w, rep)
		return
	}
	svc.WriteJSON(w, http.StatusOK, map[string]int{"accepted": accepted, "duplicates": dups})
}

func eventRow(b, ev map[string]any, received, ip string) writer.EventRow {
	ctxObj, _ := b["context"].(map[string]any)
	content, _ := ev["content"].(map[string]any)
	playback, _ := ev["playback"].(map[string]any)
	return writer.EventRow{
		EventID: str(ev, "event_id"), Event: str(ev, "event"), Seq: num(ev, "seq"), TS: str(ev, "ts"), MonoMs: num(ev, "mono_ms"),
		ClockOffsetMs: opt(ev, "clock_offset_ms"), SessionID: opt(ev, "session_id"), PreviousSessionID: opt(ev, "previous_session_id"),
		PlayerID: str(ev, "player_id"), BatchID: str(b, "batch_id"), SentAt: str(b, "sent_at"), ReceivedAt: received, Schema: str(b, "schema"),
		TenantID: str(ctxObj, "app", "tenant_id"), AppID: str(ctxObj, "app", "id"), AppVersion: str(ctxObj, "app", "version"),
		Platform: str(ctxObj, "device", "platform"), DeviceID: str(ctxObj, "device", "id"), SDKPackage: str(ctxObj, "sdk", "package"),
		SDKVersion: str(ctxObj, "sdk", "version"), UserID: opt(ctxObj, "user", "id"), ContentID: opt(content, "id"),
		ContentType: opt(content, "type"), ChannelID: opt(content, "channel_id"), PositionS: opt(playback, "position_s"), ClientIP: ip,
		Experiments: jsonText(get(ctxObj, "experiments")), Content: jsonText(ev["content"]), Playback: jsonText(ev["playback"]), Data: jsonText(ev["data"]),
	}
}

// ---------------------------------------------------------------- POST /v1/logs

// TicketID derives the support ticket of a diagnostics bundle from its bundle_id, so a resent
// bundle gets the same ticket (diagnostics-bundle-response: [A-Za-z0-9-]{4,64}).
func TicketID(bundleID string) string {
	sum := sha256.Sum256([]byte("openplayer-ticket:" + bundleID))
	return "OP-" + base32.StdEncoding.EncodeToString(sum[:])[:10]
}

func (s *Server) logs(w http.ResponseWriter, r *http.Request) {
	data, f, rep := s.read(w, r, true)
	if rep != nil {
		s.send(w, rep)
		return
	}
	doc, lines, rep := decodeBody(data, f, "records", "bundle_id")
	if rep != nil {
		s.send(w, rep)
		return
	}
	if doc != nil && strings.HasPrefix(str(doc, "schema"), "openplayer.diagnostics/") {
		s.bundle(w, r, doc)
		return
	}
	received, ip := s.receivedAt(), s.clientIP(r)
	type item struct {
		ctx    map[string]any
		record map[string]any
	}
	var items []item
	var batchRow *writer.BatchRow
	if doc != nil {
		if issues := s.validate(schemas.LogBatchID, doc); len(issues) > 0 {
			s.send(w, rejectIssues(lineIssues(0, issues)))
			return
		}
		ctxObj, _ := doc["context"].(map[string]any)
		recs, _ := doc["records"].([]any)
		for _, e := range recs {
			rec, _ := e.(map[string]any)
			items = append(items, item{ctxObj, rec})
		}
		batchRow = &writer.BatchRow{BatchID: str(doc, "batch_id"), Kind: "logs", ReceivedAt: received, SentAt: str(doc, "sent_at"), Schema: str(doc, "schema"),
			TenantID: str(ctxObj, "app", "tenant_id"), AppID: str(ctxObj, "app", "id"), Platform: str(ctxObj, "device", "platform"),
			DeviceID: str(ctxObj, "device", "id"), DroppedEvents: num(doc, "dropped_records"), DroppedCriticalEvents: "0", ClientIP: ip, Context: jsonText(ctxObj)}
	} else {
		var all []issueLine
		for _, l := range lines {
			issues := s.validate(schemas.LogRecordID, l.doc)
			if _, ok := l.doc["context"]; !ok {
				issues = append(issues, schemas.Issue{Pointer: "/context", Message: "an NDJSON log record carries its context (§S11)", Keyword: "/required"})
			}
			if len(issues) > 0 {
				all = append(all, lineIssues(l.no, issues)...)
			}
			ctxObj, _ := l.doc["context"].(map[string]any)
			items = append(items, item{ctxObj, l.doc})
		}
		if len(all) > 0 {
			s.send(w, rejectIssues(all))
			return
		}
	}
	if len(items) > s.cfg.MaxRecords {
		s.send(w, fail(http.StatusRequestEntityTooLarge, "too-many-records", "%d records; at most %d per request", len(items), s.cfg.MaxRecords))
		return
	}
	for _, it := range items {
		if rep := s.tenantAccepted(it.ctx); rep != nil {
			s.send(w, rep)
			return
		}
	}
	var ids []string
	if batchRow != nil {
		ids = append(ids, "lb:"+batchRow.BatchID)
	}
	logRows := make([]writer.LogRow, len(items))
	for i, it := range items {
		logRows[i] = s.logRow(it.ctx, it.record, batchRow, received, ip)
		ids = append(ids, "l:"+logRows[i].RecordHash)
	}
	isNew, reserved := s.dedupe(ids)
	rows := &writer.Rows{}
	off := 0
	if batchRow != nil {
		if isNew[0] {
			rows.Batches = append(rows.Batches, *batchRow)
		}
		off = 1
	}
	accepted, dups := 0, 0
	for i, lr := range logRows {
		if isNew[off+i] {
			rows.Logs = append(rows.Logs, lr)
			accepted++
		} else {
			dups++
		}
	}
	if rep := s.write(r.Context(), rows, reserved); rep != nil {
		s.send(w, rep)
		return
	}
	svc.WriteJSON(w, http.StatusOK, map[string]int{"accepted": accepted, "duplicates": dups})
}

func (s *Server) logRow(ctxObj, rec map[string]any, batch *writer.BatchRow, received, ip string) writer.LogRow {
	plain := make(map[string]any, len(rec))
	for k, v := range rec {
		if k != "context" {
			plain[k] = v
		}
	}
	canon, err := jcs.Marshal(plain)
	if err != nil {
		canon = []byte(jsonText(plain))
	}
	h := sha256.New()
	io.WriteString(h, str(ctxObj, "device", "id")+"\n")
	h.Write(canon)
	row := writer.LogRow{RecordHash: hex.EncodeToString(h.Sum(nil)), ReceivedAt: received, TS: str(rec, "ts"), MonoMs: num(rec, "mono_ms"),
		Level: str(rec, "level"), Cat: str(rec, "cat"), Msg: str(rec, "msg"), Data: jsonText(rec["data"]), SessionID: opt(rec, "session_id"),
		Seq: num(rec, "seq"), PlayerID: opt(rec, "player_id"), TenantID: str(ctxObj, "app", "tenant_id"), AppID: str(ctxObj, "app", "id"),
		AppVersion: str(ctxObj, "app", "version"), Platform: str(ctxObj, "device", "platform"), DeviceID: str(ctxObj, "device", "id"),
		SDKVersion: str(ctxObj, "sdk", "version"), ClientIP: ip}
	if batch != nil {
		row.BatchID = batch.BatchID
	}
	return row
}

// bundle stores a diagnostics bundle and answers {"ticketId"} (§S11, DiagnosticsBundleResponse).
func (s *Server) bundle(w http.ResponseWriter, r *http.Request, doc map[string]any) {
	if issues := s.validate(schemas.DiagnosticsBundleID, doc); len(issues) > 0 {
		s.send(w, rejectIssues(lineIssues(0, issues)))
		return
	}
	ctxObj, _ := doc["context"].(map[string]any)
	if rep := s.tenantAccepted(ctxObj); rep != nil {
		s.send(w, rep)
		return
	}
	id := str(doc, "bundle_id")
	ticket := TicketID(id)
	isNew, reserved := s.dedupe([]string{"d:" + id})
	rows := &writer.Rows{}
	if isNew[0] {
		rows.Bundles = append(rows.Bundles, writer.BundleRow{BundleID: id, TicketID: ticket, ReceivedAt: s.receivedAt(), CreatedAt: str(doc, "created_at"),
			Schema: str(doc, "schema"), Trigger: str(doc, "trigger"), Ticket: opt(doc, "ticket"), CommandID: opt(doc, "command_id"),
			TenantID: str(ctxObj, "app", "tenant_id"), AppID: str(ctxObj, "app", "id"), Platform: str(ctxObj, "device", "platform"),
			DeviceID: str(ctxObj, "device", "id"), ClientIP: s.clientIP(r), Bundle: jsonText(doc)})
	}
	if rep := s.write(r.Context(), rows, reserved); rep != nil {
		s.send(w, rep)
		return
	}
	svc.WriteJSON(w, http.StatusOK, map[string]string{"ticketId": ticket})
}

// ---------------------------------------------------------------- POST /v1/crash

func (s *Server) crash(w http.ResponseWriter, r *http.Request) {
	data, _, rep := s.read(w, r, false)
	if rep != nil {
		s.send(w, rep)
		return
	}
	doc, _, rep := decodeBody(data, formatJSON)
	if rep != nil {
		s.send(w, rep)
		return
	}
	if issues := s.validate(schemas.CrashReportID, doc); len(issues) > 0 {
		s.send(w, rejectIssues(lineIssues(0, issues)))
		return
	}
	id := str(doc, "report_id")
	isNew, reserved := s.dedupe([]string{"c:" + id})
	rows := &writer.Rows{}
	if isNew[0] {
		rows.Crashes = append(rows.Crashes, writer.CrashRow{ReportID: id, ReceivedAt: s.receivedAt(), Schema: str(doc, "schema"), Kind: str(doc, "kind"),
			TS: str(doc, "ts"), DetectedAt: str(doc, "detected_at"), Platform: str(doc, "platform"), AppID: str(doc, "app_id"),
			DeviceID: str(doc, "device", "id"), SessionID: opt(doc, "session_id"), PlayerID: opt(doc, "player_id"), PlayerState: opt(doc, "player_state"),
			PositionS: opt(doc, "position_s"), ClientIP: s.clientIP(r), Report: jsonText(doc)})
	}
	if rep := s.write(r.Context(), rows, reserved); rep != nil {
		s.send(w, rep)
		return
	}
	accepted := 0
	if isNew[0] {
		accepted = 1
	}
	svc.WriteJSON(w, http.StatusOK, map[string]int{"accepted": accepted, "duplicates": 1 - accepted})
}
