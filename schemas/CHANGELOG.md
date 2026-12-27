# Schemas changelog

## 1.0.0-alpha.1 (G0, unreleased)

First set of JSON Schemas for the OpenPlayer specification 1.0 draft (plan.md Part III, Draft 1.1, including the G0 clarifications of Appendix C). Every schema has valid and invalid examples under `examples/`, and typed code is generated from them for TypeScript, Kotlin, Swift and C++ (`tools/schema-tools`).

44 schemas:

| File | Name (`$id` …/<name>/v1.json) | Root type |
|---|---|---|
| `analytics/analytics-batch.schema.json` | `analytics-batch` | `AnalyticsBatch` |
| `analytics/analytics-event-catalogue.schema.json` | `analytics-event-catalogue` | `AnalyticsEventCatalogue` |
| `analytics/analytics-event.schema.json` | `analytics-event` | `AnalyticsExpandedEvent` |
| `api/host-context.schema.json` | `host-context` | `HostContext` |
| `api/source.schema.json` | `source` | `Source` |
| `commands/command-ack-batch.schema.json` | `command-ack-batch` | `CommandAckBatch` |
| `commands/command-envelope.schema.json` | `command-envelope` | `CommandEnvelope` |
| `commands/command-payloads.schema.json` | `command-payloads` | `CommandPayloads` |
| `commands/command-poll-response.schema.json` | `command-poll-response` | `CommandPollResponse` |
| `commands/command-ws-message.schema.json` | `command-ws-message` | `CommandWsMessage` |
| `common.schema.json` | `common` | `OpenPlayerCommon` |
| `compat/compat-entry.schema.json` | `compat-entry` | `CompatEntry` |
| `config.schema.json` | `config` | `Config` |
| `conformance/capability-matrix.schema.json` | `capability-matrix` | `CapabilityMatrix` |
| `conformance/conformance-vector.schema.json` | `conformance-vector` | `ConformanceVector` |
| `conformance/harness-protocol.schema.json` | `harness-protocol` | `HarnessProtocol` |
| `conformance/streams-catalogue.schema.json` | `streams-catalogue` | `StreamsCatalogue` |
| `diagnostics/crash-report.schema.json` | `crash-report` | `CrashReport` |
| `diagnostics/diagnostics-bundle-response.schema.json` | `diagnostics-bundle-response` | `DiagnosticsBundleResponse` |
| `diagnostics/diagnostics-bundle.schema.json` | `diagnostics-bundle` | `DiagnosticsBundle` |
| `diagnostics/log-batch.schema.json` | `log-batch` | `LogBatch` |
| `diagnostics/log-record.schema.json` | `log-record` | `LogRecord` |
| `drm/drm-heartbeat-request.schema.json` | `drm-heartbeat-request` | `DrmHeartbeatRequest` |
| `drm/drm-heartbeat-response.schema.json` | `drm-heartbeat-response` | `DrmHeartbeatResponse` |
| `drm/drm-key-systems.schema.json` | `drm-key-systems` | `DrmKeySystems` |
| `drm/license-response-extension.schema.json` | `license-response-extension` | `LicenseResponseExtension` |
| `errors/error-catalogue.schema.json` | `error-catalogue` | `ErrorCatalogue` |
| `errors/error-messages.schema.json` | `error-messages` | `ErrorMessages` |
| `errors/error-object.schema.json` | `error-object` | `OpenPlayerErrorObject` |
| `errors/platform-error-mappings.schema.json` | `platform-error-mappings` | `PlatformErrorMappings` |
| `icons/icon-manifest.schema.json` | `icon-manifest` | `IconManifest` |
| `overlay/overlay-command.schema.json` | `overlay-command` | `OverlayCommand` |
| `profiles/compliance-profile.schema.json` | `compliance-profile` | `ComplianceProfile` |
| `security/keyset.schema.json` | `keyset` | `Keyset` |
| `services/channel-lineup.schema.json` | `channel-lineup` | `ChannelLineup` |
| `services/clock-response.schema.json` | `clock-response` | `ClockResponse` |
| `services/epg.schema.json` | `epg` | `EpgDocument` |
| `services/parental-pin-verify-request.schema.json` | `parental-pin-verify-request` | `ParentalPinVerifyRequest` |
| `services/parental-pin-verify-response.schema.json` | `parental-pin-verify-response` | `ParentalPinVerifyResponse` |
| `services/resume-state.schema.json` | `resume-state` | `ResumeState` |
| `timeline/heatmap.schema.json` | `heatmap` | `Heatmap` |
| `timeline/marker-sidecar.schema.json` | `marker-sidecar` | `MarkerSidecar` |
| `timeline/marker.schema.json` | `marker` | `Marker` |
| `timeline/thumbnail-map.schema.json` | `thumbnail-map` | `ThumbnailMap` |

