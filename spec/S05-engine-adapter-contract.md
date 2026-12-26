---
id: "S05-engine-adapter-contract"
title: "S5. Engine adapter contract"
sidebar_label: "S5. Engine adapter contract"
sidebar_position: 5
slug: "/s05-engine-adapter-contract"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S5. Engine adapter contract") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S5. Engine adapter contract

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
| `playing` · `paused` · `waiting` · `seeking{to}` · `seeked{position}` · `timeupdate{position}` · `ratechange` · `volumechange` · `ended` | —; an engine that reports positions periodically sends the current position before `waiting` when it moved since its last report, so the [§S3](S03-playback-state-machine.md) rule-2 debounce counts from the real last advance |
| `request` | `requestType: manifest\|init\|segment\|license\|certificate\|key\|thumbnail\|other, url, status, startTs, ttfbMs, durationMs, bytes, fromCache, cdnHost, cmsd?` |
| `metadata` | `source: emsg\|eventstream\|daterange\|id3\|scte35\|tsprivate\|interstitial, scheme, value, id, startTime, endTime?, utc?, payload`; per source: `daterange` — one event per tag when the playlist loads, `scheme` = `CLASS` or `urn:openplayer:hls:daterange`, `startTime` = START-DATE minus the wall-clock time of position 0, `payload` = every attribute as strings; `id3` — `scheme` = frame ID, `value` = description or owner; `scte35` — `scheme` = `urn:scte:scte35:2013:bin`, `payload` = the decoded splice command as JSON; `emsg` and `eventstream` — `payload` = message data in base64 |
| `cues` | `trackId, cues[]` |
| `drm` | `kind: challenge\|keystatus\|expiration\|error, …` |
| `bandwidth` | `estimateKbps` |
| `latency` | `latencySec` (live) |
| `error` | `code (§S13), platformCode, message, fatal` |

Every engine MUST convert the in-band events it can see into `metadata` with `startTime` on the presentation timeline and, when derivable, `utc` (from `EXT-X-PROGRAM-DATE-TIME` or DASH `availabilityStartTime` + period start + presentation time).

Contract details (normative): every engine event carries the `generation` of the `load()` that produced it ([§S3](S03-playback-state-machine.md) rule 14). `load()` emits `manifestloaded` and `tracks`, then resolves; it rejects with an engine error. An engine error with code `2002` makes the player try the next engine. Engines state their preference for a source with `EngineFactory.canPlay(info)`: 0 means it cannot play it, and by convention 100 means native-preferred, 50 MSE and 10 last resort; `playback.engine: "auto"` orders engines by this score, registration order breaking ties, and unknown engine IDs are logged and skipped. Optional adapter methods: `recover(step, attempt)` (without it the player emulates the [§S3](S03-playback-state-machine.md) rule-3 ladder with seeks) and `addTextTrack`. Engines receive `EngineServices {platform, clock, log, mapError(input, table?), config}`. Engines with request filters get `streaming.requestHeaders`, `Source.headers` and `streaming.urlTokens.query` expanded on every manifest, init and segment request; other engines get headers expanded once at load, and an engine that cannot apply headers (the native element) logs that it ignores them. The TypeScript contract is `packages/js/core/src/engine/types.ts`.

## S5.1 Adaptive bitrate (ABR)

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
4. **Caps after the algorithm:** `maxHeight`, `maxBitrateKbps`, `capToViewport` (≤ view size × device pixel ratio, next rung up allowed), DRM security and HDCP caps ([§S6.5](S06-drm.md#s65-key-status-and-output-policy)), data saver (when active, rungs taller than 480 px are excluded), `eco` (cap to the display resolution, prefer hardware-decodable codecs), and `minSwitchIntervalSec` between up-switches. Delegated engines receive the caps through `AVPlayerItem.preferredPeakBitRate`/`preferredMaximumResolution`, `AdaptiveMediaSource.DesiredMaxBitrate`, AVPlay `ADAPTIVE_INFO`, webOS `mediaOption.adaptiveStreaming.maxWidth/maxHeight`, `adaptivedemux2` `max-bitrate`/`max-video-height`, and the Roku equivalents pinned in ROKU-1.
5. **Low-latency catch-up:** playback rate between `lowLatency.minSlowDownRate` and `maxCatchUpRate` steers latency towards `targetLatencySec`.
6. **Evaluation:** `experiments` with `unit: session` assign the algorithm per session and log the arm with every event, so algorithm changes are judged by randomized trials on real telemetry, not by trace replay alone (R1 #4, #7). Trace replay ([§S19.7](S19-conformance-suite.md#s197-abr-regression-and-trace-replay)) is the regression gate.
