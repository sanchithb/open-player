---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0007: Event-sourced analytics"
sidebar_label: "0007 Event-sourced analytics"
---

# ADR 0007: Event-sourced analytics

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

The project owner requires logs sent to any URL: play, pause, forward, backward, pause duration and play duration, per individual and per group, plus QoE, ads, compliance proofs and unconventional signals, delivered reliably to any number of configured sinks (goal 4, [§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)). Devices go offline, apps are killed and TVs are switched off mid-session; consent and children's privacy rules differ by country; and every platform must report the same numbers for the same session. What does the client send, how does it get there, and where is it analysed?

## Decision Drivers

- Owner requirement: analytics and logs to configurable URLs; per-individual and per-group analytics.
- Identical metrics on every platform, so a dashboard never depends on the device type.
- Reliable delivery despite offline periods and killed apps; no double counting.
- Privacy: consent gating, data minimisation, kids mode, VPPA ([§S17](../../spec/S17-privacy.md)).
- Compliance evidence (overlay proofs, command logs) must reach the operator even without analytics consent.
- Group analytics over millions of sessions need columnar aggregation.

## Considered Options

1. **Event-sourced analytics with a versioned schema**, multiple sinks, a persistent offline queue, sampling and privacy controls; reference backend on ClickHouse and Grafana.
2. **Embed third-party analytics SDKs** (Mux Data, Conviva, NPAW and others) as the analytics layer.
3. **Client-side aggregation**: packages compute session metrics and send summaries only.
4. The same client model with a **different reference store** (Elasticsearch/OpenSearch, PostgreSQL/TimescaleDB, a cloud warehouse).

## Decision Outcome

Chosen option: **1**, because events are the only representation from which every metric (per user, per group, per title, per device) can be recomputed and audited, and because one schema and one transport make the numbers identical across platforms.

- **Model** ([§S10.1](../../spec/S10-analytics.md#s101-model)): every observation is an immutable event (envelope plus event-specific `data`); packages compute nothing that cannot be recomputed server-side, except the convenience summaries in `heartbeat` and `session_end`, which are defined normatively.
- **Schema and formats** ([§S10.2](../../spec/S10-analytics.md#s102-batch-format-json-sink), [§S10.3](../../spec/S10-analytics.md#s103-event-catalogue)): versioned batches (`openplayer.analytics/1.0`), snake_case fields, plus NDJSON, protobuf, OTLP and CMCD v2 event mode; vendor adapters map events to third-party tools ([§S10.12](../../spec/S10-analytics.md#s1012-adapters)).
- **Metrics** ([§S10.4](../../spec/S10-analytics.md#s104-metric-definitions-normative)): normative definitions of play, pause, forward and backward logs, pause and play duration, startup time, rebuffering, OP-QoE and the rest, all measured on the monotonic clock; heartbeats carry deltas so durations survive a lost `session_end` ([§S10.5](../../spec/S10-analytics.md#s105-heartbeat)).
- **Transport** ([§S10.7](../../spec/S10-analytics.md#s107-transport-normative)): independent sinks with their own queue, filter, sampling and retry; sinks declare a purpose, so compliance evidence goes only to compliance sinks; persistent queues; retries with backoff; `seq` per session and de-duplication by `event_id` on the server.
- **Privacy** ([§S10.10](../../spec/S10-analytics.md#s1010-consent-gating), [§S17](../../spec/S17-privacy.md)): consent applies at capture, persistence and replay; kids mode and the `aggregate` privacy mode send no per-user events.
- **Backend reference**: a collector that validates, de-duplicates, truncates IPs and enriches (BE-3), feeding ClickHouse with materialised views and Grafana dashboards (BE-5).

### Consequences

- Good, because any metric, including new ones, can be computed later from stored events, and per-individual and group analytics are filters and aggregations over the same data ([§S10.6](../../spec/S10-analytics.md#s106-sessions-identity-and-groups)).
- Good, because any number of sinks (first-party collector, compliance store, OpenTelemetry, vendor adapters) receive the same events.
- Good, because the unconventional analytics catalogue ([§S10.11](../../spec/S10-analytics.md#s1011-unconventional-analytics-catalogue)) needs no new client code for most signals.
- Bad, because event volume is higher than with summaries; sampling of high-volume events and sessions ([§S10.9](../../spec/S10-analytics.md#s109-sampling)) and batching keep it bounded.
- Bad, because every platform needs a persistent queue implementation (IndexedDB, Room/SQLite, files, Roku registry for critical events only, HarmonyOS preferences/RDB).
- Bad, because the schema is a public contract: it may only grow, and removals wait for a 2.0 after 12 months of dual-writing ([§S20](../../spec/S20-versioning.md)).
- Bad, because operators run a collector and ClickHouse, or point the sinks at their own systems.

### Confirmation

- Analytics vectors compare normalised batches (IDs, timestamps and monotonic times replaced by placeholders) with expected outputs ([§S19.1](../../spec/S19-conformance-suite.md#s191-layout-and-vector-format)).
- WEB-4 acceptance: the queue survives reloads, with no events lost across 100 forced reloads; each track's P4 runs the analytics vectors.
- The collector validates every batch against `schemas/analytics/` and de-duplicates by `event_id` (BE-3); BE-9 load tests target 200 k events/s per collector cluster.

## Pros and Cons of the Options

### Event-sourced analytics (chosen)

- Good, because it is complete, recomputable, auditable and vendor-neutral.
- Bad, because it moves more data and needs a backend.

### Third-party analytics SDKs as the analytics layer

- Good, because dashboards come ready-made.
- Bad, because each vendor defines metrics and supports platforms differently, compliance evidence has no place there, and operators lose control of the data; vendors are supported as adapters instead.

### Client-side aggregation only

- Good, because traffic is small.
- Bad, because metrics can never be recomputed or corrected, killed sessions lose their summary, and per-user or per-group questions not foreseen in the client cannot be answered.

### Another reference store

- Good, because some operators already run Elasticsearch or a cloud warehouse.
- Bad, because the group aggregations of BE-5 need a columnar store; ClickHouse is open source and self-hostable, which also serves data-residency rules ([§S17.5](../../spec/S17-privacy.md#s175-minimisation-retention-and-rights)). Sinks are plain URLs, so operators can still use any store.

## More Information

- Specification: [§S10 Analytics](../../spec/S10-analytics.md), [§S11 Logging and diagnostics](../../spec/S11-logging-and-diagnostics.md), [§S17 Privacy](../../spec/S17-privacy.md).
- Plan: [§8 Runtime flows](../../spec/plan-context.md#8-runtime-flows) (F5 analytics); BE-3 `collector`, BE-5 `analytics` and BE-9 in Part IV of `plan.md`.
- Related: [ADR 0005](0005-signed-layered-json-configuration.md), [ADR 0006](0006-one-overlay-protocol.md), [ADR 0008](0008-reference-backend-go.md).
