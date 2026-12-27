---
id: "plan-context"
title: "Plan context: Parts I–II (informative)"
sidebar_label: "Plan context (Parts I–II)"
sidebar_position: 200
slug: "/plan-context"
toc_max_heading_level: 4
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Parts I and II) by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# Plan context: Parts I–II (informative)

This page reproduces Parts I and II of `plan.md`: context, goals, the decisions summarised as ADRs, principles and the architecture. It is informative, not part of the normative specification, and it is the target of references to Parts I–II such as [§2](#2-goals-non-goals-and-success-metrics) or [§6.3](#63-engine-strategy). The phases (Part IV), platform tracks (Part V), delivery (Part VI) and research appendix (Part VII) are in `plan.md` only.

## Part I — Context, scope and decisions

### 1. Context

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

### 2. Goals, non-goals and success metrics

**Goals**

1. **Same everywhere** — one config schema, one API shape, one event and analytics schema, one OSD/fingerprint protocol on every platform, proven by a shared conformance suite ([§S19](S19-conformance-suite.md)).
2. **Operator-grade protection** — Widevine, PlayReady, FairPlay, OpenCDM, ClearKey, OMA DRM and legacy Windows Media DRM where the platform allows; a CAS bridge for STBs; overt and covert fingerprinting; forensic-watermark hooks.
3. **Compliance as code** — TRAI DAS, India IT Rules 2021, FCC/CVAA, EU EAA/EN 301 549, Korean broadcasting rules, MovieLabs ECP and others as switchable profiles with automated tests and audit logs ([§S18](S18-compliance-profiles.md)).
4. **Analytics to any URL** — play, pause, forward, backward, pause-duration and play-duration logs per individual and per group, QoE, ads, compliance proofs and unconventional signals, delivered reliably (offline queue) to any number of configured sinks ([§S10](S10-analytics.md)).
5. **Total customisation** — theme tokens for colour, size, transparency, typography and motion; replaceable icons; configurable control layout; playback-bar artifacts such as a goal icon at the moment of a goal ([§S14](S14-ui-and-theming.md), [§S8](S08-timeline-markers-and-thumbnails.md)).
6. **Full ad stack** — pre-, mid- and post-roll via client-side (CSAI), server-side (SSAI) and server-guided (SGAI) insertion, plus pause ads and overlays ([§S9](S09-ads.md)).
7. **Best-in-class playback** — fast start, low rebuffering, low-latency live, every container and codec the device can decode, IPTV multicast on STBs.

**Non-goals (v1):** shipping proprietary CDMs or DRM porting kits; an encoder/packager product (we ship tooling around existing open-source packagers only); an OTT CMS, subscriber management system (SMS), billing or recommendations.

**Success metrics for v1.0** (measured with the reference streams and network traces of [§S19](S19-conformance-suite.md)):

| Metric | Target |
|---|---|
| Startup time (play intent → first frame), p50 | ≤ 1.0 s web/Android/Apple · ≤ 1.5 s smart TVs · ≤ 2.0 s 2017–2018 TVs |
| Rebuffering ratio on the reference traces | ≤ 0.5 % |
| Channel zap time, p50 | ≤ 1.0 s multicast IPTV · ≤ 1.8 s OTT live |
| Crash-free playback sessions | ≥ 99.9 % |
| Conformance vectors passing | 100 % on Tier-1 platforms · ≥ 95 % on Tier-2 |
| TRAI Schedule III fingerprint/OSD checklist ([§S18.1](S18-compliance-profiles.md#s181-india--trai-schedule-iii-in-trai-sch3)) | 100 % on the operator STB builds |
| Default UI accessibility | WCAG 2.2 AA; FCC §79.103 caption options; EN 301 549 clause 7 |
| Web bundle (gzip) | core + UI ≤ 120 KB without engine · ≤ 320 KB with the OpenPlayer MSE engine |

### 3. Decisions (ADR summary)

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

### 4. Principles

1. **One contract, many implementations.** If two platforms behave differently for the same vector, it is a bug in one of them or in the spec.
2. **Native where it counts.** Decoding, decryption, rendering and accessibility use platform facilities; we never fight the platform.
3. **The server enforces, the client reports.** The client's source is public and therefore untrusted for security decisions; entitlement, concurrency, geo-rules and forensic watermarking are enforced server-side; the client adds defence in depth (signed config and commands, tamper detection, proof logs).
4. **Compliance is code.** A regulation becomes a profile (config preset + locks + runtime guards + tests + audit evidence).
5. **Privacy by default.** Pseudonymous IDs, consent gating, data minimisation, no PII in URLs.
6. **Everything observable.** Every failure has an error code ([§S13](S13-errors.md)), a log record ([§S11](S11-logging-and-diagnostics.md)) and an analytics event ([§S10](S10-analytics.md)).
7. **Performance budgets are features.** Startup, zap time, memory, CPU and bundle size have budgets enforced in CI.
8. **Accessible by default.** Captions, audio description, sign-language windows and screen-reader support ship in the default UI.
9. **Extend through plugins, not forks.** DRM request filters, CAS bridges, ad providers, analytics adapters, overlay renderers and engines are plugins.
10. **Document and sample everything.** Each feature on each platform has a guide, an API reference and a runnable sample.

---

## Part II — Architecture

### 5. System overview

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

### 6. Package family, tiers and engine strategy

#### 6.1 Packages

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

#### 6.2 Support tiers

| Tier | Meaning | Platforms |
|---|---|---|
| 1 | Full feature parity; CI on every pull request; real-device lab weekly; release blocker | Chrome, Edge, Firefox, Safari (macOS/iOS/iPadOS); Android 7+; Android TV/Google TV; Fire OS; Samsung Tizen 2019+; LG webOS 2019+; iOS/iPadOS/tvOS; RDK-V and Linux operator STBs |
| 2 | Parity within platform limits; nightly CI; device lab monthly | macOS apps, visionOS, Windows, Xbox, Roku, Hisense VIDAA, Titan OS, Vizio, Chromecast receiver, Amazon Vega OS, Tizen/webOS 2017–2018, HarmonyOS NEXT, React Native, Flutter |
| 3 | Community-maintained; best effort | PlayStation (WebMAF), KaiOS, Whale/Foxxum, HbbTV OpApp, Linux desktop, Unity, Unreal, Qt, KMP, .NET MAUI, Capacitor, Electron/Tauri |

#### 6.3 Engine strategy

- **Managed engines** (our code fetches manifests and segments, runs ABR, feeds a decoder): OpenPlayer MSE engine (web/TV web runtimes), AVSampleBuffer engine (Apple DASH, APPLE-8), GStreamer `appsrc` path (multicast and advanced LINUX modes).
- **Delegated engines** (platform player streams; we orchestrate): Media3, AVPlayer, Shaka, hls.js, Tizen AVPlay, GStreamer `playbin3`, WinRT `AdaptiveMediaSource`, Roku `Video`, OHOS `AVPlayer`.
- Every engine implements the same adapter contract ([§S5](S05-engine-adapter-contract.md)). Features that need engine hooks (custom ABR, segment-level CMCD, in-band events, A/B watermark URL rewriting) declare a **capability flag**; the spec says what to do when a capability is missing (degrade, emulate or refuse), so behaviour is predictable everywhere.

### 7. Internal module model (identical in every package)

| # | Module | Responsibility | Talks to |
|---|---|---|---|
| 1 | `Player` | Public facade, lifecycle, event dispatch | all |
| 2 | `ConfigManager` | Load, layer, validate, verify signature, template macros, hot-apply ([§S4](S04-configuration.md)) | all |
| 3 | `PlatformServices` | HTTP, storage, crypto, device identity, display, input, accessibility, clock | all |
| 4 | `SourceResolver` | Detect format, pick engine by capability and config, sideload tracks | Engine, Drm |
| 5 | `EngineAdapter` + engines | Normalised commands/events ([§S5](S05-engine-adapter-contract.md)) | StateMachine, Drm, Tracks |
| 6 | `PlaybackStateMachine` | Single source of truth for state and timing ([§S3](S03-playback-state-machine.md)) | Analytics, UI, Ads |
| 7 | `TrackManager` | Video/audio/text track lists, preferences, ABR policy | Engine, UI |
| 8 | `DrmManager` | Key-system selection, license pipeline, renewals, key status, HDCP policy, session pool, CAS bridge ([§S6](S06-drm.md)) | Engine, Network |
| 9 | `OverlayEngine` | Command validation, scheduling, layout, motion, rendering bridge, tamper guard, proof logging ([§S7](S07-overlays.md)) | Command, Engine metadata, Policy, Analytics |
| 10 | `CommandChannel` | EMM-class out-of-band transport, signature checks, acks ([§S12](S12-command-channel.md)) | Overlay, Player, Config, Timeline |
| 11 | `TimelineManager` | Markers, chapters, ad markers, heatmap, live UTC mapping ([§S8](S08-timeline-markers-and-thumbnails.md)) | UI, Engine metadata, Command |
| 12 | `ThumbnailManager` | Sprite/tile/BIF/VTT thumbnail resolution and caching ([§S8](S08-timeline-markers-and-thumbnails.md)) | UI |
| 13 | `AdsManager` | CSAI, SSAI, SGAI, VAST/VMAP, tracking, OMID bridge, ad policies ([§S9](S09-ads.md)) | Engine, StateMachine, Timeline, Analytics |
| 14 | `AnalyticsEngine` | Event capture, metric computation, QoE, sinks, persistent queue ([§S10](S10-analytics.md)) | StateMachine, all modules |
| 15 | `Logger` / `Diagnostics` | Structured logs, ring buffer, remote upload, stats overlay, crash hooks ([§S11](S11-logging-and-diagnostics.md)) | all |
| 16 | `PolicyEngine` | Compliance locks, parental control, rating cards, concurrency heartbeats, kill switch ([§S18](S18-compliance-profiles.md)) | Config, Overlay, Player |
| 17 | `CaptionsManager` | Text track parsing/rendering and user caption styles ([§S15](S15-accessibility.md)) | Engine, UI |
| 18 | `LiveTvManager` | Channel list, zapping with preload, EPG hooks, timeshift, multicast | Engine, Drm |
| 19 | `OfflineManager` | Downloads, persistent licenses, storage quotas | Engine, Drm |
| 20 | `PluginRegistry` | Registration and lifecycle of plugins | all |
| 21 | `UI` (optional) | Default skin built from design tokens ([§S14](S14-ui-and-theming.md)) | Player |

Rules: modules communicate through typed interfaces and an internal event bus; only `EngineAdapter` touches the engine; only `PlatformServices` touches platform APIs outside the engine and the UI; every module is unit-testable with fakes.

### 8. Runtime flows

**F1 — Create and load**
1. `OpenPlayer.create({config, container, plugins})` → `ConfigManager` loads layers ([§S4.3](S04-configuration.md#s43-remote-config-and-signatures)); a remote config is fetched with a timeout and its JWS signature verified; on failure it falls back to the last-known-good cached copy, then the bundled copy.
2. `PlatformServices` probes capabilities (codecs, key systems, HDR, decoder limits) and caches them.
3. `CommandChannel` connects if enabled; `AnalyticsEngine` restores its persistent queue and emits `player_init`.
4. `load(source)` → `SourceResolver` detects the format and picks an engine → `DrmManager` pre-selects a key system ([§S6.3](S06-drm.md#s63-key-system-selection-normative)) → the engine loads the manifest → tracks are published → state `ready` and the `load()` promise resolves ([§S3](S03-playback-state-machine.md) rule 9). With `playback.autoplay` the player then starts on its own (`buffering`, then `firstframe` and `playing`); without it, it waits in `ready` for `play()`.

**F2 — DRM license:** engine/CDM emits a challenge → `DrmManager` builds the request (templated URL, headers, token provider, request filter plugins) → HTTP with retries and failover → response filters → `session.update` → key statuses → policy applied ([§S6.5](S06-drm.md#s65-key-status-and-output-policy)).

**F3 — In-band overlay (ECM-class):** engine surfaces a timed event (DASH `emsg`/EventStream, HLS `EXT-X-DATERANGE`, ID3, TS private section) → `OverlayEngine` checks scheme and signature → schedules at the event's media time → renders → logs proof → acks if requested.

**F4 — Out-of-band command (EMM-class):** `CommandChannel` receives an envelope → verifies JWS, expiry, sequence and target → dispatches (overlay, message, tune, block, config refresh, log upload, marker) → acks `received`, then `displayed`/`completed`.

**F5 — Analytics:** state changes → event → enrichment (envelope, ids, groups, consent) → per-sink filter and sampling → batch → HTTP POST with gzip → persistent queue and exponential backoff on failure → server dedupes by `event_id`.

**F6 — Client-side mid-roll:** VMAP break due → VAST prefetched (wrappers resolved) → at the break offset the content is paused and its position stored → ad media plays (separate element/pipeline where the platform allows) → tracking pixels fire → content resumes; snapback rules apply when seeking over unplayed breaks.

**F7 — Channel zap:** key press → `LiveTvManager` uses the pre-warmed manifest, license session and first segment of the adjacent channel → engine switches → zap time measured from key press to first frame.

**F8 — Config refresh:** timer or `config.refresh` command → fetch with `If-None-Match` → verify → diff → hot keys applied immediately, the rest on the next `load()` → `config:updated` event.

### 9. Repository layout and toolchains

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
