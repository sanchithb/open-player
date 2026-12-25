/**
 * The public API of §S2.1 and the events of §S2.2 in TypeScript (the language-neutral IDL is TypeScript
 * notation already). Types §S2.1 names without defining them (tracks, stats, sub-API results) are defined here;
 * proposed spec text is in the WEB-1 report ("Spec decisions").
 *
 * Phase availability (methods not yet available reject or throw OpenPlayerError 9002 FEATURE_UNSUPPORTED):
 *   Player (lifecycle, transport, getters, tracks, ABR caps), ConfigApi, DiagnosticsApi (except
 *   setStatsOverlay) and OverlayApi (show, hide, clear, list, setAppScreen) — P1 (WEB-1).
 *   DrmApi — P2 (WEB-2). OverlayApi.update, CommandApi — P3 (WEB-3). AnalyticsApi,
 *   DiagnosticsApi.setStatsOverlay — P4 (WEB-4). TimelineApi, ThumbnailApi, CaptionsApi, ui — P5 (WEB-5).
 *   AdsApi — P6 (WEB-6). LiveTvApi, OfflineApi — P8 (WEB-8). addTextTrack — P1 where the engine supports it.
 */
import type { Rect } from "../overlay/geometry.js";
import type { TokenProvider } from "../config/macros.js";
import type { ConfigureResult } from "../config/config-manager.js";
import type {
  AbrConstraints, EngineAudioTrack, EngineFactory, EngineId, EngineTextTrack, EngineVideoTrack, PlatformView, SideloadedTextTrack,
  SourceType, TimeRange, Unsubscribe, VariantChangeReason,
} from "../engine/types.js";
import type { LogLevel, LogRecord, OverlayHostScope } from "../platform/services.js";
import type { DrmRequest, DrmRequestFilter, DrmResponse, DrmResponseFilter } from "../drm/pipeline.js";
import type { JsonObject, JsonValue, PlayerState } from "../types.js";

export type { AbrConstraints, DrmRequest, DrmRequestFilter, DrmResponse, DrmResponseFilter, EngineId, Rect, SideloadedTextTrack, SourceType, TimeRange, TokenProvider, Unsubscribe };
export type DeepPartial<T> = T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

export type SeekMethod = "scrub" | "skip-button" | "key" | "gesture" | "marker" | "chapter" | "thumbnail" | "resume" | "live-edge" | "api" | "ad-snapback";

export interface MarkerSourceRef {
  type: "manifest" | "sidecar" | "webvtt" | "commands" | "inline";
  url?: string;
  refreshSec?: number;
  markers?: JsonObject[];
}
export interface ThumbnailSourceRef {
  url: string;
  format?: "auto" | "webvtt" | "bif" | "json";
}
export interface ContentRating {
  system: string;
  value: string;
  descriptors?: string[];
  advisory?: string;
}

/** §S2.1 Source (schemas/api/source.schema.json). */
export interface Source {
  url: string;
  type?: SourceType;
  contentId?: string;
  channelId?: string;
  title?: string;
  isLive?: boolean;
  startPosition?: number | null;
  drm?: Record<string, unknown>;
  ads?: Record<string, unknown> | false;
  markers?: MarkerSourceRef[];
  thumbnails?: ThumbnailSourceRef;
  textTracks?: SideloadedTextTrack[];
  rating?: ContentRating;
  metadata?: Record<string, string | number | boolean>;
  headers?: Record<string, string>;
  engine?: EngineId;
  accessibility?: { signLanguageUrl?: string };
}

/** §S2.1 HostContext (schemas/api/host-context.schema.json). */
export interface HostContext {
  userId?: string;
  profileId?: string;
  subscriberId?: string;
  householdId?: string;
  groups?: string[];
  consent?: Record<string, unknown>;
  attributes?: Record<string, string | number | boolean>;
  geo?: { country?: string; region?: string };
}

