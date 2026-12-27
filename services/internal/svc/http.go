package svc

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

// WriteJSON writes v as a JSON response.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		http.Error(w, `{"error":"internal"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", strconv.Itoa(buf.Len()))
	w.WriteHeader(status)
	w.Write(buf.Bytes())
}

// ErrorBody is the body of every error response: a stable code, a message, optional details.
type ErrorBody struct {
	Error   string `json:"error"`
	Message string `json:"message,omitempty"`
	Issues  any    `json:"issues,omitempty"`
}

// WriteError writes an error response.
func WriteError(w http.ResponseWriter, status int, code, message string) {
	WriteJSON(w, status, ErrorBody{Error: code, Message: message})
}

// NotFound answers every unknown route with a JSON 404.
func NotFound() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		WriteError(w, http.StatusNotFound, "not-found", "no such resource")
	})
}

// CORSConfig configures cross-origin access for web players (§S4.3, §S10.7: browsers read
// ETag, X-OpenPlayer-Signature and Retry-After only when they are exposed).
type CORSConfig struct {
	AllowOrigins []string `yaml:"allowOrigins"` // exact origins or "*" (default ["*"])
	MaxAge       int      `yaml:"maxAge"`       // seconds a preflight may be cached (default 600)
}

// CORS answers preflight requests and adds the CORS response headers.
func CORS(c CORSConfig, allowMethods, allowHeaders, exposeHeaders []string, next http.Handler) http.Handler {
	origins := c.AllowOrigins
	if len(origins) == 0 {
		origins = []string{"*"}
	}
	maxAge := c.MaxAge
	if maxAge == 0 {
		maxAge = 600
	}
	wildcard := slices.Contains(origins, "*")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		allowed := ""
		switch {
		case origin == "":
		case wildcard:
			allowed = "*"
		case slices.Contains(origins, origin):
			allowed = origin
			w.Header().Add("Vary", "Origin")
		}
		if allowed != "" {
			w.Header().Set("Access-Control-Allow-Origin", allowed)
			if len(exposeHeaders) > 0 {
				w.Header().Set("Access-Control-Expose-Headers", strings.Join(exposeHeaders, ", "))
			}
		}
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
			if allowed != "" {
				w.Header().Set("Access-Control-Allow-Methods", strings.Join(allowMethods, ", "))
				w.Header().Set("Access-Control-Allow-Headers", strings.Join(allowHeaders, ", "))
				w.Header().Set("Access-Control-Max-Age", strconv.Itoa(maxAge))
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
	bytes  int
}

func (s *statusWriter) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusWriter) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	n, err := s.ResponseWriter.Write(b)
	s.bytes += n
	return n, err
}

// Common wraps a handler with panic recovery, the nosniff header and an access log line per
// request (the client address truncated, §S17.5).
func Common(log *slog.Logger, ip *ClientIP, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w}
		sw.Header().Set("X-Content-Type-Options", "nosniff")
		defer func() {
			if p := recover(); p != nil {
				log.Error("panic", "method", r.Method, "path", r.URL.Path, "panic", fmt.Sprint(p))
				if sw.status == 0 {
					WriteError(sw, http.StatusInternalServerError, "internal", "internal error")
				}
			}
			if r.URL.Path == "/healthz" || r.URL.Path == "/readyz" {
				return
			}
			level := slog.LevelInfo
			if sw.status >= 500 {
				level = slog.LevelWarn
			}
			log.Log(r.Context(), level, "request", "method", r.Method, "path", r.URL.Path, "status", sw.status,
				"bytes", sw.bytes, "ms", time.Since(start).Milliseconds(), "client", ip.Truncated(r))
		}()
		next.ServeHTTP(sw, r)
	})
}

// Probe requests url and returns nil for a 2xx answer (the -healthcheck flag of the services,
// for container images without a shell).
func Probe(ctx context.Context, url string) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("%s: HTTP %d", url, resp.StatusCode)
	}
	return nil
}

// ProbeURL turns a listen address (":8080", "0.0.0.0:8080", "[::]:8080") into a loopback URL.
func ProbeURL(listen, path string) string {
	host, port := "127.0.0.1", listen
	if i := strings.LastIndex(listen, ":"); i >= 0 {
		port = listen[i+1:]
		if h := strings.Trim(listen[:i], "[]"); h != "" && h != "0.0.0.0" && h != "::" {
			host = h
		}
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	return "http://" + host + ":" + port + path
}
