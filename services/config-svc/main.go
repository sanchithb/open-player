// Command config-svc serves signed remote configurations and the keyset of OpenPlayer
// (plan.md Part IV, BE-1). See README.md.
//
//	config-svc [-config config-svc.yaml]   serve until SIGINT or SIGTERM
//	config-svc -healthcheck                exit 0 when the local instance is ready
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"openplayer.dev/services/config-svc/internal/server"
	"openplayer.dev/services/config-svc/internal/store"
	"openplayer.dev/services/internal/svc"
)

func main() {
	configPath := flag.String("config", "", "YAML configuration file (default $OP_CONFIG_SVC_CONFIG)")
	healthcheck := flag.Bool("healthcheck", false, "probe GET /readyz of the local instance and exit")
	flag.Parse()
	cfg, err := server.LoadConfig(*configPath, os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, "config-svc:", err)
		os.Exit(2)
	}
	if *healthcheck {
		if err := svc.Probe(context.Background(), svc.ProbeURL(cfg.Listen, "/readyz")); err != nil {
			fmt.Fprintln(os.Stderr, "config-svc:", err)
			os.Exit(1)
		}
		return
	}
	if err := run(cfg); err != nil {
		fmt.Fprintln(os.Stderr, "config-svc:", err)
		os.Exit(1)
	}
}

func run(cfg server.Config) error {
	log, err := svc.NewLogger(os.Stdout, cfg.Log)
	if err != nil {
		return err
	}
	st, warnings, err := store.OpenFile(cfg.DataDir)
	if err != nil {
		return fmt.Errorf("open store %s: %w", cfg.DataDir, err)
	}
	defer st.Close()
	for _, w := range warnings {
		log.Warn(w)
	}
	srv, err := server.New(cfg, st, log)
	if err != nil {
		return err
	}
	if cfg.AdminToken == "" {
		log.Warn("the admin API is disabled: set " + server.EnvPrefix + "ADMIN_TOKEN")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go srv.WatchKeys(ctx, time.Hour)
	listeners := []svc.Listener{{Name: "public", Addr: cfg.Listen, Handler: srv.PublicHandler()}}
	if cfg.AdminListen != "" {
		listeners = append(listeners, svc.Listener{Name: "admin", Addr: cfg.AdminListen, Handler: srv.AdminHandler()})
	}
	return svc.Run(ctx, svc.RunOptions{Listeners: listeners, Logger: log, Ready: srv.Readiness(),
		ShutdownDelay: cfg.ShutdownDelay, ShutdownTimeout: cfg.ShutdownTimeout})
}
