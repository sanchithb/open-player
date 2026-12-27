package svc

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// LogConfig selects the log level and format.
type LogConfig struct {
	Level  string `yaml:"level"`  // debug, info (default), warn, error
	Format string `yaml:"format"` // json (default) or text
}

// NewLogger returns a structured logger writing to w.
func NewLogger(w io.Writer, c LogConfig) (*slog.Logger, error) {
	var level slog.Level
	switch strings.ToLower(c.Level) {
	case "", "info":
		level = slog.LevelInfo
	case "debug":
		level = slog.LevelDebug
	case "warn", "warning":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	default:
		return nil, fmt.Errorf("log level %q: use debug, info, warn or error", c.Level)
	}
	opts := &slog.HandlerOptions{Level: level}
	switch strings.ToLower(c.Format) {
	case "", "json":
		return slog.New(slog.NewJSONHandler(w, opts)), nil
	case "text":
		return slog.New(slog.NewTextHandler(w, opts)), nil
	}
	return nil, fmt.Errorf("log format %q: use json or text", c.Format)
}

// Readiness reports whether the service should receive traffic: not while shutting down,
// and not while one of its checks fails.
type Readiness struct {
	mu       sync.Mutex
	checks   []readinessCheck
	shutting atomic.Bool
}

type readinessCheck struct {
	name string
	fn   func(context.Context) error
}

// Add registers a check (for example the database).
func (r *Readiness) Add(name string, fn func(context.Context) error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.checks = append(r.checks, readinessCheck{name, fn})
}

// SetShuttingDown makes the service report not ready.
func (r *Readiness) SetShuttingDown() { r.shutting.Store(true) }

// Check runs the checks and returns the failures by name.
func (r *Readiness) Check(ctx context.Context) map[string]string {
	failures := map[string]string{}
	if r.shutting.Load() {
		failures["shutdown"] = "shutting down"
	}
	r.mu.Lock()
	checks := append([]readinessCheck(nil), r.checks...)
	r.mu.Unlock()
	for _, c := range checks {
		if err := c.fn(ctx); err != nil {
			failures[c.name] = err.Error()
		}
	}
	return failures
}

// Handler serves GET /readyz: 200 {"status": "ready"} or 503 {"status": "not-ready", "failures"}.
func (r *Readiness) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		ctx, cancel := context.WithTimeout(req.Context(), 2*time.Second)
		defer cancel()
		if f := r.Check(ctx); len(f) > 0 {
			WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "not-ready", "failures": f})
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"status": "ready"})
	})
}

// HealthHandler serves GET /healthz (liveness): 200 while the process serves requests.
func HealthHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
}

// Listener is one HTTP server of a service.
type Listener struct {
	Name     string // public, admin
	Addr     string // host:port; ignored when Listener is set
	Handler  http.Handler
	Listener net.Listener // optional pre-opened listener (tests use port 0)
}

// RunOptions configure Run.
type RunOptions struct {
	Listeners       []Listener
	Logger          *slog.Logger
	Ready           *Readiness
	ShutdownDelay   time.Duration // not-ready before the listeners stop, so load balancers drain
	ShutdownTimeout time.Duration // for in-flight requests
	// OnStop runs after the servers stopped (flush and close writers).
	OnStop func(ctx context.Context) error
	// Started is called with the address of each listener once it accepts connections.
	Started func(name string, addr net.Addr)
}

// Server timeouts and limits (request size limits are per handler).
const (
	ReadHeaderTimeout = 10 * time.Second
	ReadTimeout       = 60 * time.Second
	WriteTimeout      = 60 * time.Second
	IdleTimeout       = 120 * time.Second
	MaxHeaderBytes    = 64 << 10
)

// Run serves until ctx is done, then shuts down gracefully: readiness turns false, after
// ShutdownDelay the listeners stop accepting, in-flight requests finish within
// ShutdownTimeout, and OnStop runs.
func Run(ctx context.Context, o RunOptions) error {
	log := o.Logger
	if log == nil {
		log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if o.ShutdownTimeout <= 0 {
		o.ShutdownTimeout = 15 * time.Second
	}
	type running struct {
		name string
		srv  *http.Server
	}
	var servers []running
	errc := make(chan error, len(o.Listeners))
	for _, l := range o.Listeners {
		ln := l.Listener
		if ln == nil {
			var err error
			if ln, err = net.Listen("tcp", l.Addr); err != nil {
				for _, s := range servers {
					s.srv.Close()
				}
				return fmt.Errorf("%s listener: %w", l.Name, err)
			}
		}
		srv := &http.Server{
			Handler:           l.Handler,
			ReadHeaderTimeout: ReadHeaderTimeout,
			ReadTimeout:       ReadTimeout,
			WriteTimeout:      WriteTimeout,
			IdleTimeout:       IdleTimeout,
			MaxHeaderBytes:    MaxHeaderBytes,
			ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
		}
		servers = append(servers, running{l.Name, srv})
		log.Info("listening", "listener", l.Name, "addr", ln.Addr().String())
		if o.Started != nil {
			o.Started(l.Name, ln.Addr())
		}
		go func(name string, ln net.Listener) {
			if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				errc <- fmt.Errorf("%s listener: %w", name, err)
			}
		}(l.Name, ln)
	}
	var runErr error
	select {
	case <-ctx.Done():
		log.Info("shutting down")
	case runErr = <-errc:
		log.Error("server failed", "error", runErr)
	}
	if o.Ready != nil {
		o.Ready.SetShuttingDown()
	}
	if o.ShutdownDelay > 0 && runErr == nil {
		time.Sleep(o.ShutdownDelay)
	}
	sctx, cancel := context.WithTimeout(context.Background(), o.ShutdownTimeout)
	defer cancel()
	var wg sync.WaitGroup
	for _, s := range servers {
		wg.Add(1)
		go func(s running) {
			defer wg.Done()
			if err := s.srv.Shutdown(sctx); err != nil {
				log.Warn("shutdown incomplete", "listener", s.name, "error", err)
				s.srv.Close()
			}
		}(s)
	}
	wg.Wait()
	if o.OnStop != nil {
		if err := o.OnStop(sctx); err != nil {
			log.Error("stop", "error", err)
			if runErr == nil {
				runErr = err
			}
		}
	}
	log.Info("stopped")
	return runErr
}
