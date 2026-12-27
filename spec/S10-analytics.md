---
id: "S10-analytics"
title: "S10. Analytics"
sidebar_label: "S10. Analytics"
sidebar_position: 10
slug: "/s10-analytics"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S10. Analytics") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S10. Analytics

## S10.1 Model

Event-sourced: every observation is an immutable event (envelope + event-specific `data`). Packages compute nothing that cannot be recomputed server-side from events, except convenience summaries in `heartbeat` and `session_end`, which are defined below so every platform computes them identically.

## S10.2 Batch format (JSON sink)

```jsonc
{
  "schema": "openplayer.analytics/1.0", "batch_id": "0193d6c1-…", "sent_at": "2026-12-18T10:00:10.000Z",
  "dropped_events": 0,
  "context": {                                   // shared by every event in the batch
    "device": { "id": "…", "platform": "tizen", "os": "tizen", "os_version": "8.0", "model": "UA55DU8000",
                "manufacturer": "Samsung", "class": "mid", "screen_w": 1920, "screen_h": 1080,
                "hdr": ["hdr10", "hlg"], "network": "ethernet" },
    "app":    { "id": "com.example.tv", "version": "4.2.0", "tenant_id": "example-in", "profile": "production" },
    "sdk":    { "package": "@openplayer/tizen", "version": "1.2.0", "spec": "1.0" },
    "user":   { "id": "…", "profile_id": null, "subscriber_id": "…", "household_id": "…",
                "groups": ["plan:premium", "region:IN-KA", "lco:LCO-4411"] },
    "consent": { "analytics": true, "advertising": false, "diagnostics": true },
    "experiments": { "abr-v2": "treatment" }
  },
  "events": [{
    "event_id": "0193d6c1-…", "event": "pause", "seq": 42,
    "ts": "2026-12-18T10:00:03.120Z", "mono_ms": 812345, "clock_offset_ms": -42,
    "session_id": "0193d6a0-…", "player_id": "0193d69f-…",
    "content": { "id": "…", "type": "live", "channel_id": "ch-101", "duration_s": null, "genre": "sports", "rating": "U" },
    "playback": { "position_s": 1234.5, "state": "paused", "context": "content", "engine": "avplay",
                  "bitrate_kbps": 4500, "width": 1920, "height": 1080, "fps": 50, "video_codec": "hvc1.2.4.L123.B0",
                  "audio_codec": "mp4a.40.2", "audio_lang": "hi", "text_lang": null, "rate": 1.0, "volume": 0.8,
                  "muted": false, "fullscreen": true, "pip": false, "casting": false,
                  "live_latency_s": 6.2, "buffer_s": 22.1, "bandwidth_kbps": 23000, "cdn": "cdn1.example.com" },
    "data": { "reason": "user" }
  }]
}
```

