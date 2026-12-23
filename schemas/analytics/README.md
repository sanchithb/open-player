# schemas/analytics/

Machine-readable form of plan.md §S10 (analytics): the event catalogue, the batch and event formats, and the protobuf encoding.

| File | Schema (`$id`) | Content |
|---|---|---|
| [`analytics-batch.schema.json`](analytics-batch.schema.json) | `https://openplayer.dev/schemas/analytics-batch/v1.json` | `AnalyticsBatch` (JSON sink format, §S10.2); its `$defs` hold the envelope, the context and one `<Event>Data` type per event |
| [`analytics-event.schema.json`](analytics-event.schema.json) | `…/analytics-event/v1.json` | `AnalyticsExpandedEvent`: one NDJSON line |
| [`analytics-event-catalogue.schema.json`](analytics-event-catalogue.schema.json) | `…/analytics-event-catalogue/v1.json` | `AnalyticsEventCatalogue` |
| [`event-catalogue.json`](event-catalogue.json) | data | every event: group, classes, consent, critical, sampleable, data type |
| [`v1/events.proto`](v1/events.proto), [`buf.yaml`](buf.yaml) | protobuf `openplayer.analytics.v1` | binary sink format |
| [`check-analytics.mjs`](check-analytics.mjs) | — | consistency checks (below) |

## Formats

| `format` | Body | Notes |
|---|---|---|
| `json` | one `AnalyticsBatch` | `Content-Type: application/json` |
| `ndjson` | one `AnalyticsExpandedEvent` per line | `application/x-ndjson`. Each line is an event plus its batch members (`schema`, `batch_id`, `sent_at`, `dropped_events`, `dropped_critical_events`, `context`). The drop counters repeat on every line of a request; collectors count them once per `batch_id`. |
| `protobuf` | one `openplayer.analytics.v1.Batch` | `application/x-protobuf`; mapping below |
| `otlp-http` | OTLP logs | mapping below |

Every request carries the sink's headers plus `X-OpenPlayer-Schema` (the `schema` value) and `X-OpenPlayer-Batch` (`batch_id`), and `Content-Encoding: gzip` when the sink compresses (§S10.7 rule 1).

**Protobuf.** Field names equal the JSON names. `Batch.sent_at` and `Event.ts` are epoch milliseconds (§S1 binary rule); JSON nulls are unset fields (`optional` scalars, unset messages); enum values are strings. The five high-volume events have typed payloads: `heartbeat`, `timeupdate`, `volume_change`, `abr_decision` and `download_progress` (size and exact integers matter there). Every other event carries its JSON `data` object in `google.protobuf.Struct data`. That keeps one source of truth, the JSON Schema, for the long tail, which can be validated after conversion. Collectors accept `data` for typed events too (older producers). Every message keeps a reserved number block for future fields, and numbers are never reused (`buf breaking` with `WIRE_JSON`).

**OTLP.** One LogRecord per event: `time_unix_nano` = `ts`, `observed_time_unix_nano` = `sent_at`, attribute `event.name` = `event`. Every other envelope and `data` member becomes an attribute named by its JSON path with `.` separators (`event_id`, `session_id`, `content.channel_id`, `playback.position_s`, `data.reason`); arrays become array values; nulls are omitted. The batch `context` becomes resource attributes with the same naming (`device.platform`, `app.id`, `sdk.version`, `user.groups`, `consent.analytics`, `experiments.abr-v2`), plus `service.name` = `app.id` and `service.version` = `app.version`. `severity_text`/`severity_number`: for `error` events FATAL/21, ERROR/17 or WARN/13 for severity fatal, recoverable or warning; INFO/9 otherwise.

## Envelope and context rules

- `event_id` (UUIDv7) and `seq` are assigned once at capture, so an event has the same values in every sink. `seq` starts at 1 with `session_start` and counts per session; events outside a session (`session_id: null`, e.g. `player_init`, `capability_report`) count per player. A sink sees gaps where routing, sampling or consent removed events. The server orders by (`session_id`, `seq`) and de-duplicates by `event_id` (§S10.7 rule 5).
- `ts` is the device wall clock, uncorrected; server time ≈ `ts + clock_offset_ms` (§S10.8). `mono_ms` is only comparable within one `player_id`. Every wall-clock value inside `data` (e.g. `shown_at`) uses the same device clock.
- `content` and `playback` are `null` exactly when `session_id` is `null`. `previous_session_id` is present on every event of a session started by `zap`, `pause-timeout` or `rotation`.
- In the envelope and context every member is always written, with `null` for unknown values. In `data`, members documented as "present when …" are omitted when they do not apply; `null` appears only where a member's description allows it.
- `content` also carries `Source.metadata` entries as extra members (snake_case keys, scalar values); keys equal to a built-in member are ignored.
- **One context per batch.** Every event of a batch was captured under the same context. A change of identity, consent, experiment assignment (session-unit experiments change with each session) or network type starts a new batch.
- `context.device.id` is the analytics ID (random per install, session-scoped in kids mode) for sinks of purpose analytics, advertising and diagnostics, and the security device ID (§S16.4) for compliance sinks (§S17.2).
- `context.user` is absent: in batches of events captured only through `analytics.consent.necessaryEvents`; in compliance batches, where compliance-class events carry `subscriber_id_hash` in `data` instead; and in kids mode.

