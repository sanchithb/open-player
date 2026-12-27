---
id: "S19-conformance-suite"
title: "S19. Conformance suite"
sidebar_label: "S19. Conformance suite"
sidebar_position: 19
slug: "/s19-conformance-suite"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S19. Conformance suite") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S19. Conformance suite

## S19.1 Layout and vector format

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

Selection events (`audiotrackchange`, `texttrackchange`, `videoqualitychange` with reason `manual`) fire when the player makes the selection and the engine applies it later, so a vector that checks the engine's requests after a selection first waits for the engine's `tracks` update, and one whose final state follows a track switch waits for `playing` (switching audio may rebuffer briefly). A vector that observes work due at `create()` or at the current instant uses `clock: virtual`: with `clock: real`, such work can land before or after the `player.create` response. A vector without `seed` must not depend on random values, and a vector that templates a device fact some platforms do not know ([§S4.5](S04-configuration.md#s45-macros-endpoint-templating) `device.model`) gives a fallback.

**Results and the pass rate** (normative). Each vector run ends as `passed`, `failed`, `not-applicable` or `error` (a harness or infrastructure fault; the run is repeated). Each platform publishes a **capability matrix**, `conformance/capabilities/<platform>.json`, listing for every engine and compliance profile the capabilities that are **required** and those that are **optional**. A vector is `not-applicable` only when the agent lacks a capability that the matrix marks optional; lacking a required capability makes the vector `failed`, never skipped. The pass rate is `passed / (total − not-applicable)`. The release gate (Tier 1: 100 %, Tier 2: ≥ 95 %) also requires that no vector of a required capability is skipped, quarantined or failing; a quarantined vector (plan Part VI.3 flake policy) counts as failed for release decisions. Coverage of optional capabilities is reported separately. A vector is also `not-applicable` when its `platforms` list excludes the agent's platform. Reference and test agents publish a matrix with a `package` member; the runner uses the matrix that matches the agent's platform and package, else the platform's matrix without a package. A product matrix covers every runtime of its package — for `@openplayer/web`, every browser: capabilities that some runtimes lack (MSE formats, native HLS) are optional, and the run script holds a per-runtime floor (`conformance/scripts/e2e-web.mjs`) so that no runtime loses a capability unnoticed. Real-playback vectors require `realMedia`, `format:dash`, `format:hls` or `format:progressive`, and, for an engine-specific check, `engineFormat:<engine>.<format>` (for example `engineFormat:shaka.hls`); DRM vectors require `keySystem:clearkey` or `keySystem:hls-aes-128`, and scripted filter vectors `testPlugins` (the agent registers the test plugin `test-drm-filters`, options `types`, `requestHeaders`, `responseBodyBase64`, `responseHeaders`).

## S19.2 Harness protocol (conformance agent)

Every package ships a **conformance agent**: a minimal app embedding the package that connects to the runner over WebSocket (`wss://<runner>:7700/agent`, JSON-RPC 2.0).

| Method | Purpose |
|---|---|
| `agent.hello` → `{package, version, specVersion, platform, model, capabilities}` | registration; vectors whose `requires` the agent lacks are reported `skipped`, never `passed` |
| `player.create {config, host}` · `player.destroy` | lifecycle |
| `player.call {method, args}` | any public API method ([§S2](S02-public-api.md)) |
| `events.subscribe {types}` → `event` notifications | player events |
| `capture.analytics` · `capture.logs` · `capture.acks` | the agent points every sink at an in-process capture sink and returns what it captured |
| `screenshot {region: video \| screen}` → PNG | golden comparisons (clear content only; protected video is black by design) |
| `overlay.rects` | current overlay rectangles (used where no screenshot path exists) |
| `clock.advance {ms}` | virtual clock for the overlay scheduler and analytics timers |
| `input.key {key}` | remote/keyboard injection |
| `net.profile {trace}` | in-agent shaping where possible; otherwise the runner shapes through `op-netem` ([§S19.5](#s195-network-traces-and-shaping)) |
| `reset` | clears storage, caches, queues and persisted commands |
| `player.create {config, host, harness}` — the `harness` member | test hooks that never exist in production builds: `seed` ([§S1](S01-conventions.md)), `clock` (`virtual` \| `real`), `now` (virtual wall-clock start), `deviceId`, `view` (`{width, height}`), `fixedTextMetrics`, `engine: "scripted"` |
| `engine.emit {events}` | with `harness.engine: "scripted"`, injects normalised engine events ([§S5](S05-engine-adapter-contract.md)) in order, so the state machine, analytics and errors are tested on every platform without media (capability `scriptedEngine`). One `engine.emit` applies its events in order, each to completion; asynchronous work an event starts (a license request after a `drm` challenge, a token-provider call) continues only after the whole batch was applied, and its notifications still precede the `engine.emit` response unless that work waits on a timer or the network |
| `view.resize {width, height}` | resizes the player view |
| `net.mock {routes}` · `capture.requests` | serves canned HTTP responses for matching URLs and returns the requests the player sent (method, URL, headers, body), so macros, retries and URL privacy rules are observable; a route's `urlPattern` uses the [§S4.4](S04-configuration.md#s44-device-overrides-and-rollouts) portable regex subset with search semantics |
| `errors.map {source, platformCode, httpStatus?, context?}` → error object | runs the platform's error-mapping table ([§S13.2](S13-errors.md#s132-platform-error-mapping-normative-examples-each-platforms-p1-owns-the-complete-table)) (capability `errorMapping:<source>`) |
| `capture.state` → `{state, context, isStarting, position, generation}` | snapshot of the state machine ([§S3](S03-playback-state-machine.md)) |

**Fixed text metrics.** With `harness.fixedTextMetrics`, every code point advances 0.6 × the font size, a line is 1.2 × the font size, and there is no kerning or shaping. Overlay boxes, and therefore seeded random positions, are then identical on every platform, so rectangles can be compared with the 1 % tolerance of [§S19.4](#s194-golden-screenshots); screenshots still use per-platform goldens.

**Virtual clock.** With `clock: virtual`, timers of the overlay scheduler, state machine ([§S3](S03-playback-state-machine.md) rules 2–3), analytics (heartbeats, batching) and command channel run on a clock that moves only by `clock.advance`; `clock.advance {ms}` fires every timer due in that span in time order and returns after the resulting events have been emitted. Media playback, when a real stream is used, still runs in real time. Work due at the current virtual instant (an overlay shown through the API, the first fingerprint at the first frame) runs at the next `clock.advance` (0 ms is enough); token-provider delays, mocked network delays and request timeouts also use the harness clock.

**Handshake and protocol details.** The runner is the JSON-RPC client and calls `agent.hello` first; the result also carries `kind` (`product` \| `reference`), `family`, `formFactor`, `osVersion` and `engines`. An agent sends the notifications that a request causes before that request's response. `player.call` accepts `{await: false, callId}`, and the outcome then arrives as the notification `call.settled`. Protocol errors use codes −32000 to −32006 (player error, no player, player exists, capability missing, unknown API method, not supported, agent timeout). Further `harness` hooks: `platformDefaults`, `tokenProviders`, `profiles` and `view.scaling` (the scaling mode for `videoContentRect`). With the scripted engine, the [§S5](S05-engine-adapter-contract.md) `request.type` is carried as `requestType`, a `drm` challenge as `challengeBase64`, the natural video size is `variantchange.to` once the first frame was shown, and `loading → ready` needs both `manifestloaded` and `tracks`. Methods, parameters and the capability vocabulary are defined in `schemas/conformance/harness-protocol.schema.json`.

**Real media.** In a vector, every string of the form `local:/<path>` (source, configuration, host, call arguments, steps and expectations; not notes) is resolved against the runner's media base URL ([§S19.3](#s193-reference-streams)), so a vector selects a fault by naming it in the path (`local:/fault/status=404/streams/…`). With real media, the runner adds the media server's request log to `capture.requests` (the log is cleared before each vector; a request reported by both counts once), and an applicable vector whose media server cannot be reached ends as `error`. Every `local:` URL of a vector lives in that vector's own URL space: the runner puts it under the server's prefix `/fault/id=<vector id>`, merged with any fault prefix of the base or of the URL into one (the server reads one prefix), so no browser cache can serve one vector's media to another. An `id` alone applies no fault.

A plain-JVM reference agent (`packages/android/conformance-agent-jvm`, Kotlin core without Android) runs every vector that needs no media on any machine with a JDK; it reports platform `android`, form factor `mobile` and model `jvm-reference`, and its capability matrix is `conformance/capabilities/jvm-reference.json`. A Swift reference agent (`packages/apple`, executable `openplayer-conformance-agent`, OpenPlayerCore without AVFoundation) runs the same vectors on any machine with a Swift 6.2 or later toolchain (Windows, Linux, macOS); it reports platform `ios`, family `apple`, form factor `mobile` and model `swift-reference`, and its capability matrix is `conformance/capabilities/swift-reference.json`.

Command vectors use a per-vector command server in the runner (`cmd:ws`, `cmd:sse`, `cmd:poll`, `cmd:acks`, `cmd:keyset`) that signs commands with the test keys of `conformance/fixtures/keys`; agents report what they draw through `overlay.rects` and `capture.acks`. The overlay and command capabilities are optional, so agents without the WEB-3 modules report those vectors not applicable.

Per platform: Playwright drives the web agent in Chromium, Firefox and WebKit, plus real Safari on Mac hardware and Edge on Windows (PlayReady). Android and Android TV agents are instrumented apps (emulators in CI, devices in the lab). Apple agents are XCUITest host apps (Simulator in CI, which has no FairPlay; devices in the lab). Tizen (`.wgt`), webOS (`.ipk`), Roku (sideloaded; keys via ECP), Windows (MSIX), Linux (CLI agent on reference STBs) and HarmonyOS (`.hap`) agents are installed by the lab scheduler and connect over the lab LAN.

## S19.3 Reference streams

`streams.json` lists every stream with ID, URL, format, codecs, DRM, features and licence. BE-7 generates them from openly licensed films (Blender Foundation's *Big Buck Bunny*, *Sintel* and *Tears of Steel*, CC BY) and adds public test assets (DASH-IF test vectors and LiveSim2, Apple's HLS examples), each used under its own terms. Until those recipes run, G1 uses synthetic, licence-free streams (CC0-1.0) that `tools/test-streams` generates from FFmpeg test sources: clear DASH and HLS (fMP4 and TS) with a three-rung ladder, two audio languages and forced subtitles, progressive MP4, ClearKey DASH in `cenc` and `cbcs`, HLS AES-128 and a thumbnail sprite. FFmpeg packages clear media only; the tool's own Common Encryption packager (`tools/test-streams/lib/cenc.mjs`, ISO/IEC 23001-7) encrypts the ClearKey streams, so their bytes do not depend on the FFmpeg version: `cenc` is AES-CTR with 8-byte per-sample IVs, `cbcs` AES-CBC with a constant IV, pattern 1:9 for video and whole blocks for audio; H.264 subsamples keep each NAL unit's length prefix and header clear, protect slice data in whole 16-byte blocks and leave non-VCL NAL units clear, and AAC is encrypted whole. A catalogue `url` of the form `local:/<path>` names a resource on the local media server; runners resolve it by appending `<path>` to the server's base URL (its origin, optionally followed by `/fault/<spec>`), given by the runner option `--media-origin` (default `http://127.0.0.1:8700`).

| Dimension | Coverage |
|---|---|
| Formats | DASH (SegmentTemplate `$Number$`/`$Time$`, SegmentTimeline, SegmentBase, SegmentList, multi-period); HLS (TS, fMP4, byte ranges, discontinuities, I-frame playlists); LL-HLS; LL-DASH; MSS; progressive MP4/WebM/MP3; MPEG-TS over UDP/RTP multicast |
| Video | H.264 (Baseline to High), HEVC Main/Main10, AV1 Main, VP9 profiles 0/2; VVC in G6 |
| HDR | HDR10, HDR10+, HLG, Dolby Vision profiles 5 and 8.1 |
| Audio | AAC-LC, HE-AAC v1/v2, AC-3, E-AC-3 (incl. JOC/Atmos), AC-4, Opus, FLAC; MPEG-H in G6 |
| Protection | clear; ClearKey `cenc` and `cbcs`; Widevine, PlayReady, FairPlay (lab-only license services, [§S6.12](S06-drm.md#s612-drm-conformance-vectors)); multi-key; key rotation; clear lead |
| Text | WebVTT, IMSC 1.1 text and image, EBU-TT-D, CEA-608/708, DVB subtitles and Teletext (TS) |
| Events | overlay events in every carriage of [§S7.5](S07-overlays.md#s75-delivery-channels); markers; SCTE-35 (DASH and HLS forms); HLS interstitials; DASH alternative MPD |
| Thumbnails | all five sources of [§S8.4](S08-timeline-markers-and-thumbnails.md#s84-thumbnails-sprite-control-for-scrubbing) |
| Ads | sample VAST/VMAP server with error, wrapper, pod, skip and companion cases (BE-7) |

## S19.4 Golden screenshots

- Rectangle checks are mandatory everywhere. Random layouts use the vector seed and, for text, the fixed text metrics of [§S19.2](#s192-harness-protocol-conformance-agent), so expected rectangles are identical on every platform (tolerance: 1 % of the reference box).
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

## S19.5 Network traces and shaping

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

## S19.6 Compatibility tables (device workarounds)

`compat/<platform>/<id>.json` holds one workaround per file:

```json
{ "id": "tizen-2017-recreate-mediakeys", "platform": "tizen",
  "match": { "osVersion": { "lt": "4.0" }, "model": { "regex": "^(UE|QE)..M" } },
  "flags": { "drm.compat.recreateMediaKeysOnLoad": true },
  "reason": "MediaKeys cannot be re-attached after a source change on 2017 models",
  "evidence": "conformance/vectors/drm/mediakeys-reuse.json", "added": "2027-03-01", "reviewBy": "2027-09-01" }
```

- Workarounds load as platform defaults (precedence layer 2, [§S4.2](S04-configuration.md#s42-precedence-lowest--highest)) and are listed in `capability_report`.
- Every workaround has a vector that fails without it.
- Workarounds are reviewed every 6 months and deleted when their devices leave the support matrix.

## S19.7 ABR regression and trace replay

1. **Reference implementation.** The TypeScript ABR in `@openplayer/abr` is normative. The Kotlin, Swift and C++ ports must reproduce it.
2. **ABR decision vectors** (`conformance/abr/*.json`). Each vector is a sequence of `{ladder, bufferSec, throughputSamples[], droppedFrames, caps}` inputs with the expected rung choices. Every port must match all of them, using a fixed iteration order and rounding bitrates to 1 kbps before comparing.
3. **Trace replay on every commit.** `@openplayer/abr-sim`, a Sabre-style simulator, runs every built-in algorithm over the trace corpus with the reference ladders. The gate:
   - No regression above 2 % versus `main` in median `qoe_lin`, rebuffer ratio or switch count.
   - `dynamic` must beat `bba` on median `qoe_lin`.
4. **Weekly end-to-end runs.** 20 traces on real browsers and devices under `op-netem` or Mahimahi, measuring startup, rebuffering, switches and OP-QoE.
5. **Default changes.** Changing a default requires a randomized trial on real traffic (`experiments` with `unit: session`, [§S5.1](S05-engine-adapter-contract.md#s51-adaptive-bitrate-abr) rule 6), because trace simulation is biased (R1 #4, #7).

## S19.8 External test suites

- DASH-IF conformance software and test vectors
- Apple `mediastreamvalidator` and `hlsreport` on the HLS streams we produce
- W3C web-platform-tests for MSE/EME, as a sanity check of TV browsers
- CTA WAVE device playback capabilities tests (CTA-5003) on TV browsers
- HbbTV test suite (`hbbtv` profile)
- IAB VAST validation and OM SDK validation tooling
- Roku certification checklist and static analysis
- Samsung and LG app certification checklists
- Google TV / Android TV app-quality guidelines
- Accessibility tooling: axe-core, the Android Accessibility Test Framework and Xcode accessibility audits ([§S15](S15-accessibility.md))

## S19.9 Performance budgets

`perf/budgets.json` sets budgets per platform and device class:
- startup (p50/p95), zap time and seek latency
- peak and steady-state memory. TV classes: JS heap ≤ 150 MB on 2017 TVs; Tizen within Samsung's per-model memory classes; Roku ≤ 75 % of the `roAppMemoryMonitor` limit.
- CPU at 1080p
- overlay frame time: a ticker costs ≤ 2 ms per frame on 2019 TVs
- web bundle size ([§2](plan-context.md#2-goals-non-goals-and-success-metrics))

Pull-request CI fails on a regression above 5 % against `main`. Device budgets run nightly in the lab.