/**
 * A plugin (§S2.1 registerPlugin, §7 module 20). `name` is what configuration `plugins[].name` refers to; a
 * configuration naming a plugin that is not registered fails with 7007. Engine plugins contribute EngineFactory
 * entries the SourceResolver can pick (§S5).
 */
export interface Plugin {
  readonly name: string;
  readonly version?: string;
  readonly engines?: readonly EngineFactory[];
  /** Called once per player at create(), with the options of the configuration entries that name the plugin. */
  setup?(ctx: PluginContext): void | Promise<void>;
  /** Called at destroy(). */
  teardown?(): void | Promise<void>;
}

export interface PluginContext {
  readonly player: Player;
  /** `options` of the configuration entry (plugins[]) naming this plugin; {} when none does. */
  readonly options: JsonObject;
  /** `id` of that entry, or the plugin name. */
  readonly id: string;
  log(level: LogLevel, message: string, data?: JsonObject): void;
  /**
   * License-pipeline filters of the plugin (§S6.4 step 4): request filters of plugins run in registration order
   * before drm.setRequestFilter's; response filters of plugins run after drm.setResponseFilter's.
   */
  readonly drm: {
    addRequestFilter(fn: DrmRequestFilter): void;
    addResponseFilter(fn: DrmResponseFilter): void;
  };
}

/** §S2.1 CreateOptions. */
export interface CreateOptions {
  container?: PlatformView;
  /** Object, "https://…" URL or "bundle://path.json". */
  config?: Record<string, unknown> | string;
  configOverrides?: Record<string, unknown>;
  tokenProviders?: Record<string, TokenProvider>;
  host?: HostContext;
  plugins?: Plugin[];
}

// ---------------------------------------------------------------- tracks and stats

/** A video variant (§S2.1 getVideoTracks). */
export interface VideoTrack {
  id: string;
  width: number | null;
  height: number | null;
  bitrateKbps: number | null;
  codecs: string | null;
  frameRate: number | null;
  hdr: "sdr" | "pq" | "hlg" | null;
  label: string | null;
  /** The variant being rendered. */
  active: boolean;
}

/** An audio track (§S2.1 getAudioTracks). */
export interface AudioTrack {
  id: string;
  language: string | null;
  label: string | null;
  /** main, description, commentary, alternate, dub … */
  kind: string;
  roles: string[];
  codecs: string | null;
  channels: number | null;
  active: boolean;
}

/** A text track (§S2.1 getTextTracks). */
export interface TextTrack {
  id: string;
  language: string | null;
  label: string | null;
  /** subtitles, captions, descriptions, chapters, metadata. */
  kind: string;
  /** Forced-narrative track. */
  forced: boolean;
  sideloaded: boolean;
  active: boolean;
}

/** §S2.1 getStats(): engine statistics plus the player's own counters. Unknown values are null. */
export interface PlaybackStats {
  engine: EngineId | null;
  format: string | null;
  state: PlayerState;
  sessionId: string | null;
  position: number;
  durationSec: number | null;
  bufferSec: number | null;
  bandwidthKbps: number | null;
  variant: VideoTrack | null;
  decodedFrames: number | null;
  droppedFrames: number | null;
  bytesDownloaded: number | null;
  liveLatencySec: number | null;
  /** Startup time of the current source (play intent → first frame), null before the first frame. */
  startupMs: number | null;
  /** Rebuffering events (cause rebuffer) and their total duration in the current source. */
  rebufferCount: number;
  rebufferMs: number;
  playbackRate: number;
  volume: number;
  muted: boolean;
  /** Auto-retry attempts made for the current content (§S13.4). */
  retryAttempts: number;
}

