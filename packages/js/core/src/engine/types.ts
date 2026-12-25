/**
 * Engine adapter contract (§S5): the normalised commands, events and capability flags every engine implements,
 * the DRM bridge engines call (§S5, §S6), and the request/response filter types (`networkHooks`).
 *
 * Rules made exact here (proposed spec text in the WEB-1 report, "Spec decisions"):
 *  - Every event an adapter emits carries `generation`, the value of the EngineLoadRequest that produced it
 *    (§S3 rule 14). Adapters use {@link EngineEventEmitter} so the tag is never forgotten.
 *  - The §S5 `request` event names its request type `requestType` (the member `type` is the event tag), as the
 *    harness protocol does (HarnessEngineRequest).
 *  - `load()` resolves after the manifest was parsed and the tracks were published; the adapter emits
 *    `manifestloaded` and `tracks` before it resolves. It rejects with an {@link EngineError}; code 2002 makes
 *    the SourceResolver try the next engine of the `playback.engine` list.
 *  - Optional adapter members beyond §S5: `recover()` (the §S3 rule-3 ladder; the facade emulates it with
 *    seeks when absent) and `setTextTrackVisibility()`.
 */
import type { Clock } from "../clock/virtual-clock.js";
import type { MapInput, MappingRule, MappingSource } from "../errors/mapping.js";
import type { ErrorSeverity, JsonObject, JsonValue } from "../types.js";
import type { LogLevel } from "../platform/services.js";
import type { PlatformServices } from "../platform/services.js";
import type { RecoveryStep } from "../state/state-machine.js";

/** Engine adapter identifier (§S2.1 EngineId): built-in IDs or kebab-case plugin IDs. */
export type EngineId = string;

/** Delivery format of a source (§S2.1 Source.type). */
export type SourceType = "auto" | "dash" | "hls" | "mss" | "progressive" | "mpegts-udp" | "rtp" | "rtsp" | "whep" | "local";
/** A detected format (never "auto"). */
export type MediaFormat = Exclude<SourceType, "auto">;
export const MEDIA_FORMATS: readonly MediaFormat[] = ["dash", "hls", "mss", "progressive", "mpegts-udp", "rtp", "rtsp", "whep", "local"];

/** Opaque platform view: HTMLElement / HTMLMediaElement on the web, a view or surface elsewhere (§S2.1). */
export type PlatformView = unknown;

/** Every capability flag of the §S5 table. An absent capability falls back as the table says. */
export interface EngineCapabilities {
  /** Our code runs ABR and fetching. Absent: engine ABR with caps only. */
  managedStreaming: boolean;
  /** Pluggable ABR algorithm. Absent: setAbrConstraints caps only. */
  customAbr: boolean;
  /** Request/response filters on manifests and segments. Absent: CMCD via query only, A/B watermark edge mode only. */
  networkHooks: boolean;
  /** Per-request timing events (`request`). Absent: QoE uses the engine bandwidth estimate only. */
  requestTimings: boolean;
  /** emsg / EventStream / DATERANGE / ID3 surfaced as `metadata`. Absent: out-of-band overlays only; 9003 logged once. */
  inbandEvents: boolean;
  /** SCTE-35 cues surfaced. Absent: SSAI via vendor tracking API only. */
  scte35: boolean;
  /** The engine plays HLS interstitials itself. Absent: AdsManager schedules interstitials. */
  nativeInterstitials: boolean;
  /** DRM key status events. Absent: policy degrades to conservative caps. */
  keyStatusEvents: boolean;
  /** HDCP level query. Absent: policy degrades to conservative caps. */
  hdcpQuery: boolean;
  /** Persistent licenses. Absent: policy degrades to conservative caps. */
  persistentLicenses: boolean;
  /** UDP/RTP input. Absent: channel not playable → 2002. */
  multicast: boolean;
  secureSurface: boolean;
  pip: boolean;
  trickPlay: boolean;
  lowLatency: boolean;
  textRenderingNative: boolean;
  cea608: boolean;
}

