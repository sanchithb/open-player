// Package writer stores what the collector accepts. Rows are the columns of the ClickHouse
// tables of services/clickhouse/ (one JSON object per row, as JSONEachRow reads them); the
// NDJSON file writer stores the same rows, so its files can be replayed into ClickHouse.
package writer

import (
	"bytes"
	"context"
	"encoding/json"
)

// Tables, in the order a write stores them.
const (
	TableBatches = "batches"
	TableEvents  = "events"
	TableLogs    = "logs"
	TableCrashes = "crashes"
	TableBundles = "diagnostics_bundles"
)

// EventRow is one analytics event (§S10.2), flattened. JSON columns hold JSON text.
type EventRow struct {
	EventID           string      `json:"event_id"`
	Event             string      `json:"event"`
	Seq               json.Number `json:"seq"`
	TS                string      `json:"ts"`
	MonoMs            json.Number `json:"mono_ms"`
	ClockOffsetMs     any         `json:"clock_offset_ms"`
	SessionID         any         `json:"session_id"`
	PreviousSessionID any         `json:"previous_session_id"`
	PlayerID          string      `json:"player_id"`
	BatchID           string      `json:"batch_id"`
	SentAt            string      `json:"sent_at"`
	ReceivedAt        string      `json:"received_at"`
	Schema            string      `json:"schema"`
	TenantID          string      `json:"tenant_id"`
	AppID             string      `json:"app_id"`
	AppVersion        string      `json:"app_version"`
	Platform          string      `json:"platform"`
	DeviceID          string      `json:"device_id"`
	SDKPackage        string      `json:"sdk_package"`
	SDKVersion        string      `json:"sdk_version"`
	UserID            any         `json:"user_id"`
	ContentID         any         `json:"content_id"`
	ContentType       any         `json:"content_type"`
	ChannelID         any         `json:"channel_id"`
	PositionS         any         `json:"position_s"`
	ClientIP          string      `json:"client_ip"`
	Experiments       string      `json:"experiments"`
	Content           string      `json:"content"`
	Playback          string      `json:"playback"`
	Data              string      `json:"data"`
}

// BatchRow is one analytics or log batch, written once per batch_id: its context and the drop
// counters, which collectors count once per batch (§S10.2).
type BatchRow struct {
	BatchID               string      `json:"batch_id"`
	Kind                  string      `json:"kind"` // analytics | logs
	ReceivedAt            string      `json:"received_at"`
	SentAt                string      `json:"sent_at"`
	Schema                string      `json:"schema"`
	TenantID              string      `json:"tenant_id"`
	AppID                 string      `json:"app_id"`
	Platform              string      `json:"platform"`
	DeviceID              string      `json:"device_id"`
	DroppedEvents         json.Number `json:"dropped_events"`
	DroppedCriticalEvents json.Number `json:"dropped_critical_events"`
	ClientIP              string      `json:"client_ip"`
	Context               string      `json:"context"`
}

// LogRow is one log record (§S11). RecordHash identifies it for de-duplication (records carry
// no ID): SHA-256 of the device ID and the canonical record.
type LogRow struct {
	RecordHash string      `json:"record_hash"`
	BatchID    any         `json:"batch_id"`
	ReceivedAt string      `json:"received_at"`
	TS         string      `json:"ts"`
	MonoMs     json.Number `json:"mono_ms"`
	Level      string      `json:"level"`
	Cat        string      `json:"cat"`
	Msg        string      `json:"msg"`
	Data       string      `json:"data"`
	SessionID  any         `json:"session_id"`
	Seq        json.Number `json:"seq"`
	PlayerID   any         `json:"player_id"`
	TenantID   string      `json:"tenant_id"`
	AppID      string      `json:"app_id"`
	AppVersion string      `json:"app_version"`
	Platform   string      `json:"platform"`
	DeviceID   string      `json:"device_id"`
	SDKVersion string      `json:"sdk_version"`
	ClientIP   string      `json:"client_ip"`
}

// CrashRow is one crash report (§S11), with the whole report as JSON text.
type CrashRow struct {
	ReportID    string `json:"report_id"`
	ReceivedAt  string `json:"received_at"`
	Schema      string `json:"schema"`
	Kind        string `json:"kind"`
	TS          string `json:"ts"`
	DetectedAt  string `json:"detected_at"`
	Platform    string `json:"platform"`
	AppID       string `json:"app_id"`
	DeviceID    string `json:"device_id"`
	SessionID   any    `json:"session_id"`
	PlayerID    any    `json:"player_id"`
	PlayerState any    `json:"player_state"`
	PositionS   any    `json:"position_s"`
	ClientIP    string `json:"client_ip"`
	Report      string `json:"report"`
}

// BundleRow is one diagnostics bundle (§S11) with the ticket ID the collector answered.
type BundleRow struct {
	BundleID   string `json:"bundle_id"`
	TicketID   string `json:"ticket_id"`
	ReceivedAt string `json:"received_at"`
	CreatedAt  string `json:"created_at"`
	Schema     string `json:"schema"`
	Trigger    string `json:"trigger"`
	Ticket     any    `json:"ticket"`
	CommandID  any    `json:"command_id"`
	TenantID   string `json:"tenant_id"`
	AppID      string `json:"app_id"`
	Platform   string `json:"platform"`
	DeviceID   string `json:"device_id"`
	ClientIP   string `json:"client_ip"`
	Bundle     string `json:"bundle"`
}

// Rows is what one request stores.
type Rows struct {
	Batches []BatchRow
	Events  []EventRow
	Logs    []LogRow
	Crashes []CrashRow
	Bundles []BundleRow
}

// Len is the number of rows.
func (r *Rows) Len() int {
	return len(r.Batches) + len(r.Events) + len(r.Logs) + len(r.Crashes) + len(r.Bundles)
}

// Tables returns each non-empty table with its rows as NDJSON (one JSON object per line).
func (r *Rows) Tables() ([]Table, error) {
	var out []Table
	add := func(name string, n int, row func(i int) any) error {
		if n == 0 {
			return nil
		}
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		for i := 0; i < n; i++ {
			if err := enc.Encode(row(i)); err != nil {
				return err
			}
		}
		out = append(out, Table{Name: name, Rows: n, NDJSON: buf.Bytes()})
		return nil
	}
	if err := add(TableBatches, len(r.Batches), func(i int) any { return r.Batches[i] }); err != nil {
		return nil, err
	}
	if err := add(TableEvents, len(r.Events), func(i int) any { return r.Events[i] }); err != nil {
		return nil, err
	}
	if err := add(TableLogs, len(r.Logs), func(i int) any { return r.Logs[i] }); err != nil {
		return nil, err
	}
	if err := add(TableCrashes, len(r.Crashes), func(i int) any { return r.Crashes[i] }); err != nil {
		return nil, err
	}
	if err := add(TableBundles, len(r.Bundles), func(i int) any { return r.Bundles[i] }); err != nil {
		return nil, err
	}
	return out, nil
}

// Table is the encoded rows of one table.
type Table struct {
	Name   string
	Rows   int
	NDJSON []byte
}

// Writer stores rows. Write returns only when the rows are stored (the collector answers 2xx
// after it, so clients remove the batch from their queue, §S10.7 rule 2).
type Writer interface {
	Write(ctx context.Context, rows *Rows) error
	// Ping reports whether the storage is reachable (readiness).
	Ping(ctx context.Context) error
	Close() error
}
