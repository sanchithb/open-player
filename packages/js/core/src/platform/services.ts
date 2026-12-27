/**
 * PlatformServices (§7 module 3, V.0 P1 task 2): the only way the core reaches the platform outside the engine
 * and the UI. Each platform package builds one instance per player: `@openplayer/web` from fetch, IndexedDB,
 * WebCrypto, performance.now() and navigator; the Node reference agent from node:crypto, a mocked network and a
 * virtual clock.
 *
 * Rules:
 *  - Interval measurement uses `clock.now()` (monotonic, §S1); wall-clock values come from `clock.wallNow()`.
 *  - `crypto.randomBytes` is the platform CSPRNG; the seeded reference generator never replaces it (§S1, §S4.5).
 *  - `http.fetch` never throws for HTTP error statuses: it resolves with the status; it rejects with an
 *    {@link HttpError} for network failures, timeouts and aborts.
 *  - `device.info()` feeds the §S1 key chain (deviceClass, browser, platform, family, formFactor).
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import type { BrowserId, DeviceClass, FormFactor, JsonObject, PlatformFamily, PlatformId } from "../types.js";
import { keyChain } from "./key-chain.js";

// ---------------------------------------------------------------- logging (§S11)

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";
export const LOG_LEVELS: readonly LogLevel[] = ["trace", "debug", "info", "warn", "error", "fatal"];
export type LogCategory =
  | "config" | "net" | "manifest" | "abr" | "buffer" | "engine" | "drm" | "overlay" | "command" | "ads" | "analytics"
  | "ui" | "a11y" | "policy" | "livetv" | "offline" | "platform" | "plugin";
export const LOG_CATEGORIES: readonly LogCategory[] = [
  "config", "net", "manifest", "abr", "buffer", "engine", "drm", "overlay", "command", "ads", "analytics", "ui", "a11y", "policy",
  "livetv", "offline", "platform", "plugin",
];

/** One log record (schemas/diagnostics/log-record.schema.json). */
export interface LogRecord {
  ts: string;
  mono_ms: number;
  level: LogLevel;
  cat: LogCategory;
  msg: string;
  data: JsonObject;
  session_id: string | null;
  seq: number;
  player_id?: string;
}

/** Platform console (browser console, Logcat, os.Logger …); receives records only when logging.console is true. */
export interface LogSink {
  write(record: LogRecord): void;
}

// ---------------------------------------------------------------- HTTP

/** Structural subset of the DOM AbortSignal (a real AbortSignal satisfies it). */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

export interface HttpRequestInit {
  url: string;
  /** Default GET. */
  method?: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string | null;
  /** Rejects with HttpError kind "timeout" after this many ms (on the player clock). */
  timeoutMs?: number;
  signal?: AbortSignalLike;
  /** What the request is for (manifest, segment, license, config, logs …): logged and captured by the harness. */
  purpose?: string;
  /** Include credentials (cookies) on cross-origin requests; default false. */
  withCredentials?: boolean;
}

export interface HttpResponseData {
  status: number;
  /** Final URL after redirects. */
  url: string;
  /** Header names in lower case. */
  headers: Record<string, string>;
  body: Uint8Array;
  text(): string;
}

export type HttpErrorKind = "network" | "timeout" | "aborted";