/** The flags of {@link EngineCapabilities} in §S5 table order. */
export const ENGINE_CAPABILITY_FLAGS = [
  "managedStreaming", "customAbr", "networkHooks", "requestTimings", "inbandEvents", "scte35", "nativeInterstitials",
  "keyStatusEvents", "hdcpQuery", "persistentLicenses", "multicast", "secureSurface", "pip", "trickPlay", "lowLatency",
  "textRenderingNative", "cea608",
] as const satisfies ReadonlyArray<keyof EngineCapabilities>;

/** Capabilities with every flag false; spread and override the flags an engine has. */
export function noCapabilities(): EngineCapabilities {
  const c = {} as Record<keyof EngineCapabilities, boolean>;
  for (const f of ENGINE_CAPABILITY_FLAGS) c[f] = false;
  return c;
}

/** Names of the flags that are true, in table order (harness `capabilities`, runtime guard documents). */
export function capabilityNames(c: EngineCapabilities): string[] {
  return ENGINE_CAPABILITY_FLAGS.filter((f) => c[f]);
}

// ---------------------------------------------------------------- tracks, ranges, ABR

export interface TimeRange {
  /** Seconds on the presentation timeline. */
  start: number;
  end: number;
}

/** Video variant as an engine reports it (§S5 manifestloaded variants, tracks video, variantchange from/to). */
export interface EngineVideoTrack {
  id: string;
  width?: number;
  height?: number;
  bitrateKbps?: number;
  /** RFC 6381 codecs string. */
  codecs?: string;
  frameRate?: number;
  /** Transfer characteristics: sdr, pq (HDR10, Dolby Vision PQ) or hlg. */
  hdr?: "sdr" | "pq" | "hlg";
  label?: string;
  /** True for the variant being rendered (when the engine knows it). */
  active?: boolean;
}

/** Audio track as an engine reports it. */
export interface EngineAudioTrack {
  id: string;
  /** BCP-47 tag. */
  language?: string;
  label?: string;
  /** main, description, commentary, alternate, dub, … (DASH Role, HLS CHARACTERISTICS). */
  kind?: string;
  roles?: string[];
  codecs?: string;
  channels?: number;
  /** Manifest default (DASH Role main, HLS DEFAULT=YES). */
  default?: boolean;
  /** True for the selected track. */
  active?: boolean;
}

/** Text track as an engine reports it. */
export interface EngineTextTrack {
  id: string;
  language?: string;
  label?: string;
  /** subtitles, captions, descriptions, chapters, metadata, forced. */
  kind?: string;
  roles?: string[];
  /** Forced-narrative track (HLS FORCED=YES, DASH Role forced-subtitle). */
  forced?: boolean;
  codecs?: string;
  mimeType?: string;
  default?: boolean;
  active?: boolean;
  /** Added with addTextTrack() or Source.textTracks. */
  sideloaded?: boolean;
}

export interface EngineTrackLists {
  video: EngineVideoTrack[];
  audio: EngineAudioTrack[];
  text: EngineTextTrack[];
}

/**
 * ABR constraints (§S2.1 setAbrConstraints, §S5.1 rule 4). Every member is optional; null or absent means no
 * limit. Caps apply after the algorithm; `maxWidth`/`maxHeight` also carry capToViewport and data-saver caps.
 */
export interface AbrConstraints {
  minBitrateKbps?: number | null;
  maxBitrateKbps?: number | null;
  minHeight?: number | null;
  maxHeight?: number | null;
  maxWidth?: number | null;
  maxFrameRate?: number | null;
}

/** A pluggable ABR algorithm (capability customAbr, §S5.1). Managed engines only; defined with engine-mse (WEB-8). */
export interface AbrAlgorithm {
  readonly id: string;
  readonly options?: JsonObject;
}

// ---------------------------------------------------------------- network hooks

export type NetRequestType = "manifest" | "init" | "segment" | "license" | "certificate" | "key" | "thumbnail" | "other";

/** A request an engine is about to send (§S5 RequestFilter input). */
export interface NetRequest {
  type: NetRequestType;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array | null;
  /** Segment requests: what the segment holds. */
  segment?: { mediaType?: "video" | "audio" | "text"; startTime?: number; endTime?: number; trackId?: string };
}

