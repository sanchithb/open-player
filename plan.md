# OpenPlayer — Master Plan & Technical Specification

> **Working name:** "OpenPlayer" (matches the `open-player` folder). An unrelated MIT project called *OpenPlayerJS* already exists, so name clearance is task **G0.2**; if it fails, rename with one find/replace before the first publish.
> **Document status:** Draft 1.1 · 2026-12-20 — Draft 1.0 (approved 2026-12-18) plus the G0 clarifications listed in Appendix C · Licence: MIT + NO CLAUDE License 1.0 (MITNC-1.0, `LicenseRef-MITNC-1.0`) for this document and the code, ADR 012
> **Deliverable:** this file becomes `F:\open-player\plan.md`. Implementation then proceeds phase by phase, exactly as written here.

---

## Table of contents

- **Part I — Context, scope and decisions**: 1 Context · 2 Goals, non-goals, success metrics · 3 Decisions (ADR summary) · 4 Principles
- **Part II — Architecture**: 5 System overview · 6 Package family, tiers and engine strategy · 7 Internal module model · 8 Runtime flows · 9 Repository layout and toolchains
- **Part III — Shared Specification (normative, every package MUST implement)**: S1 Conventions · S2 Public API · S3 State machine · S4 Configuration · S5 Engine adapter contract · S6 DRM · S7 Overlays: OSD, ECM/EMM fingerprinting, sprites · S8 Timeline markers and thumbnails · S9 Ads · S10 Analytics · S11 Logging and diagnostics · S12 Command channel · S13 Errors · S14 UI and theming · S15 Accessibility · S16 Security · S17 Privacy · S18 Compliance profiles · S19 Conformance suite · S20 Versioning
- **Part IV — Global phases and the backend track**: G0–G6 · BE-1…BE-9
- **Part V — Platform tracks (each with phases P1–P9)**: WEB · TIZEN · WEBOS · TVWEB · ANDROID · ANDROIDTV · APPLE · LINUX · WINDOWS · ROKU · HARMONY · XPF
- **Part VI — Delivery**: schedule, team, QA and device lab, CI/CD, release, governance, risks
- **Part VII — Research appendix**: R1 research papers · R2 commercial players · R3 open-source players · R4 regulatory matrix and open questions · R5 standards (incl. CMCD keys) · R6 references
- **Appendices**: C G0 clarifications (changes since approval) · T Requirements traceability (every requested feature → spec section → phases) · G Glossary · Verification · Execution after approval

**How to read a phase.** Every phase has: *Goal* · *Depends on* · *Package/files* · *Tasks* (numbered, each small enough for one pull request) · *Platform APIs* · *Config keys consumed* · *Events emitted* · *Pitfalls* · *Acceptance criteria (AC)* · *Definition of done (DoD)*. IDs are `TRACK-PHASE.TASK` (e.g. `WEB-3.4`). Shared behaviour is specified once in Part III and referenced as `§S7.5`; platform phases only describe how to realise it on that platform.

**Keywords.** MUST / SHOULD / MAY follow RFC 2119. "ECM-class" and "EMM-class" are defined in §S7.2.

---

# Part I — Context, scope and decisions

## 1. Context

Broadcasters, IPTV/DTH/cable operators and OTT services must put the same content on every screen — browsers, Android phones and TVs, Samsung Tizen, LG webOS, Apple devices, operator set-top boxes (STBs), Windows, Roku and more — and on every screen they need the same things: multi-DRM, operator on-screen display (OSD) messages, subscriber fingerprinting that satisfies regulators (India's TRAI Schedule III is the strictest), detailed per-user and per-group analytics, ads, and a branded UI.

Today that means stitching together a commercial player SDK per platform (each with its own API and configuration), a CAS/watermarking vendor SDK, an analytics SDK and an ad SDK. Open-source players (Shaka Player, Media3/ExoPlayer, hls.js, dash.js, Video.js) play streams very well but do not offer operator features (ECM/EMM-style fingerprinting, OSD, scroll messages, compliance evidence), and none of them spans every platform with one configuration.

**OpenPlayer** fills that gap: one specification, one JSON configuration file (in which every endpoint — license servers, log and analytics sinks, the OSD/fingerprint command channel, ad servers — is a URL), one analytics schema and one OSD/fingerprint protocol, implemented as a **native package for every platform** in that platform's own language and on that platform's strongest media engine.

**Decisions already taken with the project owner (2026-12-18):**

| Topic | Decision |
|---|---|
| Implementation language | A native package for every platform, in that platform's own language, so each integrator uses the package for their stack (TypeScript, Kotlin, Swift, C++, BrightScript, ArkTS, plus framework bindings). Consistency comes from one normative spec and one conformance suite. |
| "Open DRM" | Support all interpretations; **OpenCDM** and **ClearKey** are the priority, **OMA DRM** is supported as a legacy plugin. |
| Platforms | All: Web/JS, Android, Android TV/Google TV/Fire TV, Samsung Tizen, LG webOS, Apple (iOS, iPadOS, tvOS, macOS, visionOS), Linux desktop and Linux/RDK STBs, Windows/Xbox, Roku, other web TV OSes, HarmonyOS, and cross-platform frameworks. |
| This deliverable | A multi-phase plan with per-platform phases for every feature, documented so precisely that a developer does not have to think twice. |

## 2. Goals, non-goals and success metrics

**Goals**

1. **Same everywhere** — one config schema, one API shape, one event and analytics schema, one OSD/fingerprint protocol on every platform, proven by a shared conformance suite (§S19).
2. **Operator-grade protection** — Widevine, PlayReady, FairPlay, OpenCDM, ClearKey, OMA DRM and legacy Windows Media DRM where the platform allows; a CAS bridge for STBs; overt and covert fingerprinting; forensic-watermark hooks.
3. **Compliance as code** — TRAI DAS, India IT Rules 2021, FCC/CVAA, EU EAA/EN 301 549, Korean broadcasting rules, MovieLabs ECP and others as switchable profiles with automated tests and audit logs (§S18).
4. **Analytics to any URL** — play, pause, forward, backward, pause-duration and play-duration logs per individual and per group, QoE, ads, compliance proofs and unconventional signals, delivered reliably (offline queue) to any number of configured sinks (§S10).
5. **Total customisation** — theme tokens for colour, size, transparency, typography and motion; replaceable icons; configurable control layout; playback-bar artifacts such as a goal icon at the moment of a goal (§S14, §S8).
6. **Full ad stack** — pre-, mid- and post-roll via client-side (CSAI), server-side (SSAI) and server-guided (SGAI) insertion, plus pause ads and overlays (§S9).
7. **Best-in-class playback** — fast start, low rebuffering, low-latency live, every container and codec the device can decode, IPTV multicast on STBs.

**Non-goals (v1):** shipping proprietary CDMs or DRM porting kits; an encoder/packager product (we ship tooling around existing open-source packagers only); an OTT CMS, subscriber management system (SMS), billing or recommendations.

**Success metrics for v1.0** (measured with the reference streams and network traces of §S19):

| Metric | Target |
|---|---|
| Startup time (play intent → first frame), p50 | ≤ 1.0 s web/Android/Apple · ≤ 1.5 s smart TVs · ≤ 2.0 s 2017–2018 TVs |
| Rebuffering ratio on the reference traces | ≤ 0.5 % |
| Channel zap time, p50 | ≤ 1.0 s multicast IPTV · ≤ 1.8 s OTT live |
| Crash-free playback sessions | ≥ 99.9 % |
| Conformance vectors passing | 100 % on Tier-1 platforms · ≥ 95 % on Tier-2 |
| TRAI Schedule III fingerprint/OSD checklist (§S18.1) | 100 % on the operator STB builds |
| Default UI accessibility | WCAG 2.2 AA; FCC §79.103 caption options; EN 301 549 clause 7 |
| Web bundle (gzip) | core + UI ≤ 120 KB without engine · ≤ 320 KB with the OpenPlayer MSE engine |

## 3. Decisions (ADR summary)

Each ADR becomes a file under `docs/adr/` in phase G0.

| ADR | Decision | Why |
|---|---|---|
| 001 | **Spec-first, native packages.** A normative spec (Part III) plus JSON Schemas define behaviour; each platform gets an idiomatic implementation. | Owner's choice; integrators get idiomatic APIs; no cross-language bridge on hot paths. |
| 002 | **Four main implementations** share everything within their language: TypeScript (web, Tizen, webOS, other web TVs, Chromecast, consoles' web runtimes, Electron, Vega OS via React Native), Kotlin (Android phones, tablets, Android TV, Google TV, Fire OS, Automotive, operator STBs), Swift (iOS, iPadOS, tvOS, macOS, visionOS), C++20 with a C ABI (Linux desktop, RDK/Linux STBs, Windows/Xbox, Tizen/webOS native, HarmonyOS via NAPI, Unity/Unreal/Qt). Plus BrightScript (Roku) and ArkTS (HarmonyOS UI layer). | Covers every platform with the fewest codebases. |
| 003 | **Engine strategy:** wrap the strongest engine of each platform (Media3 on Android, AVPlayer on Apple, GStreamer on Linux, WinRT `AdaptiveMediaSource` on Windows, AVPlay/MSE on Tizen, Roku `Video` node). On web, build the **OpenPlayer MSE engine** in TypeScript, bootstrapped by a Shaka Player adapter so features ship before the engine reaches parity. | Proven by the industry (most commercial SDKs wrap Media3/AVPlayer on mobile); keeps full control where it matters most (web/TV). |
| 004 | **DRM via platform CDMs only.** No proprietary CDM is bundled. STB vendors plug theirs in through **OpenCDM** or a CAS-bridge plugin. | Licensing: Widevine/PlayReady CDMs and porting kits are licensed to device makers, not to open-source projects. |
| 005 | **Configuration** is JSON (JSON Schema 2020-12), layered, optionally fetched from a URL and **signed** (JWS, Ed25519). Every endpoint is a URL with safe macro templating; secrets never live in config (host token providers supply them). | Owner requirement; tamper resistance; one file for all platforms. |
| 006 | **One overlay protocol** for OSD, scroll/marquee, ECM-class and EMM-class fingerprints, sprites, rating cards and emergency alerts; delivered in-band (stream events) or out-of-band (command channel); JWS-signed; proof-of-display logs. | Mirrors CAS semantics in OTT and IPTV; auditability for regulators. |
| 007 | **Analytics** are event-sourced with a versioned schema, multiple sinks, persistent offline queue, sampling and privacy controls; the backend reference uses ClickHouse + Grafana. | Owner requirement (logs to URLs); group analytics need columnar aggregation. |
| 008 | **Reference backend** services in Go; admin console in TypeScript/React. | Single static binaries for operators; one web stack for the console. |
| 009 | **Design tokens** in W3C DTCG format compiled by Style Dictionary into CSS variables, Kotlin, Swift, C++ and BrightScript constants. | One theme drives every default UI. |
| 010 | **Licensing** (licence choice superseded by 012): code Apache-2.0 with DCO sign-off (no CLA); spec and docs CC-BY-4.0; no GPL/AGPL code linked into packages (LGPL only as dynamically linked system libraries such as GStreamer). | Patent grant, enterprise friendliness, TV-store compatibility. |
| 011 | **Testing** is shared: test vectors and expected outputs live once in `conformance/`; every platform has a harness, and TVs run a "conformance agent" app driven remotely. | Proves parity instead of hoping for it. |
| 012 | **Licence:** all of OpenPlayer's own work (code, schemas, specification, documentation, original icons) is under the MIT + NO CLAUDE License 1.0 (MITNC-1.0, `LicenseRef-MITNC-1.0`, copyright "OpenPlayer contributors"): MIT terms for everyone except Anthropic, PBC and its affiliates, products and automated systems. Source-available, not OSI open source. Third-party files keep their licences; DCO sign-off and the rules of 010 on third-party code stay. | Owner's choice (2026-12-24). |

## 4. Principles

1. **One contract, many implementations.** If two platforms behave differently for the same vector, it is a bug in one of them or in the spec.
2. **Native where it counts.** Decoding, decryption, rendering and accessibility use platform facilities; we never fight the platform.
3. **The server enforces, the client reports.** The client's source is public and therefore untrusted for security decisions; entitlement, concurrency, geo-rules and forensic watermarking are enforced server-side; the client adds defence in depth (signed config and commands, tamper detection, proof logs).
4. **Compliance is code.** A regulation becomes a profile (config preset + locks + runtime guards + tests + audit evidence).
5. **Privacy by default.** Pseudonymous IDs, consent gating, data minimisation, no PII in URLs.
6. **Everything observable.** Every failure has an error code (§S13), a log record (§S11) and an analytics event (§S10).
7. **Performance budgets are features.** Startup, zap time, memory, CPU and bundle size have budgets enforced in CI.
8. **Accessible by default.** Captions, audio description, sign-language windows and screen-reader support ship in the default UI.
9. **Extend through plugins, not forks.** DRM request filters, CAS bridges, ad providers, analytics adapters, overlay renderers and engines are plugins.
10. **Document and sample everything.** Each feature on each platform has a guide, an API reference and a runnable sample.

---

# Part II — Architecture

## 5. System overview

```
┌────────────────────────────────── Integrator application ───────────────────────────────────┐
│  player-config.json (bundled or https URL, optionally signed)      default UI  or  own UI    │
└───────────────┬─────────────────────────────────────────────────────────────┬───────────────┘
                │ Public API — same shape in every language (§S2)              │ design tokens (§S14)
┌───────────────▼─────────────────────────────────────────────────────────────▼───────────────┐
│ OpenPlayer package (TypeScript │ Kotlin │ Swift │ C++ │ BrightScript │ ArkTS)                 │
│                                                                                               │
│  ConfigManager   PlaybackStateMachine   TrackManager   CaptionsManager   PolicyEngine        │
│  DrmManager      OverlayEngine (OSD · ECM/EMM fingerprint · sprites · rating · emergency)     │
│  CommandChannel  TimelineManager (markers · chapters · ad marks · heatmap)  ThumbnailManager  │
│  AdsManager (CSAI · SSAI · SGAI · VAST/VMAP · OMID)   AnalyticsEngine (events · QoE · sinks)  │
│  Logger/Diagnostics   LiveTvManager (zapping · EPG · multicast)   OfflineManager   Plugins    │
│ ─────────────── Engine adapter contract: normalised commands and events (§S5) ────────────── │
│  OpenPlayer MSE engine │ Shaka │ hls.js │ native <video> │ Tizen AVPlay │ Media3/ExoPlayer    │
│  AVPlayer / AVSampleBuffer │ GStreamer / AAMP │ WinRT AdaptiveMediaSource │ Roku Video │ OHOS │
│ ─────────────── Platform services ─────────────────────────────────────────────────────────── │
│  HTTP · storage · crypto · device identity · display/HDR · input/remote keys · accessibility  │
│  secure output (HDCP, capture blocking) · overlay surface (app- or system-level)              │
└───────────────┬───────────────────────────────────────────────────────────────▲──────────────┘
                │ every endpoint is a URL from the config                         │ signed commands
                ▼                                                                 │
   CDNs · DRM license/certificate servers · ad servers (VAST/VMAP, SSAI, SGAI) · analytics,
   log, crash and compliance sinks · command channel (WebSocket/SSE/MQTT/poll/push)
   Reference backend (Part IV, BE): config service, command service and admin console,
   event collector + ClickHouse + Grafana, compliance-proof store, test-stream tooling.
```

## 6. Package family, tiers and engine strategy

### 6.1 Packages

| Track | Package(s) | Language | Engines | Distribution |
|---|---|---|---|---|
| WEB | `@openplayer/core`, `@openplayer/web`, `@openplayer/ui-web`, `@openplayer/engine-mse`, `@openplayer/engine-shaka`, `@openplayer/engine-hlsjs`, `@openplayer/engine-native` | TypeScript 5.x | OpenPlayer MSE engine (default after WEB-8), Shaka (bootstrap/fallback), hls.js (optional), native `<video>` (Safari HLS, progressive) | npm (ESM + UMD + legacy ES5 build) |
| TIZEN | `@openplayer/tizen` (extends web) | TypeScript | MSE engine or Shaka; `webapis.avplay` engine | npm + sample `.wgt` |
| WEBOS | `@openplayer/webos` (extends web) | TypeScript | MSE engine or Shaka; native `<video>` with webOS media options | npm + sample `.ipk` |
| TVWEB | `@openplayer/tvweb` profiles: VIDAA, Titan OS, Vizio, Whale/Foxxum, HbbTV OpApp, Chromecast CAF receiver, PlayStation WebMAF, Xbox web, KaiOS | TypeScript | as WEB, per-profile capability tables | npm |
| ANDROID | `dev.openplayer:openplayer-android`, `-ui`, `-ui-compose`, `-ima`, `-cast`, `-offline`, `-omid` | Kotlin 2.x | AndroidX Media3 ExoPlayer | Maven Central |
| ANDROIDTV | `dev.openplayer:openplayer-tv`, `-ui-tv`, `-tif`, `-system-overlay`, `-multicast`, `-cas-bridge` | Kotlin | Media3 (+ tunneling) | Maven Central |
| APPLE | `OpenPlayerKit` (modules `OpenPlayerCore`, `OpenPlayerAVFoundation`, `OpenPlayerUI`, `OpenPlayerIMA`, `OpenPlayerCast`) | Swift 6 | AVPlayer (HLS); AVSampleBuffer engine for DASH (APPLE-8) | SwiftPM + XCFramework |
| LINUX | `libopenplayer` (C++20, stable C ABI `openplayer.h`) + `meta-openplayer` Yocto layer + RDK Thunder plugin | C++ | GStreamer (playbin3, adaptivedemux2, OpenCDM decryptor), AAMP (RDK option), multicast RTP/UDP pipeline | CMake package, Conan, vcpkg, .deb/.rpm, Yocto layer |
| WINDOWS | `OpenPlayer.Windows` (NuGet; C#/CsWinRT projection over `libopenplayer`) | C++/WinRT + C# | WinRT `MediaPlayer` + `AdaptiveMediaSource` + PlayReady; Media Foundation `IMFMediaEngine` (Win32) | NuGet |
| ROKU | `openplayer-roku` component library | BrightScript / SceneGraph (BrighterScript source) | Roku `Video` node, Roku Advertising Framework | GitHub release zip |
| HARMONY | `@openplayer/harmony` | ArkTS (+ optional NAPI to `libopenplayer`) | Media Kit `AVPlayer`, DRM Kit | ohpm |
| XPF | `@openplayer/react`, `/vue`, `/angular`, `/svelte`, `@openplayer/react-native` (incl. Amazon Vega OS), `openplayer_flutter`, `openplayer-kmp`, `OpenPlayer.Maui`, `@openplayer/capacitor`, `@openplayer/electron`, `com.openplayer.unity`, Unreal plugin, `@openplayer/lightning` (RDK), Qt/QML module | per framework | delegate to the native packages above | each framework's registry |
| BE | `openplayer-services` (config-svc, command-svc, collector, compliance-svc, admin console), `op-cli` | Go 1.2x, TypeScript | — | container images, Helm chart, binaries |

Package coordinates (`dev.openplayer`, `@openplayer`) are placeholders until G0.2 secures the name, domain (Maven Central needs a verified namespace) and npm scope.

### 6.2 Support tiers

| Tier | Meaning | Platforms |
|---|---|---|
| 1 | Full feature parity; CI on every pull request; real-device lab weekly; release blocker | Chrome, Edge, Firefox, Safari (macOS/iOS/iPadOS); Android 7+; Android TV/Google TV; Fire OS; Samsung Tizen 2019+; LG webOS 2019+; iOS/iPadOS/tvOS; RDK-V and Linux operator STBs |
| 2 | Parity within platform limits; nightly CI; device lab monthly | macOS apps, visionOS, Windows, Xbox, Roku, Hisense VIDAA, Titan OS, Vizio, Chromecast receiver, Amazon Vega OS, Tizen/webOS 2017–2018, HarmonyOS NEXT, React Native, Flutter |
| 3 | Community-maintained; best effort | PlayStation (WebMAF), KaiOS, Whale/Foxxum, HbbTV OpApp, Linux desktop, Unity, Unreal, Qt, KMP, .NET MAUI, Capacitor, Electron/Tauri |

### 6.3 Engine strategy

- **Managed engines** (our code fetches manifests and segments, runs ABR, feeds a decoder): OpenPlayer MSE engine (web/TV web runtimes), AVSampleBuffer engine (Apple DASH, APPLE-8), GStreamer `appsrc` path (multicast and advanced LINUX modes).
- **Delegated engines** (platform player streams; we orchestrate): Media3, AVPlayer, Shaka, hls.js, Tizen AVPlay, GStreamer `playbin3`, WinRT `AdaptiveMediaSource`, Roku `Video`, OHOS `AVPlayer`.
- Every engine implements the same adapter contract (§S5). Features that need engine hooks (custom ABR, segment-level CMCD, in-band events, A/B watermark URL rewriting) declare a **capability flag**; the spec says what to do when a capability is missing (degrade, emulate or refuse), so behaviour is predictable everywhere.

## 7. Internal module model (identical in every package)

| # | Module | Responsibility | Talks to |
|---|---|---|---|
| 1 | `Player` | Public facade, lifecycle, event dispatch | all |
| 2 | `ConfigManager` | Load, layer, validate, verify signature, template macros, hot-apply (§S4) | all |
| 3 | `PlatformServices` | HTTP, storage, crypto, device identity, display, input, accessibility, clock | all |
| 4 | `SourceResolver` | Detect format, pick engine by capability and config, sideload tracks | Engine, Drm |
| 5 | `EngineAdapter` + engines | Normalised commands/events (§S5) | StateMachine, Drm, Tracks |
| 6 | `PlaybackStateMachine` | Single source of truth for state and timing (§S3) | Analytics, UI, Ads |
| 7 | `TrackManager` | Video/audio/text track lists, preferences, ABR policy | Engine, UI |
| 8 | `DrmManager` | Key-system selection, license pipeline, renewals, key status, HDCP policy, session pool, CAS bridge (§S6) | Engine, Network |
| 9 | `OverlayEngine` | Command validation, scheduling, layout, motion, rendering bridge, tamper guard, proof logging (§S7) | Command, Engine metadata, Policy, Analytics |
| 10 | `CommandChannel` | EMM-class out-of-band transport, signature checks, acks (§S12) | Overlay, Player, Config, Timeline |
| 11 | `TimelineManager` | Markers, chapters, ad markers, heatmap, live UTC mapping (§S8) | UI, Engine metadata, Command |
| 12 | `ThumbnailManager` | Sprite/tile/BIF/VTT thumbnail resolution and caching (§S8) | UI |
| 13 | `AdsManager` | CSAI, SSAI, SGAI, VAST/VMAP, tracking, OMID bridge, ad policies (§S9) | Engine, StateMachine, Timeline, Analytics |
| 14 | `AnalyticsEngine` | Event capture, metric computation, QoE, sinks, persistent queue (§S10) | StateMachine, all modules |
| 15 | `Logger` / `Diagnostics` | Structured logs, ring buffer, remote upload, stats overlay, crash hooks (§S11) | all |
| 16 | `PolicyEngine` | Compliance locks, parental control, rating cards, concurrency heartbeats, kill switch (§S18) | Config, Overlay, Player |
| 17 | `CaptionsManager` | Text track parsing/rendering and user caption styles (§S15) | Engine, UI |
| 18 | `LiveTvManager` | Channel list, zapping with preload, EPG hooks, timeshift, multicast | Engine, Drm |
| 19 | `OfflineManager` | Downloads, persistent licenses, storage quotas | Engine, Drm |
| 20 | `PluginRegistry` | Registration and lifecycle of plugins | all |
| 21 | `UI` (optional) | Default skin built from design tokens (§S14) | Player |

Rules: modules communicate through typed interfaces and an internal event bus; only `EngineAdapter` touches the engine; only `PlatformServices` touches platform APIs outside the engine and the UI; every module is unit-testable with fakes.

## 8. Runtime flows

**F1 — Create and load**
1. `OpenPlayer.create({config, container, plugins})` → `ConfigManager` loads layers (§S4.3); a remote config is fetched with a timeout and its JWS signature verified; on failure it falls back to the last-known-good cached copy, then the bundled copy.
2. `PlatformServices` probes capabilities (codecs, key systems, HDR, decoder limits) and caches them.
3. `CommandChannel` connects if enabled; `AnalyticsEngine` restores its persistent queue and emits `player_init`.
4. `load(source)` → `SourceResolver` detects the format and picks an engine → `DrmManager` pre-selects a key system (§S6.3) → the engine loads the manifest → tracks are published → state `ready` and the `load()` promise resolves (§S3 rule 9). With `playback.autoplay` the player then starts on its own (`buffering`, then `firstframe` and `playing`); without it, it waits in `ready` for `play()`.

**F2 — DRM license:** engine/CDM emits a challenge → `DrmManager` builds the request (templated URL, headers, token provider, request filter plugins) → HTTP with retries and failover → response filters → `session.update` → key statuses → policy applied (§S6.5).

**F3 — In-band overlay (ECM-class):** engine surfaces a timed event (DASH `emsg`/EventStream, HLS `EXT-X-DATERANGE`, ID3, TS private section) → `OverlayEngine` checks scheme and signature → schedules at the event's media time → renders → logs proof → acks if requested.

**F4 — Out-of-band command (EMM-class):** `CommandChannel` receives an envelope → verifies JWS, expiry, sequence and target → dispatches (overlay, message, tune, block, config refresh, log upload, marker) → acks `received`, then `displayed`/`completed`.

**F5 — Analytics:** state changes → event → enrichment (envelope, ids, groups, consent) → per-sink filter and sampling → batch → HTTP POST with gzip → persistent queue and exponential backoff on failure → server dedupes by `event_id`.

**F6 — Client-side mid-roll:** VMAP break due → VAST prefetched (wrappers resolved) → at the break offset the content is paused and its position stored → ad media plays (separate element/pipeline where the platform allows) → tracking pixels fire → content resumes; snapback rules apply when seeking over unplayed breaks.

**F7 — Channel zap:** key press → `LiveTvManager` uses the pre-warmed manifest, license session and first segment of the adjacent channel → engine switches → zap time measured from key press to first frame.

**F8 — Config refresh:** timer or `config.refresh` command → fetch with `If-None-Match` → verify → diff → hot keys applied immediately, the rest on the next `load()` → `config:updated` event.

## 9. Repository layout and toolchains

One monorepo keeps the spec, schemas, vectors and every implementation in lockstep; each ecosystem uses its native build tool; a root `Taskfile.yml` (go-task) offers common entry points (`task build:web`, `task test:android`, `task conformance:apple`).

```
open-player/
├─ plan.md                       ← this document
├─ spec/                         ← Part III as versioned Markdown (normative)
├─ schemas/                      ← JSON Schemas: config, command envelope, overlay, marker,
│                                  thumbnail map, analytics event, error codes, design tokens
├─ conformance/                  ← vectors/, expected/, streams.json (catalog), harness protocol
├─ packages/
│  ├─ js/                        ← pnpm workspace + Turborepo: core, web, ui-web, engine-*,
│  │                               tizen, webos, tvweb, react, vue, angular, svelte, react-native
│  │                               (JS side), capacitor, electron, lightning
│  ├─ android/                   ← Gradle (Kotlin DSL) multi-module: core, ui, ui-compose, tv,
│  │                               ui-tv, ima, cast, offline, tif, system-overlay, multicast, cas-bridge
│  ├─ apple/                     ← SwiftPM: OpenPlayerCore, OpenPlayerAVFoundation, OpenPlayerUI, …
│  ├─ cpp/                       ← CMake: libopenplayer core, engines (gstreamer, aamp, mf, winrt,
│  │                               ohos), overlay renderers, C ABI, bindings (unity, unreal, qt)
│  ├─ windows/                   ← CsWinRT projection + NuGet packaging
│  ├─ roku/                      ← BrighterScript component library
│  ├─ harmony/                   ← ArkTS (ohpm)
│  ├─ flutter/ · maui/ · kmp/    ← framework bindings
├─ services/                     ← Go: config-svc, command-svc, collector, compliance-svc;
│                                  admin-ui (TS/React); deploy/ (docker-compose, Helm);
│                                  clickhouse/ (DDL), grafana/ (dashboards)
├─ tools/                        ← op-cli (Go): validate/sign config and commands, inject in-band
│                                  overlay/marker events, thumbnails/BIF, fingerprint detector
├─ go/                           ← shared Go module: JCS, JOSE, keysets, signature profiles, embedded
│                                  schemas; used by tools/op-cli and services/ (go.work at the root)
├─ samples/                      ← one runnable app per platform
├─ docs/                         ← Docusaurus site, ADRs, RFCs, per-platform guides
└─ .github/                      ← CI workflows, CODEOWNERS, templates, security policy
```

| Ecosystem | Toolchain (pinned in G0, 2026-12-22) | Lint/format | Unit tests |
|---|---|---|---|
| TypeScript | Node 22 LTS (≥ 22.12), pnpm 9.15.4, Turborepo 2.x, TypeScript 5.9.3, esbuild/Rollup | ESLint, Prettier | Vitest 5, Playwright |
| Kotlin | JDK 17, Gradle 9.9.4 (wrapper), AGP, Kotlin 2.5.0, kotlinx-serialization 1.13.0 | ktlint, detekt | JUnit 5.14, Robolectric, AndroidX Test |
| Swift | Xcode 26.x, Swift 6 | SwiftLint, swift-format | XCTest/Swift Testing, XCUITest |
| C++ | CMake ≥ 3.25 (tested 4.5), Ninja, GCC ≥ 10 / Clang ≥ 14 / MSVC 2022; nlohmann/json 3.12.0 | clang-format, clang-tidy | GoogleTest 1.18, libFuzzer |
| BrightScript | BrighterScript, roca, rooibos | bslint | rooibos |
| ArkTS | DevEco Studio, hvigor | ArkTS linter | Hypium |
| Go | Go 1.26 | golangci-lint, go vet | go test |

---

# Part III — Shared Specification (normative)

Every package MUST implement Part III. Platform tracks (Part V) say *how*; this part says *what*. The machine-readable versions (JSON Schemas, error catalogue, design tokens) are produced in G0 under `schemas/` and are the source from which TypeScript, Kotlin, Swift and C++ types are generated (quicktype or an in-repo generator), so field names are identical everywhere.

## S1. Conventions

| Item | Rule |
|---|---|
| Media time | seconds, float64, on the presentation timeline (`position`, `startTime`). Live: same timeline as the engine's seekable range. |
| Durations | integer milliseconds, suffix `Ms` in API/config, `_ms` in analytics. |
| Wall clock | ISO-8601 UTC with milliseconds in JSON (`2026-12-18T10:00:00.000Z`); epoch ms in binary formats. |
| Interval measurement | always a monotonic clock (`performance.now()`, `SystemClock.elapsedRealtime()`, `ContinuousClock`/`mach_continuous_time`, `std::chrono::steady_clock`). Never subtract wall-clock times. |
| IDs | UUIDv7 for events, sessions, batches; command/overlay IDs are issuer-chosen strings ≤ 64 chars `[A-Za-z0-9._:-]`. |
| Naming | **Field names:** camelCase in config, API, overlay commands and command envelopes; snake_case in analytics events (warehouse-friendly), including event names (`session_end`). **Enum values:** kebab-case everywhere (`cached-then-bundled`, `random-hop`, `skip-button`). |
| Colours | `#RRGGBB` or `#RRGGBBAA`; a separate `opacity` (0–1) multiplies the alpha. |
| Lengths (overlay/UI) | `"12%"` of the reference box; `12` or `"12px"` = logical pixels on a 1920×1080 reference canvas, scaled by `min(W/1920, H/1080)`; `"3vh"`/`"3vw"`. |
| Text | UTF-8, BCP-47 language tags, Unicode bidi (`dir: auto`). Complex scripts (Devanagari, Tamil, Hangul, Arabic) MUST shape correctly — platform text engines or HarfBuzz on Linux. |
| Booleans/enums | JSON booleans; enums are lowercase strings; unknown enum values → validation error. |
| Randomness | security-relevant randomness (fingerprint positions, nonces) uses the platform CSPRNG. Conformance agents and unit tests may inject a seed; production builds never accept one. With a seed, `rand()` MUST be the reference test generator below, so seeded results are identical on every platform. |
| Reference test generator | `seed` is an unsigned 32-bit integer. **Seeding:** `x ← seed`; for `i` in 0..3: `x ← (x + 0x9E3779B9) mod 2³²`; `z ← x`; `z ← ((z ⊕ (z ≫ 16)) × 0x85EBCA6B) mod 2³²`; `z ← ((z ⊕ (z ≫ 13)) × 0xC2B2AE35) mod 2³²`; `s[i] ← z ⊕ (z ≫ 16)`; if all four words are 0, `s[0] ← 1`. **`next()`** (xoshiro128\*\*): `r ← (rotl((s[1] × 5) mod 2³², 7) × 9) mod 2³²`; `t ← (s[1] ≪ 9) mod 2³²`; `s[2] ⊕= s[0]`; `s[3] ⊕= s[1]`; `s[1] ⊕= s[2]`; `s[0] ⊕= s[3]`; `s[2] ⊕= t`; `s[3] ← rotl(s[3], 11)`; return `r`. **`rand()`** = `(next() ≫ 8) / 2²⁴` (a float in [0, 1), exact in float32 and float64). `≫` is a logical shift; `rotl(v, k) = ((v ≪ k) OR (v ≫ (32 − k))) mod 2³²` (bitwise OR). Check values for seed 42: `next()` = `0xA91E1CAC`, `0x207B36E9`, `0x1C987FFA`; `rand()` = 0.6606156826019287, 0.12688004970550537, 0.11170190572738647. One generator instance exists per player; every consumer draws from it in the order its section defines (§S7.8). |
| Stable buckets | Percentage rollouts and targeting (`percent` in §S4.4 and §S12.2) read the first four bytes of the SHA-256 digest as an unsigned big-endian 32-bit integer `b`, and the item is in the bucket when `b mod 100 < percent`. |
| Platform IDs | `device.platform` is one of: `web`, `tizen`, `webos`, `vidaa`, `titan`, `vizio`, `whale`, `foxxum`, `hbbtv`, `opapp`, `cast`, `playstation`, `kaios`, `android`, `androidtv`, `fireos`, `vega`, `ios`, `ipados`, `tvos`, `macos`, `visionos`, `linux`, `rdk`, `windows`, `xbox`, `roku`, `harmony` (`schemas/common.schema.json` `PlatformId`). The platform **family** is the package's implementation: `web` (TypeScript), `android` (Kotlin), `apple` (Swift), `native` (C++/C ABI), `roku`, `harmony`. The **form factor** is `tv` (TVs and STBs), `mobile` or `desktop`. |
| Per-platform maps | Config maps keyed by platform (`drm.preferred`, `playback.engine`, `streaming.buffer.maxMemoryMB`) are resolved with the device's **key chain**, most specific first: device class (`low`/`mid`/`high`), `web-<browser>` and `<browser>` (browsers only: `chrome`, `edge`, `firefox`, `safari`, `samsung-internet`, `opera`), the platform ID, the platform family, the form factor, then `default`. Duplicates are dropped and the first key present in the map wins. Examples: Edge on Windows → `mid, web-edge, edge, web, desktop, default`; a low-end Tizen TV → `low, tizen, web, tv, default`; Fire TV → `low, fireos, android, tv, default`; an RDK STB running the native package → `low, rdk, native, tv, default`. |
| Member and string order | JSON member order carries no meaning. Wherever this specification takes object members, or JSON Pointers built from member names, one after another, or sorts other strings (such as overlay IDs), it uses JCS member-name order (RFC 8785 section 3.2.3: strings compared as sequences of UTF-16 code units — the default string order of JavaScript, Java and Kotlin; Swift and C++ compare UTF-16 code units explicitly, as JCS already requires). This covers experiment variants (§S4.4), the arrays of `configure()`'s result and of `config:updated` (§S2.1), and the `7006` warnings of one layer (§S4.2). |
| Schema validation | Packages validate documents against the schemas of `schemas/` under JSON Schema 2020-12 with `format` as an annotation only: no package asserts `format`, because format checks differ between validators on different platforms. Fields whose syntax matters carry a `pattern`. Tools (`op-cli`, the schema tooling) may also assert formats, as a lint. |

## S2. Public API

### S2.1 Language-neutral IDL (TypeScript notation)

```ts
namespace OpenPlayer {
  const version: string;                 // package semver, e.g. "1.4.2"
  const specVersion: string;             // e.g. "1.0"
  function create(opts: CreateOptions): Promise<Player>;
  function isSupported(): Promise<SupportReport>;   // codecs, key systems, HDR, engines, overlay scope
  function registerPlugin(p: Plugin): void;
}

interface CreateOptions {
  container?: PlatformView;              // HTMLElement | ViewGroup | UIView/NSView | native window/surface | Roku node
  config?: Config | string;              // object, "https://…" URL, or "bundle://path.json"
  configOverrides?: DeepPartial<Config>;
  tokenProviders?: Record<string, TokenProvider>;   // referenced as ${token:<name>} (§S4.5)
  host?: HostContext;                    // user, groups, consent, custom attributes → ${host.*}
  plugins?: Plugin[];
}
type TokenProvider = (ctx: { purpose: string; url: string; contentId?: string; keySystem?: string; refresh?: boolean }) => Promise<string>;
// refresh: true when the player asks again after a 401/403 from a license server (§S6.4 step 5); answer without a cache
interface HostContext {
  userId?: string; profileId?: string; subscriberId?: string; householdId?: string;
  groups?: string[]; consent?: ConsentState; attributes?: Record<string, string | number | boolean>;
  geo?: { country?: string; region?: string };     // source of ${geo.*} and of Target.regions
}

interface Player {
  readonly id: string;
  readonly state: PlayerState;                       // §S3
  load(source: Source): Promise<void>;
  unload(): Promise<void>;
  destroy(): Promise<void>;
  play(): Promise<void>;  pause(): void;  togglePlay(): void;
  seek(position: number, opts?: { mode?: 'accurate' | 'fast'; reason?: SeekMethod }): Promise<void>;
  seekBy(deltaSec: number, reason?: SeekMethod): Promise<void>;
  seekToLive(): Promise<void>;
  setPlaybackRate(rate: number): void;   setVolume(v: number): void;   setMuted(m: boolean): void;
  getPosition(): number;  getDuration(): number /* Infinity for live */;
  getSeekableRange(): TimeRange | null;  getBufferedRanges(): TimeRange[];
  getLiveLatency(): number | null;  getProgramDateTime(): string | null;
  isLive(): boolean;  isPlayingAd(): boolean;  getPlaybackRate(): number;  getVolume(): number;  isMuted(): boolean;
  getVideoTracks(): VideoTrack[];  getAudioTracks(): AudioTrack[];  getTextTracks(): TextTrack[];
  selectVideoTrack(id: string | 'auto'): void;  selectAudioTrack(id: string): void;  selectTextTrack(id: string | null): void;
  setAbrConstraints(c: AbrConstraints): void;   addTextTrack(t: SideloadedTextTrack): Promise<TextTrack>;
  setFullscreen(on: boolean): Promise<void>;     setPictureInPicture(on: boolean): Promise<void>;
  setVideoRect?(r: Rect): void;                  // hardware-plane engines (AVPlay, STB) only
  readonly config: ConfigApi;      readonly drm: DrmApi;          readonly overlays: OverlayApi;
  readonly commands: CommandApi;   readonly timeline: TimelineApi; readonly thumbnails: ThumbnailApi;
  readonly ads: AdsApi;            readonly analytics: AnalyticsApi; readonly captions: CaptionsApi;
  readonly liveTv: LiveTvApi;      readonly offline: OfflineApi;   readonly diagnostics: DiagnosticsApi;
  readonly ui: UiApi | null;
  on<K extends keyof PlayerEvents>(type: K, fn: (e: PlayerEvents[K]) => void): Unsubscribe;
  once<K extends keyof PlayerEvents>(type: K, fn: (e: PlayerEvents[K]) => void): Unsubscribe;
  getStats(): PlaybackStats;
}

interface Source {
  url: string;
  type?: 'auto' | 'dash' | 'hls' | 'mss' | 'progressive' | 'mpegts-udp' | 'rtp' | 'rtsp' | 'whep' | 'local';
  contentId?: string; channelId?: string; title?: string; isLive?: boolean;
  startPosition?: number;                 // overrides playback.startPosition
  drm?: DeepPartial<DrmConfig>;           // per-source license URLs, tokens, key-system preference
  ads?: DeepPartial<AdsConfig> | false;   // per-source schedule or false to disable
  markers?: MarkerSourceRef[];  thumbnails?: ThumbnailSourceRef;  textTracks?: SideloadedTextTrack[];
  rating?: ContentRating;                 // drives rating cards and parental control (§S18)
  metadata?: Record<string, string | number | boolean>;   // copied into analytics content.*
  headers?: Record<string, string>;  engine?: EngineId;
  accessibility?: { signLanguageUrl?: string };   // §S15.5
}
type SeekMethod = 'scrub' | 'skip-button' | 'key' | 'gesture' | 'marker' | 'chapter' | 'thumbnail'
                | 'resume' | 'live-edge' | 'api' | 'ad-snapback';
```

Types named above (normative; machine-readable in `schemas/api/source.schema.json` and `host-context.schema.json`):

```ts
interface MarkerSourceRef { type: 'manifest' | 'sidecar' | 'webvtt' | 'commands' | 'inline'; url?: string; refreshSec?: number; markers?: Marker[] }
interface ThumbnailSourceRef { url: string; format?: 'auto' | 'webvtt' | 'bif' | 'json' }
interface SideloadedTextTrack { url: string; language: string; kind?: 'subtitles' | 'captions' | 'descriptions' | 'chapters';
                                label?: string; format?: 'auto' | 'webvtt' | 'ttml' | 'srt' | 'ssa'; forced?: boolean; offsetSec?: number }
interface ContentRating { system: string; value: string; descriptors?: string[]; advisory?: string }
type EngineId = 'auto' | 'openplayer-mse' | 'shaka' | 'hlsjs' | 'native' | 'avplay' | 'media3' | 'avplayer' | 'avsamplebuffer'
              | 'gstreamer' | 'aamp' | 'winrt' | 'mediafoundation' | 'roku' | 'ohos' | string;   // string: plugin engine IDs
```

`Source.url` is an absolute URI used verbatim (no `${…}` macros); a scheme the platform cannot open raises `2002`. `startPosition` (like `playback.startPosition`) may be negative: an offset back from the end (VOD) or from the live edge (live). `Source.headers` values may contain macros and are added to manifest and segment requests after `streaming.requestHeaders`. `metadata` keys are snake_case; keys that equal built-in `content` fields are ignored. `HostContext.attributes` keys match `[A-Za-z0-9_]+`, so every key is reachable as `${host.<key>}`. `AbrConstraints` is `{minBitrateKbps?, maxBitrateKbps?, minHeight?, maxHeight?, maxWidth?, maxFrameRate?}`, and the caps apply to ABR choices; `Plugin` is `{name, version?, engines?, setup(ctx), teardown()}` — a configuration naming a plugin the host did not register fails `create()` with a fatal `7007`, and a plugin whose `setup` throws raises `7008`. The track, statistics and support-report types are defined by the reference implementation (`packages/js/core/src/player/api.ts`) until they move into the schemas at the 1.0-beta freeze (G1.5).

**Source and track rules** (normative). Format detection, in order: the declared `type`; the URL scheme (`udp`, `rtp`, `rtsp(s)`, `file`/`content`/`pkg`); the path extension (`.mpd`; `.m3u8`/`.m3u`; `.ism`/`.isml`/`Manifest`; progressive extensions); the `Content-Type` of a HEAD response; otherwise progressive. `Source.engine` overrides the configuration. Language tags compare case-insensitively; a preference matches a tag equal to it or starting with it followed by `-`, and ISO 639-2 codes are read as their ISO 639-1 equivalents. Audio: main tracks come before description and commentary tracks, then the manifest default, then the engine's active track. `textTrackDefault: forced-only` selects the forced track whose language and the audio language are prefixes of one another; `on` with an empty preference list falls back to the UI locale, then its primary subtag. A user's track choice holds until the next `load()`; until the user selects a text track (including `null`), automatic forced-subtitle selection follows every audio switch. Track IDs are stable for a loaded source; a video track's ID names its video stream (not a variant), so selecting a video track keeps the current audio track, and its label is its own stream's label, never the label of the audio it is paired with. Selection changes after `loaded` emit `audiotrackchange` and `texttrackchange` whatever caused them; an audio switch that moves the automatic text choice emits `audiotrackchange`, then `texttrackchange`. Selections are applied before `loaded`; the public `tracks` event fires once right after `loaded` with the initial lists, then for every change. `playback.muted` applies at each `load()` until the app calls `setMuted()`; `playback.loop` restarts a VOD by seeking to 0. Invalid arguments — a non-finite seek position, an invalid rate or volume, an unknown track ID or log level, `addTextTrack` before `ready` — reject with `9010`; an engine without `addTextTrack` gives `9002`.

Sub-APIs (all methods are async where they touch the network):

| API | Methods |
|---|---|
| `ConfigApi` | `get()` (the configuration including deferred values), `configure(patch)` → `{applied: pointer[], deferred: [{pointer, apply: next-load \| restart}], rejected: [{pointer, code: 7001 \| 7006, reason}]}` (each array in §S1 member order of `pointer`, whatever the member order of the patch; a rejected patch fires `config:error {code, reason, rejected}`), `refresh()`, `getLocks()` |
| `DrmApi` | `getKeySystem()`, `getSecurityLevel()`, `getHdcpLevel()`, `prefetchLicense(source)`, `setRequestFilter(fn)`, `setResponseFilter(fn)`, `listOfflineLicenses()`, `removeOfflineLicense(id)` |
| `OverlayApi` | `show(cmd)` → handle, `update(id, patch)`, `hide(id)`, `clear(filter?)`, `list()`, `setAppScreen(name)` (player, menu, epg, settings, other — recorded in proofs, §S7.13) |
| `CommandApi` | `connect()`, `disconnect()`, `status()`, `registerHandler(type, fn)` for custom command types, `getInbox()`, `markRead(id)`, `deleteMessage(id)` |
| `TimelineApi` | `addMarker(m)`, `addMarkers(ms)`, `removeMarker(id)`, `getMarkers(range?)`, `getChapters()`, `setSpoilerFree(on)`, `setHeatmap(bins)` |
| `ThumbnailApi` | `get(time)` → `{url, x, y, w, h, image?}` or `null`, `preload(range)` |
| `AdsApi` | `setEnabled(on)`, `scheduleBreak(b)`, `getBreaks()`, `skip()`, `clickThrough()`, `showPauseAd()` |
| `AnalyticsApi` | `track(name, props)`, `setUser(id)`, `setGroups(groups)`, `setConsent(state)`, `flush()` |
| `CaptionsApi` | `getStyle()`, `setStyle(style)`, `resetStyle()`, `getSystemStyle()` |
| `LiveTvApi` | `setChannels(list)`, `zap(channelId \| 'next' \| 'prev')`, `getEpg(channelId, range)`, `startOver()` |
| `OfflineApi` | `download(source, opts)`, `list()`, `pause(id)`, `resume(id)`, `remove(id)`, `renewLicense(id)` |
| `DiagnosticsApi` | `setLogLevel(l)`, `getLogs(n)`, `uploadLogs(opts)`, `setStatsOverlay(on)` |
| `UiApi` | `setTheme(tokens)`, `setControls(layout)`, `show()`, `hide()`, `setLocale(tag)`, `addSlot(slot, component)` |

### S2.2 Events (`PlayerEvents`)

| Group | Events (payload highlights) |
|---|---|
| Lifecycle | `statechange {from,to}` · `loadstart {source}` · `loaded {durationSec,isLive,tracks}` · `firstframe {startupMs}` · `ended` · `unloaded` · `destroyed` |
| Transport | `play {intent:'user'\|'auto'\|'api'}` · `playing` · `pause {reason}` · `seeking {from,to,method}` · `seeked {position,latencyMs}` · `buffering {cause:'startup'\|'seek'\|'rebuffer'}` · `bufferingend {durationMs}` · `timeupdate {position}` (4 Hz) · `ratechange` · `volumechange` |
| Tracks/quality | `tracks` · `videoqualitychange {from,to,reason}` · `audiotrackchange` · `texttrackchange` · `cue {cues}` |
| Display | `fullscreenchange` · `pipchange` · `resize {width,height}` · `visibilitychange` |
| DRM | `drm:keysystem {id, robustness, keySystemString, securityLevel, encryptionScheme}` once per load · `drm:licenserequest {keySystem, messageType, attempt}` once per attempt sent · `drm:licenseresponse {keySystem, messageType, attempt, status, latencyMs}` once per attempt answered (`status` 0 for a network error or timeout; latency from the CDM message) · `drm:keystatus {kid, status, keySystem}` once per change · `drm:error` for every DRM error the manager creates, before the `error` or `warning` it leads to |
| Overlays/commands | `overlay:shown` · `overlay:hidden` · `overlay:ack` · `overlay:tamper` · `command:received` · `command:rejected {reason}` · `overlay:moved` (relayout of a visible instance) |
| Ads | `ad:breakstart` · `ad:start` · `ad:quartile {q}` · `ad:click` · `ad:skip` · `ad:complete` · `ad:breakend` · `ad:error {vastCode}` |
| Timeline | `marker:added` · `marker:removed` · `marker:reached` · `marker:clicked` · `chapterchange` · `metadata {source,scheme,payload}` |
| Live | `livelatency {sec}` · `zap {from,to,zapMs}` · `epg:update` |
| Diagnostics | `error {code,...}` (§S13) · `warning` · `config:updated {applied}` · `config:error` · `analytics:flush {sink,count,ok}` · `stall:recovery {step, attempt}` · `stall:recovered {step, attempts}` |

Event payload details: `ratechange {rate}`, `volumechange {volume, muted}`, `cue {trackId, cues}`, `metadata` = the engine event without `type` and `generation`, `livelatency {sec}`; each fires once per actual change.

### S2.3 Language mapping

| Concept | TypeScript | Kotlin | Swift | C ABI (`openplayer.h`) | BrightScript | ArkTS |
|---|---|---|---|---|---|---|
| Async | `Promise` | `suspend fun` + Java callback overloads (`@JvmOverloads`, `CompletableFuture` helpers) | `async throws` | function + completion callback `op_done_cb(op_result_t, const char* json, void* user)` | write a field, observe `result` field | `Promise` |
| Events | `on()/once()` returning an unsubscribe function | `events: SharedFlow<PlayerEvent>` + `addListener(PlayerListener)` | `events: AsyncStream<PlayerEvent>` + Combine `eventsPublisher` | `op_player_set_event_cb(p, cb, user)`; payload = UTF-8 JSON | `observeField("event", …)`; event = assocarray | `on(type, cb)` / `off()` |
| Errors | `OpenPlayerError extends Error` | `OpenPlayerException : Exception` | `struct OpenPlayerError: Error` | `op_error_t {code, json}` | `error` field (assocarray) | `OpenPlayerError` |
| Config/complex types | generated interfaces | generated `@Serializable` data classes | generated `Codable` structs | JSON strings (ABI-stable) | assocarrays | generated interfaces |
| Threading | main thread; engine work in workers where available | main-thread API; internal coroutines (`Dispatchers.Default`/`IO`) | `@MainActor` API; internal actors | thread-safe handle; callbacks on an internal event thread unless `op_set_callback_executor` is set | render thread + Task nodes | main thread; workers/taskpool internally |

**Kotlin specifics** (normative for the Kotlin packages). `Source` and configuration documents are JSON-backed values with typed constructors, so `loadstart {source}` repeats the application's own document. The player and its engines run on one `PlayerLoop` — the main looper on Android — and engines call back and emit on that thread; optional engine members (`recover`, request filters, `addTextTrack`, ABR algorithms) are separate interfaces. Return values follow the IDL of §S2.1 in every language: `config.refresh()` resolves to `{updated}` and `overlays.show()` to a handle carrying the overlay `id`.

**Swift specifics** (normative for the Swift packages). As in Kotlin, `Source` and configuration documents are JSON-backed values with typed initialisers (one takes the generated `OpenPlayerSchema.Source`), so `loadstart {source}` repeats the application's document. Every API type is `@MainActor`; the player and its engines run on one `PlayerLoop` on the main actor, and engines hop back to it before emitting. `events` returns a new `AsyncStream<PlayerEvent>` on each access, `addListener` returns an `Unsubscribe`, and `eventsPublisher` exists where Combine does. Optional engine members are separate protocols (`RecoverableEngine`, `FilterableEngine`, `SideloadingEngine`, `AbrAlgorithmEngine`). Synchronous IDL methods are `throws` (`9010` on a destroyed player); asynchronous ones are `async throws`.

## S3. Playback state machine

States: `idle`, `loading`, `ready`, `playing`, `paused`, `buffering`, `seeking`, `ended`, `stopped`, `error`, `destroyed`. A separate flag `context ∈ {content, ad}` tells whether an ad is playing, and `isStarting` is true from play intent until the first frame.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> loading: load()
  loading --> ready: manifest + tracks ready (load() resolves)
  loading --> error: fatal
  ready --> buffering: play() / autoplay (isStarting)
  ready --> error: fatal
  buffering --> playing: frames advance
  buffering --> paused: pause()
  playing --> paused: pause()
  paused --> playing: play() (data available)
  paused --> buffering: play() (no data)
  playing --> buffering: stall ≥ debounce
  playing --> seeking: seek()
  paused --> seeking: seek()
  buffering --> seeking: seek()
  seeking --> playing: seeked (play intent)
  seeking --> paused: seeked (pause intent)
  playing --> ended: end of VOD (after post-roll)
  ended --> seeking: seek()
  ended --> buffering: play() (restart from 0)
  playing --> error: fatal
  paused --> error: fatal
  buffering --> error: fatal
  seeking --> error: fatal
  error --> loading: load() / auto-retry
  ended --> stopped: unload()
  error --> stopped: unload()
  stopped --> loading: load()
  stopped --> destroyed: destroy()
  idle --> destroyed: destroy()
```

The diagram shows the main transitions. Rules 9–14 add the transitions that apply in every state (`load()` replacing a source, `unload()`, `destroy()`), which the diagram leaves out for readability.

Normative rules:

1. **Startup vs rebuffering.** Waiting while `isStarting` is startup (counts toward startup time), never rebuffering. Waiting caused by a seek is attributed to the seek (`seek latency`), never rebuffering.
2. **Debounce.** Enter `buffering` only when the engine reports waiting **and** the position has not advanced for ≥ 200 ms. Leave it when the position advances.
3. **Stall watchdog.** In `playing`, if the position does not advance for `streaming.stallWatchdogMs` (default 2000 ms) without an engine waiting event, synthesise `buffering` (cause `rebuffer`) and run the engine's recovery ladder: (a) jump a gap ≤ 1 s; (b) nudge by +0.1 s; (c) reload the current segment; (d) reset the decoder/pipeline at the current position; (e) fatal `3005 STALL_UNRECOVERABLE` after `streaming.stallMaxRecoveries` (default 3).
4. **Paused while buffering** → `paused`; buffering continues silently; no rebuffer time is counted while paused.
5. **Ended** only for VOD when `position ≥ duration − 0.25 s` and the engine reports the end; post-rolls play first and `ended` fires after the last post-roll. Reaching the end goes `playing` → `ended` directly: the pause that media elements report just before their end-of-media event is not a `pause`.
6. **Ads.** During an ad break, `state` mirrors the ad's playback; `context = ad`; content time does not advance (CSAI) or advances on the stitched timeline but is reported as ad time (SSAI/SGAI).
7. **Errors.** Recoverable errors never change state; fatal errors move to `error` and stop the engine; `load()` from `error` is allowed.
8. **Single writer.** Only the state machine emits `statechange`; modules subscribe to it — they never infer state from engine events directly.
9. **`load()` resolves** when the state reaches `ready` (manifest parsed, tracks published, key system pre-selected). It rejects with the fatal error if loading fails, and with `9009 OPERATION_ABORTED` if a later `load()`, `unload()` or `destroy()` supersedes it. Playback then starts only if `playback.autoplay` is on or `play()` was called; otherwise the player stays in `ready`.
10. **Replacing the source.** `load()` is accepted in every state except `destroyed`. If a source is active (any state other than `idle`, `stopped`, `error`), the player first performs an implicit `unload()` (rule 11, `session_end` reason `zap` when `Source.channelId` changes, otherwise `unload`), then enters `loading` for the new source.
11. **`unload()`** is accepted in every state except `destroyed`: it stops the engine, rejects pending `load()`, `play()` and `seek()` promises with `9009`, ends the analytics session and moves to `stopped`. In `idle` and `stopped` it is a no-op that resolves immediately.
12. **`destroy()`** is accepted in every state: it performs `unload()` if needed, releases every resource and moves to `destroyed`. Calling `destroy()` again resolves immediately; any other call on a destroyed player rejects (or, for synchronous methods, throws) `9010 INVALID_STATE`.
13. **Calls before or between sources.** `play()`, `seek()` and the track setters in `idle`, `stopped` or `error` reject with `9010 INVALID_STATE`. In `loading` and `ready`, `play()` records a play intent (playback starts as soon as `ready` is reached) and `pause()` clears it; `seek(t)` records `t` as the start position (overriding `Source.startPosition`), resolves immediately and emits no `seeking`/`seeked`. `play()` resolves when the state next becomes `playing`, and rejects with `9005` (autoplay blocked), `9009` or the fatal error. A `seek()` superseded by a later `seek()` rejects with `9009`; the later one wins.
14. **Late engine events.** Every `load()` increments a generation number that the engine adapter attaches to the events it emits. Events whose generation differs from the current one, and any event after `unload()` or `destroy()`, are discarded and never reach the state machine, analytics or the UI.

Precisions (normative): with `playback.autoplay` the play intent (intent `auto`) is registered at `load()`, so `isStarting` is true from `load()`; startup ends at the engine's `firstframe`, and a position advance during startup counts as the first frame; `buffering` is left only on a position advance; `play()` while `paused` goes to `buffering` (startup if no frame has been shown yet, else rebuffer) when the engine reported waiting after the last advance, otherwise straight to `playing`; `pause()` rejects a pending `play()` with `9009`; the rule-3 ladder steps are named `gap-jump`, `nudge`, `reload-segment` and `reset-pipeline`, one step per watchdog expiry, reported as `stall:recovery {step, attempt}` and `stall:recovered {step, attempts}` (with the defaults, a stall is detected after 2 000 ms and `3005` is raised after 8 000 ms); `play()` in `ended` seeks to 0 with `buffering {cause: seek}` and emits no `seeking`/`seeked`; an engine `paused` while playing gives `pause {reason: system}`; within one transition, events describing what ended come first, then `statechange`, then events describing what began; `session_end` has reason `zap` when both sources carry a `channelId` and they differ.

## S4. Configuration

### S4.1 Format

UTF-8 JSON, root object, maximum 256 KB, `version: 1` required, `$schema` optional. `op-cli` also accepts YAML/JSONC and compiles to JSON; packages parse strict JSON only (keeps TV bundles small).

### S4.2 Precedence (lowest → highest)

1. Built-in defaults (the `default` values of `schemas/config.schema.json`).
2. Platform defaults (e.g. smaller buffers on TVs; set in each package).
3. Compliance-profile defaults (`compliance.profiles`, §S18).
4. `extends` documents, in order (`bundle://` or `https://`).
5. The main config document passed to `create()`.
6. Remote config (`remote.url`), refreshed periodically.
7. `overrides[]` entries whose `when` matches the device, in array order.
8. `configOverrides` passed to `create()`.
9. Runtime `player.config.configure(patch)`.

Merge rules: objects deep-merge; scalars and arrays replace, **except** arrays documented as *keyed* (`analytics.sinks`, `overrides`, `plugins`, `ads.schedule.breaks`, `security.trustedKeys`), which merge by `id`; an element `{ "id": "x", "$delete": true }` removes an entry. Each layer is merged onto the configuration built so far, and the merged result is validated against `schemas/config.schema.json`; `$delete` markers are consumed by the merge and never reach validation, and patch-shaped values (`overrides[].set`, `config.patch`, profile presets) are validated only in that merged form.

**Locks.** JSON Pointers in `security.lockedKeys`, plus keys locked by active compliance profiles, cannot be changed by layers 8–9 or by an unsigned remote layer. Attempts are ignored with warning `7006 CONFIG_KEY_LOCKED`; the warnings of one layer come in §S1 member order of their pointers. A lock on an object pointer locks every key below it. `/compliance/profiles`, `/compliance/strict` and `/security/lockedKeys` are always locked.

**Guards** (§S18.0) bound every layer, including the main document: after the layers are merged, the merged configuration is checked against the guards of every active profile — at `create()`, after every remote refresh and after every `configure()` call. With `compliance.strict: true`, a guard failure at `create()` is fatal (`7001 CONFIG_INVALID`, the player is not created); a later change that would fail a guard is rejected as a whole (the previous configuration stays active, `config:error` fires with `7001`). With `strict: false` guard failures are warnings and the configuration is applied. Every key a profile locks is covered by one of its guards; a locked key without a guard keeps the profile's preset value.

Layer details (normative): layer 1 is the document that a default-filling validator derives from `{}` (as Ajv `useDefaults` does): only properties that carry their own `default` are created, so optional objects without defaults (for example `drm.keySystems.clearkey.keys`) do not appear. The active profiles are the `/compliance/profiles` of layers 1, 2 and 4–7; their presets merge in that order as layer 3, may not set `/compliance`, `/overrides` or `/experiments`, and where presets conflict the last one wins while guards enforce the strictest requirement. The configuration merged up to the main document is validated (failure: fatal `7001`); each later layer is validated when it is added (failure: that layer is rejected). An unsigned layer 6 is stripped of the always-locked pointers, the `lockedKeys` of layers 1–5 and every profile lock before merging. A member at or below a locked pointer, or a non-object value above one, is dropped, and `7006` is raised once per dropped leaf, even when the value is unchanged.

### S4.3 Remote config and signatures

- `GET remote.url` (templated, §S4.5) with `If-None-Match`; timeout `remote.timeoutMs` (3000); the last good copy is cached with its ETag; refresh every `remote.refreshIntervalSec` (900) ± 10 % jitter, on app foreground if stale, and on a `config.refresh` command.
- **Signature:** JWS compact serialisation with detached, unencoded payload (RFC 7515 Appendix F + RFC 7797 `"b64": false, "crit": ["b64"]`) over the exact response bytes, delivered in the `X-OpenPlayer-Signature` header or at `<url>.jws`. `alg` ∈ {`EdDSA` (Ed25519), `ES256`}; `kid` MUST be in `security.trustedKeys` or in the verified keyset (§S16.2) and not in `security.revokedKids`.
- If `remote.signature.required` and verification fails → reject the document, keep cached/bundled config, raise `7002 CONFIG_SIGNATURE_INVALID`.
- `remote.onFailure`: `cached-then-bundled` (default), `bundled`, or `fail` (raise `7003 CONFIG_FETCH_FAILED` and refuse to load).
- Details: the signature is fetched from `<url>.jws` only when `remote.signature.required` is true; a signature that is present but fails always rejects the document (`7002`); the cache key is `openplayer.config.remote:` + SHA-256 of the URL template, requests send `If-None-Match`, and a 304 reuses the cached copy; refresh jitter uses the secure random source. A main configuration given as a URL that cannot be loaded rejects `create()` with `7003` (or `7004`/`7009`). Servers send `X-OpenPlayer-Signature` with every 200 response, so a document and its signature never come from different versions. Clients append `.jws` to the whole URL, query string included, so selectors such as the tenant belong in the host or the path. Web deployments expose `ETag` and `X-OpenPlayer-Signature` through CORS and allow `If-None-Match` in preflight requests.

### S4.4 Device overrides and rollouts

```jsonc
"overrides": [
  { "id": "legacy-tizen",
    "when": { "platform": ["tizen"], "osVersion": { "lt": "5.0" }, "deviceClass": ["low"],
              "model": { "regex": "^UE..MU" }, "country": ["IN"], "appVersion": { "gte": "4.0.0" },
              "percent": 25, "experiment": "abr-v2:treatment" },
    "set": { "streaming": { "abr": { "maxHeight": 1080 } }, "ui": { "theme": { "tokens": { "motion.duration.normal": 0 } } } } }
]
```

`percent` uses a stable bucket over `sha256(deviceId + ":" + override.id)` (§S1 "Stable buckets"). Condition fields are AND-ed; inside one field, list entries are OR-ed. Version comparisons (`lt`, `lte`, `gt`, `gte`, `eq`) compare dot-separated numeric components, missing components counting as 0 (`"5"` = `"5.0.0"`); `model.regex` is tested with `RegExp.prototype.test` semantics — unanchored, so use `^` and `$` to anchor — and may use only syntax shared by ECMAScript, ICU, PCRE, RE2, java.util.regex and std::regex. A device version is read up to its first character that is not a digit or a dot. A condition on a device value that is unknown is false, and several comparison operators in one object are AND-ed. The same condition language is used by compat entries (§S19.6; `schemas/compat/compat-entry.schema.json` `DeviceCondition`), where `percent` buckets on the entry id. `experiment` matches `experiments.<name>` assignments, which use the same bucketing (keyed by device ID, or by session ID when the experiment's `unit` is `session`) and are reported in every analytics event (`experiments` field). The bucket `b mod 100` selects the first variant whose cumulative weight exceeds it, taking variants in §S1 member order of their names (JSON member order carries no meaning); when the weights sum to less than 100, the remaining buckets get no variant, and a session-unit experiment has no assignment before the first `load()`.

### S4.5 Macros (endpoint templating)

Syntax `${ns.key}`, default `${ns.key|fallback}`, filters `|urlencode` (implicit inside URLs), `|raw`, `|sha256`, `|base64url`, `|lower`, `|upper`.

| Namespace | Keys |
|---|---|
| `device` | `id`, `idShort` (first 12 chars of base32(sha256(id))), `platform`, `os`, `osVersion`, `model` (unknown where the platform exposes none, as on desktop browsers, so templates that need it give a fallback: `${device.model\|unknown}`), `manufacturer`, `deviceClass` (`low`/`mid`/`high`), `screenWidth`, `screenHeight`, `locale`, `timezone` |
| `app` | `id`, `name`, `version`, `tenantId` |
| `user` | `id`, `profileId`, `subscriberId`, `householdId`, `groups` (comma-joined) |
| `host` | any `HostContext.attributes` key |
| `session` | `id`, `startedAt` |
| `content` | `id`, `channelId`, `type` (`vod`/`live`/`linear`/`event`/`ad`), `title`, `durationSec` |
| `player` | `version`, `specVersion`, `engine` |
| `geo` | `country`, `region` (only if the host provides them) |
| `time` | `now` (ISO), `epochMs`, `date` (YYYY-MM-DD in the device time zone) |
| generators | `random` (32-bit), `nonce` (128-bit base64url), `uuid` |
| `token` | `${token:<name>}` → awaits the host's token provider `<name>` |
| `challenge` | DRM request templates only: `base64`, `base64url`, `hex` |
| `subscriber` | overlay text only: `id` (= `user.subscriberId`), `vc` (viewing-card or CAS-chip number, from the CAS bridge or `HostContext.attributes.vc`) |
| `overlay` | overlay text only: `id`, `instance` (1…n, §S7.7), `remaining` (countdown overlays only, re-evaluated every second) |
| `wm` | `token` — the latest `fingerprintToken` from the heartbeat or license response (§S6.11) |

Substitution happens when the request is built (tokens are always fresh). An unresolved macro without a fallback raises `7004 CONFIG_MACRO_UNRESOLVED` and the request is not sent. Macros never execute code and cannot read arbitrary globals.

Grammar and evaluation (normative):
- A macro is `${` name `}` or `${` name `|` fallback-or-filters `}`. Names are `<namespace>.<key>` (letters, digits, `_`), or `token:<provider>`. After the first `|`, segments that equal a filter name are filters, applied left to right; the first segment that is not a filter name is the fallback, used verbatim when the value is missing or empty (`${user.id|anonymous}`; an empty fallback `${host.ifa|}` yields an empty string). `$${` produces a literal `${`. Nested macros are not expanded.
- Inside a URL, every substituted value is percent-encoded as a URI component (RFC 3986 unreserved characters kept), unless `|raw` is given; outside URLs (headers, bodies, overlay text) values are inserted unchanged. `|sha256` yields lower-case hex; `|base64url` has no padding; filters apply before URL encoding.
- **Identifiers never appear in URLs.** `${user.id}`, `${user.profileId}`, `${user.subscriberId}`, `${user.householdId}`, `${device.id}` and `${session.id}` MUST NOT appear in any part of a URL — path, query or fragment — unless followed by `|sha256`. Endpoints identify the caller from the token provider's credentials, headers or request body instead. `op-cli config lint` reports violations as errors, and at runtime such a URL raises `7004` and the request is not sent. (Command-channel addressing uses the authenticated connection, §S12.1.)
- **Details.** The fallback is the rest of the body after the first segment that is not a filter name (so it may contain `|`), and it is inserted verbatim: unfiltered and unencoded. A missing value without a fallback raises `7004`; an empty value counts as resolved, and filters apply to it. Inside URLs the final value is encoded once, unless `|raw` or an explicit `|urlencode` is given. Identifier macros in URLs raise `7004` whether or not they have a value, and this check runs before any token provider is called. `subscriber.*` and `overlay.*` resolve only in overlay text and `challenge.*` only in DRM request templates; an unterminated `${` or an invalid name raises `7004`. `random`, `nonce` and `uuid` (version 4) always use the CSPRNG, even when a test seed is injected. Each token provider is called once per request with `ctx.url` set to the URL with its other macros expanded; a provider that rejects or times out raises `7009`, and its fallback is not used. Numbers are written as ECMAScript `Number::toString` writes them.

### S4.6 Apply semantics

Every schema property carries `x-apply`: `hot` (applied immediately: `overlays.*`, `commands.allowedTypes`, `analytics.*`, `logging.*`, `ui.*`, `accessibility.captions.style`, `streaming.abr` caps, `parental.maxAllowedRating`), `next-load` (`drm.*`, `streaming.buffer.*`, `playback.engine`, `ads.*`, `liveTv.*`) or `restart` (`identity.*`, `security.trustedKeys`, `remote.url`). A layer that fails validation is rejected as a whole; the previous state stays active and `config:error` fires.

### S4.7 Complete reference configuration (JSONC for documentation; the real file is strict JSON)

This example is an OTT app in India (profiles `in-it-rules-2021` and `in-dpdp`, strict). It sets every key, so it is longer than a real configuration, and it passes the guards of its own profiles. The operator STB configuration with `in-trai-sch3` is in §S18.1. Both are conformance fixtures (`schemas/examples/config/`).

```jsonc
{
  "$schema": "https://openplayer.dev/schemas/config/v1.json",
  "version": 1,
  "profile": "production",
  "extends": ["bundle://openplayer/base.json"],
  "app": { "id": "com.example.tv", "name": "Example TV", "version": "4.2.0", "tenantId": "example-in" },

  "identity": { "deviceId": { "source": "auto", "persist": true }, "hash": "client" },   // hash: client | server | none (§S10.6)

  "remote": {
    "url": "https://config.example.com/v1/player/${device.platform}/${app.version}.json",
    "refreshIntervalSec": 900, "timeoutMs": 3000,
    "signature": { "required": true }, "onFailure": "cached-then-bundled"
  },

  "security": {
    "trustedKeys": [{ "id": "root-2026", "kid": "root-2026", "alg": "EdDSA", "crv": "Ed25519", "x": "<base64url public key>" }],
    "keysetUrl": "https://config.example.com/v1/keyset.jws",   // operational keys signed by the root key (§S16.2)
    "revokedKids": [],
    "lockedKeys": ["/overlays/fingerprint/enabled", "/compliance/profiles"],
    "screenCapture": "block",                       // block | detect | allow (§S16.6)
    "onCapture": "blackout",                        // pause | blackout | log
    "attestation": { "provider": "auto", "url": "https://api.example.com/v1/attest" },
    "tls": { "pins": [] },
    "allowedHosts": null,                           // e.g. ["*.example.com"] (§S16.3)
    "allowInsecure": false
  },

  "playback": {
    "autoplay": false, "muted": false, "loop": false, "startPosition": null,
    "resume": { "enabled": true, "minPositionSec": 30, "readUrl": "https://api.example.com/v1/resume/${content.id}", "writeUrl": "https://api.example.com/v1/resume", "writeIntervalSec": 15,
                "headers": { "Authorization": "Bearer ${token:api}" } },   // the user is identified by the token, never by the URL (§S4.5)
    "preferredAudioLanguages": ["hi", "en"], "preferredTextLanguages": ["en"],
    "textTrackDefault": "forced-only",              // off | forced-only | on
    "engine": { "web": "auto", "tizen": "auto", "webos": "auto", "linux": "gstreamer" },
    "keepScreenOn": true, "backgroundAudio": false, "pictureInPicture": "auto",
    "autoRetry": { "maxAttempts": 2, "delayMs": [2000, 8000] },   // §S13.4
    "offlineTimeoutSec": 60
  },

  "streaming": {
    "buffer": { "forwardGoalSec": 30, "rebufferGoalSec": 2, "backwardSec": 30,
                "maxMemoryMB": { "default": 200, "tv": 90, "low": 60 } },
    "abr": { "algorithm": "dynamic",               // dynamic | bola | throughput | bba | l2a | lolp | robust-mpc | soda | <plugin> (§S5.1)
             "startBitrateKbps": "auto", "minBitrateKbps": null, "maxBitrateKbps": null,
             "maxHeight": null, "capToViewport": true, "safetyFactor": 0.85, "minSwitchIntervalSec": 4,
             "dataSaver": "off", "eco": false },    // dataSaver: off | cellular | always
    "lowLatency": { "enabled": "auto", "targetLatencySec": 3.5, "maxCatchUpRate": 1.08, "minSlowDownRate": 0.95 },
    "stallWatchdogMs": 2000, "stallMaxRecoveries": 3,
    "retry": { "manifest": { "maxAttempts": 4, "baseDelayMs": 500, "maxDelayMs": 8000 },
               "segment":  { "maxAttempts": 4, "baseDelayMs": 250, "maxDelayMs": 4000 },
               "timeoutMs": { "manifest": 10000, "segment": 15000 } },
    "cdn": { "steering": true, "fallbackBaseUrls": ["https://cdn2.example.com/"], "failoverOn": [404, 410, 429, 500, 502, 503, 504] },
    "requestHeaders": { "X-Client": "openplayer/${player.version}" },
    "urlTokens": { "query": { "hdnts": "${token:cdn}" } },
    "cmcd": { "enabled": true, "version": 2, "transmission": "query", "keys": "all",
              "eventReporting": { "url": "https://cmcd.example.com/v1/report", "intervalSec": 30 } },
    "watermarkAB": { "enabled": false, "mode": "edge", "token": "${token:wm}", "placement": "path" }   // path | header | query (§S6.11)
  },

  "drm": {
    "keySystems": {
      "widevine": {
        "licenseUrl": "https://license.example.com/widevine?ct=${content.id}",
        "certificateUrl": "https://license.example.com/widevine/cert",
        "headers": { "Authorization": "Bearer ${token:drm}" },
        "robustness": { "video": ["HW_SECURE_ALL", "HW_SECURE_DECODE", "SW_SECURE_DECODE"], "audio": ["SW_SECURE_CRYPTO"] },
        "request":  { "format": "raw" },              // raw | json  (json uses "template")
        "response": { "format": "raw" }               // raw | json  (json uses "path" + "encoding")
      },
      "playready": { "licenseUrl": "https://license.example.com/playready", "robustness": ["3000", "2000"],   // "150" is development-only (§S6.3)
                     "customData": "${token:drm}", "headers": {} },
      "fairplay":  { "certificateUrl": "https://license.example.com/fairplay/cert",
                     "licenseUrl": "https://license.example.com/fairplay",
                     "request": { "format": "json", "template": { "spc": "${challenge.base64}", "assetId": "${content.id}" } },
                     "response": { "format": "json", "path": "ckc", "encoding": "base64" },
                     "contentIdFrom": "skd-host" },  // skd-host | skd-full | content.id
      "clearkey":  { "licenseUrl": "https://license.example.com/clearkey", "keys": {} },
      "opencdm":   { "keySystem": "com.widevine.alpha", "licenseUrl": "https://license.example.com/widevine" },
      "omadrm":    { "rightsIssuerUrl": "https://ri.example.com/roap" },
      "wmdrm":     { "licenseUrl": "https://license.example.com/wmdrm" },
      "wiseplay":  { "licenseUrl": "https://license.example.com/wiseplay" }
    },
    "preferred": { "default": ["widevine", "playready", "fairplay", "clearkey"],
                   "tizen": ["widevine", "playready"], "webos": ["playready", "widevine"], "cast": ["widevine", "clearkey"],
                   "edge": ["playready", "widevine"], "safari": ["fairplay"], "xbox": ["playready"],
                   "harmony": ["wiseplay"], "rdk": ["opencdm"] },
    "outputPolicy": { "maxHeightBySecurity": { "hardware": 2160, "software": 1080, "unknown": 720 },
                      "hdcpByHeight": [{ "minHeight": 2160, "hdcp": "2.2" }, { "minHeight": 1080, "hdcp": "1.4" }],
                      "onOutputRestricted": "downgrade" },   // downgrade | error
    "retry": { "maxAttempts": 3, "baseDelayMs": 500, "timeoutMs": 10000 },
    "failoverLicenseUrls": [],
    "vendor": "custom",                               // drmtoday | axinom | doverunner | ezdrm | buydrm | irdeto | verimatrix | custom (§S6.4)
    "audioProtection": "encrypted",                   // encrypted | clear-allowed (§S6.9)
    "keySystemsMapping": {},                          // aliases, e.g. {"com.microsoft.playready": "com.microsoft.playready.recommendation"}
    "provisioningUrl": null,                          // null = platform default (§S6.4)
    "sessionPool": { "enabled": true, "maxSessions": 4, "ttlSec": 600, "reuseAcrossChannels": true },   // false under in-trai-sch10 (§S18.2)
    "rotationGraceSec": 30,
    "renewal": { "url": null, "beforeExpirySec": 60 },
    "compat": {},                                     // per-device workarounds, normally set by platform defaults (§S6.6)
    "concurrency": { "heartbeatUrl": "https://license.example.com/v1/heartbeat", "intervalSec": 60, "onDenied": "stop-with-message",
                     "offlineGraceSec": 300 },
    "offline": { "allowPersistentLicenses": true },
    "casBridge": { "enabled": false, "vendor": "none" }   // none | nagra | irdeto | verimatrix | conax | synamedia | custom
  },

  "overlays": {
    "host": { "scope": "app", "zIndex": 2147483000 },   // player | app | system (§S7.6)
    "defaults": { "font": { "family": "system-ui, 'Noto Sans', sans-serif", "size": "3.2%", "weight": 600 },
                  "color": "#FFFFFF", "opacity": 0.9,
                  "background": { "color": "#000000", "opacity": 0.35, "padding": "0.4%", "radius": 4 },
                  "safeArea": "graphics" },
    "fingerprint": {
      "enabled": true, "template": "${device.idShort}", "idFormat": "base32", "obfuscate": "none", "minChars": 8,
      "schedule": { "intervalSec": 540, "durationSec": 10, "jitterSec": 60, "initialDelaySec": 0 },   // gap ≤ 600 s (§S7.7)
      "layout": { "mode": "random", "hopIntervalSec": 0 },
      "covert": { "enabled": false, "method": "low-alpha-text", "alpha": 0.03 },
      "tamperPolicy": { "action": "pause", "graceMs": 2000 }
    },
    "ticker": { "band": "bottom", "speedPxPerSec": 120, "loops": 3 },
    "ratingCard": { "enabled": true, "style": "default", "durationSec": 10, "position": "top-left", "repeatEveryMin": 0,
                    "afterAdBreak": false, "continuousRatings": [], "sizeDiagonalFraction": null },   // §S18.6
    "protectedRegions": [],                            // e.g. channel-logo areas avoided by non-fingerprint overlays (§S18.2)
    "emergency": { "enabled": true, "audioTone": true },
    "inband": { "dashSchemes": ["https://openplayer.dev/scheme/overlay/v1"], "hlsDateRangeClasses": ["dev.openplayer.overlay"],
                "id3Owners": ["dev.openplayer.overlay"], "tsPrivate": true, "requireSignature": true },
    "proofLog": { "enabled": true, "sink": "compliance" },
    "seizureSafety": { "maxFlashHz": 2 },
    "requireSignatureForApi": false,
    "unrenderableSurface": "prevent",                  // prevent | text-track | receiver | allow (§S7.15)
    "announce": "emergency"                            // never | emergency | all
  },

  "commands": {
    "enabled": true,
    "transports": [
      { "type": "websocket", "url": "wss://cmd.example.com/v1/connect", "headers": { "Authorization": "Bearer ${token:cmd}" } },
      { "type": "poll", "url": "https://cmd.example.com/v1/poll", "headers": { "Authorization": "Bearer ${token:cmd}" }, "intervalSec": 60 }
    ],                                                 // the device is identified by the token and the auth message (§S12.1)
    "ackUrl": "https://cmd.example.com/v1/acks",
    "requireSignature": true, "maxClockSkewSec": 300,
    "allowedTypes": ["overlay.*", "message.*", "emergency.alert", "player.stop", "player.tune", "device.block", "device.unblock",
                     "config.refresh", "logs.upload", "diagnostics.set", "markers.*", "analytics.flush", "ping"]
  },

  "markers": {
    "sources": [{ "type": "manifest" }, { "type": "sidecar", "url": "https://meta.example.com/v1/markers/${content.id}.json", "refreshSec": 10 }, { "type": "commands" }],
    "types": { "goal":    { "icon": "builtin:football", "color": "#00E676", "label": { "en": "Goal", "hi": "गोल" } },
               "wicket":  { "icon": "builtin:cricket",  "color": "#FF5252", "label": { "en": "Wicket" } },
               "chapter": { "icon": null, "color": "#FFFFFF" } },
    "clusterMinPx": 12, "seekOffsetSec": -5, "spoilerFreeDefault": false
  },

  "thumbnails": { "sources": ["manifest", "sidecar"], "url": "https://img.example.com/${content.id}/thumbs.vtt",
                  "preloadWindowSec": 120, "maxCacheMB": 8 },

  "ads": {
    "enabled": true, "mode": "auto",                    // auto | csai | ssai | sgai
    "schedule": { "vmapUrl": "https://ads.example.com/vmap?c=${content.id}&ifa=[IFA]&lat=[LIMITADTRACKING]&gdpr_consent=[GDPRCONSENT]&cb=${random}",   // IAB macros, consent-gated (§S9.2)
                  "breaks": [{ "id": "pre", "offset": "start", "vastUrl": "https://ads.example.com/vast?pos=pre&cb=${random}" },
                             { "id": "mid1", "offset": "00:10:00.000" }, { "id": "post", "offset": "end" }] },
    "vast": { "maxWrapperDepth": 5, "requestTimeoutMs": 4000, "totalTimeoutMs": 8000,
              "mediaPreferences": { "maxBitrateKbps": 6000, "preferStreaming": true } },
    "rules": { "snapback": "last", "noAdsForGroups": ["plan:premium"],   // snapback: last | all | none
               "frequencyCap": { "maxBreaksPerHour": 6, "perCreativePerDay": 3 },
               "minContentBetweenBreaksSec": 480, "allowSeekDuringAd": false, "maxPodDurationSec": 180, "noBootPreroll": false,
               "pauseAds": { "enabled": false, "afterSec": 5, "vastUrl": "https://ads.example.com/vast?pos=pause" } },
    "tracking": { "withCredentials": false },
    "ctv": { "clickBehaviour": "qr" },                 // qr | ignore
    "ssai": { "provider": "generic", "clientSideBeaconing": true,  // generic | mediatailor | google-dai | yospace | broadpeak
              "trackingUrl": null, "fallbackUrl": null },
    "sgai": { "hlsInterstitials": true, "dashAlternativeMpd": true },
    "ima": { "enabled": false }, "omid": { "enabled": false, "partnerName": "OpenPlayer" },
    "loudness": { "normalize": true, "targetLufs": -24 }
  },

  "analytics": {
    "enabled": true,
    "sinks": [
      { "id": "main", "type": "http", "purpose": "analytics", "url": "https://collector.example.com/v1/events", "format": "json", "events": ["*"],
        "batch": { "maxEvents": 50, "maxBytes": 60000, "intervalMs": 10000 }, "compression": "gzip",
        "headers": { "Authorization": "Bearer ${token:analytics}" },
        "queue": { "persist": true, "maxEvents": 5000, "maxBytes": 2097152 } },
      { "id": "compliance", "type": "http", "purpose": "compliance", "url": "https://compliance.example.com/v1/proofs",
        "events": ["*"], "critical": true, "headers": { "Authorization": "Bearer ${token:compliance}" } },
      { "id": "otel", "type": "otlp-http", "purpose": "diagnostics", "url": "https://otel.example.com/v1/logs", "events": ["error"] }
    ],                                                 // a sink receives only events of its purpose (§S10.7)
    "heartbeatIntervalSec": { "vod": 30, "live": 10 },
    "sampling": { "sessions": 1.0, "events": { "timeupdate": 0.0 } },
    "groups": { "static": ["tenant:${app.tenantId}"], "fromHost": true },
    "qoe": { "enabled": true, "model": "op-qoe-1" },
    "privacyMode": "standard",                         // standard | aggregate (§S17.6)
    "abrTrace": { "enabled": false, "sampleRate": 0.01 },
    "session": { "pauseTimeoutSec": 1800, "maxHours": 12 },
    "clock": { "url": null },
    "consent": { "required": true, "default": "denied", "categories": ["analytics", "advertising", "diagnostics"],
                 "necessaryEvents": ["overlay_displayed", "overlay_tamper", "command_rejected", "error"] }
  },

  "logging": { "level": "warn", "console": false, "ringBufferSize": 2000,
               "remote": { "url": "https://logs.example.com/v1/logs", "level": "error" },
               "crash": { "url": "https://crash.example.com/v1/reports" },
               "redact": ["authorization", "token", "hdnts", "spc", "ckc", "challenge"] },

  "ui": {
    "enabled": true, "layout": "auto",                 // auto | mobile | desktop | tv
    "theme": { "tokens": { "color.primary": "#E50914", "opacity.controls": 1.0, "size.icon": 28 },
               "icons": { "set": "default", "baseUrl": "https://cdn.example.com/icons/", "overrides": { "marker.goal": "goal.svg" } },
               "fonts": [] },
    "controls": { "bottomLeft": ["play", "rewind", "forward", "volume", "time"],
                  "bottomRight": ["live", "captions", "audio", "settings", "pip", "cast", "fullscreen"],
                  "center": ["play"], "top": ["title", "close"], "hidden": [],
                  "skipSeconds": { "back": 10, "forward": 10 }, "autoHideMs": 3000 },
    "progressBar": { "thumbnails": true, "chapters": true, "markers": true, "adMarkers": true,
                     "heatmap": { "enabled": false, "url": "https://meta.example.com/v1/heatmap/${content.id}" },
                     "liveDvr": true },
    "i18n": { "locale": "auto", "strings": {} },
    "tv": { "focusStyle": "scale", "seekAcceleration": [10, 30, 60, 120] }
  },

  "accessibility": {
    "captions": { "followSystemStyle": true, "persistUserStyle": true,
                  "style": { "fontFamily": "default", "fontSize": "100%", "fontColor": "#FFFFFF", "fontOpacity": 1,
                             "backgroundColor": "#000000", "backgroundOpacity": 0.75, "windowColor": "#000000", "windowOpacity": 0,
                             "edgeStyle": "none", "edgeColor": "#000000", "position": "auto", "lineSpacing": 1.0 } },
    "audioDescription": { "preferred": false },
    "signLanguage": { "enabled": true, "window": { "position": "bottom-right", "size": "25%" } },
    "reducedMotion": "system", "highContrast": "system", "spokenSubtitles": false
  },

  "parental": { "enabled": false, "ratingSystem": "in-itr-2021", "maxAllowedRating": "UA13", "ageVerification": "host",
                "pin": { "verifyUrl": "https://api.example.com/v1/pin/verify", "headers": { "Authorization": "Bearer ${token:api}" } }, "ratingCards": true },

  "liveTv": { "channelsUrl": "https://meta.example.com/v1/lineup", "epgUrl": "https://meta.example.com/v1/epg/${time.date}",
              "headers": { "Authorization": "Bearer ${token:api}" },   // the lineup is chosen from the token's subscriber
              "bootToLive": false,                     // §S18.8
              "zapping": { "preloadAdjacent": 1, "prefetchLicenses": true, "banner": true },
              "multicast": { "enabled": false, "igmpVersion": 3, "fec": true, "ret": { "enabled": false, "serverUrl": null } } },

  "offline": { "enabled": false, "maxStorageMB": 4096, "licenseRenewBeforeSec": 86400 },

  "privacy": { "consentProvider": "host", "kidsMode": false, "kidsAgeThreshold": 18, "respectDoNotTrack": true, "sendIp": false,
               "vppa": true },                         // §S17

  "compliance": { "profiles": ["in-it-rules-2021", "in-dpdp"], "strict": true },   // §S18; operator STB example: §S18.1

  "experiments": { "abr-v2": { "unit": "session", "variants": { "control": 50, "treatment": 50 } } },   // unit: device | session

  "overrides": [],

  "plugins": [{ "id": "drm-auth", "name": "drmtoday-auth", "options": { "merchant": "example" } }]
}
```

Plugins are referenced by **name** and must be bundled and registered by the host; packages never download and execute remote code (store policies forbid it, and it would defeat signed configuration).

## S5. Engine adapter contract

```ts
interface EngineAdapter {
  readonly id: EngineId;                         // 'openplayer-mse' | 'shaka' | 'media3' | 'avplayer' | 'gstreamer' | …
  readonly capabilities: EngineCapabilities;
  attach(view: PlatformView, services: EngineServices): Promise<void>;
  load(req: EngineLoadRequest): Promise<EngineLoadResult>;      // url, type, startPosition, drm bridge, preferences
  play(): Promise<void>;  pause(): void;  seek(t: number, mode: 'accurate' | 'fast'): Promise<void>;
  setPlaybackRate(r: number): void;  setVolume(v: number): void;  setMuted(m: boolean): void;
  selectVideo(id: string | 'auto'): void;  selectAudio(id: string): void;  selectText(id: string | null): void;
  setAbrConstraints(c: AbrConstraints): void;  setAbrAlgorithm?(a: AbrAlgorithm): void;
  setRequestFilter?(f: RequestFilter): void;   setResponseFilter?(f: ResponseFilter): void;
  setDrmBridge(b: DrmBridge): void;
  snapshot(): EngineSnapshot;                    // position, duration, buffered, seekable, rate, volume, muted, latency, pdt
  stats(): EngineStats;                          // bandwidth estimate, decoded/dropped frames, variant, bytes, decoder name
  unload(): Promise<void>;  destroy(): Promise<void>;
  on(fn: (e: EngineEvent) => void): Unsubscribe;
}

interface DrmBridge {                            // implemented by DrmManager, called by engines
  selectKeySystem(signals: ContentProtectionSignal[]): Promise<KeySystemSelection>;
  getServerCertificate(ks: KeySystemId): Promise<Uint8Array | null>;
  exchange(msg: LicenseMessage): Promise<Uint8Array>;   // license / renewal / release / provisioning
  onKeyStatuses(s: KeyStatus[]): void;
  plan?(): DrmPlan;                                // the load's candidates, robustness and caps (§S6.3, §S6.5)
  confirmKeySystem?(sel: KeySystemSelection): Promise<KeySystemSelection>;  // engines that choose themselves; outside the plan → 4001
  fetchKey?(req: KeyRequest): Promise<Uint8Array>; // HLS AES-128 keys through the pipeline (§S6.1)
}
// selectKeySystem(signals, media?) also takes SelectionMedia (codecs of the playable variants); LicenseMessage carries
// kids, contentId and headers. TypeScript contract: packages/js/core/src/engine/types.ts.
type RequestFilter  = (r: NetRequest)  => NetRequest  | Promise<NetRequest>;   // {type,url,headers,body?,segment?}
type ResponseFilter = (r: NetResponse) => NetResponse | Promise<NetResponse>;
```

**Capability flags** (each engine declares them; the spec defines the fallback when absent):

| Flag | Meaning | Fallback when absent |
|---|---|---|
| `managedStreaming` | our code runs ABR and fetching | use engine ABR with caps only |
| `customAbr` | pluggable ABR algorithm | apply `setAbrConstraints` caps only |
| `networkHooks` | request/response filters on manifests and segments | CMCD via query only if the engine allows URL templates; A/B watermark `edge` mode only |
| `requestTimings` | per-request timing events | QoE uses engine bandwidth estimate only |
| `inbandEvents` | emsg / EventStream / DATERANGE / ID3 surfaced | out-of-band overlays only; log `9003 CAPABILITY_MISSING` once |
| `scte35` | SCTE-35 cues surfaced | SSAI via vendor tracking API only |
| `nativeInterstitials` | engine plays HLS interstitials itself | AdsManager schedules interstitials itself |
| `keyStatusEvents`, `hdcpQuery`, `persistentLicenses` | DRM features | policy degrades to conservative caps |
| `multicast` | UDP/RTP input | channel not playable → `2002 FORMAT_UNSUPPORTED` |
| `secureSurface`, `pip`, `trickPlay`, `lowLatency`, `textRenderingNative`, `cea608` | — | documented per platform |

**Normalised engine events**

| Event | Payload |
|---|---|
| `manifestloaded` | `url, format, isLive, durationSec, variants[], audio[], text[], protection[], timing{requestMs,parseMs}` |
| `tracks` | `video[], audio[], text[]` |
| `variantchange` | `from, to, reason: abr \| manual \| constraint \| drm \| startup`; `constraint` for the first switch after a change of ABR caps (configuration or `setAbrConstraints`) excluded the playing variant — a switch that relaxed caps merely allow stays `abr` |
| `firstframe` | `monoTs`; the first video frame shown after playback started: an engine whose platform renders a frame while buffering or paused reports it once the player plays and a frame has been rendered, whichever comes second, once per load (first-frame callbacks after seeks are not reported) |
| `playing` · `paused` · `waiting` · `seeking{to}` · `seeked{position}` · `timeupdate{position}` · `ratechange` · `volumechange` · `ended` | —; an engine that reports positions periodically sends the current position before `waiting` when it moved since its last report, so the §S3 rule-2 debounce counts from the real last advance |
| `request` | `requestType: manifest\|init\|segment\|license\|certificate\|key\|thumbnail\|other, url, status, startTs, ttfbMs, durationMs, bytes, fromCache, cdnHost, cmsd?` |
| `metadata` | `source: emsg\|eventstream\|daterange\|id3\|scte35\|tsprivate\|interstitial, scheme, value, id, startTime, endTime?, utc?, payload`; per source: `daterange` — one event per tag when the playlist loads, `scheme` = `CLASS` or `urn:openplayer:hls:daterange`, `startTime` = START-DATE minus the wall-clock time of position 0, `payload` = every attribute as strings; `id3` — `scheme` = frame ID, `value` = description or owner; `scte35` — `scheme` = `urn:scte:scte35:2013:bin`, `payload` = the decoded splice command as JSON; `emsg` and `eventstream` — `payload` = message data in base64 |
| `cues` | `trackId, cues[]` |
| `drm` | `kind: challenge\|keystatus\|expiration\|error, …` |
| `bandwidth` | `estimateKbps` |
| `latency` | `latencySec` (live) |
| `error` | `code (§S13), platformCode, message, fatal` |

Every engine MUST convert the in-band events it can see into `metadata` with `startTime` on the presentation timeline and, when derivable, `utc` (from `EXT-X-PROGRAM-DATE-TIME` or DASH `availabilityStartTime` + period start + presentation time).

Contract details (normative): every engine event carries the `generation` of the `load()` that produced it (§S3 rule 14). `load()` emits `manifestloaded` and `tracks`, then resolves; it rejects with an engine error. An engine error with code `2002` makes the player try the next engine. Engines state their preference for a source with `EngineFactory.canPlay(info)`: 0 means it cannot play it, and by convention 100 means native-preferred, 50 MSE and 10 last resort; `playback.engine: "auto"` orders engines by this score, registration order breaking ties, and unknown engine IDs are logged and skipped. Optional adapter methods: `recover(step, attempt)` (without it the player emulates the §S3 rule-3 ladder with seeks) and `addTextTrack`. Engines receive `EngineServices {platform, clock, log, mapError(input, table?), config}`. Engines with request filters get `streaming.requestHeaders`, `Source.headers` and `streaming.urlTokens.query` expanded on every manifest, init and segment request; other engines get headers expanded once at load, and an engine that cannot apply headers (the native element) logs that it ignores them. The TypeScript contract is `packages/js/core/src/engine/types.ts`.

### S5.1 Adaptive bitrate (ABR)

Applies to managed engines and to Media3 (custom track selection and bandwidth meter). Delegated engines that run their own ABR (AVPlayer, Roku, Tizen AVPlay, WinRT, GStreamer `adaptivedemux2`) only receive the caps in rule 4 ("native-managed ABR").

| `streaming.abr.algorithm` | Behaviour | Use |
|---|---|---|
| `dynamic` (default) | Throughput rule at startup, after seeks and at low buffer; BOLA once the buffer is healthy; hysteresis between them as in dash.js `abrDynamic` (the reference implementation, BSD-3) | everything except low-latency live |
| `bola`, `throughput` | one rule alone | testing, special cases |
| `bba` | buffer-based (reservoir + cushion), throughput only at startup | weak devices with coarse timing; the CI baseline every algorithm must beat |
| `l2a` (default whenever low latency is active), `lolp` | low-latency rules for chunked CMAF; the standard rules are never used on LL-DASH/LL-HLS | low-latency live |
| `robust-mpc`, `soda` | optional plugins (`abr-mpc`, `abr-soda`) | smoothness-sensitive TV and sport (SODA) |
| `<plugin id>` | any `AbrPlugin`, learned ABR included | research; never a default |

1. **Throughput estimation:** dual EWMA (fast and slow half-lives; the lower estimate wins). Cache hits (TTFB < 10 ms with throughput > 10 × the estimate) are ignored; for chunked transfer only active-transfer time counts (idle gaps between CMAF chunks are excluded); paced server delivery is tolerated by never letting a single sample drop the estimate by more than 50 %.
2. **Abandonment:** a segment download whose projected completion would drain the buffer below `streaming.buffer.rebufferGoalSec` is abandoned and re-requested from a lower rung.
3. **Dropped frames:** a rung whose dropped-frame ratio exceeds 15 % over 5 s is excluded for the rest of the session.
4. **Caps after the algorithm:** `maxHeight`, `maxBitrateKbps`, `capToViewport` (≤ view size × device pixel ratio, next rung up allowed), DRM security and HDCP caps (§S6.5), data saver (when active, rungs taller than 480 px are excluded), `eco` (cap to the display resolution, prefer hardware-decodable codecs), and `minSwitchIntervalSec` between up-switches. Delegated engines receive the caps through `AVPlayerItem.preferredPeakBitRate`/`preferredMaximumResolution`, `AdaptiveMediaSource.DesiredMaxBitrate`, AVPlay `ADAPTIVE_INFO`, webOS `mediaOption.adaptiveStreaming.maxWidth/maxHeight`, `adaptivedemux2` `max-bitrate`/`max-video-height`, and the Roku equivalents pinned in ROKU-1.
5. **Low-latency catch-up:** playback rate between `lowLatency.minSlowDownRate` and `maxCatchUpRate` steers latency towards `targetLatencySec`.
6. **Evaluation:** `experiments` with `unit: session` assign the algorithm per session and log the arm with every event, so algorithm changes are judged by randomized trials on real telemetry, not by trace replay alone (R1 #4, #7). Trace replay (§S19.7) is the regression gate.

## S6. DRM

### S6.1 Key systems

Config uses stable names; each package maps them to platform strings from `schemas/drm/keysystems.json` (generated into every package). `drm.keySystemsMapping` adds aliases (e.g. `{"com.microsoft.playready": "com.microsoft.playready.recommendation"}`).

| Config name | Key-system string(s) | DASH system ID (`urn:uuid:…`) | Available on | Tracks |
|---|---|---|---|---|
| `widevine` | `com.widevine.alpha` | `edef8ba9-79d6-4ace-a3c8-27dcd51d21ed` | Chrome/Edge/Firefox (software L3 on desktop); Android `MediaDrm` (L1/L3); Android TV, Google TV, Fire OS; Chromecast; Tizen and webOS (EME; Tizen AVPlay too); Roku; RDK/Thunder STBs through OpenCDM (CDM licensed to the device maker); Electron only via castLabs ECS (VMP-signed, no Linux VMP) | WEB, TIZEN, WEBOS, TVWEB, ANDROID, ANDROIDTV, LINUX, ROKU, XPF |
| `playready` | `com.microsoft.playready.recommendation` (SL2000), `com.microsoft.playready.recommendation.3000` (SL3000 hardware), `com.microsoft.playready.recommendation.3000.clearlead` (Firefox), legacy `com.microsoft.playready` (deprecated), `com.chromecast.playready` (deprecated on Cast) | `9a04f079-9840-4286-ab92-e65be0885f95` | Edge (SL2000; SL3000 on capable hardware); Firefox 132+ on Windows (SL2000 disabled on Windows 10); Chrome on Windows 11 (recent versions; SL3000 only with hardware-secure decryption enabled); Windows/Xbox apps (WinRT, Media Foundation); Tizen (Samsung no longer recommends it for new models); webOS; Fire TV and Vega OS (secure path covers video only); Android TV only where the OEM ships the plugin; Roku; PlayStation; RDK via OpenCDM | WEB, TIZEN, WEBOS, TVWEB, ANDROIDTV, LINUX, WINDOWS, ROKU |
| `fairplay` | `com.apple.fps` (standard EME), `com.apple.fps.1_0` (legacy `WebKitMediaKeys`) | `94ce86fb-07ff-4f43-adb8-93d2fa968ca2` | Safari (macOS, iOS, iPadOS, visionOS); AVFoundation on every Apple OS; AirPlay to Apple TV | WEB (Safari), APPLE, XPF |
| `clearkey` | `org.w3.clearkey` | `e2719d58-a985-b3c9-781a-b030af78d30e` (DASH-IF ClearKey); `1077efec-c0b2-4d02-ace3-3c1e52e2fb4b` (W3C common PSSH) | Chrome, Edge, Firefox; Android (`C.CLEARKEY_UUID`); WPE/WebKitGTK via Thunder; HarmonyOS reference plugin (`com.clearplay.drm`); Safari through software decryption (WebCrypto) in the OpenPlayer MSE engine; Apple native in the APPLE-8 sample-buffer engine (DASH) | all |
| `hls-aes-128` | not a key system: HLS `METHOD=AES-128` / `SAMPLE-AES` with `KEYFORMAT="identity"` or no `KEYFORMAT` | — | every HLS engine; key URIs are fetched through the license pipeline as request type `key` (§S6.4), so tokens and filters apply | all HLS-capable tracks; tracked separately from ClearKey in vectors and capability reports (signalling and key exchange differ: RFC 8216 section 4.3.2.4 versus the W3C Clear Key protocol) |
| `opencdm` | delegates to the systems installed in Thunder's OCDM plugin | of the delegated system | RDK-V and other Thunder/WPE STBs | LINUX |
| `wiseplay` | HarmonyOS DRM Kit name `com.wiseplay.drm`; EME `com.huawei.wiseplay` where a browser exposes it | `3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c` (the ChinaDRM system ID; WisePlay is ChinaDRM-based — the DASH-IF registry lists this UUID only as ChinaDRM, so WisePlay's use of it is confirmed against Huawei documentation in HARMONY-2) | HarmonyOS NEXT (DRM Kit); Huawei Android devices (`MediaDrm`) | HARMONY, ANDROID |
| `omadrm` | — (no EME) | `644fe7b5-260f-4fad-949a-0762ffb054b4` (registered as "CMLA (OMA DRM)") | legacy devices with an OMA DRM 2.x agent | plugin |
| `wmdrm` | — (no EME) | — | Windows only, legacy protected ASF (WMV/WMA) | WINDOWS plugin |
| `marlin` | — | `5e629af5-38da-4063-8977-97ffbd9902d4` | some Japanese/European TVs and STBs | plugin |
| `chinadrm` | vendor CDM | `3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c` (GY/T 277-2019; integration GY/T 334-2020; compliance testing GY/T 335-2020) | Chinese TVs/STBs certified by the ChinaDRM Lab | plugin |
| CAS | vendor | vendor `CA_system_id` | operator STBs | LINUX, ANDROIDTV (via `drm.casBridge`, §S6.10) |

**HLS AES-128 keys** (`EXT-X-KEY METHOD=AES-128`) are fetched through the license pipeline as request type `key`, with the settings of `drm.keySystems["hls-aes-128"]` (headers and token providers, the generic key-system shape), the request and response filters, and the transport rules of §S6.4 step 5 with `drm.retry` and no failover list; they leave `streaming.retry`. A failed key request is `4004` (4xx) or `4003` (network error, 5xx). Engines that fetch keys themselves (native HLS in Safari) cannot apply this.

### S6.2 Protection signalling

| Source | What every engine reads |
|---|---|
| DASH MPD | `ContentProtection@schemeIdUri="urn:mpeg:dash:mp4protection:2011"` (`@value` `cenc`/`cbcs`, `cenc:default_KID`); per-system `ContentProtection@schemeIdUri="urn:uuid:<id>"` with `cenc:pssh`, PlayReady `mspr:pro`, license URL `dashif:Laurl` (also legacy `ms:laurl`, `clearkey:Laurl`) |
| ISO-BMFF | `pssh` in `moov`/`moof`; `tenc` (default KID, IV size, pattern); `senc`/`saiz`/`saio`; `sgpd`+`sbgp` (`seig`) for key rotation |
| HLS | `EXT-X-KEY` / `EXT-X-SESSION-KEY`: `METHOD=AES-128 \| SAMPLE-AES \| SAMPLE-AES-CTR`; `KEYFORMAT="com.apple.streamingkeydelivery"` (FairPlay, `skd://` URI), `"urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"` (Widevine, `data:` URI with PSSH), `"com.microsoft.playready"` (PlayReady Object), `"identity"` (AES-128). `EXT-X-SESSION-KEY` allows license requests before media playlists load. |
| MPEG-TS | HLS SAMPLE-AES; DVB-CSA scrambling only through the CAS bridge |

- **Packaging recommendation** (produced by BE-7): CMAF `cbcs` (AES-CBC, 1:9 pattern), one encryption for FairPlay, Widevine and PlayReady, referenced by both DASH and HLS manifests; separate keys for audio, SD, HD and UHD; `cenc` variants only for clients that predate `cbcs`: TV models whose PlayReady client predates it (the per-model list is produced in TIZEN-2/WEBOS-2) and Android 7.0 (API 24), where Widevine supports only `cenc` (Media3 lists Widevine `cbcs` from API 25). ClearKey on Android uses DASH `cenc`. Vectors that need `cbcs` declare it as a required capability, so devices without it report them as not applicable instead of failing (§S19.1).
- **License URL precedence:** `Source.drm` › `drm.keySystems` › manifest (`dashif:Laurl`, PlayReady Object `LA_URL`); none → `4009 DRM_LICENSE_URL_MISSING`. Renewals use `drm.renewal.url` first; provisioning and individualisation use `drm.provisioningUrl`, else the URL the engine gives (none → `4007`). Inline ClearKey keys (`drm.keySystems.clearkey.keys`) are answered locally.

### S6.3 Key-system selection (normative)

```
selectKeySystem(content, cfg, platform):
  M ← systems signalled by the content (ContentProtection / KEYFORMAT / PSSH system IDs);
      generic cenc/cbcs without per-system signalling ⇒ every configured system
  C ← systems configured in drm.keySystems ∪ Source.drm
  P ← drm.preferred resolved with the device key chain (§S1 "Per-platform maps"; e.g. "web-edge" → "edge" → "web" → "default")
  order ← (P ∩ M ∩ C) in P order, then ((M ∩ C) \ P) in manifest order
  for ks in order:
    for cand in candidates(ks, cfg[ks]):          // strongest first, see below
      for scheme in encryption schemes of the playable variants (cbcs before cenc unless the compat table says otherwise):
        if platform.probe(cand.keySystemString, codecs of those variants, cand.videoRobustness, cand.audioRobustness,
                          scheme, sessionTypes, persistentState):
          return { keySystem: ks, keySystemString, videoRobustness, audioRobustness, encryptionScheme: scheme,
                   securityLevel: hardware | hardware-crypto | software | unknown }
  raise 4001 DRM_NO_SUPPORTED_KEY_SYSTEM
```

**Candidates** (normative), in order:
- **Widevine:** every pair (video level, audio level) from `robustness.video` × `robustness.audio`, video-major, each list strongest first. A missing list contributes one empty string (no robustness requested).
- **PlayReady:** one candidate per entry of `robustness` (`3000`, `2000`; `150` is rejected under any compliance profile), each mapped to its key-system string on web (below) with empty robustness; native platforms map the level to their own API.
- **FairPlay, ClearKey, OpenCDM, WisePlay and plugins:** one candidate with empty robustness (WisePlay maps `drm.keySystems.wiseplay.securityLevel` — `sw-crypto`, `hw-crypto` or `enhanced-hw-crypto` — when set, to the DRM Kit level).
- `sessionTypes` is `["temporary"]`, or `["persistent-license"]` for offline playback (§S6.8); `persistentState` is `"optional"`, or `"required"` for persistent licenses.

| Platform | Probe |
|---|---|
| Web / TV web | `navigator.requestMediaKeySystemAccess(ks, [{initDataTypes, videoCapabilities:[{contentType, robustness}], audioCapabilities, persistentState, sessionTypes}])`; plus `navigator.mediaCapabilities.decodingInfo({type:'media-source', video, keySystemConfiguration})` where available (Chromium 80+, Firefox 129+, not Safari) for `smooth`/`powerEfficient` |
| Android | `MediaDrm.isCryptoSchemeSupported(uuid, mime, securityLevel)` (API 29+) else `isCryptoSchemeSupported(uuid)`; `getMaxSecurityLevel()`; property `securityLevel` |
| Apple | FairPlay is available on devices (not in the Simulator) |
| Windows | `PlayReadyStatics.CheckSupportedHardware(PlayReadyHardwareDRMFeatures.HardwareDRM \| HEVC \| Aes128Cbc)` (check `UniversalApiContract` v5 before `Aes128Cbc`) |
| Tizen / webOS | EME probe in the web runtime; AVPlay support from the model capability table (TIZEN-2) |
| RDK / Linux | `opencdm_is_type_supported(keySystem, mimeType)` |
| HarmonyOS | `drm.isMediaKeySystemSupported(name, mime, level)` |
| Roku | `roDeviceInfo.GetDrmInfoEx()` |

Probe results are cached for the process per (key-system string, video codec, audio codec, video robustness, audio robustness, encryption scheme, session type, persistent state) and reported once in `capability_report`. Security levels are reported uniformly: Widevine L1/`HW_SECURE_ALL`/`HW_SECURE_DECODE` → `hardware`; `HW_SECURE_CRYPTO` and Widevine L2 → `hardware-crypto`; an empty Widevine robustness → `unknown`; L3/`SW_SECURE_*` → `software`; PlayReady SL3000 → `hardware`, SL2000 → `software`; FairPlay on device → `hardware`; HarmonyOS `ENHANCED_HW`/`HW_CRYPTO` → `hardware`, `SW_CRYPTO` → `software`.

**Web probe** (EME): one configuration per candidate and encryption scheme; a baseline `avc1.42E01E` type when the codecs are unknown; `encryptionScheme` only when the content names one; `distinctiveIdentifier: optional`. Without a platform probe (scripted runs) every candidate counts as supported. PlayReady level `150` means `com.microsoft.playready.recommendation` with robustness `150` and is dropped under any compliance profile. ClearKey reports `software`.

- **PlayReady levels on web** are selected by the key-system string, not by robustness: level `3000` → `com.microsoft.playready.recommendation.3000` (empty robustness); `2000` → `com.microsoft.playready.recommendation`; `150` is development-only and rejected by every compliance profile.
- **Encryption scheme:** each probed capability carries `encryptionScheme` (`cenc`, `cbcs`, `cbcs-1-9`). Some browsers ignore the field, so the result is cross-checked against the platform capability table (browser/OS version → schemes) before `cbcs` variants are kept.
- The license URL used is always the one configured for the key system actually selected; a PlayReady challenge sent to a Widevine URL fails.

### S6.4 License exchange (normative)

1. **Messages** from the CDM are normalised to `{type: license-request | license-renewal | license-release | individualization-request | provisioning, keySystem, sessionId, kids[], message}`.
2. **Server certificate**: if `certificateUrl` is set, fetch once per key system and cache 24 h (memory + storage). Mandatory for FairPlay; recommended for Widevine (privacy mode).
3. **Build the request**: `POST` to the templated `licenseUrl`; body = raw message (`request.format: raw`) or JSON from `request.template` (`${challenge.base64|base64url|hex}`, `${content.id}`, `${token:…}`); headers = config headers + token providers. Per system:
   - Widevine: `Content-Type: application/octet-stream`.
   - PlayReady: the EME message is UTF-16 XML (`PlayReadyKeyMessage`): base64-decode `<Challenge>` as the body and apply its `<HttpHeaders>` (`Content-Type: text/xml; charset=utf-8`, `SOAPAction`). `customData` is passed where the platform supports it (Tizen AVPlay `SetProperties` → `CustomData`; WinRT `PlayReadyLicenseAcquisitionServiceRequest.ChallengeCustomData`), otherwise as the header/query the license server expects.
   - FairPlay: SPC raw or JSON (`spc`, `assetId`); content ID from `contentIdFrom` (default `skd-host`).
   - ClearKey: `{"kids":["<base64url>"],"type":"temporary"}` → JWK Set `{"keys":[{"kty":"oct","kid":"…","k":"…"}],"type":"temporary"}` (base64url, no padding).
4. **Filters**: request filters (plugins, `drm.setRequestFilter`) run last before sending; response filters first after receiving.
5. **Transport**: timeout `drm.retry.timeoutMs` (10 s); network errors, 408, 429, 5xx retried up to `maxAttempts` (3) with `500 ms·2ⁿ ± 20 %`, honouring `Retry-After` (≤ 30 s); 401/403 → refresh the token provider once and retry once; then the next `drm.failoverLicenseUrls` entry (one list, used for whichever key system was selected); then fail.
6. **Unwrap**: `response.format: raw`, or `json` with `path` (dot path) + `encoding` (`base64 | base64url | hex | raw`). JSON responses MAY carry `op.overlays` (license piggyback, §S7.5; the location is `response.overlaysPath`, default `op.overlays`), `op.policy` (`maxHeight`, `expiresAt`, `renewAfterSec`) and `op.fingerprintToken` (§S6.11).
7. **Apply**: `session.update(license)`; `latency_ms` = message → update resolved; emit `drm_license_received`.
8. **Errors**: 4xx after retries → `4004 DRM_LICENSE_REJECTED`; network/5xx after failover → `4003 DRM_LICENSE_NETWORK`; CDM rejects the license → `4005 DRM_LICENSE_INVALID`. Falling back to the next key system from §S6.3 is allowed only before the first frame.
9. **Provisioning / individualisation** (Android provisioning, PlayReady individualisation) use the same pipeline against the platform default URL unless `drm.provisioningUrl` is set.
10. **Vendor presets** (`drm.vendor`) set only request/response formats and header names; secrets always come from token providers:

| Preset | Authentication carried by the player |
|---|---|
| `drmtoday` (castLabs) | `x-dt-custom-data` (base64 custom data) or an upfront JWT; FairPlay body `spc=<urlencoded base64>` |
| `axinom` | `X-AxDRM-Message` (HS256 JWT signed by the operator backend) |
| `doverunner` (PallyCon) | `pallycon-customdata-v2` (base64 JSON token) |
| `ezdrm` | account `pX` parameter in the URL; authorisation via the operator's callback |
| `buydrm` (KeyOS) | `customdata` (base64 authentication XML) |
| `irdeto`, `verimatrix` | vendor token fields (pinned in G1 against vendor test accounts) |
| `custom` (default) | whatever `headers`, `request.template` and `response` describe |

**Pipeline details** (normative). Step 2: certificates are cached per key system and URL template; a failure is fatal `4002` for FairPlay and a recoverable `4002` otherwise (playback continues without the certificate). Step 3: ClearKey requests use `Content-Type: application/json`; in a JSON `request.template` every string value is a macro template inserted as a JSON string, other values and member names are copied. Step 4: request filters run plugins first, then the API filter; response filters run the API filter first, then plugins, on every response before its status is evaluated; a filter that throws gives `4003` (`4002` for certificates). Step 5: `Retry-After` (seconds or HTTP date) replaces the backoff, capped at 30 s; a 401/403 triggers one token refresh (`TokenProvider` `refresh: true`) and one immediate retry per message, not counted against `maxAttempts`; failover follows only failures that stay retryable, for licences and renewals; any other status fails at once. Step 6: a response that cannot be unwrapped is `4005`. Step 7: where the engine applies the licence itself, latency ends at the hand-over. Step 8: 408 or 429 that exhaust the attempts give `4004`. Backoff jitter comes from the CSPRNG, never from the seeded test generator.

### S6.5 Key status and output policy

- Normalised statuses: `usable`, `usable-in-future`, `status-pending`, `output-restricted`, `output-downscaled`, `expired`, `released`, `internal-error`.
- `output-restricted` on a video key → remove variants using that KID from ABR; if none remain, apply `drm.outputPolicy.onOutputRestricted`: `downgrade` (keep variants whose keys are usable) or `error` (`4010 DRM_OUTPUT_RESTRICTED`, fatal).
- `expired` → renewal (§S6.6); live → new license; otherwise `4011 DRM_KEY_EXPIRED`. `internal-error` → recreate the session once, then `4012`.
- **Proactive caps** (prevent black screens instead of reacting): `maxHeightBySecurity` caps ABR by the achieved security level; `hdcpByHeight` removes variants whose HDCP requirement the current output cannot meet. HDCP comes from `MediaKeys.getStatusForPolicy({minHdcpVersion})` (Chromium 73+, Firefox 128+), `MediaDrm.getConnectedHdcpLevel()` (Android API 28+), Apple `isOutputObscuredDueToInsufficientExternalProtection` (observe → downgrade), PlayReady output-protection errors on Windows (HDCP is enforced against the least capable connected monitor) and platform enforcement on TVs/STBs. Re-evaluate on display changes (HDMI hot-plug, external monitor, AirPlay).
- The license server stays the authority (principle 3); client caps only improve the experience.
- Cap details: the `maxHeightBySecurity` entry of the achieved level applies (`hardware-crypto` counts as `hardware`); the `hdcpByHeight` cap is the lowest `minHeight` the output's HDCP cannot meet, minus 1; `op.policy.maxHeight` of the last licence also caps. `output-restricted` under `onOutputRestricted: error` is fatal `4010`, under `downgrade` a recoverable `4010` once per load. `expired` is fatal `4011` on VOD and a warning `4011` on live. A second `internal-error` for the same key gives `4012`.

### S6.6 Sessions, preloading and renewal

- One session per KID set; `multiSession` when tracks use different keys or keys rotate.
- **Session pool** (`drm.sessionPool`): up to `maxSessions` sessions kept for `ttlSec` after use and reused by (key system, KID set) for zapping, `preload()`, ad breaks sharing keys, and restarts. With `liveTv.zapping.prefetchLicenses`, licenses for adjacent channels are requested ahead from `EXT-X-SESSION-KEY` / MPD PSSH.
- **MediaKeys lifetime**: reused across loads by default; per-device compat flags (`drm.compat.recreateMediaKeysOnLoad`, `singleSessionPerKey`, `closeSessionsOnUnload`, `disableMediaKeysAttachmentLock`) come from each platform's compat table (one file per workaround, §S19.6).
- **Key rotation**: a new PSSH (in `moof`, `emsg` or the manifest) opens a new session; old sessions close after `drm.rotationGraceSec` (30).
- **Renewal**: CDM-initiated `license-renewal` messages go to `drm.renewal.url` (default: the license URL); policy-driven renewal at `expiration − renewal.beforeExpirySec`.
- **Release**: `close()` on unload; persistent-usage sessions call `remove()`; close errors are ignored on devices flagged in compat tables (`drm.compat.ignoreCloseErrors`).
- **Session loss**: when a session closes with reason `hardware-context-reset` (sleep, HDMI change) or `resource-evicted`, MediaKeys and sessions are rebuilt and playback resumes at the current position without an error screen (logged as `drm_session_rebuilt`).
- **`prefetchLicense(source)`**: a full licence prefetch happens only for ClearKey (kept in the session pool); for other systems it selects the key system and fetches the server certificate, and the licence waits for `load()`, because it needs a CDM session.
- **Fresh license per channel change**: when `drm.sessionPool.reuseAcrossChannels` is false (forced by the TRAI IPTV profile, §S18.2), the pool may pre-create sessions and pre-fetch *new* licenses for adjacent channels, but a license is never reused after a channel change.

### S6.7 Concurrency and entitlement heartbeat

When `drm.concurrency.heartbeatUrl` is set: `POST {session_id, device_id, user_id (hashed per §S10.6), content_id, state, position_s, ts}` every `intervalSec` while playing or paused, authenticated through the `drm` token provider. Response `{"allow": true, "ttlSec": 120, "message": null, "fingerprintToken": null}`. `allow: false` → `onDenied`: `stop-with-message` (default) / `pause` / `log`, event `concurrency_denied`, error `4020 DRM_CONCURRENCY_LIMIT`. If the network is down, playback continues for `offlineGraceSec` (300), then stops. For premium live, prefer short license durations with renewal, which the license server enforces. The schedule starts when playback starts and again at later `playing`, and stops at unload, end of media and fatal errors; requests carry `Authorization: Bearer <token>` from the `drm` token provider when one is registered; a network error, a non-2xx status or an unparsable answer counts as a failed heartbeat. `4020` is fatal under `stop-with-message`, recoverable (the player pauses) under `pause`, and a warning under `log`. Request details: `state` ∈ `playing` \| `paused` \| `buffering` \| `seeking`; `user_id`, `content_id` and `position_s` are required and may be null; an optional `device_mac` is sent only under `in-trai-sch10` (§S18.2). The next heartbeat is sent after `min(intervalSec, ttlSec)`; the offline grace counts from the first failed heartbeat, then `4021`; a null `message` means the localised `error.concurrency` text; a null `fingerprintToken` keeps the previous token. Schemas: `schemas/drm/drm-heartbeat-*.schema.json`.

### S6.8 Offline licenses

| Platform | Mechanism |
|---|---|
| Web | EME `persistent-license` sessions only where the browser still issues them. Desktop Chrome's Widevine (and therefore Electron) stopped issuing persistent licenses in Chrome 140 (Sep 2025), so desktop web offline is effectively unavailable (`9002`); the Android and Apple packages are the offline path |
| Android | Media3 `OfflineLicenseHelper` + `DownloadService` (+ `WorkManagerScheduler`); key set ID stored with the download |
| Apple | persistable keys (`respondByRequestingPersistableContentKeyRequestAndReturnError()`, `persistableContentKey(fromKeyVendorResponse:options:)`); downloads via `AVAssetDownloadURLSession` (not on tvOS) |
| Windows | persistent PlayReady licenses (bound to the graphics card: re-acquire after `4040`) |
| HarmonyOS | DRM Kit offline keys (`MEDIA_KEY_TYPE_OFFLINE`) |
| Tizen, webOS, Roku, Linux/RDK | not in v1 (`9002`) |

Stored record `{downloadId, contentId, keySystem, keySetId, kids, licenseExpiresAt, playbackWindowSec, licenseUrl}`; renewed `offline.licenseRenewBeforeSec` before expiry when online; deleting sends `license-release`, then `remove()`.

### S6.9 Per-system notes

- **Widevine**: L1 (`HW_SECURE_ALL`) needs a secure surface (Android `SurfaceView`, never `TextureView`); desktop browsers are L3 and capped by `maxHeightBySecurity.software`.
- **PlayReady**: SL3000 on Windows needs a license with minimum security level 3000 and HDCP on every connected monitor; Firefox on Windows 10 accepts only SL3000; Chrome on Windows 11 offers `…recommendation` and, with hardware-secure decryption enabled, `….3000`. Several hardware paths (Windows SL3000, Fire TV, Vega OS) decrypt only video in the secure path, so audio uses its own key under a lower-security license. Clear audio is allowed only with `drm.audioProtection: "clear-allowed"` for devices that cannot decrypt audio at all; encrypted audio is the default because clear audio is a documented extraction route (R1 #14).
- **FairPlay** (Apple native): `AVContentKeySession(keySystem: .fairPlayStreaming)` + `addContentKeyRecipient(asset)` → delegate `contentKeySession(_:didProvide:)` → `makeStreamingContentKeyRequestData(forApp:contentIdentifier:options:)` (SPC) → license server → `processContentKeyResponse(AVContentKeyResponse(fairPlayStreamingKeyResponseData:))` (CKC); prefetch with `processContentKeyRequest(withIdentifier:initializationData:options:)`. FairPlay recipients are only `AVURLAsset`/`AVFragmentedAsset`, so **protected content on Apple always plays through AVPlayer from HLS**; the APPLE-8 sample-buffer engine handles clear and ClearKey content only. Safari: standard EME `com.apple.fps`; legacy `WebKitMediaKeys` (`com.apple.fps.1_0`) for old Safari.
- **ClearKey**: tests, CI and non-premium content. Inline keys (`drm.keySystems.clearkey.keys`) fail validation when any compliance profile is active.
- **OpenCDM**: RDK OCDM API (`opencdm_create_system`, `opencdm_construct_session`, `opencdm_session_update`, `opencdm_gstreamer_session_decrypt`) behind GStreamer decryptor elements chosen by registry rank; WPE WebKit EME also routes to OCDM; the CDMs are licensed to the STB vendor.
- **WisePlay**: HarmonyOS DRM Kit: `drm.createMediaKeySystem(name)` → key session → request/response → on the player's `mediaKeySystemInfoUpdate`, `getMediaKeySystemInfos()` → `setDecryptionConfig(session, secureVideoPath)` (names pinned in HARMONY-2).
- **OMA DRM** (legacy plugin): integrator-supplied agent behind `DrmSystemPlugin`; reference integration only where a device still ships an OMA agent (Android `android.drm.DrmManagerClient`, deprecated since API 30).
- **Windows Media DRM** (legacy plugin, Windows only): Microsoft documents WMDRM as deprecated in favour of PlayReady and retired its legacy DRM services in 2024. The `wmdrm` plugin detects WMDRM-protected ASF (WMV/WMA), tries playback through whatever system components remain (a WINDOWS-2 spike establishes what still plays on Windows 10/11 with existing licences), and otherwise fails with `9002` and a link to the migration guide (re-encode from masters to CMAF + PlayReady).
- **Marlin, ChinaDRM**: `DrmSystemPlugin` interface only, shipped when a partner supplies an implementation.

```ts
interface DrmSystemPlugin {                      // registered via OpenPlayer.registerPlugin
  readonly id: string;                           // 'marlin' | 'chinadrm' | 'omadrm' | 'wmdrm' | vendor id
  readonly systemIds: string[];                  // DASH system UUIDs handled
  isSupported(ctx: PlatformContext): Promise<boolean>;
  createSession(init: { initData: Uint8Array; initDataType: string; kids: string[] }): Promise<DrmPluginSession>;
}
interface DrmPluginSession { onMessage(cb: (m: LicenseMessage) => void): void; update(license: Uint8Array): Promise<void>; close(): Promise<void>; }
```

### S6.10 CAS bridge (operator STBs)

```ts
interface CasBridge {
  readonly vendor: 'nagra' | 'irdeto' | 'verimatrix' | 'conax' | 'synamedia' | 'custom';
  init(ctx: { deviceId: string; options: object }): Promise<CasInfo>;  // options = drm.casBridge.options; returns chip/card ID, CA_system_ids, versions
  canDescramble(service: { caSystemIds: number[]; url: string }): boolean;
  attach(engine: EngineHandle, service: ServiceInfo): Promise<void>;   // route ECM/EMM PIDs, set descrambler
  onEvent(cb: (e: CasEvent) => void): void;      // fingerprint | osd | mail | forced-message | blacklist | entitlement | error
  getEntitlements?(): Promise<Entitlement[]>;
  detach(): Promise<void>;
}
```

| CAS event | OpenPlayer action |
|---|---|
| fingerprint (ECM- or EMM-based) | overlay command `kind: fingerprint`, `scope: content` (ECM) / `global` (EMM), `source: cas` |
| OSD / scroll / forced message / mail | `osd` / `ticker` / `forced-message` / `message.mail` |
| blacklist / unblacklist | `device.block` / `device.unblock` |
| entitlement error | `4030 CAS_NOT_ENTITLED` with the vendor code in `platformCode` |

Rendering, proof logging and tamper checks are therefore identical for CAS-driven and OTT-driven fingerprints.

### S6.11 Forensic watermarking hooks

- **A/B segment watermarking** (server-side, studio grade). Two invisibly different variants (A/B) of each segment exist; the per-session sequence of choices encodes the payload.
  - `edge` mode (default; ETSI TS 104 002, DASH-IF forensic A/B watermarking): the CDN edge picks A or B per segment from a CBOR watermark token (WMT; CWT claims `wmver` … `wmkeyver`) that the operator's backend issues per session. `streaming.watermarkAB.placement`: `path` (default — the manifest URL carries `/wmt:<token>/`, relative segment URLs inherit it, so it works with every engine and needs no request hooks), `header` (`Authorization`; needs `networkHooks`) or `query` (`?wmt=`).
  - Payload capacity: with one A/B bit per 2 s segment, a single leaker is identified within minutes, while collusion-resistant (Tardos) codes against a few colluders need on the order of an hour of segments; live sport therefore also needs dynamic tracing on the pirate feed (R1 #12).
  - `client` mode: the manifest lists both variants; managed engines choose per segment via a vendor plugin `WatermarkSequencer.variantFor(segmentNumber, representationId) → 'A' | 'B'`.
  - Vendors (Irdeto TraceMark, NAGRA NexGuard, Synamedia ContentArmor, Verimatrix Streamkeeper, Viaccess-Orca, castLabs) integrate through config + plugins; no proprietary code in the repository.
  - P2P delivery MUST be disabled when watermarking is enabled.
- **Client-side watermark SDKs** (e.g. NexGuard QuickMark push/pull): plugin `ClientWatermarkProvider { start(ctx), setToken(token), stop() }` rendering in the fingerprint layer (`visibility: covert`, `method: vendor`). The provider registers under plugin ID `client-watermark`, which runtime guards test with `{"contains": [{"ptr": "/plugins"}, "client-watermark"]}` (§S18.2).
- **Token delivery**: the concurrency heartbeat or a JSON license response may return `fingerprintToken`; it is passed to the provider and exposed as macro `${wm.token}` for fingerprint templates.
- **CDN access tokens:** CTA-5007-B Common Access Tokens are carried like any URL token (`streaming.urlTokens`); when the CDN returns a renewed token, the player uses it for the following requests.

### S6.12 DRM conformance vectors

ClearKey vectors run everywhere against the project's own license server (BE-6; in G1 the licence fixture of `tools/test-streams`, which returns the keys it holds — a subset when some KIDs are unknown — 403 when none is known, 400 for a malformed request, and 401 with `WWW-Authenticate: Bearer` when a required token is missing or wrong). In G1 they use `dash-clearkey-cenc` and `dash-clearkey-cbcs` (one published test key each); `cbcs` vectors require `encryptionScheme:clearkey.cbcs`, so platforms whose ClearKey decrypts `cenc` only (Android) report them as not applicable (§S6.2). PlayReady runs against Microsoft's public test server (`https://test.playready.microsoft.com/service/rightsmanager.asmx?cfg=(kid:…,sl:3000)`; keys derive from the published test key seed). Widevine runs against a partner's or multi-DRM vendor's test service: Google's UAT server needs a provider account, and Google's hosted Widevine Cloud License Service closes on 13 Apr 2027, so nothing in the project may depend on it. FairPlay credentials are granted only to teams running a consumer streaming service, so FairPlay vectors run in a DRM partner's or operator's lab. Vectors cover multi-key, key rotation, output-restricted (license demanding HDCP 2.2 on a lab display without it), renewal and expiry, concurrency denial, license failover, `429 Retry-After`, session reuse on zapping, and offline license expiry.

## S7. Overlays: OSD, ECM/EMM fingerprinting, sprites

### S7.1 Overlay kinds

| `kind` | Purpose | Typical source | Dismissal |
|---|---|---|---|
| `fingerprint` | Identify the subscriber/device on screen (overt) or invisibly (covert) | ECM-class in-band event, EMM-class command, local schedule, CAS bridge | never |
| `osd` | Operator message box at a fixed or preset position | command, API | per `behavior.dismissible` |
| `ticker` | Scrolling text band ("scroll message") | command | never while running |
| `marquee` | Text scrolling inside a bounded box | command, API | per `behavior.dismissible` |
| `forced-message` | Message that must be acknowledged (payment reminder, service notice) | command | only by acknowledgement |
| `mail` | Stored inbox message; shows a badge, opened from the UI | command | user reads/deletes |
| `emergency` | Emergency/disaster alert banner, optional tone | command, in-band | at expiry |
| `sprite` | Animated sprite-sheet graphic (animated logo, goal celebration, sponsor animation) | command, API, in-band | per `behavior.dismissible` |
| `image` | Static image (channel logo/DOG, sponsor bug) | config, command | per `behavior.dismissible` |
| `qr` | QR code (call to action, or session code for anti-piracy) | command, API | per `behavior.dismissible` |
| `rating-card` | Age rating + content descriptors at programme start (§S18) | automatic from `Source.rating` | after its window |
| `countdown` | Countdown to a time ("Kick-off in 04:59") | command | at zero or expiry |

### S7.2 ECM-class and EMM-class — how CAS semantics map to OpenPlayer

- In a DVB/IPTV conditional-access system, **ECMs** travel with a service and are processed by every receiver tuned to it, so an ECM-based fingerprint appears for *everyone watching that channel*. **EMMs** are addressed to a card/STB, a group or everyone, independent of what is being watched, so an EMM-based fingerprint or OSD is *targeted*.
- **ECM-class overlay** (`scope: "content"`): an overlay command carried **in-band** in the stream (DASH event, HLS `EXT-X-DATERANGE`, ID3, MPEG-TS private section) or scheduled against a channel ID. Every viewer of that content sees it at that media time. It ends when the content changes.
- **EMM-class overlay** (`scope: "global"`): an overlay command delivered **out-of-band** over the command channel (§S12) to devices, users, subscribers, households, groups, regions or everyone. It shows regardless of content and, with `persistAcrossUi`, over menus and the EPG. Remaining instances persist across restarts (like CAS EMMs stored in the STB).
- **CAS-native** (STBs with a real CAS): the CAS-bridge plugin converts the vendor's ECM/EMM fingerprint, OSD, mail and blacklist callbacks into the same overlay commands, so rendering, proof logging and compliance checks are identical.
- **Local schedule**: `overlays.fingerprint.schedule` makes the client generate a periodic fingerprint on its own (apps without backend integration). Proofs are still logged. Rules: `jitterSec` must be smaller than `intervalSec` (otherwise the layer is rejected with `7001`); `layout.mode` is `random` or `random-hop` (`hopIntervalSec` ≥ 1 for `random-hop`); `idFormat` sets the 12 characters of `${device.idShort}` — `base32` (default, §S4.5), `hex` (upper-case hex of the digest) or `decimal` (the first 8 digest bytes as a big-endian integer modulo 10¹², with leading zeros); `covert.alpha` is 0.02–0.08; `obfuscate` has the single value `none` in 1.0.

### S7.3 Overlay command — wire format

camelCase fields, kebab-case enums; canonical form for signing is the JSON Canonicalization Scheme (JCS, RFC 8785) of the object without `sig`.

```jsonc
{
  "id": "fp-ch101-20261218-1000",            // required, unique per issuer
  "kind": "fingerprint",                      // §S7.1
  "scope": "content",                         // content = ECM-class | global = EMM-class
  "visibility": "overt",                      // overt | covert
  "target": {                                 // EMM-class only (ignored in-band)
    "all": false, "devices": [], "users": [], "subscribers": [], "households": [],
    "groups": ["lco:LCO-4411"], "channels": ["ch-101"], "contents": [], "regions": ["IN-KA"],
    "platforms": [], "percent": 100
  },
  "timing": {
    "start": "now",                           // now | utc:<ISO> | pts:<seconds> | event:<content-start|content-end|ad-break-start|ad-break-end|pause|zap>
    "durationMs": 10000,                      // 0 = until hidden or expired
    "repeat": { "count": 6, "intervalMs": 600000, "jitterMs": 60000 },
    "window": { "from": "18:00", "to": "23:30", "tz": "Asia/Kolkata", "days": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] },
    "notBefore": null, "expiresAt": "2026-12-19T00:00:00Z",
    "reshowOnSeek": false
  },
  "content": {
    "text": "${subscriber.id} ${device.idShort}",   // macros of §S4.5 plus subscriber.*, overlay.instance
    "lang": "en", "dir": "auto",
    "spans": null,                            // rich text: [{ "text": "…", "color": "#FFFF00", "weight": 700 }]
    "image":  null,                           // { "url": "…", "width": "8%", "height": null, "fit": "contain" }
    "sprite": null,                           // { "url": "…", "frameWidth": 128, "frameHeight": 128, "frames": 24, "columns": 6, "fps": 12, "loop": true }
    "qr": null,                               // { "data": "${session.id}", "ecc": "m", "size": "10%", "quietZone": 2 }
    "ackLabel": null,                         // forced-message button text
    "covertPoints": null                      // covert dot-pattern positions computed server-side (§S7.11)
  },
  "style": {
    "font": { "family": "system-ui", "size": "3.2%", "weight": 700, "italic": false, "letterSpacing": 0 },
    "color": "#FFFFFF", "opacity": 0.9,
    "background": { "color": "#000000", "opacity": 0.4, "padding": "0.4%", "radius": 6, "fullWidth": false },
    "outline": { "color": "#000000", "width": 2 },
    "shadow": { "color": "#000000", "blur": 4, "dx": 2, "dy": 2 },
    "blink": null,                            // { "periodMs": 1000, "duty": 0.5 } — clamped by seizure safety
    "colorCycle": null,                       // { "palette": ["#FFFFFF", "#FFFF00", "#00FFFF"], "intervalMs": 3000 }
    "rotationDeg": 0
  },
  "layout": {
    "anchor": "video",                        // video (picture area, letterbox excluded) | screen
    "mode": "random",                         // fixed | preset | random | random-hop | grid
    "position": { "x": "50%", "y": "85%" },   // fixed mode: reference point
    "align": "center", "valign": "middle",    // start|center|end  /  top|middle|bottom
    "preset": null,                           // top-left | top-center | top-right | middle-left | center | middle-right | bottom-left | bottom-center | bottom-right
    "hopIntervalMs": 0,                       // random-hop
    "grid": null,                             // { "cols": 4, "rows": 4 }
    "safeArea": "graphics",                   // graphics (90 %) | action (93 %) | full
    "region": null,                           // { "x": "0%", "y": "66%", "w": "100%", "h": "34%" }
    "avoid": ["captions", "controls"],        // captions | controls | overlays
    "maxWidth": "80%"
  },
  "motion": {
    "type": "none",                           // none | scroll | marquee | bounce | fade | slide-in
    "direction": "rtl",                       // rtl | ltr | up | down
    "speedPxPerSec": 120, "loops": 3, "gapPx": 96, "fadeMs": 250
  },
  "behavior": {
    "layer": "fingerprint",                   // fingerprint | emergency | forced | osd | ticker | rating | sprite
    "priority": 90, "preempt": false,
    "dismissible": false, "requireAck": false, "modal": "player",   // modal for forced-message: player | app
    "persistAcrossContent": false, "persistAcrossUi": true,
    "showDuringAds": true, "showInPip": true,
    "pausePlayback": false, "muteAudio": false
  },
  "compliance": { "profile": "in-trai-sch3", "proof": true, "tamperAction": "pause" },
  "meta": { "issuer": "sms.example.com", "campaignId": "fp-weekly" },
  "sig": "<JWS compact, detached payload = JCS(object without sig)>"
}
```

**Attribute coverage** — every attribute the owner asked for maps to a field:

| Requested attribute | Field(s) |
|---|---|
| fixed | `layout.mode: "fixed"` or `"preset"` + `motion.type: "none"` |
| scroll | `kind: "ticker"` (`motion.type: "scroll"`) |
| marquee | `kind: "marquee"` (`motion.type: "marquee"` or `"bounce"`) |
| background colour | `style.background.color` (+ `opacity`, `padding`, `radius`, `fullWidth`) |
| position | `layout.position` / `preset` / `region` / `anchor`, or random modes |
| text colour | `style.color`, `spans[].color`, `style.colorCycle` |
| transparency | `style.opacity`, `style.background.opacity`, colour alpha `#RRGGBBAA` |
| timed | `timing.start`, `durationMs`, `repeat`, `window`, `expiresAt` |
| plus | font family/size/weight, outline, shadow, blink, rotation, sprites, images, QR, covert mode, targeting, priority, acknowledgement, persistence, compliance proofs |

### S7.4 Validation rules (normative)

1. Required: `id`, `kind`, and at least one of `content.text`, `image`, `sprite`, `qr` (a covert-only fingerprint may use `covertPoints`).
2. `fingerprint`: forced `dismissible=false`, `requireAck=false`, `layer=fingerprint`; the resolved text MUST be ≥ `overlays.fingerprint.minChars` (default 8) characters, otherwise `6006 OVERLAY_FINGERPRINT_TOO_SHORT`.
3. `forced-message`: forced `requireAck=true`.
4. `emergency`: `priority ≥ 95`, `layer=emergency`, `persistAcrossUi=true`.
5. `ticker` requires `motion.type=scroll`; `marquee` requires `motion.type ∈ {marquee, bounce}` and a bounded width (`layout.maxWidth`).
6. Flash rate `1000/periodMs` (blink or colour cycle) MUST NOT exceed `overlays.seizureSafety.maxFlashHz` (default 2, hard ceiling 3 per WCAG 2.3.1); larger values are clamped with warning `6007 OVERLAY_FLASH_CLAMPED`.
7. Limits: text ≤ 512 characters; image ≤ 2 MB; sprite sheet ≤ 4096×4096 px and ≤ 4 MB; ≤ 64 persisted EMM-class commands.
8. Expired (`expiresAt` passed) → `6002 OVERLAY_EXPIRED` (logged, not displayed). Not yet valid (`notBefore` in the future): kept and shown when it becomes valid, if `expiresAt` has not passed by then.
9. Signature: required for in-band and command-channel overlays when `overlays.inband.requireSignature` / `commands.requireSignature` are true; API-originated overlays are trusted unless `overlays.requireSignatureForApi` is true. The signing key must be authorised for the purpose (`overlay` for in-band overlays, `command` for command-channel ones), the issuer, the tenant and the overlay's command type (§S16.2). Failure → `6001 OVERLAY_SIGNATURE_INVALID`, `command_rejected` analytics event.
10. Active compliance profiles add constraints (§S18), e.g. TRAI: tickers only in the lower part of the screen; fingerprint never disabled.

Further rules and defaults (normative; every one is encoded in `schemas/overlay/overlay-command.schema.json`):
- **Forced values.** Values that rules 2–4 force may be omitted and are then set; an explicit conflicting value is invalid (`6004`). An emergency without a priority gets 95. `visibility: covert` is allowed only for `fingerprint`, and `covertPoints` only on a covert fingerprint; the `fingerprint` and `emergency` layers are only for their own kinds. Modes `preset`, `grid` and `random-hop` need `preset`, `grid` and `hopIntervalMs > 0` respectively. `repeat.jitterMs` must not exceed `repeat.intervalMs` (else `6004`). Text limits count Unicode code points, both as delivered and after macro substitution.
- **Scope when absent:** `content` for in-band, licence, API and local-schedule overlays; `global` for the command channel; the CAS bridge sets it per event (§S6.10).
- **Timing.** `repeat.count` is the total number of instances, the first included. `timing.window` allows starts in [from, to); when `to` ≤ `from` the window crosses midnight and `days` names the opening day; `tz` defaults to the device time zone and `days` to all seven. In in-band carriage, `now` means the carriage time; `event:<name>` means the next occurrence of that event.
- **Targeting.** An overlay's own `target` is evaluated when each instance is due (`percent` buckets on the overlay id) and is ignored in-band and for the local schedule; an envelope's `target` (§S12.2) is evaluated on receipt, `channels` and `contents` included.
- **Content.** Several elements share one box, laid out image, sprite, QR, then text in the reading direction. `spans` are drawn instead of `text`, and `text` stays required as their plain-text equivalent. QR: `qr.colors {dark, light}`, defaults `ecc: m`, `size: 10%` of `R.h`, `quietZone: 4` (2–10). Images: `width` is a percentage of `R.w`, `height` of `R.h`, `fit` is `contain` \| `cover` \| `fill`; with neither set, the intrinsic size at one reference pixel per image pixel. A sprite frame is drawn at `frameWidth × frameHeight` reference pixels; `fps` ≤ 60. A `countdown` overlay carries `content.countdown {to: <UTC>, format: auto | hours | minutes | seconds}`, and its text may use `${overlay.remaining}`, re-evaluated every second.
- **Covert points.** `covertPoints` is `[{x, y, bit}]` in fractions of the anchor box, at most 1 024 points; the server encodes the BCH codeword bits, and bit 1 draws a light dot, bit 0 a dark one.
- **Defaults.** Layout: `anchor: video`, `mode: fixed`, `position: 50%/50%`, `align: center`, `valign: middle`, `avoid: [captions, controls]`. Motion: `gapPx: 96`, `fadeMs: 250`, `loops: 0` (no limit). Behaviour: `priority` 50 on a 0–100 scale, `dismissible: false`, `persistAcrossUi: false`, `showDuringAds: true`, `showInPip: true`, `compliance.proof: true` (always on for fingerprint, emergency and forced-message). Layer by kind: fingerprint → fingerprint, emergency → emergency, forced-message → forced, ticker → ticker, rating-card → rating, sprite and image → sprite, every other kind → osd. Style: `rotationDeg` −180…180 clockwise about the box centre, `letterSpacing` ≥ 0 px, font weight 100–900 in steps of 100, padding as a percentage of `R.h`. "No background box" is `style.background {opacity: 0, padding: 0}`.
- **Profile guards and expiry.** Overlay guards of active profiles (§S18.0, target `overlay`) are evaluated on the placed instance; a failure raises `6004` and rejects the instance only under `compliance.strict`. `overlays.show()` of an expired overlay rejects with `6002`.

### S7.5 Delivery channels

| Channel | Carriage | Timing source | Notes |
|---|---|---|---|
| DASH in-band | `EventStream` (MPD) or `InbandEventStream` (`emsg` v0/v1), `schemeIdUri="https://openplayer.dev/scheme/overlay/v1"`, `value="json"` or `"cbor"`, `message_data` = overlay object | event presentation time → `pts:` | event `id` de-duplicates |
| HLS in-band | `#EXT-X-DATERANGE:ID="…",CLASS="dev.openplayer.overlay",START-DATE="…",DURATION=10,X-OP-PAYLOAD="<base64url JSON>"` | `START-DATE` mapped through `EXT-X-PROGRAM-DATE-TIME` | client attributes `X-…` per the HLS spec |
| ID3 timed metadata | `TXXX` (description `dev.openplayer.overlay`, value JSON) or `PRIV` (owner `dev.openplayer.overlay`, CBOR) | PES PTS / `emsg` time | works in HLS TS and fMP4 |
| MPEG-TS (multicast IPTV) | private sections on a PMT-declared PID, registration descriptor `format_identifier='OPOV'`, payload CBOR | PTS of carrying PES, or immediate for sections | register `OPOV` with the SMPTE Registration Authority in G0 |
| SCTE-35 | `private_command()` with identifier `OPOV` | splice time | optional, for SCTE-only workflows |
| Command channel (EMM-class) | `overlay.show` / `overlay.update` / `overlay.hide` / `overlay.clear` envelopes (§S12) | `timing.start` | acks `received`, `displayed`, `completed` |
| License piggyback | JSON-wrapped license response field `overlaysPath` (e.g. `op.overlays`) | `timing.start` | for DRM vendors that can echo operator data |
| API | `player.overlays.show(cmd)` | `timing.start` | trusted unless configured otherwise |
| Local schedule | `overlays.fingerprint.schedule` | interval ± jitter | fallback fingerprinting |
| CAS bridge | vendor callbacks → commands | immediate | STB builds only |

`op-cli overlay inject` (tools) writes the DASH, HLS, ID3 and TS forms into packaged streams so operators and tests can produce ECM-class overlays without vendor tools.

### S7.6 Overlay host scopes and z-order

| Scope | Where it draws | Use |
|---|---|---|
| `player` | inside the player view, above video and controls | non-operator apps |
| `app` (default) | a top-level host above **all** app UI (menus, EPG, settings, other screens of the app), surviving in-app navigation | TRAI "fingerprint on all screens" inside an app |
| `system` | above other apps and system UI | operator STBs and privileged builds only (Android system overlay window, Linux compositor top plane); falls back to `app` with `9004 OVERLAY_SCOPE_DOWNGRADED`. When an active profile requires `system` scope (`in-trai-sch3`, `in-trai-sch10` on STB builds), the fallback is a guard failure instead (§S4.2): fatal at `create()` under `strict`, and every proof records `scope_achieved` so lost coverage is visible. Privileged rendering is verified per firmware in the device lab and recorded in the compat tables (§S19.6). |

If the requested scope is unavailable, the host uses the widest offered scope below it and raises `9004` (browsers offer `player` and `app`).

Layer order, top → bottom: **fingerprint › emergency › forced › osd › ticker › rating › player UI controls › ad overlays/SIMID › captions › sprite/image/logo › video**. Within a layer, higher `priority` is on top; ties go to the most recent. The fingerprint is never covered: if another overlay would overlap it, the other overlay stays where it is and the fingerprint (if random) re-places itself; a fixed fingerprint simply stays on top.

### S7.7 Scheduler

1. One queue per layer. Concurrency limits: fingerprint 2 (one ECM-class + one EMM-class), emergency 1, forced 1, osd 2, ticker 1, rating 1, sprite 4.
2. A new item for a full layer: if its `priority` is higher than the lowest active item and `preempt` is true, the lowest is **suspended** (resumes later if still valid); otherwise the new item waits, ordered by priority then arrival. Ties for the lowest active item go to the most recently started; waiting and suspended items start by priority, then arrival; a resumed instance runs its remaining time as a new display interval with its own proof record.
3. `timing.start`: `now`; `utc:` uses the wall clock corrected by the server clock offset (§S10.8); `pts:` uses the presentation timeline (ECM-class); `event:` uses OpenPlayer lifecycle events. `pts:` instances are due while the position is in [pts, pts + durationMs).
4. Repeats: next instance at `previousStart + intervalMs + round((2·rand() − 1) · jitterMs)`, `count` times; each instance gets a fresh random position and its own proof record (`instance` = 1…n). The largest gap between two starts is therefore `intervalMs + jitterMs`.
5. Daily windows: instances falling outside `timing.window` are skipped (not shifted). Skipped instances keep their number and still draw the jitter.
6. Once started, an instance runs on the wall clock for its full `durationMs` even if playback pauses (regulations forbid altering a fingerprint's time, location, duration or frequency).
7. Content change (zap/unload) ends ECM-class instances; EMM-class instances continue when `persistAcrossContent` is true (default for `scope: global`).
8. Seeking back over an already shown ECM-class event does not re-show it (de-duplicated by `id` + instance) unless `reshowOnSeek` is true.
9. EMM-class commands with remaining instances are persisted, encrypted at rest (§S16.5), and restored on the next start. Persisted items keep wall-clock due times.
10. App in background (scopes `player` and `app`): instances pause their display (nothing is visible) and record `hidden_reason: app-background`; on return, unfinished instances resume for their remaining duration. A `system`-scope host is not tied to the app's foreground and keeps displaying. Instances that fall due in the background start on return.
11. **Local schedule start.** The clock of `overlays.fingerprint.schedule` starts when the overlay host attaches: at `create()` for scopes `app` and `system`, and at the first frame of each content for scope `player` (restarting on every content change). The first instance starts `schedule.initialDelaySec` (default 0) after that; later instances follow rule 4 with `intervalMs = intervalSec × 1000` and `jitterMs = jitterSec × 1000`, without a count limit.
12. **Draw order** (makes seeded runs identical on every platform, §S1). When an instance starts, the scheduler first draws its layout (§S7.8), then the jitter for the next instance of the same schedule. Instances due at the same moment start in layer order, top first (§S7.6), then by `id` in code-point order.

### S7.8 Layout algorithm (normative)

```
place(box, ctx):
  R ← anchor == video ? ctx.videoContentRect : ctx.screenRect     // videoContentRect excludes letterbox/pillarbox bars
  R ← shrink(R, safeArea)                                          // graphics 90 %, action 93 %, full 100 %
  if layout.region: R ← intersect(R, resolve(region, R))
  A ← union(captionsRect if visible and 'captions' ∈ avoid,
            controlsRect if visible and 'controls' ∈ avoid,
            rects of lower-layer overlays if 'overlays' ∈ avoid,
            overlays.protectedRegions unless kind == fingerprint)
  case mode:
    fixed:   p ← resolve(position, R); return clampInto(alignBox(p, box, align, valign), R)
    preset:  return presetRect(preset, R, box)                     // 9-point grid inside R
    random, random-hop:
      repeat 32 times:
        x ← R.x + rand() · (R.w − box.w);  y ← R.y + rand() · (R.h − box.h)
        if not intersects(box@(x,y), A): return (x,y)
      return gridFallback(4, 4)
    grid:    pick a random cell of grid.cols × grid.rows where box fits and avoids A; centre the box in it
  gridFallback(c, r): random valid cell of a c×r grid; else top-left of R with the box scaled down (≥ 60 %), warning 6008
random-hop: re-run place() every hopIntervalMs; the new centre MUST be ≥ 25 % of R's diagonal away from the previous one (≤ 16 retries).
```

- Percent font sizes are relative to `R.h` before the safe-area shrink. Layout is recomputed on resize, orientation change, video-size change, caption-box change and controls show/hide.
- `videoContentRect` is computed from the video's natural size, the view size and the scaling mode (contain/cover/fill), so fingerprints stay on the picture and survive a pirate cropping the black bars.
- `rand()` draws from the player's generator (§S1): the platform CSPRNG in production, the reference test generator when a seed is injected.

Definitions (normative; all coordinates are logical pixels of the view, origin top-left):
- **`videoContentRect`:** for a view `W×H` and a video of natural size `w×h`: `contain` → `s = min(W/w, H/h)`, content `w·s × h·s` centred in the view; `cover` → `s = max(W/w, H/h)`, the centred content intersected with the view; `fill` → the view. Before the first frame (no natural size) it equals the view.
- **`shrink(R, f)`** keeps the centre: `R.x + R.w·(1−f)/2`, `R.y + R.h·(1−f)/2`, `R.w·f`, `R.h·f` with `f` = 0.90 (`graphics`), 0.93 (`action`), 1.0 (`full`).
- **Lengths** inside `region` and `position` resolve against `R`: `%` of `R.w` (x, w) or `R.h` (y, h), measured from `R`'s origin; pixels are scaled per §S1.
- **`intersects(a, b)`** is true when `a.x < b.x + b.w`, `b.x < a.x + a.w`, `a.y < b.y + b.h` and `b.y < a.y + a.h` (touching edges do not intersect).
- **`fixed`:** `align` start/center/end puts `box.x` at `p.x`, `p.x − box.w/2` or `p.x − box.w` (likewise `valign` top/middle/bottom for y); `clampInto` then moves the box the least distance needed to lie inside `R`.
- **`preset`:** the box is placed at the left/centre/right and top/middle/bottom of `R` (`R.x`, `R.x + (R.w − box.w)/2`, `R.x + R.w − box.w`; likewise for y).
- **Random draws:** each attempt draws `x` first, then `y`. **`grid`** and **`gridFallback`** enumerate the cells row-major from the top-left; a cell is valid when the box fits inside it and, centred in it, does not intersect `A`; the chosen cell is the valid cell with index `floor(rand() · n)`, `n` being the number of valid cells (no draw when `n` is 0). If the box fits no cell, it is scaled down (at most to 60 %) until it fits; if it still does not fit, it is placed at the top-left of `R` with warning `6008`.
- **`random-hop`:** each hop runs `place()` again; when the new centre is closer than 25 % of `R`'s diagonal to the previous one, `place()` runs again, at most 16 times, and the last result is kept.
- **Reported rectangles** (proof `rect`, harness `overlay.rects`) are normalised to the anchor box before the safe-area shrink (`videoContentRect` or the screen).
- **Further rules.** `round(v)` is `floor(v + 0.5)`. The jitter of the next instance is drawn after the layout even when `jitterMs` is 0 (no draw follows the last instance). Instances due at the same instant start by layer, then `id`, then creation order. The local schedule's overlay has id `schedule.fingerprint`, `source: schedule`, proof scope `content` for a `player`-scope host and `global` otherwise, style `overlays.defaults`, and layout `{anchor: video, avoid: [], maxWidth: 80%}`. A relayout (resize, video-size change) re-runs `place()` for every visible instance in layer, `id`, instance order, consumes draws and emits `overlay:moved`. Padding percentages refer to the anchor box height before the shrink and `maxWidth` to `R.w`; fixed text metrics ignore `letterSpacing` and wrap greedily at U+0020. In `grid`, the scale is `s = min(cellW/w, cellH/h)`, computed once and allowed when ≥ 0.6; the `6008` fallback scale is `max(0.6, min(1, R.w/w, R.h/h))`; `clampInto` sets `x = max(R.x, min(x, R.x + R.w − w))` (likewise for y). The scaling mode comes from the platform view; conformance agents set `harness.view.scaling`.

### S7.9 Motion

| Type | Behaviour |
|---|---|
| `scroll` (ticker) | Band spans `R`'s width (or `region`); height = line height + 2 × padding. Text starts at `x₀ = R.right` and moves `x(t) = x₀ − v·t` (v = `speedPxPerSec` × scale). A loop ends when `x + textWidth < R.left`; the next loop starts after `gapPx / v`. Ends after `loops` or `durationMs`, whichever comes first (`durationMs: 0` = loops only). `ltr` mirrors; `up`/`down` crawl vertically. |
| `marquee` | Clipped box of width `maxWidth`; if the text fits, it is static and centred; otherwise it scrolls inside the box like a ticker. |
| `bounce` | Like marquee but ping-pongs between the box edges. |
| `fade` | Opacity 0 → target over `fadeMs` at start and back at the end. |
| `slide-in` | Enters from the nearest screen edge over `fadeMs`. |

Implementation rules: positions are a function of elapsed monotonic time (never frame counts); driven by the platform frame clock (`requestAnimationFrame`, `Choreographer`, `CADisplayLink`, Wayland frame callbacks, Roku animations); use compositor transforms (CSS `translate3d`, `View.translationX`, `CALayer.position`) and never re-lay out text per frame. **Reduced motion:** when the system asks for reduced motion and the overlay is not compliance-locked, a ticker becomes paginated static text (page every 4 s) and a marquee becomes static with an ellipsis; compliance-locked overlays keep moving at no more than the configured speed.

### S7.10 Rendering rules per kind

- **Text:** native shaping (HarfBuzz on Linux); outline = stroke, then fill; shadow; background box with padding and radius; `style.opacity` multiplies text alpha; `background.opacity` multiplies background alpha.
- **Image:** decoded once, cached; `fit: contain`; PNG/JPEG/WebP everywhere, SVG on web only.
- **Sprite:** frames are row-major from the top-left; frame index `i = floor(elapsedMs · fps / 1000) mod frames` (or `min(…, frames−1)` when `loop=false`); source rect `(i mod columns)·frameWidth, floor(i / columns)·frameHeight`. The sheet is preloaded; if not ready at start, wait up to 1 s, then skip with `6005 OVERLAY_ASSET_TIMEOUT`.
- **QR:** generated locally (ISO/IEC 18004, ECC L/M/Q/H, quiet zone ≥ 2 modules), black on white unless `qr.colors` is set.
- **Rating card:** rating symbol + descriptors from `Source.rating`, styled by the active profile (§S18). It is shown when `Source.rating` is present and both `parental.ratingCards` and `overlays.ratingCard.enabled` are true. The automatic card is overlay `schedule.rating-card` (kind `rating-card`, scope `content`, source `schedule`, layer `rating`, preset at `overlays.ratingCard.position`), shown at each content's first frame for `durationSec` and again every `repeatEveryMin`; a rating listed in `continuousRatings` stays for the whole programme (trigger `continuous`, `duration_ms` 0); the `kr-circle` style draws nothing for `All`.
- **Emergency:** full-width high-contrast banner (top or bottom per profile), optional tone, assertive screen-reader announcement; captions are moved clear of the banner while it shows (they never overlap, §S18.6).
- **Forced message:** centred box with a focusable acknowledgement button (TV focus); blocks the player controls (`modal: player`) or the whole app (`modal: app`); may pause playback.

### S7.11 Covert fingerprinting (client-side)

| Method | How | Detection |
|---|---|---|
| `low-alpha-text` | Fingerprint text at alpha 0.02–0.05, random position, re-hopping | contrast-stretch captured frames |
| `dot-pattern` | Payload = 48-bit device-id hash + 16-bit time slot, protected with BCH(127,64); bits drawn as 2–3 px luminance-neutral dots at alpha 0.04–0.08, at **positions computed server-side** per session and delivered in `content.covertPoints`, repeated ≥ 3× per frame | `op-cli fingerprint detect` averages frames, high-pass filters, correlates the expected positions, decodes BCH |
| `vendor` | Plugin for commercial client-side watermarking SDKs | vendor tooling |

The client never holds the position-derivation key, so publishing the algorithm does not reveal where the dots are. Client-side covert marks are deterrents; studio-grade traceability needs server-side A/B watermarking (§S6) or in-TEE vendor embedding.

### S7.12 Tamper detection

While any overt instance is visible, every 500 ms and on every host mutation:

1. The overlay node/view/layer exists, is attached and its host is attached to the window/document.
2. It is topmost within its scope — web: `document.elementsFromPoint()` at 5 sample points of the box returns the overlay host first; Android: the host is the last child of the decor view / its overlay window token is valid; Apple: the overlay `UIWindow` is visible with `windowLevel` ≥ the configured level; Linux: the overlay surface keeps the top z-order.
3. Effective opacity ≥ 90 % of the configured value; non-zero size; inside the viewport; not transformed away.

On failure: re-create immediately and increment `tamper_count`; if the failure persists beyond `tamperPolicy.graceMs`, apply `tamperAction` — `log`, `pause`, `stop`, or `blackout` (opaque layer over the video with a message) — and emit the critical analytics event `overlay_tamper` plus `6003 OVERLAY_TAMPER_DETECTED`. On web the host is a **closed** shadow root, removals are watched with `MutationObserver` on the host's parent and `document.body`, and internal objects are frozen. Checks run every 500 ms while an overt instance is visible, and at once when the host or the attributes of its ancestors change; the action applies at the first failing check that comes at least `graceMs` after the first failure of a consecutive run.

### S7.13 Proof-of-display record

One record per instance, sent to the `compliance` sink (critical: persisted and retried until the server acknowledges):

```json
{
  "event": "overlay_displayed", "overlay_id": "fp-ch101-20261218-1000", "instance": 3,
  "kind": "fingerprint", "scope": "content", "visibility": "overt",
  "source": "command", "shown_at": "2026-12-18T10:00:00.120Z", "hidden_at": "2026-12-18T10:00:10.131Z",
  "duration_ms": 10011, "hidden_reason": "expired",
  "rect": { "x": 0.61, "y": 0.22, "w": 0.18, "h": 0.04, "anchor": "video" },
  "text_sha256": "…", "style_sha256": "…",
  "verification": { "samples": 20, "failed": 0, "topmost": true },
  "content_id": "…", "channel_id": "ch-101", "media_time_start": 1234.5,
  "device_id": "…", "subscriber_id_hash": "…", "app_screen": "player",
  "issuer": "sms.example.com", "command_seq": 1234, "sig_kid": "cmd-2026-1", "profile": "in-trai-sch3", "scope_achieved": "system"
}
```

`source` ∈ `inband-dash | inband-hls | inband-id3 | inband-ts | inband-scte35 | command | license | api | schedule | cas`. `hidden_reason` ∈ `expired | replaced | preempted | content-change | tamper | app-background | unrenderable-surface | dismissed | acknowledged | removed | error`; `source: schedule` also covers automatic rating cards. `text_sha256` is the SHA-256 of the rendered UTF-8 text (null without text); `style_sha256` is the SHA-256 of `JCS(style as received)`, `{}` when absent; `duration_ms` is measured on the monotonic clock; an `app-background` interruption yields one record per displayed interval; `rect` is null for a covert dot pattern; `verification.topmost` is null when no check ran. `app_screen` (player, menu, epg, settings, other) is supplied by the host through `player.overlays.setAppScreen(name)` so audits can show fingerprints appeared on every screen. `verification` is `{samples: 0, failed: 0, topmost: null}` when no check ran.

### S7.14 Accessibility of overlays

Fingerprints are hidden from assistive technology (they are identifiers). Emergency alerts are announced assertively; forced messages move focus to their button; OSD and tickers are announced politely only when `overlays.announce = all`.

### S7.15 Surfaces where overlays cannot be drawn

Some presentation surfaces bypass the app's view tree: iPhone Safari native fullscreen (`webkitEnterFullscreen`, the only fullscreen on iPhone), system video Picture-in-Picture windows, AirPlay/Cast/DLNA receivers, and hardware video planes mirrored to external displays. `overlays.unrenderableSurface` decides what happens while a compliance overlay (fingerprint, emergency, forced message) is active or scheduled:

| Value | Behaviour |
|---|---|
| `prevent` (default whenever a compliance profile is active) | Use pseudo-fullscreen (a fixed full-viewport container with `playsinline`) instead of native fullscreen; disable system PiP and remote playback while compliance overlays are scheduled; allow casting only to OpenPlayer receivers (see `receiver`). Exception: Document Picture-in-Picture (Chromium and Firefox desktop) carries the overlay host into the PiP window, so it stays allowed. |
| `text-track` | Mirror the overlay text as a forced subtitle cue (WebVTT `line`/`position` from the layout) so native renderers draw it; styling is limited to the platform caption renderer. |
| `receiver` | The OpenPlayer receiver app (TVWEB Chromecast receiver, AirPlay is not possible) runs the OverlayEngine; commands are relayed over the Cast custom namespace `urn:x-cast:dev.openplayer`. |
| `allow` | Proceed; log `6009 OVERLAY_UNRENDERABLE_SURFACE`; proofs record `hidden_reason: unrenderable-surface`. |

Whatever the mode, entering such a surface while compliance overlays are present raises `6009` and hides the instances (`hidden_reason: unrenderable-surface`) until the surface ends.

## S8. Timeline markers and thumbnails

### S8.1 Marker object

```jsonc
{ "id": "goal-1", "type": "goal",
  "time": 2712.4,                 // media time, or use "utc" for live
  "utc": null, "endTime": null,   // endTime makes a range marker (key moment, intro, recap)
  "label": "GOAL! 45'", "icon": "builtin:football", "color": "#00E676",
  "thumbnail": null, "data": { "team": "ARG", "score": "1-0" },
  "seekOffsetSec": -5, "spoiler": true, "priority": 10, "clickable": true }
```

Defaults for `icon`, `color` and localised `label` come from `markers.types[type]`. `endUtc` ends a range marker positioned with `utc`; when both `time` and `utc` are set, `time` wins; `priority` is 0–100 (default 0); `data` values are scalars. Built-in icons: `football, cricket, basketball, tennis, hockey, goal-net, card-yellow, card-red, trophy, star, flag, clock, chapter, ad, info, warning, live, replay, highlight`. A type may declare a `celebration` overlay (e.g. a sprite) shown when a live marker arrives.

### S8.2 Marker sources

| Source | Format |
|---|---|
| HLS manifest | `#EXT-X-DATERANGE:ID="goal-1",CLASS="dev.openplayer.marker",START-DATE="…",X-OP-TYPE="goal",X-OP-LABEL="GOAL! 45'",X-OP-ICON="builtin:football",X-OP-DATA="<base64url JSON>"` |
| DASH manifest | `EventStream schemeIdUri="https://openplayer.dev/scheme/marker/v1"` with a JSON marker per `Event` |
| Sidecar JSON | `{"version":1,"markers":[…]}` at `markers.sources[].url`, polled every `refreshSec` for live with `If-None-Match` |
| WebVTT chapters | `kind="chapters"` track |
| Command channel | `markers.add`, `markers.update`, `markers.remove`, `markers.clear` (§S12) — this is how a goal icon appears on the bar seconds after the goal |
| API | `player.timeline.addMarker(m)` |

Live mapping: `utc` → media time through `EXT-X-PROGRAM-DATE-TIME` (HLS) or `availabilityStartTime + Period@start + presentation time` (DASH). Markers outside the seekable range are hidden and kept in memory for 2× the DVR window.

### S8.3 Rendering on the playback bar

- Position `x = (t − rangeStart) / (rangeEnd − rangeStart) × barWidth`; icon size token `size.marker` (16 px, TV 24 px).
- Markers closer than `markers.clusterMinPx` merge into a cluster showing the highest-priority icon and a count badge.
- Hover/focus shows a tooltip: label + thumbnail (marker thumbnail or `ThumbnailManager` at `t`). Click/OK seeks to `time + seekOffsetSec` with method `marker`.
- Range markers draw as highlighted segments; chapters split the bar with 2 px gaps and show the chapter title while scrubbing.
- Ad markers (token `color.progress.ad`) come from `AdsManager`.
- **Heatmap** ("most replayed"): 100 bins normalised 0–1 from `ui.progressBar.heatmap.url` (`{"version":1,"bins":[…]}`) drawn as an area above the bar; computed by the backend from watched ranges (BE-5). Bin *i* covers [i/100, (i+1)/100) of the duration; 1 marks the most replayed bin.
- **Spoiler-free mode** hides `spoiler: true` markers and replaces labels with "Key moment"; toggled in settings or via `setSpoilerFree`.
- **TV navigation:** with the bar focused, LEFT/RIGHT scrub with acceleration (`ui.tv.seekAcceleration`); UP opens a "Key moments" row listing markers; a dedicated key (configurable) jumps to the next/previous marker.
- Events: `marker_reached` when the playhead crosses a marker (once per pass), `marker_clicked`.

### S8.4 Thumbnails ("sprite control" for scrubbing)

| Source | Parsing rule |
|---|---|
| DASH image AdaptationSet | `contentType="image"`, `mimeType` jpeg/png/webp, `EssentialProperty schemeIdUri="http://dashif.org/thumbnail_tile" value="<cols>x<rows>"`; each segment image covers its segment duration split into cols×rows tiles, row-major |
| HLS image playlists | `#EXT-X-IMAGE-STREAM-INF` in the multivariant playlist; media playlist with `#EXT-X-IMAGES-ONLY` and `#EXT-X-TILES:RESOLUTION=…,LAYOUT=<cols>x<rows>,DURATION=…` |
| WebVTT thumbnails | cue payload `sprite.jpg#xywh=x,y,w,h` (relative to the VTT URL) |
| Roku BIF | magic `89 42 49 46 0D 0A 1A 0A`, version, image count, interval (ms), index of (timestamp, offset) pairs, then JPEGs |
| JSON sprite map | `{"version":1,"interval":10,"sprites":[{"url":"…","cols":10,"rows":10,"width":1600,"height":900,"start":0}]}` |
| I-frame / trick-mode tracks | decode-based previews; only on desktop/web with WebCodecs; disabled on TVs |

`get(t)` binary-searches the tile covering `t` and returns `{url, x, y, w, h}`; the UI crops it (CSS `background-position`, `BitmapRegionDecoder`, `CGImage.cropping(to:)`, a clipped Roku `Group`). Cache: LRU by URL, capped at `thumbnails.maxCacheMB`; tiles within `preloadWindowSec` of the playhead are prefetched, and during scrubbing prefetch follows the scrub direction. In a JSON sprite map, a sprite `url` may be relative to the map's URL; tile *j* covers [start + j·interval, start + (j+1)·interval) at ((j mod cols)·w, floor(j / cols)·h) with w = width / cols and h = height / rows, and `get(t)` uses the last sprite whose `start` ≤ t.

## S9. Ads

### S9.1 Modes and the ad timeline

`ads.mode: auto` (default) decides per source: **SGAI** when the stream carries HLS interstitials (`CLASS="com.apple.hls.interstitial"`) or DASH alternative-MPD events; **SSAI** when `ads.ssai.provider` is set or a stitched stream carries SCTE-35/vendor markers; **CSAI** from `ads.schedule` otherwise. Modes can coexist (e.g. CSAI pre-roll + SSAI live mid-rolls). All sources feed one **AdTimeline**:

```ts
interface AdBreak {
  id: string; position: 'pre' | 'mid' | 'post'; time?: number; utc?: string; durationSec?: number;
  source: 'vmap' | 'schedule' | 'scte35' | 'hls-interstitial' | 'dash-alt-mpd' | 'vendor' | 'command' | 'api';
  kind: 'linear' | 'nonlinear' | 'pause' | 'squeeze' | 'overlay';
  state: 'scheduled' | 'loading' | 'ready' | 'playing' | 'played' | 'skipped' | 'failed';
  policy: { restrict?: ('skip' | 'jump')[]; resumeOffsetSec?: number; playoutLimitSec?: number; snap?: ('out' | 'in')[] };
  ads: Ad[];
}
```

Seek-bar ad markers, snapback, `context = ad` in the state machine, resume positions and ad analytics all derive from the AdTimeline.

### S9.2 Client-side insertion (CSAI)

- **Break sources:** VMAP 1.0.1 (`vmap:AdBreak@timeOffset` = `start | end | hh:mm:ss(.mmm) | n% | #n`, `breakType`, `AdSource` with `VASTAdData` or `AdTagURI`, `repeatAfter`), `ads.schedule.breaks`, command `ads.break`, API `scheduleBreak()`.
- **VAST 2.0 → 4.4.1:** Wrapper resolution up to `vast.maxWrapperDepth` (5, else VAST 302) honouring `followAdditionalWrappers`, `allowMultipleAds`, `fallbackOnNoAd`. Pods ordered by `Ad@sequence`; ads without `sequence` form the buffet that replaces failed pod ads. Parsed: `Impression`, `Error`, `Linear` (`Duration`, `MediaFiles`, `TrackingEvents`, `VideoClicks`, `skipoffset`, `Icons`), `NonLinearAds` (4.4: `Duration`, `MediaFiles`, quartiles), `CompanionAds`, `UniversalAdId`, `AdVerifications` (→ OMID), `ViewableImpression`, `Category`/`BlockedAdCategories`, `Extensions` (incl. the CTV addendum), `InteractiveCreativeFile` (SIMID 1.2: web only, skipped on TVs). The XSD accepts empty or duplicate children, so cardinality is validated in code. Timeouts: 4000 ms per request, 8000 ms per chain (VAST 301/303).
- **Media selection:** drop VPAID (`apiFramework="VPAID"`), unsupported MIME/codec and `Mezzanine`; prefer streaming delivery (HLS/DASH) when `preferStreaming`; bitrate ≤ min(`maxBitrateKbps`, 0.8 × bandwidth estimate); size closest to the player, ≤ 1.5× its size. Nothing left → VAST 403.
- **Playback:** with engine capability `multiInstance` (web desktop/mobile, Android, Apple) a second player instance is layered and the ad preloaded 5 s before the break. Single-decoder devices (Tizen, webOS, Roku, most STBs) reuse the content engine: pause, remember the position, play the ad, restore content with an accurate seek; only VAST and the ad manifest are prefetched.
- **Tracking:** `Impression`, `creativeView` and `start` at the ad's first frame; quartiles at 25/50/75 % of **played** ad time (pauses and buffering do not advance it); `complete`, `progress` offsets, `mute`, `unmute`, `pause`, `resume`, `rewind`, `skip`, `playerExpand`, `playerCollapse`, `closeLinear`, `notUsed`, `loaded`, `otherAdInteraction`; `ClickTracking`; `Error` with `[ERRORCODE]`. Beacons: GET, fire-and-forget with `keepalive`, no cookies unless `ads.tracking.withCredentials`, de-duplicated per (ad, event).
- **Macros** (IAB list): `[CACHEBUSTING]`, `[TIMESTAMP]`, `[MEDIAPLAYHEAD]`, `[ADPLAYHEAD]`, `[BREAKPOSITION]`, `[ASSETURI]`, `[CONTENTID]`, `[CONTENTURI]`, `[PODSEQUENCE]`, `[ADCOUNT]`, `[ADSERVINGID]`, `[UNIVERSALADID]`, `[PLAYERSTATE]`, `[PLAYERSIZE]`, `[PLAYERCAPABILITIES]`, `[INVENTORYSTATE]`, `[ERRORCODE]`, `[REASON]`, `[DEVICEUA]`, `[IFA]`, `[IFATYPE]`, `[LIMITADTRACKING]`, `[GDPRCONSENT]`, `[REGULATIONS]`, `[GPP_STRING]`, `[GPP_SID]`, `[APPBUNDLE]`, `[DOMAIN]`, `[PAGEURL]`, `[OMIDPARTNER]`, `[VERIFICATIONVENDORS]`, `[CLICKPOS]`, `[SERVERSIDE]`, `[TRANSACTIONID]`. Unknown values follow the VAST rule (`-1` unknown, `-2` not applicable); privacy-sensitive values (`[IFA]`, `[DEVICEIP]`, `[LATLONG]`) are filled only with advertising consent and only from host-supplied data. The same IAB macros are expanded in ad request URLs (`ads.schedule.vmapUrl`, `breaks[].vastUrl`, `pauseAds.vastUrl`), after the `${…}` macros of §S4.5; ad requests never carry the security device ID or the analytics ID (§S17.2).
- **Skip and click:** `skipoffset` (`HH:MM:SS(.mmm)` or `n%`) shows the skip button. Click-through opens a new tab (web), Custom Tabs (Android) or `SFSafariViewController` (iOS); TVs show a QR code of the click-through URL instead (`ads.ctv.clickBehaviour: qr | ignore`).
- **Policies** (`ads.rules`): `noAdsForGroups`; `frequencyCap` (breaks per hour; per `UniversalAdId` per session and per day, persisted); `minContentBetweenBreaksSec`; `snapback: last` (default; seeking over unplayed mid-rolls plays the last one passed, then continues to the target) `| all | none`; `allowSeekDuringAd`; `maxPodDurationSec`; competitive separation by `Category`/advertiser inside a pod; an interrupted ad resumes on return.
- Ad failures never stop content: the ad, then the break, is skipped; errors `5xxx` (§S13) carry the IAB `vastCode`.

### S9.3 Server-side insertion (SSAI)

- **Break signals:** DASH `EventStream`/`emsg` with `urn:scte:scte35:2013:xml+bin`, `urn:scte:scte35:2014:xml+bin`, `urn:scte:scte35:2013:bin`; HLS `EXT-X-DATERANGE` with `SCTE35-OUT`/`SCTE35-IN`/`SCTE35-CMD`, legacy `EXT-X-CUE-OUT:DURATION=`, `EXT-X-CUE-OUT-CONT`, `EXT-X-CUE-IN`, `EXT-OATCLS-SCTE35`; SCTE 35-2 event descriptors when present; ID3 vendor tags. SCTE-35 parsing is ours on every platform (Media3 does not parse SCTE-35 in HLS).
- **Player duties:** report `context = ad` and ad progress; fire beacons client-side when `ssai.clientSideBeaconing`; enforce no-skip and snapback on the stitched timeline; map stitched ↔ content time (`contentPosition = stitchedPosition − Σ ad durations before it`) for resume, analytics `position_s` and markers.
- **Provider plugins:** `mediatailor` (session initialisation returns manifest and tracking URLs; tracking polled for avails), `google-dai` (IMA DAI SDK where available, otherwise Pod Serving), `yospace`, `broadpeak`, `generic` (SCTE-35 + tracking JSON from `ads.ssai.trackingUrl`). Vendor SDK versions are pinned in each platform's P6.

### S9.4 Server-guided insertion (SGAI)

- **HLS Interstitials** (draft-pantos-hls-rfc8216bis Appendix D): `EXT-X-DATERANGE` `CLASS="com.apple.hls.interstitial"` with exactly one of `X-ASSET-URI` / `X-ASSET-LIST` (JSON `{"ASSETS":[{"URI","DURATION"}],"SKIP-CONTROL":{…}}`), `X-RESUME-OFFSET` (absent = interstitial duration; 0 typical for live), `X-PLAYOUT-LIMIT`, `X-SNAP` (`OUT`, `IN`), `X-RESTRICT` (`SKIP` = no seeking inside, `JUMP` = cannot jump past), `X-CONTENT-MAY-VARY`, `X-TIMELINE-OCCUPIES` (`POINT`/`RANGE`), `X-TIMELINE-STYLE` (`HIGHLIGHT`/`PRIMARY`), `X-SKIP-CONTROL-OFFSET/-DURATION/-LABEL-ID`, `CUE` (`PRE`, `POST`, `ONCE`). Asset-list requests carry `_HLS_interstitial_id`, `_HLS_primary_id`, `_HLS_start_offset`. Failure rules per Appendix D: a failed asset is skipped; a failed list skips the interstitial; an empty `ASSETS` array applies only the resume offset; seeking into a break starts it from the beginning.
  - Engines: AVPlayer plays server-signalled interstitials natively (`AVPlayerInterstitialEventMonitor` to observe, `AVPlayerItemIntegratedTimeline` on iOS/tvOS 18+); Media3 `HlsInterstitialsAdsLoader` (+ `AdsMediaSourceFactory`, ad resumption states); hls.js `InterstitialsManager`; Shaka interstitials; the OpenPlayer MSE engine implements Appendix D itself. Engines without `nativeInterstitials` (Tizen AVPlay, Roku, GStreamer) → AdsManager schedules them and plays assets in the same engine.
  - Server side: AWS MediaTailor (`aws.insertionMode=GUIDED`), Google DAI SGAI, and other vendors.
- **DASH** (ISO/IEC 23009-1 6th edition): alternative-MPD replace event `urn:mpeg:dash:event:alternativeMPD:replace:2025` (the insert variant's URN is pinned from the published text in WEB-6), callback `urn:mpeg:dash:event:callback:2015`, MPD validity `urn:mpeg:dash:event:2012`. Tested against DASH-IF LiveSim2's SGAI modes.

### S9.5 CTV ad formats (IAB CTV Ad Portfolio)

| Format | Trigger | Rendering |
|---|---|---|
| Pause ad | user pause ≥ `ads.rules.pauseAds.afterSec` | NonLinear/static creative framed over the paused video; removed on resume; never above the fingerprint layer (§S7.6) |
| Overlay | NonLinear with `Duration` | lower third or bottom-right; QR allowed |
| Squeeze-back / L-shape / double box | VAST 4.4 NonLinear or SIMID | engine `setVideoRect` (hardware planes) or a transform of the video layer; capability `videoResize` |
| Screensaver, Menu | host app signals | host slots |
| In-scene | server side | out of player scope |

### S9.6 Ad UI and measurement

- **Ad UI:** "Ad 1 of 3 · 0:15" countdown, skip button (focusable on TV), "Learn more" (QR on TV), AdChoices icon from VAST `Icons`, companion slots via `ui.addSlot('companion:<id>')`; seeking disabled during ads unless allowed; mute and pause allowed; screen-reader labels on every control.
- **OMID:** OM SDK for Web Video (web, Tizen, webOS), OM SDK for Android and for iOS/tvOS. `AdVerifications` scripts load per vendor. Player controls and every overlay layer (including the fingerprint) are registered as friendly obstructions (`videoControls`, `notVisible`, `other`) so they do not count against viewability. The partner name (`ads.omid.partnerName`) needs IAB registration (G0.13).
- **IMA** (optional adapter, `ads.ima.enabled`): Google IMA SDK on web, Android and iOS/tvOS. IMA's ad UI cannot be customised and overlays must be registered as obstructions.

### S9.7 Loudness

Ads are normalised server-side wherever possible (SSAI/transcoding to EBU R128 −23 LUFS or ATSC A/85 −24 LKFS, `ads.loudness.targetLufs`). For CSAI creatives carrying a measured value (OpenPlayer convention `<Extension type="openplayer-loudness"><IntegratedLoudness>-21.5</IntegratedLoudness></Extension>`), the player attenuates by `target − measured` dB — attenuation only, never above the content level — via engine volume or a Web Audio `GainNode`, and records `ad_loudness_adjusted`. The "loud-ad detector" analytic (§S10.11 #6) monitors the rest.

### S9.8 Privacy in ads

Advertising identifiers (Android Advertising ID, IDFA, Roku RIDA, Samsung TIFA, Amazon and other TV-OS IDs) are supplied by the host (`host.attributes.ifa`, `ifaType`); packages never read them directly and never trigger tracking prompts. Consent strings (TCF v2.2, IAB GPP) come from the host consent state and are inserted only through the documented macros. `privacy.kidsMode` → contextual ads only, no IFA, no third-party verification scripts.

## S10. Analytics

### S10.1 Model

Event-sourced: every observation is an immutable event (envelope + event-specific `data`). Packages compute nothing that cannot be recomputed server-side from events, except convenience summaries in `heartbeat` and `session_end`, which are defined below so every platform computes them identically.

### S10.2 Batch format (JSON sink)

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

Other formats: `ndjson` (one fully expanded event per line), `protobuf` (`schemas/analytics/v1/events.proto`), `otlp-http` (each event → an OpenTelemetry LogRecord; event name in attribute `event.name`, all fields as attributes), `cmcd-v2` (CMCD event-mode reports, §S10.13), and vendor adapters (§S10.12).

All events of a batch were captured under one context: a change of identity, consent, experiment assignment or network type starts a new batch. `context.device.id` is the analytics ID (§S17.2) for sinks of purpose `analytics`, `advertising` and `diagnostics`, and the security device ID (§S16.4) for `compliance` sinks; compliance batches carry no `user`, and compliance-class events carry `subscriber_id_hash` in `data`. `content.genre` comes from `Source.metadata`; `content.rating` is the `ContentRating.value` string. In `ndjson`, each line is one expanded event (the event plus `schema`, `batch_id`, `sent_at`, the drop counters and `context`; collectors count the drop counters once per `batch_id`). In `otlp-http`, attributes are named by their JSON path joined with `.`, the context becomes resource attributes, and `service.name` is `app.id`. The `protobuf` form types the five high-volume events (`heartbeat`, `timeupdate`, `volume_change`, `abr_decision`, `download_progress`) and carries every other event's `data` as `google.protobuf.Struct`; timestamps are int64 epoch milliseconds.

### S10.3 Event catalogue

| Group | Events (`data` highlights) |
|---|---|
| Session | `player_init` (engines, capabilities) · `session_start` (source type, autoplay, start position) · `manifest_loaded` (format, live, duration, variant count, request_ms, parse_ms) · `session_end` (reason `unload\|ended\|error\|pause-timeout\|app-exit\|zap\|destroy\|rotation` + summary §S10.4) |
| Play/pause | `play_requested` (intent `user\|auto\|api\|resume`) · `first_frame` (startup_ms and its waterfall: config_ms, manifest_ms, license_ms, first_segment_ms, decode_ms) · `playing` (after start, resume, seek, rebuffer) · `pause` (reason `user\|api\|app-background\|audio-focus\|ad\|system\|parental\|command`) · `resume` (**pause_duration_ms**) |
| Seeking | `seek` at seek end (**from_s, to_s, direction `forward\|backward`, distance_s**, method §S2.1, latency_ms) · `trickplay` (rate, direction) · `rate_change` |
| Buffering | `rebuffer_start` (cause) · `rebuffer_end` (duration_ms) · `stall_recovered` (step) |
| Quality/tracks | `quality_change` (from/to bitrate, height, reason) · `audio_track_change` · `text_track_change` (language, kind, forced) · `caption_style_change` · `volume_change` (throttled 1/s) |
| Display | `fullscreen_change` · `pip_change` · `cast_start` / `cast_end` · `visibility_change` (app/page foreground/background) |
| Periodic | `heartbeat` (deltas §S10.5) · `timeupdate` (no data; position in the envelope; event-sampled and off by default, §S10.9) |
| DRM | `drm_keysystem_selected` (key system, robustness, security level, hdcp) · `drm_license_requested` · `drm_license_received` (latency_ms, bytes, renewal) · `drm_license_failed` (http_status, code) · `drm_key_status` (kid hash, status) · `drm_session_rebuilt` (key system, close reason, duration_ms, §S6.6); `drm_keysystem_selected` once per load, `drm_license_requested` and `drm_license_received` or `drm_license_failed` once per message (not per attempt) |
| Live TV | `zap` (from/to channel, zap_ms, method `key\|number\|epg\|api\|boot\|landing`; boot/landing views are flagged so audience ratings can exclude them, §S18.5) · `epg_open` · `startover` · `timeshift` |
| UI | `ui_interaction` (control, input `touch\|mouse\|key\|remote\|voice`) · `settings_open` · `thumbnail_scrub` (previews, committed) · `marker_clicked` · `chapter_change` · `rage_click` (≥ 3 activations of one control within 1 s with no state change) · `still_watching_prompt` (response_ms, answer) · `marker_reached` (marker id, type, time; once per pass, §S8.3) |
| Ads | `ad_request` (host, latency_ms) · `ad_break_start` · `ad_start` (ad id, creative id, duration, pod position, ad system) · `ad_quartile` (q 1–4) · `ad_click` · `ad_skip` · `ad_complete` · `ad_error` (vast_code) · `ad_break_end` · `ad_viewability` (viewable, audible) · `pause_ad_shown` · `ad_loudness_adjusted` (measured and target LUFS, attenuation dB, §S9.7) |
| Overlays/commands (compliance) | `overlay_displayed` (proof §S7.13) · `overlay_hidden` · `overlay_ack` · `overlay_tamper` · `command_received` · `command_rejected` (reason; `channel` is `api`, `inband`, `license` or `command`; for API and in-band overlays `command_id` is the overlay id; signature failures report `signature-invalid`, schema failures `invalid` and type-specific failures `payload-invalid`) · `command_executed` |
| Policy | `rating_card_shown` · `parental_block` · `parental_unlock` · `concurrency_denied` · `device_blocked` |
| Offline | `download_start` · `download_progress` (sampled) · `download_complete` · `download_failed` · `offline_play` |
| Diagnostics | `error` (§S13 fields) · `capability_report` (once per install/version) · `memory_warning` · `thermal_warning` · `decoder_reset` · `abr_decision` (sampled trace: buffer_s, throughput estimate, chosen rung, rule) |
| Custom | `custom` (via `analytics.track(name, props)`) |

Event rules (normative): a play intent while paused is `resume` (with its `intent`), not `play_requested`; `playing` carries `cause` (`start`, `resume`, `seek`, `rebuffer`, `retry`); seeks chained before playback settles merge into one `seek` event; `trickplay` is emitted once per run (rate, direction, from_s, to_s, duration_ms); `rate_change` excludes low-latency catch-up adjustments; `quality_change` fires when the switch is rendered; `zap` is emitted at the first frame, in the new session; `heartbeat` also carries `elapsed_ms`, and `auto_tuned` is true from a `boot` or `landing` zap until the first viewer input; `session_start.reason` is `load`, `zap`, `pause-timeout` or `rotation`; `session_end` totals are named `*_count` and `*_duration_ms` and include `error_count`, `fatal_error_code`, `qoe_model` and `latency_p50_s`/`latency_p95_s`/`latency_max_s`. The classes of each event (§S10.7 rule 0) and the type of its `data` are in `schemas/analytics/event-catalogue.json` and `analytics-batch.schema.json`.

### S10.4 Metric definitions (normative)

All durations use the monotonic clock and state-machine intervals (§S3).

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
| `qoe_lin` (research/CI) | `Σ bitrate_Mbps − 4.3 · rebuffer_s − 1 · Σ \|Δ bitrate_Mbps\|` per session (the linear QoE of the MPC/Pensieve line of work, R1 #3); used by ABR regression tests (§S19.7) |
| Alert defaults (BE-5) | startup p50 > 2 s; EBVS > 2 %; rebuffer ratio > 1 % (each second of startup beyond 2 s costs ≈ 5.8 % abandonment, R1 #8); live and VOD alert separately (R1 #9) |

`session_end` carries the totals: play/ad-play/pause/rebuffer durations, counts of pauses, seeks forward/backward, rebuffers, switches; startup_ms; unique_watched_s; completion_pct; avg bitrate; dropped-frame ratio; latency percentiles; QoE score; errors; ads started/completed.

### S10.5 Heartbeat

Every `heartbeatIntervalSec` (VOD 30, live 10) while a session is active, with **deltas since the previous heartbeat**: `play_ms, pause_ms, rebuffer_ms, rebuffer_count, ad_play_ms, seeks_fwd, seeks_back, bytes, avg_bitrate_kbps, dropped_frames, decoded_frames, latency_s, buffer_s, bandwidth_kbps, cdn`. The backend can therefore rebuild every duration even when `session_end` is lost (app killed, TV switched off).

### S10.6 Sessions, identity and groups

- `session_id` (UUIDv7) per `load()`; zapping starts a new session and records `previous_session_id`; live sessions rotate every `analytics.session.maxHours` (default 12, reason `rotation`).
- Device ID per §S16.4. User/subscriber/household IDs come from the host. `identity.hash`: `client` (lower-case hex `sha256(identity.salt + ":" + id)`, or `sha256(id)` when no salt is set; `identity.salt` must come from a signed layer), `server` (raw IDs over TLS to a first-party collector that hashes before storage — recommended when joining with the SMS), or `none` (raw IDs to first-party sinks only, under a documented legal basis; nothing is hashed).
- **Per-individual analytics** = filter by `user.id`, `device.id`, `subscriber_id` or `household_id`. **Group analytics** = aggregate by `user.groups` (static config + host groups) and by server-side enrichment (authoritative join of user → plan, region, LCO/MSO, cohort in the collector) — see BE-5.

### S10.7 Transport (normative)

0. **Routing.** Every event in the catalogue (§S10.3) has one or more classes from `analytics`, `compliance`, `diagnostics`, `advertising` (the `DataPurpose` enum; the class list per event is in `schemas/analytics/`). Each sink declares one `purpose` (default `analytics`) and receives an event only when the event has that class **and** the sink's `events` patterns match it. Compliance-class events (`overlay_*`, `command_*`, `rating_card_shown`, `parental_*`, `concurrency_denied`, `device_blocked`) go only to sinks with purpose `compliance`, never to a general analytics sink, whatever its `events` patterns say.
1. `POST` to the sink URL with `Content-Type` per format, `Content-Encoding: gzip` when `compression: gzip` and the platform can compress (web `CompressionStream`, otherwise uncompressed), configured headers, `X-OpenPlayer-Schema`, `X-OpenPlayer-Batch`.
2. **Persist first.** An event is written to the sink's queue before any send is attempted; a batch leaves the queue only when the server acknowledges it (`2xx`). Flush when `maxEvents`, `maxBytes` or `intervalMs` is reached; flush immediately for critical events (`error`, `session_end`, compliance events, sinks marked `critical`) and when the app goes to the background or the page unloads. Web: on unload, use `fetch(…, {keepalive: true})` with batches small enough that all in-flight keepalive bodies stay under the browser's 64 KiB limit (so `batch.maxBytes` ≤ 60 000 is recommended); `navigator.sendBeacon` is used only for sinks without custom headers, because beacons cannot set them and report no acknowledgement. Anything not acknowledged stays queued and is resent on the next start; the server de-duplicates by `event_id` (rule 5).
3. Responses: `2xx` → remove from queue; `400` → the batch is moved out of the send queue, `8002 ANALYTICS_BATCH_REJECTED`; for non-critical sinks it is dropped, for `critical` sinks it is kept in a dead-letter store (part of the persistent queue, never resent automatically, included in `logs.upload` diagnostics bundles) so evidence is never silently lost; `401/403` → refresh the token provider once, then retry; `408/429/5xx`/network → retry after `min(maxDelay, base·2ⁿ) × U(0.8, 1.2)` (base 1 s, max 300 s), honouring `Retry-After`. Other `4xx` answers (`413` too large, `415` unsupported media type or encoding) are handled like `400`. A collector accepts or rejects a request as a whole and, for a later 1.x minor version, ignores unknown members and enum values (§S20).
4. Persistent queue per sink (IndexedDB; Room/SQLite; SQLite/files; files; Roku registry for critical events only; HarmonyOS preferences/RDB), capped by `queue.maxEvents`/`maxBytes`; overflow drops the oldest **non-critical** events and reports `dropped_events` in the next batch (`8001`). Critical events have their own cap (`queue.maxCriticalEvents`, default 20 000); when only critical events remain and that cap is reached, the oldest critical events are dropped, counted in `dropped_critical_events` of the next batch, and `8001` is logged at level `error`.
5. `event_id` and `seq` are assigned at capture, so an event carries the same values in every sink. `seq` starts at 1 with `session_start` and increases monotonically within the session; events outside a session (`session_id: null`, with `content` and `playback` null) are numbered per player. Sinks see gaps where routing, sampling or consent removed events. `previous_session_id` is present on every event of a session started by `zap`, `pause-timeout` or `rotation`; `clock_offset_ms` is null until a first estimate exists. The server orders by (`session_id`, `seq`) and de-duplicates by `event_id`.
6. Sinks are independent (own queue, filter, sampling, retry state).

### S10.8 Clock synchronisation

Optional `analytics.clock.url` returning `{"now": <epochMs>}`: offset = `server_now − (t₀ + t₁)/2` (Cristian's algorithm) every 30 minutes; otherwise derived from collector `Date` headers. Every event carries `clock_offset_ms`; overlay `utc:` scheduling uses the same offset. `now` is in epoch milliseconds, and `t₁ = t₀ +` the monotonic duration of the exchange.

### S10.9 Sampling

Session sampling is decided at `session_start` from a stable hash of the session ID (all-or-nothing, so metrics stay coherent). Event sampling applies only to high-volume events (`timeupdate` off by default, `volume_change`, `abr_decision`). Compliance, error, `session_start` and `session_end` events are never sampled.

### S10.10 Consent gating

With `analytics.consent.required` and no `analytics` consent, only events listed in `analytics.consent.necessaryEvents` (default: compliance proofs and fatal errors, without user identifiers) are sent. Kids mode sends no user or advertising IDs and uses session-only random device IDs. Details in §S17.

Normative rules (per sink):
1. Each purpose maps to a consent category: `analytics` → `analytics`, `advertising` → `advertising`, `diagnostics` → `diagnostics`, `compliance` → `necessary` (processed to meet the operator's legal obligations, §S18, never consent-based).
2. **Capture.** An event is captured for a sink only if that sink's category is granted, or the event is listed in `necessaryEvents`. Events captured only through `necessaryEvents` carry no `user` object, no subscriber or household IDs and no advertising IDs. Compliance-class events keep `device_id` and the hashed subscriber ID because the operator's legal duty requires them, and they go only to compliance sinks. Through `necessaryEvents`, `error` events are captured only when their severity is `fatal`.
3. Consent is applied before capture, before persistence and before every replay from the queue, not only before sending.
4. **Withdrawal.** When a category is withdrawn, queued events of sinks in that category are deleted immediately (including those waiting offline) and are never replayed; events already acknowledged by the server are the server's responsibility (BE-3 data-subject requests).
5. An account change (`analytics.setUser()` with a different ID, or a new host context) flushes the current queue under the old identity first, then starts new batches.

### S10.11 Unconventional analytics (catalogue)

| # | Signal | How (client events → server computation) | Why it helps |
|---|---|---|---|
| 1 | Seek-intent classes | seeks + chapters: skip-intro, skip-recap, rewatch (back ≤ 60 s), scrub-explore (≥ 3 previews, no commit), ad-avoid | content editing, intro/recap buttons |
| 2 | Most-replayed heatmap | watched ranges with multiplicity → 100 bins | shown on the bar (§S8.3), highlight clipping |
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

### S10.12 Adapters

Plugins map OpenPlayer events to third-party SDKs or APIs: Mux Data, Conviva, NPAW (Youbora), Bitmovin Analytics, Datazoom, Nielsen DCR/DTVR, Comscore, Adobe Streaming Media Collection, GA4 Measurement Protocol, Segment/RudderStack, Kafka REST Proxy, Splunk HEC, Elasticsearch, Loki. Each adapter documents its mapping table and is tested with recorded event sequences.

### S10.13 CMCD and CMSD

When `streaming.cmcd.enabled` and the engine has `networkHooks`, segment and manifest requests carry CMCD keys (session ID = `session.id`, content ID = `content.id`, buffer length, encoded and measured bitrate, object type, requested throughput, startup flag, etc.) as the `CMCD` query parameter or the `CMCD-Request`/`CMCD-Object`/`CMCD-Status`/`CMCD-Session` headers. CMCD v2 event-mode reports go to `streaming.cmcd.eventReporting.url`. CMSD response headers are parsed into the `request` engine event and analytics. Exact key lists per CMCD version are in Appendix R5.

## S11. Logging and diagnostics

- **Record:** `{ "ts", "mono_ms", "level", "cat", "msg", "data", "session_id", "seq" }`; levels `trace|debug|info|warn|error|fatal`; categories `config|net|manifest|abr|buffer|engine|drm|overlay|command|ads|analytics|ui|a11y|policy|livetv|offline|platform|plugin`.
- **Local:** ring buffer (`logging.ringBufferSize`, default 2000, ≤ 512 KB) + platform console when `logging.console` (browser console; Logcat tag `OpenPlayer`; `os.Logger` subsystem `dev.openplayer`; stderr/journald; Roku debug console (port 8085); HarmonyOS `hilog`).
- **Redaction:** keys and URL query parameters matching `logging.redact` (case-insensitive) become `[redacted]`; DRM challenges/licenses are logged only as size + SHA-256.
- **Remote:** a sink like analytics (batch, gzip, retry, small persistent queue of 500 records) at `logging.remote.url`, threshold `logging.remote.level`, NDJSON or OTLP logs.
- **On demand:** `logs.upload` command or `diagnostics.uploadLogs()` posts the ring buffer + a diagnostics snapshot (versions, config hash, capabilities, current stats, last 20 errors) and returns a ticket ID shown to support.
- **Remote log level:** `diagnostics.set {logLevel, durationMin, sessionIds?}` raises verbosity for a limited time, then reverts.
- **Stats overlay** ("stats for nerds"): engine, format, variant (resolution/bitrate/codec/fps), buffer, bandwidth, dropped frames, latency, key system/robustness/HDCP, CDN host, short session ID. Toggled by API, by `diagnostics.set {statsOverlay: true}`, or by a configurable hidden key sequence on TVs.
- **Crashes:** web `error`/`unhandledrejection` filtered to OpenPlayer frames; Android chained `UncaughtExceptionHandler` + `ApplicationExitInfo` (native crashes, ANRs) on API 30+; Apple MetricKit `MXCrashDiagnostic`/`MXHangDiagnostic`; C++ Crashpad minidumps (Linux/Windows); HarmonyOS `hiAppEvent` crash events; Roku: last-session error only. Reports include the last 200 log records and go to `logging.crash.url`.

- **Logger details:** one level threshold applies to the ring buffer and the console; `setLogLevel` overrides `logging.level` for the player's lifetime; the 512 KiB limit uses the JSON length as the size estimate; redaction covers object member names and `name=value` pairs inside any string; binary values are logged as `{size, sha256}`; `seq` is per process.
- **Wire formats** (`schemas/diagnostics/`): log records (`log-record`; optional `player_id`; `seq` is per process), log batches (`{schema: "openplayer.logs/1.0", batch_id, sent_at, dropped_records, context, records}`; NDJSON lines carry `context`), crash reports (`openplayer.crash/1.0`; a fatal crash is reported at the next start) and diagnostics bundles (`openplayer.diagnostics/1.0`, including the dead-letter store of §S10.7 rule 3). A bundle is POSTed to `logging.remote.url`, which answers `{"ticketId": "…"}`; without that URL, `uploadLogs()` rejects with `9002` and `logs.upload` is acked `failed`. The ack carries `details.ticketId`. The collector derives the ticket ID from `bundle_id`, so a resent bundle gets the same ticket.

## S12. Command channel (EMM-class delivery)

### S12.1 Transports

| `type` | Mechanics |
|---|---|
| `websocket` | `wss://`, subprotocol `openplayer.cmd.v1`. Browsers cannot set headers on WebSockets, so web authenticates with a first message `{"type":"auth","token":…,"deviceId":…,"cursor":…}` within 5 s; native clients may send `Authorization` and still send the `auth` message (without `token`). App-level `ping` every 30 s. Reconnect with backoff 1 s → 60 s ± 20 % jitter; the `auth` message carries the last processed `cursor`, and the server replays every command after it. |
| `sse` | `EventSource`/streaming GET with `Last-Event-ID` = the last processed cursor; acks via HTTP POST. |
| `mqtt` | MQTT 5 over TLS (native STBs) or over WebSocket (web). Topics `op/v1/d/{deviceIdHash}`, `op/v1/u/{userHash}`, `op/v1/g/{group}`, `op/v1/ch/{channelId}`, `op/v1/all` (hashes are `sha256` hex, §S4.5); QoS 1; persistent session (expiry 1 day). Suited to millions of STBs. |
| `poll` | `GET url` with header `X-OpenPlayer-Cursor: <cursor>` every `intervalSec` ± 10 % → `{"commands":[…],"cursor":"<opaque>"}`; `ETag` supported. `intervalSec` applies while the app runs in the foreground (an in-process timer); in the background, delivery relies on `push` and the platform's schedulers, whose minimums apply (Android WorkManager periodic work runs at most every 15 minutes). |
| `push` | FCM / APNs / HMS Push silent message → immediate poll. |

The first transport is primary. A later `poll` entry runs alongside it from `connect()` as a safety net; the other entries are fallbacks, started when every transport has been down for more than 60 s and stopped when the primary returns. `6105` is raised once per outage.

**Cursors.** Every delivery (WebSocket message, SSE event, poll response) carries a server-assigned opaque `cursor` for that transport endpoint. The client persists the last cursor it has processed, per endpoint, and sends it when it reconnects or polls; the server then delivers everything after it. Cursors only drive delivery: duplicates and out-of-order deliveries across transports are absorbed by the per-issuer ledger (§S12.2 step 5), so no command runs twice.

**Transport details.** WebSocket: an acknowledgement message from the client carries a `batchId`, and the server confirms it with `{"type":"acked","batchId":…}` (until then the acks stay in the persistent queue); a missing pong 10 s after a ping means the connection is down; server error codes are `auth-timeout`, `auth-failed`, `cursor-unknown`, `message-invalid`, `rate-limited` and `server-error`. SSE: event `id` = cursor, `data` = envelope. MQTT: payload = envelope; acks are published with QoS 1 to `op/v1/acks/{deviceIdHash}`. Poll: each envelope in a response is validated on its own, and the cursor is persisted after processing. Message formats: `schemas/commands/`.

### S12.2 Envelope and verification

```jsonc
{ "v": 1, "id": "cmd-01JF…", "seq": 1234, "issuer": "sms.example.com",
  "type": "overlay.show", "issuedAt": "2026-12-18T09:59:58Z", "notBefore": null, "expiresAt": "2026-12-18T23:59:59Z",
  "target": { "all": false, "devices": ["…"], "users": [], "subscribers": [], "households": [], "groups": ["lco:LCO-4411"],
              "channels": [], "contents": [], "regions": ["IN-KA"], "platforms": [], "percent": 100 },
  "payload": { /* type-specific, e.g. an overlay command (§S7.3) */ },
  "ack": { "required": true, "levels": ["received", "executed"] },
  "sig": "<JWS compact, detached payload = JCS(envelope without sig)>" }
```

Verification order (normative):
1. **Schema** valid and `v` supported, else `6107 COMMAND_INVALID`.
2. **Signature:** JWS over `JCS(envelope without sig)`, `alg` ∈ {`EdDSA`, `ES256`}, `kid` in `security.trustedKeys` or the verified keyset and not revoked → else `6101`.
3. **Key authorisation** (§S16.2): the key's `op` claims list the purpose `command`, the envelope's `issuer`, the app's `tenantId`, and a type pattern that matches `type` → else `6101` with reason `key-not-authorised`. **Privileged types** — `player.*`, `device.*`, `config.*`, `logs.upload`, `diagnostics.set`, `parental.update`, `analytics.set`, and `emergency.alert` carrying `tuneTo` — match only patterns that name them explicitly (`player.tune`, `device.*`); `*` and other wildcards never grant them.
4. **Time:** `issuedAt ≤ now + maxClockSkewSec` and `expiresAt > now`, else `6102`. If `notBefore` is later than `now + maxClockSkewSec`, the command is persisted and held; it is acked `received` now and goes through steps 4–8 again when `notBefore` arrives.
5. **Ordering, per issuer:** the client keeps a durable ledger per issuer: `high`, the highest `seq` accepted so far, and the set of accepted `seq` values in `(high − 1024, high]`. A command is accepted when `seq > high − 1024` and its `seq` is not in the set; it is then recorded in the ledger **before** any side effect runs (at-most-once execution). A `seq` already in the set → `6103 COMMAND_REPLAYED`; a `seq` at or below `high − 1024` → `6102` with reason `outside-window`. There is no ID-based fallback.
6. **Target** matches the device (below), else acked `rejected` with reason `not-targeted` and dropped silently (no error event).
7. `type ∈ commands.allowedTypes`, else `6104`.
8. **Dispatch.**

A signature that is present is always verified, whatever the configuration says. A command held by `notBefore` is acked `received` once, when it is held, and enters the ledger when it is released.

**Targeting:** identity selectors (`all`, `devices`, `users`, `subscribers`, `households`, `groups`) are OR-ed; constraints (`channels`, `contents`, `regions`, `platforms`, `percent`) are AND-ed. Types `player.*`, `device.*` and `config.*` **always** require a valid signature, whatever the configuration says. Every rejection of a parseable envelope is acked with status `rejected` and the reason.

**Signature profile.** Configurations, commands and overlays are signed alike: a compact JWS with a detached, unencoded payload (RFC 7797: `b64: false`, `crit: ["b64"]`), the payload being the exact bytes (configurations) or `JCS(object without sig)` (commands, overlays). An overlay's own `sig` is ignored when it arrives inside an envelope; licence-piggyback overlays follow the in-band rule (key purpose `overlay`).

**Envelope details.** `target` and `payload` are required; `issuer` is 1–253 characters from `[A-Za-z0-9._:-]`; `seq` ≤ 2⁵³ − 1; `ack` defaults to `{required: false, levels: ["received"]}`, and negative acks are always sent for parseable envelopes. Every verification failure is acked `rejected`, including expiry on arrival (reason `expired`); status `expired` is for commands or overlays that expire after acceptance; `failed` is for handler failures, including an allowed type without a handler (reason `unsupported-type`, `6106`). The reason codes per verification step are tabulated in `schemas/commands/README.md`.

### S12.3 Command catalogue

| Type | Payload | Effect |
|---|---|---|
| `overlay.show` / `overlay.update` / `overlay.hide` / `overlay.clear` | overlay command / `{id, patch}` / `{id}` / `{layer?, kind?}` | §S7 |
| `message.mail` | `{id, subject, body, priority, expiresAt}` | stored in the inbox (`commands.getInbox()`, `markRead`, `delete`); badge in UI |
| `message.forced` | `{text, ackLabel, …}` | shorthand for a `forced-message` overlay |
| `emergency.alert` | `{text, severity, area, expiresAt, cap?, audio?, tuneTo?}` | emergency overlay; optional force-tune |
| `player.stop` / `player.reload` | `{reason, message?}` | stop with message / reload current source |
| `player.tune` | `{channelId \| url, force, returnAfterSec?}` | force-tune (e.g. emergency channel) |
| `device.block` / `device.unblock` | `{reason, message, until?}` | blacklisting: stop playback, persistent blocking screen until unblocked |
| `config.refresh` / `config.patch` | `{}` / `{patch (RFC 7396 merge patch), ttlSec}` | fetch remote config / temporary signed patch |
| `logs.upload` / `diagnostics.set` | `{since, until, level, ticket}` / `{logLevel, statsOverlay, durationMin}` | §S11 |
| `markers.add` / `markers.update` / `markers.remove` / `markers.clear` | `{contentId \| channelId, markers[] \| ids[]}` | live playback-bar artifacts (§S8) |
| `analytics.flush` / `analytics.set` | `{}` / `{sampling…}` | flush queues / adjust sampling |
| `ads.break` | `{durationSec, vastUrl?}` | trigger a live client-side break where no SCTE-35 exists |
| `parental.update` | `{maxAllowedRating, pinReset}` | update parental policy |
| `ping` | `{}` | ack only |
| `x-<vendor>.<name>` | any | handled by `commands.registerHandler` |

An allowed type whose module a package does not have yet is acked `failed` with reason `unsupported-type` (`6106`). `message.forced` and `emergency.alert` use `payload.id` as the overlay id, else the envelope id.

Payload rules (normative; full definitions in `schemas/commands/command-payloads.schema.json`): `message.mail` — subject ≤ 128 characters, body ≤ 4 096, `lang`, priority 0–100; `message.forced` expands into a `forced-message` overlay; `emergency.alert` — `severity` uses CAP values, `area` is the CAP `areaDesc` (recorded, not drawn), `cap` holds the CAP XML (≤ 64 KiB), `audio {tone, url}`, `tuneTo {channelId | url, returnAfterSec}`; `player.tune` with `force` stops the viewer from changing channel until `returnAfterSec` has elapsed; `config.patch` is applied on top of layer 6 with the lock and guard rules of a signed remote layer and survives restarts until `ttlSec` ends; `diagnostics.set` needs at least one setting and `durationMin` ≤ 1 440; `markers.*` name exactly one of `contentId` and `channelId`, apply only while that content is loaded, and `markers.clear` removes only command-delivered markers; `ads.break` without `vastUrl` uses the `ads.schedule.breaks` entry with the same id; `overlay.update`, `overlay.hide` and `overlay.clear` reach only overlays that the same issuer sent over the command channel; `parental.update` removes the limit with `removeLimit: true`.

### S12.4 Acknowledgements

`POST commands.ackUrl` (reference backend path `/v1/acks`, BE-2) or over the WebSocket/MQTT connection, batched up to 20 as `{"acks":[…]}`, each `{"cmdId","issuer","seq","deviceId","status","reason","ts","details"}`, where `status ∈ received | executed | displayed | completed | rejected | expired | failed`. Acks are persisted and retried with the analytics backoff. An end-to-end vector sends a command through BE-2 and checks the ack arrives at `/v1/acks`. Acks go to `commands.ackUrl` when it is set, otherwise in WebSocket `ack` messages; one batch is in flight at a time, and a failed batch is retried after the larger of `min(300 s, 1 s·2ⁿ) × U(0.8, 1.2)` and `Retry-After`.

## S13. Errors

### S13.1 Error object

```ts
interface OpenPlayerError {
  code: number;                  // §S13.3
  name: string;                  // e.g. 'DRM_LICENSE_REJECTED'
  category: 'network' | 'manifest' | 'media' | 'drm' | 'ads' | 'overlay' | 'command' | 'config' | 'security' | 'analytics' | 'storage' | 'platform';
  severity: 'fatal' | 'recoverable' | 'warning';
  message: string;               // English, for developers; never shown to end users
  platformCode?: string;         // always namespaced: 'media3:6004', 'mediaerror:3', 'coremedia:-12938', 'hresult:0x…',
                                 // 'gst:stream/decrypt-nokey', 'avplay:PLAYER_ERROR_CONNECTION_FAILED', 'roku:drm', 'ohos:<code>'
  httpStatus?: number;  url?: string /* redacted per logging.redact */;  vastCode?: number;  keySystem?: string;
  retryable: boolean;  attempts: number;
  sessionId: string | null;  position: number | null;  ts: string;
  supportCode: string;           // shown to users, e.g. "OP-4004-7KQ2" (rule below)
  userMessageKey: string;        // i18n key of the end-user message (§S13.5)
  cause?: OpenPlayerError | { message: string };
}
```

`sessionId` is the session the error belongs to. An error that rejects an API call (for example `9009` when a later call supersedes it) carries the session that was current when the call was made — for `load()`, the session that `load()` started, so a superseded `load()` names its own session, not its successor's. Any other error carries the session current when it is raised; outside a session it is `null`. `supportCode` is derived from the same session.

`fatal` → state `error`, engine stopped (§S3 rule 7). `recoverable` → handled internally (retry, failover, skip, downgrade) and emitted as a `warning` event + log record. `warning` → informational. Every error, whatever its severity, produces one log record (§S11) and, unless sampled out, one `error` analytics event. Media3 uses similar thousands ranges for its own codes, which is why `platformCode` is always namespaced.

**Support code:** `OP-<code>-` followed by the first 4 characters of base32 (RFC 4648, upper case, no padding) of the SHA-256 of the lower-case session ID; without a session, of the player ID; before the player exists, `OP-<code>` alone. (The session ID itself would not do: the first characters of a UUIDv7 encode the time and repeat for days.) Each error is logged at level `fatal` (fatal), `error` (recoverable) or `warn` (warning). Platform codes use the namespaces defined in `schemas/errors/platform-mappings.json` (`sources[].codeFormat`), which adds `mse:`, `eme:` (`<method>/<DOMException name>`), `avfoundation:`, `winrt:` and `cas:<vendor>/<code>` to those above; the Shaka engine reports `shaka:<code>` (VIDEO_ERROR 3016 as `mediaerror:<code>`), mapped by the documented table in `@openplayer/engine-shaka`. Errors that reject an API call (`9009`, `9010` and other rejections) are reported through the rejection and a log record only, not as `error` or `warning` events. A guard failure without `compliance.strict` is `7001` with severity recoverable; an unknown profile ID is a fatal `7001`; an `extends` document that cannot be loaded is skipped with a recoverable `7003`.

### S13.2 Platform error mapping (normative examples; each platform's P1 owns the complete table)

| Source | Examples → OpenPlayer code |
|---|---|
| Web `HTMLMediaElement.error` | `MEDIA_ERR_NETWORK` (2) → 1002 · `MEDIA_ERR_DECODE` (3) → 3001 · `MEDIA_ERR_SRC_NOT_SUPPORTED` (4) → 2002 or 3002 · `MEDIA_ERR_ABORTED` (1) → ignored |
| Web MSE / EME | `QuotaExceededError` from `appendBuffer` → 3009 · `requestMediaKeySystemAccess` rejected for every config → 4001 · `setServerCertificate` rejected → 4002 · `generateRequest` rejected → 4006 |
| Media3 `PlaybackException.errorCode` | `IO_NETWORK_CONNECTION_FAILED` (2001) → 1001/1002 · `IO_NETWORK_CONNECTION_TIMEOUT` (2002) → 1003 · `IO_BAD_HTTP_STATUS` (2004) → 1002 (2009 for a manifest 404) · `BEHIND_LIVE_WINDOW` (1002) → 2007 · `PARSING_MANIFEST_MALFORMED` (3002) → 2001 · `DECODER_INIT_FAILED` (4001) → 3004 · `DECODING_FAILED` (4003) → 3001 · `DECODING_FORMAT_EXCEEDS_CAPABILITIES` (4004) → 3002 · `AUDIO_TRACK_INIT_FAILED` (5001) → 3007 · `DRM_SCHEME_UNSUPPORTED` (6001) → 4001 · `DRM_PROVISIONING_FAILED` (6002) → 4007 · `DRM_LICENSE_ACQUISITION_FAILED` (6004) → 4003 or 4004 by HTTP status · `DRM_DISALLOWED_OPERATION` (6005) → 4010 · `DRM_SYSTEM_ERROR` (6006) → 4012 · `DRM_DEVICE_REVOKED` (6007) → 4008 · `DRM_LICENSE_EXPIRED` (6008) → 4011; the request type is that of the failed load (`manifest` while no manifest has loaded); `BEHIND_LIVE_WINDOW` is recovered by the engine (back to the live edge, prepare again) and reported as warning `2007` |
| AVFoundation | `AVPlayerItem.error` (domains `AVFoundationErrorDomain`, `CoreMediaErrorDomain`) and `errorLog()` events, e.g. CoreMedia −12938 (HTTP 404) → 1002/2009, −12660 (HTTP 403) → 1002, −12889 (no response for a segment) → 1003; `AVContentKeyRequest` failures → 4004/4005 |
| WinRT | `MediaPlayerFailedEventArgs.Error` (`NetworkError`, `DecodingError`, `SourceNotSupported`) + `ExtendedErrorCode` (HRESULT); PlayReady service-request HRESULTs → 4004/4007 |
| GStreamer | `GST_MESSAGE_ERROR`: `GST_RESOURCE_ERROR_*` → 1xxx · `GST_STREAM_ERROR_DECODE` → 3001 · `GST_STREAM_ERROR_CODEC_NOT_FOUND` → 3002 · `GST_STREAM_ERROR_DECRYPT` → 4012 · `GST_STREAM_ERROR_DECRYPT_NOKEY` → 4004 |
| Tizen AVPlay | `onerror` values: `PLAYER_ERROR_CONNECTION_FAILED` → 1002 · `PLAYER_ERROR_NOT_SUPPORTED_FILE` → 2002 · `PLAYER_ERROR_INVALID_URI` → 2009 · `PLAYER_ERROR_SEEK_FAILED` → 3003; DRM errors from `onevent`/`ondrmevent` → 4xxx |
| Roku | `Video.errorCode`, `errorMsg`, `errorInfo` (`category`, `drm_code`, `source`) → by category |
| HarmonyOS | `AVPlayer` `'error'` callback `BusinessError.code` (Media Kit, DRM Kit) → table in HARMONY-1 |

Common rules apply before the per-source rows: HTTP 451, or 403 with `X-OpenPlayer-Reason: geo`, → 1008; a manifest 404 or 410 → 2009. A native error that no row maps becomes 3003. The complete tables — including how the alternatives above are decided (e.g. `MEDIA_ERR_SRC_NOT_SUPPORTED` → 3002 when the codec is known to be undecodable, else 2002; Media3 2001 → 1001 when offline; Media3 6004 and failed `AVContentKeyRequest`s → 4004 on HTTP 4xx, otherwise 4003 or 4005) — are in `schemas/errors/platform-mappings.json`, where rows marked `normative` restate this section.

### S13.3 Catalogue

The machine-readable catalogue, `schemas/errors/catalogue.json`, also records for every code whether it is retryable (repeating can succeed without changing content, configuration or entitlement) and, where a severity depends on context, each case.

**1xxx — Network**

| Code | Name | Severity | Raised when | Recovery |
|---|---|---|---|---|
| 1001 | NETWORK_OFFLINE | recoverable → fatal after `playback.offlineTimeoutSec` (60) | the OS reports no connectivity | stop fetching, resume on reconnect |
| 1002 | HTTP_ERROR | recoverable (segment) / fatal (manifest) | non-2xx after retries; only network errors, timeouts, 408, 429 and 5xx are retried (`streaming.retry`), any other status fails at once | CDN failover (`streaming.cdn`) |
| 1003 | REQUEST_TIMEOUT | as 1002 | timeout after retries | failover, ABR down-switch |
| 1004 | DNS_FAILURE | as 1002 | name resolution failed | failover |
| 1005 | TLS_ERROR | fatal | handshake, certificate or pin failure | none (security) |
| 1006 | CORS_BLOCKED | fatal | web: opaque failure (status 0) while online | fix server CORS headers |
| 1007 | CDN_FAILOVER_EXHAUSTED | fatal | every base URL failed | auto-retry (§S13.4) |
| 1008 | GEO_BLOCKED | fatal | HTTP 451, or 403 with header `X-OpenPlayer-Reason: geo` | none |

**2xxx — Manifest and source**

| Code | Name | Severity | Raised when | Recovery |
|---|---|---|---|---|
| 2001 | MANIFEST_PARSE_ERROR | fatal | malformed MPD/M3U8 | none |
| 2002 | FORMAT_UNSUPPORTED | fatal | no engine on this platform handles the format or protocol | next engine in `playback.engine` |
| 2003 | NO_PLAYABLE_VARIANTS | fatal | every variant filtered out (codec, DRM, HDCP, caps); `message` lists the reasons | none |
| 2004 | LIVE_MANIFEST_STALE | recoverable → fatal after 6 × target duration | live playlist/MPD stops updating | reload, then failover |
| 2005 | TIMELINE_INCONSISTENT | recoverable | discontinuity, period or PDT mismatch | resync, gap jump |
| 2006 | CONTENT_STEERING_FAILED | warning | steering manifest unavailable | keep current pathway |
| 2007 | BEHIND_LIVE_WINDOW | recoverable | position left the DVR window | seek to the live edge (start-over: window start) |
| 2008 | MANIFEST_FEATURE_UNSUPPORTED | recoverable | xlink, unknown addressing, unknown `EssentialProperty` | drop the element; if nothing remains → 2003 |
| 2009 | SOURCE_NOT_FOUND | fatal | manifest 404/410 | none |

**3xxx — Media pipeline**

| Code | Name | Severity | Raised when | Recovery |
|---|---|---|---|---|
| 3001 | DECODE_ERROR | recoverable once, then fatal | decoder failure | reset decoder at the position, then lower variant |
| 3002 | CODEC_UNSUPPORTED | fatal if no other variant | codec not decodable | filter variants (→ 2003) |
| 3003 | MEDIA_PIPELINE_ERROR | recoverable once | MSE append/SourceBuffer, demux or seek failure | recreate the pipeline at the position |
| 3004 | DECODER_INIT_FAILED | recoverable | no decoder available (resources) | release and retry; lower resolution |
| 3005 | STALL_UNRECOVERABLE | fatal | §S3 rule 3 exhausted | auto-retry |
| 3006 | VIDEO_SURFACE_ERROR | recoverable | surface lost or recreated | re-attach |
| 3007 | AUDIO_OUTPUT_ERROR | recoverable | audio sink/passthrough failure | fall back to PCM stereo |
| 3008 | TEXT_TRACK_ERROR | warning | subtitle fetch/parse failure | disable that track |
| 3009 | BUFFER_QUOTA_EXCEEDED | recoverable | memory quota reached | evict back buffer, reduce forward goal |

**4xxx — DRM and CAS**

| Code | Name | Severity | Raised when | Recovery |
|---|---|---|---|---|
| 4001 | DRM_NO_SUPPORTED_KEY_SYSTEM | fatal | §S6.3 found no usable system | none |
| 4002 | DRM_CERTIFICATE_FAILED | fatal (FairPlay) / recoverable (Widevine) | certificate fetch/parse failed | Widevine continues without privacy mode |
| 4003 | DRM_LICENSE_NETWORK | fatal | network/5xx after retries and failover | auto-retry |
| 4004 | DRM_LICENSE_REJECTED | fatal | 4xx from the license server | none; `message` carries the redacted server reason |
| 4005 | DRM_LICENSE_INVALID | fatal | CDM rejected the license | none |
| 4006 | DRM_SESSION_FAILED | fatal | session create/generateRequest/load failed | recreate MediaKeys once |
| 4007 | DRM_PROVISIONING_FAILED | fatal | provisioning/individualisation failed | retry once |
| 4008 | DRM_ACCESS_DENIED | fatal | protected playback disabled by user/OS, device revoked, CDM missing | user message explains the setting |
| 4009 | DRM_LICENSE_URL_MISSING | fatal | no license URL anywhere (§S6.2) | none |
| 4010 | DRM_OUTPUT_RESTRICTED | fatal / recoverable (downgrade) | §S6.5 | downgrade |
| 4011 | DRM_KEY_EXPIRED | fatal | expired and not renewable | none |
| 4012 | DRM_CDM_ERROR | fatal | CDM internal error after one session recreation | none |
| 4013 | DRM_RENEWAL_FAILED | recoverable until expiry | renewal failed | backoff retries |
| 4014 | DRM_SECURE_DECODER_UNAVAILABLE | recoverable | secure decoder missing or busy | lower robustness if policy allows |
| 4020 | DRM_CONCURRENCY_LIMIT | fatal | heartbeat denied (§S6.7) | none |
| 4021 | DRM_HEARTBEAT_LOST | fatal | heartbeat unreachable beyond `offlineGraceSec` | auto-retry |
| 4030 | CAS_NOT_ENTITLED | fatal | CAS reports no entitlement | none |
| 4031 | CAS_ERROR | fatal | CAS init, smart card or pairing error (vendor code in `platformCode`) | none |
| 4040 | DRM_OFFLINE_LICENSE_INVALID | recoverable online / fatal offline | offline license expired, revoked or bound to changed hardware | re-acquire when online |

**5xxx — Ads** (never fatal to content; `vastCode` is the IAB VAST error code fired to `Error` URLs)

| Code | Name | `vastCode` |
|---|---|---|
| 5001 | AD_REQUEST_FAILED | 301, 900 |
| 5002 | AD_PARSE_ERROR | 100, 101, 102 |
| 5003 | AD_WRAPPER_LIMIT | 302 |
| 5004 | AD_NO_FILL (warning) | 303 |
| 5005 | AD_MEDIA_UNSUPPORTED | 403, 406 |
| 5006 | AD_PLAYBACK_FAILED | 400, 401, 402, 405 |
| 5007 | AD_INTERACTIVE_OR_VERIFICATION_FAILED | 409, 410, 902 |
| 5008 | AD_NONLINEAR_OR_COMPANION_FAILED | 500–503, 600–604 |
| 5009 | AD_SSAI_SESSION_FAILED | — (play `ads.ssai.fallbackUrl` or the unstitched source) |

**6xxx — Overlays (60xx) and commands (61xx)**

| Code | Name | Severity | Raised when |
|---|---|---|---|
| 6001 | OVERLAY_SIGNATURE_INVALID | warning (rejected) | §S7.4 rule 9 |
| 6002 | OVERLAY_EXPIRED | warning | §S7.4 rule 8 |
| 6003 | OVERLAY_TAMPER_DETECTED | per `tamperAction` (`stop`/`blackout` are fatal) | §S7.12 |
| 6004 | OVERLAY_INVALID | warning (rejected) | schema or limits violated |
| 6005 | OVERLAY_ASSET_TIMEOUT | warning | §S7.10 |
| 6006 | OVERLAY_FINGERPRINT_TOO_SHORT | warning (rejected) | §S7.4 rule 2 |
| 6007 | OVERLAY_FLASH_CLAMPED | warning | §S7.4 rule 6 |
| 6008 | OVERLAY_LAYOUT_FALLBACK | warning | §S7.8 grid fallback |
| 6009 | OVERLAY_UNRENDERABLE_SURFACE | warning | §S7.15 `allow` |
| 6101 | COMMAND_SIGNATURE_INVALID | warning (rejected) | §S12.2 |
| 6102 | COMMAND_EXPIRED | warning | outside validity window or beyond clock skew |
| 6103 | COMMAND_REPLAYED | warning | `seq` already in the issuer's ledger (§S12.2 step 5) |
| 6104 | COMMAND_TYPE_NOT_ALLOWED | warning | type not in `commands.allowedTypes` |
| 6105 | COMMAND_CHANNEL_DOWN | warning | all transports down > 60 s |
| 6106 | COMMAND_HANDLER_FAILED | warning | a handler threw |
| 6107 | COMMAND_INVALID | warning (rejected) | envelope fails schema validation or has an unsupported `v` (§S12.2 step 1) |

**7xxx — Configuration, security and policy**

| Code | Name | Severity | Raised when |
|---|---|---|---|
| 7001 | CONFIG_INVALID | fatal for the bundled layer at `create()`; other layers are rejected | schema validation failed |
| 7002 | CONFIG_SIGNATURE_INVALID | recoverable (cached/bundled config stays) | §S4.3 |
| 7003 | CONFIG_FETCH_FAILED | per `remote.onFailure` | §S4.3 |
| 7004 | CONFIG_MACRO_UNRESOLVED | request not sent | §S4.5 |
| 7005 | CONFIG_VERSION_UNSUPPORTED | layer rejected | `version` newer than the package supports |
| 7006 | CONFIG_KEY_LOCKED | warning | §S4.2 locks |
| 7007 | PLUGIN_NOT_REGISTERED | layer rejected | config names a plugin the host did not register |
| 7008 | PLUGIN_FAILED | recoverable | plugin threw; it is disabled for the session |
| 7009 | TOKEN_PROVIDER_FAILED | fatal for the request that needed it | host token provider rejected or timed out (5 s) |
| 7010 | ATTESTATION_FAILED | per server policy | §S16.7 |
| 7011 | SCREEN_CAPTURE_DETECTED | per `security.screenCapture` | §S16.6 |
| 7012 | DEVICE_BLOCKED | fatal | `device.block` command |
| 7013 | PARENTAL_PIN_REQUIRED | recoverable (PIN dialog) | rating above `parental.maxAllowedRating` |

**8xxx — Analytics and storage**

| Code | Name | Severity | Raised when |
|---|---|---|---|
| 8001 | ANALYTICS_QUEUE_OVERFLOW | warning | §S10.7 rule 4 |
| 8002 | ANALYTICS_BATCH_REJECTED | warning | HTTP 400 from a sink |
| 8003 | ANALYTICS_SINK_UNREACHABLE | warning | 10 consecutive failed flushes |
| 8004 | STORAGE_QUOTA_EXCEEDED | warning | persistent storage full |
| 8005 | STORAGE_UNAVAILABLE | warning | private mode, eviction, permissions |
| 8006 | DOWNLOAD_FAILED | recoverable | offline download failed (§S6.8) |

**9xxx — Platform**

| Code | Name | Severity | Raised when |
|---|---|---|---|
| 9001 | PLATFORM_UNSUPPORTED | fatal | OS/runtime below the package minimum |
| 9002 | FEATURE_UNSUPPORTED | warning, or fatal when the feature is required | e.g. offline on TVs |
| 9003 | CAPABILITY_MISSING | warning (logged once per session) | engine lacks a capability (§S5) |
| 9004 | OVERLAY_SCOPE_DOWNGRADED | warning | `system` scope unavailable (§S7.6) |
| 9005 | AUTOPLAY_BLOCKED | recoverable | browser autoplay policy; retried muted when `playback.autoplay: "muted-fallback"` |
| 9006 | BACKGROUND_PLAYBACK_RESTRICTED | warning | OS forbids starting or continuing in the background |
| 9007 | RESOURCE_CONFLICT | fatal or recoverable | decoder, tuner or audio focus taken by another app |
| 9008 | SYSTEM_RESOURCE_PRESSURE | warning | low-memory or thermal signal |
| 9009 | OPERATION_ABORTED | warning | a pending `load()`, `play()` or `seek()` was superseded by a later call, `unload()` or `destroy()` (§S3 rules 9–13) |
| 9010 | INVALID_STATE | warning (call rejected) | an API call is not allowed in the current state, or the player is destroyed (§S3 rules 12–13) |

### S13.4 Automatic retry

`playback.autoRetry` reloads the source at the last position (live: the live edge) after `delayMs[n]` for codes 1001, 1002, 1003, 1007, 2004, 3005, 4003 and 4021, up to `maxAttempts` per session. Retries are visible in analytics (`error.retried = true`, then `playing`). The error screen appears only after the last attempt. Details: the reload happens after `delayMs[n]` (the last entry repeats); VOD restarts at the last position and live without a start position; the session ID is kept and the error's `attempts` counts the retries already made; playback resumes with `play {intent: auto}` when the state before the error was `playing` or `buffering`; an explicit `load()`, `unload()` or `destroy()` cancels a pending retry, and an explicit `load()` resets the count. With `playback.autoplay: "muted-fallback"`, the first `9005` of a source becomes a warning, the player mutes (`volumechange`) and plays again; a second refusal goes to the state machine.

### S13.5 End-user messages

| Key | Codes | Default English text |
|---|---|---|
| `error.offline` | 1001 | "You're offline. Playback will continue when you're back online." |
| `error.network` | 1002–1004, 1007, 2004, 3005, 4003, 4021 | "We're having trouble playing this. Check your connection and try again." |
| `error.region` | 1008 | "This video isn't available in your region." |
| `error.unsupported` | 2002, 2003, 3002, 4001, 9001 | "This video can't be played on this device." |
| `error.output` | 4010 | "Playback is blocked on this display connection. Try another screen or cable." |
| `error.concurrency` | 4020 | "Too many screens are playing. Stop playback on another device to continue." |
| `error.entitlement` | 4030 | "Your subscription doesn't include this channel." |
| `error.protected-playback` | 4008 | "Protected playback is turned off on this device. Turn it on in the device or browser settings and try again." |
| `error.drm` | other 4xxx | "We couldn't verify access to this video." |
| `error.blocked` | 7012 | the operator's message from the command; without one, "This device has been blocked by your service provider." |
| `error.generic` | everything else | "Something went wrong." |

Each error screen shows the `supportCode`, a **Retry** button when `retryable`, and **Report a problem** (uploads diagnostics, §S11) when diagnostics consent allows. Operators replace any text through `ui.i18n.strings`.

## S14. UI and theming

### S14.1 Design tokens

Source of truth: `schemas/tokens/openplayer.tokens.json` in W3C Design Tokens (DTCG) format (`$value`, `$type`). Built-in themes: `dark` (default), `light`, `high-contrast`. Runtime overrides (`ui.theme.tokens`, `ui.setTheme()`) use flat dot paths, optionally per layout (`"size.icon@tv": 40`).

| Token | Default (dark) | Notes |
|---|---|---|
| `color.primary`, `color.onPrimary` | `#3D7EFF`, `#000000` | played bar, focus, selection; text on the accent is black, because white on `#3D7EFF` reaches only 3.7:1 (§S15.8) |
| `color.surface`, `color.onSurface`, `color.onSurfaceMuted` | `#000000`, `#FFFFFF`, `#FFFFFFB3` | control backgrounds, icons, text |
| `color.progress.track` / `.buffered` / `.played` / `.ad` / `.heatmap` | `#FFFFFF33` / `#FFFFFF66` / `{color.primary}` / `#FFC107` / `#FFFFFF40` | playback bar layers |
| `color.live`, `color.focus`, `color.error`, `color.scrim` | `#E53935`, `#FFFFFF`, `#FF5252`, `#000000` | |
| `opacity.controls`, `opacity.surface`, `opacity.scrim`, `opacity.disabled` | 1.0, 0.6, 0.5, 0.38 | `opacity.controls` multiplies the whole control layer ("transparency") |
| `size.icon` | 24 mobile · 28 desktop · 40 TV | logical px (dp/pt/CSS px/FHD px on Roku) |
| `size.touchTarget` | 48 (minimum 24 for WCAG 2.5.8) | |
| `size.progress.height` / `.hover` / `.thumb` | 4 / 6 / 12 (TV 8 / — / 16) | |
| `size.marker`, `size.thumbnail.width` | 16 (TV 24), 160 (TV 320) | |
| `radius.control`, `radius.menu` | 8, 12 | |
| `spacing.xs … xl` | 4, 8, 12, 16, 24 | |
| `font.family.ui`, `font.size.body/caption/title/time`, `font.weight.regular/bold` | system, 14/12/18/14 (TV × 1.5), 400/700 | |
| `motion.duration.fast/normal/slow`, `motion.easing.standard` | 100/200/300 ms, `cubic-bezier(0.2,0,0,1)` | zero under reduced motion |
| `focus.scale`, `focus.ringWidth` | 1.1, 3 | TV focus style (`ui.tv.focusStyle`: `scale`, `ring`, `both`) |

Style Dictionary (`task tokens`) generates: CSS custom properties (`--op-color-primary`) for web/TV web; `OpTokens.kt` (Compose) and `values/op_tokens.xml` (Views); `OPTokens.swift` (SwiftUI/UIKit); `op_tokens.hpp` (C++); `OpTokens.brs` (Roku); `resources/base/element/{color,float}.json` (HarmonyOS).

### S14.2 Controls, regions and slots

Control IDs, usable in `ui.controls.*` arrays: `play` (toggle), `rewind`, `forward`, `previous`, `next`, `volume` (mute + slider), `time` (`elapsed / duration`), `timeRemaining`, `live` (badge and go-to-live), `progress`, `captions`, `audioDescription`, `signLanguage`, `audio`, `quality`, `speed`, `settings`, `chapters`, `keyMoments`, `pip`, `cast`, `airplay`, `fullscreen`, `aspect` (fit/fill/zoom), `lock` (mobile touch lock), `title`, `close`, `channelUp`, `channelDown`, `epg`, `info`, `startOver`, `stats`, `report`, `custom:<id>`. Unknown or unavailable controls (e.g. `airplay` off Apple) are skipped. `captions` and `audioDescription` stay at the first level whenever such tracks exist (EN 301 549 clause 7.3).

Regions: `top`, `center`, `bottomLeft`, `bottomCenter`, `bottomRight`, plus the progress row. Slots let hosts insert their own views: `top:after`, `bottom:before`, `progress:above` (e.g. a live score bug), `settings:<section>`, `companion:<id>`, `pause-screen`, `end-card`, `error-screen`, `poster`, `loading`. `ui.addSlot(slot, view)` takes a platform view (DOM node, `View`/composable, `UIView`/SwiftUI view, Roku node).

**Headless use:** with `ui.enabled: false` the integrator builds its own UI from the API, the events and a derived UI state (`player.ui.state`: progress, buffered ranges, seekable range, markers, chapters, live status, menu contents, available controls), so custom UIs never re-derive player logic. Web ships custom elements (`<op-player>`, `<op-play-button>`, `<op-progress>`, …); Android ships Compose components and a View-based `OpenPlayerView`; Apple ships SwiftUI and UIKit views, plus a mode that keeps the system `AVPlayerViewController` UI (recommended on tvOS/visionOS) with OpenPlayer overlays in `contentOverlayView`, markers via navigation marker groups, and skip buttons via contextual actions (APPLE-5).

### S14.3 Icons

Keys: `icon.play`, `icon.pause`, `icon.replay`, `icon.rewind`, `icon.forward`, `icon.previous`, `icon.next`, `icon.volume.high|low|muted`, `icon.captions.on|off`, `icon.audioDescription`, `icon.signLanguage`, `icon.audio`, `icon.quality`, `icon.speed`, `icon.settings`, `icon.chapters`, `icon.pip.enter|exit`, `icon.cast|cast.connected`, `icon.airplay`, `icon.fullscreen.enter|exit`, `icon.live`, `icon.lock`, `icon.close`, `icon.back`, `icon.check`, `icon.chevron`, `icon.spinner`, `icon.error`, `icon.info`, `icon.ad.info`, `icon.ad.skip`, `icon.keyMoments`, `icon.aspect`, `icon.channel.up`, `icon.channel.down`, `icon.epg`, `icon.startOver`, `icon.stats`, `icon.report`, and `marker.<type>` for timeline artifacts. Override keys `marker.<type>` name marker *types*: a marker type takes its icon from the override `marker.<type>`, else from `markers.types[type].icon`, where `builtin:<name>` means the built-in marker icon `<name>` of the active icon set (§S8.1).

- Overrides: `ui.theme.icons.overrides` maps keys to files under `baseUrl` (or `bundle://`). Icon colour follows `color.onSurface` unless the icon file is marked multicolour (`#mc` suffix).
- Formats: SVG on web and wherever a renderer is bundled (Android via AndroidSVG, C++ via lunasvg, both permissive licences); PNG/WebP everywhere. `op-cli icons build` converts one SVG set into an SVG sprite (web), VectorDrawables (Android), PDF template images (Apple), PNG at HD/FHD sizes (Roku) and C++ resources.
- Remote SVGs are sanitised: no `<script>`, `<foreignObject>`, event attributes, external references or CSS `url()`; ≤ 16 KB; otherwise rejected and the default icon is kept.

### S14.4 Playback bar

Layers, bottom → top: track · seekable window (live DVR) · buffered ranges · played · heatmap (above the bar) · chapter gaps · ad-break markers · timeline artifacts (§S8.3) · scrubber · hover/focus tooltip with time, chapter title and thumbnail.

- **Live:** red `LIVE` badge when within `max(3 × segment duration, targetLatency + 2 s)` of the live edge, otherwise grey `GO LIVE` (activates `seekToLive`); time shown as negative offset (`−05:23`) or wall-clock time when `ui.progressBar.liveClock: true`; start-over shown when the EPG provides programme boundaries.
- **Badges** next to the title or settings, derived from tracks: `4K`, `HD`, `HDR10`, `HDR10+`, `Dolby Vision`, `HLG`, `Dolby Atmos`, `5.1`, `CC`, `AD`, `SL`, `LIVE`, `DVR`.
- **Seeking input:** click/tap on the bar, drag, keyboard arrows, D-pad scrubbing with acceleration (`ui.tv.seekAcceleration`), marker jumps — so seeking never *requires* dragging (WCAG 2.5.7).
- **Bar artifacts** are markers (§S8); hosts can also attach any view to `progress:above`.

### S14.5 Layouts and input

`ui.layout: auto` picks `tv` on TV/STB platforms, `mobile` on touch phones/tablets, else `desktop`.

- **Mobile:** tap toggles controls; double-tap left/right third seeks ∓10 s (repeat taps accumulate); pinch toggles fill/fit; optional vertical swipes for brightness/volume (`ui.gestures`); lock button; landscape fullscreen on rotate (`ui.rotateToFullscreen`).
- **Desktop keyboard** (when the player has focus): Space/K play-pause, J/L ∓10 s, ←/→ ∓5 s, ↑/↓ volume ±5 %, M mute, F fullscreen, C captions, I picture-in-picture, 0–9 jump to 0–90 %, Home/End, `,`/`.` frame step while paused, `<`/`>` speed, `?` shortcut list, Esc closes menus/fullscreen. Remappable via `ui.keyboard.map`.
- **TV and STB remote keys:**

| Action | Tizen `keyCode` | webOS `keyCode` | Android TV / Fire TV | tvOS | Roku |
|---|---|---|---|---|---|
| Back | 10009 (long press = Exit 10182) | 461 | `KEYCODE_BACK` | `.menu` | `back` |
| OK / arrows | 13 / 37–40 | 13 / 37–40 | `DPAD_CENTER`, `DPAD_*` | `.select`, arrows, touch surface | `OK`, `up`/`down`/`left`/`right` |
| Play-pause / play / pause | 10252 / 415 / 19 | — / 415 / 19 | `MEDIA_PLAY_PAUSE` / `MEDIA_PLAY` / `MEDIA_PAUSE` | `.playPause` | `play` |
| Stop | 413 | 413 | `MEDIA_STOP` | — | — |
| Rewind / fast-forward | 412 / 417 | 412 / 417 | `MEDIA_REWIND` / `MEDIA_FAST_FORWARD` | — | `rewind` / `fastforward` |
| Previous / next | 10232 / 10233 | — | `MEDIA_PREVIOUS` / `MEDIA_NEXT` | — | `replay` (instant replay) |
| Channel up / down | 427 / 428 | not delivered to apps | `CHANNEL_UP` / `CHANNEL_DOWN` | `.pageUp` / `.pageDown` (tvOS 14.3+) | — |
| Info / guide | 457 / 458 | 457 / — | `INFO` / `GUIDE` | — | `options` |
| Colour keys | 403–406 | 403–406 | `PROG_RED/GREEN/YELLOW/BLUE` | — | — |
| Digits / captions | 48–57 / 10221 | 48–57 / — | `KEYCODE_0…9` / `CAPTIONS` | — | — |

Tizen keys other than arrows, OK and Back MUST be registered with `tizen.tvinputdevice.registerKey()` (or `registerKeyBatch`); webOS magic-remote pointer mode is tracked through `cursorStateChange`. Each platform's P5 verifies these codes on real devices.

- **Focus:** web TVs use `@openplayer/focus` (geometry-based spatial navigation with focus groups and remembered focus); `ui.focus.mode: host` hands key handling to the app's own focus manager through `player.ui.handleKey(event) → boolean`. Android TV uses the platform focus system (Compose for TV); tvOS the system focus engine (`preferredFocusEnvironments`, `UIFocusGuide`); Roku `setFocus` and `onKeyEvent`; C++ UIs use the shared focus engine.
- **Auto-hide:** controls hide after `ui.controls.autoHideMs` without input while playing; never while paused, a menu is open, a screen reader is active, or an ad requires interaction. On TV, the first non-media key press only reveals the controls; media keys act immediately and show brief feedback.

### S14.6 Built-in screens

| Screen | Trigger | Content |
|---|---|---|
| Poster / loading | before first frame; buffering > 500 ms | poster, spinner |
| Pause screen (TV) | paused > 3 s | title, description, `pause-screen` slot (pause ads) |
| Still watching? | no input for `ui.stillWatching.afterMin` (240) or N autoplayed episodes | continue / stop; timeout pauses and ends the session |
| Up next | host set `ui.setNext(source)`; credits chapter or T − `ui.upNext.countdownSec` | countdown, cancel |
| Skip intro / recap / credits | range markers `intro`, `recap`, `credits`; HLS `X-SKIP-CONTROL-*` | per `ui.skipButtons` |
| Channel banner | zap, Info key | logo, number, name, now/next with progress |
| Settings | settings control | quality, audio, subtitles, caption style (with live preview, §S15), speed, audio description, sign language, stats, report a problem |
| Parental PIN | §S18 | PIN pad, verified at `parental.pin.verifyUrl`: POST `{pin, purpose, contentId?, rating?, profileId?}` → `{ok, retriesLeft, lockedUntil}` for every processed attempt, anything else fails closed. The PIN travels as entered over TLS and is not hashed on the client (4–8 digits are trivially enumerable, so a client hash would only become a replayable password); protection comes from TLS, server-side lockout and a salted slow hash on the server. |
| Blocked / error | 7012, fatal errors | §S13.5 |
| Inbox | `message.mail` | list, read, delete |
| Audio-only | audio-only source | artwork, title, now playing |
| Device info | settings → About | device and subscriber/VC IDs, distributor name and logo, date and time, versions (TRAI Sch IX A(12)(a)) |

Keys used above that are not in the §S4.7 example (`ui.stillWatching`, `ui.upNext`, `ui.skipButtons`, `ui.gestures`, `ui.keyboard`, `ui.focus`, `ui.rotateToFullscreen`, `ui.progressBar.liveClock`) are defined with defaults in `schemas/config.schema.json` in G0.

### S14.7 Internationalisation

- Strings use ICU MessageFormat (`{count, plural, one {# ad} other {# ads}}`) in `i18n/<locale>.json`, with fallback chains (`pt-BR → pt → en`) and operator overrides in `ui.i18n.strings`.
- Bundled at 1.0: en, hi, bn, ta, te, mr, kn, ml, gu, pa, or, ur, ko, ja, zh-Hans, zh-Hant, ar, he, fr, de, es, pt-BR, it, nl, pl, tr, ru, id, th, vi.
- Time codes `H:MM:SS`; screen readers get spoken durations ("1 hour 5 minutes"); EPG dates through platform formatters (Intl, ICU4J/`java.time`, Foundation, ICU in C++).
- RTL (ar, he, fa, ur): layout and menus mirror; the progress bar direction, transport icons and time codes **do not** mirror.
- TV web runtimes lacking Indic, Hangul or CJK glyphs load Noto WOFF2 subsets on demand via `unicode-range`.

## S15. Accessibility

### S15.1 Captions and subtitles

| Format | Source | Support |
|---|---|---|
| WebVTT (positioning, regions) | HLS subtitle renditions, DASH `text/vtt`, sideload | all packages |
| TTML: IMSC 1.0.1, 1.1, 1.2, IMSC Text 1.3 (2026); EBU-TT-D; SMPTE-TT (ST 2052-1) | DASH/CMAF `stpp`, sideload | all packages (Roku: native renderer where supported, else converted server-side by BE-7 tooling) |
| CEA-608/708 | H.264/HEVC SEI; HLS `CLOSED-CAPTIONS`; DASH `Accessibility` `urn:scte:dash:cc:cea-608:2015` / `…cea-708:2015` | all packages |
| DVB bitmap subtitles, DVB/EBU Teletext subtitles | MPEG-TS (multicast IPTV) | LINUX, ANDROIDTV operator builds |
| ARIB STD-B24 (with DRCS glyphs), ARIB-TTML | Japanese broadcast/IPTV | plugin (§S18.7) |
| SRT, SSA/ASS (text only) | sideload | converted to WebVTT at load |
| IMSC Image profile | DASH | WEB, ANDROID, LINUX |

- Forced-narrative tracks (HLS `FORCED=YES`, DASH Role `forced-subtitle`) are selected automatically to match the active audio language unless the user chose another text track.
- OpenPlayer renders text itself on web and C++ (consistent styling and §S15.2 settings); Android uses Media3 `SubtitleView`; Apple uses AVFoundation's renderer (system settings apply automatically; app overrides via `AVPlayerItem.textStyleRules`); Roku uses its native renderer.
- CEA-608/708 cues render with the frame that carries them; sideloaded tracks honour `addTextTrack` offsets.

### S15.2 Caption display settings (FCC §79.103(c) mapping)

| §79.103(c) | Requirement | `accessibility.captions.style` / UI |
|---|---|---|
| (1) Presentation | pop-on, roll-up, paint-on as authored | renderer honours CEA-608/708 modes and IMSC timing |
| (2) Character colour | at least white, black, red, green, blue, yellow, magenta, cyan | `fontColor` (UI offers the 8) |
| (3) Character opacity | opaque and semi-transparent | `fontOpacity` |
| (4) Character size | 50 %–200 % of default | `fontSize` (UI steps 50/75/100/150/200 %) |
| (5) Fonts | CEA-708 styles: mono/proportional serif and sans-serif, casual, cursive, small capitals | `fontFamily`: `default`, `mono-serif`, `prop-serif`, `mono-sans`, `prop-sans`, `casual`, `cursive`, `small-caps` |
| (6) Background colour and opacity | 8 colours; opaque, semi-transparent, transparent | `backgroundColor`, `backgroundOpacity` |
| (7) Character edges | none, raised, depressed, uniform, drop shadow | `edgeStyle`, `edgeColor` |
| (8) Window colour and opacity | 8 colours; opaque, semi-transparent, transparent | `windowColor`, `windowOpacity` |
| (9) Language | choose among available caption languages | captions menu |
| (10) Preview and retention | preview while changing; persist until changed | live preview over the playing video; persisted (`persistUserStyle`) |
| (11) Safe harbour | SMPTE-TT support | TTML/SMPTE-TT renderer |

Beyond FCC: `position` (`auto`, `top`, `bottom`) and `lineSpacing` (Korean IPTV caption settings). **"Readily accessible"** (FCC; devices manufactured from 17 Aug 2026; factors: proximity, discoverability, previewability, consistency and persistence): the `captions` control is first-level, "Caption style" is one step from the captions menu, preview is live, settings persist and follow the OS when `followSystemStyle` is on. EN 301 549 clauses 7.1 (playback, synchronisation, preservation, characteristics) and 7.3 (caption/AD controls at the same level as play) are met by the same design.

### S15.3 Following system caption settings

| Platform | Source | Change signal |
|---|---|---|
| Android, Android TV, Fire TV | `CaptioningManager.isEnabled()`, `getUserStyle()`, `getFontScale()`, `getLocale()` | `CaptioningChangeListener` |
| Apple | MediaAccessibility `MACaptionAppearanceCopy…`, `MACaptionAppearanceGetDisplayType` | `kMACaptionAppearanceSettingsChangedNotification` |
| Windows | `Windows.Media.ClosedCaptioning.ClosedCaptionProperties` | re-read on resume |
| Tizen | `webapis.tvinfo` caption values (key list pinned in TIZEN-5) | `tvinfo` caption change listener |
| webOS | system caption settings via Luna (service pinned in WEBOS-5) | re-read on `visibilitychange` |
| Roku | `roDeviceInfo.GetCaptionsMode()`, `GetCaptionsOption()`; the Video node renders with system styles | `roDeviceInfoEvent` |
| Vizio | `VIZIO.getClosedCaptionStyles()`, `setClosedCaptionHandler()` | handler |
| HarmonyOS | `accessibility.getCaptionsManager()` (`enabled`, `style`) | style change event (pinned in HARMONY-5) |
| Web, Linux, other TV web | none — OpenPlayer settings UI and persisted style | — |

System settings are the default; a change made in the player overrides them for that app until reset.

### S15.4 Audio description and dialogue

- Signalling: DASH `Accessibility@schemeIdUri="urn:tva:metadata:cs:AudioPurposeCS:2007" value="1"` and/or `Role value="description"`; HLS `CHARACTERISTICS="public.accessibility.describes-video"`.
- Selection: when the OS signals a preference (Android `AccessibilityManager.isAudioDescriptionRequested()`, API 33+; Apple `MAAudibleMediaCopyPreferredCharacteristics()` contains describes-video) or `accessibility.audioDescription.preferred` is true, the AD track in the preferred language is chosen at load; otherwise the first-level `audioDescription` control toggles it.
- Dialogue: DASH Role `enhanced-audio-intelligibility` tracks are listed; next-generation-audio (AC-4, MPEG-H) dialogue enhancement is exposed where the decoder allows.
- `CC`, `AD` and `SL` badges on titles and on trailers (§S14.4, §S18.4).

### S15.5 Sign language

- Signalling: DASH adaptation set with `Role value="sign"`; HLS has no standard tag, so `Source.accessibility.signLanguageUrl` (a separate stream) or a pre-composited variant flagged in metadata.
- Rendering: a second, synchronised video window (capability `multiInstance`) that the viewer can show/hide, move (four corners) and resize (S/M/L = 20/25/33 % of the width) — matching Korea's "smart sign-language broadcasting" and India's ISL picture-in-picture. The secondary follows the primary clock: drift > 80 ms → rate ± 2 %; > 500 ms → seek.
- Without two decoders: the pre-composited variant if available, otherwise the `signLanguage` control is hidden.

### S15.6 Spoken subtitles

Optional (`accessibility.spokenSubtitles`): cues are read by text-to-speech (Web Speech API, Android `TextToSpeech`, `AVSpeechSynthesizer`, TV platform TTS where available) with programme audio ducked 6 dB while speaking (EN 301 549 clause 7.1.5).

### S15.7 Assistive technology

| Platform | Mechanism |
|---|---|
| Web / TV web | native buttons; progress bar `role="slider"` with `aria-valuetext` ("12 minutes 5 seconds of 45 minutes"); toggles with `aria-pressed`; menus with `role="menu"`; live regions (`polite` for status, `assertive` for emergencies) |
| Tizen | Voice Guide reads the focused element and honours ARIA; an element is focused at launch; state read via `webapis.tvinfo.getMenuValue(VOICE_GUIDE_KEY)` |
| webOS | Audio Guidance reads ARIA (webOS 3.0+) |
| Android | `contentDescription`, `stateDescription`, custom `AccessibilityAction`s (seek ± 10 s) on the progress bar; TalkBack and Switch Access tested |
| Apple | `accessibilityLabel/Value/Traits`, `accessibilityIncrement/Decrement` on the scrubber; VoiceOver and Switch Control tested |
| Roku | native nodes speak through Audio Guide; custom nodes announce through the platform TTS API (pinned in ROKU-5) |
| Vizio / Titan OS | `VIZIO.Chromevox.play(text)` / Titan SDK `accessibility.startSpeaking()` |
| Windows / Xbox | UI Automation names and patterns; Narrator |
| HarmonyOS | `accessibilityText`, `accessibilityDescription` |

Announced: play/pause, seek results, track changes ("Captions on: English"), ad countdown (polite, at most every 5 s), errors, emergency alerts (assertive). Fingerprints are never announced (§S7.14).

### S15.8 Default UI conformance (WCAG 2.2 AA)

| Criterion | How |
|---|---|
| 1.1.1, 4.1.2 | every control has a name, role and state |
| 1.2.2, 1.2.5 | captions and AD selectable |
| 1.4.3, 1.4.11 | text 4.5:1, controls and focus ring 3:1 against the scrim (tested over the darkest and brightest reference frames); controls, text and badges sit on the control surface (`color.surface` at `opacity.surface`) above the scrim, and the default UIs always draw it, because the scrim alone does not reach 4.5:1 over bright frames |
| 1.4.13 | tooltips dismissible (Esc/Back), hoverable, persistent |
| 2.1.1, 2.1.2 | all functions by keyboard/D-pad; no focus traps |
| 2.2.1 | auto-hide and "Still watching?" timings adjustable |
| 2.2.2 | operator OSD/tickers can be paused or hidden unless compliance-locked (then documented as essential in the ACR) |
| 2.3.1 | flash limit (§S7.4 rule 6) |
| 2.4.3, 2.4.7, 2.4.11 | logical focus order; visible focus; overlays never cover the focused control (layout `avoid: controls`) |
| 2.5.7, 2.5.8 | seeking without dragging; targets ≥ 24 × 24 px |
| 3.3.8 | parental PIN entry allows paste; no cognitive test |
| 4.1.3 | status messages through live regions |

### S15.9 Motion, contrast and text size

- Reduced motion: `prefers-reduced-motion`, Android `ValueAnimator.areAnimatorsEnabled()`, iOS `UIAccessibility.isReduceMotionEnabled`, TV settings where exposed → `motion.duration.*` = 0 and the §S7.9 reduced-motion rules.
- Contrast: `forced-colors` (web, Windows high contrast) switches to system colours; iOS Increase Contrast or `accessibility.highContrast` selects the `high-contrast` theme.
- Text size: UI text follows the OS font scale (Android `fontScale`, iOS Dynamic Type) from 100 % to 200 % without clipping.

### S15.10 Reporting

An accessibility conformance report (VPAT 2.5 INT edition: WCAG 2.2, Section 508, EN 301 549) is produced per minor release (each track's P9). Analytics #17 (CC/AD/SL usage) feeds regulator reports such as the quarterly reports under India's 2026 OTT accessibility guidelines (BE-5).

## S16. Security

### S16.1 Threat model

| Asset | Threat | Mitigation |
|---|---|---|
| Content keys | extraction on the client | platform CDMs only; hardware levels for HD and above (§S6.5); separate keys per track; encrypted audio by default (§S6.9) |
| Licenses and entitlements | token theft, replay, sharing | short-lived single-use tokens from host providers; server-side concurrency (§S6.7) and attestation (§S16.7) |
| Configuration | tampering in transit or at rest; hostile remote config | TLS; JWS (§S4.3); locks; `security.allowedHosts` |
| Commands and overlays | forged OSD or fingerprints, replay, phishing text | JWS + expiry + sequence (§S12.2); text never rendered as markup; `player.*`, `device.*`, `config.*` always signed |
| Fingerprint integrity | hiding or removing the overlay (devtools, other overlays, CSS) | tamper detection (§S7.12), proof records, server-side coverage checks (BE-4) |
| Analytics integrity | spoofed events, inflated views | server-side validation, per-session sequence checks, rate limits, optional heartbeat HMAC with a session key from the license/heartbeat response |
| Privacy | identifier leaks, PII in URLs | §S17; config linter; log redaction |
| Ad creatives | hostile JavaScript (SIMID, verification scripts) | sandboxed iframes without same-origin on web; never executed on TVs or natively |
| Plugins | hostile or vulnerable plugins | host-bundled only (no remote code); scoped plugin API |
| Supply chain | compromised dependency or build | §S16.9 |
| Device | rooted, jailbroken or emulated devices; screen capture | attestation (§S16.7); capture protection (§S16.6); hardware DRM |

### S16.2 Signing keys

- Algorithms: Ed25519 (`EdDSA`); `ES256` where the operator's KMS lacks Ed25519.
- Two levels: an offline **root key** (public half bundled in `security.trustedKeys`) signs `keyset.jws`, a JWKS of operational keys with `nbf`/`exp`, served at `security.keysetUrl`. Operational keys sign configs (`cfg-*`), commands (`cmd-*`) and in-band overlays (`ovl-*`). Rotation needs no app release; revocation removes a key from the keyset or lists its `kid` in `security.revokedKids`.
- **Key authorisation.** Every operational key in the keyset carries an `op` member that limits what it may sign: `{"op": {"purposes": ["command"], "tenants": ["example-in"], "issuers": ["sms.example.com"], "types": ["overlay.*", "message.*", "markers.*", "ping"]}}`. `purposes` ⊆ {`config`, `command`, `overlay`}; `tenants` and `issuers` list exact values; `types` lists command-type patterns (`*` matches one dot-separated segment or, at the end, the rest of the type). A signature is accepted only when the key's claims cover the document: a config needs purpose `config` and the app's tenant; a command needs purpose `command`, its issuer, the tenant and its type (§S12.2 step 3, including the privileged-type rule); an in-band overlay needs purpose `overlay` and the tenant. Root keys in `security.trustedKeys` sign only the keyset and, when the keyset is unavailable, configs. The project's test root key and the conformance keyset are documented in `docs/security/key-ceremony.md` (G0.10). In a type pattern, `*` matches one segment and a trailing `*` matches one or more segments; a privileged type matches only a pattern whose first segment is literally its own, and patterns that start with `*` never grant one.
- **Keyset rules.** `keyset.jws` has an attached payload signed by a root key. An optional `iat` gives rollback protection: a keyset older than the one already accepted is ignored. `kty` and `use: "sig"` are required, a keyset holds at most 64 keys, and a duplicate `kid` voids the whole keyset. A key is valid while `nbf` ≤ now < `exp` (clock offset corrected). Failures raise `6101` (commands), `6001` (overlays) or `7002` (configurations). The payload is the JCS (RFC 8785) of the keyset, although verifiers accept any JSON; ES256 signatures may be deterministic (RFC 6979). Schema: `schemas/security/keyset.schema.json`.
- Operational keys live in an HSM/KMS; only BE-1, BE-2 and `op-cli` sign; key ceremonies are documented in G0.10.

### S16.3 Transport security

- HTTPS/WSS only (TLS 1.2+, 1.3 preferred). `http:` only for multicast/local addresses on STBs or with `security.allowInsecure` in development builds (rejected by every compliance profile).
- Optional SPKI pinning (`security.tls.pins`: SHA-256, at least one backup pin, `expiresAt`); not possible on web (logged once).
- Android Network Security Config denies cleartext; Apple ATS stays on; root stores of 2016–2018 TVs may lack newer CAs, so the device lab tests every CDN and license host.
- `security.allowedHosts` (glob list): when set, every request — config, license, manifest, segment, beacon, command — must match or it is not sent (closed IPTV networks, Chinese OTT licensees).

### S16.4 Device identity

| Platform | `device.id` source | Notes |
|---|---|---|
| Web / generic TV web | random UUID in IndexedDB | lost when storage is cleared; Safari may evict script-written storage after 7 days without interaction |
| Android, Android TV, Fire TV | app-scoped random UUID; optional `Settings.Secure.ANDROID_ID` (`identity.deviceId.source: android-id`); operator STBs: platform or CAS ID | never linked to the advertising ID |
| Apple | `identifierForVendor`, persisted in the Keychain | |
| Tizen | `webapis.productinfo.getDuid()` | Samsung TIFA (ad ID) must never be associated with it |
| webOS | LGUDID via `luna://com.webos.service.sm` `deviceid/getIDs` (`idType: ["LGUDID"]`, user consent, webOS 3.0+), else random UUID | |
| Roku | `roDeviceInfo.GetChannelClientId()` | `GetDeviceUniqueId()` returns zeros since Roku OS 9.1; RIDA only for ads |
| Windows / Xbox | `SystemIdentification.GetSystemIdForPublisher()`, else random UUID | |
| HarmonyOS | ODID (developer-scoped; API pinned in HARMONY-1), else random UUID | |
| Vizio / Titan OS | `VIZIO.getDeviceId()` / Titan SDK `deviceInfo` `Product.deviceID` | |
| Linux/RDK STB | platform ID (Thunder `DeviceIdentification`), CAS chip ID, or MAC per operator policy | TRAI Sch X binds devices by MAC |

`identity.deviceId.source` selects the source: `auto` (the platform default in this table), `random`, `platform`, `android-id`, `cas` or `mac`. A source the platform does not offer falls back to `auto` with warning `9002`.

### S16.5 Secure storage

| Platform | Mechanism |
|---|---|
| Web / TV web | AES-GCM with a non-extractable WebCrypto key kept in IndexedDB (stops casual reading, not same-origin script) |
| Android | Android Keystore AES-GCM key (StrongBox when available) encrypting DataStore files (Jetpack `security-crypto` is deprecated) |
| Apple | Keychain (`…AfterFirstUnlockThisDeviceOnly`) + CryptoKit AES-GCM |
| Windows | DPAPI (`DataProtectionProvider`) |
| HarmonyOS | HUKS |
| Linux/RDK | platform secure storage (Thunder/Firebolt `SecureStorage`), else a file encrypted with a TEE-backed key |
| Roku | registry with HMAC integrity only (no secrets) |

Stored: persisted EMM-class commands and inbox, the config cache, critical analytics queues, offline-license metadata. Never stored: provider tokens.

### S16.6 Screen-capture protection (`security.screenCapture`: `block` | `detect` | `allow`)

| Platform | `block` | `detect` |
|---|---|---|
| Android | `FLAG_SECURE` on the window, `SurfaceView.setSecure(true)`; hardware DRM shows black in captures | API 34 `registerScreenCaptureCallback` (screenshots); API 35 `addScreenRecordingCallback` (recording); Play Integrity `appAccessRiskVerdict` (capturing/overlay apps) |
| iOS / iPadOS | FairPlay video is excluded from recordings, mirroring and AirPlay mirroring | `sceneCaptureState` (iOS 17+; `UIScreen.isCaptured` before) — reported unreliable, so it only triggers the configured response; `userDidTakeScreenshotNotification` |
| macOS | no public API prevents capture; `NSWindow.sharingType = .none` is ignored by ScreenCaptureKit from macOS 15.4 (best effort only) | — |
| Windows | `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` (Windows 10 2004+; not DRM); PlayReady hardware DRM | — |
| Web | no API; only hardware-robustness DRM blacks out video | — |
| TVs / STBs | HDCP on outputs; apps cannot capture | — |

On detection, `security.onCapture` (`pause` | `blackout` | `log`) applies and `7011` is raised.

### S16.7 Attestation

`security.attestation.provider: auto` uses Play Integrity (Standard requests: `MEETS_BASIC/DEVICE/STRONG_INTEGRITY`, `appRecognitionVerdict`, `appAccessRiskVerdict`) on Android and App Attest (`DCAppAttestService`) on Apple; other platforms report `unsupported`. The token goes to `security.attestation.url`, and the operator's backend decides (e.g. no HD licenses without device integrity). The client never enforces verdicts itself (principle 3).

### S16.8 Graduated anti-piracy response (server-driven)

Detection (BE-4/BE-5): concurrency anomalies, many networks per account, hosting-provider IPs, token sharing, watermark extraction from pirate streams. Escalating responses, all through existing mechanisms: warning OSD → lower quality via license policy (`op.policy.maxHeight`) → visible fingerprint or QR session code → `player.stop` → `device.block` → credential revocation. Every step is logged as compliance evidence.

### S16.9 Supply chain and vulnerability handling

- SLSA Build L3 provenance (GitHub artifact attestations); npm trusted publishing with provenance; Sigstore-signed containers and binaries; Maven Central and NuGet signatures.
- CycloneDX SBOM per package and release; VEX statements for non-exploitable CVEs.
- OSS-Fuzz for every parser (MPD, M3U8, ISO-BMFF, MPEG-TS/PES/sections, SCTE-35, ID3, emsg, VAST/VMAP, WebVTT, TTML, CEA-608/708, overlay/command JSON, config, thumbnail maps, BIF) with libFuzzer (C++), Jazzer (JVM), Jazzer.js and Swift `-sanitize=fuzzer`.
- Static analysis for every language: CodeQL for JavaScript/TypeScript, Java/Kotlin, Swift, C/C++, C# and Go; BrightScript and ArkTS have no CodeQL support, so they get their linters (bslint, ArkTS linter) with security rules enabled plus a mandatory second-reviewer security checklist on every pull request that touches them (`docs/security/static-analysis.md`); OpenSSF Scorecard ≥ 8; Renovate with lockfiles and a 7-day cool-down; hardware-key 2FA for maintainers; protected branches with required reviews.
- `SECURITY.md`: GitHub private vulnerability reporting, 90-day disclosure, CVEs through the GitHub CNA.
- EU Cyber Resilience Act: the licence is source-available (ADR 012), so whether the project qualifies as an open-source software steward needs counsel's review (G4.6); integrators who place products on the EU market are manufacturers and use the SBOMs, VEX and LTS periods (§S20) for their duties (vulnerability reporting from 11 Sep 2026; main obligations from 11 Dec 2027).

### S16.10 Secure coding rules

- No `eval`/`new Function`; the web package works under a strict CSP and Trusted Types (text inserted with `textContent`; styles via constructable stylesheets or a host nonce).
- Operator text is never interpreted as markup anywhere (rich text only through `spans`).
- Allowed URL schemes: `https`, `wss`, `bundle`, `blob`, `data` (images within limits).
- C++: `-fstack-protector-strong`, `_FORTIFY_SOURCE=3`, ASan/UBSan in CI, no owning raw pointers, bounds-checked readers for every parser.
- Secrets are never logged (§S11) and appear in URLs only when a server requires URL tokens.

## S17. Privacy

### S17.1 Consent categories

| Category | Covers | Without consent |
|---|---|---|
| `necessary` | playback, DRM, security, compliance proofs, fatal errors | always on (user identifiers dropped where the law allows) |
| `analytics` | QoE, engagement, per-user and group analytics | off when `analytics.consent.required` |
| `advertising` | IFA, ad personalisation, third-party verification | off |
| `diagnostics` | crash reports, log uploads | off |
| `personalisation` | resume points, heatmap contributions | off |

Consent comes from the host (`analytics.setConsent`) or, on web, from TCF v2.2 (`__tcfapi`) and IAB GPP (`__gpp`) CMPs. Global Privacy Control (`navigator.globalPrivacyControl`) is honoured as an opt-out of sale/sharing; Do-Not-Track when `privacy.respectDoNotTrack`.

### S17.2 Identifiers

- **Security device ID** (§S16.4): entitlement, concurrency, fingerprints; first-party endpoints only.
- **Analytics ID**: random per install, rotatable with `privacy.resetIdentifiers()`; the only device identifier third-party adapters (§S10.12) receive.
- **Advertising ID**: host-supplied, ads only (§S9.8).
- Hashing per `identity.hash` (§S10.6).

### S17.3 Video privacy (US VPPA)

With `privacy.vppa: true` (default), third-party sinks and ad beacons never receive a user identifier together with content titles or IDs unless the host sets `consent.vppa = true` (separate informed consent collected by the host). Courts are split on who is a "consumer" (*Salazar v. Paramount* pending), so the conservative default stays.

### S17.4 Children

- `privacy.kidsMode`: no persistent identifiers beyond the security device ID, session-scoped analytics ID, contextual ads only, no third-party verification scripts, no click-throughs (or behind a parental gate), no location, analytics limited to `necessary` + aggregate QoE.
- Triggers: host age bracket (`host.attributes.ageBracket`) from its own systems or OS age signals (Apple Declared Age Range; Google Play Age Signals; California AB 1043 OS age signals from 1 Jan 2027), compared with `privacy.kidsAgeThreshold` — 13 under US COPPA (amended rule, compliance from 22 Apr 2026), 18 under India's DPDP (no tracking, behavioural monitoring or targeted ads for children), 14 for Korea's PIPA guardian consent.
- China minor mode: §S18.8.

### S17.5 Minimisation, retention and rights

- No PII in URLs: identifier macros are forbidden in every part of a URL — path, query and fragment — unless hashed (§S4.5); `op-cli config lint` reports them as errors and the runtime refuses to send such a request. Query parameters are redacted in logs.
- IPs are never put in payloads (`privacy.sendIp: false`); the collector truncates them (IPv4 /24, IPv6 /48) after geo lookup, or drops them. The collector takes the address from the connection, and from `X-Forwarded-For` only when the request comes from a configured trusted proxy.
- Retention defaults (BE-3/BE-4): raw events 13 months; aggregates 5 years; compliance proofs per profile (TRAI ≥ 3 years); logs ≥ 1 year where the DPDP Rules require.
- Data-subject requests: export and delete by user, analytics or device ID (BE-3), completed in ClickHouse within 30 days.
- Data residency: BE services deploy per region (India, EU, in-country China); sinks are configured per region.

### S17.6 Privacy-preserving telemetry

`analytics.privacyMode: "aggregate"` sends no per-user events: QoE and engagement histograms are protected with local differential privacy (randomised response, ε per metric) or sent to a Prio-style split-aggregation endpoint (two non-colluding servers) (R1 #15). Used for opted-out populations and kids mode.

### S17.7 Laws mapped to defaults

GDPR and ePrivacy (device access needs consent unless strictly necessary); UK GDPR/PECR; CCPA/CPRA and other US state laws (via GPP); VPPA; COPPA; India DPDP Act 2023 + DPDP Rules 2025 (consent managers from 13 Nov 2026, substantive duties from 13 May 2027, breach report within 72 h, logs ≥ 1 year); Korea PIPA; Japan APPI and MIC's viewer-data guideline (viewing history needs consent); China PIPL (local storage, minors); Brazil LGPD; Quebec Law 25; Canada PIPEDA. Each maps to defaults in the §S18 profiles.

## S18. Compliance profiles

### S18.0 Profile model

A profile is a versioned bundle in `schemas/profiles/<id>.json`:

```jsonc
{ "$schema": "https://openplayer.dev/schemas/compliance-profile/v1.json",
  "id": "in-trai-sch3", "version": "2026.1",
  "title": "India — TRAI Interconnection (Addressable Systems) Regulations 2017, Schedule III",
  "binds": ["dpo", "cas", "stb"],          // dpo | cas | drm | stb | publisher | broadcaster | app
  "platforms": ["linux", "rdk", "androidtv"],   // where the profile is meaningful
  "preset": { /* config values, precedence layer 3 (§S4.2) */ },
  "locks": ["/overlays/fingerprint/enabled", "/overlays/fingerprint/schedule"],
  "guards": [
    { "id": "fp-enabled", "target": "config", "message": "Fingerprinting must stay enabled (Sch III (D)(13))",
      "rule": { "eq": [{ "ptr": "/overlays/fingerprint/enabled" }, true] } },
    { "id": "fp-max-gap", "target": "config", "message": "Largest gap between fingerprints ≤ 600 s",
      "rule": { "lte": [{ "add": [{ "ptr": "/overlays/fingerprint/schedule/intervalSec" },
                                  { "ptr": "/overlays/fingerprint/schedule/jitterSec" }] }, 600] } },
    { "id": "system-scope", "target": "runtime", "platforms": ["linux", "rdk", "androidtv"],
      "message": "Fingerprints must draw above every screen (Sch III (D)(7))",
      "rule": { "eq": [{ "ptr": "/overlayScope" }, "system"] } },
    { "id": "scroll-lower-third", "target": "overlay", "message": "Scroll messages only in the lower part of the screen (Sch III (D)(12))",
      "when": { "in": [{ "ptr": "/command/kind" }, ["ticker", "marquee"]] },
      "rule": { "gte": [{ "ptr": "/placed/y" }, 0.66] } }
  ],
  "tests": ["conformance/vectors/compliance/in-trai-sch3/*"],
  "evidence": ["proofs", "schedule-report", "config-dump", "screenshots"] }
```

With `compliance.strict: true`, a guard violation at `create()` is fatal (`7001`); otherwise it is a warning. Guards are re-checked on every configuration change (§S4.2).

**Guard language** (normative). A guard is `{ id, target, rule, when?, platforms?, message }`. `target` selects the document the rule reads:
- `config` — the merged configuration, checked at `create()` and after every change (§S4.2).
- `runtime` — `{ "config": <merged config>, "platform", "family", "formFactor", "overlayScope": <scope actually achieved>, "capabilities": [<capability flags present, §S5>], "plugins": [<registered plugin IDs>] }`, checked at `create()` after the capability probe and whenever one of these values changes.
- `overlay` — `{ "command": <overlay command>, "placed": <its placed rectangle, normalised as in §S7.8> }`, checked for every instance after placement. A failing overlay guard rejects the instance with `6004 OVERLAY_INVALID` (reason = guard `id`) under `strict`, or logs a warning otherwise.

A guard applies only on the listed `platforms` (all when absent) and, for `overlay`, only when `when` evaluates to true. Expressions are JSON: literals (numbers, strings, booleans, `null`, arrays of literals); `{"ptr": "<JSON Pointer>"}` reads the target document (a missing value is `undefined`); `{"exists": "<JSON Pointer>"}`; arithmetic `add`, `sub`, `mul`, `min`, `max` (arrays of numbers); comparisons `eq`, `ne` (deep JSON equality) and `lt`, `lte`, `gt`, `gte` (numbers only); logic `and`, `or` (arrays), `not` (one operand); sets `in` (`[value, array]`), `contains` (`[array, value]`), `subset` (`[array, array]`); `count` (`[array or object]` → number of elements or members). Any operand that is `undefined` or of the wrong type makes the comparison false, so a guard over a missing or mistyped value fails closed. Implementations evaluate the language with a small interpreter; no other expression syntax exists. Precisely: `and` is true only when every operand is `true`; `or` is true when at least one operand is `true` (other operands are ignored); `not` of anything other than a boolean is false; arithmetic over a non-number, and `count` over something that is not an array or object, yield `undefined`; `exists` is true for a present `null`. Version 1 has no quantifier over arrays, so a guard addresses array elements by index (`/drm/outputPolicy/hdcpByHeight/0/hdcp`); `any`/`all` operators may come in a later minor version. Profiles never relax each other's locks; conflicting presets resolve to the stricter value and are reported in `capability_report`. Each profile names who carries the legal duty — most rules bind operators, CAS/DRM vendors or broadcasters, not app publishers — and the platforms where it is achievable.

| Profile ID | Scope |
|---|---|
| `in-trai-sch3` | India cable/DTH/HITS/IPTV with CAS (§S18.1) |
| `in-trai-sch10` | India IPTV with DRM (§S18.2) |
| `in-it-rules-2021` | India OTT publishers (§S18.3) |
| `in-mib-ott-a11y-2026` | India OTT accessibility (§S18.4) |
| `in-dpdp` | India personal data, plus the TV Ratings Policy 2026 analytics flags (§S18.5) |
| `kr-broadcast`, `kr-ott` | South Korea (§S18.6) |
| `jp-arib`, `jp-iptvfj` | Japan (§S18.7) |
| `cn-nrta-iptv`, `cn-ott-licensee`, `cn-minor-mode` | China (§S18.8) |
| `us-fcc-captions`, `us-cvaa-ui`, `us-eas`, `us-calm`, `us-vppa`, `us-coppa`, `us-ada-508` | United States (§S18.9) |
| `eu-eaa`, `eu-avmsd`, `eu-gdpr`, `eu-cra`, `uk-ofcom` | Europe and UK (§S18.10) |
| `movielabs-ecp`, `hbbtv`, `br-tv3` | Industry and other (§S18.11) |

### S18.1 India — TRAI Schedule III (`in-trai-sch3`)

Binds distributors and their CAS/SMS/STBs. Meaningful on operator STB builds (LINUX, ANDROIDTV). Clause numbers follow the consolidated 2017 Regulations as amended in 2019; G4 re-checks them against the Gazette, including the 2026 Seventh Amendment.

| Clause | Requirement (paraphrased) | Implementation | Test / evidence |
|---|---|---|---|
| (C)(2), (3), (14), (21) | CAS and SMS log every command; unedited data kept ≥ 2 years | proofs + command acks to the compliance sink; hash-chained storage in BE-4, kept 3 years | `trai3-log-*`; export |
| (C)(4), (5), (9) | activation/deactivation only through the SMS | no local entitlement; `device.block`/`unblock` only by signed command | `trai3-activation` |
| (C)(13), (15) | blacklisted STB/VC cannot be redeployed | persistent `device.block` surviving reboot and reinstall; hardware-bound device ID | `trai3-blacklist` |
| (D)(1), (10); (E)(7) | fingerprinting at regular intervals; global and per-STB; messaging global/group/individual | local schedule + EMM-class targeting (`all`, `groups`, `devices`) | `trai3-targeting` |
| (D)(2) | visible and covert fingerprinting (STBs deployed after the 2019 amendment) | `visibility: overt` and `covert` (`dot-pattern` or vendor) | `trai3-covert` + `op-cli fingerprint detect` |
| (C)(7), (D)(3) | fingerprinting cannot be invalidated by any device or software | system-scope overlay plane, tamper detection, capture detection | `trai3-tamper` |
| (D)(4), (5), (13) | not removable by any remote key; on the top-most layer; never disabled | fingerprint layer on top (§S7.6); key events never dismiss it; `/overlays/fingerprint/enabled` locked true | `trai3-keys` (every key pressed, as auditors do), `trai3-zorder` |
| (D)(6), (9) | identifies the unique STB/VC number with enough characters | template `${device.idShort}` or `${subscriber.vc}`; `minChars` ≥ 8 | `trai3-payload` |
| (D)(7) | shown in all scenarios: menu, EPG, settings, blank screen, games | `overlays.host.scope: system` (RDKShell `setTopmost`; privileged Android overlay); `persistAcrossUi`; host reports screens via `setAppScreen` | `trai3-allscreens` with a screenshot per screen |
| (D)(8) | location, font colour and background colour changeable from the head end; random positions | command fields `layout.*`, `style.color`, `style.background.color`; `mode: random` | `trai3-headend-style` |
| (D)(11) | overt fingerprint displayed without altering time, location, duration or frequency | §S7.7 rule 6; no client throttling; timestamped proofs with rects | `trai3-fidelity` |
| (D)(12) | scroll messages only in the lower part of the screen | guard: `ticker`/`marquee` regions start at y ≥ 66 % | `trai3-scroll-region` |
| (D)(14); 7th Amendment 2026 | network logo inserted at the encoder only; a seeker operator's logo via STB/middleware, preferably ≤ 2 logos on screen | `image` overlay "network-logo" (position, opacity); warning when more than 2 logo overlays are active | `trai3-logo` |
| (E)(3) | ECM-based and EMM-based fingerprinting | in-band (`scope: content`) and command (`scope: global`), or the CAS bridge | `trai3-ecm`, `trai3-emm` |
| (E)(5), (6), (8) | head-end messages of ≥ 120 characters; forced messaging including forced fingerprint display | OSD up to 512 characters with Indic shaping; `forced-message`; immediate fingerprints via `overlay.show` | `trai3-osd-120`, `trai3-forced` |
| (E)(10), (11); (C)(6) | OTA upgrade; copy protection on recording STBs | platform OTA (outside the player); encrypted recordings (LINUX-8) | — |
| Sch IX A(4) | deactivated subscribers still receive messages about pending dues | command channel and OSD work without entitlement and while blocked | `trai9-dues` |
| Sch IX A(7) | the OTT app gets no access to linear channels | operator builds separate the linear CAS path from OTT apps; per-app `security.allowedHosts` | operator test |
| Sch IX A(12)(a) | STB/VC information with date, time and distributor name/logo | "Device info" screen (§S14.6) | screenshot |
| Audit Manual (10 Mar 2026); annual audits (7th Amendment) | auditors trigger fingerprints and press every key | **audit mode** (`diagnostics.set {auditMode: true}`): on-demand test fingerprint/OSD, export of render logs, screenshots and config dump | evidence bundle |

Preset: fingerprint enabled and locked; `intervalSec` 600 with `jitterSec` 0 (guard: `intervalSec + jitterSec ≤ 600`); `minChars` 8; `tamperPolicy.action: blackout`; `overlays.host.scope: system` (guard on STB platforms); `unrenderableSurface: prevent`; `security.screenCapture: block`. The 600-second ceiling is a project choice: Schedule III requires fingerprinting "at regular intervals" without a number, while Schedule X Table 3 #14 sets at least one fingerprint every ten minutes; the profile applies the Schedule X figure to Schedule III as well, and an operator who needs a different interval forks the profile.

Operator STB configuration (a fixture; it passes every guard — both boundary values 600 + 0 and, in the OTT example of §S4.7, 540 + 60 are tested, as is a rejected runtime override):

```jsonc
{
  "$schema": "https://openplayer.dev/schemas/config/v1.json",
  "version": 1,
  "app": { "id": "in.example.dpo.stb", "name": "Example DPO", "version": "1.0.0", "tenantId": "example-dpo" },
  "identity": { "deviceId": { "source": "platform", "persist": true }, "hash": "server" },
  "security": {
    "trustedKeys": [{ "id": "root-2026", "kid": "root-2026", "alg": "EdDSA", "crv": "Ed25519", "x": "<base64url public key>" }],
    "keysetUrl": "https://config.example-dpo.in/v1/keyset.jws",
    "lockedKeys": ["/overlays/host/scope", "/commands/requireSignature"],
    "screenCapture": "block", "onCapture": "blackout", "allowedHosts": ["*.example-dpo.in"]
  },
  "overlays": {
    "host": { "scope": "system" },
    "fingerprint": { "enabled": true, "template": "${subscriber.vc}", "minChars": 8,
                     "schedule": { "intervalSec": 600, "durationSec": 10, "jitterSec": 0, "initialDelaySec": 0 },
                     "layout": { "mode": "random", "hopIntervalSec": 0 },
                     "covert": { "enabled": true, "method": "dot-pattern", "alpha": 0.05 },
                     "tamperPolicy": { "action": "blackout", "graceMs": 2000 } },
    "unrenderableSurface": "prevent"
  },
  "commands": { "enabled": true, "requireSignature": true,
                "transports": [{ "type": "websocket", "url": "wss://cmd.example-dpo.in/v1/connect", "headers": { "Authorization": "Bearer ${token:cmd}" } },
                               { "type": "poll", "url": "https://cmd.example-dpo.in/v1/poll", "headers": { "Authorization": "Bearer ${token:cmd}" }, "intervalSec": 60 }],
                "ackUrl": "https://cmd.example-dpo.in/v1/acks" },
  "drm": { "preferred": { "default": ["opencdm"] },
           "keySystems": { "opencdm": { "keySystem": "com.widevine.alpha", "licenseUrl": "https://license.example-dpo.in/widevine" } },
           "casBridge": { "enabled": true, "vendor": "custom" } },
  "analytics": { "sinks": [{ "id": "compliance", "type": "http", "purpose": "compliance", "url": "https://compliance.example-dpo.in/v1/proofs",
                             "events": ["*"], "critical": true, "headers": { "Authorization": "Bearer ${token:compliance}" } }] },
  "ads": { "enabled": false },
  "liveTv": { "multicast": { "enabled": true, "igmpVersion": 3, "fec": true } },
  "compliance": { "profiles": ["in-trai-sch3"], "strict": true }
}
```

### S18.2 India — TRAI Schedule X, IPTV with DRM (`in-trai-sch10`)

All of §S18.1 applies to the "STB/unique consumer subscription", plus:

| Item | Requirement (paraphrased) | Implementation |
|---|---|---|
| Table 3 #13 | DRM enables forensic watermarking per STB/subscription | A/B edge watermarking or a client watermark plugin (plugin ID `client-watermark`, §S6.11) required; guard fails without one |
| Table 3 #14 | at least one fingerprint every 10 minutes, 24×7×365; schedule report for broadcasters | the local schedule is a floor even when no commands arrive; BE-4 schedule report |
| Table 2 #18 | OTT apps and browsers get no access to linear channels | linear sources only on the managed network (`security.allowedHosts`) |
| Table 2 #26–27 | unique license keys with rotation; fresh encrypted keys on every channel change | `drm.sessionPool.reuseAcrossChannels: false` (§S6.6); key rotation in packaging (BE-7) |
| Table 2 #31 and related | no editing, sharing or mirroring; screenshots and recording blocked where feasible; geo-blocking; recordings expire | `security.screenCapture: block`; casting, AirPlay and mirroring disabled; geo checks server-side |
| Table 2 #35 | DRM must not interfere with fingerprinting | overlays tested above the secure video plane on every STB model |
| Table 2 #38 | devices verifiably in India (IP + service address); single-device lock by MAC; proxies and anonymisers blocked | client reports MAC (STB) and network info to license/heartbeat servers; enforcement server-side |
| Table 2 #41–42 | no inserted content, ads included, except consumer ticker messages; copyright and trademark information never removed | `ads.enabled` locked false on linear; non-fingerprint overlays avoid `overlays.protectedRegions` (channel-logo areas) |
| Table 4 #16, 18, 20, 21 | no app downloads or Play Store on the IPTV network; unalterable logs; no linear channels over the internet | operator "closed IPTV" build profiles (ANDROIDTV-7, LINUX-7); append-only logs |
| Logs | retained ≥ 3 years | BE-4 retention |

The DRM-based DAS audit manual (draft Oct 2026) is tracked in G4; its procedures become `trai10-*` vectors when final.

### S18.3 India — IT Rules 2021, digital media code (`in-it-rules-2021`)

- Ratings `U`, `U/A 7+`, `U/A 13+`, `U/A 16+`, `A` (rating system `in-itr-2021`, values `U`, `UA7`, `UA13`, `UA16`, `A`) with content descriptors and viewer advisory shown at the beginning of every programme → `rating-card` at start.
- Access control: parental PIN for `U/A 13+` and above; "reliable age verification" for `A` via the host (`parental.ageVerification: host`); kids profiles.
- MIB advisories (2024; 19 Feb 2025): ratings also on trailers, teasers and autoplay previews → rating badge on preview players.

### S18.4 India — MIB OTT accessibility guidelines, 6 Feb 2026 (`in-mib-ott-a11y-2026`)

New content within 36 months needs at least one hearing feature (closed or open captions, or Indian Sign Language) and audio description; CC/AD/ISL indicators including on trailers; apps compatible with assistive technologies; an accessibility conformance report, then quarterly reports. Exempt: live and deferred-live, audio-only, standalone content ≤ 10 minutes. Player support: §S15.1–S15.5 (ISL as synchronised picture-in-picture), badges, ACR (§S15.10), usage reports (BE-5).

### S18.5 India — DPDP and audience measurement (`in-dpdp`)

- DPDP: notice and consent (host CMP or registered consent managers); kids mode under 18; security safeguards and logs kept ≥ 1 year; breach runbook (detailed report within 72 h); erasure when the purpose ends.
- MIB TV Ratings Policy 2026: landing-page/auto-tune viewing is excluded from ratings → `zap.method` values `boot` and `landing` and `heartbeat.auto_tuned: true`; anonymised return-path exports (BE-5).

### S18.6 South Korea (`kr-broadcast`, `kr-ott`)

Regulator: Korea Media and Communications Commission (KMCC, since 1 Oct 2025). No regulatory fingerprinting mandate was found; obligations cover ratings, disability access and disaster broadcasting.

| Area | Rule | Implementation |
|---|---|---|
| Rating symbol (Broadcasting Act art. 33; rating display rules art. 5; IPTV Act art. 21) | white-bordered yellow circle with a black numeral in an upper corner; ≥ 1/20 of the screen diagonal; semi-transparent; ≥ 30 s at programme start, every 10 min, and after a mid-programme ad break; 19+ shown continuously; no symbol for "All" | `ratingCard`: `style: kr-circle`, `durationSec: 30`, `repeatEveryMin: 10`, `afterAdBreak: true`, `continuousRatings: ["19"]`, `sizeDiagonalFraction: 0.05`, `position: top-right` (for VOD, catch-up and platform-inserted overlays; linear broadcasters burn it in) |
| OTT self-rating (Film & Video Products Act art. 50-2, 2023) | designated OTT operators rate their own content | rating metadata and display; 19+ needs identity/age check by the host |
| Disability broadcasting (Broadcasting Act art. 69; KMCC notice 2026-19) | CC/AD/KSL quotas for broadcasters; OTT "effort" duty from 2026 | caption styling incl. line spacing and position; AD selection; **smart KSL**: sign video resizable, movable, removable (§S15.5) |
| Disaster broadcasting (Framework Act art. 40) | immediate disaster information; English captions; on IPTV, disaster captions must not overlap other captions; KSL (2026 amendment) | `emergency` overlay with captions moved clear of the banner; multilingual text; optional KSL window |
| Privacy (IPTV Act art. 16; PIPA) | protect viewing data; guardian consent under 14 | §S17 |
| Accessibility (KWCAG 2.2; mobile app guideline 2.0) | mandatory for public bodies; Disability Discrimination Act more widely | §S15.8 |
| CAS (TTA XCAS TTAK.KO-07.0079; DCAS) | exchangeable/downloadable CAS clients | CAS bridge (§S6.10) |

### S18.7 Japan (`jp-arib`, `jp-iptvfj`)

No regulatory fingerprinting or OSD mandates; obligations sit with broadcasters (MIC accessibility targets to FY2027: captions on all target programmes, AD ≥ 15 %, sign language ≥ 15 min/week on average). Player support: ARIB STD-B24 captions (with DRCS glyphs) and ARIB-TTML (STD-B62) through a plugin; AD as secondary audio; IPTV Forum Japan specifications for IP re-broadcast (STD-0005 v1.6: service identical to terrestrial) with Marlin DRM (`marlin` plugin); Hybridcast HTML5 (STD-0013) through TVWEB; emergency warnings (EWBS) mapped to `emergency.alert` where an operator relays them; viewing history consent-gated per MIC's viewer-data guideline.

### S18.8 China (`cn-nrta-iptv`, `cn-ott-licensee`, `cn-minor-mode`)

Only licensed integrated-control platforms and OTT licensees may operate; the project supplies an SDK that licensees integrate.

| Area | Rule | Implementation |
|---|---|---|
| DRM | ChinaDRM GY/T 277-2019: SM2/SM3/SM4; CENC scheme types `sm4c`, `sm4s`; PSSH system ID `3d5e6d35-…`; descriptor in the TS PMT; client levels software, hardware, enhanced hardware (with forensic watermarking) | `chinadrm` plugin with a certified vendor CDM; parsers accept `sm4c`/`sm4s` and the PMT descriptor |
| IPTV operation (NRTA provisions in force 27 Nov 2026; terminal standards 2023) | boot straight to full-screen live; no boot ads; user can choose the boot mode; one-key switch to live; clear fee labels; short boot time | `liveTv.bootToLive: true`; `ads.rules.noBootPreroll: true`; live-key mapping; fee badges from EPG metadata; first frame ≤ 1.5 s after app start |
| OTT licensees (2011 Doc 181) | the platform links only approved content platforms; each terminal bound to one licensee with a client number | `security.allowedHosts`; no free URL entry in samples; licensee ID in `app.tenantId` |
| Minors (CAC minor-mode guidelines 2024) | device-level time limits, age tiers, parental verification to exit | `cn-minor-mode`: daily limit, kids mode, PIN to exit (catalogue filtering by the host) |
| Data | PIPL, local storage | in-country BE deployment; sinks restricted to Chinese endpoints |

### S18.9 United States

| Profile | Rule | Implementation |
|---|---|---|
| `us-fcc-captions` | IP closed captioning (47 CFR §79.4); apparatus caption display (§79.103(c)(1)–(11)); "readily accessible" caption settings for devices from 17 Aug 2026 | §S15.1–S15.3; captions passed through from every source; one vector per (c) item |
| `us-cvaa-ui` | §79.107–79.109: accessible user interfaces and navigation devices; captions and video description activated by a mechanism comparable to a button | first-level CC/AD controls; screen-reader support; remote `CAPTIONS` key mapped |
| `us-eas` | EAS for MVPDs (§11.51), binding cable/IPTV operators | `emergency.alert` (crawl, tone, optional force-tune); CAP relay from the operator's EAS equipment to the command channel (BE-2) |
| `us-calm` | CALM Act (§76.607, ATSC A/85) for commercials | ad loudness attenuation (§S9.7); loud-ad detector (§S10.11 #6) |
| `us-vppa`, `us-coppa` | §S17.3, §S17.4 | |
| `us-ada-508` | ADA Title II web rule (WCAG 2.1 AA; compliance dates per the current DOJ schedule, re-checked in G4); Section 508 (WCAG 2.0 AA) | §S15.8 (WCAG 2.2 AA exceeds both) |

### S18.10 Europe and UK

| Profile | Rule | Implementation |
|---|---|---|
| `eu-eaa` | European Accessibility Act (since 28 Jun 2025) for audiovisual access services and their players; EN 301 549 V3.2.1 (V4.1.1 from 2026) clause 7 | §S15; ACR per release |
| `eu-avmsd` | AVMSD art. 7 (accessibility), art. 6a/28b (minors: ratings, parental controls) | rating cards, parental PIN, kids mode |
| `eu-gdpr` | GDPR, ePrivacy art. 5(3) | §S17 |
| `eu-cra` | Cyber Resilience Act | §S16.9 |
| `uk-ofcom` | Media Act 2024 (on-demand accessibility duties phased in by Ofcom; PSB prominence) | captions/AD/signing; analytics #17 reports |

EMFA art. 20 gives users the right to change device defaults: operator launcher builds must not lock settings beyond what an active profile requires.

### S18.11 Industry and other regions

- `movielabs-ecp` (Enhanced Content Protection v1.4, UHD/HDR and early-window titles): hardware root of trust (Widevine L1, PlayReady SL3000, FairPlay), HDCP 2.2+ for UHD, forensic watermarking, revocation, separate keys per track and resolution → DRM caps (§S6.5), watermarking and attestation required.
- `hbbtv`: HbbTV 2.0.x conformance for the TVWEB HbbTV/OpApp profiles (HbbTV test suite).
- `br-tv3`: Brazil TV 3.0 (app-oriented broadcast, VVC video, MPEG-H audio): capability flags and codec preferences; full support in G6.

## S19. Conformance suite

### S19.1 Layout and vector format

```
conformance/
├─ streams.json                ← reference stream catalogue (§S19.3)
├─ configs/                    ← base configurations used by vectors
├─ vectors/<area>/<id>.json    ← areas: playback, abr, drm, overlay, command, markers, thumbnails, ads,
│                                analytics, errors, ui, a11y, compliance, livetv, offline, security, config, xpf-core
├─ expected/                   ← golden event sequences, normalised analytics batches, screenshots
├─ traces/                     ← network traces (§S19.5)
├─ abr/                        ← ABR decision vectors (§S19.7)
└─ runner/                     ← @openplayer/conformance-runner (TypeScript) + harness protocol schema
```

```jsonc
{
  "id": "overlay.fingerprint.random-placement.001",
  "spec": ["S7.7", "S7.8", "S7.13"], "specVersion": "1.0",
  "tiers": [1, 2], "platforms": "all", "requires": ["fixedTextMetrics"],
  "seed": 42,                                   // reference test generator (§S1)
  "clock": "virtual",                           // virtual | real
  "harness": { "view": { "width": 1920, "height": 1080 }, "fixedTextMetrics": true },
  "config": { "$ref": "configs/base.json",
              "overlays": { "host": { "scope": "player" },   // the schedule starts at the first frame (§S7.7 rule 11)
                            "fingerprint": { "schedule": { "intervalSec": 60, "durationSec": 10, "jitterSec": 0, "initialDelaySec": 0 } } } },
  "source": "stream:dash-clear-vod-bbb",
  "network": "trace:const-10mbps",
  "steps": [
    { "call": "load" }, { "call": "play" },
    { "waitFor": { "event": "firstframe" }, "timeoutMs": 10000 },
    { "advanceMs": 61000 },                     // instance 1 ran 0–10 s; instance 2 started at 60 s
    { "screenshot": "fp-a", "region": "video" },
    { "advanceMs": 10000 }                      // 71 s: instance 2 has ended, so both proofs exist
  ],
  "expect": {
    "events":      { "mode": "subsequence", "items": ["loaded", "firstframe", "overlay:shown", "overlay:hidden", "overlay:shown", "overlay:hidden"] },
    "analytics":   [{ "event": "overlay_displayed",
                      "data": { "instance": 1, "duration_ms": { "approx": 10000, "tol": 250 },
                                 "rect": { "x": { "approx": 0.556, "tol": 0.01 } } } },   // (96 + 0.66062 × 1470.528) / 1920: §S1 draws 1–2, §S7.8, fixed metrics
                    { "event": "overlay_displayed", "data": { "instance": 2, "duration_ms": { "approx": 10000, "tol": 250 } } }],
    "screenshots": { "fp-a": { "ssimMin": 0.98 } },
    "errors":      []
  }
}
```

Matching rules: event `mode` is `exact`, `subsequence` or `set`; numbers match with `approx` + absolute `tol`; `"*"` is a wildcard; analytics batches are compared after normalisation (IDs, timestamps and `mono_ms` replaced by placeholders, keys sorted). Further: `"*"` matches any present value; `{approx, tol}` matches a number within the tolerance; an object whose members all start with `$` is an operator (`$regex`, `$absent`, `$type`, `$gt`, `$gte`, `$lt`, `$lte`, `$len`, `$oneOf`, `$not`, `$contains`, `$exact`); other objects match as subsets; arrays match element by element with equal length. In analytics expectations, `match` applies to the whole event and `data` to its `data` member. The vector format is defined by `schemas/conformance/conformance-vector.schema.json`, and the step and expectation vocabulary is listed in `conformance/README.md`; the repository's version of this sample is `conformance/vectors/overlay/overlay.fingerprint.random-placement.001.json`. `{"$sameAs": pointer}` holds when the actual value deeply equals a saved result (the document that `expect.results` pointers address), so values that differ per run, such as session IDs, can be compared. In call arguments, `{"$result": pointer}` is replaced by the saved result at that pointer (for example a track ID the engine assigned).

Selection events (`audiotrackchange`, `texttrackchange`, `videoqualitychange` with reason `manual`) fire when the player makes the selection and the engine applies it later, so a vector that checks the engine's requests after a selection first waits for the engine's `tracks` update, and one whose final state follows a track switch waits for `playing` (switching audio may rebuffer briefly). A vector that observes work due at `create()` or at the current instant uses `clock: virtual`: with `clock: real`, such work can land before or after the `player.create` response. A vector without `seed` must not depend on random values, and a vector that templates a device fact some platforms do not know (§S4.5 `device.model`) gives a fallback.

**Results and the pass rate** (normative). Each vector run ends as `passed`, `failed`, `not-applicable` or `error` (a harness or infrastructure fault; the run is repeated). Each platform publishes a **capability matrix**, `conformance/capabilities/<platform>.json`, listing for every engine and compliance profile the capabilities that are **required** and those that are **optional**. A vector is `not-applicable` only when the agent lacks a capability that the matrix marks optional; lacking a required capability makes the vector `failed`, never skipped. The pass rate is `passed / (total − not-applicable)`. The release gate (Tier 1: 100 %, Tier 2: ≥ 95 %) also requires that no vector of a required capability is skipped, quarantined or failing; a quarantined vector (plan Part VI.3 flake policy) counts as failed for release decisions. Coverage of optional capabilities is reported separately. A vector is also `not-applicable` when its `platforms` list excludes the agent's platform. Reference and test agents publish a matrix with a `package` member; the runner uses the matrix that matches the agent's platform and package, else the platform's matrix without a package. A product matrix covers every runtime of its package — for `@openplayer/web`, every browser: capabilities that some runtimes lack (MSE formats, native HLS) are optional, and the run script holds a per-runtime floor (`conformance/scripts/e2e-web.mjs`) so that no runtime loses a capability unnoticed. Real-playback vectors require `realMedia`, `format:dash`, `format:hls` or `format:progressive`, and, for an engine-specific check, `engineFormat:<engine>.<format>` (for example `engineFormat:shaka.hls`); DRM vectors require `keySystem:clearkey` or `keySystem:hls-aes-128`, and scripted filter vectors `testPlugins` (the agent registers the test plugin `test-drm-filters`, options `types`, `requestHeaders`, `responseBodyBase64`, `responseHeaders`).

### S19.2 Harness protocol (conformance agent)

Every package ships a **conformance agent**: a minimal app embedding the package that connects to the runner over WebSocket (`wss://<runner>:7700/agent`, JSON-RPC 2.0).

| Method | Purpose |
|---|---|
| `agent.hello` → `{package, version, specVersion, platform, model, capabilities}` | registration; vectors whose `requires` the agent lacks are reported `skipped`, never `passed` |
| `player.create {config, host}` · `player.destroy` | lifecycle |
| `player.call {method, args}` | any public API method (§S2) |
| `events.subscribe {types}` → `event` notifications | player events |
| `capture.analytics` · `capture.logs` · `capture.acks` | the agent points every sink at an in-process capture sink and returns what it captured |
| `screenshot {region: video \| screen}` → PNG | golden comparisons (clear content only; protected video is black by design) |
| `overlay.rects` | current overlay rectangles (used where no screenshot path exists) |
| `clock.advance {ms}` | virtual clock for the overlay scheduler and analytics timers |
| `input.key {key}` | remote/keyboard injection |
| `net.profile {trace}` | in-agent shaping where possible; otherwise the runner shapes through `op-netem` (§S19.5) |
| `reset` | clears storage, caches, queues and persisted commands |
| `player.create {config, host, harness}` — the `harness` member | test hooks that never exist in production builds: `seed` (§S1), `clock` (`virtual` \| `real`), `now` (virtual wall-clock start), `deviceId`, `view` (`{width, height}`), `fixedTextMetrics`, `engine: "scripted"` |
| `engine.emit {events}` | with `harness.engine: "scripted"`, injects normalised engine events (§S5) in order, so the state machine, analytics and errors are tested on every platform without media (capability `scriptedEngine`). One `engine.emit` applies its events in order, each to completion; asynchronous work an event starts (a license request after a `drm` challenge, a token-provider call) continues only after the whole batch was applied, and its notifications still precede the `engine.emit` response unless that work waits on a timer or the network |
| `view.resize {width, height}` | resizes the player view |
| `net.mock {routes}` · `capture.requests` | serves canned HTTP responses for matching URLs and returns the requests the player sent (method, URL, headers, body), so macros, retries and URL privacy rules are observable; a route's `urlPattern` uses the §S4.4 portable regex subset with search semantics |
| `errors.map {source, platformCode, httpStatus?, context?}` → error object | runs the platform's error-mapping table (§S13.2) (capability `errorMapping:<source>`) |
| `capture.state` → `{state, context, isStarting, position, generation}` | snapshot of the state machine (§S3) |

**Fixed text metrics.** With `harness.fixedTextMetrics`, every code point advances 0.6 × the font size, a line is 1.2 × the font size, and there is no kerning or shaping. Overlay boxes, and therefore seeded random positions, are then identical on every platform, so rectangles can be compared with the 1 % tolerance of §S19.4; screenshots still use per-platform goldens.

**Virtual clock.** With `clock: virtual`, timers of the overlay scheduler, state machine (§S3 rules 2–3), analytics (heartbeats, batching) and command channel run on a clock that moves only by `clock.advance`; `clock.advance {ms}` fires every timer due in that span in time order and returns after the resulting events have been emitted. Media playback, when a real stream is used, still runs in real time. Work due at the current virtual instant (an overlay shown through the API, the first fingerprint at the first frame) runs at the next `clock.advance` (0 ms is enough); token-provider delays, mocked network delays and request timeouts also use the harness clock.

**Handshake and protocol details.** The runner is the JSON-RPC client and calls `agent.hello` first; the result also carries `kind` (`product` \| `reference`), `family`, `formFactor`, `osVersion` and `engines`. An agent sends the notifications that a request causes before that request's response. `player.call` accepts `{await: false, callId}`, and the outcome then arrives as the notification `call.settled`. Protocol errors use codes −32000 to −32006 (player error, no player, player exists, capability missing, unknown API method, not supported, agent timeout). Further `harness` hooks: `platformDefaults`, `tokenProviders`, `profiles` and `view.scaling` (the scaling mode for `videoContentRect`). With the scripted engine, the §S5 `request.type` is carried as `requestType`, a `drm` challenge as `challengeBase64`, the natural video size is `variantchange.to` once the first frame was shown, and `loading → ready` needs both `manifestloaded` and `tracks`. Methods, parameters and the capability vocabulary are defined in `schemas/conformance/harness-protocol.schema.json`.

**Real media.** In a vector, every string of the form `local:/<path>` (source, configuration, host, call arguments, steps and expectations; not notes) is resolved against the runner's media base URL (§S19.3), so a vector selects a fault by naming it in the path (`local:/fault/status=404/streams/…`). With real media, the runner adds the media server's request log to `capture.requests` (the log is cleared before each vector; a request reported by both counts once), and an applicable vector whose media server cannot be reached ends as `error`. Every `local:` URL of a vector lives in that vector's own URL space: the runner puts it under the server's prefix `/fault/id=<vector id>`, merged with any fault prefix of the base or of the URL into one (the server reads one prefix), so no browser cache can serve one vector's media to another. An `id` alone applies no fault.

A plain-JVM reference agent (`packages/android/conformance-agent-jvm`, Kotlin core without Android) runs every vector that needs no media on any machine with a JDK; it reports platform `android`, form factor `mobile` and model `jvm-reference`, and its capability matrix is `conformance/capabilities/jvm-reference.json`. A Swift reference agent (`packages/apple`, executable `openplayer-conformance-agent`, OpenPlayerCore without AVFoundation) runs the same vectors on any machine with a Swift 6.2 or later toolchain (Windows, Linux, macOS); it reports platform `ios`, family `apple`, form factor `mobile` and model `swift-reference`, and its capability matrix is `conformance/capabilities/swift-reference.json`.

Command vectors use a per-vector command server in the runner (`cmd:ws`, `cmd:sse`, `cmd:poll`, `cmd:acks`, `cmd:keyset`) that signs commands with the test keys of `conformance/fixtures/keys`; agents report what they draw through `overlay.rects` and `capture.acks`. The overlay and command capabilities are optional, so agents without the WEB-3 modules report those vectors not applicable.

Per platform: Playwright drives the web agent in Chromium, Firefox and WebKit, plus real Safari on Mac hardware and Edge on Windows (PlayReady). Android and Android TV agents are instrumented apps (emulators in CI, devices in the lab). Apple agents are XCUITest host apps (Simulator in CI, which has no FairPlay; devices in the lab). Tizen (`.wgt`), webOS (`.ipk`), Roku (sideloaded; keys via ECP), Windows (MSIX), Linux (CLI agent on reference STBs) and HarmonyOS (`.hap`) agents are installed by the lab scheduler and connect over the lab LAN.

### S19.3 Reference streams

`streams.json` lists every stream with ID, URL, format, codecs, DRM, features and licence. BE-7 generates them from openly licensed films (Blender Foundation's *Big Buck Bunny*, *Sintel* and *Tears of Steel*, CC BY) and adds public test assets (DASH-IF test vectors and LiveSim2, Apple's HLS examples), each used under its own terms. Until those recipes run, G1 uses synthetic, licence-free streams (CC0-1.0) that `tools/test-streams` generates from FFmpeg test sources: clear DASH and HLS (fMP4 and TS) with a three-rung ladder, two audio languages and forced subtitles, progressive MP4, ClearKey DASH in `cenc` and `cbcs`, HLS AES-128 and a thumbnail sprite. FFmpeg packages clear media only; the tool's own Common Encryption packager (`tools/test-streams/lib/cenc.mjs`, ISO/IEC 23001-7) encrypts the ClearKey streams, so their bytes do not depend on the FFmpeg version: `cenc` is AES-CTR with 8-byte per-sample IVs, `cbcs` AES-CBC with a constant IV, pattern 1:9 for video and whole blocks for audio; H.264 subsamples keep each NAL unit's length prefix and header clear, protect slice data in whole 16-byte blocks and leave non-VCL NAL units clear, and AAC is encrypted whole. A catalogue `url` of the form `local:/<path>` names a resource on the local media server; runners resolve it by appending `<path>` to the server's base URL (its origin, optionally followed by `/fault/<spec>`), given by the runner option `--media-origin` (default `http://127.0.0.1:8700`).

| Dimension | Coverage |
|---|---|
| Formats | DASH (SegmentTemplate `$Number$`/`$Time$`, SegmentTimeline, SegmentBase, SegmentList, multi-period); HLS (TS, fMP4, byte ranges, discontinuities, I-frame playlists); LL-HLS; LL-DASH; MSS; progressive MP4/WebM/MP3; MPEG-TS over UDP/RTP multicast |
| Video | H.264 (Baseline to High), HEVC Main/Main10, AV1 Main, VP9 profiles 0/2; VVC in G6 |
| HDR | HDR10, HDR10+, HLG, Dolby Vision profiles 5 and 8.1 |
| Audio | AAC-LC, HE-AAC v1/v2, AC-3, E-AC-3 (incl. JOC/Atmos), AC-4, Opus, FLAC; MPEG-H in G6 |
| Protection | clear; ClearKey `cenc` and `cbcs`; Widevine, PlayReady, FairPlay (lab-only license services, §S6.12); multi-key; key rotation; clear lead |
| Text | WebVTT, IMSC 1.1 text and image, EBU-TT-D, CEA-608/708, DVB subtitles and Teletext (TS) |
| Events | overlay events in every carriage of §S7.5; markers; SCTE-35 (DASH and HLS forms); HLS interstitials; DASH alternative MPD |
| Thumbnails | all five sources of §S8.4 |
| Ads | sample VAST/VMAP server with error, wrapper, pod, skip and companion cases (BE-7) |

### S19.4 Golden screenshots

- Rectangle checks are mandatory everywhere. Random layouts use the vector seed and, for text, the fixed text metrics of §S19.2, so expected rectangles are identical on every platform (tolerance: 1 % of the reference box).
- Pixel goldens are compared by SSIM (default ≥ 0.98) on the overlay/UI region, because text antialiasing differs between platforms. Goldens are stored per platform when rendering differs and are reviewed in pull requests as image diffs.
- Capture paths:
  - browsers: Playwright screenshots
  - Android: `adb exec-out screencap`
  - Apple: XCUITest screenshots
  - webOS: the CLI screen capture (`ares-device`)
  - Tizen and other TVs: Suitest captures
  - Roku: the developer screenshot utility
  - Linux: compositor capture

  Where no capture path exists, only `overlay.rects` is checked. An agent answers `screenshot` with error `-32005` when the region has no rendered view (scripted-engine runs); the runner then skips that capture and its golden comparison.

### S19.5 Network traces and shaping

| Trace set | Source | Use |
|---|---|---|
| Synthetic | constant 0.5/1/3/10/50 Mbps, step-downs, oscillation, 5 s and 30 s outages, 300 ms RTT, 1 % loss | unit and integration |
| FCC broadband | FCC Measuring Broadband America (public) | fixed-line ABR |
| HSDPA (Norway), Ghent 4G | published mobile traces | mobile ABR |
| Lumos5G (CC BY 4.0) | 5G traces | 5G behaviour |
| Puffer | Stanford Puffer public data | realistic distributions, CausalSim-style checks |

Shaping:
- **Browsers:** Chrome DevTools Protocol network emulation plus a shaping proxy.
- **Devices:** `op-netem`, a Go shaping proxy on the lab router that replays traces per client IP.
- **Linux end-to-end:** Mahimahi (GPL-3.0), run as a separate tool and never linked or redistributed.
- **Fault injection:** the local media server applies faults by path prefix `/fault/<spec>/…`, `<spec>` being a `;`-separated list of `status=<code>`, `retry-after=<s>`, `delay=<ms>`, `stall=<ms>`, `truncate=<bytes>`, `rate=<kbit/s>`, `reset`, `token=<t>`, `match=<substring>`, `times=<n>` and `id=<label>`. A fault applies to every request under its prefix (narrowed by `match` and `times`); licence URLs in manifests are written as `{{server}}/…` and served with the prefix kept; preflight requests are never faulted; `DELETE /_log` clears the request log and the fault counters.

### S19.6 Compatibility tables (device workarounds)

`compat/<platform>/<id>.json` holds one workaround per file:

```json
{ "id": "tizen-2017-recreate-mediakeys", "platform": "tizen",
  "match": { "osVersion": { "lt": "4.0" }, "model": { "regex": "^(UE|QE)..M" } },
  "flags": { "drm.compat.recreateMediaKeysOnLoad": true },
  "reason": "MediaKeys cannot be re-attached after a source change on 2017 models",
  "evidence": "conformance/vectors/drm/mediakeys-reuse.json", "added": "2027-03-01", "reviewBy": "2027-09-01" }
```

- Workarounds load as platform defaults (precedence layer 2, §S4.2) and are listed in `capability_report`.
- Every workaround has a vector that fails without it.
- Workarounds are reviewed every 6 months and deleted when their devices leave the support matrix.

### S19.7 ABR regression and trace replay

1. **Reference implementation.** The TypeScript ABR in `@openplayer/abr` is normative. The Kotlin, Swift and C++ ports must reproduce it.
2. **ABR decision vectors** (`conformance/abr/*.json`). Each vector is a sequence of `{ladder, bufferSec, throughputSamples[], droppedFrames, caps}` inputs with the expected rung choices. Every port must match all of them, using a fixed iteration order and rounding bitrates to 1 kbps before comparing.
3. **Trace replay on every commit.** `@openplayer/abr-sim`, a Sabre-style simulator, runs every built-in algorithm over the trace corpus with the reference ladders. The gate:
   - No regression above 2 % versus `main` in median `qoe_lin`, rebuffer ratio or switch count.
   - `dynamic` must beat `bba` on median `qoe_lin`.
4. **Weekly end-to-end runs.** 20 traces on real browsers and devices under `op-netem` or Mahimahi, measuring startup, rebuffering, switches and OP-QoE.
5. **Default changes.** Changing a default requires a randomized trial on real traffic (`experiments` with `unit: session`, §S5.1 rule 6), because trace simulation is biased (R1 #4, #7).

### S19.8 External test suites

- DASH-IF conformance software and test vectors
- Apple `mediastreamvalidator` and `hlsreport` on the HLS streams we produce
- W3C web-platform-tests for MSE/EME, as a sanity check of TV browsers
- CTA WAVE device playback capabilities tests (CTA-5003) on TV browsers
- HbbTV test suite (`hbbtv` profile)
- IAB VAST validation and OM SDK validation tooling
- Roku certification checklist and static analysis
- Samsung and LG app certification checklists
- Google TV / Android TV app-quality guidelines
- Accessibility tooling: axe-core, the Android Accessibility Test Framework and Xcode accessibility audits (§S15)

### S19.9 Performance budgets

`perf/budgets.json` sets budgets per platform and device class:
- startup (p50/p95), zap time and seek latency
- peak and steady-state memory. TV classes: JS heap ≤ 150 MB on 2017 TVs; Tizen within Samsung's per-model memory classes; Roku ≤ 75 % of the `roAppMemoryMonitor` limit.
- CPU at 1080p
- overlay frame time: a ticker costs ≤ 2 ms per frame on 2019 TVs
- web bundle size (§2)

Pull-request CI fails on a regression above 5 % against `main`. Device budgets run nightly in the lab.

## S20. Versioning, deprecation and support

| Item | Rule |
|---|---|
| Spec | `specVersion` is MAJOR.MINOR. A minor release adds optional fields, events, error codes, capabilities or vectors; a major release may break compatibility. Vectors are tagged with the spec version that introduced them. |
| Packages | SemVer. All first-party packages share the spec's MAJOR.MINOR (release train: `x.y` on every platform implements spec `x.y`). Patch numbers are independent per package. |
| Config schema | Integer `version`. Additive changes keep the version. A breaking change bumps it and ships `op-cli config migrate`; packages accept versions N and N−1 for at least 12 months. |
| Analytics schema | `openplayer.analytics/1.x` is additive only. Collectors accept unknown fields, and fields are never renamed. Removal happens only in 2.0, after 12 months of dual-writing. |
| Error codes | Never reused; retired codes stay reserved in the catalogue. |
| Deprecation | Announced in a minor release with a warning logged once per session, `x-deprecated` in the schemas, a linter warning and a changelog entry. Removal comes no earlier than the next major and at least 6 months later. |
| Cadence | A minor release every 6 weeks; patches as needed. Security fixes ship within 7 days for critical issues and 30 days for high. |
| LTS | One minor per year is LTS, with 24 months of security and critical fixes (TV apps certify slowly). Other minors are supported until the next minor plus 3 months. |
| Platform minimums | Raised only in a major release, or in a minor with 6 months' notice. Each track lists its minimums (Part V). |
| Changelogs | Conventional Commits; Changesets (JS) and release-please (other ecosystems); a `CHANGELOG.md` per package; a migration guide for every major. |

---

# Part IV — Global phases and the backend track

Global phases (G) organise the whole programme; platform phases (Part V) and backend phases (BE) run inside them. A phase ends only when its exit criteria are met.

## G0 — Foundation (M1–M2)

| Task | Output |
|---|---|
| G0.1 | Monorepo (§9), `Taskfile.yml`, CODEOWNERS, branch protection, issue and PR templates, licence files (Apache-2.0 and CC-BY-4.0 in G0; MITNC-1.0 since ADR 012), DCO bot, Code of Conduct (Contributor Covenant 2.1) |
| G0.2 | **Name clearance.** Trademark search (USPTO, EUIPO, WIPO, Indian Trade Marks Registry); domain; npm scope; Maven Central namespace (verified domain); NuGet prefix reservation; ohpm and ropm names. Rename before the first publish if any check fails. |
| G0.3 | ADR 001–011 under `docs/adr/`; RFC process (`rfcs/`); spec site (Docusaurus) publishing Part III |
| G0.4 | **DRM system-ID confirmation** against the DASH-IF system-ID registry (ChinaDRM/WisePlay, Marlin and the rest) plus key-system strings per platform → `schemas/drm/keysystems.json` |
| G0.5 | Register `OPOV` with the SMPTE Registration Authority (MPEG-TS `format_identifier`, §S7.5) |
| G0.6 | Register scheme URIs (`https://openplayer.dev/scheme/overlay/v1`, `…/marker/v1`) in the DASH-IF identifier registry; HLS `CLASS` names under the project domain |
| G0.7 | **JSON Schemas:** config (with defaults and `x-apply`), command envelope, overlay, marker, thumbnail map, analytics events, error catalogue, compliance profiles, compat entries, harness protocol. Code generation to TypeScript, Kotlin, Swift and C++, with schema round-trip tests. Includes the schema-only UI keys listed in §S14.6. |
| G0.8 | Design-token source, Style Dictionary pipeline (§S14.1), default icon set (SVG) and `op-cli icons build` |
| G0.9 | Conformance runner skeleton, vector format, first 50 vectors (config layering, macros, state machine, overlay layout with seeds, error mapping) |
| G0.10 | **Security baseline:** `SECURITY.md`, OpenSSF Scorecard, CodeQL, Renovate, Sigstore signing, npm trusted publishing, Maven GPG, NuGet signing; a key ceremony for the project's own test root key, documented for operators |
| G0.11 | **Device lab:** procurement per Part VI, racks, IR blasters, network-controlled power, lab router with `op-netem`, Suitest subscription |
| G0.12 | Trademark and logo policy; contribution guide; AI-assisted contribution policy (Part VI) |
| G0.13 | IAB OM SDK partner registration (the namespace used in OMID builds) |
| G0.14 | **DRM test access:** Microsoft PlayReady test server; multi-DRM vendor sandbox accounts (Widevine, and FairPlay through a partner's lab); Apple Developer Program; Samsung, LG, Roku, Huawei, Amazon and Microsoft developer accounts |
| G0.15 | **Legal and privacy:** DPIA template, data-processing documentation for the backend, export-control review (publicly available encryption source code, EAR §742.15(b)) |

**Exit:**
- Schemas v1.0-alpha published, with code generation green in all four languages.
- The runner executes vectors against a stub agent.
- The lab is online with at least one device per Tier-1 platform.

## G1 — Spec 1.0-beta and reference implementation (M2–M6)

1. G1.1 — WEB P1–P3 are built as the reference implementation (Shaka adapter first). Every spec ambiguity they reveal becomes a spec pull request with a vector.
2. G1.2 — ANDROID P1 and APPLE P1 run in parallel to validate the cross-language API mapping (§S2.3).
3. G1.3 — DRM vendor presets (§S6.4 step 10) are pinned against sandbox accounts.
4. G1.4 — Minimal BE-1, BE-3 and BE-7: signed config hosting, event collector, stream tooling.
5. G1.5 — Spec 1.0-beta freeze: API, config schema, overlay and command protocol, analytics schema, error catalogue.

**Exit:** ≥ 300 vectors; WEB passes all of them; ANDROID and APPLE pass the P1 vectors; `spec-1.0-beta` tagged.

## G2 — Tier-1 fan-out (M6–M12)

- P1–P5 for TIZEN, WEBOS, ANDROID, ANDROIDTV, APPLE and LINUX; P4–P6 for WEB.
- BE-2, BE-4, BE-5, BE-6 and BE-8.
- First operator pilot in a staging network: an STB plus an app, with the `in-trai-sch3` profile.

**Exit:** Tier-1 P1–P5 vectors ≥ 95 % on every lab device; pilot evidence bundle produced by BE-4.

## G3 — Tier-1 completion, Tier-2 start (M12–M18)

- P6–P9 for Tier 1.
- P1–P5 for WINDOWS, ROKU, HARMONY, the TVWEB profiles and XPF (React, React Native, Flutter).
- BE-9 hardening.

**Exit:** all Tier-1 vectors pass; performance budgets met; store certifications submitted.

## G4 — Compliance and certification (M12–M20)

1. **G4.1 Regulation re-check** — the open questions in Appendix R4:
   - TRAI Gazette texts (Schedules III, IX and X, the 2026 Seventh Amendment) and the final DRM-based DAS audit manual
   - the status of India's IT Rules
   - Korean quotas and the disaster-caption notice
   - Japan's EWBS over IP
   - China's ChinaDRM mandate and the NRTA terminal standards
   - ADA Title II dates

   Profile versions are bumped accordingly.
2. **G4.2 Operator audit dry-run** with an Indian DPO, using the BE-4 evidence bundle and the auditors' checklist.
3. **G4.3 Accessibility** — ACR/VPAT per package, an external audit and an FCC "readily accessible" review.
4. **G4.4 Store certifications** — Samsung, LG, Roku, Google TV, Amazon, Apple App Review, Microsoft Store and AppGallery (sample apps).
5. **G4.5 Security** — an external penetration test of the backend and packages, a fuzzing coverage report and a threat-model review.
6. **G4.6 Legal** — licence audit (ScanCode/ORT), NOTICE files, and a codec-patent posture statement (platform decoders only).

## G5 — 1.0 GA (M18) and first LTS (M24)

**GA criteria:**
- every Tier-1 phase done, with all vectors passing and budgets met
- docs and samples complete
- no open critical or high bugs or vulnerabilities
- two production pilots running for at least 30 days

At M24 Tier 2 reaches GA and 1.x becomes the first LTS line.

## G6 — Post-1.0 roadmap

- **Codecs and broadcast standards:** VVC and MPEG-H; a Brazil TV 3.0 profile; DVB-I service discovery; the full HbbTV OpApp profile; ATSC 3.0 broadcaster apps.
- **Ultra-low latency:** WHEP/WebRTC.
- **Spatial video:** MV-HEVC on visionOS.
- **New engines:**
  - a WebCodecs-based web engine
  - a Tizen WASM engine using `ElementaryMediaStreamSource`
  - a spike on FairPlay in the Apple sample-buffer engine via `AVSampleBufferAttachContentKey`
- **P2P/CDN-offload plugins**, always disabled when watermarking is on.
- **Optional AI plugins:** automatic chapters and key-moment markers, caption quality checks. These are never in the default path.

## Backend track (BE)

All services are written in Go, run stateless behind a load balancer, are instrumented with OpenTelemetry, configured by environment and YAML, and shipped as containers with a Helm chart. They are a reference: operators may replace any of them, as long as they keep the wire formats of Part III.

| Phase | Service | Responsibilities | Interfaces | Storage |
|---|---|---|---|---|
| BE-1 | `config-svc` | <ul><li>Configs per tenant, platform and app version, validated against the schema</li><li>Signing through KMS/HSM; keyset publication (§S16.2)</li><li>ETags, staged rollouts, audit log</li></ul> | `GET /v1/player/{platform}/{appVersion}.json` (+ `.jws`), `GET /v1/keyset.jws`, admin REST | PostgreSQL, object storage |
| BE-2 | `command-svc` | <ul><li>Command API with targeting resolution (device, user, subscriber, household, group, region, channel)</li><li>Fan-out through WebSocket/SSE/poll gateways and an MQTT 5 broker; acks</li><li>Schedules: periodic fingerprints, campaigns</li><li>CAP ingest for EAS and disaster alerts</li><li>TRAI schedule reports</li></ul> | `POST /v1/commands`, gateways (§S12.1), `POST /v1/acks` | PostgreSQL, Redis (presence), MQTT 5 broker (e.g. HiveMQ CE or Mosquitto) |
| BE-3 | `collector` | <ul><li>Ingest JSON, NDJSON, protobuf and OTLP; schema validation; dedupe by `event_id`</li><li>IP → geo lookup, then truncation</li><li>Enrichment joins: user → groups, plan, region, LCO</li><li>DSAR export and delete</li></ul> | `POST /v1/events`, `/v1/logs` (log batches and diagnostics bundles), `/v1/crash` | Kafka-compatible log (Redpanda or Kafka) → ClickHouse |
| BE-4 | `compliance-svc` | <ul><li>Proof store: append-only, hash-chained per device and day, WORM object storage (object lock)</li><li>Coverage checks: fingerprint frequency per device and channel against the profile</li><li>Tamper analytics</li><li>Evidence bundles: proofs, schedule reports, config dumps, screenshots; retention ≥ 3 years</li></ul> | `POST /v1/proofs`, `GET /v1/evidence` | ClickHouse, object storage |
| BE-5 | `analytics` | <ul><li>ClickHouse materialised views: session summaries, per user and device, per group, QoE (OP-QoE; optional P.1203 plugin), heatmap bins, ad funnel, DRM health, accessibility usage, zapping and return-path exports</li><li>Grafana dashboards; alert rules with the §S10.4 defaults</li><li>OP-QoE calibration notebooks</li></ul> | SQL, Grafana, export API | ClickHouse |
| BE-6 | license and token reference | <ul><li>ClearKey license server; token service (JWTs for vendor presets)</li><li>Concurrency heartbeat (`/v1/heartbeat`)</li><li>Attestation verification: Play Integrity token decoding through Google's API; App Attest verification</li><li>Multi-DRM vendor integration guides</li><li>Never depends on Google's hosted Widevine service (closes 13 Apr 2027)</li><li>PlayReady servers kept on current revocation data (Server SDK 4.8.x, RevInfo v2)</li><li>Minimum-CDM-version policy examples covering revoked desktop Widevine CDMs</li></ul> | REST | PostgreSQL, Redis |
| BE-7 | packaging and test streams | <ul><li>Recipes around Shaka Packager, GPAC (MP4Box) and FFmpeg:<ul><li>encryption: CMAF `cbcs` plus `cenc` variants, multi-key, key rotation, clear lead</li><li>A/B variants carrying a test watermark</li><li>LL-HLS and LL-DASH</li><li>thumbnails: sprites, BIF, VTT, DASH tiles, HLS image playlists</li><li>SCTE-35 insertion; in-band overlay and marker injection via `op-cli`</li><li>loudness measurement (EBU R128); caption conversion</li></ul></li><li>Multicast TS generator with private sections (TSDuck)</li><li>Sample VAST/VMAP ad server</li></ul> | CLI, containers | object storage |
| BE-8 | admin console | React/TypeScript with RBAC and an audit log: <ul><li>Config editor: schema-driven forms, diff, sign, rollout</li><li>Command composer with a live overlay preview (embeds `@openplayer/web`), targeting and scheduling</li><li>Inbox and forced messages</li><li>Live marker tool: a "Goal!" button sends `markers.add`, with optional in-band injection</li><li>Compliance dashboards and evidence export</li><li>Device lookup</li></ul> | web | via BE APIs |
| BE-9 | deployment and operations | <ul><li>docker-compose for development; Helm chart; Terraform examples (AWS, GCP, Azure)</li><li>Backups; multi-region deployment and data residency</li><li>SLOs and runbooks</li><li>k6 load tests: 1 M connected devices per command cluster; 200 k events/s per collector cluster</li></ul> | — | — |

### op-cli (tools)

| Area | Commands |
|---|---|
| Configuration | `config validate`, `lint`, `sign`, `verify`, `migrate`, `diff` |
| Keys | `keys generate [--alg ES256]`, `keyset` |
| Commands | `command sign`, `verify`, `send` |
| Stream injection | `overlay inject --format dash\|hls\|id3\|ts`, `marker inject` |
| Assets | `thumbnails build --format sprite\|bif\|vtt\|dash\|hls`, `icons build` |
| Fingerprints | `fingerprint detect` (decodes covert marks from a capture) |
| Streams | `streams build` (the BE-7 recipes) |
| Conformance | `conformance run --platform <p> --agent <url>` |

It is a single Go binary for Linux, macOS and Windows.

---

# Part V — Platform tracks

## V.0 Phase blueprint (applies to every track)

Each track runs P1–P5 in order. P6, P7 and P8 may run in parallel once P5 is done, and P9 closes the track. The table lists the shared tasks, config keys, events and vector areas. Each track section below adds only what is specific to its platform: files and classes, platform APIs, extra tasks, pitfalls and extra acceptance criteria.

**Acceptance criteria (AC)** for every phase: the vectors of its areas pass on every device in the track's support matrix, plus any extra AC the track lists.

**Definition of done (DoD)** for every phase:
- code reviewed by a second maintainer
- unit tests cover ≥ 80 % of new lines (≥ 60 % for BrightScript)
- the phase's vectors pass, with no new lint warnings
- public API documented (TypeDoc, Dokka, DocC or Doxygen)
- guide page and runnable sample updated; changelog entry added
- performance budgets unchanged or better
- accessibility checks pass for UI work
- security review for any code that parses untrusted input

| Phase | Goal | Shared tasks | Config keys | Events | Vector areas |
|---|---|---|---|---|---|
| **P1 Foundation & playback** | Play every format the platform supports, reliably | 1 package skeleton, CI, publishing dry-run · 2 `PlatformServices` (HTTP with timeouts and retries, storage, crypto, monotonic clock, device info, capability probe) · 3 `ConfigManager` (layers, schema validation, JWS, macros, hot apply) · 4 state machine (§S3) · 5 engine adapter(s) (§S5) and format detection · 6 tracks and preferences · 7 basic text rendering · 8 platform error-mapping table (§S13.2) · 9 logger (§S11) · 10 conformance agent (§S19.2) | `playback.*`, `streaming.*`, `remote.*`, `security.trustedKeys`, `logging.*` | lifecycle, transport, tracks, `error` | playback, abr (caps), errors, config |
| **P2 DRM** | Protected playback (§S6) | 1 key-system mapping and probes · 2 license pipeline (templates, filters, retries, failover, vendor presets) · 3 server certificates · 4 session pool, rotation, renewal · 5 key status and output policy (HDCP caps) · 6 concurrency heartbeat · 7 offline licenses where supported · 8 CAS bridge (STB tracks) · 9 DRM analytics | `drm.*` | `drm:*`, `drm_*` | drm |
| **P3 Overlays & commands** | OSD, ECM/EMM fingerprints, sprites (§S7, §S12) | 1 overlay model and validation · 2 scheduler · 3 seeded layout · 4 renderers (text, image, sprite, QR, rating card, emergency, forced message) · 5 motion (ticker, marquee, bounce, fade, slide-in) · 6 host scopes · 7 in-band parsing (DASH events, HLS DATERANGE, ID3, TS sections, SCTE-35 private commands) · 8 command transports, verification, acks · 9 tamper detection · 10 proof records · 11 inbox · 12 covert methods | `overlays.*`, `commands.*` | `overlay:*`, `command:*`, compliance analytics | overlay, command, compliance (overlay part) |
| **P4 Analytics & diagnostics** | §S10, §S11 | 1 event capture from the state machine and engine · 2 metrics (§S10.4) and heartbeat deltas · 3 sinks (JSON, NDJSON, protobuf, OTLP), batching, gzip · 4 persistent queue · 5 consent gating and sampling · 6 clock sync · 7 CMCD/CMSD · 8 remote logs, log upload, stats overlay · 9 crash reporting · 10 ABR trace sampling | `analytics.*`, `logging.*`, `streaming.cmcd` | `analytics:flush` | analytics, errors |
| **P5 UI & accessibility** | §S8, §S14, §S15 | 1 tokens and themes · 2 controls and regions · 3 icons · 4 playback bar (buffered, live DVR, chapters, ad markers, artifacts, heatmap, thumbnails) · 5 layouts and input (touch, keyboard, remote keys, focus) · 6 screens · 7 i18n and RTL · 8 caption rendering and styling plus system settings · 9 audio description, sign-language window, spoken subtitles · 10 screen-reader support · 11 headless UI state | `ui.*`, `markers.*`, `thumbnails.*`, `accessibility.*` | UI events, `marker:*` | ui, a11y, markers, thumbnails |
| **P6 Ads** | §S9 | 1 AdTimeline · 2 VAST/VMAP and wrappers · 3 CSAI playback (multi-instance or single decoder) · 4 tracking and macros · 5 skip, click, QR · 6 policies (snapback, caps, separation) · 7 SSAI (SCTE-35, provider plugins) · 8 SGAI (HLS interstitials, DASH alternative MPD) · 9 CTV formats · 10 OMID and friendly obstructions · 11 IMA adapter where available · 12 loudness | `ads.*` | `ad:*` | ads |
| **P7 Compliance, policy & security** | §S16–S18 | 1 profiles (presets, locks, guards) · 2 parental control, PIN, rating cards · 3 capture protection · 4 attestation · 5 secure storage · 6 device ID · 7 audit mode and evidence · 8 closed-network build profile (STB tracks) · 9 privacy (consent, kids mode, VPPA, aggregate mode) | `compliance.*`, `parental.*`, `security.*`, `privacy.*` | policy events | compliance, security |
| **P8 Live TV, offline & advanced engines** | Live and IPTV behaviour, downloads, extra engines | 1 low latency and catch-up · 2 zapping with preload (sessions, manifests, first segments) · 3 EPG hooks, start-over, timeshift · 4 multicast (STB tracks) · 5 offline downloads (mobile/desktop) · 6 the track's advanced engine, if any | `liveTv.*`, `offline.*`, `streaming.lowLatency` | `zap`, `livelatency`, offline events | livetv, offline |
| **P9 Hardening & certification** | Release quality | 1 performance budgets on lab devices · 2 24-hour soak (memory, 10 000 zaps) · 3 fuzzing integration · 4 store or vendor certification of the sample app · 5 docs and samples complete · 6 ACR/VPAT · 7 release candidate | — | — | all |

## WEB — browsers (TypeScript)

**Scope.**
- Desktop browsers: Chrome, Edge and Firefox releases from the last two years (Chromium ≥ 109, Firefox ≥ 115 ESR).
- Safari 15.4+ on macOS, iOS and iPadOS uses the native HLS path; Safari 17.1+ uses the ManagedMediaSource path.
- The legacy ES5 build `@openplayer/web/legacy` serves TV runtimes down to Chromium 38; it is used by the TIZEN, WEBOS and TVWEB tracks.

**Layout.**
- `packages/js/core` — platform-neutral spec logic: `player.ts`, `config/`, `state/`, `drm/`, `overlay/`, `commands/`, `timeline/`, `thumbnails/`, `ads/`, `analytics/`, `logging/`, `policy/`, `captions/`, `livetv/`.
- `packages/js/web` — `platform/web-services.ts`, `overlay/dom-host.ts`, `drm/eme-bridge.ts`.
- `packages/js/engine-shaka`, `engine-hlsjs`, `engine-native`.
- `packages/js/engine-mse` — `manifest/dash`, `manifest/hls`, `streaming/`, `mse/`, `text/`, `events/`.
- `packages/js/abr` — the normative ABR.
- `packages/js/ui-web` — custom elements.
- `packages/js/focus` — spatial navigation.

| Phase | Platform specifics | Pitfalls | Extra AC |
|---|---|---|---|
| WEB-1 | <ul><li>Shaka adapter: networking request/response filters → `networkHooks`; `emsg`, `metadata` and timeline-region events → `metadata`; `getStats()` → stats.</li><li>hls.js adapter: `Hls.Events`, fragment timings, custom loader for hooks.</li><li>Native `<video>` for Safari HLS: metadata text-track cues carry ID3 and DATERANGE.</li><li>APIs: MSE, `ManagedMediaSource` (set `disableRemotePlayback` or provide an AirPlay alternative source), `MediaCapabilities.decodingInfo`, `getVideoPlaybackQuality()`, `requestVideoFrameCallback`, Page Visibility, Network Information (Chromium).</li></ul> | Autoplay rejection → 9005 (muted fallback); coarse Safari `currentTime` on live; `QuotaExceededError` → 3009; CORS and mixed content; iOS Low Power Mode blocks autoplay | Same vectors pass on Chromium, Firefox, WebKit and Safari |
| WEB-2 | <ul><li>EME bridge: probes (§S6.3), `setServerCertificate`, `message` / `keystatuseschange`, `getStatusForPolicy` (HDCP).</li><li>Legacy `WebKitMediaKeys` for old Safari; FairPlay `skd` init data → content ID.</li><li>Shaka and hls.js run their DRM through our `DrmBridge`.</li></ul> | Chrome desktop is Widevine L3 (`maxHeightBySecurity.software` caps); PlayReady only on Windows; no persistent licenses on desktop Chrome 140+; Edge SL3000 needs capable hardware | PlayReady SL2000/SL3000 vectors on Edge; FairPlay on lab Safari |
| WEB-3 | <ul><li>Overlay host: a closed shadow root with `all: initial`, inside a `position: fixed` container appended to `document.body` at max z-index (`app` scope) or inside the player container (`player`).</li><li>The host moves into the fullscreen element on `fullscreenchange`, and into the Document PiP window.</li><li>Animation: `translate3d` driven by `requestAnimationFrame`; layout through `ResizeObserver`; tamper checks through `MutationObserver` and `elementsFromPoint`.</li><li>iPhone uses pseudo-fullscreen (§S7.15).</li><li>Command channel: `WebSocket`, `EventSource`, `fetch` polling; MQTT over WebSocket as an optional plugin (mqtt.js, MIT).</li></ul> | Host-page CSS leaking in; stacking contexts created by transformed ancestors; `prefers-reduced-motion` | Tamper vectors (remove, hide, cover, re-style the host) |
| WEB-4 | IndexedDB queue; `CompressionStream('gzip')`; flush on `pagehide`/`visibilitychange` via `sendBeacon`, or `fetch` with `keepalive`; CMCD via request filters; crash capture limited to OpenPlayer stack frames | `sendBeacon` 64 KB limit; Safari storage eviction | Queue survives reload; no events lost across 100 forced reloads |
| WEB-5 | <ul><li>Custom elements (`<op-player>`, `<op-controls>`, `<op-progress>`, …) styled with CSS custom properties.</li><li>Own caption renderer: WebVTT regions, IMSC via imscJS (BSD-2).</li><li>Keyboard shortcuts and ARIA (§S15.7).</li><li>Media Session API, Remote Playback API, Chromecast sender delegating to the TVWEB `cast` receiver.</li></ul> | No element fullscreen on iPhone; limited `::cue` styling (hence our renderer); `forced-colors` | axe-core clean; caption-settings vectors (§S15.2) |
| WEB-6 | <ul><li>CSAI in a second `<video>`.</li><li>SIMID in a sandboxed iframe; OM SDK for Web Video (verification scripts in sandboxed iframes); IMA HTML5 adapter.</li><li>SGAI: Shaka/hls.js interstitials, or our own implementation in the MSE engine.</li><li>DASH alternative MPD, with the insert-mode URN pinned from the published 6th-edition text.</li></ul> | Ad blockers → `ad_error` reason `blocked`; `playsinline` on iOS; autoplay with sound | Ad vectors incl. snapback and interstitial failure rules |
| WEB-7 | CSP and Trusted Types test page; TCF, GPP and GPC readers; kids mode; rating cards; parental PIN UI. Capture detection is unavailable on the web, and this is documented. | Third-party CMP timing | Compliance vectors for `us-coppa`, `eu-gdpr`, `in-it-rules-2021` |
| WEB-8 | <ul><li>Low latency: LL-HLS parts; LL-DASH via chunked `fetch` with `ReadableStream`; catch-up rate control.</li><li>Zapping with a pre-warmed second MediaSource; start-over.</li><li>**The OpenPlayer MSE engine reaches vector parity and becomes the default** (`playback.engine.web: auto`); Shaka remains the fallback.</li><li>MSE runs in a dedicated worker on Chromium (`MediaSourceHandle`).</li></ul> | Chunk-gap throughput bias (§S5.1 rule 1) | MSE engine passes 100 % of the Shaka-engine vectors |
| WEB-9 | Bundle budgets (§2), with ads, overlays and analytics lazy-loaded; legacy build tested on Chromium 38/47/53/56 runtimes; browser matrix on a cloud grid plus lab Macs and PCs | — | Budgets met |

**WEB-1 details** (normative for the WEB track): browser keys are detected in the order samsung-internet, opera, edge, firefox, chrome, safari, and iOS browsers keep the key their user agent names; the form factor is `tv` when the user agent names a TV runtime, `mobile` for phones and tablets (including iPad desktop mode), else `desktop`; the device class comes from `deviceMemory` and `hardwareConcurrency` (unknown memory counts as 4 GB); in P1 the device ID is a random UUID stored at `openplayer.deviceId`. When the page is hidden, only mobile form factors pause (if `playback.backgroundAudio` is false), and a screen wake lock is held while playing (`playback.keepScreenOn`). The native engine fires `firstframe` after the first `playing` that follows `play()`, using `requestVideoFrameCallback` where available, and a MediaError before `loadedmetadata` rejects `load()`. Shaka Player is loaded with a dynamic `import()` on the engine's first `attach()` (its own chunk), or passed in by the application. Browsers carry no configuration schema validator until WEB-9 compiles one: layers are merged and guarded but not schema-validated there. The native engine claims HLS with preference 100 only where native HLS exposes audio and text tracks (`audioTracks` on media elements: Safari) and 10 elsewhere, so the MSE engines play HLS on Chromium and Firefox. Shaka's request retries follow `streaming.retry` (§S13.3 `1002`) for manifest, playlist, segment and key requests (license and certificate requests follow §S6.4): the adapter marks a bad status other than 408, 429 and 5xx as not retryable, keeps the first and last delays of the policy (Shaka's backoff has no ceiling of its own) and disables Shaka's connection and stall timeouts, so `timeoutMs` alone bounds an attempt. The Shaka adapter never writes `currentTime` before Shaka's playhead has applied its start time; a position requested earlier is applied right after it. Known G1 gaps: `Retry-After` is not honoured through Shaka; `streaming.abr.capToViewport` and `minSwitchIntervalSec` take effect at the next `load()` although they are `hot`.

**WEB-2 details** (normative for the WEB track): every license, certificate and key request goes through the §S6.4 pipeline whatever the engine. Shaka picks its scheme plugin from the URI before request filters run, so the adapter's request filter (which Shaka copies into each load's networking engine) registers a route for every LICENSE, SERVER_CERTIFICATE and KEY request, and the http/https plugin wrapper answers routed requests from the pipeline instead of the network. Configured licence and certificate URLs reach Shaka as placeholders (`https://openplayer.invalid/license/<keySystem>`), so §S6.2 precedence stays the player's; Shaka's own licence retries are off, and a failed route reports the pipeline's code (`4004`, `4009`, `7009` …). Shaka's key-system choice follows §S6.3 through its configuration (`preferredKeySystems`, robustness lists, unconfigured systems mapped to `org.openplayer.unconfigured`), and the adapter confirms the choice with the bridge (`4001` outside the plan); Shaka probes one PlayReady string per system ID, so only the strongest configured PlayReady level is probed. The native engine runs EME itself with the player's selection and probe: it reuses MediaKeys across loads, closes old sessions after `drm.rotationGraceSec`, routes renewals and closes sessions on unload. Offline licences reject `9002` on every browser.

**WEB-3 details** (normative for the WEB track): the overlay host is a closed shadow root (`all: initial`) appended to `document.body` for scope `app` and to the player container for scope `player`; it follows fullscreen and Document Picture-in-Picture. Shaka 5 omits `END-DATE` and `END-ON-NEXT` from date ranges, so the adapter rebuilds `START-DATE` and `DURATION` from the timeline region; the native engine groups Safari's DataCues of one date range into one `metadata` event. HLS test streams carry their date ranges in every media playlist, because Shaka 5.3.10 loads playlists lazily and ignores ranges in the first one it parses. Overlay images are fetched by the browser itself (CORS, no credentials); `security.allowedHosts` and `security.allowInsecure` are enforced from WEB-7.

## TIZEN — Samsung Smart TV (TypeScript, extends WEB)

**Scope.**
- Tizen 5.0+ (2019 onward) is Tier 1; Tizen 3.0–4.0 (2017–2018) is Tier 2 via the legacy build.
- Web engines range from M47 (Tizen 3.0) to M130 (Tizen 10.0); the full table lives in `compat/tizen/engines.json`.
- Tooling: Tizen Studio with TV Extension 10.0.0, Samsung Certificate Extension ≥ 2.0.73, the `tizen` CLI and `sdb`.

**Layout.** `packages/js/tizen/src/`: `platform/tizen-services.ts`, `engine/avplay-engine.ts`, `engine/avplay-drm.ts`, `keys/tizen-keys.ts`, `overlay/tizen-host.ts`; sample `samples/tizen/config.xml`.

| Phase | Platform specifics | Pitfalls |
|---|---|---|
| TIZEN-1 | **Two engines:** web MSE (WEB engines) and `AVPlayEngine` over `webapis.avplay`.<ul><li>AVPlay calls: `open`, `setListener`, `setDisplayRect`, `prepareAsync`, `play`, `pause`, `seekTo`, `setSpeed`, `getCurrentTime`, `getDuration`, `getTotalTrackInfo`, `setSelectTrack`, `setStreamingProperty` (`ADAPTIVE_INFO`, `SET_MODE_4K`), `suspend`/`restore`, `close`. States: NONE, IDLE, READY, PLAYING, PAUSED.</li><li>`playback.engine.tizen: auto` chooses by the model capability table.</li><li>`setDisplayRect` is recomputed on resize in the app's coordinate space. AVPlay video is a hardware plane under the web layer, so the page must be transparent over the video rectangle.</li><li>A second instance (`webapis.avplaystore.getPlayer()`) serves preloading where supported.</li><li>Platform services: `webapis.productinfo` (model, firmware, `getDuid`); `webapis.network` connection listener → 1001; `webapis.appcommon.setScreenSaver(OFF)` while playing; `visibilitychange` → `suspend`/`restore`.</li></ul> | AVPlay calls are synchronous and can block; `seekTo` only in READY/PLAYING/PAUSED; `close()` racing `prepareAsync`; `SET_MODE_4K` must be set before prepare |
| TIZEN-2 | **DRM via EME (by model year) or AVPlay `setDrm(type, operation, json)`.**<ul><li>`setDrm` works only in IDLE and needs privilege `http://developer.samsung.com/privilege/drmplay`.</li><li>PlayReady: `SetProperties` (license server, custom data).</li><li>Widevine: `WIDEVINE_CDM`; the `ondrmevent` "Challenge" event (session id, challenge, server URL) → our license pipeline → `widevine_license_data` with the session id and license.</li><li>Exact JSON field names are pinned against Samsung docs and lab devices.</li><li>Per-model `cenc`/`cbcs` table; Widevine-first preference.</li></ul> | 2017–2019 PlayReady models need `cenc`; the DRM must be set before `prepareAsync` |
| TIZEN-3 | Overlays are HTML above the AVPlay plane or `<video>`; the `app` scope host sits at body level. There is no `system` scope (`9004`). Tamper detection works through the DOM. | Opaque page backgrounds hide AVPlay video |
| TIZEN-4 | Analytics as on WEB. TIFA (`webapis.adinfo`) is used only for ads, respects `isLATEnabled()` and is never joined with the DUID. Memory sampling via `tizen.systeminfo`. | Clock drift on older models → clock sync (§S10.8) |
| TIZEN-5 | <ul><li>`tizen.tvinputdevice.registerKeyBatch([...])` for media, colour, digit and caption keys (privilege `http://tizen.org/privilege/tv.inputdevice`); the §S14.5 codes are verified per model year.</li><li>Back at the root shows an exit confirmation before `tizen.application.getCurrentApplication().exit()`.</li><li>Captions: AVPlay `onsubtitlechange` when AVPlay renders, otherwise our own renderer. System caption values come from `webapis.tvinfo` (key list pinned here).</li><li>Voice Guide through ARIA and an initial focus.</li></ul> | Keys that are not registered are never delivered; long Back = Exit (10182) |
| TIZEN-6 | Ads use the single-decoder model (AVPlay re-open, or a second `avplaystore` instance where supported); OM SDK for Web Video; QR click-through | Re-prepare cost after an ad; ad and content DRM differ |
| TIZEN-7 | Profiles inside the app only. Hospitality TVs (LYNK) expose no system overlay through public APIs, and this is documented. | — |
| TIZEN-8 | Zapping with AVPlay preload or MSE; live latency control. No offline (`9002`). | — |
| TIZEN-9 | **Samsung certification:** launch time, memory per model class (380 MB / 300 MB), no screensaver during playback, network-loss pop-up, Back/Exit behaviour, 4K/HDR correctness. Seller Office submission of the sample app. | Certification rules change yearly |

## WEBOS — LG (TypeScript, extends WEB)

**Scope.**
- webOS 4.5+ (2019 onward) is Tier 1; webOS 3.x–4.0 (2016–2018) is Tier 2 via the legacy build.
- Chromium versions:

  | webOS | 3.x | 4.x | 5.0 | 6.0 | 22 | 23 | 24 | 25 | 26 |
  |---|---|---|---|---|---|---|---|---|---|
  | Chromium | 38 | 53 | 68 | 79 | 87 | 94 | 108 | 120 | 132 |

- Tooling: the webOS TV CLI (`ares-generate`, `ares-package`, `ares-install`, `ares-launch`, `ares-inspect`, `ares-setup-device`, `ares-device`) and the webOSTV.js / webOSTVjs-dev libraries.

**Layout.** `packages/js/webos/src/`: `platform/webos-services.ts`, `engine/webos-native.ts`, `drm/webos-legacy-drm.ts`, `keys/webos-keys.ts`; sample `samples/webos/appinfo.json`.

| Phase | Platform specifics | Pitfalls |
|---|---|---|
| WEBOS-1 | <ul><li>Engines: MSE (WEB engines) and native `<video>` with the webOS `mediaOption` (adaptive-streaming caps, start bitrate) passed in the `<source type>` parameter.</li><li>Device info: `luna://com.webos.service.tv.systemproperty` `getSystemInfo` (`modelName`, `firmwareVersion`, `UHD`, `sdkVersion`). Network: `webOSDev.connection.getStatus`.</li><li>`appinfo.json` sets `"disableBackHistoryAPI": true` so the app receives Back (461).</li><li>Handles the `webOSRelaunch` and `visibilitychange` events.</li></ul> | Chromium 38 has no `fetch` (XHR fallback in the legacy build) and no `requestVideoFrameCallback`; the media pipeline is released when the app goes to the background |
| WEBOS-2 | EME PlayReady/Widevine on current models. Legacy `luna://com.webos.service.drm` (`load`, `sendDrmMessage`, `getRightsError`, `unload`) with `mediaOption` DRM fields on webOS 3.x PlayReady. Per-model `cenc`/`cbcs` table; PlayReady-first preference. | Legacy DRM messages are asynchronous Luna calls with their own error codes → mapped to 4xxx |
| WEBOS-3 | HTML overlays; no `system` scope | — |
| WEBOS-4 | Analytics as on WEB. LGUDID via `luna://com.webos.service.sm` `deviceid/getIDs` (`{"idType":["LGUDID"]}`), only after consent. | Consent prompt flows differ by firmware |
| WEBOS-5 | <ul><li>Keys per §S14.5; channel keys are not delivered to apps.</li><li>The magic-remote pointer (`cursorStateChange`) switches the focus style between pointer and D-pad.</li><li>Caption settings come from a Luna service (pinned here).</li><li>Audio Guidance reads ARIA.</li></ul> | Pointer and focus modes conflict |
| WEBOS-6 | Single-decoder ads; OM SDK for Web Video | — |
| WEBOS-7 | Profiles inside the app. LG hospitality (Pro:Centric) behaviour is documented. | — |
| WEBOS-8 | Zapping preload; low latency; no offline | — |
| WEBOS-9 | LG Seller Lounge QA and LG's compatibility tests. Firmware upgraded through LG's Re:New programme (2022+ models) is tested too. | Upgraded firmware changes the Chromium version on the same hardware |

## TVWEB — other web-based TV runtimes (TypeScript)

Each profile is a capability table plus a small platform adapter and a sample. A profile enters P1 only after WEB-5, so it reuses the web UI.

| Profile | Runtime | Specifics |
|---|---|---|
| `vidaa` | Hisense VIDAA OS | keys and device ID through the platform API (pinned in TVWEB-1); MSE/EME (PlayReady and Widevine by model) |
| `titan` | Titan OS (Philips, JVC; Chromium 122) | Titan SDK: device info (`Product.deviceID`), accessibility TTS, keys |
| `vizio` | Vizio SmartCast (Chromium) | companion library loaded from `http://localhost:12345/scfs/cl/js/vizio-companion-lib.js`; `VIZIO.getDeviceId`, closed-caption styles and handler, `VIZIO.Chromevox.play` |
| `whale`, `foxxum` | Zeasn Whale OS, Foxxum | 1280×720 canvases; limited MSE; legacy build |
| `hbbtv`, `opapp` | HbbTV 2.0.x; OpApp (ETSI TS 103 606 V1.2.1) | broadcast-related apps, OIPF object factory, MSE where present, DRM through the OIPF DRM agent or EME; HbbTV test suite |
| `cast` | Chromecast / Google TV Cast receiver (CAF) | `cast.framework.CastReceiverContext`; `skipPlayersLoad: true` so OpenPlayer's engine runs; custom namespace `urn:x-cast:dev.openplayer` relays overlays (§S7.15); CAF `PlaybackConfig` license hooks when CAF's own player is used |
| `ps5` | PlayStation (WebMAF) | at most 47 boxes before `mdat`, so emsg-heavy segments fail → MPD `EventStream` preferred; no LL-CMAF |
| `xbox-web` | Xbox WebView2 apps | 1 GB memory; `navigator.gamepadInputEmulation = "keyboard"`; PlayReady via EME |
| `rdk-wpe` | RDK WPE WebKit | EME via OCDM; MSE engine or AAMP UVE engine (`AAMPMediaPlayer`); `system` overlay scope through the Thunder RDKShell JSON-RPC API (as LINUX-3) |
| `kaios` | KaiOS 2.5/3.x | Tier 3; limited MSE; small screens |

TVWEB-1 to TVWEB-9 follow the blueprint per profile. The AC per profile is the WEB vector set minus the capabilities the profile declares missing, each recorded as `skipped` with a reason.

## ANDROID — phones, tablets, Automotive (Kotlin)

**Scope.**
- minSdk 24 (Android 7.0, required by Media3 1.12+); compileSdk and targetSdk always the latest.
- Media3 pinned per release (1.11.x at the start). Kotlin 2.x with Java-friendly overloads.
- Fire OS tablets and Huawei devices are included (WisePlay through `MediaDrm`).

**Layout** (`packages/android/`):
- `core/`: `dev.openplayer.OpenPlayer`, `PlayerImpl`, `config/`, `state/`, `overlay/`, `commands/`, `analytics/` and the rest of the spec logic.
- `engine-media3/`: `Media3Engine`, `OpDataSourceFactory`, `OpDrmCallback`, `OpTrackSelectionFactory` (ABR port), `OpBandwidthMeter`, `MetadataBridge`, `DateRangeParser`.
- `ui/`: `OpenPlayerView`.
- `ui-compose/`, `ima/`, `cast/`, `offline/`, `omid/`.

| Phase | Platform specifics | Pitfalls | Extra AC |
|---|---|---|---|
| ANDROID-1 | **Player construction.** `ExoPlayer.Builder` with `DefaultMediaSourceFactory` and `OpDataSourceFactory`.<ul><li>Transport: OkHttp, or `HttpEngineDataSource` on API 34+.</li><li>Request/response filters and URL tokens via `ResolvingDataSource`.</li><li>CMCD via `setCmcdConfigurationFactory`.</li></ul>**Engine events.** `Player.Listener` and `AnalyticsListener` feed the normalised engine events; `onLoadCompleted` supplies request timings.<br>**Metadata.** `MetadataOutput` delivers `EventMessage` (emsg/EventStream), `Id3Frame` and `SpliceCommand` (TS SCTE-35). HLS `EXT-X-DATERANGE` is read from `HlsMediaPlaylist.tags` (via `currentManifest as HlsManifest`) and parsed by `DateRangeParser`.<br>**Errors.** Mapped from `PlaybackException.errorCode` (§S13.2).<br>**Surface.** Always `SurfaceView`. | Player access on its application looper only; `BEHIND_LIVE_WINDOW`; codec instance limits on low-end devices; R8 consumer rules shipped | Playback vectors on API 24, 30, 35 and latest |
| ANDROID-2 | **Session manager.** `DefaultDrmSessionManager.Builder().setUuidAndExoMediaDrmProvider(uuid, FrameworkMediaDrm.DEFAULT_PROVIDER).setMultiSession(…).setKeyRequestParameters(…)`.<br>**License pipeline.** `OpDrmCallback : MediaDrmCallback` runs §S6.4 (`executeKeyRequest`, `executeProvisionRequest`).<br>**Session pool.** `DrmSessionManager.preacquireSession`.<br>**HDCP caps.** `MediaDrm.getConnectedHdcpLevel()` / `getMaxHdcpLevel()`; security level from `getPropertyString("securityLevel")`.<br>**Offline.** `OfflineLicenseHelper`. | Provisioning on first use; `MediaDrmResetException`; L1 needs secure decoders; never use `TextureView` for L1 | Widevine L1 and L3 vectors on lab devices |
| ANDROID-3 | **Overlay host.** `OpOverlayHost : FrameLayout` attached to the Activity decor view (`app` scope).<ul><li>Follows the user across activities through `ActivityLifecycleCallbacks`.</li><li>Kept as the last child through `OnHierarchyChangeListener`.</li><li>Forced messages get their own window, so dialogs cannot cover them.</li></ul>**Rendering.** `StaticLayout` text; `Choreographer` + `translationX` animation.<br>**Tamper checks.** `isAttachedToWindow`, `isShown`, `alpha`, `getGlobalVisibleRect`, last-child position.<br>**Command channel.** OkHttp WebSocket/SSE; WorkManager periodic poll; FCM push, where the host forwards `RemoteMessage` data to `OpenPlayer.commands.onPush(data)`.<br>**Storage.** Persisted commands encrypted (§S16.5).<br>**Android PiP.** Shows the app's own window, so overlays stay visible (scaled). | Dialog windows above the decor view; Compose roots; multi-window | Tamper vectors; overlays visible in Android PiP |
| ANDROID-4 | Room/SQLite queue; flush on `ProcessLifecycleOwner` stop; WorkManager retry; `ApplicationExitInfo` (API 30+) crash and ANR reports; Logcat tag `OpenPlayer`; stats overlay view | Doze defers network → persistent queue | No event loss across 50 process kills |
| ANDROID-5 | **Default UIs.** Views `OpenPlayerView` and a Compose `OpenPlayer()` composable using Media3 `PlayerSurface` (`SURFACE_TYPE_SURFACE_VIEW`).<br>**Captions.** Media3 `SubtitleView` with `CaptionStyleCompat` from §S15.2 and `CaptioningManager`.<br>**Media session.** Media3 `MediaSession` + `MediaSessionService` (notification, background audio, Bluetooth controls).<br>**PiP.** `PictureInPictureParams`, with `setAutoEnterEnabled` on API 31+.<br>**Accessibility and input.** TalkBack actions; `isAudioDescriptionRequested()` (API 33); gestures. | Compose recompositions resizing the surface; foreground-service rules on API 34+ | Accessibility Test Framework clean |
| ANDROID-6 | **Google IMA.** `media3-exoplayer-ima`: `ImaAdsLoader` for client-side ads, `ImaServerSideAdInsertionMediaSource` for DAI.<br>**Own CSAI.** A second `ExoPlayer` instance.<br>**SGAI.** `HlsInterstitialsAdsLoader`.<br>**Measurement and clicks.** OM SDK for Android (partner build, G0.13); Custom Tabs click-through. | Two decoders unavailable on low-end devices → single-instance fallback | Ad vectors |
| ANDROID-7 | **Capture.** `FLAG_SECURE`; `registerScreenCaptureCallback` (API 34, `DETECT_SCREEN_CAPTURE`); `addScreenRecordingCallback` (API 35, `DETECT_SCREEN_RECORDING`).<br>**Attestation.** Play Integrity Standard API (`StandardIntegrityManager`), including `appAccessRiskVerdict`.<br>**Storage.** Keystore-backed (§S16.5).<br>**Kids mode.** Play Age Signals API supplies the age bracket. | Play Integrity quota and latency → prepare tokens early | Compliance vectors |
| ANDROID-8 | **Offline.** `DownloadManager`, `DownloadService`, `DownloadHelper`, `SimpleCache` with `NoOpCacheEvictor`, `WorkManagerScheduler`; license renewal.<br>**Low latency.** `MediaItem.LiveConfiguration` (target offset, min/max speed) from `streaming.lowLatency`. | Storage permissions; Doze during downloads | Offline vectors incl. license expiry |
| ANDROID-9 | **Device lab.** 2 GB low-end, mid-range, flagship, Fire tablet and Huawei devices; Android Automotive (audio only while driving).<br>**Release checks.** No native code (so 16 KB page sizes are not an issue); R8 shrink test.<br>**Publishing.** Maven Central through the Central Portal. | — | Budgets met |

**ANDROID-1 details** (normative for the ANDROID track): `:engine-media3` (engine id `media3`, preference 50 for DASH, HLS, progressive and local URIs) loads through OkHttp with one connection pool and a client per request type, so `streaming.retry.timeoutMs` applies per type; `streaming.retry` (network errors, 408, 429, 5xx; `Retry-After` ≤ 30 s) runs through a `LoadErrorHandlingPolicy`, and the player's request filter through `ResolvingDataSource` on the player thread. A DataSource cannot tell init segments from media segments, so both report `requestType: segment`. Variant switches report `startup`, `abr`, `manual` or `constraint` (the first switch after new caps exclude the playing variant). Apps with minSdk 24 enable core-library desugaring, because `:core` uses `java.time`. The harness logic is shared by the JVM and Android agents in `:conformance-harness`; Robolectric unit tests run on the SDK 34 sandbox while the toolchain is JDK 17. Until a load has measured 2 s of transfers or 512 KiB, the bandwidth estimate is `streaming.abr.startBitrateKbps` (Media3's own thresholds); `capToViewport` caps by the view size times the device pixel ratio and is applied at load, on hot ABR changes and on resize; a video track is `active` only for the variant being played (Media3 marks every track of an adaptive selection as selected). OkHttp timeouts that Media3 reports as connection failures (2001 with a socket timeout as the cause) are reclassified as 2002 → `1003`. Not yet applied through Media3: buffer goals, `minSwitchIntervalSec` and `safetyFactor`. The Android agent runs with `conformance/scripts/e2e-android.mjs` (`task android:e2e:android`); real-time vectors need a device or an emulator with hardware rendering (`-gpu host`) on a quiet host, since a software-rendered emulator plays slower than real time. Pinned: AGP 9.5.3, Media3 1.11.2, OkHttp 4.12.0, compileSdk and targetSdk 36, minSdk 24.

## ANDROIDTV — Android TV, Google TV, Fire TV, operator STBs (Kotlin)

**Scope.**
- Android TV 7.0+ (API 24); Google TV; Fire OS 7 (API 28) and Fire OS 8 (API 30).
- Operator STBs on Android TV Operator Tier.
- Native plugins must ship 64-bit builds; Google TV and Android TV require them from 1 Aug 2026.

**Layout** (`packages/android/`):
- `tv/`: `TvPlayerDefaults`, `FrameRateManager`, `HdrManager`, `TunnelingPolicy`.
- `ui-tv/`: Compose for TV (`androidx.tv:tv-material` 1.1.0, `tv-foundation`).
- `tif/`: `OpTvInputService`.
- `system-overlay/`: `SystemOverlayHost`.
- `multicast/`: `UdpTsDataSource`, `RtpDataSource`, `MulticastManager`, `SectionTap`.
- `cas-bridge/`: `MediaCasBridge`.

| Phase | Platform specifics | Pitfalls |
|---|---|---|
| ANDROIDTV-1 | **TV defaults.** Smaller buffers; `maxHeight` taken from the display mode.<br>**Frame-rate matching.** Media3 `setVideoChangeFrameRateStrategy` → `Surface.setFrameRate`, honouring `DisplayManager.getMatchContentFrameRateUserPreference()`.<br>**Resolution switching.** `preferredDisplayModeId`.<br>**HDR.** `Display.getHdrCapabilities()`; `Display.Mode.getSupportedHdrTypes()` and `DisplayManager.getHdrConversionMode()` on API 34+.<br>**Tunnelled playback.** `setTunnelingEnabled`, opt-in per compat table.<br>**Audio passthrough.** `AudioCapabilities` for E-AC-3, AC-4, Atmos. | Frame-rate switching blanks HDMI for 1–3 s (excluded from startup time and logged separately); tunnelling breaks frame-accurate callbacks on some SoCs; 1–1.5 GB RAM devices |
| ANDROIDTV-2 | Everything in ANDROID-2, plus:<ul><li>PlayReady where the OEM ships it (Fire TV: the secure path covers video only, so audio uses a separate key).</li><li>HDCP via `MediaDrm`.</li><li>Operator STBs: CAS bridge over `android.media.MediaCas` + `MediaDescrambler` (API 26+), or the Tuner framework `android.media.tv.tuner` (API 30+) with a vendor plugin.</li></ul> | Vendor CAS SDKs are proprietary → plugin boundary only |
| ANDROIDTV-3 | **`app` scope.** As ANDROID.<br>**`system` scope.** `WindowManager` with:<ul><li>`TYPE_APPLICATION_OVERLAY`, which needs `SYSTEM_ALERT_WINDOW` and is often not grantable on TV, or</li><li>for privileged operator builds, `setSystemApplicationOverlay(true)` with `SYSTEM_APPLICATION_OVERLAY` (API 31+).</li></ul>The overlay window is non-focusable and non-touchable, except for forced messages.<br>**TIF.** `TvInputService.Session.onCreateOverlayView()` + `setOverlayViewEnabled(true)`; this overlay shows only over `TvView`. | Some launchers and system UI draw above application overlays → recorded per device in the compat tables |
| ANDROIDTV-4 | Analytics as ANDROID; zapping and return-path analytics; thermal state via `PowerManager.getCurrentThermalStatus()` | — |
| ANDROIDTV-5 | **UI.** Compose for TV (focus restoration, `FocusRequester`); D-pad scrubbing with acceleration.<br>**Launcher.** `LEANBACK_LAUNCHER` category, 320×180 banner, `touchscreen required=false`.<br>**Keys.** Media keys through `MediaSession`; other keys through `onKeyDown`.<br>**Watch Next.** Row published via `androidx.tvprovider`.<br>**Captions and AD.** As ANDROID-5. | Focus loss after overlay windows appear |
| ANDROIDTV-6 | Single-decoder ads on low-end devices; IMA where allowed; QR click-through | — |
| ANDROIDTV-7 | **Closed IPTV build profile.**<ul><li>Restricts the package to `security.allowedHosts`, with no browser intents and `FLAG_SECURE`.</li><li>MAC-based device ID on operator builds.</li><li>Store access is a device-policy matter for the operator.</li></ul>Plus audit mode and the `in-trai-sch3` / `in-trai-sch10` profiles. | Profile guards must fail closed on missing privileges |
| ANDROIDTV-8 | **Multicast.** `MulticastSocket.joinGroup(InetSocketAddress, NetworkInterface)`, `WifiManager.MulticastLock`, Media3 `UdpDataSource` or our `RtpDataSource` (RFC 3550 header strip, reordering), and `TsExtractor` behind a `SectionTap` that extracts private sections.<br>**Operator plugins.** FEC (SMPTE 2022-1), RET (RTCP NACK) and unicast-burst fast channel change.<br>**TIF.** `OpTvInputService` publishes live channels in the system guide; timeshift via `onTimeShift*`. | IGMP snooping on home networks; Wi-Fi multicast loss |
| ANDROIDTV-9 | Google TV app-quality checks; Amazon Appstore Fire TV tests; soak of 10 000 zaps and 24 h playback | — |

## APPLE — iOS, iPadOS, tvOS, macOS, visionOS (Swift)

**Scope.**
- iOS, iPadOS and tvOS 16+; macOS 13+; visionOS 1+.
- Swift 6 with strict concurrency; Xcode 26.x. Swift 6.2 or later on every platform, because OpenPlayerCore's swift-crypto 5.4.0 dependency (Linux, Windows, Android) needs tools version 6.2; the macOS AVFoundation conformance agent is an accessory AppKit app with one window of player views.
- Distributed through SwiftPM (CocoaPods trunk has been read-only since 2 Dec 2026) and as XCFrameworks.

**Layout** (`packages/apple/Sources/`):
- `OpenPlayerCore`: spec logic, no AVFoundation.
- `OpenPlayerAVFoundation`: `AVPlayerEngine`, `FairPlayKeyManager`, `MetadataBridge`, `AccessLogBridge`, `SampleBufferEngine`.
- `OpenPlayerUI`: SwiftUI `OpenPlayerView`, UIKit `OpenPlayerViewController`, AppKit `OpenPlayerNSView`, `OverlayWindow`.
- `OpenPlayerIMA`, `OpenPlayerCast`.

| Phase | Platform specifics | Pitfalls |
|---|---|---|
| APPLE-1 | **Player.** `AVPlayer` + `AVPlayerItem` (`preferredForwardBufferDuration`, `preferredPeakBitRate`, `preferredMaximumResolution`).<br>**Observation.**<ul><li>KVO on `status`, `timeControlStatus`, `reasonForWaitingToPlay`.</li><li>Notifications: new access-log entry, playback stalled, did play to end, failed to play to end, new error-log entry.</li><li>`accessLog()` for bitrate, stalls and dropped frames; `addPeriodicTimeObserver`.</li></ul>**Tracks.** Media-selection groups for audio and text.<br>**Metadata.** `AVPlayerItemMetadataOutput` (ID3, emsg in fMP4) and `AVPlayerItemMetadataCollector` (`EXT-X-DATERANGE` → `AVDateRangeMetadataGroup`).<br>**Formats.** DASH goes to APPLE-8; until then it fails with `2002`.<br>**Network hooks.** None (`networkHooks` false), so CMCD and tokens travel only in URLs. | Item-replacement races; seek tolerance; `.playback` audio-session category; protected content is HLS-only |
| APPLE-2 | **FairPlay.** `AVContentKeySession` (§S6.9), incl. persistable keys (not tvOS downloads).<br>**Output protection.** `isOutputObscuredDueToInsufficientExternalProtection` → downgrade.<br>**HLS AES-128** (not ClearKey, §S6.1): key URIs fetched through the license pipeline via a custom-scheme resource loader. Segments stay HTTPS so AirPlay keeps working. W3C ClearKey on Apple native comes with the APPLE-8 sample-buffer engine. | No FairPlay in the Simulator; renewing key requests; offline key expiry |
| APPLE-3 | **Overlay window.** `OverlayWindow`: `UIWindow(windowScene:)` with `windowLevel = .alert + 1`.<ul><li>Pass-through, except for forced messages.</li><li>One per scene, re-checked on window visibility changes.</li></ul>**Other platforms.** macOS: a child `NSPanel` (`.floating`, ignores mouse events) per player window. tvOS: as iOS. visionOS: a SwiftUI overlay in the window (RealityKit attachments in immersive spaces).<br>**Rendering.** Core Animation layers driven by `CADisplayLink`.<br>**Command channel.** `URLSessionWebSocketTask`; APNs background push triggers a poll.<br>**Unrenderable surfaces (§S7.15).** AirPlay video (`allowsExternalPlayback = false` under `prevent`) and system PiP (disabled while compliance overlays are scheduled). | Multiple scenes on iPadOS; Stage Manager; external displays |
| APPLE-4 | SQLite queue (system `libsqlite3`); background-task flush; `URLSession` background uploads for critical sinks; MetricKit crash and hang diagnostics; `os.Logger` subsystem `dev.openplayer` | Background execution limits |
| APPLE-5 | **Default UI.** SwiftUI and UIKit/AppKit.<br>**System UI mode** (`AVPlayerViewController`; `AVPlayerView` on macOS):<ul><li>non-compliance overlays in `contentOverlayView`, compliance overlays in `OverlayWindow`</li><li>markers via navigation marker groups</li><li>skip buttons via `contextualActions` (tvOS)</li><li>custom transport-bar menus</li></ul>**Platform integrations.**<ul><li>Now Playing (`MPNowPlayingInfoCenter`, `MPRemoteCommandCenter`)</li><li>tvOS focus engine</li><li>captions via `MACaptionAppearance` and `AVTextStyleRule`</li><li>VoiceOver</li><li>`AVRoutePickerView`</li></ul> | System UI limits custom controls |
| APPLE-6 | **IMA.** iOS/tvOS SDK adapter (client-side and DAI).<br>**Own CSAI.** A second `AVPlayer`.<br>**Interstitials.** HLS interstitials played natively (`AVPlayerInterstitialEventMonitor`; `AVPlayerInterstitialEventController` for client-scheduled events; `AVPlayerItemIntegratedTimeline` on OS 18+).<br>**Measurement and clicks.** OM SDK for iOS (partner build); `SFSafariViewController` click-through (QR on tvOS). | Integrated-timeline APIs only on 18+ |
| APPLE-7 | **Attestation.** App Attest (`DCAppAttestService`).<br>**Storage.** Keychain.<br>**Capture detection.** `sceneCaptureState` (`isCaptured` before iOS 17); screenshot notification.<br>**Kids mode.** Declared Age Range API.<br>**Tracking consent.** `ATTrackingManager` is left to the host. | Capture signals are not fully reliable (§S16.6) |
| APPLE-8 | **`SampleBufferEngine` for DASH and LL-DASH.**<ul><li>Renderers: `AVSampleBufferDisplayLayer` (or `AVSampleBufferVideoRenderer`), `AVSampleBufferAudioRenderer`, `AVSampleBufferRenderSynchronizer`.</li><li>A Swift fMP4/CMAF demuxer produces `CMSampleBuffer`s; ABR is the Swift port of `@openplayer/abr`.</li><li>Content: clear and ClearKey only (CommonCrypto decryption).</li></ul>**Offline HLS.** `AVAssetDownloadURLSession` and aggregate download tasks.<br>**LL-HLS.** Through AVPlayer (`configuredTimeOffsetFromLive`). | Audio/video sync and timebase handling; decoder errors surface late |
| APPLE-9 | App Store review of the iOS, tvOS, macOS and visionOS samples; XCFramework notarisation; DocC documentation. Device lab: iPhone SE to Pro, iPad, Apple TV HD and 4K, Intel and Apple-silicon Macs, Vision Pro. | — |

## LINUX — desktop, RDK and Linux operator STBs (C++20)

**Scope.**
- GStreamer ≥ 1.22 (1.28 recommended); glibc and musl; ARMv7, ARMv8, x86-64.
- Yocto kirkstone (4.0 LTS, GCC 11) and scarthgap (5.0 LTS).
- Vendor SDKs whose GCC is older than 10 are Tier 3, or need a toolchain upgrade.
- RDK-V: Thunder/WPEFramework, Westeros, Rialto. Firebolt Lifecycle 1.7.0.

**Layout** (`packages/cpp/`):
- `core/`: spec logic (`op::Player`, `op::ConfigManager`, …).
- `capi/`: `openplayer.h`, `op_player_*`.
- `engines/gstreamer/`: `GstPlaybin3Engine`, `GstAppsrcEngine`, the `opclearkeydec` element, `SectionTap`.
- `engines/aamp/`: `AampEngine` over `PlayerInstanceAAMP`.
- `drm/opencdm/`: `OcdmBridge`.
- `overlay/`: `GlesRenderer` (EGL/GLES2 + FreeType + HarfBuzz + ICU BiDi), `WaylandHost`, `RdkShellHost`, `DrmKmsHost`, `X11Host`.
- `net/`: libcurl. `storage/`: SQLite.
- `thunder-plugin/`: the OpenPlayer Thunder plugin with a JSON-RPC API.
- `meta-openplayer/`: the Yocto layer.

| Phase | Platform specifics | Pitfalls |
|---|---|---|
| LINUX-1 | **`GstPlaybin3Engine`.**<ul><li>`playbin3` with `adaptivedemux2` (`dashdemux2`, `hlsdemux2`).</li><li>HTTP source configured in `source-setup`.</li><li>Bus messages → engine events; `GST_MESSAGE_ERROR` → §S13.2.</li><li>CEA-608/708 extracted from `GstVideoCaptionMeta`.</li></ul>**`GstAppsrcEngine`.** Our manifest, ABR and fetching feed `appsrc` → `decodebin3`, giving full `networkHooks`.<br>**Video sinks.** `westerossink`, `waylandsink` or vendor sinks by registry rank; Rialto client sinks in containerised RDK apps.<br>**C ABI.** JSON payloads. | Hardware video planes need hole punching (RDKShell `setHolePunch`); `appsrc` buffer levels; stream selection via `GST_EVENT_SELECT_STREAMS`; live clock latency |
| LINUX-2 | **OpenCDM.** `opencdm_create_system`, `opencdm_construct_session`, `opencdm_session_update`; decryptor elements chosen by rank. The `drm-preferred-decryption-system-id` `need-context` query is answered from the §S6.3 selection.<br>**ClearKey.** `opclearkeydec` (OpenSSL AES-CTR/CBC).<br>**CAS bridge.** C++ interface plus C ABI for vendor CAS.<br>**Secure video path.** Used where the SoC provides one.<br>**Desktop.** ClearKey only; Widevine and PlayReady → `9002`. | Vendor decryptors with non-standard caps; secure buffers cannot be read by our code |
| LINUX-3 | **Overlay hosts by environment.**<ul><li>RDK (`system` scope): RDKShell `createDisplay` for an overlay display, then `setTopmost` / `moveToFront`, so it stays above every app, the EPG and the launcher. The platform `showWatermark` API is used where present.</li><li>Westeros/Weston: a top-level surface.</li><li>No compositor: a libdrm KMS overlay plane.</li><li>Desktop: X11.</li></ul>**Renderer.** GLES2 with a glyph atlas; images via libpng, libjpeg-turbo, libwebp; SVG via lunasvg; QR via a bundled MIT encoder.<br>**In-band TS.** `SectionTap` reads private sections before `tsdemux`.<br>**Command channel.** libcurl; WebSocket via libwebsockets; MQTT 5 via Eclipse Paho C. | Plane limits on low-end SoCs; GL contexts on vendor drivers; key routing (keys pass through; overlays never take focus) |
| LINUX-4 | SQLite queue; zlib gzip; Crashpad minidumps; journald or stderr logging | Flash wear on STBs → batched writes |
| LINUX-5 | **UIs.** Reference C++ UI on the GLES renderer for STBs (`op_tokens.hpp`); Lightning 3 and Qt/QML through XPF.<br>**Captions.** Own renderer for 608/708, WebVTT and IMSC; DVB subtitles via `dvbsuboverlay` or our decoder; Teletext via a licence-reviewed decoder plugin.<br>**Input.** Keys from evdev or RDKShell. | Font coverage for Indic and CJK scripts on STB images |
| LINUX-6 | **CSAI.** In the same pipeline (single decoder).<br>**SSAI.** Our SCTE-35 parser.<br>**AAMP.** Its ad features when `AampEngine` is used. | Pipeline re-preroll cost |
| LINUX-7 | **Closed IPTV profile.** Allowed hosts, MAC device ID, no browser.<br>**Compliance.** TRAI audit mode; storage via Thunder `SecureStorage` or the TEE. | Guards fail closed |
| LINUX-8 | **Multicast.** `udpsrc` (IGMPv3 SSM where supported); `rtpjitterbuffer` + `rtpmp2tdepay` for RTP; FEC/RET plugins.<br>**Fast zapping.** Pre-joined adjacent groups or unicast burst.<br>**PVR.** Encrypted recordings (AES-CTR with CAS/DRM keys or a TEE device key); timeshift buffer.<br>**AAMP.** `AampEngine` option. | Multicast across VLANs; recording key management |
| LINUX-9 | RDK test suites; `yocto-check-layer`; soak tests on reference STBs; desktop packaging (.deb/.rpm); Conan and vcpkg ports | — |

## WINDOWS — Windows 10/11 and Xbox (C++/WinRT, C#)

**Scope.**
- Windows 10 22H2 and Windows 11 (x64, ARM64).
- WinUI 3 (Windows App SDK) and UWP (native Xbox apps); Win32 through Media Foundation.
- Distributed as NuGet `OpenPlayer.Windows` (CsWinRT projection) plus the C ABI.

**Layout:**
- `packages/cpp/engines/winrt/`: `WinRtEngine` over `MediaPlayer` + `AdaptiveMediaSource`.
- `packages/cpp/engines/mfengine/`: `MfMediaEngine` over `IMFMediaEngine` + the PlayReady CDM.
- `packages/windows/`: C# API and the `OpenPlayerElement` WinUI control.

| Phase | Platform specifics | Pitfalls |
|---|---|---|
| WINDOWS-1 | **`AdaptiveMediaSource`.** `CreateFromUriAsync` (DASH, HLS, MSS).<ul><li>`DownloadRequested` provides request filters, CMCD and URL tokens.</li><li>`DownloadCompleted` / `DownloadFailed` provide request timings.</li><li>`PlaybackBitrateChanged`; `DesiredMaxBitrate` and `InitialBitrate` caps.</li></ul>**Metadata.** `MediaPlaybackItem` timed-metadata tracks (`DataCue` for ID3 and emsg).<br>**Errors and controls.** `MediaFailed` → §S13.2; `SystemMediaTransportControls`.<br>**Win32 hosts.** `IMFMediaEngine`. | Events arrive on worker threads (marshal to the UI thread); HEVC and AV1 depend on Store codec extensions; HDR display modes on Xbox |
| WINDOWS-2 | **PlayReady.** `MediaProtectionManager` + `Windows.Media.Protection.PlayReady`: `ServiceRequested` → `PlayReadyLicenseAcquisitionServiceRequest` (`ChallengeCustomData`, manual challenge → our pipeline → manual response); individualisation; `PlayReadyStatics.CheckSupportedHardware`. HDCP is enforced on every connected monitor.<br>**Win32.** The PlayReady CDM through Media Foundation (`IMFContentDecryptionModuleFactory`).<br>**Widevine.** Not available natively (`9002`).<br>**WMDRM spike.** Establishes what still plays on Windows 10/11 → the `wmdrm` plugin, or `9002` plus the migration guide. | SL3000 needs capable GPUs and drivers; licenses bound to the GPU (`4040`) |
| WINDOWS-3 | **Overlays.** A XAML layer above `MediaPlayerElement`; a separate topmost window for multi-window apps; `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`.<br>**Xbox.** In-app only (no `system` scope). | Airspace between XAML and swap chains |
| WINDOWS-4 | SQLite queue; Background Transfer for critical uploads; Crashpad / Windows Error Reporting | — |
| WINDOWS-5 | **Control.** WinUI control themed by tokens.<br>**Input.** Keyboard and gamepad (`XYFocusKeyboardNavigation`).<br>**Accessibility.** Narrator via UI Automation.<br>**Captions.** Settings from `ClosedCaptionProperties`. | — |
| WINDOWS-6 | CSAI with a second `MediaPlayer`. There is no native OM SDK or IMA on Windows: verification scripts are unsupported and this is documented. | — |
| WINDOWS-7 | **Security.** Capture exclusion; DPAPI storage.<br>**Device ID.** `GetSystemIdForPublisher`. | — |
| WINDOWS-8 | **Offline.** Persistent PlayReady licenses; downloads via `BackgroundDownloader`.<br>**Low latency.** `AdaptiveMediaSource.DesiredLiveOffset`. | — |
| WINDOWS-9 | Microsoft Store certification (WACK); Xbox requirements for media apps; soak tests | — |

## ROKU (BrightScript / SceneGraph)

**Scope.**
- Roku OS versions accepted by Roku certification at each release; the minimum is pinned in ROKU-1.
- Source in BrighterScript, compiled to BrightScript.
- Distributed through ropm and as a zip. No remote component libraries (no remote code).

**Layout** (`packages/roku/src/components/`): `OpenPlayer.xml/.bs` (a Group wrapping a `Video` node), `OpenPlayerTask.bs` (networking, analytics, commands), `OverlayLayer.xml/.bs`, `Config.bs`, `Analytics.bs`, `Ads.bs`, `Ui/`.

| Phase | Platform specifics | Pitfalls |
|---|---|---|
| ROKU-1 | **Video node.** `ContentNode` fields: `url`, `streamFormat` (`dash`/`hls`/`smooth`/`mp4`), `httpHeaders`, `drmParams`.<br>**Observers.**<ul><li>Playback: `state`, `position`, `duration`, `bufferingStatus`.</li><li>Segments: `streamingSegment`, `downloadedSegment`.</li><li>Errors: `errorCode`, `errorMsg`, `errorInfo`.</li><li>Metadata: `timedMetaData`, selected via `timedMetaDataSelectionKeys`.</li><li>Tracks: audio and subtitle tracks.</li></ul>**ABR caps.** Content bandwidth limits and decode-resolution fields (exact names pinned here).<br>**Device info.** `roDeviceInfo`: `GetModel`, `GetOSVersion`, `GetDisplayProperties`, `CanDecodeVideo`, `GetDrmInfoEx`, `GetChannelClientId`. | Render-thread rendezvous cost; all networking in Task nodes; `roUrlTransfer` needs `SetCertificatesFile("common:/certs/ca-bundle.crt")` |
| ROKU-2 | **DRM.** `drmParams` (`keySystem` Widevine/PlayReady, `licenseServerURL`, `serializationURL`, `licenseRenewURL`); manifest flag `requires_widevine_drm=1`.<br>**Limits.**<ul><li>Only headers and URL tokens can be customised. Vendor presets that need body templating are unsupported (`9003`).</li><li>Key status is not exposed (`keyStatusEvents` false).</li></ul> | Limited DRM diagnostics |
| ROKU-3 | **Overlays.** SceneGraph `Label`, `Rectangle` and `Poster` nodes, with tickers driven by `Vector2DFieldInterpolator`, in an `OverlayLayer` appended last to the Scene (`app` scope); no `system` scope.<br>**Randomness.** Derived from `roDeviceInfo.GetRandomUUID()`.<br>**In-band events.** ID3 and DATERANGE through `timedMetaData`; DASH events where the OS exposes them, otherwise out-of-band only (`9003`).<br>**Tamper checks.** Node presence, `visible` and `opacity`. | Text measurement cost; animation frame rate on low-end models |
| ROKU-4 | **Batching.** In a Task node (`AsyncPostFromString`).<br>**Persistence.** Critical events only, in the registry (16 KB per channel).<br>**Compression.** None (uncompressed JSON). | Registry size; string-concatenation cost |
| ROKU-5 | **UI.** Custom SceneGraph controls themed by tokens (`OpTokens.brs`).<br>**Thumbnails.** BIF (`HDBifUrl`/`FHDBifUrl`) or DASH/HLS image tracks.<br>**Captions.** Native rendering (`globalCaptionMode`, system styles).<br>**Speech.** Audio Guide / TTS API (pinned here).<br>**Launch and certification hooks.** Deep linking (`roInput` and launch parameters); `signalBeacon("AppLaunchComplete")`. | Certification requires deep linking and the launch beacon |
| ROKU-6 | **Ads go through RAF, which Roku requires for video ads.** `Roku_Ads()`: `setAdUrl`, `getAds`, `showAds`; `setTrackingCallback` → `ad:*` events. SSAI through RAF's SSAI adapters (Google DAI, MediaTailor, Yospace). | RAF owns ad UI and beacons |
| ROKU-7 | **Parental controls.** An app-level PIN UI (the Roku system PIN is separate).<br>**IDs.** `GetChannelClientId`; RIDA only for ads, honouring `IsRIDADisabled()`. | — |
| ROKU-8 | **Live and zapping.** Low latency where Roku OS supports it (verified per version); zapping with a second preloaded `Video` node where memory allows.<br>**Offline.** None. | Two Video nodes on low-memory models |
| ROKU-9 | **Certification:** launch time; deep linking; memory ≤ 75 % of the `roAppMemoryMonitor` limit (Roku OS 15.2+); RAF compliance; static analysis | — |

## HARMONY — HarmonyOS NEXT (ArkTS)

**Scope.**
- HarmonyOS NEXT, API 12+ (HarmonyOS 5.x/6.x): phones, tablets, 2-in-1s, and TVs where available.
- ArkTS / ArkUI; distributed as the ohpm HAR `@openplayer/harmony`.
- An optional NAPI module wraps `libopenplayer` for multicast and STB use.

**Layout** (`packages/harmony/src/main/ets/`): `OpenPlayer.ets`, `engine/AvPlayerEngine.ets`, `drm/DrmKitBridge.ets`, `overlay/OverlayHost.ets`, `ui/OpenPlayerComponent.ets`, `platform/HarmonyServices.ets`.

| Phase | Platform specifics | Pitfalls |
|---|---|---|
| HARMONY-1 | **Player.** `media.createAVPlayer()`, rendering to a `surfaceId` from an `XComponent` (surface type). Sources: `url`, `fdSrc` or `dataSrc`.<br>**Events.** `stateChange`, `timeUpdate`, `bufferingUpdate`, `seekDone`, `availableBitrates`, `bitrateDone`, `trackChange`, `subtitleUpdate`, `error` (`BusinessError.code` → §S13.2, table pinned here).<br>**Controls.** `setBitrate`, `selectTrack`, `getTrackDescription`, `addSubtitleFromUrl`.<br>**Device ID.** `deviceInfo.ODID` (pinned here). | XComponent surfaces are recreated on page transitions; calls in the wrong state throw |
| HARMONY-2 | **DRM Kit.** `drm.createMediaKeySystem('com.wiseplay.drm')` → `createMediaKeySession(level)` → `generateMediaKeyRequest` / `processMediaKeyResponse`.<br>**Decryption wiring.** On `AVPlayer.on('mediaKeySystemInfoUpdate')`, call `setDecryptionConfig(session, secureVideoPath)`.<br>**ClearKey.** `com.clearplay.drm`.<br>**Other.** Offline keys; security levels mapped per §S6.3 (names pinned here). | Secure video path availability per device |
| HARMONY-3 | **Overlays.**<ul><li>`app` scope: a sub-window (`windowStage.createSubWindow('op-overlay')`, not touchable, full-screen layout, kept above the main window), or a root `Stack` overlay in single-page apps.</li><li>Rendering: ArkUI `Text`, `Image` and `Canvas` with `animateTo`.</li></ul>**Capture protection.** `window.setWindowPrivacyMode(true)` (permission `ohos.permission.PRIVACY_WINDOW`). | Sub-window focus and z-order across pages |
| HARMONY-4 | RDB or preferences queue; `http` module; `hiAppEvent` crash events; `hilog` | — |
| HARMONY-5 | **Component.** ArkUI component themed by tokens (`resources/base/element`).<br>**Captions.** `accessibility.getCaptionsManager()` (`enabled`, `style`, style-change event; pinned here).<br>**Accessibility.** `accessibilityText`.<br>**System media controls.** AVSession. | — |
| HARMONY-6 | CSAI with a second AVPlayer. Ad SDKs are left to the host. No IMA or OM SDK (documented). | — |
| HARMONY-7 | HUKS storage; ODID; privacy window; kids mode from the host | — |
| HARMONY-8 | Offline downloads (`@ohos.request`) with DRM Kit offline licenses; live latency control | — |
| HARMONY-9 | AppGallery review of the sample. Device lab: phone, tablet, 2-in-1. | — |

## XPF — framework bindings

| Package | Approach | Notes |
|---|---|---|
| `@openplayer/react`, `/vue`, `/angular`, `/svelte` | Thin components plus hooks/composables (`usePlayer`, `usePlayerState`, `useOverlay`) around `@openplayer/web` | SSR-safe: no DOM access during server rendering |
| `@openplayer/react-native` | New Architecture: a Fabric native component (`OpenPlayerView`) plus a TurboModule over the Android and Apple packages; the JS API mirrors §S2 | Overlays render natively above the React Native view, so JS layout cannot cover them. **Vega OS build:** JS-only, using `@amazon-devices/react-native-w3cmedia` (MSE/EME) with `@openplayer/core` and the MSE engine; DRM manifest entries `com.amazon.drm.key` and `com.amazon.drm.crypto`; Vega tooling runs on macOS and Linux. |
| `openplayer_flutter` | Platform views (`AndroidView` with hybrid composition, `UiKitView`) host the native player views; Pigeon-generated channels; web via `HtmlElementView` | Secure surfaces and overlays stay native |
| `openplayer-kmp` | Kotlin Multiplatform `expect`/`actual` facade over the Android and Apple packages; Compose Multiplatform wrapper | — |
| `OpenPlayer.Maui` | .NET MAUI handlers over the Android and Apple bindings and `OpenPlayer.Windows` | — |
| `@openplayer/capacitor` | Capacitor plugin: native players on Android and iOS, the web package on web | — |
| `@openplayer/electron` | The web package inside Electron | Widevine only with castLabs ECS (VMP-signed builds; no Linux VMP). Tauri uses the system webview's DRM: WebView2 (PlayReady, Widevine), WKWebView (FairPlay), WebKitGTK (ClearKey). |
| `com.openplayer.unity` | C ABI plus the native packages. Video goes to a texture: Android `SurfaceTexture` (OES), Apple `CVPixelBuffer` → Metal, D3D11 shared texture. Compliance overlays come from the native overlay host above the Unity view. | Protected video cannot be sampled into textures on most platforms → clear content only, or a native view |
| Unreal plugin | `IMediaPlayer` implementation over the C ABI | as Unity |
| `@openplayer/lightning` | Lightning 3 component for RDK apps using the AAMP UVE engine or the MSE engine in WPE | — |
| Qt/QML | `OpenPlayer` QML item over `libopenplayer` | — |

XPF-1 to XPF-9 follow the blueprint for each binding:
- P1: API and event mapping.
- P2: DRM pass-through, with token providers bridged into the framework.
- P3: native overlay hosts. Compliance overlays are never drawn by the framework.
- P4: analytics pass-through plus framework UI events.
- P5: framework-native UI components built from tokens.
- P6–P8: ads, compliance, offline and live pass-through.
- P9: sample apps and store builds.

**AC:** each binding's sample passes the `xpf-core` vector subset through the native conformance agent.

---

# Part VI — Delivery

## VI.1 Schedule (start January 2027)

| Months | Milestone | Content |
|---|---|---|
| M1–M2 | G0 | foundation |
| M2–M6 | G1, spec 1.0-beta | WEB P1–P3 (reference); ANDROID P1; APPLE P1; BE-1, BE-3, BE-7 |
| M6–M12 | G2 | Tier-1 P1–P5 (TIZEN, WEBOS, ANDROID, ANDROIDTV, APPLE, LINUX); WEB P4–P6; BE-2, BE-4, BE-5, BE-6, BE-8; operator pilot in staging |
| M12–M18 | G3, G4 | Tier-1 P6–P9; Tier-2 P1–P5 (WINDOWS, ROKU, HARMONY, TVWEB profiles; XPF React, React Native, Flutter); certifications; compliance dry-runs |
| **M18 (Jul 2028)** | **1.0 GA (Tier 1)** | G5 criteria met |
| M18–M24 | Tier-2 completion | Tier-2 P6–P9; remaining XPF bindings |
| **M24 (Jan 2029)** | **Tier-2 GA and first LTS** | — |

```mermaid
gantt
  title OpenPlayer roadmap
  dateFormat YYYY-MM-DD
  axisFormat %Y-%m
  section Global
  G0 Foundation                   :g0, 2027-01-04, 60d
  G1 Spec beta and WEB reference  :g1, after g0, 120d
  G2 Tier-1 fan-out               :g2, after g1, 180d
  G3 Tier-1 completion            :g3, after g2, 180d
  G4 Compliance and certification :g4, 2028-01-03, 240d
  1.0 GA                          :milestone, m1, 2028-07-03, 0d
  Tier-2 completion               :t2, 2028-07-03, 180d
  First LTS                       :milestone, m2, 2029-01-08, 0d
  section Backend
  BE-1 BE-3 BE-7                  :be1, 2027-03-01, 120d
  BE-2 BE-4 BE-5 BE-6 BE-8        :be2, 2027-07-01, 180d
  BE-9                            :be9, 2028-01-03, 180d
```

## VI.2 Team (≈ 30 people)

| Area | People | Notes |
|---|---|---|
| Architecture, spec, conformance | 3 | lead architect, spec editor, conformance lead |
| Web and TV web (WEB, TIZEN, WEBOS, TVWEB) | 5 | 2 of them on the MSE engine |
| Android and Android TV | 4 | |
| Apple | 3 | |
| C++ (LINUX, WINDOWS, RDK) | 3 | |
| Roku and HarmonyOS | 2 | |
| Framework bindings (XPF) | 2 | |
| Backend and admin console | 3 | |
| QA and device-lab automation | 2 | |
| Security and compliance | 1 | plus external counsel per jurisdiction |
| Docs/DevRel and design | 2 | |
| **Total** | **30** | the project manager role is held by the lead architect until 1.0 |

## VI.3 QA and device lab

**Device matrix (at least one device per row; Tier-1 rows block releases).**
- **Smart TVs:**
  - Samsung Tizen: every model year 2017–2026, FHD and UHD
  - LG webOS: every year 2016–2026
  - Vizio, Hisense VIDAA and Titan OS sets
  - a Roku TV
- **Android TV and Google TV:**
  - Google TV Streamer
  - Chromecast with Google TV (HD and 4K)
  - NVIDIA Shield
  - a 1 GB RAM Android TV
  - Fire TV Stick (Lite, 4K Max) and Fire TV Cube
  - an Android TV Operator Tier reference STB
- **Other STBs:** RDK-V reference STBs from partner SoC vendors.
- **Apple:**
  - iPhone (SE and a current model) and iPad
  - Apple TV HD and 4K
  - Intel and Apple-silicon Macs
  - Apple Vision Pro
- **Android and HarmonyOS mobile:**
  - Android phones (2 GB low-end, mid-range, flagship)
  - a Huawei phone with WisePlay
  - a HarmonyOS phone and tablet
- **Windows:** PCs with Intel, AMD and NVIDIA GPUs (PlayReady SL3000), an HDR monitor and a monitor without HDCP.
- **Consoles:** Xbox Series S; PS5.
- **Roku players:** Express, Streaming Stick 4K, Ultra.
- **Test equipment:** HDMI signal analysers for HDCP and HDR checks.

**Automation:**
- Suitest for TVs and STBs (remote control, screenshots, element inspection)
- Appium for Android and iOS
- Roku's automation (ECP / WebDriver)
- Playwright for browsers
- IR blasters and network-controlled power for STBs
- the lab router running `op-netem`

Tier 1 runs nightly and Tier 2 weekly.

**Flake policy:** an intermittently failing vector is quarantined within 24 h with an issue filed, and fixed within 2 weeks.

**Manual testing:**
- exploratory test charters per release
- accessibility sessions with screen-reader users (paid testers)
- compliance audit rehearsals with an operator

## VI.4 CI/CD

| Trigger | Jobs |
|---|---|
| Pull request | <ul><li>Lint, unit tests, schema and code-generation checks</li><li>Builds of the affected packages (Turborepo, Gradle, SwiftPM and CMake caches)</li><li>Conformance on browsers (Playwright: Chromium, Firefox, WebKit), Android emulators (API 24, 30, 35, latest), iOS/tvOS Simulators and headless Linux GStreamer</li><li>ABR decision vectors; bundle size</li><li>Licence scan; CodeQL</li></ul> |
| Nightly | Tier-1 device-lab conformance, trace replay, fuzzing (OSS-Fuzz and ClusterFuzzLite), performance budgets, dependency audit |
| Weekly | Tier-2 lab run, 24 h soak tests, Mahimahi end-to-end runs, accessibility audits |
| Release | <ul><li>Signed builds, SBOMs, provenance attestations</li><li>Publication to npm, Maven Central, SwiftPM tags with XCFrameworks, NuGet, ohpm, ropm, Conan, vcpkg and the Yocto layer</li><li>Versioned docs site</li><li>Sample apps to stores (manual approval)</li></ul> |

Runners:
- GitHub-hosted Linux, Windows and macOS runners
- self-hosted Apple-silicon Macs (Xcode, Simulators)
- large Linux runners for Yocto with an sstate cache
- lab runners on premises

## VI.5 Release management

- Channels:
  - `nightly`: npm `next` dist-tag and Maven snapshots
  - `beta`: every train, two weeks before stable
  - `stable`
  - `lts`
- A release train every 6 weeks (§S20).
- Release checklist with a go/no-go decision by the TSC.
- Hotfixes branch from the release tag and are merged forward.

## VI.6 Governance

- **Structure:**
  - a Technical Steering Committee of 5–7 maintainers
  - area maintainers through CODEOWNERS
  - an RFC for every spec change (`rfcs/NNNN-title.md`, 14-day comment period, TSC decision recorded); spec changes land together with their vectors
- **Contribution terms:** DCO sign-off, Contributor Covenant 2.1 and a neutral trademark policy. The project aims to move to a neutral foundation after 1.0.
- **AI-assisted contributions** are allowed, under these rules:
  - The PR template asks contributors to disclose substantial AI assistance.
  - The human contributor certifies the DCO for the whole change, covering licence provenance and the absence of copied incompatible code.
  - AI-generated tests and golden files are reviewed against the spec, and are never regenerated just to make a failing test pass.
  - Maintainers may ask for smaller PRs or a design note.
  - DRM, overlay/compliance and parser changes need two human reviewers.
- **Sustainability:** sponsors, paid-support partners and a list of certified integrators.

## VI.7 Risks

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| DRM access: Widevine and FairPlay need agreements, and Google's hosted Widevine service closes on 13 Apr 2027 | high / high | multi-DRM vendor partners for lab testing; ClearKey for open CI; no dependency on Google-hosted services |
| Regulations change (TRAI amendments, audit manuals, Korea/Japan/China updates) | high / medium | versioned profiles, G4 re-checks, counsel per jurisdiction, profile vectors in CI |
| TV fragmentation and yearly firmware changes | high / medium | compat tables (§S19.6), a device per model year, Suitest automation |
| Overlays cannot be drawn on some surfaces (iPhone native fullscreen, system PiP, AirPlay, Cast) | medium / high for compliance | §S7.15 policy; OpenPlayer Cast receiver |
| Apple limits (no DASH or FairPlay outside HLS) | medium / medium | HLS for protected content; APPLE-8 for clear DASH; G6 spike |
| Scope versus team size (12 tracks) | high / high | tiering; spec-first reuse; XPF on top of native packages; phased GA |
| Name or trademark conflict (OpenPlayerJS) | medium / low | G0.2 before the first publish |
| Licence contamination (GPL) | low / high | licence scanning in CI; ADR 010; Mahimahi used only as an external tool |
| Parser vulnerabilities | medium / high | fuzzing, bounds-checked readers, security reviews |
| The client's source is public, so attackers can study it | certain / medium | server-side enforcement (principle 3); signed commands; covert-mark keys kept server-side |
| Codec patents | low / medium | platform decoders only; no bundled codecs |
| Store-policy changes (remote code, tracking) | medium / medium | no remote code; host-supplied identifiers |
| Maintainer burnout and funding | medium / high | governance, sponsors, a paid-support ecosystem |

---

# Part VII — Research appendix

## R1. Fifteen research results that shape the design

Several rows combine closely related papers. DOIs are listed where known; G0.3 adds the full bibliography to `docs/references.bib`.

| # | Work | Venue | Key result | What OpenPlayer does with it |
|---|---|---|---|---|
| 1 | **BOLA** — Spiteri, Urgaonkar, Sitaraman; **DYNAMIC** — Spiteri, Sitaraman, Sparacio, "From Theory to Practice: Improving Bitrate Adaptation in the DASH Reference Player" | IEEE INFOCOM 2016 (10.1109/INFOCOM.2016.7524428); ACM MMSys 2018 (10.1145/3204949.3204953) | Lyapunov-based buffer control is near-optimal; in practice a hybrid that uses throughput at startup and BOLA in steady state wins (the dash.js default) | `dynamic` is the default ABR (§S5.1) |
| 2 | **BBA** — Huang, Johari, McKeown, Trunnell, Watson | ACM SIGCOMM 2014 (10.1145/2619239.2626296) | At Netflix scale, buffer-based selection cut rebuffering by 10–20 % at similar quality; capacity estimation is needed only at startup | `bba` safe mode; CI baseline (§S19.7) |
| 3 | **MPC** — Yin, Jindal, Sekar, Sinopoli | ACM SIGCOMM 2015 (10.1145/2785956.2787486) | Model-predictive control with robust throughput prediction; defines the linear QoE objective (bitrate − rebuffering − switching) | `qoe_lin` metric; `robust-mpc` plugin |
| 4 | **Puffer / Fugu** — Yan et al., "Learning in situ: a randomized experiment in video streaming" | USENIX NSDI 2020 | In a large randomized trial, results from simulation and emulation did not carry over to real users; a transmission-time predictor learned in situ helped | ABR defaults change only after randomized trials (`experiments`, §S5.1 rule 6) |
| 5 | **SODA** — Chen et al. | ACM SIGCOMM 2024 | ABR with provable smoothness guarantees: far fewer quality switches in production-scale evaluation without hurting bitrate or rebuffering | `soda` plugin for TV and sport |
| 6 | **LoL+** (Bentaleb et al.); **L2A-LL** (Karagkioules et al.) | IEEE Trans. Multimedia 2022; ACM MMSys 2020 | Low-latency streaming needs throughput estimates that exclude idle gaps between chunks, plus latency-aware ABR and playback-rate control | `l2a`/`lolp`; chunk-aware estimator; catch-up rate (§S5.1 rules 1 and 5) |
| 7 | **CausalSim** — Alomar et al. | USENIX NSDI 2023 | Trace-driven simulation is biased, because traces depend on the algorithm that produced them; causal inference removes the bias | simulator results are regression signals only (§S19.7) |
| 8 | **Krishnan & Sitaraman**, "Video Stream Quality Impacts Viewer Behavior" | ACM IMC 2012 (10.1145/2398776.2398799) | Quasi-experiments on 23 M views: beyond 2 s, each extra second of startup delay raises abandonment by about 5.8 %; rebuffering equal to 1 % of the duration cuts viewing by about 5 % | startup targets (§2); alert defaults (§S10.4) |
| 9 | **Dobrian et al.**, "Understanding the Impact of Video Quality on User Engagement" | ACM SIGCOMM 2011 (10.1145/2018436.2018478) | Buffering ratio affects engagement most across content types; a 1 % rise in buffering ratio cost more than 3 minutes of viewing of a 90-minute live event | rebuffer ratio as a primary KPI; live and VOD alert separately |
| 10 | **ITU-T P.1203 / P.1204** — Raake et al. | QoMEX 2017 (10.1109/QoMEX.2017.7965631); IEEE Access 2020 | Standardised bitstream-based QoE models for adaptive streaming; mode 0 needs only metadata | client logs mode-0 inputs; optional licensed server plugin; OP-QoE calibration (§S10.4) |
| 11 | **Krishnan & Sitaraman**, "Understanding the Effectiveness of Video Ads" | ACM IMC 2013 (10.1145/2504730.2504748) | Completion rates by position: mid-roll ≈ 97 %, pre-roll ≈ 74 %, post-roll ≈ 45 %; completion rises with content length | ad analytics by position; scheduling defaults; pause-ad inventory |
| 12 | **Tardos codes** (J. ACM 2008, 10.1145/1346330.1346335); **Boneh–Shaw** (IEEE Trans. IT 1998, 10.1109/18.705568); **Fiat–Tassa** dynamic traitor tracing; **ETSI TS 104 002** | — | Collusion-secure codes need length growing with the square of the number of colluders; dynamic tracing adapts to a live pirate feed | A/B watermark capacity planning; dynamic tracing for live sport (§S6.11) |
| 13 | **Subset difference** — Naor, Naor, Lotspiech, "Revocation and Tracing Schemes for Stateless Receivers" | CRYPTO 2001 (10.1007/3-540-44647-8_3) | Stateless broadcast revocation with headers that grow linearly in the number of revoked devices (the basis of AACS) | key-hierarchy guidance for group and EMM-style revocation (BE-6, CAS bridges); device revocation lists |
| 14 | **WideLeak** — Patat, Sabt, Fouque (with their other Widevine security papers) | IEEE/IFIP DSN 2022 | Many OTT apps accept L3 for HD, ship clear audio or reuse keys; key extraction from outdated L3 CDMs is practical | hardware caps (§S6.5); encrypted audio by default (§S6.9); separate keys per track; minimum-CDM policy (BE-6) |
| 15 | **RAPPOR** — Erlingsson, Pihur, Korolova (CCS 2014, 10.1145/2660267.2660348); Ding, Kulkarni, Yekhanin (NeurIPS 2017); **Prio** — Corrigan-Gibbs, Boneh (NSDI 2017) | — | Local differential privacy works at scale, including repeated telemetry collection; split aggregation gives robust private sums | `analytics.privacyMode: aggregate` (§S17.6) |

**Runners-up:**
- **Pensieve** (Mao et al., SIGCOMM 2017): learned ABR → the plugin interface only.
- **Oboe** (Akhtar et al., SIGCOMM 2018): auto-tuning ABR parameters per network state → future `dynamic` tuning.
- **Sammy** (SIGCOMM 2023): pacing for smoother traffic.
- **LingXi**: user-specific ABR objectives.
- **CMCD initial findings** (Bentaleb et al., NOSSDAV 2021).
- **Dekel et al.**, "On the Effectiveness of Visible Watermarks" (CVPR 2017): consistent visible marks can be removed automatically, while randomised position and appearance resist removal → random fingerprint layout and style (§S7.8).
- **Random pre-warping against collusion** (Celik et al.).
- **GreenABR** (energy-aware ABR, MMSys 2022) → `eco` mode and analytics #15.

**Datasets and tools**

| Item | Licence / terms | Use |
|---|---|---|
| Puffer data (Stanford) | public research data | trace corpus, distribution checks |
| FCC Measuring Broadband America | public | fixed-line traces |
| HSDPA traces, Norway (Riiser et al., MMSys 2013) | research use | mobile traces |
| Ghent 4G/LTE traces (van der Hooft et al., 2016) | research use | mobile traces |
| Lumos5G (Narayanan et al., IMC 2020) | CC BY 4.0 | 5G traces |
| UCC 5G dataset (Raca et al., MMSys 2020) | GPL-3.0 (used as data only) | 5G traces |
| Sabre (Spiteri et al.) | BSD-2 | basis of `@openplayer/abr-sim` |
| Mahimahi (Netravali et al., USENIX ATC 2015) | GPL-3.0 | external network emulation only |
| VMAF (Netflix) | BSD-2-Clause-Patent | ladder and quality analysis in BE-7 |

## R2. Commercial players and what OpenPlayer takes from them

| Product | Strengths | Adopted / different in OpenPlayer |
|---|---|---|
| Bitmovin Player (+ Analytics) | SDKs for web, mobile and many TVs; multi-DRM; integrated analytics; ad module | per-platform SDKs with one configuration and one analytics model — but with an open spec, a conformance suite and compliance overlays |
| THEOplayer / Dolby OptiView Player | broad TV and STB coverage; low-latency focus | TV coverage matrix; low-latency rules |
| JW Player | web-first; strong ad rules and UI customisation | ad policies (frequency caps, snapback, pods) |
| Brightcove Player | Video.js-based plugin ecosystem | plugin model (§7, §S6.9, §S10.12) |
| Kaltura Player | open-source core with commercial services; OTT provider model | configuration-driven provider integrations |
| castLabs PRESTOplay and ECS | DRM-centric SDKs; Widevine-enabled Electron | Electron path (XPF); DRM diagnostics |
| NexPlayer | TV and game-engine SDKs (Unity, Unreal) | Unity and Unreal bindings in scope |
| Operator middleware and CAS (NAGRA, Irdeto, Synamedia, Verimatrix, Conax) | CAS, ECM/EMM fingerprinting, OSD, forensic watermarking | CAS-bridge plugin; ECM/EMM semantics carried into OTT (§S7.2); watermark plugins |
| QoE analytics (Mux Data, Conviva, NPAW) | industry metric definitions (startup, EBVS, VSF, rebuffering) | the same definitions (§S10.4), so adapters map 1:1 |

**Gap:** no product combines CAS-grade fingerprinting and OSD, compliance evidence, one cross-platform configuration and an open, testable specification across browsers, TVs, STBs and mobile. OpenPlayer is built to fill that gap.

## R3. Open-source players and components

| Project | Licence | Platforms / role | Use in OpenPlayer |
|---|---|---|---|
| Shaka Player | Apache-2.0 | web, Cast; DASH, HLS, MSS; offline | bootstrap web engine and fallback |
| dash.js | BSD-3 | DASH-IF reference player | reference for `dynamic`, L2A and LoL+ ABR |
| hls.js | Apache-2.0 | HLS on MSE; interstitials | optional web engine |
| Video.js (v10 line) | Apache-2.0 | UI and plugin ecosystem | UI and plugin ideas; integration example |
| AndroidX Media3 / ExoPlayer | Apache-2.0 | Android engine | ANDROID and ANDROIDTV engine |
| GStreamer | LGPL-2.1 | Linux media framework | LINUX engine (dynamically linked) |
| AAMP | Apache-2.0 | RDK player (native and UVE JS API) | optional engine (LINUX, TVWEB `rdk-wpe`) |
| imscJS | BSD-2 | IMSC renderer | web caption rendering |
| mux.js | Apache-2.0 | TS → fMP4 transmuxing | MSE engine for TS on MSE |
| Shaka Packager, GPAC, FFmpeg, TSDuck | BSD-3, LGPL-2.1, LGPL/GPL (as a tool), BSD-2 | packaging and test streams | BE-7 tools (not linked into packages) |
| libVLC, mpv, Kodi | LGPL/GPL | desktop players | not used (GPL exposure and bundled codecs) |
| Media Chrome, Vidstack, Plyr | MIT | web UI components | design reference |
| react-native-video, Flutter `video_player` | MIT, BSD-3 | framework players | design reference for XPF |

## R4. Regulatory matrix

| Jurisdiction | Fingerprinting / OSD | Ratings and parental | Accessibility | Emergency | Privacy | DRM / CAS | Profiles |
|---|---|---|---|---|---|---|---|
| India | TRAI Schedule III (CAS); Schedule X (IPTV DRM) | IT Rules 2021 | MIB OTT guidelines (6 Feb 2026); TV standards (2019) | NDMA SACHET (no binding STB rule found) | DPDP Act 2023 and Rules 2025 | TEC-certified CAS/SMS (Schedule IX); DRM per Schedule X | `in-*` (§S18.1–S18.5) |
| South Korea | none found | rating symbols; OTT self-rating | disability-broadcasting quotas; smart sign language | Framework Act art. 40 | PIPA; IPTV Act art. 16 | XCAS/DCAS | `kr-*` (§S18.6) |
| Japan | none | — | MIC targets; ARIB captions | EWBS | APPI; MIC viewer-data guideline | Marlin (IPTV Forum Japan) | `jp-*` (§S18.7) |
| China | licensing regime | CAC minor mode | — | emergency-broadcast pre-emption (to verify) | PIPL | ChinaDRM GY/T 277-2019 | `cn-*` (§S18.8) |
| United States | — | — | FCC §79.4, §79.103, CVAA; ADA/508 | EAS (§11.51) | VPPA, COPPA, state laws | — | `us-*` (§S18.9) |
| EU / UK | — | AVMSD | EAA, EN 301 549; UK Media Act 2024 | — | GDPR, ePrivacy, UK GDPR | — | `eu-*`, `uk-ofcom` (§S18.10) |
| Industry | MovieLabs ECP (forensic watermarking) | — | — | — | — | hardware root of trust | `movielabs-ecp` (§S18.11) |

**Open questions for G4.1.** The research used third-party consolidated copies where the official PDFs were not machine-readable, so every clause is re-checked against the official texts.

- **India:**
  - TRAI Gazette texts of Schedules III, IX and X, including any renumbering by the 2026 Seventh Amendment and the commencement date of the 2019 amendment
  - the final DRM-based DAS audit manual (draft of 9 Oct 2026)
  - whether Schedule X reaches app-based clients on third-party devices
  - the TEC CAS test-guide number, and whether the 1 Mar 2025 upgrade deadline was extended
  - IT Rules sub-clause lettering and the status of court stays
  - DPDP significant-data-fiduciary notifications
- **Korea:** current quotas for IPTV operators; the effective date of the 2026 disaster-broadcasting amendment; the disaster-caption notice text; display rules for OTT self-rating; the applicable caption standard.
- **Japan:** EWBS over IP re-broadcast and internet simulcast; NHK's revised targets.
- **China:** whether ChinaDRM is mandated for UHD/IPTV; the validity of the 2011 OTT rules; the negative-list scope for online audiovisual services; emergency-broadcast pre-emption on IPTV terminals; the numbers of the 2023 terminal standards; how minors' rules apply to telemetry.
- **United States:** the current ADA Title II compliance dates.

## R5. Standards quick reference

| Area | Standards (as used) |
|---|---|
| Streaming | MPEG-DASH ISO/IEC 23009-1 (incl. 6th-edition alternative-MPD events); DASH-IF IOP and low-latency guidelines; HLS RFC 8216 and draft-pantos-hls-rfc8216bis (incl. Appendix D interstitials); CMAF ISO/IEC 23000-19; Common Encryption ISO/IEC 23001-7 (`cenc`, `cbcs`); Smooth Streaming (legacy) |
| Web media | W3C Media Source Extensions, Encrypted Media Extensions, Media Capabilities, Media Session, Picture-in-Picture, Document Picture-in-Picture |
| Client/CDN data | CTA-5004 CMCD (v1) and its v2 revision; CTA-5006 CMSD; CTA-5007-B Common Access Token; CTA-5003 WAVE device playback capabilities; CTA-5005 HLS/DASH interoperability |
| Ads | IAB VAST 4.x, VMAP 1.0.1, SIMID 1.2, Open Measurement SDK, IAB CTV Ad Portfolio; SCTE 35 |
| Text | WebVTT; IMSC 1.0.1/1.1/1.2 and IMSC Text 1.3; EBU-TT-D (EBU Tech 3380); SMPTE ST 2052-1; CEA-608 / CTA-708; ETSI EN 300 743 (DVB subtitles); Teletext (ETSI EN 300 706, EN 300 472); ARIB STD-B24, STD-B62 |
| Watermarking | ETSI TS 104 002 (A/B forensic watermarking, WMT token) |
| Security and data | RFC 7515 (JWS), RFC 7797 (unencoded payload), RFC 8037 (EdDSA in JOSE), RFC 8785 (JCS), RFC 8392 (CWT), RFC 8949 (CBOR), RFC 7396 (JSON Merge Patch), RFC 9562 (UUIDv7), JSON Schema 2020-12 |
| Messaging | MQTT 5.0 (OASIS), WebSocket (RFC 6455), Server-Sent Events (HTML), OASIS CAP 1.2 (alerts) |
| Accessibility | WCAG 2.2; EN 301 549; 47 CFR §79.4, §79.103–79.109; VPAT 2.5 |
| QoE and loudness | ITU-T P.1203, P.1204; EBU R128; ATSC A/85 |
| TV platforms | HbbTV (ETSI TS 102 796); OpApp (ETSI TS 103 606) |
| Design | W3C Design Tokens (DTCG) format |

**CMCD v1 keys** (CTA-5004). In header mode each key travels in the header named in the last column.

| Key | Meaning | Header |
|---|---|---|
| `br` | encoded bitrate (kbps) | CMCD-Object |
| `d` | object duration (ms) | CMCD-Object |
| `ot` | object type: `m` manifest, `a` audio, `v` video, `av` muxed, `i` init, `c` caption, `tt` timed text, `k` key, `o` other | CMCD-Object |
| `tb` | top bitrate (kbps) | CMCD-Object |
| `bl` | buffer length (ms) | CMCD-Request |
| `dl` | deadline (ms) | CMCD-Request |
| `mtp` | measured throughput (kbps) | CMCD-Request |
| `nor` | next object request (relative URL) | CMCD-Request |
| `nrr` | next range request | CMCD-Request |
| `su` | startup | CMCD-Request |
| `bs` | buffer starvation | CMCD-Status |
| `rtp` | requested maximum throughput (kbps) | CMCD-Status |
| `cid` | content ID | CMCD-Session |
| `pr` | playback rate | CMCD-Session |
| `sf` | streaming format: `d` DASH, `h` HLS, `s` Smooth, `o` other | CMCD-Session |
| `sid` | session ID | CMCD-Session |
| `st` | stream type: `v` VOD, `l` live | CMCD-Session |
| `v` | CMCD version | CMCD-Session |

CMCD v2 adds response and event reporting modes and more keys, such as player state, timestamps, latency and dropped frames. WEB-4 pins the exact v2 key list from the published text into `schemas/cmcd.json`, and every package generates its CMCD encoder from that file.

## R6. Key references

- **India:**
  - TRAI Interconnection (Addressable Systems) Regulations 2017, consolidated text: https://www.legitquest.com/act/telecommunication-broadcasting-and-cable-services-interconnection-addressable-systems-regulations-2017/CB87
  - Fifth Amendment 2023 (Schedule X): https://www.legitquest.com/act/telecommunication-broadcasting-and-cable-services-interconnection-addressable-systems-fifth-amendment-regulations-2023/DED3
  - 2019 Amendment: https://trai.gov.in/sites/default/files/Regulation_30102019_0.pdf
  - Third Amendment 2021: https://www.trai.gov.in/sites/default/files/2024-10/Regulation_11062021.pdf
  - Audit Manual (10 Mar 2026): https://www.trai.gov.in/sites/default/files/2026-03/Audit_Manual_10032026.pdf
  - TRAI press release 159/2026 (draft DRM audit manual): https://www.trai.gov.in/sites/default/files/2026-11/PR_No159of2026.pdf
  - MIB OTT accessibility guidelines (6 Feb 2026): https://www.mib.gov.in/sites/default/files/2026-02/finalized-accessibility-guidelines-for-ott-platforms_0.pdf
- **Korea:** KMCC rating display rules: https://www.kmcc.go.kr/user.do?boardId=1006&boardSeq=25167&mode=view&page=A02020400
- **China:** NRTA, ChinaDRM GY/T 277-2019: http://www.nrta.gov.cn/art/2019/7/10/art_113_46641.html
- **United States:** 47 CFR Part 79: https://www.ecfr.gov/current/title-47/chapter-I/subchapter-C/part-79
- **Web standards:** https://www.w3.org/TR/encrypted-media-2/ · https://www.w3.org/TR/media-source-2/ · https://www.w3.org/TR/WCAG22/
- **HLS:** https://www.rfc-editor.org/rfc/rfc8216 · https://datatracker.ietf.org/doc/draft-pantos-hls-rfc8216bis/
- **DASH-IF:** https://dashif.org/guidelines/ · conformance: https://conformance.dashif.org/
- **IAB Tech Lab:** https://iabtechlab.com/standards/vast/ · https://iabtechlab.com/standards/open-measurement-sdk/
- **Platform documentation:**
  - Android Media3: https://developer.android.com/media/media3
  - AVFoundation: https://developer.apple.com/documentation/avfoundation
  - FairPlay Streaming: https://developer.apple.com/streaming/fps/
  - Samsung Smart TV: https://developer.samsung.com/smarttv/develop
  - LG webOS TV: https://webostv.developer.lge.com/
  - Roku: https://developer.roku.com/docs/
  - GStreamer: https://gstreamer.freedesktop.org/documentation/
  - RDK: https://wiki.rdkcentral.com/
  - HarmonyOS: https://developer.huawei.com/consumer/en/
- **PlayReady test server:** https://test.playready.microsoft.com/
- **Open-source players:**
  - Shaka Player: https://github.com/shaka-project/shaka-player
  - dash.js: https://github.com/Dash-Industry-Forum/dash.js
  - hls.js: https://github.com/video-dev/hls.js
  - Video.js: https://github.com/videojs/video.js
  - Media3: https://github.com/androidx/media
- **Research tools:** Puffer: https://puffer.stanford.edu · Sabre: https://github.com/UMass-LIDS/sabre · Mahimahi: http://mahimahi.mit.edu

---

# Appendix C — G0 clarifications (2026-12-20)

Changes made to the approved Draft 1.0 during G0, before the schemas and the first vectors were written. Each change is applied in place in the sections listed; this table is the change log. Source "G0" means the gap was found while writing schemas and vectors; "Audit" refers to the plan review of 2026-12-20 (`plan-audit.md`), whose findings that fall inside G0 are resolved here.

| ID | Sections | Change | Source |
|---|---|---|---|
| C1 | §S1 | Canonical platform IDs, platform families and form factors; key chains that resolve per-platform maps (`drm.preferred`, `playback.engine`, `streaming.buffer.maxMemoryMB`) | G0 |
| C2 | §S1, §S7.7, §S7.8, §S19.1–§S19.4 | Reference test generator for seeded runs (with check values); draw order; exact layout definitions; fixed text metrics and virtual-clock semantics in the harness | G0; Audit blocker 5 |
| C3 | §S1, §S4.4 | Stable buckets read the first four digest bytes big-endian; override condition semantics (AND/OR, version comparison, regex) | G0 |
| C4 | §8 F1, §S3 rules 9–14, §S13.3 | Lifecycle: `load()` resolves at `ready` and autoplay decides what follows; replacing a source; `unload()` and `destroy()` in any state; calls before a source; late engine events discarded by generation; new codes `9009 OPERATION_ABORTED`, `9010 INVALID_STATE` | Audit (playback lifecycle) |
| C5 | §S4.2, §S18.0, §S18.1 | Guards bind every layer and are re-checked on every change; structured guard language with `config`, `runtime` and `overlay` targets; locked keys are covered by guards; `system`-scope guard on STBs; the §S4.7 example now passes its own profiles; an operator STB example for `in-trai-sch3`; the 600-second ceiling labelled as a project choice | Audit blocker 1; G0 |
| C6 | §S4.5, §S4.7, §S9.2, §S17.5 | Macro grammar and encoding; identifier macros are forbidden in every part of a URL; examples identify users through tokens; ad requests use consent-gated IAB macros instead of a hashed device ID | Audit blocker 3; G0 |
| C7 | §S4.7, §S10.7, §S10.10 | Sinks declare a `purpose`; events carry classes; compliance evidence goes only to compliance sinks; consent is applied at capture, persistence and replay, and withdrawal purges queues; persist-first web delivery within the 64 KiB keepalive budget; dead-letter store for rejected critical batches; separate cap for critical events | Audit blocker 3; Audit (web analytics delivery) |
| C8 | §S7.4, §S12.1, §S12.2, §S12.4, §S13.3, §S16.2 | Command verification: key authorisation claims (purpose, tenant, issuer, types) and privileged types; `notBefore`; durable per-issuer ledger with a 1 024-command window and at-most-once execution; delivery cursors separate from issuer sequence numbers; acks at `/v1/acks`; new code `6107 COMMAND_INVALID` | Audit blocker 2; Audit (backend contract) |
| C9 | §S6.1, §S6.2, §S6.3, APPLE-2 | DRM candidates (Widevine video × audio pairs, PlayReady levels, single candidate elsewhere); probe cache key includes scheme and session type; HLS AES-128 tracked separately from ClearKey; `cenc` path for Android 7.0; `cbcs` as a declared capability | Audit (DRM selection, Android packaging, Apple protection) |
| C10 | §S7.4, §S7.6, §S7.7, §S7.13 | Overlays with a future `notBefore` are held; local schedule start and `initialDelaySec`; symmetric jitter formula; `system`-scope hosts keep drawing in the background; proofs record `scope_achieved`; scope fallback is a guard failure under strict STB profiles | Audit blocker 5; Audit (operator evidence) |
| C11 | §S10.4 | Discontinuity threshold scales with playback rate; seek latency defined for paused seeks; OP-QoE with a single rung | Audit (analytics math) |
| C12 | §S19.1, §S19.2 | Capability matrix per platform, verdicts and pass-rate denominator; harness hooks (`harness` options, scripted engine, `net.mock`, `capture.requests`, `errors.map`, `capture.state`, `view.resize`); corrected sample vector | Audit blocker 5 |
| C13 | §S12.1 | Poll intervals apply in the foreground; background delivery relies on push and platform schedulers | Audit (Android command delivery) |
| C14 | §S16.9 | Static analysis named per language; procedure for BrightScript and ArkTS, which CodeQL does not cover | Audit (tooling) |
| C15 | tables throughout | Pipes inside code spans escaped in the 16 table rows that broke | Audit (document verification) |
| C16 | §S4.5 | Macro namespaces `subscriber`, `overlay` and `wm` defined | G0 |
| C17 | §S4.2, §S5.1, §S6.3–§S6.11, §S7.2, §S7.10, §S10.6, §S16.4, §S18.0, §S18.2 | Decisions made while writing `schemas/config.schema.json` and the 27 compliance profiles: layers validated after merging; `identity.salt` and the client-side hash; device-ID sources; guard language precision (`count` on objects, fail-closed operators, no array quantifiers in 1.0); plugin ID `client-watermark`; rating-card condition; fingerprint field rules (`idFormat`, jitter < interval); DRM details (`response.overlaysPath`, `drm.compat.ignoreCloseErrors`, `drm.casBridge.options`, WisePlay levels, one failover list); data-saver definition; reference configuration uses the DPDP child age (18) | G0 (G0.7) |
| C18 | §S7.13, §S10.2–§S10.10, §S11, §S13.1–§S13.5, §S14.6 | Decisions made while writing the analytics, diagnostics, error and service schemas: four catalogue events added (`timeupdate`, `marker_reached`, `ad_loudness_adjusted`, `drm_session_rebuilt`); batch context and format rules; capture-time `event_id`/`seq`; event rules; startup intent and waterfall; `completion_pct` in percent; proof fields (`issuer`, more `hidden_reason` values, hash definitions); support code derived from a hash of the session ID (the UUIDv7 prefix repeats for days); error log levels and namespaces; common mapping rules and fallback `3003`; message `error.protected-playback` for `4008`; log, crash and diagnostics wire formats; PIN verification exchange; clock exchange | G0 (G0.7) |
| C19 | §S2.1, §S4.4, §S6.7, §S7.4, §S8.1–§S8.4, §S12.1–§S12.4, §S16.2 | Decisions made while writing the protocol schemas: Source and HostContext types defined (`accessibility`, `geo`, marker/thumbnail/text-track refs, `ContentRating`, `EngineId`); one device-condition language for overrides and compat entries with unanchored regex semantics; overlay defaults and further validity rules, scope defaults, timing windows, content layout, countdown content, covert-point format; signature profile for commands and overlays; envelope, status and payload rules; WebSocket ack confirmation, SSE/MQTT/poll details; type-pattern grammar and keyset rules; marker, heatmap and sprite-map details; heartbeat request and response rules | G0 (G0.7) |
| C20 | §S6.1, §S6.3 | G0.4: DASH-IF registry checked on 2026-12-22 — Widevine, PlayReady, FairPlay, ClearKey (DASH-IF and W3C common PSSH), ChinaDRM and Marlin confirmed; OMA DRM has the registered ID `644fe7b5-260f-4fad-949a-0762ffb054b4` (CMLA); WisePlay's use of the ChinaDRM ID is to be confirmed with Huawei (HARMONY-2); Widevine L2 maps to `hardware-crypto`. Results and sources per ID: `schemas/drm/keysystems.json` | G0.4 |
| C21 | §S14.1, §S14.3, §S15.8 | Decisions made while building the design tokens and icons (G0.8): the dark theme's `color.onPrimary` is black (white on `#3D7EFF` reaches only 3.7:1); controls sit on a control surface that the default UIs always draw (the scrim alone does not reach 4.5:1 over bright frames); light and high-contrast palettes and seven added tokens are defined in `schemas/tokens/openplayer.tokens.json`; eight icon keys added for controls that had none (`icon.keyMoments`, `icon.aspect`, `icon.channel.up`, `icon.channel.down`, `icon.epg`, `icon.startOver`, `icon.stats`, `icon.report`); marker-type icon resolution; Material Symbols as the default icon set, with original artwork for AirPlay, the goal net and the yellow and red cards | G0 (G0.8) |
| C22 | §S2.1, §S2.2, §S3, §S4.2, §S4.5, §S7.7, §S7.8, §S13.1, §S19.1, §S19.2 | Decisions made while building the conformance runner, the Node reference agent and the first vectors (G0.9): state-machine precisions and stall events; layer-1 definition, profile resolution, validation timing and lock dropping; `configure()` result shape; macro details; layout and scheduling details (`round`, draw order, relayout, grid scale); API rejections are not error events; vector area `config`, matcher operators, `data` in analytics expectations; capability-matrix selection; harness handshake, asynchronous calls and protocol error codes; virtual-clock and scripted-engine details; the §S19.1 sample's expected x value (0.556) | G0 (G0.9) |
| C23 | §S4.4 | Experiment variants are cumulated in code-point order of their names, because JSON member order is not preserved on every platform (made exact by C26: JCS order, UTF-16 code units, identical for names without characters beyond U+FFFF) | G0 (integration) |
| C24 | §S6.12, §S19.3, §S19.5 | G1: synthetic test streams from `tools/test-streams`, the `local:` catalogue URL form, the media server's fault-injection syntax and the ClearKey licence fixture's behaviour. Open for the schemas: `hls-aes-128` as a protection system in the stream catalogue, sidecar assets per catalogue entry, the feature names `forced-subtitles`, `faststart` and `aes-128`, and validating `conformance/streams.json` in `task check` | G1 |
| C25 | §S2.1, §S2.2, §S4.3, §S5, §S7.6, §S11, §S13.1, §S13.4, WEB track | G1 (WEB-1): engine contract details (generations, `canPlay` preference, `recover`, `EngineServices`, `requestType`, header expansion); `AbrConstraints`, `Plugin` and the plugin errors; format detection order; track-selection rules; event payloads; argument errors (`9010`); auto-retry and muted-fallback details; logger details; remote-config caching; overlay scope fallback; `shaka:` error namespace; web device detection and native-engine first frame. Open: adding the Shaka rows to `schemas/errors/platform-mappings.json` as a `shaka` source | G1 |
| C26 | §S1, §S2.1, §S4.2, §S4.4, §S13.1, §S19.1, §S19.2 | G1 (Kotlin port, 52-vector parity with the TS reference): JSON member order carries no meaning — lists built from member names use JCS order (replaces "patch order" for `configure()` results and "code-point order" for experiment variants); packages treat schema `format` as an annotation; an error that rejects a call carries the session in which the call was made; `engine.emit` batch semantics; `clock: virtual` for vectors that observe create-time work; `java.util.regex` joins the portable regex subset, which also governs `net.mock` patterns; the plain-JVM reference agent. vector `errors.api.rejection-session.001` pins the session of rejected calls with the `$sameAs` matcher (C27) | G1 |
| C27 | §S2.1, §S3, §S4.5, §S5, §S13.3, §S19.1–§S19.4, WEB track | G1 (browser agent, 24 real-playback vectors in Chromium, Firefox and WebKit): `local:` strings in vectors and fault selection by path; the media server's request log joins `capture.requests`; real-media capability names; `$result` call arguments and the `$sameAs` matcher; screenshots answered `-32005` are skipped; product matrices cover every browser with per-runtime floors in the run script; track IDs stable per source; forced subtitles follow audio switches until the user picks a text track; the end of a VOD goes `playing` → `ended`; `constraint` reason for cap-driven switches; only network errors, timeouts, 408, 429 and 5xx are retried; `device.model` unknown on desktop browsers; the native engine claims HLS only where it exposes tracks | G1 |
| C28 | §S2.1, §S5, §S19.2, WEB track | G1 (fixes for the defects the browser vectors found): video track IDs name the video stream and keep the audio; track change events whatever their cause; `constraint` only when new caps exclude the playing variant; Shaka retry policy and start-position handling; one URL space per vector on the media server. Open: `Retry-After` through Shaka; `capToViewport` and `minSwitchIntervalSec` applied only at `load()`; the Shaka rows of C25 in `schemas/errors/platform-mappings.json` | G1 |
| C29 | §3 (ADR 012), principle 3, §S16.9, Part IV G0.1, Appendix T | Licence change chosen by the owner: the MIT + NO CLAUDE License 1.0 replaces Apache-2.0 (code) and CC-BY-4.0 (documentation) for all OpenPlayer work; the project is source-available; the CRA steward question goes to counsel (G4.6) | G1 |
| C30 | §S2.1, §S2.3, §S5, §S13.2, ANDROID track | G1 (ANDROID-1: Kotlin player facade, Media3 engine, Android agent): `tracks` fires once right after `loaded`; Kotlin JSON-backed sources, one `PlayerLoop`, optional engine members as interfaces; `metadata` conventions per source; Media3 error precision; ANDROID-1 engine details and pins. Open: the web engines' `metadata` against the per-source rules (WEB-3); running the Android agent on API 24, 30, 35 and latest | G1 |
| C31 | §S2.1, §S2.2, §S5, §S6.1–§S6.7, §S10.3, §S19.1, WEB track | G1 (WEB-2, DRM in the web player): token-provider `refresh`; DRM event payloads and cardinality; `DrmBridge` `plan`, `confirmKeySystem`, `fetchKey`; HLS AES-128 keys through the pipeline; renewal and provisioning URLs; the web EME probe; pipeline details (certificates, JSON templates, filter order, Retry-After, token refresh, failover, error codes); cap and key-status details; `prefetchLicense`; heartbeat schedule; DRM capability names and the `test-drm-filters` plugin; Shaka routing through the pipeline. Open: FairPlay, PlayReady and Widevine need lab runs; real-media vectors for HDCP caps, output restriction, key rotation and renewal need suitable streams; the Kotlin port lacks probes, HDCP, `prefetchLicense` and the heartbeat | G1 |
| C32 | §S6.2, §S6.12, §S19.2, §S19.3 | G1 (Linux CI showed FFmpeg 8.0.1 writing invalid CENC): test streams are encrypted by the tool's own Common Encryption packager in `cenc` and `cbcs`; capability `encryptionScheme:<keySystem>.<scheme>` for vectors that need a scheme other than `cenc` | G1 |
| C33 | §S5, §S10.6, §S19.1, ANDROID track | G1 (first Android emulator run: 80 of 88 applicable vectors passed; all 88 pass after these fixes): `firstframe` only once playing and rendered; current position before `waiting`; `identity.hash: none` means raw IDs; vectors wait for the engine's `tracks` update before checking requests after a selection, and for `playing` after a track switch; ANDROID-1 start-bitrate meter, viewport cap, active video track, timeout reclassification, run script | G1 |
| C34 | §S5, §S7.3–§S7.15, §S10.3, §S12.1–§S12.4, §S16.2, §S18.0, §S19.1, §S19.2, WEB track | G1 (WEB-3: overlays and the command channel in the browser reference player; 100 vectors): scheduler readings (preemption ties go to the most recently started instance; waiting items start by priority, then arrival; a resumed instance gets a new proof interval; `pts:` windows are [pts, pts + durationMs); skipped instances keep their number and still draw the jitter; instances due in the background wait; command-channel items are persisted with wall-clock due times); validation codes (`6004`; warning `6007`; `overlays.show()` rejects an expired overlay with `6002`; overlay guards reject only under `compliance.strict`); automatic rating cards (`schedule.rating-card`, source `schedule`, layer `rating`, `continuousRatings` with duration 0, `kr-circle` draws nothing for All); in-band timing (`now` means the carriage time) and de-duplication once per content; verification (a present signature is always checked, privileged types without one fail at step 2, held commands are acked `received` once); transport roles and `6105` once per outage; acks to `ackUrl` or over the WebSocket, at most 20 per batch, one batch in flight, persisted and retried; allowed types without a module acked `failed` `unsupported-type` (`6106`); `command_rejected` channel and reason mapping; tamper cadence and grace; `6009` in every §S7.15 mode; Shaka and native `metadata` per §S5; HLS test streams with date ranges in every media playlist; the runner's per-vector command server, `capture.acks`, and the optional overlay and command capabilities (`overlay.host`, `input`, `tamper`, `surface`, `app.lifecycle`). Open: MQTT and push transports; keyset refresh without a restart; emergency audio and captions moved clear of the banner (WEB-5); `tuneTo.channelId` (WEB-8); the Safari DataCue path is untested in CI; `security.allowedHosts` and `allowInsecure` (WEB-7) | G1 |
| C35 | §9, §S4.3, §S10.2, §S10.7, §S11, §S12.2, §S16.2, §S17.5, Part IV (BE-1, BE-3, op-cli) | G1.4 (minimal BE-1 `config-svc`, BE-3 `collector` and op-cli signing): the shared Go module `go/` (strict JSON, JCS, JOSE, keysets, signature profiles, embedded schemas) serves `tools/op-cli` and `services/`, joined by a root `go.work`; each module also builds alone through `replace` directives. Signing: protected-header member order `alg, kid, b64, crit`; the `keyset.jws` payload is JCS with the header `{alg, kid}`; ES256 signatures are deterministic (RFC 6979); JCS input must be I-JSON (duplicate names, lone surrogates and non-finite numbers are rejected); verifiers reject `crit` names they do not understand; configurations also verify with an encoded detached payload (logged as a warning), while commands and overlays require `b64: false`; root keys sign configurations but never commands or overlays. `op-cli keys keyset` reads a keyset document whose keys may name JWK files; `keys generate --alg ES256`. config-svc: the tenant comes from the request host (else a default tenant); app-version selectors `4.2.0`, `4.2.*`, `4.*` and `*` (the most specific wins; missing components count as 0); the ETag covers the document and the signing `kid`; a document is validated on its own after its `$delete` markers are consumed; `app.tenantId` must match the tenant; publishing and start-up are refused when the signing key does not cover the tenant; the audit log is append-only and hash-chained; there are no server-side percentage rollouts (rollouts use `overrides[].when.percent`). collector: a request is accepted or rejected whole; `413` and `415` are handled like `400`; later 1.x minor versions are tolerated (unknown members and enum values); diagnostics bundles are answered on the log URL with a ticket ID derived from `bundle_id`; de-duplication per record type (drop counters once per `batch_id`); the client address comes from the connection (`X-Forwarded-For` only from trusted proxies); `text/plain` bodies are sniffed; CORS exposes `ETag`, `X-OpenPlayer-Signature` and `Retry-After`. Open: the diagnostics bundles of the TypeScript, Kotlin and Swift players do not follow `schemas/diagnostics` yet (`context`, `snapshot`; a conforming collector answers `400`), to be rebuilt with remote logging in WEB-4; op-cli to import `go/schemas` and drop its own copy; PostgreSQL, KMS/HSM signing and Kafka | G1 |
| C36 | §S1, §S2.3, §S3, §S5, §S13.2, §S19.2, APPLE track | G1 (APPLE-1: Swift port of the reference core, Swift reference agent and AVPlayer engine; the Swift agent passes the same 67 vectors as the JVM agent with 0 failed, and its harness messages equal the JVM agent's apart from `device.platform` and licence-retry jitter): `Source` and configuration documents are JSON-backed values with typed initialisers (C30), with the generated `OpenPlayerSchema` types at the edges; one main-actor `PlayerLoop`: `launchImmediate` starts work synchronously where `Task.immediate` exists (Swift 6.2+, Apple OS 26+, Linux, Windows) and on the next turn elsewhere, which the vectors cannot tell apart, `yield` is a main-queue hop and `settle` counts the loop's own jobs; events as `AsyncStream`, listeners and Combine; optional engine members as protocols; the package's own JSON value (member order kept, ECMAScript number spelling, JCS order by UTF-16 code units); JWS with CryptoKit on Apple platforms and swift-crypto 5.4.0 elsewhere; the Swift reference agent (platform `ios`, family `apple`, model `swift-reference`, URLSessionWebSocketTask) runs on Windows, Linux and macOS; AVPlayer engine rules: `load()` completes at `readyToPlay` once the audio and text media-selection groups have loaded, the playing variant comes from the access log, `waiting`, `paused` and `firstframe` come from KVO, caps go through `preferredPeakBitRate` and `preferredMaximumResolution`, DASH fails with `2002` (the next engine is tried), request headers are ignored and logged; `avfoundation` error precision: the innermost CoreMedia code, the HTTP status from the code (−12938 → 404, −12660 → 403) or from the error log, the request type from the error log's URI (`manifest` before the item was ever ready). Open: running the AVFoundation engine and agent on a Mac (it compiles there), and their capability matrix; Windows CI runs on `windows-2022`, because MSVC 14.52's standard library (on `windows-2025-vs2026`) requires Clang 22 and Swift 6.4.4 ships Clang 21; JSON Schema validation of configuration layers (§S4.6) in Swift; WebSocket support of swift-corelibs-foundation on Linux; FairPlay (APPLE-2) | G1 |

New configuration keys introduced by these changes: `playback.resume.headers`, `liveTv.headers`, `commands.transports[].headers` (all transport types), `overlays.fingerprint.schedule.initialDelaySec`, `analytics.sinks[].purpose`, `analytics.sinks[].queue.maxCriticalEvents`, `drm.keySystems.wiseplay.securityLevel`, `identity.salt`, `parental.pin.headers`, `logging.remote.format`, `logging.remote.headers`, `logging.crash.headers`, `ui.theme.base`, `ui.tv.markerKeys`, `ui.tv.statsKeySequence`, `drm.compat.ignoreCloseErrors`, `drm.casBridge.options`, `drm.keySystems.<system>.response.overlaysPath`, and the shapes of the §S14.6 schema-only keys and of `security.tls.pins[]` (all defined with defaults in `schemas/config.schema.json`). New error codes: `6107`, `9009`, `9010`. New end-user message key: `error.protected-playback`.

Open points found while writing the schemas (for G1): VAST error codes without an OpenPlayer code (200–206, 300, 304, 404, 407, 408, 901); the `x-locked-by` documentation annotations (to be generated from the profiles); uniqueness checks that JSON Schema cannot express (key IDs in a keyset, marker IDs in a sidecar), to be added to the schema tooling.

Left for the project owner to decide (not changed in G0): the schedule and pilot findings of the audit (blocker 4: licence fixture timing, pilot sequencing, production pilots, launch prerequisites), its recommendation to run a limited feasibility phase before fanning out to every platform, and the move to Node 24 LTS and a newer pnpm before Node 22 reaches end of life (30 April 2027).

# Appendix T — Requirements traceability

Every item of the original request, and where it is specified and built.

| Requested | Specified in | Built in |
|---|---|---|
| Integrate the same way on every platform: Android, LG, Tizen, Android TV, JS, Linux, Apple, "everything" | §2, §6, §S2 (one API), §S4 (one config), §S19 (conformance) | Part V, all tracks |
| A package in every language ("create in everything") | ADR 001–002, §6.1 | Part V layouts |
| Widevine | §S6.1, §S6.3, §S6.9 | P2 of WEB, TIZEN, WEBOS, TVWEB, ANDROID, ANDROIDTV, LINUX (OpenCDM), ROKU, XPF |
| PlayReady | §S6.1, §S6.3, §S6.9 | P2 of WEB (Edge, Firefox and Chrome on Windows), TIZEN, WEBOS, ANDROIDTV (Fire TV), LINUX, WINDOWS, ROKU |
| "Open DRM": OpenCDM and ClearKey first, OMA DRM too | §S6.1, §S6.9 | LINUX-2 (OpenCDM); every P2 (ClearKey); `omadrm` plugin |
| Windows Media DRM | §S6.9 | WINDOWS-2 spike and `wmdrm` plugin |
| Additional DRM: FairPlay, WisePlay, Marlin, ChinaDRM, CAS | §S6.1, §S6.10 | APPLE-2, HARMONY-2, plugins, P2 of STB tracks |
| OSD: fixed, scroll, background colour, position, text colour, transparency, timed, marquee | §S7.1, §S7.3 (attribute coverage), §S7.7–S7.10 | P3 of every track |
| ECM fingerprinting with the same attributes | §S7.2, §S7.3, §S7.5 (in-band), §S6.10 (CAS) | P3; P2 CAS bridge on STBs |
| EMM fingerprinting with the same attributes | §S7.2, §S7.3, §S12 | P3; BE-2 |
| TRAI and other Indian rules | §S18.1–S18.5 | P7 of STB and app tracks; BE-4; G4 |
| US IPTV norms | §S18.9 (FCC captions, CVAA, EAS, CALM, VPPA, COPPA, ADA/508) | P5, P7 |
| Korean IPTV norms | §S18.6 | P5, P7 |
| Other guidelines (Japan, China, EU, UK, MovieLabs, HbbTV) | §S18.7–S18.11 | P7; G4 |
| Sprite control | §S7.1 `sprite`, §S7.10 sprite rendering; thumbnail sprites §S8.4 | P3, P5 |
| Play, pause, forward and backward logs; pause duration; play duration | §S10.3, §S10.4 | P4 |
| Per-individual and group analytics | §S10.6; BE-3, BE-5 | P4; BE |
| Unconventional analytics | §S10.11 (30 signals) | P4; BE-5 |
| DASH, HLS, H.264, H.265 and all other formats | §S2 (`Source.type`), §6.3, §S19.3 | P1 of every track; APPLE-8; LINUX-8 multicast |
| Customisation: icons, colour, size, transparency, playback bar | §S14.1–S14.4 | P5 |
| Artifacts on the playback bar (goal symbol) | §S8.1–S8.3; `markers.*` commands §S12.3; BE-8 live marker tool | P5; BE-8 |
| Pre-, mid- and post-roll ads (plus SSAI, SGAI, pause ads) | §S9 | P6 |
| One config file; every endpoint a URL; logs dumped to URLs | §S4, §S4.5, §S10.2, §S11 | P1, P4 |
| Open source (now source-available under MITNC-1.0) | ADR 010, ADR 012; Part VI governance | G0 |
| Top research papers; paid and open-source players | R1, R2, R3 | — |
| "Anything else": accessibility, security, privacy, offline, live TV, conformance, versioning | §S15–S17, §S19, §S20, P8 | all tracks |

# Appendix G — Glossary

| Term | Meaning |
|---|---|
| ABR | adaptive bitrate: choosing the rendition to download |
| A/B watermarking | forensic marking by serving one of two invisibly different variants per segment |
| CAS | conditional access system (smart-card or cardless) used by cable, DTH and IPTV |
| CDM | content decryption module, the platform DRM component (Widevine, PlayReady, FairPlay) |
| CMCD / CMSD | Common Media Client Data / Server Data: player and CDN telemetry carried with requests and responses |
| CSAI / SSAI / SGAI | client-side, server-side and server-guided ad insertion |
| DPO, MSO, LCO | distributor of TV channels; multi-system operator; local cable operator (India) |
| EBVS / VSF / VPF | exit before video start; video start failure; video playback failure |
| ECM / EMM | entitlement control / management messages: per-service versus addressed CAS messages; here, in-band versus out-of-band overlay commands (§S7.2) |
| EPG | electronic programme guide |
| HDCP | High-bandwidth Digital Content Protection on display links |
| JWS / JCS | JSON Web Signature / JSON Canonicalization Scheme |
| KID / PSSH | key ID / protection-system-specific header box carrying DRM init data |
| OSD | on-screen display (operator messages) |
| OMID | Open Measurement interface for ad viewability verification |
| SMS | subscriber management system (not text messages) |
| STB | set-top box |
| TEE | trusted execution environment |
| TIF | Android TV Input Framework |
| VAST / VMAP / SIMID | IAB ad response, ad playlist and interactive-ad standards |
| VMP | Verified Media Path (Widevine requirement for desktop apps) |

# Verification

**Checks on this document once it is written to `F:\open-player\plan.md`:**
1. The file exists and matches the approved plan, minus the planning markers.
2. Every `§…` cross-reference resolves to a heading. Every phase ID mentioned (for example `APPLE-8`, `TIZEN-2`, `BE-6`, `G0.13`) exists. Every `R1 #n` points to a row. These are checked with a PowerShell `Select-String` pass that lists unresolved references.
3. Every `json` example parses; `jsonc` examples parse once comments are stripped.
4. The Mermaid diagrams (state machine, roadmap) render.
5. Appendix T covers every item of the original request.

**Checks on the implementation as phases execute:**
- each phase's conformance vectors (§S19)
- performance budgets (§S19.9)
- the definition of done (V.0)
- store and vendor certifications (P9)
- the GA criteria (G5)

# Execution after approval

1. Write this plan to `F:\open-player\plan.md` with the planning markers removed, then run the document checks above.
2. Implementation starts only when you give the go-ahead. The first steps would be:
   - **G0.1:** `git init` and the monorepo skeleton.
   - **G0.7:** JSON Schemas and code generation.
   - **G0.9:** conformance runner skeleton.
   - **G1:** WEB P1–P3 as the reference implementation.
3. Every later phase runs exactly as written. Questions that need outside input (name clearance G0.2, DRM vendor accounts G0.14, regulation re-checks G4.1) are tracked as issues and do not block unrelated work.