/** §S2.1 isSupported(): what the package can do on this device. */
export interface SupportReport {
  supported: boolean;
  platform: string;
  family: string;
  formFactor: string;
  browser: string | null;
  engines: Array<{ id: EngineId; capabilities: string[] }>;
  mse: boolean;
  managedMediaSource: boolean;
  eme: boolean;
  nativeHls: boolean;
  codecs: Record<string, boolean>;
  keySystems: Record<string, string[]>;
  hdr: { pq: boolean; hlg: boolean; dolbyVision: boolean };
  overlayScopes: OverlayHostScope[];
  /** Reasons when supported is false. */
  reasons: string[];
}

// ---------------------------------------------------------------- sub-APIs (§S2.1 table)

export interface ConfigApi {
  /** The configuration including deferred values. */
  get(): Record<string, unknown>;
  configure(patch: Record<string, unknown>): ConfigureResult;
  refresh(): Promise<{ updated: boolean }>;
  getLocks(): string[];
}

/**
 * §S2.1 DrmApi (P2, WEB-2). getKeySystem/getSecurityLevel: the selection of the current load (null without a
 * protected load); getHdcpLevel: the strongest HDCP version the output reaches ("none"), or null when the platform
 * cannot tell; prefetchLicense: see DrmManager; filters: §S6.4 step 4 (null removes); offline licenses: 9002 where
 * the platform has none (§S6.8: every web browser).
 */
export interface DrmApi {
  getKeySystem(): string | null;
  getSecurityLevel(): "hardware" | "hardware-crypto" | "software" | "unknown" | string | null;
  getHdcpLevel(): Promise<string | null>;
  prefetchLicense(source: Source): Promise<void>;
  setRequestFilter(fn: DrmRequestFilter | null): void;
  setResponseFilter(fn: DrmResponseFilter | null): void;
  listOfflineLicenses(): Promise<JsonObject[]>;
  removeOfflineLicense(id: string): Promise<void>;
}

export interface OverlayHandle {
  id: string;
}

/** show/hide/clear/list/setAppScreen: WEB-1 (core scheduler); update: P3 (WEB-3). */
export interface OverlayApi {
  show(cmd: Record<string, unknown>): Promise<OverlayHandle>;
  update(id: string, patch: Record<string, unknown>): Promise<void>;
  hide(id: string): Promise<void>;
  clear(filter?: Record<string, unknown>): Promise<void>;
  list(): JsonObject[];
  setAppScreen(name: "player" | "menu" | "epg" | "settings" | "other" | string): void;
}

/** P3 (WEB-3). */
export interface CommandApi {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  status(): JsonObject;
  registerHandler(type: string, fn: (cmd: JsonObject) => unknown): Unsubscribe;
  getInbox(): Promise<JsonObject[]>;
  markRead(id: string): Promise<void>;
  deleteMessage(id: string): Promise<void>;
}

/** P5 (WEB-5). */
export interface TimelineApi {
  addMarker(m: JsonObject): void;
  addMarkers(ms: JsonObject[]): void;
  removeMarker(id: string): void;
  getMarkers(range?: TimeRange): JsonObject[];
  getChapters(): JsonObject[];
  setSpoilerFree(on: boolean): void;
  setHeatmap(bins: number[]): void;
}

/** P5 (WEB-5). */
export interface ThumbnailApi {
  get(time: number): Promise<{ url: string; x: number; y: number; w: number; h: number; image?: unknown } | null>;
  preload(range: TimeRange): Promise<void>;
}

/** P6 (WEB-6). */
export interface AdsApi {
  setEnabled(on: boolean): void;
  scheduleBreak(b: JsonObject): void;
  getBreaks(): JsonObject[];
  skip(): Promise<void>;
  clickThrough(): Promise<void>;
  showPauseAd(): Promise<void>;
}

/** P4 (WEB-4). */
export interface AnalyticsApi {
  track(name: string, props?: JsonObject): void;
  setUser(id: string | null): void;
  setGroups(groups: string[]): void;
  setConsent(state: JsonObject): void;
  flush(): Promise<void>;
}