/** A response an engine received (§S5 ResponseFilter input). */
export interface NetResponse {
  type: NetRequestType;
  /** Final URL after redirects. */
  url: string;
  /** The URL that was requested. */
  originalUrl?: string;
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  fromCache?: boolean;
}

export type RequestFilter = (r: NetRequest) => NetRequest | Promise<NetRequest>;
export type ResponseFilter = (r: NetResponse) => NetResponse | Promise<NetResponse>;

// ---------------------------------------------------------------- DRM bridge (§S5, §S6)

/** Key system name as used in drm.keySystems (§S6.1). */
export type KeySystemId = "widevine" | "playready" | "fairplay" | "clearkey" | "wiseplay" | "opencdm" | (string & {});

/** Security level reported uniformly across key systems (§S6.3). */
export type SecurityLevel = "hardware" | "hardware-crypto" | "software" | "unknown";

/** One content-protection signal found in the manifest or the media (§S6.2). */
export interface ContentProtectionSignal {
  /** DASH-IF system ID (UUID, lower case, with or without the urn:uuid: prefix). */
  systemId?: string;
  /** Key system name when the engine already knows it. */
  keySystem?: KeySystemId;
  /** Platform key-system string when the engine knows it (e.g. com.widevine.alpha). */
  keySystemString?: string;
  /** HLS KEYFORMAT (§S6.2). */
  keyFormat?: string;
  /** cenc, cbcs, cbcs-1-9 (ISO-BMFF), aes-128 / sample-aes (HLS). */
  scheme?: string;
  initDataType?: string;
  initData?: Uint8Array;
  /** Key IDs, lower-case hex without dashes. */
  kids?: string[];
  /** License URL signalled by the manifest (dashif:Laurl, HLS URI). */
  licenseUrl?: string;
}

/** Media the selection probes with (§S6.3 "codecs of those variants"): full content types with codecs. */
export interface SelectionMedia {
  /** e.g. video/mp4; codecs="avc1.64001f" */
  videoTypes?: string[];
  audioTypes?: string[];
  /** Encryption schemes of the playable variants (cenc, cbcs, cbcs-1-9). */
  schemes?: string[];
  /** EME init data types the engine will use (cenc, keyids, webm, skd, sinf). */
  initDataTypes?: string[];
}

/** Result of key-system selection (§S6.3). */
export interface KeySystemSelection {
  keySystem: KeySystemId;
  /** Platform key-system string, e.g. com.widevine.alpha. */
  cdmId: string;
  robustness?: { video?: string; audio?: string };
  encryptionScheme?: string | null;
  securityLevel?: SecurityLevel;
  licenseUrl?: string;
  sessionType?: "temporary" | "persistent-license";
  persistentState?: "optional" | "required";
  /** Platform object returned by the probe (web: MediaKeySystemAccess), when the selection probed. */
  access?: unknown;
}

/** One §S6.3 candidate: a key-system string with the robustness it asks for. */
export interface DrmPlanCandidate {
  keySystemString: string;
  videoRobustness: string;
  audioRobustness: string;
}

/** A configured key system as engines that negotiate keys themselves need it (§S6.3 for Shaka). */
export interface DrmPlanSystem {
  keySystem: KeySystemId;
  /** DASH system IDs (lower-case UUIDs without urn:uuid:). */
  systemIds: string[];
  /** Every platform string of the system (after drm.keySystemsMapping). */
  keySystemStrings: string[];
  /** §S6.3 candidates, strongest first. */
  candidates: DrmPlanCandidate[];
  /** The system is in the resolved drm.preferred list (set P). */
  preferred: boolean;
  /**
   * A license URL is configured (Source.drm or drm.keySystems) — or inline ClearKey keys, which the pipeline answers
   * locally — so the engine must not wait for one in the manifest.
   */
  licenseUrl: boolean;
  /** A server certificate URL is configured. */
  certificateUrl: boolean;
  sessionType: "temporary" | "persistent-license";
  persistentState: "optional" | "required";
}

