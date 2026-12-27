---
id: "S02-public-api"
title: "S2. Public API"
sidebar_label: "S2. Public API"
sidebar_position: 2
slug: "/s02-public-api"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S2. Public API") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S2. Public API

## S2.1 Language-neutral IDL (TypeScript notation)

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
| `ConfigApi` | `get()` (the configuration including deferred values), `configure(patch)` → `{applied: pointer[], deferred: [{pointer, apply: next-load \| restart}], rejected: [{pointer, code: 7001 \| 7006, reason}]}` (each array in [§S1](S01-conventions.md) member order of `pointer`, whatever the member order of the patch; a rejected patch fires `config:error {code, reason, rejected}`), `refresh()`, `getLocks()` |
| `DrmApi` | `getKeySystem()`, `getSecurityLevel()`, `getHdcpLevel()`, `prefetchLicense(source)`, `setRequestFilter(fn)`, `setResponseFilter(fn)`, `listOfflineLicenses()`, `removeOfflineLicense(id)` |
| `OverlayApi` | `show(cmd)` → handle, `update(id, patch)`, `hide(id)`, `clear(filter?)`, `list()`, `setAppScreen(name)` (player, menu, epg, settings, other — recorded in proofs, [§S7.13](S07-overlays.md#s713-proof-of-display-record)) |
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

## S2.2 Events (`PlayerEvents`)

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
| Diagnostics | `error {code,...}` ([§S13](S13-errors.md)) · `warning` · `config:updated {applied}` · `config:error` · `analytics:flush {sink,count,ok}` · `stall:recovery {step, attempt}` · `stall:recovered {step, attempts}` |

Event payload details: `ratechange {rate}`, `volumechange {volume, muted}`, `cue {trackId, cues}`, `metadata` = the engine event without `type` and `generation`, `livelatency {sec}`; each fires once per actual change.

## S2.3 Language mapping

| Concept | TypeScript | Kotlin | Swift | C ABI (`openplayer.h`) | BrightScript | ArkTS |
|---|---|---|---|---|---|---|
| Async | `Promise` | `suspend fun` + Java callback overloads (`@JvmOverloads`, `CompletableFuture` helpers) | `async throws` | function + completion callback `op_done_cb(op_result_t, const char* json, void* user)` | write a field, observe `result` field | `Promise` |
| Events | `on()/once()` returning an unsubscribe function | `events: SharedFlow<PlayerEvent>` + `addListener(PlayerListener)` | `events: AsyncStream<PlayerEvent>` + Combine `eventsPublisher` | `op_player_set_event_cb(p, cb, user)`; payload = UTF-8 JSON | `observeField("event", …)`; event = assocarray | `on(type, cb)` / `off()` |
| Errors | `OpenPlayerError extends Error` | `OpenPlayerException : Exception` | `struct OpenPlayerError: Error` | `op_error_t {code, json}` | `error` field (assocarray) | `OpenPlayerError` |
| Config/complex types | generated interfaces | generated `@Serializable` data classes | generated `Codable` structs | JSON strings (ABI-stable) | assocarrays | generated interfaces |
| Threading | main thread; engine work in workers where available | main-thread API; internal coroutines (`Dispatchers.Default`/`IO`) | `@MainActor` API; internal actors | thread-safe handle; callbacks on an internal event thread unless `op_set_callback_executor` is set | render thread + Task nodes | main thread; workers/taskpool internally |

**Kotlin specifics** (normative for the Kotlin packages). `Source` and configuration documents are JSON-backed values with typed constructors, so `loadstart {source}` repeats the application's own document. The player and its engines run on one `PlayerLoop` — the main looper on Android — and engines call back and emit on that thread; optional engine members (`recover`, request filters, `addTextTrack`, ABR algorithms) are separate interfaces. Return values follow the IDL of [§S2.1](#s21-language-neutral-idl-typescript-notation) in every language: `config.refresh()` resolves to `{updated}` and `overlays.show()` to a handle carrying the overlay `id`.

**Swift specifics** (normative for the Swift packages). As in Kotlin, `Source` and configuration documents are JSON-backed values with typed initialisers (one takes the generated `OpenPlayerSchema.Source`), so `loadstart {source}` repeats the application's document. Every API type is `@MainActor`; the player and its engines run on one `PlayerLoop` on the main actor, and engines hop back to it before emitting. `events` returns a new `AsyncStream<PlayerEvent>` on each access, `addListener` returns an `Unsubscribe`, and `eventsPublisher` exists where Combine does. Optional engine members are separate protocols (`RecoverableEngine`, `FilterableEngine`, `SideloadingEngine`, `AbrAlgorithmEngine`). Synchronous IDL methods are `throws` (`9010` on a destroyed player); asynchronous ones are `async throws`.
