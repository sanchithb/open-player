# collector (BE-3, G1 scope)

Receives what players send — analytics batches (§S10.2), remote logs and diagnostics bundles (§S11), crash reports (§S11) — validates them against the embedded schemas, drops duplicates, truncates client addresses (§S17.5) and stores rows through a writer: NDJSON files, or ClickHouse over HTTP (DDL in [`../clickhouse/`](../clickhouse/001_openplayer.sql)).

## API

| Request | Body | Answer |
|---|---|---|
| `POST /v1/events` | `AnalyticsBatch` (`application/json`), or one `AnalyticsExpandedEvent` per line (`application/x-ndjson`) | `200 {"accepted", "duplicates"}` |
| `POST /v1/logs` | `LogBatch` or `DiagnosticsBundle` (JSON, told apart by `schema`), or one `LogRecord` with its `context` per line (NDJSON) | `200 {"accepted", "duplicates"}`; a bundle gets `200 {"ticketId": "OP-…"}` (`DiagnosticsBundleResponse`) |
| `POST /v1/crash` | `CrashReport` (JSON) | `200 {"accepted", "duplicates"}` |
| `GET /healthz`, `GET /readyz` | | `/readyz` is 503 while the storage does not answer (checked at most every 5 s) or during shutdown |

- **Content types.** `application/json`; NDJSON as `application/x-ndjson`, `application/ndjson`, `application/jsonl` or `application/(x-)jsonlines`; `text/plain` or none (what `navigator.sendBeacon` and simple CORS requests send) is sniffed: a single object with `events` (or `records`, `bundle_id`) is a document, anything else NDJSON. Anything else: `415` with `Accept-Post`. Protobuf and OTLP come later.
- **Compression.** `Content-Encoding: gzip` (or `x-gzip`, `identity`); others `415`. The body is limited before (`maxBodyBytes`) and after decompression (`maxDecodedBytes`), so a gzip bomb stops at the limit.
- **Headers.** `X-OpenPlayer-Schema` and `X-OpenPlayer-Batch` are accepted (and allowed in CORS preflights) but not needed: the body decides.
- **CORS.** Preflights allow `POST` with `Content-Type`, `Content-Encoding`, `Authorization`, `X-OpenPlayer-Schema`, `X-OpenPlayer-Batch`; `Retry-After` is exposed so web players can honour it.

## Answers (§S10.7 rule 3)

| Status | `error` | When | What the player does |
|---|---|---|---|
| `200` | — | stored, or already stored (a resend) | removes the batch from its queue |
| `400` | `invalid-json`, `empty`, `schema-invalid` (with `issues`, NDJSON issues carry `line`), `invalid-gzip`, `tenant-not-accepted` | the request is rejected **as a whole** | `8002`; drops it, or keeps it in the dead-letter store of a critical sink |
| `413` | `too-large`, `too-many-records` | over `maxBodyBytes`, `maxDecodedBytes` or `maxRecords` | treated like 400 (proposed spec text, C35) |
| `415` | `unsupported-media-type`, `unsupported-encoding` | | treated like 400 |
| `429` | `rate-limited` | over `rateLimit` | retries after `Retry-After` |
| `503` | `overloaded`, `storage-unavailable` | `maxInFlight` requests in progress, or the writer failed | retries after `Retry-After` |

A request is accepted or rejected whole, never partly, so the player and the collector always agree on what was stored. **Later minor versions** (`openplayer.analytics/1.1`, `openplayer.logs/1.2`, …) may carry members and enum values this collector does not know (§S20: minor versions are additive): for them `additionalProperties` and `enum` violations are ignored; other violations still reject. Major versions other than 1 are rejected.

## De-duplication

Rows are identified by `event_id` (events), `batch_id` (one batch row per batch, so the drop counters are counted once per `batch_id`, §S10.2), the SHA-256 of the device ID and the canonical (RFC 8785) record (log records, which have no ID; the same record sent in a batch or as an NDJSON line is one record), `report_id` (crash reports) and `bundle_id` (diagnostics bundles). Each instance remembers between `dedupeCapacity` and twice that many IDs; an ID is reserved before the write and released when the write fails, so a resend after a `503` is stored. Across instances and restarts the ClickHouse tables (`ReplacingMergeTree`, sorting key ending with the ID) remove duplicates at merge time: query with `FINAL`, or aggregate on the ID, for exact counts. A resent diagnostics bundle gets the same ticket: `OP-` + the first 10 characters of base32(SHA-256(`"openplayer-ticket:"` + `bundle_id`)).

## Client addresses

Payloads never carry IP addresses (`privacy.sendIp: false`). The collector stores the connection's address truncated to IPv4 /24 or IPv6 /48 (IPv4-mapped IPv6 counts as IPv4) in `client_ip`, or nothing with `ip: drop` (§S17.5). Behind a load balancer, list it in `trustedProxies`: `X-Forwarded-For` is then read from the right, skipping trusted addresses. There is no geo lookup yet (§S17.5 truncates after it); logs show the truncated address too.

## Writers

`writer.type: ndjson` appends one JSON row per line to `<dir>/<table>-YYYY-MM-DD.ndjson` (UTC day), one write per request and table; `fsync: true` makes every write durable across power loss. The rows are those of the ClickHouse tables, so the files can be loaded later with `INSERT INTO openplayer.<table> FORMAT JSONEachRow`.