/** §S6.3 policy for engines that probe and select themselves (Shaka): candidates in order and what is excluded. */
export interface DrmPlan {
  /** Configured systems (set C) in selection order: (P ∩ C) in P order, then C \ P in configuration order. */
  systems: DrmPlanSystem[];
  /** Key-system strings of systems that are not configured: they never take part in selection. */
  excluded: string[];
  /** drm.keySystemsMapping (aliases). */
  mapping: Record<string, string>;
}

/** A CDM message the engine needs exchanged with a server (§S6.4). */
export interface LicenseMessage {
  kind: "license" | "renewal" | "release" | "provisioning" | "individualization";
  keySystem: KeySystemId;
  /** The CDM's request bytes (challenge). */
  message: Uint8Array;
  sessionId?: string;
  /** License URL signalled by the content, used when the configuration has none (§S6.2 precedence). */
  url?: string;
  /** Key IDs of the session (lower-case hex), when known. */
  kids?: string[];
  /** FairPlay: the skd:// URI of the key (contentIdFrom, §S6.4 step 3). */
  contentId?: string;
  /**
   * Headers the CDM message requires when the engine already unpacked it (Shaka unpacks PlayReady key messages:
   * Content-Type, SOAPAction). Configured headers override them.
   */
  headers?: Record<string, string>;
}

/** A key request of HLS METHOD=AES-128 / SAMPLE-AES with KEYFORMAT identity (§S6.1 hls-aes-128). */
export interface KeyRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
}

export type KeyStatusValue =
  | "usable" | "expired" | "released" | "output-restricted" | "output-downscaled" | "status-pending" | "internal-error" | "usable-in-future";

export interface KeyStatus {
  /** Key ID, lower-case hex without dashes. */
  kid: string;
  status: KeyStatusValue;
  keySystem?: KeySystemId;
  sessionId?: string;
}

/**
 * Implemented by DrmManager, called by engines (§S5). Every request of the license pipeline (licences, renewals,
 * releases, server certificates, HLS AES-128 keys) goes through these methods, whatever the engine.
 */
export interface DrmBridge {
  /**
   * §S6.3 selection with the platform probe. Resolves null when no protection is signalled; rejects with an
   * OpenPlayerError 4001 when no configured system is supported, 9010 outside a load.
   */
  selectKeySystem(signals: ContentProtectionSignal[], media?: SelectionMedia): Promise<KeySystemSelection | null>;
  /** Server certificate of the selected system (§S6.4 step 2): null when none is configured; 4002 on failure. */
  getServerCertificate(ks: KeySystemId): Promise<Uint8Array | null>;
  /** License / renewal / release / provisioning exchange; rejects with an OpenPlayerError (4xxx, 7004, 7009). */
  exchange(msg: LicenseMessage): Promise<Uint8Array>;
  onKeyStatuses(s: KeyStatus[]): void;
  /**
   * For engines that probe and select themselves (Shaka): the §S6.3 policy as candidates, so the engine's own
   * negotiation follows it.
   */
  plan?(): DrmPlan;
  /**
   * For engines that probe and select themselves: the system the engine chose. Records the selection (getKeySystem,
   * drm:keysystem, drm_keysystem_selected) and rejects with 4001 when it is outside the policy (set C).
   */
  confirmKeySystem?(sel: KeySystemSelection): Promise<KeySystemSelection>;
  /** HLS AES-128 key through the license pipeline as request type `key` (§S6.1): tokens and filters apply. */
  fetchKey?(req: KeyRequest): Promise<Uint8Array>;
}

// ---------------------------------------------------------------- load, snapshot, stats

/** Language and text preferences the engine applies at load (§S4.7 playback.*). */
export interface EnginePreferences {
  audioLanguages: string[];
  textLanguages: string[];
  textTrackDefault: "off" | "forced-only" | "on";
}

/** A sideloaded text track (§S2.1 SideloadedTextTrack). */
export interface SideloadedTextTrack {
  url: string;
  language: string;
  kind?: "subtitles" | "captions" | "descriptions" | "chapters";
  label?: string;
  format?: "auto" | "webvtt" | "ttml" | "srt" | "ssa";
  forced?: boolean;
  offsetSec?: number;
}