## Event classes and routing (§S10.7 rule 0)

| Classes | Events |
|---|---|
| `compliance` | `overlay_displayed`, `overlay_hidden`, `overlay_ack`, `overlay_tamper`, `command_received`, `command_rejected`, `command_executed`, `rating_card_shown`, `parental_block`, `parental_unlock`, `concurrency_denied`, `device_blocked` |
| `advertising`, `analytics` | every `ad_*` event (`ad_request`, `ad_break_start`, `ad_start`, `ad_quartile`, `ad_click`, `ad_skip`, `ad_complete`, `ad_error`, `ad_break_end`, `ad_viewability`, `ad_loudness_adjusted`) and `pause_ad_shown` |
| `diagnostics`, `analytics` | `error`, `capability_report` |
| `diagnostics` | `memory_warning`, `thermal_warning`, `decoder_reset`, `abr_decision`, `drm_session_rebuilt` |
| `analytics` | every other event |

A sink receives an event only when the sink's `purpose` is one of the event's classes **and** its `events` patterns match the event name. Compliance-class events therefore reach only compliance sinks, whatever a general sink's patterns say. Each sink has its own queue, sampling and retry state (rule 6).

**Critical events:** `error`, `session_end` and every compliance-class event (catalogue `critical: true`). They are flushed immediately, never event-sampled, kept under `queue.maxCriticalEvents`, and a critical sink keeps a rejected batch in its dead-letter store (§S10.7 rules 2–4). **Sampleable events:** only `timeupdate` (off by default), `volume_change`, `abr_decision` and `download_progress` (§S10.9). Session sampling is all-or-nothing per session.

## Consent (§S10.10)

1. Each class maps to a consent category: `analytics` → analytics, `advertising` → advertising, `diagnostics` → diagnostics, `compliance` → necessary (catalogue `consentByClass`).
2. **Capture.** An event is captured for a sink only when the sink's category is granted, or when the event is listed in `analytics.consent.necessaryEvents`. Events captured only through `necessaryEvents` carry no `context.user`, no subscriber or household IDs and no advertising IDs. An `error` event is captured that way only when its severity is `fatal` ("fatal errors", §S10.10). Compliance-class events keep the security device ID and `subscriber_id_hash`, and go only to compliance sinks.
3. Consent is applied before capture, before persistence and before every replay from the queue.
4. **Withdrawal** deletes the queued events of the sinks in that category at once, offline ones included; they are never replayed.
5. **Account change** (`analytics.setUser()` with another ID, or a new host context) flushes the queue under the old identity first, then starts new batches.

## Naming

Event names and every member are snake_case (§S1); durations are integer milliseconds with suffix `_ms`; media times and latencies are seconds with suffix `_s`; bitrates `_kbps`; enum values kebab-case. Data type names are `<EventName>Data` in PascalCase (`session_end` → `SessionEndData`).

## Adding an event

1. Add it to plan.md §S10.3 (or the section that defines it) with its `data`.
2. Add the catalogue entry to `event-catalogue.json`: `group`, `classes` (rule 0 above), `consentByClass`, `critical`, `sampleable`, `dataType`, `spec`, `since` (the spec minor that introduces it), `description`.
3. In `analytics-batch.schema.json`: append the name to `AnalyticsEvent.properties.event.enum` (catalogue order), add `$defs/<EventName>Data` (`title`, `additionalProperties: false`, a description on every member) and add its `if`/`then` entry to the `allOf` of `AnalyticsEvent`; add the same entry, with the absolute `$ref`, to the `allOf` of `analytics-event.schema.json`. (`data` stays a raw JSON object in generated code; the `if`/`then` entries only validate it, as in the codegen fixtures.)
4. If it is a high-volume event, add a typed payload message to `v1/events.proto`, using a number from the reserved block of `Event`.
5. Add it to an example batch under `schemas/examples/analytics-batch/`.
6. Run the checks. Events, members and enum values are never renamed or removed within `openplayer.analytics/1.x` (§S20).

## Checks

```sh
node schemas/analytics/check-analytics.mjs    # catalogue ↔ schemas ↔ events.proto ↔ plan.md
node tools/schema-tools/src/validate.mjs      # JSON Schema validation of every file and example
cd schemas/analytics && buf lint && buf build # protobuf
```

`check-analytics.mjs` (plain Node, no dependencies) fails when: an event of the §S10.3 table is missing or in another group; an event outside the table is not named by plan.md; classes break rule 0 (the compliance list is read from §S10.7); `consentByClass` breaks §S10.10 rule 1; `critical` or `sampleable` disagree with §S10.7 and §S10.9; the event enum, the data rules or the `<EventName>Data` types disagree with the catalogue; the expanded event no longer mirrors the envelope; or a message of `events.proto` differs from its JSON type (field names, `optional` against nullability, typed payloads).