/** P5 (WEB-5). */
export interface CaptionsApi {
  getStyle(): JsonObject;
  setStyle(style: JsonObject): void;
  resetStyle(): void;
  getSystemStyle(): Promise<JsonObject | null>;
}

/** P8 (WEB-8). */
export interface LiveTvApi {
  setChannels(list: JsonObject[]): void;
  zap(channelId: string | "next" | "prev"): Promise<void>;
  getEpg(channelId: string, range: TimeRange): Promise<JsonObject[]>;
  startOver(): Promise<void>;
}

/** P8 (offline downloads; not offered by browsers). */
export interface OfflineApi {
  download(source: Source, opts?: JsonObject): Promise<{ id: string }>;
  list(): Promise<JsonObject[]>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  renewLicense(id: string): Promise<void>;
}

/** WEB-1, except setStatsOverlay (P4/P5). */
export interface DiagnosticsApi {
  setLogLevel(l: LogLevel): void;
  getLogs(n?: number): LogRecord[];
  /** POSTs a diagnostics bundle to logging.remote.url; rejects with 9002 when it is not configured (§S11). */
  uploadLogs(opts?: { ticket?: string; since?: string; level?: LogLevel }): Promise<{ ticketId: string }>;
  setStatsOverlay(on: boolean): void;
}

/** P5 (WEB-5); `player.ui` is null until then. */
export interface UiApi {
  setTheme(tokens: JsonObject): void;
  setControls(layout: JsonObject): void;
  show(): void;
  hide(): void;
  setLocale(tag: string): void;
  addSlot(slot: string, component: unknown): void;
}

// ---------------------------------------------------------------- events (§S2.2)

/** The JSON form of an OpenPlayerError (§S13.1, schemas/errors/error-object.schema.json). */
export type OpenPlayerErrorJson = JsonObject & { code: number; name: string; severity: string; message: string; supportCode: string };

export interface PlayerEvents {
  // lifecycle
  statechange: { from: PlayerState; to: PlayerState };
  loadstart: { source: JsonValue };
  loaded: { durationSec: number | null; isLive: boolean; tracks: { video: EngineVideoTrack[]; audio: EngineAudioTrack[]; text: EngineTextTrack[] } };
  firstframe: { startupMs: number };
  ended: JsonObject;
  unloaded: JsonObject;
  destroyed: JsonObject;
  // transport
  play: { intent: "user" | "auto" | "api" };
  playing: JsonObject;
  pause: { reason: string };
  seeking: { from: number; to: number; method: string };
  seeked: { position: number; latencyMs: number };
  buffering: { cause: "startup" | "seek" | "rebuffer" };
  bufferingend: { durationMs: number; cause: string };
  timeupdate: { position: number };
  ratechange: { rate: number };
  volumechange: { volume: number; muted: boolean };
  // tracks and quality
  tracks: { video: VideoTrack[]; audio: AudioTrack[]; text: TextTrack[] };
  videoqualitychange: { from: VideoTrack | null; to: VideoTrack; reason: VariantChangeReason };
  audiotrackchange: { from: AudioTrack | null; to: AudioTrack | null };
  texttrackchange: { from: TextTrack | null; to: TextTrack | null };
  cue: { trackId: string; cues: JsonObject[] };
  // display
  fullscreenchange: { fullscreen: boolean };
  pipchange: { pip: boolean };
  resize: { width: number; height: number };
  visibilitychange: { visible: boolean };
  // DRM (P2)
  "drm:keysystem": { id: string; robustness: string | null; keySystemString: string; securityLevel: string; encryptionScheme: string | null };
  "drm:licenserequest": { keySystem: string; messageType: string | null; attempt: number };
  "drm:licenseresponse": { keySystem: string; messageType: string | null; attempt: number; status: number; latencyMs: number };
  "drm:keystatus": { kid: string; status: string; keySystem: string };
  "drm:error": OpenPlayerErrorJson;
  // overlays and commands
  "overlay:shown": JsonObject;
  "overlay:hidden": JsonObject;
  "overlay:moved": JsonObject;
  "overlay:ack": JsonObject;
  "overlay:tamper": JsonObject;
  "command:received": JsonObject;
  "command:rejected": { reason: string } & JsonObject;
  // ads (P6)
  "ad:breakstart": JsonObject;
  "ad:start": JsonObject;
  "ad:quartile": { q: number } & JsonObject;
  "ad:click": JsonObject;
  "ad:skip": JsonObject;
  "ad:complete": JsonObject;
  "ad:breakend": JsonObject;
  "ad:error": { vastCode: number } & JsonObject;
  // timeline
  "marker:added": JsonObject;
  "marker:removed": JsonObject;
  "marker:reached": JsonObject;
  "marker:clicked": JsonObject;
  chapterchange: JsonObject;
  metadata: { source: string; scheme: string; payload: JsonValue } & JsonObject;
  // live
  livelatency: { sec: number };
  zap: { from: string | null; to: string; zapMs: number };
  "epg:update": JsonObject;
  // diagnostics
  error: OpenPlayerErrorJson;
  warning: OpenPlayerErrorJson;
  "config:updated": { applied: string[]; deferred: JsonValue };
  "config:error": { code: number; reason: string; rejected?: JsonValue };
  "analytics:flush": { sink: string; count: number; ok: boolean };
  "stall:recovery": { step: string; attempt: number };
  "stall:recovered": { step: string | null; attempts: number };
}