/** What `load()` gives the engine: the resolved source plus the settings that apply to it (§S5). */
export interface EngineLoadRequest {
  /** §S3 rule 14: attach to every event of this load. */
  generation: number;
  url: string;
  /** Declared or detected format. */
  format: MediaFormat;
  /** MIME type when known (Source type, URL extension or Content-Type probe). */
  mimeType?: string;
  /** Seconds; negative = offset back from the end (VOD) or the live edge (live); null = default. */
  startPosition: number | null;
  /** The Source exactly as passed to load(). */
  source: Readonly<Record<string, unknown>>;
  /**
   * Headers for manifest and segment requests (streaming.requestHeaders then Source.headers), macros expanded at
   * load(). Empty when the player installed a request filter that adds them per request (networkHooks engines).
   */
  headers: Readonly<Record<string, string>>;
  preferences: EnginePreferences;
  /** Effective ABR caps (configuration caps intersected with setAbrConstraints). */
  abr: AbrConstraints;
  /** streaming.abr.algorithm. */
  abrAlgorithm: string;
  /** streaming.abr.startBitrateKbps ("auto" or a number). */
  startBitrateKbps: number | "auto";
  /** streaming.buffer with maxMemoryMB resolved by the key chain. */
  buffer: { forwardGoalSec?: number; rebufferGoalSec?: number; backwardSec?: number; maxMemoryMB?: number };
  /** streaming.retry. */
  retry: Readonly<Record<string, unknown>>;
  /** streaming.lowLatency. */
  lowLatency: Readonly<Record<string, unknown>>;
  /** drm section merged with Source.drm (§S6.2), or null when empty. */
  drm: Readonly<Record<string, unknown>> | null;
  textTracks: readonly SideloadedTextTrack[];
  muted: boolean;
  volume: number;
  playbackRate: number;
}

export interface EngineLoadResult {
  format: MediaFormat;
  isLive: boolean;
  /** null for live or unknown. */
  durationSec: number | null;
  tracks?: EngineTrackLists;
}

/** Point-in-time view of the engine (§S5 snapshot). */
export interface EngineSnapshot {
  position: number;
  /** null when unknown; Infinity for live. */
  durationSec: number | null;
  buffered: TimeRange[];
  seekable: TimeRange | null;
  rate: number;
  volume: number;
  muted: boolean;
  /** Live latency in seconds, null for VOD. */
  latencySec: number | null;
  /** ISO-8601 program date time of the current position, when the stream carries one. */
  programDateTime: string | null;
  paused: boolean;
  ended: boolean;
  /** Natural size of the rendered video, when known. */
  videoSize: { width: number; height: number } | null;
}

/** Engine statistics (§S5 stats). Unknown values are null. */
export interface EngineStats {
  bandwidthKbps: number | null;
  decodedFrames: number | null;
  droppedFrames: number | null;
  corruptedFrames: number | null;
  variant: EngineVideoTrack | null;
  bytesDownloaded: number | null;
  decoderName: string | null;
  bufferSec: number | null;
  latencySec: number | null;
  /** Manifest request + parse time of the current load. */
  manifestTimeMs: number | null;
}

export function emptySnapshot(): EngineSnapshot {
  return { position: 0, durationSec: null, buffered: [], seekable: null, rate: 1, volume: 1, muted: false, latencySec: null, programDateTime: null, paused: true, ended: false, videoSize: null };
}

export function emptyStats(): EngineStats {
  return { bandwidthKbps: null, decodedFrames: null, droppedFrames: null, corruptedFrames: null, variant: null, bytesDownloaded: null, decoderName: null, bufferSec: null, latencySec: null, manifestTimeMs: null };
}

// ---------------------------------------------------------------- normalised events (§S5)

export type VariantChangeReason = "abr" | "manual" | "constraint" | "drm" | "startup";
export type MetadataSource = "emsg" | "eventstream" | "daterange" | "id3" | "scte35" | "tsprivate" | "interstitial";

interface Gen {
  /** Generation of the load() that produced the event (§S3 rule 14). */
  generation: number;
}

