package writer

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// ClickHouseConfig configures the ClickHouse writer (HTTP interface, port 8123).
type ClickHouseConfig struct {
	URL      string `yaml:"url"`      // e.g. http://clickhouse:8123
	Database string `yaml:"database"` // default "openplayer"
	User     string `yaml:"user"`     // default "default"
	// Password comes from OP_COLLECTOR_CLICKHOUSE_PASSWORD only.
	Password string            `yaml:"-"`
	Timeout  time.Duration     `yaml:"timeout"`  // per insert, default 10s
	Settings map[string]string `yaml:"settings"` // extra query settings, added to the defaults below
}

// DefaultInsertSettings make one insert per request cheap and durable: ClickHouse buffers
// small inserts (async_insert) and answers once they are written (wait_for_async_insert), and
// reads the ISO 8601 timestamps of the wire formats (best_effort).
var DefaultInsertSettings = map[string]string{
	"async_insert":                     "1",
	"wait_for_async_insert":            "1",
	"date_time_input_format":           "best_effort",
	"input_format_skip_unknown_fields": "0",
}

var identifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// ClickHouse inserts rows with INSERT … FORMAT JSONEachRow over HTTP.
type ClickHouse struct {
	cfg    ClickHouseConfig
	client *http.Client
	base   *url.URL
}

// NewClickHouse checks the configuration and returns the writer.
func NewClickHouse(cfg ClickHouseConfig, client *http.Client) (*ClickHouse, error) {
	if cfg.Database == "" {
		cfg.Database = "openplayer"
	}
	if cfg.User == "" {
		cfg.User = "default"
	}
	if cfg.Timeout == 0 {
		cfg.Timeout = 10 * time.Second
	}
	if !identifier.MatchString(cfg.Database) {
		return nil, fmt.Errorf("clickhouse database %q is not a plain identifier", cfg.Database)
	}
	u, err := url.Parse(cfg.URL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("clickhouse url %q: need http(s)://host:port", cfg.URL)
	}
	if client == nil {
		client = &http.Client{}
	}
	return &ClickHouse{cfg: cfg, client: client, base: u}, nil
}

func (c *ClickHouse) endpoint(query string) string {
	q := url.Values{}
	settings := map[string]string{}
	for k, v := range DefaultInsertSettings {
		settings[k] = v
	}
	for k, v := range c.cfg.Settings {
		settings[k] = v
	}
	keys := make([]string, 0, len(settings))
	for k := range settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		q.Set(k, settings[k])
	}
	q.Set("query", query)
	u := *c.base
	u.Path = strings.TrimSuffix(u.Path, "/") + "/"
	u.RawQuery = q.Encode()
	return u.String()
}

func (c *ClickHouse) do(ctx context.Context, method, target string, body []byte) error {
	ctx, cancel := context.WithTimeout(ctx, c.cfg.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("X-ClickHouse-User", c.cfg.User)
	if c.cfg.Password != "" {
		req.Header.Set("X-ClickHouse-Key", c.cfg.Password)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/x-ndjson")
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("clickhouse: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	if code := resp.Header.Get("X-ClickHouse-Exception-Code"); code != "" {
		return fmt.Errorf("clickhouse: exception %s: %s", code, strings.TrimSpace(string(msg)))
	}
	return nil
}

// Write inserts the rows of each table, one INSERT per table. When an insert fails the
// collector answers 503 and the client resends; rows already inserted are de-duplicated by
// the ReplacingMergeTree tables.
func (c *ClickHouse) Write(ctx context.Context, rows *Rows) error {
	tables, err := rows.Tables()
	if err != nil {
		return err
	}
	for _, t := range tables {
		query := fmt.Sprintf("INSERT INTO %s.%s FORMAT JSONEachRow", c.cfg.Database, t.Name)
		if err := c.do(ctx, http.MethodPost, c.endpoint(query), t.NDJSON); err != nil {
			return fmt.Errorf("insert %d rows into %s: %w", t.Rows, t.Name, err)
		}
	}
	return nil
}

// Ping calls /ping.
func (c *ClickHouse) Ping(ctx context.Context) error {
	u := *c.base
	u.Path = strings.TrimSuffix(u.Path, "/") + "/ping"
	u.RawQuery = ""
	return c.do(ctx, http.MethodGet, u.String(), nil)
}

// Close releases idle connections.
func (c *ClickHouse) Close() error {
	c.client.CloseIdleConnections()
	return nil
}

var errNoWriter = errors.New("writer type must be ndjson or clickhouse")

// Config selects and configures the writer.
type Config struct {
	Type       string           `yaml:"type"` // ndjson (default) or clickhouse
	NDJSON     NDJSONConfig     `yaml:"ndjson"`
	ClickHouse ClickHouseConfig `yaml:"clickhouse"`
}

// New returns the configured writer.
func New(cfg Config) (Writer, error) {
	switch cfg.Type {
	case "", "ndjson":
		return NewNDJSON(cfg.NDJSON)
	case "clickhouse":
		return NewClickHouse(cfg.ClickHouse, nil)
	}
	return nil, fmt.Errorf("%w, not %q", errNoWriter, cfg.Type)
}