`writer.type: clickhouse` sends one `INSERT INTO <database>.<table> FORMAT JSONEachRow` per table and request over HTTP, with `async_insert=1`, `wait_for_async_insert=1` (ClickHouse batches small inserts and answers once they are written), `date_time_input_format=best_effort` (ISO 8601 timestamps) and `input_format_skip_unknown_fields=0`, plus `settings` from the configuration. The user goes in `X-ClickHouse-User`, the password (`OP_COLLECTOR_CLICKHOUSE_PASSWORD` only) in `X-ClickHouse-Key`. An insert that fails makes the request `503`; rows of the same request already inserted are de-duplicated by the tables.

| Table | One row per | Identity |
|---|---|---|
| `batches` | analytics or log batch: context, `dropped_events`, `dropped_critical_events` (`dropped_records` for logs) | `kind`, `batch_id` |
| `events` | analytics event: envelope columns, context columns (`tenant_id`, `app_id`, `platform`, `device_id`, `user_id`, …), `content`, `playback`, `data` and `experiments` as JSON text | `event_id` |
| `logs` | log record | `record_hash` |
| `crashes` | crash report, the whole report as JSON text | `report_id` |
| `diagnostics_bundles` | diagnostics bundle with its `ticket_id` | `bundle_id` |

Retention: the DDL deletes rows 13 months after `received_at` (§S17.5: raw events 13 months, logs at least a year where the DPDP Rules require it); adjust per deployment.

## Configuration

YAML (`-config <file>` or `OP_COLLECTOR_CONFIG`), then the environment, which wins.

| YAML | Environment | Default | Meaning |
|---|---|---|---|
| `listen` | `OP_COLLECTOR_LISTEN` | `:8080` | listener |
| `shutdownDelay`, `shutdownTimeout` | `OP_COLLECTOR_SHUTDOWN_DELAY`, `…_SHUTDOWN_TIMEOUT` | `0s`, `15s` | graceful shutdown |
| `maxBodyBytes` | `OP_COLLECTOR_MAX_BODY_BYTES` | `1048576` | body as sent |
| `maxDecodedBytes` | `OP_COLLECTOR_MAX_DECODED_BYTES` | `8388608` | body after gzip |
| `maxRecords` | `OP_COLLECTOR_MAX_RECORDS` | `10000` | events or log records per request |
| `maxInFlight` | `OP_COLLECTOR_MAX_IN_FLIGHT` | `256` | concurrent ingest requests (more: `503`) |
| `rateLimit.requestsPerSecond`, `rateLimit.burst` | — | `0` (off) | token bucket over all requests (more: `429`) |
| `retryAfter` | `OP_COLLECTOR_RETRY_AFTER` | `10s` | `Retry-After` of `429` and `503` |
| `dedupeCapacity` | — | `500000` | IDs per generation (two generations) |
| `ip` | `OP_COLLECTOR_IP` | `truncate` | `truncate` or `drop` |
| `trustedProxies` | `OP_COLLECTOR_TRUSTED_PROXIES` | (none) | addresses/CIDRs whose `X-Forwarded-For` is believed |
| `tenants` | `OP_COLLECTOR_TENANTS` | (any) | accepted `context.app.tenant_id` values |
| `writer.type` | `OP_COLLECTOR_WRITER` | `ndjson` | `ndjson` or `clickhouse` |
| `writer.ndjson.dir`, `writer.ndjson.fsync` | `OP_COLLECTOR_NDJSON_DIR` | `data`, `false` | |
| `writer.clickhouse.url` | `OP_COLLECTOR_CLICKHOUSE_URL` | — | `http(s)://host:8123` |
| `writer.clickhouse.database`, `.user` | `OP_COLLECTOR_CLICKHOUSE_DATABASE`, `…_USER` | `openplayer`, `default` | |
| — | `OP_COLLECTOR_CLICKHOUSE_PASSWORD` | (none) | |
| `writer.clickhouse.timeout`, `.settings` | — | `10s`, `{}` | per-insert timeout, extra query settings |
| `cors.allowOrigins`, `cors.maxAge` | `OP_COLLECTOR_CORS_ALLOW_ORIGINS` | `["*"]`, `600` | |
| `log.level`, `log.format` | `OP_COLLECTOR_LOG_LEVEL`, `OP_COLLECTOR_LOG_FORMAT` | `info`, `json` | |

## Example

```sh
curl -X POST -H 'Content-Type: application/json' \
     --data-binary @schemas/examples/analytics-batch/s10-2-pause.json http://127.0.0.1:8081/v1/events
# {"accepted":1,"duplicates":0}      — the same request again: {"accepted":0,"duplicates":1}
gzip -c schemas/examples/log-batch/remote-errors.json | curl -X POST -H 'Content-Type: application/json' \
     -H 'Content-Encoding: gzip' --data-binary @- http://127.0.0.1:8081/v1/logs
curl -X POST -H 'Content-Type: application/json' \
     --data-binary @schemas/examples/diagnostics-bundle/logs-upload-command.json http://127.0.0.1:8081/v1/logs
# {"ticketId":"OP-WHTBWHBSFK"}
```

## Not in G1

Protobuf and OTLP ingest; a Kafka-compatible log in front of ClickHouse; geo lookup before truncation; enrichment joins (groups, plan, region, LCO); DSAR export and delete (§S17.5); checking sink credentials; per-client rate limits; OpenTelemetry metrics; per-profile retention.