export interface EngineManifestLoadedEvent extends Gen {
  type: "manifestloaded";
  url?: string;
  format?: MediaFormat;
  isLive?: boolean;
  durationSec?: number | null;
  variants?: EngineVideoTrack[];
  audio?: EngineAudioTrack[];
  text?: EngineTextTrack[];
  protection?: JsonObject[];
  timing?: { requestMs?: number; parseMs?: number };
}
export interface EngineTracksEvent extends Gen, Partial<EngineTrackLists> {
  type: "tracks";
}
export interface EngineVariantChangeEvent extends Gen {
  type: "variantchange";
  from: EngineVideoTrack | null;
  to: EngineVideoTrack;
  reason: VariantChangeReason;
}
export interface EngineFirstFrameEvent extends Gen {
  type: "firstframe";
  /** Monotonic time of the frame (ms). */
  monoTs?: number;
}
export interface EngineSimpleEvent extends Gen {
  type: "playing" | "paused" | "waiting" | "ended";
}
export interface EngineRateChangeEvent extends Gen {
  type: "ratechange";
  rate?: number;
}
export interface EngineVolumeChangeEvent extends Gen {
  type: "volumechange";
  volume?: number;
  muted?: boolean;
}
export interface EngineSeekingEvent extends Gen {
  type: "seeking";
  to: number;
}
export interface EngineSeekedEvent extends Gen {
  type: "seeked";
  position: number;
}
export interface EngineTimeUpdateEvent extends Gen {
  type: "timeupdate";
  position: number;
}
export interface EngineRequestEvent extends Gen {
  type: "request";
  requestType: NetRequestType;
  url: string;
  /** HTTP status; 0 for a network error. */
  status: number;
  /** Monotonic start (ms). */
  startTs?: number;
  ttfbMs?: number;
  durationMs?: number;
  bytes?: number;
  fromCache?: boolean;
  cdnHost?: string;
  cmsd?: JsonObject;
}
export interface EngineMetadataEvent extends Gen {
  type: "metadata";
  source: MetadataSource;
  scheme: string;
  value?: string;
  id?: string;
  /** Seconds on the presentation timeline. */
  startTime: number;
  endTime?: number;
  /** ISO-8601 wall-clock start when derivable (PDT, availabilityStartTime). */
  utc?: string;
  /** JSON payload, or base64 text for binary payloads. */
  payload?: JsonValue;
}
export interface EngineCuesEvent extends Gen {
  type: "cues";
  trackId: string;
  cues: JsonObject[];
}
export interface EngineDrmEvent extends Gen {
  type: "drm";
  kind: "challenge" | "keystatus" | "expiration" | "error";
  keySystem?: KeySystemId;
  /** kind challenge: the CDM request (base64). */
  challengeBase64?: string;
  sessionId?: string;
  kid?: string;
  status?: string;
  expiration?: number;
}
export interface EngineBandwidthEvent extends Gen {
  type: "bandwidth";
  estimateKbps: number;
}
export interface EngineLatencyEvent extends Gen {
  type: "latency";
  latencySec: number;
}
export interface EngineErrorEvent extends Gen {
  type: "error";
  /** OpenPlayer code (§S13.3), already mapped by the engine. */
  code: number;
  /** Namespaced native code (§S13.1), e.g. shaka:1001, mediaerror:3. */
  platformCode?: string;
  message?: string;
  /** Fatal → state error; otherwise a warning (§S3 rule 7). */
  fatal: boolean;
  httpStatus?: number;
  url?: string;
  requestType?: NetRequestType;
}

export type EngineEvent =
  | EngineManifestLoadedEvent | EngineTracksEvent | EngineVariantChangeEvent | EngineFirstFrameEvent | EngineSimpleEvent
  | EngineRateChangeEvent | EngineVolumeChangeEvent | EngineSeekingEvent | EngineSeekedEvent | EngineTimeUpdateEvent
  | EngineRequestEvent | EngineMetadataEvent | EngineCuesEvent | EngineDrmEvent | EngineBandwidthEvent | EngineLatencyEvent
  | EngineErrorEvent;

