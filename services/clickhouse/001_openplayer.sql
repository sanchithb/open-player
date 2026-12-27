-- OpenPlayer collector tables (BE-3, G1). ClickHouse 24.8 or later.
-- The collector inserts with INSERT … FORMAT JSONEachRow over HTTP (services/collector, writer
-- "clickhouse"); column names match its rows. JSON columns hold JSON text (query them with
-- JSONExtract*). Every table is a ReplacingMergeTree whose sorting key ends with the record's
-- identity, so a batch resent after a failed answer is de-duplicated at merge time (query with
-- FINAL, or aggregate on the ID, for exact counts); the collector also drops duplicates it has
-- seen recently (§S10.7 rule 5).
-- Retention (§S17.5): raw events and logs 13 months, crash reports and diagnostics bundles
-- 13 months; aggregates (BE-5) keep longer. Adjust the TTLs per deployment and region.

CREATE DATABASE IF NOT EXISTS openplayer;

-- One row per analytics or log batch: context and drop counters, counted once per batch_id (§S10.2).
CREATE TABLE IF NOT EXISTS openplayer.batches
(
    batch_id                UUID,
    kind                    LowCardinality(String),          -- analytics | logs
    received_at             DateTime64(3, 'UTC'),
    sent_at                 DateTime64(3, 'UTC'),
    `schema`                LowCardinality(String),
    tenant_id               LowCardinality(String),
    app_id                  LowCardinality(String),
    platform                LowCardinality(String),
    device_id               String,
    dropped_events          UInt64,
    dropped_critical_events UInt64,
    client_ip               String,                          -- truncated: IPv4 /24, IPv6 /48 (§S17.5)
    context                 String CODEC(ZSTD(3))
)
ENGINE = ReplacingMergeTree()
PARTITION BY toYYYYMM(received_at)
ORDER BY (kind, batch_id)
TTL toDateTime(received_at) + INTERVAL 13 MONTH DELETE;

-- One row per analytics event (§S10.2, §S10.3).
CREATE TABLE IF NOT EXISTS openplayer.events
(
    event_id            UUID,
    event               LowCardinality(String),
    seq                 UInt64,
    ts                  DateTime64(3, 'UTC'),               -- device clock, uncorrected (§S10.8)
    mono_ms             Float64,
    clock_offset_ms     Nullable(Float64),
    session_id          Nullable(UUID),
    previous_session_id Nullable(UUID),
    player_id           UUID,
    batch_id            UUID,
    sent_at             DateTime64(3, 'UTC'),
    received_at         DateTime64(3, 'UTC'),
    `schema`            LowCardinality(String),
    tenant_id           LowCardinality(String),
    app_id              LowCardinality(String),
    app_version         LowCardinality(String),
    platform            LowCardinality(String),
    device_id           String,
    sdk_package         LowCardinality(String),
    sdk_version         LowCardinality(String),
    user_id             Nullable(String),
    content_id          Nullable(String),
    content_type        LowCardinality(Nullable(String)),
    channel_id          Nullable(String),
    position_s          Nullable(Float64),
    client_ip           String,
    experiments         String CODEC(ZSTD(3)),
    content             String CODEC(ZSTD(3)),
    playback            String CODEC(ZSTD(3)),
    data                String CODEC(ZSTD(3))
)
ENGINE = ReplacingMergeTree()
PARTITION BY toYYYYMM(received_at)
ORDER BY (tenant_id, toDate(ts), event, event_id)
TTL toDateTime(received_at) + INTERVAL 13 MONTH DELETE;

-- One row per remote log record (§S11).
CREATE TABLE IF NOT EXISTS openplayer.logs
(
    record_hash String,                                     -- SHA-256 of the device ID and the canonical record
    batch_id    Nullable(UUID),                             -- null for NDJSON lines
    received_at DateTime64(3, 'UTC'),
    ts          DateTime64(3, 'UTC'),
    mono_ms     Float64,
    level       LowCardinality(String),
    cat         LowCardinality(String),
    msg         String,
    data        String CODEC(ZSTD(3)),
    session_id  Nullable(UUID),
    seq         UInt64,
    player_id   Nullable(UUID),
    tenant_id   LowCardinality(String),
    app_id      LowCardinality(String),
    app_version LowCardinality(String),
    platform    LowCardinality(String),
    device_id   String,
    sdk_version LowCardinality(String),
    client_ip   String
)
ENGINE = ReplacingMergeTree()
PARTITION BY toYYYYMM(received_at)
ORDER BY (tenant_id, toDate(ts), level, record_hash)
TTL toDateTime(received_at) + INTERVAL 13 MONTH DELETE;

-- One row per crash report (§S11); report is the whole document.
CREATE TABLE IF NOT EXISTS openplayer.crashes
(
    report_id    UUID,
    received_at  DateTime64(3, 'UTC'),
    `schema`     LowCardinality(String),
    kind         LowCardinality(String),
    ts           DateTime64(3, 'UTC'),
    detected_at  DateTime64(3, 'UTC'),
    platform     LowCardinality(String),
    app_id       LowCardinality(String),
    device_id    String,
    session_id   Nullable(UUID),
    player_id    Nullable(UUID),
    player_state LowCardinality(Nullable(String)),
    position_s   Nullable(Float64),
    client_ip    String,
    report       String CODEC(ZSTD(3))
)
ENGINE = ReplacingMergeTree()
PARTITION BY toYYYYMM(received_at)
ORDER BY (app_id, toDate(ts), report_id)
TTL toDateTime(received_at) + INTERVAL 13 MONTH DELETE;

-- One row per diagnostics bundle (§S11) with the support ticket the collector answered.
CREATE TABLE IF NOT EXISTS openplayer.diagnostics_bundles
(
    bundle_id   UUID,
    ticket_id   String,
    received_at DateTime64(3, 'UTC'),
    created_at  DateTime64(3, 'UTC'),
    `schema`    LowCardinality(String),
    `trigger`   LowCardinality(String),
    ticket      Nullable(String),
    command_id  Nullable(String),
    tenant_id   LowCardinality(String),
    app_id      LowCardinality(String),
    platform    LowCardinality(String),
    device_id   String,
    client_ip   String,
    bundle      String CODEC(ZSTD(3))
)
ENGINE = ReplacingMergeTree()
PARTITION BY toYYYYMM(received_at)
ORDER BY (toDate(created_at), bundle_id)
TTL toDateTime(received_at) + INTERVAL 13 MONTH DELETE;
