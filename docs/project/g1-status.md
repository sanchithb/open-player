# G1 status (2026-12-27)

Phase G1 ("Spec 1.0-beta and reference implementation", plan.md Part IV) as built in this repository so far. G0 is summarised in [g0-status.md](g0-status.md).

## Tasks

| Task | Status | Where |
|---|---|---|
| G1.1 WEB-1: core player facade, browser services, Shaka and native-video engines | done: DASH, HLS (fMP4 and TS) and progressive MP4 play in Chromium, Firefox and WebKit | `packages/js/core`, `packages/js/web`, `packages/js/engine-shaka`, `packages/js/engine-native` |
| G1.1 WEB-2: DRM | done for ClearKey (`cenc` and `cbcs`) and HLS AES-128 in all three browsers: the §S6.4 licence pipeline (templates, filters, retries, token refresh, failover), key-system selection with EME probes, security and HDCP caps, the concurrency heartbeat; Shaka's licence, certificate and key requests go through the pipeline, the native engine runs EME itself. FairPlay, PlayReady and Widevine are written but need lab runs | `packages/js/core/src/drm`, `packages/js/web/src/drm`, `packages/js/engine-shaka/src/drm.ts`, `packages/js/engine-native/src/eme.ts` |
| G1.1 WEB-3: overlays and commands in the page | done: the overlay model, validation and scheduler (§S7.3–S7.7); OSD, fingerprints, tickers, marquees, sprites, images, QR codes, rating cards, forced messages and emergency banners drawn in a closed shadow root with motion, tamper detection and the §S7.15 surface rules; proof-of-display records; in-band overlays from DASH `emsg` and EventStream, HLS date ranges and ID3 (through Shaka and the native engine); the §S12 command channel (WebSocket, SSE and polling, signatures and keysets, replay protection, acks, inbox, device blocking) | `packages/js/core/src/overlay`, `packages/js/core/src/commands`, `packages/js/web/src/overlay` |
| G1.2 ANDROID-1 | done on an emulator: the Kotlin port of the player facade (its harness messages match the TypeScript reference's), the Media3 engine (`:engine-media3`, Robolectric tests) and the Android conformance agent app (`:conformance-agent-android`), which passes every applicable vector on an Android 16 (API 36, x86_64) emulator. Real phones and Android TV devices wait for the device lab (G0.11) | `packages/android`, `conformance/scripts/e2e-android.mjs` |
| G1.2 APPLE-1 | partly done: the Swift port of the player core (`OpenPlayerCore`) and the Swift reference agent, which passes the same 67 vectors as the JVM agent with matching harness messages, on Windows (Swift 6.4.4) and on macOS (CI); the AVPlayer engine (`OpenPlayerAVFoundation`) and the macOS agent compile on macOS (CI) but have not played real media yet | `packages/apple`, `conformance/scripts/e2e-swift.mjs` |
| G1.3 DRM vendor presets | not started (needs the sandbox accounts of G0.14) | [issues/g0.14-drm-and-store-accounts.md](issues/g0.14-drm-and-store-accounts.md) |
| G1.4 BE-7 test streams | partly done: synthetic, licence-free streams (DASH, HLS fMP4 and TS, progressive, ClearKey `cenc` and `cbcs` from the tool's own Common Encryption packager, HLS AES-128, thumbnails, in-band overlay events) and a local media server with fault injection, request log, ClearKey licence and key fixtures | `tools/test-streams` |
| G1.4 BE-1, BE-3 | minimal versions done: `config-svc` serves signed configurations per tenant, platform and app version (admin API, append-only audit log, ETags); `collector` takes analytics batches, logs and crash reports (schema validation, de-duplication, IP truncation, NDJSON and ClickHouse writers); `op-cli` signs and verifies configurations, commands and keysets; the shared Go module `go/` holds JCS, JOSE and the signature profiles. Signatures made in Go verify in the TypeScript player and the reverse | `services/`, `go/`, `tools/op-cli` |
| G1.5 Spec 1.0-beta freeze | not started; the specification decisions taken so far are plan.md Appendix C rows C24–C36 | `plan.md` |

## Conformance

206 vectors. A vector is `not-applicable` when the agent lacks a capability its matrix marks optional (§S19.1).

| Agent | Passed | Failed | Not applicable | Notes |
|---|---|---|---|---|
| Node reference agent (`conformance/agents/stub-node`) | 155 | 0 | 51 | scripted engine only: real-playback and drawing (DOM host, tamper) vectors do not apply |
| JVM reference agent (Kotlin facade) | 67 | 0 | 139 | the Kotlin port has no WEB-3 overlay and command modules yet; harness messages match the Node agent's apart from `device.platform` and licence-retry timing jitter |
| Swift reference agent (Swift core), Windows, Swift 6.4.4 | 67 | 0 | 139 | the same vectors as the JVM agent, with matching harness messages |
| Android agent (Media3), emulator: Android 16, API 36, x86_64 | 88 | 0 | 118 | the web-only vectors (engine choice, native HLS, Shaka) and the overlay and command vectors do not apply. Run the emulator with hardware rendering (`-gpu host`) on an otherwise idle computer: a busy or software-rendered emulator plays slower than real time, and 5–6 timing vectors then fail |
| Web agent, Chromium 161 | 206 | 0 | 0 | |
| Web agent, Firefox 162 | 205 | 0 | 1 | no native HLS |
| Web agent, WebKit 27 (Playwright, Windows) | 169 | 0 | 37 | Playwright's WebKit on Windows has no MediaSource, no EME and no native HLS; on Linux (CI) it plays DASH and HLS |

Run them with `task conformance:e2e`, `task android:e2e:jvm`, `task apple:e2e` (needs a Swift toolchain), `task android:e2e:android` (needs an emulator or a device on `adb`) and `task conformance:e2e:web`; `conformance/README.md` in the repository explains each run.

Exit criteria of G1 (plan.md Part IV): at least 300 vectors (206 now); WEB passes all of them (met for the current set); ANDROID and APPLE pass the P1 vectors (Android: met on an emulator; Apple: the Swift core passes the shared vectors, the AVPlayer engine compiles but has not played media yet); `spec-1.0-beta` tagged (not yet).

## Specification decisions taken in G1

| Row | Subject |
|---|---|
| C24 | Synthetic test streams, `local:` catalogue URLs, fault injection, the ClearKey licence fixture |
| C25 | WEB-1: engine contract details, format detection, track selection, auto-retry and muted autoplay, logger and remote-config details, the `shaka:` error namespace, web device detection |
| C26 | Kotlin parity: JSON member order carries no meaning (JCS order), `format` is an annotation in packages, a rejected call carries its own session, harness rules |
| C27 | Browser agent: real-media vector rules, capability names, `$result` and `$sameAs`, track and end-of-media behaviour, retry statuses, `device.model` on desktop browsers |
| C28 | Fixes found by the browser vectors: track IDs and labels, change events, `constraint` switches, Shaka retry and start position, one media URL space per vector |
| C29 | Licence: the MIT + NO CLAUDE License 1.0 (MITNC-1.0) for all OpenPlayer work; the project is source-available ([ADR 0012](../adr/0012-licence-mitnc.md)) |
| C30 | ANDROID-1: `tracks` once after `loaded`, Kotlin specifics, `metadata` conventions per source, Media3 error precision and engine details |
| C31 | WEB-2: DRM events, `DrmBridge` additions, HLS AES-128 keys, the EME probe, licence-pipeline details, caps and key statuses, heartbeat, Shaka routing |
| C32 | Test streams are encrypted by the tool's own Common Encryption packager in `cenc` and `cbcs` (FFmpeg 8.0.1 on the CI runners wrote invalid CENC); the `encryptionScheme:<keySystem>.<scheme>` capability |
| C33 | First Android emulator run: `firstframe` only once playing and rendered, the current position before `waiting`, `identity.hash: none` means raw IDs, vectors wait for the engine's `tracks` update after a selection and for `playing` after a track switch; Media3 start bitrate, viewport cap, active video track and timeout reclassification |
| C34 | WEB-3: scheduler readings (preemption ties, waiting order, resumed instances, `pts:` windows, background), validation codes, automatic rating cards, in-band timing and de-duplication, command verification, transport roles, acks, unsupported types, `command_rejected` reasons, tamper cadence, §S7.15, the runner's command server |
| C35 | Minimal BE-1 and BE-3 and op-cli signing: the shared Go module, JWS and keyset details, config-svc tenant and version selection, collector acceptance rules, client addresses |
| C36 | APPLE-1: Swift specifics (main-actor `PlayerLoop`, JSON-backed documents, `AsyncStream` events, CryptoKit or swift-crypto), the Swift reference agent, AVPlayer engine rules and `avfoundation` error precision |

## Known gaps

- Browsers carry no configuration schema validator yet (WEB-9 compiles one): layers are merged and guarded but not schema-validated there. Kotlin and Swift lack one too.
- `security.allowedHosts` and `security.allowInsecure` are not enforced yet in the web package (WEB-7); overlay images are fetched by the browser directly.
- The diagnostics bundle of `diagnostics.uploadLogs()` and `logs.upload` (TypeScript, Kotlin and Swift alike) does not follow `schemas/diagnostics` yet (`context`, `snapshot`), so a conforming collector rejects it with 400; it is rebuilt with remote logging in WEB-4 (plan.md C35).
- `Retry-After` is not honoured through Shaka for manifest and segment requests (the DRM pipeline honours it); `streaming.abr.capToViewport` and `minSwitchIntervalSec` take effect at the next `load()` although they are `hot` (plan.md C28).
- The Shaka error-mapping rows live in `@openplayer/engine-shaka` and are not yet in `schemas/errors/platform-mappings.json` (plan.md C25).
- DRM: FairPlay, PlayReady and Widevine need lab runs; real-media vectors for HDCP caps, output restriction, key rotation and renewal need suitable streams; the Kotlin port lacks the EME-like probes, HDCP and `prefetchLicense` (plan.md C31).
- Media3 does not yet apply the buffer goals, `minSwitchIntervalSec` or `safetyFactor` (plan.md, ANDROID-1 details).
- The Android agent has run on an emulator only; real phones and Android TV devices wait for the device lab (G0.11).
- Apple: the AVPlayer engine and the macOS agent compile, but have not played real media yet; they get a capability matrix once they have run on a Mac. FairPlay is APPLE-2. Windows CI uses `windows-2022`, because the standard library of MSVC 14.52 (on `windows-latest`) requires Clang 22 and Swift 6.4.4 ships Clang 21.
- Overlays and commands: no MQTT or push transport, no keyset refresh without a restart, no emergency audio, captions are not yet moved clear of an emergency banner (WEB-5), `tuneTo.channelId` waits for WEB-8, and the Safari DataCue path is covered by unit tests only. The Kotlin and Swift ports do not have the WEB-3 modules yet.
- Backend: storage is file-based (PostgreSQL, object storage, KMS/HSM signing and Kafka come later); no geo lookup, enrichment or data-subject export and deletion yet; the ClickHouse schema has not run against a real ClickHouse.
- The web agent does not implement `input.key` and `net.profile`.
- CodeQL for Kotlin is paused until CodeQL supports Kotlin 2.5 (`docs/security/static-analysis.md`).