export type EngineEventType = EngineEvent["type"];
/** An event before the emitter adds the generation. */
export type EngineEventInit = EngineEvent extends infer E ? (E extends EngineEvent ? Omit<E, "generation"> & { generation?: number } : never) : never;

export type Unsubscribe = () => void;

// ---------------------------------------------------------------- the adapter (§S5)

/** Services the player gives an engine at attach(). */
export interface EngineServices {
  readonly platform: PlatformServices;
  /** The player's clock (virtual under the conformance harness). */
  readonly clock: Clock;
  /** Writes a log record in category `engine` (redaction applies). */
  log(level: LogLevel, message: string, data?: JsonObject): void;
  /**
   * Maps a native error with the §S13.2 table (schemas/errors/platform-mappings.json, common rules first).
   * Engines whose source is not in the shared table pass their own `table` (same row format); its rows are
   * evaluated after the shared common rules. Returns null when the source or namespace is unknown.
   */
  mapError(input: MapInput, table?: EngineMappingTable): EngineErrorMapping | null;
  /** Active configuration (read-only view; sections streaming, playback, drm …). */
  config(): Readonly<Record<string, unknown>>;
}

/** Engine-supplied rows of the platform mapping (schemas/errors/platform-mappings.json row format). */
export interface EngineMappingTable {
  sources: MappingSource[];
  rows: MappingRule[];
}

export interface EngineErrorMapping {
  /** OpenPlayer code, or null when the native error is ignored. */
  code: number | null;
  /** Catalogue severity (escalated to fatal for 1002–1004 on manifests). */
  severity: ErrorSeverity;
  via: string;
  rule: string | null;
}

export interface EngineAdapter {
  readonly id: EngineId;
  readonly capabilities: EngineCapabilities;
  attach(view: PlatformView, services: EngineServices): Promise<void>;
  load(req: EngineLoadRequest): Promise<EngineLoadResult>;
  play(): Promise<void>;
  pause(): void;
  seek(t: number, mode: "accurate" | "fast"): Promise<void>;
  setPlaybackRate(r: number): void;
  setVolume(v: number): void;
  setMuted(m: boolean): void;
  selectVideo(id: string | "auto"): void;
  selectAudio(id: string): void;
  selectText(id: string | null): void;
  setAbrConstraints(c: AbrConstraints): void;
  setAbrAlgorithm?(a: AbrAlgorithm): void;
  setRequestFilter?(f: RequestFilter | null): void;
  setResponseFilter?(f: ResponseFilter | null): void;
  setDrmBridge(b: DrmBridge): void;
  /** Adds a sideloaded text track to the current load; resolves with the engine track. */
  addTextTrack?(t: SideloadedTextTrack): Promise<EngineTextTrack>;
  /** One step of the stall-recovery ladder (§S3 rule 3). Optional: the facade emulates it with seeks. */
  recover?(step: RecoveryStep, attempt: number): Promise<void>;
  snapshot(): EngineSnapshot;
  stats(): EngineStats;
  unload(): Promise<void>;
  destroy(): Promise<void>;
  on(fn: (e: EngineEvent) => void): Unsubscribe;
}

/** What the SourceResolver knows about a source when it picks an engine. */
export interface SourceInfo {
  url: string;
  format: MediaFormat;
  mimeType?: string;
  /** True when the source carries DRM settings or the manifest is known to be protected. */
  protected: boolean;
  isLive?: boolean;
}

/**
 * An engine registration: how the SourceResolver asks whether the engine can play a source, and how the player
 * creates its adapter (one adapter per player, created at first use).
 */
export interface EngineFactory {
  readonly id: EngineId;
  readonly capabilities: EngineCapabilities;
  /**
   * Preference for a source: 0 = cannot play it. With playback.engine "auto" the engines are tried in descending
   * preference (registration order breaks ties). Conventions: 100 platform-native preferred path (Safari HLS),
   * 50 general-purpose MSE engine, 10 last resort.
   */
  canPlay(info: SourceInfo, platform: PlatformServices): number | Promise<number>;
  create(): EngineAdapter;
}