export class HttpError extends Error {
  constructor(
    readonly kind: HttpErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface HttpService {
  fetch(req: HttpRequestInit): Promise<HttpResponseData>;
}

// ---------------------------------------------------------------- storage

/** Key-value storage of strings (JSON documents). Persistent where the platform allows (IndexedDB on the web). */
export interface StorageService {
  /** False when the platform storage is unavailable and an in-memory fallback is used. */
  readonly persistent: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
}

// ---------------------------------------------------------------- crypto

/** Public key in JWK form (RFC 7517): OKP/Ed25519 or EC/P-256. */
export interface PublicJwk {
  kty: "OKP" | "EC";
  crv: "Ed25519" | "P-256";
  x: string;
  y?: string;
  kid?: string;
  alg?: string;
}

export type SignatureAlgorithm = "EdDSA" | "ES256";

export interface CryptoService {
  sha256(data: Uint8Array): Promise<Uint8Array>;
  /** Platform CSPRNG. */
  randomBytes(n: number): Uint8Array;
  /**
   * Verifies a JWS signature (RFC 7515/7518/8037): EdDSA over Ed25519, or ES256 with the raw 64-byte R‖S form.
   * Resolves false for a wrong signature; rejects only when the algorithm is unsupported on the platform.
   */
  verify(alg: SignatureAlgorithm, key: PublicJwk, data: Uint8Array, signature: Uint8Array): Promise<boolean>;
}

// ---------------------------------------------------------------- clock

/** Monotonic and wall clocks with timers (the core Clock). */
export type ClockService = Clock;
export type { TimerHandle };

// ---------------------------------------------------------------- device

/** Device facts (§S1, §S4.5 device.*); probed once when the services are built. */
export interface DeviceInfo {
  platform: PlatformId;
  family: PlatformFamily;
  formFactor: FormFactor;
  deviceClass: DeviceClass;
  /** Set only in the six browsers of §S1. */
  browser?: BrowserId;
  /** Browser major version, when known. */
  browserVersion?: string;
  os: string;
  osVersion?: string;
  model?: string;
  manufacturer?: string;
  /** BCP-47 UI locale. */
  locale: string;
  /** IANA time zone. */
  timezone: string;
  screenWidth: number;
  screenHeight: number;
  devicePixelRatio: number;
  /** Package runtime, e.g. the user agent string on the web. */
  runtime?: string;
}

export interface DeviceService {
  info(): DeviceInfo;
  /**
   * Stable device ID (§S16.4): read from storage, or generated (UUID from the CSPRNG) and stored on first use.
   * The conformance harness injects a fixed one.
   */
  deviceId(): Promise<string>;
  /** Current network type, when the platform reports it (Network Information API). */
  connection?(): { type?: string; effectiveType?: string; saveData?: boolean } | null;
  /** Online state, when known. */
  online?(): boolean | null;
}

/** The §S1 key chain of a device. */
export function deviceKeyChain(d: DeviceInfo): string[] {
  return keyChain({ deviceClass: d.deviceClass, browser: d.browser, platform: d.platform, family: d.family, formFactor: d.formFactor });
}

// ---------------------------------------------------------------- capabilities

/** Result of the capability probe (§8 F1 step 2): cached by the services, refreshed on demand. */
export interface CapabilityReport {
  /** MediaSource (or ManagedMediaSource) available. */
  mse: boolean;
  managedMediaSource: boolean;
  /** EME (requestMediaKeySystemAccess) available. */
  eme: boolean;
  /** HLS playable by the media element itself (Safari, many TVs). */
  nativeHls: boolean;
  /** MIME type with codecs → supported (MSE isTypeSupported / canPlayType). */
  codecs: Record<string, boolean>;
  /** Key system → supported robustness levels (P2 fills this; empty in P1). */
  keySystems: Record<string, string[]>;
  hdr: { pq: boolean; hlg: boolean; dolbyVision: boolean };
  /** Maximum decodable video height, when known. */
  maxVideoHeight: number | null;
  pictureInPicture: boolean;
  fullscreen: boolean;
}

export interface CapabilityProbe {
  probe(): Promise<CapabilityReport>;
  /** Synchronous check of one MIME type (with codecs) for MSE playback. */
  supportsType(mimeType: string): boolean;
  /** MediaCapabilities.decodingInfo where available. */
  decodingInfo?(cfg: { contentType: string; width?: number; height?: number; bitrate?: number; framerate?: number; type?: "media-source" | "file" }): Promise<{ supported: boolean; smooth: boolean; powerEfficient: boolean }>;
}

// ---------------------------------------------------------------- DRM (§S6.3, §S6.5)

/** One §S6.3 probe: a key-system string with the robustness, scheme and session type of one candidate. */
export interface DrmProbeRequest {
  keySystemString: string;
  /** Content types with codecs of the playable variants (e.g. video/mp4; codecs="avc1.64001f"). */
  videoTypes: string[];
  audioTypes: string[];
  videoRobustness: string;
  audioRobustness: string;
  /** cenc, cbcs, cbcs-1-9, or null when the content does not say. */
  encryptionScheme: string | null;
  initDataTypes: string[];
  sessionType: "temporary" | "persistent-license";
  persistentState: "optional" | "required";
}

export interface DrmProbeResult {
  supported: boolean;
  /** Platform object for creating keys (web: MediaKeySystemAccess). */
  access?: unknown;
  /** Why the probe failed (logged). */
  reason?: string;
}

/**
 * The platform's DRM entry points used by the DrmManager (§S6.3, §S6.5): the EME probe on the web,
 * MediaDrm on Android … Results are cached by the caller per probe tuple, once per process.
 */
export interface DrmPlatform {
  /** Stable identity of the platform implementation (probe-cache partition). */
  readonly id: string;
  probe(req: DrmProbeRequest): Promise<DrmProbeResult>;
  /**
   * HDCP policy check for one version on keys of the key-system string (web: MediaKeys.getStatusForPolicy):
   * the key status it reports ("usable", "output-restricted" …), or null when the platform cannot tell.
   */
  hdcpStatus?(keySystemString: string, minHdcpVersion: string): Promise<string | null>;
  /** Encryption schemes the platform capability table allows for a key-system string (§S6.3), or null (no table). */
  schemes?(keySystemString: string): readonly string[] | null;
}

// ---------------------------------------------------------------- display

export type OverlayHostScope = "player" | "app" | "system";

/** The player's view (§S2.1 container) as the platform package attached it. */
export interface DisplayService {
  /** The view engines attach to: the media element on the web; null under the scripted engine. */
  mediaView(): unknown;
  /** Size of the player view in logical pixels. */
  viewSize(): { width: number; height: number };
  onViewResize(cb: (size: { width: number; height: number }) => void): () => void;
  /** Overlay host scopes the platform can draw in (§S7.6), widest last. */
  readonly overlayScopes: readonly OverlayHostScope[];
  setFullscreen?(on: boolean): Promise<void>;
  isFullscreen?(): boolean;
  setPictureInPicture?(on: boolean): Promise<void>;
  isPictureInPicture?(): boolean;
  /** Hardware-plane engines only (§S2.1 setVideoRect). */
  setVideoRect?(r: { x: number; y: number; w: number; h: number }): void;
  /** Releases the view (removes the media element the package added). */
  release?(): void;
}

// ---------------------------------------------------------------- command-channel streams (§S12.1)

/** A WebSocket connection (browser WebSocket, `ws` in Node). Text frames only. */
export interface SocketLike {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((text: string) => void) | null;
  onclose: ((code: number, reason: string) => void) | null;
  onerror: ((message: string) => void) | null;
}

/** A streaming HTTP response (Server-Sent Events). */
export interface StreamResponse {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string>;
  /** Next chunk of text, or null at the end of the stream. */
  read(): Promise<string | null>;
  cancel(): void;
}

export interface NetworkStreams {
  /** Opens a WebSocket with these subprotocols; `headers` are sent only where the platform can (not browsers). */
  webSocket?(url: string, protocols: string[], headers: Record<string, string>): SocketLike;
  /** Streaming GET (SSE): resolves with the status and headers, then the body chunk by chunk. */
  stream?(req: HttpRequestInit): Promise<StreamResponse>;
  /** False where WebSocket requests cannot carry headers (browsers): the token travels in the auth message. */
  readonly webSocketHeaders: boolean;
}

// ---------------------------------------------------------------- the bundle

export interface PlatformServices {
  readonly http: HttpService;
  readonly storage: StorageService;
  /**
   * Encrypted storage (§S16.5) for persisted EMM-class commands, the inbox, held commands, the ledger, acks and the
   * device block; absent: `storage` is used.
   */
  readonly secureStorage?: StorageService;
  readonly crypto: CryptoService;
  readonly clock: ClockService;
  readonly device: DeviceService;
  readonly capabilities: CapabilityProbe;
  readonly log: LogSink;
  readonly display?: DisplayService;
  /** DRM probe and HDCP queries (§S6.3, §S6.5); absent on platforms without a CDM. */
  readonly drm?: DrmPlatform;
  /** WebSocket and streaming HTTP for the command channel (§S12.1); absent: only the poll transport works. */
  readonly streams?: NetworkStreams;
  /** The platform's overlay host (§S7.6); absent: overlays are scheduled and proved but not drawn. */
  readonly overlayHost?: import("../overlay/render.js").OverlayRenderer;
}

/** An in-memory StorageService (fallback when the platform storage is unavailable; tests). */
export class MemoryStorage implements StorageService {
  readonly persistent = false;
  private readonly map = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  async set(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }
  async remove(key: string): Promise<void> {
    this.map.delete(key);
  }
  async keys(prefix = ""): Promise<string[]> {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}

/** A CapabilityReport with nothing supported (platforms without media, the scripted engine). */
export function emptyCapabilityReport(): CapabilityReport {
  return { mse: false, managedMediaSource: false, eme: false, nativeHls: false, codecs: {}, keySystems: {}, hdr: { pq: false, hlg: false, dolbyVision: false }, maxVideoHeight: null, pictureInPicture: false, fullscreen: false };
}
