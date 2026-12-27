package server

import (
	"errors"
	"fmt"
	"time"

	"openplayer.dev/services/config-svc/internal/store"
	"openplayer.dev/services/internal/svc"
)

// Config is the configuration of config-svc: YAML (OP_CONFIG_SVC_CONFIG or -config), then
// environment variables (README "Configuration").
type Config struct {
	Listen           string        `yaml:"listen"`           // public API, default ":8080"
	AdminListen      string        `yaml:"adminListen"`      // admin API; "" serves it on Listen
	DataDir          string        `yaml:"dataDir"`          // file store, default "data"
	MaxDocumentBytes int           `yaml:"maxDocumentBytes"` // default 262144 (§S4.1)
	CacheControl     string        `yaml:"cacheControl"`     // of configuration responses, default "no-cache"
	ShutdownDelay    time.Duration `yaml:"shutdownDelay"`    // not ready before stopping (load balancer drain)
	ShutdownTimeout  time.Duration `yaml:"shutdownTimeout"`  // default 15s
	DefaultTenant    string        `yaml:"defaultTenant"`    // tenant of requests whose Host is not mapped
	Signing          struct {
		KeyFile string `yaml:"keyFile"` // private JWK of the operational key (cfg-*)
	} `yaml:"signing"`
	Keyset struct {
		File     string   `yaml:"file"`     // keyset.jws served at /v1/keyset.jws
		RootKeys []string `yaml:"rootKeys"` // public JWKs of the root keys that sign it
	} `yaml:"keyset"`
	Tenants        []TenantConfig `yaml:"tenants"`
	TrustedProxies []string       `yaml:"trustedProxies"` // peers whose X-Forwarded-For is believed
	CORS           svc.CORSConfig `yaml:"cors"`
	Log            svc.LogConfig  `yaml:"log"`

	// AdminToken is the bearer token of the admin API, from OP_CONFIG_SVC_ADMIN_TOKEN only.
	AdminToken string `yaml:"-"`
}

// TenantConfig maps hosts to a tenant and may give the tenant its own key and keyset.
type TenantConfig struct {
	ID             string   `yaml:"id"`
	Hosts          []string `yaml:"hosts"`
	SigningKeyFile string   `yaml:"signingKeyFile"`
	KeysetFile     string   `yaml:"keysetFile"`
}

// DefaultConfig returns the defaults.
func DefaultConfig() Config {
	return Config{Listen: ":8080", DataDir: "data", MaxDocumentBytes: 256 * 1024, CacheControl: "no-cache", ShutdownTimeout: 15 * time.Second}
}

// EnvPrefix prefixes every environment variable of config-svc.
const EnvPrefix = "OP_CONFIG_SVC_"

// LoadConfig reads the YAML file at path (else $OP_CONFIG_SVC_CONFIG, else none), applies the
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
		svc.String(EnvPrefix+"ADMIN_LISTEN", &c.AdminListen),
		svc.String(EnvPrefix+"DATA_DIR", &c.DataDir),
		svc.Int(EnvPrefix+"MAX_DOCUMENT_BYTES", &c.MaxDocumentBytes),
		svc.String(EnvPrefix+"CACHE_CONTROL", &c.CacheControl),
		svc.Duration(EnvPrefix+"SHUTDOWN_DELAY", &c.ShutdownDelay),
		svc.Duration(EnvPrefix+"SHUTDOWN_TIMEOUT", &c.ShutdownTimeout),
		svc.String(EnvPrefix+"DEFAULT_TENANT", &c.DefaultTenant),
		svc.String(EnvPrefix+"SIGNING_KEY_FILE", &c.Signing.KeyFile),
		svc.String(EnvPrefix+"KEYSET_FILE", &c.Keyset.File),
		svc.List(EnvPrefix+"ROOT_KEYS", &c.Keyset.RootKeys),
		svc.List(EnvPrefix+"TRUSTED_PROXIES", &c.TrustedProxies),
		svc.List(EnvPrefix+"CORS_ALLOW_ORIGINS", &c.CORS.AllowOrigins),
		svc.String(EnvPrefix+"LOG_LEVEL", &c.Log.Level),
		svc.String(EnvPrefix+"LOG_FORMAT", &c.Log.Format),
	})
	if err != nil {
		return c, err
	}
	c.AdminToken = getenv(EnvPrefix + "ADMIN_TOKEN")
	return c, c.Check()
}

// Check validates the configuration.
func (c Config) Check() error {
	var errs []error
	if c.Listen == "" {
		errs = append(errs, errors.New("listen is required"))
	}
	if c.DataDir == "" {
		errs = append(errs, errors.New("dataDir is required"))
	}
	if c.MaxDocumentBytes <= 0 {
		errs = append(errs, errors.New("maxDocumentBytes must be positive"))
	}
	if c.Signing.KeyFile == "" {
		for _, t := range c.Tenants {
			if t.SigningKeyFile == "" {
				errs = append(errs, fmt.Errorf("tenant %q: no signing key (signing.keyFile or tenants[].signingKeyFile)", t.ID))
			}
		}
		if len(c.Tenants) == 0 {
			errs = append(errs, errors.New("signing.keyFile is required"))
		}
	}
	if c.DefaultTenant != "" && !store.ValidTenant(c.DefaultTenant) {
		errs = append(errs, fmt.Errorf("defaultTenant %q is not a valid tenant ID", c.DefaultTenant))
	}
	seen := map[string]bool{}
	for _, t := range c.Tenants {
		if !store.ValidTenant(t.ID) {
			errs = append(errs, fmt.Errorf("tenant ID %q: 1–64 characters from [A-Za-z0-9._:-]", t.ID))
		}
		if seen[t.ID] {
			errs = append(errs, fmt.Errorf("tenant %q is listed twice", t.ID))
		}
		seen[t.ID] = true
	}
	if c.AdminToken != "" && len(c.AdminToken) < 16 {
		errs = append(errs, errors.New("the admin token must have at least 16 characters"))
	}
	return errors.Join(errs...)
}