export type PlayerEventType = keyof PlayerEvents;

/** §S2.1 Player. */
export interface Player {
  readonly id: string;
  readonly state: PlayerState;
  load(source: Source): Promise<void>;
  unload(): Promise<void>;
  destroy(): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  togglePlay(): void;
  seek(position: number, opts?: { mode?: "accurate" | "fast"; reason?: SeekMethod }): Promise<void>;
  seekBy(deltaSec: number, reason?: SeekMethod): Promise<void>;
  seekToLive(): Promise<void>;
  setPlaybackRate(rate: number): void;
  setVolume(v: number): void;
  setMuted(m: boolean): void;
  getPosition(): number;
  getDuration(): number;
  getSeekableRange(): TimeRange | null;
  getBufferedRanges(): TimeRange[];
  getLiveLatency(): number | null;
  getProgramDateTime(): string | null;
  isLive(): boolean;
  isPlayingAd(): boolean;
  getPlaybackRate(): number;
  getVolume(): number;
  isMuted(): boolean;
  getVideoTracks(): VideoTrack[];
  getAudioTracks(): AudioTrack[];
  getTextTracks(): TextTrack[];
  selectVideoTrack(id: string | "auto"): void;
  selectAudioTrack(id: string): void;
  selectTextTrack(id: string | null): void;
  setAbrConstraints(c: AbrConstraints): void;
  addTextTrack(t: SideloadedTextTrack): Promise<TextTrack>;
  setFullscreen(on: boolean): Promise<void>;
  setPictureInPicture(on: boolean): Promise<void>;
  setVideoRect?(r: Rect): void;
  readonly config: ConfigApi;
  readonly drm: DrmApi;
  readonly overlays: OverlayApi;
  readonly commands: CommandApi;
  readonly timeline: TimelineApi;
  readonly thumbnails: ThumbnailApi;
  readonly ads: AdsApi;
  readonly analytics: AnalyticsApi;
  readonly captions: CaptionsApi;
  readonly liveTv: LiveTvApi;
  readonly offline: OfflineApi;
  readonly diagnostics: DiagnosticsApi;
  readonly ui: UiApi | null;
  on<K extends PlayerEventType>(type: K, fn: (e: PlayerEvents[K]) => void): Unsubscribe;
  once<K extends PlayerEventType>(type: K, fn: (e: PlayerEvents[K]) => void): Unsubscribe;
  getStats(): PlaybackStats;
}
