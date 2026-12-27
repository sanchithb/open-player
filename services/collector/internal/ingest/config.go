package ingest

import (
	"errors"
	"fmt"
	"time"

	"openplayer.dev/services/collector/internal/writer"
	"openplayer.dev/services/internal/svc"
)

// Config is the configuration of the collector: YAML (OP_COLLECTOR_CONFIG or -config), then
// environment variables (README "Configuration").
type Config struct {
	Listen          string         `yaml:"listen"`          // default ":8080"
	ShutdownDelay   time.Duration  `yaml:"shutdownDelay"`   // not ready before stopping (load balancer drain)
	ShutdownTimeout time.Duration  `yaml:"shutdownTimeout"` // default 15s
	MaxBodyBytes    int64          `yaml:"maxBodyBytes"`    // request body as sent, default 1 MiB
	MaxDecodedBytes int64          `yaml:"maxDecodedBytes"` // after gzip, default 8 MiB
	MaxRecords      int            `yaml:"maxRecords"`      // events or log records per request, default 10000
	MaxInFlight     int            `yaml:"maxInFlight"`     // concurrent ingest requests; more → 503, default 256
	RateLimit       RateLimit      `yaml:"rateLimit"`       // requests per second over all clients; more → 429
	RetryAfter      time.Duration  `yaml:"retryAfter"`      // Retry-After of 429 and 503, default 10s
	DedupeCapacity  int            `yaml:"dedupeCapacity"`  // remembered IDs per generation (two generations), default 500000
	IP              string         `yaml:"ip"`              // truncate (default: IPv4 /24, IPv6 /48) or drop (§S17.5)
	TrustedProxies  []string       `yaml:"trustedProxies"`  // peers whose X-Forwarded-For is believed
	Tenants         []string       `yaml:"tenants"`         // accepted app tenant IDs; empty accepts any
	Writer          writer.Config  `yaml:"writer"`
	CORS            svc.CORSConfig `yaml:"cors"`
	Log             svc.LogConfig  `yaml:"log"`
}

// RateLimit is a token bucket over all requests (0 disables it).
type RateLimit struct {
	RequestsPerSecond float64 `yaml:"requestsPerSecond"`
	Burst             int     `yaml:"burst"`
}

// DefaultConfig returns the defaults.
func DefaultConfig() Config {
	return Config{Listen: ":8080", ShutdownTimeout: 15 * time.Second, MaxBodyBytes: 1 << 20, MaxDecodedBytes: 8 << 20,
		MaxRecords: 10000, MaxInFlight: 256, RetryAfter: 10 * time.Second, DedupeCapacity: 500000, IP: "truncate"}
}

// EnvPrefix prefixes every environment variable of the collector.
const EnvPrefix = "OP_COLLECTOR_"

// LoadConfig reads the YAML file at path (else $OP_COLLECTOR_CONFIG, else none), applies the
// environment and checks the result.
func LoadConfig(path string, getenv func(string) string) (Config, error) {
	c := DefaultConfig()
	if path == "" {
		path = getenv(EnvPrefix + "CONFIG")
	}
	if err := svc.LoadYAML(path, &c); err != nil {
		return c, err
	}
	err := svc.ApplyEnv(getenv, []svc.EnvVar{
		svc.String(EnvPrefix+"LISTEN", &c.Listen),
		svc.Duration(EnvPrefix+"SHUTDOWN_DELAY", &c.ShutdownDelay),
		svc.Duration(EnvPrefix+"SHUTDOWN_TIMEOUT", &c.ShutdownTimeout),
		svc.Int64(EnvPrefix+"MAX_BODY_BYTES", &c.MaxBodyBytes),
		svc.Int64(EnvPrefix+"MAX_DECODED_BYTES", &c.MaxDecodedBytes),
		svc.Int(EnvPrefix+"MAX_RECORDS", &c.MaxRecords),
		svc.Int(EnvPrefix+"MAX_IN_FLIGHT", &c.MaxInFlight),
		svc.Duration(EnvPrefix+"RETRY_AFTER", &c.RetryAfter),
		svc.String(EnvPrefix+"IP", &c.IP),
		svc.List(EnvPrefix+"TRUSTED_PROXIES", &c.TrustedProxies),
		svc.List(EnvPrefix+"TENANTS", &c.Tenants),
		svc.String(EnvPrefix+"WRITER", &c.Writer.Type),
		svc.String(EnvPrefix+"NDJSON_DIR", &c.Writer.NDJSON.Dir),
		svc.String(EnvPrefix+"CLICKHOUSE_URL", &c.Writer.ClickHouse.URL),
		svc.String(EnvPrefix+"CLICKHOUSE_DATABASE", &c.Writer.ClickHouse.Database),
		svc.String(EnvPrefix+"CLICKHOUSE_USER", &c.Writer.ClickHouse.User),
		svc.String(EnvPrefix+"CLICKHOUSE_PASSWORD", &c.Writer.ClickHouse.Password),
		svc.List(EnvPrefix+"CORS_ALLOW_ORIGINS", &c.CORS.AllowOrigins),
		svc.String(EnvPrefix+"LOG_LEVEL", &c.Log.Level),
		svc.String(EnvPrefix+"LOG_FORMAT", &c.Log.Format),
	})
	if err != nil {
		return c, err
	}
	return c, c.Check()
}

// Check validates the configuration.
func (c Config) Check() error {
	var errs []error
	if c.Listen == "" {
		errs = append(errs, errors.New("listen is required"))
	}
	if c.MaxBodyBytes <= 0 || c.MaxDecodedBytes < c.MaxBodyBytes {
		errs = append(errs, errors.New("maxBodyBytes must be positive and at most maxDecodedBytes"))
	}
	if c.MaxRecords <= 0 || c.MaxInFlight <= 0 || c.DedupeCapacity <= 0 {
		errs = append(errs, errors.New("maxRecords, maxInFlight and dedupeCapacity must be positive"))
	}
	if c.RetryAfter < time.Second {
		errs = append(errs, errors.New("retryAfter must be at least 1s"))
	}
	if c.RateLimit.RequestsPerSecond < 0 || c.RateLimit.Burst < 0 {
		errs = append(errs, errors.New("rateLimit values must not be negative"))
	}
	if c.IP != "truncate" && c.IP != "drop" {
		errs = append(errs, fmt.Errorf("ip %q: use truncate or drop", c.IP))
	}
	return errors.Join(errs...)
}
