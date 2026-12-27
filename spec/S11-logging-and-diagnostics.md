---
id: "S11-logging-and-diagnostics"
title: "S11. Logging and diagnostics"
sidebar_label: "S11. Logging and diagnostics"
sidebar_position: 11
slug: "/s11-logging-and-diagnostics"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S11. Logging and diagnostics") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S11. Logging and diagnostics

- **Record:** `{ "ts", "mono_ms", "level", "cat", "msg", "data", "session_id", "seq" }`; levels `trace|debug|info|warn|error|fatal`; categories `config|net|manifest|abr|buffer|engine|drm|overlay|command|ads|analytics|ui|a11y|policy|livetv|offline|platform|plugin`.
- **Local:** ring buffer (`logging.ringBufferSize`, default 2000, ≤ 512 KB) + platform console when `logging.console` (browser console; Logcat tag `OpenPlayer`; `os.Logger` subsystem `dev.openplayer`; stderr/journald; Roku debug console (port 8085); HarmonyOS `hilog`).
- **Redaction:** keys and URL query parameters matching `logging.redact` (case-insensitive) become `[redacted]`; DRM challenges/licenses are logged only as size + SHA-256.
- **Remote:** a sink like analytics (batch, gzip, retry, small persistent queue of 500 records) at `logging.remote.url`, threshold `logging.remote.level`, NDJSON or OTLP logs.
- **On demand:** `logs.upload` command or `diagnostics.uploadLogs()` posts the ring buffer + a diagnostics snapshot (versions, config hash, capabilities, current stats, last 20 errors) and returns a ticket ID shown to support.
- **Remote log level:** `diagnostics.set {logLevel, durationMin, sessionIds?}` raises verbosity for a limited time, then reverts.
- **Stats overlay** ("stats for nerds"): engine, format, variant (resolution/bitrate/codec/fps), buffer, bandwidth, dropped frames, latency, key system/robustness/HDCP, CDN host, short session ID. Toggled by API, by `diagnostics.set {statsOverlay: true}`, or by a configurable hidden key sequence on TVs.
- **Crashes:** web `error`/`unhandledrejection` filtered to OpenPlayer frames; Android chained `UncaughtExceptionHandler` + `ApplicationExitInfo` (native crashes, ANRs) on API 30+; Apple MetricKit `MXCrashDiagnostic`/`MXHangDiagnostic`; C++ Crashpad minidumps (Linux/Windows); HarmonyOS `hiAppEvent` crash events; Roku: last-session error only. Reports include the last 200 log records and go to `logging.crash.url`.

- **Logger details:** one level threshold applies to the ring buffer and the console; `setLogLevel` overrides `logging.level` for the player's lifetime; the 512 KiB limit uses the JSON length as the size estimate; redaction covers object member names and `name=value` pairs inside any string; binary values are logged as `{size, sha256}`; `seq` is per process.
- **Wire formats** (`schemas/diagnostics/`): log records (`log-record`; optional `player_id`; `seq` is per process), log batches (`{schema: "openplayer.logs/1.0", batch_id, sent_at, dropped_records, context, records}`; NDJSON lines carry `context`), crash reports (`openplayer.crash/1.0`; a fatal crash is reported at the next start) and diagnostics bundles (`openplayer.diagnostics/1.0`, including the dead-letter store of [§S10.7](S10-analytics.md#s107-transport-normative) rule 3). A bundle is POSTed to `logging.remote.url`, which answers `{"ticketId": "…"}`; without that URL, `uploadLogs()` rejects with `9002` and `logs.upload` is acked `failed`. The ack carries `details.ticketId`. The collector derives the ticket ID from `bundle_id`, so a resent bundle gets the same ticket.