Data files: 27 compliance profiles (`profiles/`), the DRM key-system registry (`drm/keysystems.json`), the error catalogue, English messages and platform mappings (`errors/`), the analytics event catalogue (`analytics/event-catalogue.json`), the icon manifest (`icons/icons.json`) and the design tokens (`tokens/openplayer.tokens.json`).

## Unreleased (G1)

- `streams-catalogue`: `url` also accepts `local:/<path>`, a resource on the local media server of `tools/test-streams`, which runners resolve against the server's base URL.
- `conformance-vector`: `ConformanceMatcher` gains `$sameAs` (a JSON Pointer into the saved results; the actual value must deeply equal the value there). Call arguments accept `{"$result": pointer}` (runner behaviour, §S19.1).
- `harness-protocol`: `HarnessCapability` describes the real-media capabilities `realMedia`, `format:<dash|hls|progressive>` and `engineFormat:<engine>.<format>`; `net.mock` `urlPattern` uses the portable regex subset of §S4.4; `overlay.rects` orders ids in §S1 string order (UTF-16 code units; descriptions only).
- `harness-protocol`: `HarnessCapability` describes `encryptionScheme:<keySystem>.<scheme>` (e.g. `encryptionScheme:clearkey.cbcs`; description only).
- `config`: descriptions only. `streaming.retry` states that statuses other than network errors, timeouts, 408, 429 and 5xx fail without a retry; experiment variants are taken in §S1 member order (JCS order).
- `conformance-vector` (WEB-3): steps `command` (a command pushed through the runner's per-vector command server, envelope defaults filled and signed with a test key, or `raw` text), `commandServer` (disconnect, refuse, WebSocket error, ack answers, acked and pong replies), `background` (app.lifecycle), `tamper` (overlay.tamper), `overlayInput` (overlay.input) and `surface` (overlay.surface); `waitFor.ack` (with `source` server or agent and `count`); expectations `acks` (`ConformanceAckExpectation`: match, source, count, absent, order) and `overlayHost` (a matcher for the overlay.host description); vector member `commandServer` (`ConformanceCommandServer`: keyset, refuse, acks, ackConfirm, pong). `cmd:ws`, `cmd:sse`, `cmd:poll`, `cmd:acks` and `cmd:keyset` resolve to the vector's endpoints on the command server (runner behaviour).
- `harness-protocol` (WEB-3): methods `overlay.host` (`HarnessOverlayHostResult`), `overlay.input` (`HarnessOverlayInputParams`, `HarnessOverlayInputResult`), `overlay.tamper` (`HarnessOverlayTamperParams`), `overlay.surface` (`HarnessOverlaySurfaceParams`) and `app.lifecycle` (`HarnessAppLifecycleParams`); `HarnessCapability` describes `appLifecycle`, `overlayInput`, `overlayDom`, `overlayTamper`, `overlaySurface`, `overlayScheduler`, `inbandOverlays`, `commandChannel` and `commandTransport:<websocket|sse|poll>` (optional in every capability matrix).
- `analytics-batch`: the `type` of `command_received`, `command_rejected` and `command_executed` accepts one-segment command types such as `ping` (pattern `^[a-z0-9-]+(\.[a-z0-9-]+)*$`, as `CommandType` of `command-envelope`).
