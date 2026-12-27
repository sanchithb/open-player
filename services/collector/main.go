// Command collector receives OpenPlayer analytics events, logs, diagnostics bundles and crash
// reports (plan.md Part IV, BE-3). See README.md.
//
//	collector [-config collector.yaml]   serve until SIGINT or SIGTERM
//	collector -healthcheck               exit 0 when the local instance is ready
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"openplayer.dev/services/collector/internal/ingest"
	"openplayer.dev/services/collector/internal/writer"
	"openplayer.dev/services/internal/svc"
)

func main() {
	configPath := flag.String("config", "", "YAML configuration file (default $OP_COLLECTOR_CONFIG)")
	healthcheck := flag.Bool("healthcheck", false, "probe GET /readyz of the local instance and exit")
	flag.Parse()
	cfg, err := ingest.LoadConfig(*configPath, os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, "collector:", err)
		os.Exit(2)
	}
	if *healthcheck {
		if err := svc.Probe(context.Background(), svc.ProbeURL(cfg.Listen, "/readyz")); err != nil {
			fmt.Fprintln(os.Stderr, "collector:", err)
			os.Exit(1)
		}
		return
	}
	if err := run(cfg); err != nil {
		fmt.Fprintln(os.Stderr, "collector:", err)
		os.Exit(1)
	}
}

func run(cfg ingest.Config) error {
	log, err := svc.NewLogger(os.Stdout, cfg.Log)
	if err != nil {
		return err
	}
	w, err := writer.New(cfg.Writer)
	if err != nil {
		return err
	}
	srv, err := ingest.New(cfg, w, log)
	if err != nil {
		w.Close()
		return err
	}
	kind := cfg.Writer.Type
	if kind == "" {
		kind = "ndjson"
	}
	log.Info("collector ready", "writer", kind, "ip", cfg.IP)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return svc.Run(ctx, svc.RunOptions{
		Listeners:       []svc.Listener{{Name: "public", Addr: cfg.Listen, Handler: srv.Handler()}},
		Logger:          log,
		Ready:           srv.Readiness(),
		ShutdownDelay:   cfg.ShutdownDelay,
		ShutdownTimeout: cfg.ShutdownTimeout,
		OnStop:          func(context.Context) error { return srv.Close() },
	})
}
