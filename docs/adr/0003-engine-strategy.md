---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0003: Engine strategy"
sidebar_label: "0003 Engine strategy"
---

# ADR 0003: Engine strategy

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

Every package needs a media engine that fetches manifests and segments, adapts the bitrate, decrypts and decodes. Platforms differ: Android has Media3, Apple has AVPlayer (and FairPlay only through it), Linux has GStreamer, Windows has WinRT `AdaptiveMediaSource`, Tizen has AVPlay next to MSE, Roku has only its `Video` node, and browsers offer MSE/EME to whichever JavaScript engine runs on top. Do we write our own engines, wrap existing ones, or standardise on one open-source engine?

## Decision Drivers

- Best-in-class playback: fast start, low rebuffering, low-latency live, every format the device can decode (goal 7, [§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)).
- DRM reaches hardware security only through the platform's own pipeline ([ADR 0004](0004-drm-via-platform-cdms.md)); FairPlay content keys can only be delivered to `AVURLAsset`/`AVFragmentedAsset` ([§S6.9](../../spec/S06-drm.md#s69-per-system-notes)).
- Control where it matters most: on web and TV web runtimes the player itself decides ABR, CMCD, in-band event handling, A/B watermark URL rewriting and TV-specific workarounds.
- Features must ship before a new engine reaches parity.
- Predictable behaviour when an engine lacks a feature.
- Web bundle budget: ≤ 320 KB gzip with the OpenPlayer MSE engine ([§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)).

## Considered Options

1. **Build our own engine everywhere** (managed streaming on every platform).
2. **Wrap existing engines everywhere**, keeping Shaka Player (or hls.js) permanently as the web engine.
3. **Shaka Player everywhere**, embedding a JavaScript runtime or web view on native platforms.
4. **Wrap the strongest engine of each platform, and build the OpenPlayer MSE engine for web and TV web runtimes, bootstrapped by a Shaka adapter.**

## Decision Outcome

Chosen option: **4**, because it uses the engine each platform's DRM and certification expect, and it keeps full control on the web and TV web runtimes, where engine behaviour differs most.

- **Delegated engines** (the platform player streams; OpenPlayer orchestrates): Media3 on Android, AVPlayer on Apple, GStreamer `playbin3` on Linux, WinRT `AdaptiveMediaSource` on Windows, AVPlay on Tizen, the Roku `Video` node, OHOS `AVPlayer`, and Shaka and hls.js on the web ([§6.3](../../spec/plan-context.md#63-engine-strategy)).
- **Managed engines** (our code fetches, runs ABR and feeds a decoder): the OpenPlayer MSE engine in TypeScript, the AVSampleBuffer engine for clear and ClearKey DASH on Apple (APPLE-8), and the GStreamer `appsrc` path for multicast and advanced LINUX modes.
- On the web, the Shaka adapter ships first (WEB P1–P3 are the reference implementation, G1.1). In WEB-8 the OpenPlayer MSE engine reaches vector parity and becomes the default (`playback.engine.web: auto`); Shaka remains the fallback.
- Every engine implements one adapter contract with normalised commands and events and declares **capability flags**; the specification defines the fallback for each missing capability: degrade, emulate or refuse ([§S5](../../spec/S05-engine-adapter-contract.md)).

### Consequences

- Good, because each platform plays through the engine its DRM, hardware decoders and store certification are built for; most commercial SDKs also wrap Media3 and AVPlayer on mobile.
- Good, because the web gets its own ABR, CMCD, in-band events and watermark hooks without waiting for upstream projects.
- Good, because features ship on the Shaka adapter while the MSE engine is built.
- Bad, because delegated engines that run their own ABR (AVPlayer, Roku, Tizen AVPlay, WinRT, GStreamer `adaptivedemux2`) only accept caps; the OpenPlayer ABR algorithms apply to managed engines and Media3 ([§S5.1](../../spec/S05-engine-adapter-contract.md#s51-adaptive-bitrate-abr)).
- Bad, because two web engines are maintained until WEB-8, and Shaka stays as the fallback afterwards.
- Bad, because protected content on Apple always plays through AVPlayer from HLS; DASH on Apple is limited to clear and ClearKey content.
- Bad, because platform engine bugs become our problem; they are handled with device workarounds in compatibility tables, each backed by a vector ([§S19.6](../../spec/S19-conformance-suite.md#s196-compatibility-tables-device-workarounds)).

### Confirmation

- The same conformance vectors run against every engine; vectors that need a capability an engine lacks are judged against the platform's capability matrix ([§S19.1](../../spec/S19-conformance-suite.md#s191-layout-and-vector-format)).
- WEB-8 acceptance: the MSE engine passes 100 % of the Shaka-engine vectors before it becomes the default.
- The TypeScript ABR in `@openplayer/abr` is normative; ABR decision vectors and trace replay gate every change ([§S19.7](../../spec/S19-conformance-suite.md#s197-abr-regression-and-trace-replay)).
- Bundle budgets are enforced in CI (WEB-9, [§S19.9](../../spec/S19-conformance-suite.md#s199-performance-budgets)).

## Pros and Cons of the Options

### Build our own engine everywhere

- Good, because ABR and networking would be identical everywhere.
- Bad, because FairPlay-protected content cannot play outside AVPlayer, Roku exposes no lower-level pipeline, and Tizen AVPlay and STB hardware planes are reached only through their own players.
- Bad, because the effort is far beyond the team and loses platform optimisations such as Media3 tunneling.

### Wrap existing engines everywhere (Shaka permanently on the web)

- Good, because it is the least work.
- Bad, because web behaviour (ABR, CMCD, in-band events, watermark hooks, TV quirks) would depend on another project's roadmap and APIs.

### Shaka Player everywhere

- Good, because one engine for many platforms.
- Bad, because native platforms would lose their hardware DRM and decoding paths (Widevine L1 needs Android `MediaDrm` with a secure surface; FairPlay needs AVPlayer), and Roku cannot run it.

### Strongest platform engine plus the OpenPlayer MSE engine (chosen)

- Good, because it combines platform-grade playback with control on the web.
- Bad, because capability differences must be specified and tested per engine.

## More Information

- Plan: [§6.3 Engine strategy](../../spec/plan-context.md#63-engine-strategy), [§7 Internal module model](../../spec/plan-context.md#7-internal-module-model-identical-in-every-package); WEB-1, WEB-8 and APPLE-8 in Part V of `plan.md`.
- Specification: [§S5 Engine adapter contract](../../spec/S05-engine-adapter-contract.md), [§S5.1 ABR](../../spec/S05-engine-adapter-contract.md#s51-adaptive-bitrate-abr), [§S6.9 Per-system notes](../../spec/S06-drm.md#s69-per-system-notes).
- Related: [ADR 0002](0002-four-main-implementations.md), [ADR 0004](0004-drm-via-platform-cdms.md), [ADR 0011](0011-shared-conformance-testing.md).