Other formats: `ndjson` (one fully expanded event per line), `protobuf` (`schemas/analytics/v1/events.proto`), `otlp-http` (each event → an OpenTelemetry LogRecord; event name in attribute `event.name`, all fields as attributes), `cmcd-v2` (CMCD event-mode reports, [§S10.13](#s1013-cmcd-and-cmsd)), and vendor adapters ([§S10.12](#s1012-adapters)).

All events of a batch were captured under one context: a change of identity, consent, experiment assignment or network type starts a new batch. `context.device.id` is the analytics ID ([§S17.2](S17-privacy.md#s172-identifiers)) for sinks of purpose `analytics`, `advertising` and `diagnostics`, and the security device ID ([§S16.4](S16-security.md#s164-device-identity)) for `compliance` sinks; compliance batches carry no `user`, and compliance-class events carry `subscriber_id_hash` in `data`. `content.genre` comes from `Source.metadata`; `content.rating` is the `ContentRating.value` string. In `ndjson`, each line is one expanded event (the event plus `schema`, `batch_id`, `sent_at`, the drop counters and `context`; collectors count the drop counters once per `batch_id`). In `otlp-http`, attributes are named by their JSON path joined with `.`, the context becomes resource attributes, and `service.name` is `app.id`. The `protobuf` form types the five high-volume events (`heartbeat`, `timeupdate`, `volume_change`, `abr_decision`, `download_progress`) and carries every other event's `data` as `google.protobuf.Struct`; timestamps are int64 epoch milliseconds.

## S10.3 Event catalogue

| Group | Events (`data` highlights) |
|---|---|
| Session | `player_init` (engines, capabilities) · `session_start` (source type, autoplay, start position) · `manifest_loaded` (format, live, duration, variant count, request_ms, parse_ms) · `session_end` (reason `unload\|ended\|error\|pause-timeout\|app-exit\|zap\|destroy\|rotation` + summary [§S10.4](#s104-metric-definitions-normative)) |
| Play/pause | `play_requested` (intent `user\|auto\|api\|resume`) · `first_frame` (startup_ms and its waterfall: config_ms, manifest_ms, license_ms, first_segment_ms, decode_ms) · `playing` (after start, resume, seek, rebuffer) · `pause` (reason `user\|api\|app-background\|audio-focus\|ad\|system\|parental\|command`) · `resume` (**pause_duration_ms**) |
| Seeking | `seek` at seek end (**from_s, to_s, direction `forward\|backward`, distance_s**, method [§S2.1](S02-public-api.md#s21-language-neutral-idl-typescript-notation), latency_ms) · `trickplay` (rate, direction) · `rate_change` |
| Buffering | `rebuffer_start` (cause) · `rebuffer_end` (duration_ms) · `stall_recovered` (step) |
| Quality/tracks | `quality_change` (from/to bitrate, height, reason) · `audio_track_change` · `text_track_change` (language, kind, forced) · `caption_style_change` · `volume_change` (throttled 1/s) |
| Display | `fullscreen_change` · `pip_change` · `cast_start` / `cast_end` · `visibility_change` (app/page foreground/background) |
| Periodic | `heartbeat` (deltas [§S10.5](#s105-heartbeat)) · `timeupdate` (no data; position in the envelope; event-sampled and off by default, [§S10.9](#s109-sampling)) |
| DRM | `drm_keysystem_selected` (key system, robustness, security level, hdcp) · `drm_license_requested` · `drm_license_received` (latency_ms, bytes, renewal) · `drm_license_failed` (http_status, code) · `drm_key_status` (kid hash, status) · `drm_session_rebuilt` (key system, close reason, duration_ms, [§S6.6](S06-drm.md#s66-sessions-preloading-and-renewal)); `drm_keysystem_selected` once per load, `drm_license_requested` and `drm_license_received` or `drm_license_failed` once per message (not per attempt) |
| Live TV | `zap` (from/to channel, zap_ms, method `key\|number\|epg\|api\|boot\|landing`; boot/landing views are flagged so audience ratings can exclude them, [§S18.5](S18-compliance-profiles.md#s185-india--dpdp-and-audience-measurement-in-dpdp)) · `epg_open` · `startover` · `timeshift` |
| UI | `ui_interaction` (control, input `touch\|mouse\|key\|remote\|voice`) · `settings_open` · `thumbnail_scrub` (previews, committed) · `marker_clicked` · `chapter_change` · `rage_click` (≥ 3 activations of one control within 1 s with no state change) · `still_watching_prompt` (response_ms, answer) · `marker_reached` (marker id, type, time; once per pass, [§S8.3](S08-timeline-markers-and-thumbnails.md#s83-rendering-on-the-playback-bar)) |
| Ads | `ad_request` (host, latency_ms) · `ad_break_start` · `ad_start` (ad id, creative id, duration, pod position, ad system) · `ad_quartile` (q 1–4) · `ad_click` · `ad_skip` · `ad_complete` · `ad_error` (vast_code) · `ad_break_end` · `ad_viewability` (viewable, audible) · `pause_ad_shown` · `ad_loudness_adjusted` (measured and target LUFS, attenuation dB, [§S9.7](S09-ads.md#s97-loudness)) |
| Overlays/commands (compliance) | `overlay_displayed` (proof [§S7.13](S07-overlays.md#s713-proof-of-display-record)) · `overlay_hidden` · `overlay_ack` · `overlay_tamper` · `command_received` · `command_rejected` (reason; `channel` is `api`, `inband`, `license` or `command`; for API and in-band overlays `command_id` is the overlay id; signature failures report `signature-invalid`, schema failures `invalid` and type-specific failures `payload-invalid`) · `command_executed` |
| Policy | `rating_card_shown` · `parental_block` · `parental_unlock` · `concurrency_denied` · `device_blocked` |
| Offline | `download_start` · `download_progress` (sampled) · `download_complete` · `download_failed` · `offline_play` |
| Diagnostics | `error` ([§S13](S13-errors.md) fields) · `capability_report` (once per install/version) · `memory_warning` · `thermal_warning` · `decoder_reset` · `abr_decision` (sampled trace: buffer_s, throughput estimate, chosen rung, rule) |
| Custom | `custom` (via `analytics.track(name, props)`) |

Event rules (normative): a play intent while paused is `resume` (with its `intent`), not `play_requested`; `playing` carries `cause` (`start`, `resume`, `seek`, `rebuffer`, `retry`); seeks chained before playback settles merge into one `seek` event; `trickplay` is emitted once per run (rate, direction, from_s, to_s, duration_ms); `rate_change` excludes low-latency catch-up adjustments; `quality_change` fires when the switch is rendered; `zap` is emitted at the first frame, in the new session; `heartbeat` also carries `elapsed_ms`, and `auto_tuned` is true from a `boot` or `landing` zap until the first viewer input; `session_start.reason` is `load`, `zap`, `pause-timeout` or `rotation`; `session_end` totals are named `*_count` and `*_duration_ms` and include `error_count`, `fatal_error_code`, `qoe_model` and `latency_p50_s`/`latency_p95_s`/`latency_max_s`. The classes of each event ([§S10.7](#s107-transport-normative) rule 0) and the type of its `data` are in `schemas/analytics/event-catalogue.json` and `analytics-batch.schema.json`.

## S10.4 Metric definitions (normative)

All durations use the monotonic clock and state-machine intervals ([§S3](S03-playback-state-machine.md)).

| Metric | Definition |
|---|---|
| **Play log** | `play_requested` (intent) + `playing` (effective start) with position |
| **Pause log** | `pause` with position and reason |
| **Forward log** | `seek` with `direction=forward` + `trickplay` with rate > 1 |
| **Backward log** | `seek` with `direction=backward` + `trickplay` with rate < 0 |
| **Pause duration** | per pause: `resume.pause_duration_ms = mono(resume) − mono(pause)`; per session: the sum. A pause longer than `analytics.session.pauseTimeoutSec` (default 1800) ends the session (`pause-timeout`); the next play starts a new session linked by `previous_session_id`. |
| **Play duration** | `play_duration_ms` = time in state `playing` with `context=content`; `ad_play_duration_ms` likewise for ads |
| Watched ranges | merged media-time intervals actually rendered; an advance greater than `1.5 × elapsed × max(1, playbackRate)` is a discontinuity, so fast playback is not mistaken for a jump; `unique_watched_s` = total length; `completion_pct = 100 × unique_watched_s / duration` (VOD) |
| Startup time | `mono(first_frame) − mono(play intent)`; the play intent is the `play()` call or UI activation, or the `load()` call when autoplay starts playback |
| Startup waterfall | phases of `first_frame`, each the duration of one operation: config (`create()` → configuration ready, first session only), manifest (first request → tracks published), license (first licence message → licence applied), first_segment (request → last byte), decode (first data to the decoder → first frame). Phases may overlap or precede the intent and need not add up to `startup_ms`. |
| EBVS | session ends after play intent and before first frame, with no fatal error |
| VSF / VPF | fatal error before / after first frame |
| Rebuffering | count and duration of `buffering` intervals with cause `rebuffer`; ratio = `rebuffer_ms / (play_duration_ms + rebuffer_ms)` |
| Seek latency | `latency_ms = mono(seeked) − mono(seek start)`, where `seeked` is when a frame at the target can be shown — measured the same way for seeks while paused, which never enter `playing`. For seeks during playback, `resume_latency_ms = mono(playing after seek) − mono(seek start)` is reported as well. |
| Average bitrate | time-weighted over `playing` time; switches counted up/down; switches per minute |
| Dropped frames | engine counter deltas; ratio = dropped / (decoded + dropped) |
| Live latency | sampled per heartbeat: p50, p95, max |
| Zap time | `mono(first frame of new channel) − mono(zap input)` |
| Ad funnel | starts, quartile completion, completion rate, skip rate, error rate by VAST code, time to first ad frame |
| **OP-QoE v1** | `5 − 1.0·fs − 2.0·fr − 1.0·fq − 0.5·fv`, clamped to [1, 5], with `fs = clamp01((startup_s − 1)/9)`, `fr = clamp01(rebuffer_ratio/0.05 + rebuffers_per_10min/5)`, `fq = 1 − ln(avg_kbps/min_rung_kbps)/ln(max_rung_kbps/min_rung_kbps)` (0 at the top rung; `fq = 0` when the ladder has a single rung, and `fq` is clamped to [0, 1]), `fv = clamp01(switches_per_min/2)`. Weights are calibrated in BE-5 against user ratings and against ITU-T P.1203 scores from a separately licensed server-side plugin (the P.1203 reference code is licensed for non-commercial research only, so it never ships in the packages; the client logs P.1203 mode-0 inputs: per-segment bitrate, resolution, frame rate, codec, stalls, device class). The formula version is reported with the score. |
| `qoe_lin` (research/CI) | `Σ bitrate_Mbps − 4.3 · rebuffer_s − 1 · Σ \|Δ bitrate_Mbps\|` per session (the linear QoE of the MPC/Pensieve line of work, R1 #3); used by ABR regression tests ([§S19.7](S19-conformance-suite.md#s197-abr-regression-and-trace-replay)) |
| Alert defaults (BE-5) | startup p50 > 2 s; EBVS > 2 %; rebuffer ratio > 1 % (each second of startup beyond 2 s costs ≈ 5.8 % abandonment, R1 #8); live and VOD alert separately (R1 #9) |

`session_end` carries the totals: play/ad-play/pause/rebuffer durations, counts of pauses, seeks forward/backward, rebuffers, switches; startup_ms; unique_watched_s; completion_pct; avg bitrate; dropped-frame ratio; latency percentiles; QoE score; errors; ads started/completed.

## S10.5 Heartbeat

Every `heartbeatIntervalSec` (VOD 30, live 10) while a session is active, with **deltas since the previous heartbeat**: `play_ms, pause_ms, rebuffer_ms, rebuffer_count, ad_play_ms, seeks_fwd, seeks_back, bytes, avg_bitrate_kbps, dropped_frames, decoded_frames, latency_s, buffer_s, bandwidth_kbps, cdn`. The backend can therefore rebuild every duration even when `session_end` is lost (app killed, TV switched off).

## S10.6 Sessions, identity and groups

- `session_id` (UUIDv7) per `load()`; zapping starts a new session and records `previous_session_id`; live sessions rotate every `analytics.session.maxHours` (default 12, reason `rotation`).
- Device ID per [§S16.4](S16-security.md#s164-device-identity). User/subscriber/household IDs come from the host. `identity.hash`: `client` (lower-case hex `sha256(identity.salt + ":" + id)`, or `sha256(id)` when no salt is set; `identity.salt` must come from a signed layer), `server` (raw IDs over TLS to a first-party collector that hashes before storage — recommended when joining with the SMS), or `none` (raw IDs to first-party sinks only, under a documented legal basis; nothing is hashed).
- **Per-individual analytics** = filter by `user.id`, `device.id`, `subscriber_id` or `household_id`. **Group analytics** = aggregate by `user.groups` (static config + host groups) and by server-side enrichment (authoritative join of user → plan, region, LCO/MSO, cohort in the collector) — see BE-5.

## S10.7 Transport (normative)

0. **Routing.** Every event in the catalogue ([§S10.3](#s103-event-catalogue)) has one or more classes from `analytics`, `compliance`, `diagnostics`, `advertising` (the `DataPurpose` enum; the class list per event is in `schemas/analytics/`). Each sink declares one `purpose` (default `analytics`) and receives an event only when the event has that class **and** the sink's `events` patterns match it. Compliance-class events (`overlay_*`, `command_*`, `rating_card_shown`, `parental_*`, `concurrency_denied`, `device_blocked`) go only to sinks with purpose `compliance`, never to a general analytics sink, whatever its `events` patterns say.
1. `POST` to the sink URL with `Content-Type` per format, `Content-Encoding: gzip` when `compression: gzip` and the platform can compress (web `CompressionStream`, otherwise uncompressed), configured headers, `X-OpenPlayer-Schema`, `X-OpenPlayer-Batch`.
2. **Persist first.** An event is written to the sink's queue before any send is attempted; a batch leaves the queue only when the server acknowledges it (`2xx`). Flush when `maxEvents`, `maxBytes` or `intervalMs` is reached; flush immediately for critical events (`error`, `session_end`, compliance events, sinks marked `critical`) and when the app goes to the background or the page unloads. Web: on unload, use `fetch(…, {keepalive: true})` with batches small enough that all in-flight keepalive bodies stay under the browser's 64 KiB limit (so `batch.maxBytes` ≤ 60 000 is recommended); `navigator.sendBeacon` is used only for sinks without custom headers, because beacons cannot set them and report no acknowledgement. Anything not acknowledged stays queued and is resent on the next start; the server de-duplicates by `event_id` (rule 5).
3. Responses: `2xx` → remove from queue; `400` → the batch is moved out of the send queue, `8002 ANALYTICS_BATCH_REJECTED`; for non-critical sinks it is dropped, for `critical` sinks it is kept in a dead-letter store (part of the persistent queue, never resent automatically, included in `logs.upload` diagnostics bundles) so evidence is never silently lost; `401/403` → refresh the token provider once, then retry; `408/429/5xx`/network → retry after `min(maxDelay, base·2ⁿ) × U(0.8, 1.2)` (base 1 s, max 300 s), honouring `Retry-After`. Other `4xx` answers (`413` too large, `415` unsupported media type or encoding) are handled like `400`. A collector accepts or rejects a request as a whole and, for a later 1.x minor version, ignores unknown members and enum values ([§S20](S20-versioning.md)).
4. Persistent queue per sink (IndexedDB; Room/SQLite; SQLite/files; files; Roku registry for critical events only; HarmonyOS preferences/RDB), capped by `queue.maxEvents`/`maxBytes`; overflow drops the oldest **non-critical** events and reports `dropped_events` in the next batch (`8001`). Critical events have their own cap (`queue.maxCriticalEvents`, default 20 000); when only critical events remain and that cap is reached, the oldest critical events are dropped, counted in `dropped_critical_events` of the next batch, and `8001` is logged at level `error`.
5. `event_id` and `seq` are assigned at capture, so an event carries the same values in every sink. `seq` starts at 1 with `session_start` and increases monotonically within the session; events outside a session (`session_id: null`, with `content` and `playback` null) are numbered per player. Sinks see gaps where routing, sampling or consent removed events. `previous_session_id` is present on every event of a session started by `zap`, `pause-timeout` or `rotation`; `clock_offset_ms` is null until a first estimate exists. The server orders by (`session_id`, `seq`) and de-duplicates by `event_id`.
6. Sinks are independent (own queue, filter, sampling, retry state).

## S10.8 Clock synchronisation

Optional `analytics.clock.url` returning `{"now": <epochMs>}`: offset = `server_now − (t₀ + t₁)/2` (Cristian's algorithm) every 30 minutes; otherwise derived from collector `Date` headers. Every event carries `clock_offset_ms`; overlay `utc:` scheduling uses the same offset. `now` is in epoch milliseconds, and `t₁ = t₀ +` the monotonic duration of the exchange.

## S10.9 Sampling

Session sampling is decided at `session_start` from a stable hash of the session ID (all-or-nothing, so metrics stay coherent). Event sampling applies only to high-volume events (`timeupdate` off by default, `volume_change`, `abr_decision`). Compliance, error, `session_start` and `session_end` events are never sampled.

## S10.10 Consent gating

With `analytics.consent.required` and no `analytics` consent, only events listed in `analytics.consent.necessaryEvents` (default: compliance proofs and fatal errors, without user identifiers) are sent. Kids mode sends no user or advertising IDs and uses session-only random device IDs. Details in [§S17](S17-privacy.md).

Normative rules (per sink):
1. Each purpose maps to a consent category: `analytics` → `analytics`, `advertising` → `advertising`, `diagnostics` → `diagnostics`, `compliance` → `necessary` (processed to meet the operator's legal obligations, [§S18](S18-compliance-profiles.md), never consent-based).
2. **Capture.** An event is captured for a sink only if that sink's category is granted, or the event is listed in `necessaryEvents`. Events captured only through `necessaryEvents` carry no `user` object, no subscriber or household IDs and no advertising IDs. Compliance-class events keep `device_id` and the hashed subscriber ID because the operator's legal duty requires them, and they go only to compliance sinks. Through `necessaryEvents`, `error` events are captured only when their severity is `fatal`.
3. Consent is applied before capture, before persistence and before every replay from the queue, not only before sending.
4. **Withdrawal.** When a category is withdrawn, queued events of sinks in that category are deleted immediately (including those waiting offline) and are never replayed; events already acknowledged by the server are the server's responsibility (BE-3 data-subject requests).
5. An account change (`analytics.setUser()` with a different ID, or a new host context) flushes the current queue under the old identity first, then starts new batches.

## S10.11 Unconventional analytics (catalogue)

| # | Signal | How (client events → server computation) | Why it helps |
|---|---|---|---|
| 1 | Seek-intent classes | seeks + chapters: skip-intro, skip-recap, rewatch (back ≤ 60 s), scrub-explore (≥ 3 previews, no commit), ad-avoid | content editing, intro/recap buttons |
| 2 | Most-replayed heatmap | watched ranges with multiplicity → 100 bins | shown on the bar ([§S8.3](S08-timeline-markers-and-thumbnails.md#s83-rendering-on-the-playback-bar)), highlight clipping |
| 3 | Abandonment curve | position at `session_end` | find where content loses viewers |
| 4 | Attention | `visibility_change`, `still_watching_prompt`, hours of playback with no remote input | ad-billing integrity, "TV left on" detection |
| 5 | Ad annoyance | mute/volume-down ≤ 3 s after `ad_start`, abandonment during breaks | creative and pod-length tuning |
| 6 | Loud-ad detector | volume drop at ad start vs content start per creative | CALM/loudness compliance monitoring |
| 7 | Language switch moments | early audio/text switches per title | dub/subtitle quality |
| 8 | Speed profile | rate distribution per title/genre | education/news formats |
| 9 | UX friction | `rage_click`, dead clicks | UI fixes |
| 10 | Startup waterfall | `first_frame` breakdown per model/region | where startup time goes |
| 11 | DRM health | license latency p95 per server/region; key-status anomalies; HDCP failures per TV model | license-server capacity, HDMI issues |
| 12 | Ladder efficiency | time per rendition per device class; unused rungs | encoding cost savings |
| 13 | Capability census | `capability_report` | HEVC/AV1/HDR readiness of the audience |
| 14 | CDN scorecard | request timings + CMSD + ASN join | multi-CDN steering |
| 15 | Energy and carbon | play time × resolution × device-class power model × grid intensity; mobile battery drain | sustainability reporting, eco ABR mode |
| 16 | Device health | memory/thermal warnings, decoder resets per model | TV certification triage |
| 17 | Accessibility usage | CC/AD/sign-language enablement rates | regulator accessibility reports |
| 18 | Compliance coverage | % sessions meeting the configured fingerprint frequency; tamper rate | TRAI audit evidence |
| 19 | Sharing/concurrency | simultaneous sessions per account; distinct ASNs per day | password-sharing policy, piracy |
| 20 | Zapping behaviour | dwell time, surf sequences, zap-through rate, first channel after boot | EPG/LCN optimisation; return-path-data style audience measurement |
| 21 | Marker engagement | jumps to goal markers; audience spikes after live markers | sports highlights |
| 22 | Binge funnel | autoplay-next accepted/cancelled, credits skipped, episodes per sitting | retention |
| 23 | Error-to-churn | sessions ending ≤ 60 s after an error; repeat-error users | reliability ROI |
| 24 | Network/data saver | cellular share, data-saver use, MB per hour | mobile UX |
| 25 | QoE MOS | OP-QoE (and P.1203 server-side) | single quality KPI |
| 26 | Group prime-time | hourly play time per LCO/region/plan | scheduling, ad sales |
| 27 | Pause-ad inventory | count and length of pauses | pause-ad forecasting |
| 28 | Scrub accuracy | previewed vs committed position | thumbnail density tuning |
| 29 | Continuity | resume-from-saved vs restart; cross-device resume | "continue watching" quality |
| 30 | ABR flight recorder | sampled `abr_decision` traces | offline ABR research, regression detection |

## S10.12 Adapters

Plugins map OpenPlayer events to third-party SDKs or APIs: Mux Data, Conviva, NPAW (Youbora), Bitmovin Analytics, Datazoom, Nielsen DCR/DTVR, Comscore, Adobe Streaming Media Collection, GA4 Measurement Protocol, Segment/RudderStack, Kafka REST Proxy, Splunk HEC, Elasticsearch, Loki. Each adapter documents its mapping table and is tested with recorded event sequences.

## S10.13 CMCD and CMSD

When `streaming.cmcd.enabled` and the engine has `networkHooks`, segment and manifest requests carry CMCD keys (session ID = `session.id`, content ID = `content.id`, buffer length, encoded and measured bitrate, object type, requested throughput, startup flag, etc.) as the `CMCD` query parameter or the `CMCD-Request`/`CMCD-Object`/`CMCD-Status`/`CMCD-Session` headers. CMCD v2 event-mode reports go to `streaming.cmcd.eventReporting.url`. CMSD response headers are parsed into the `request` engine event and analytics. Exact key lists per CMCD version are in Appendix R5.
