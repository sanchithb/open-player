/**
 * Shaka Player engine adapter (§S5, WEB-1; "Shaka adapter first", G1.1): DASH, HLS and MSS over MSE /
 * ManagedMediaSource, progressive files through Shaka's src= mode.
 *
 * Commands: load (configuration from shakaConfigFor, then shaka.Player.load), play/pause/seek/rate/volume on the
 * media element, video variant / audio / text selection, ABR caps (abr.restrictions), request and response
 * filters on Shaka's NetworkingEngine (networkHooks), stall-ladder steps (recover), sideloaded text
 * (addTextTrackAsync). DRM (WEB-2): Shaka negotiates the key system from the DrmBridge's plan, and every licence,
 * server-certificate and HLS AES-128 key request goes through the bridge (drm.ts explains how); key statuses are
 * reported as `drm` keystatus events; errors of the license pipeline keep their own code.
 *
 * Events: manifestloaded + tracks when load() resolves (timing.requestMs from the manifest response, parseMs =
 * Shaka's manifestTimeSeconds minus it); variantchange (startup after load, abr on `adaptation`, manual on
 * `variantchanged`, constraint for the switch that new ABR caps force); tracks on trackschanged /
 * audiotrackschanged / textchanged; waiting on `buffering`; playing, paused (not the one the element fires at the
 * end of the media, just before `ended`), seeking, seeked, timeupdate, ratechange, volumechange, ended from the
 * media element; firstframe after the first `playing` that follows play() (requestVideoFrameCallback where
 * available); request for every response (requestTimings); metadata for `emsg`, `timelineregionadded` (DASH
 * EventStream / HLS EXT-X-DATERANGE) and ID3 `metadata` events with utc from the presentation start date; error for
 * Shaka errors, mapped with the table in error-map.ts (CRITICAL → fatal, RECOVERABLE → warning; LOAD_INTERRUPTED
 * and friends are ignored). Which failed requests are retried: retry.ts.
 */
import {
  EngineError, EngineEventEmitter, emptySnapshot, emptyStats, noCapabilities, type AbrConstraints, type DrmBridge, type EngineAdapter,
  type EngineCapabilities, type EngineEvent, type EngineFactory, type EngineLoadRequest, type EngineLoadResult, type EngineServices,
  type EngineSnapshot, type EngineStats, type EngineTextTrack, type EngineTrackLists, type EngineVideoTrack, type MediaFormat, type NetRequest,
  type PlatformServices, type Plugin, type RecoveryStep, type RequestFilter, type ResponseFilter, type SideloadedTextTrack, type SourceInfo,
  type Unsubscribe, type VariantChangeReason,
} from "@openplayer/core";
import { audioTrackId, audioTrackOf, meetsRestrictions, metadataFromEmsg, metadataFromId3, metadataFromRegion, restrictionsOf, shakaConfigFor, statsOf, textTrackOf, videoTrackId, videoTrackOf, videoTracksOf } from "./convert.js";
import { RequestTypeCodes, SHAKA_MAPPING_TABLE, isShakaError, requestTypeOf, shakaMapInput, shakaMessage, type ShakaErrorLike } from "./error-map.js";
import { installRetryPolicy } from "./retry.js";
import { CERTIFICATE_PLACEHOLDER, contentLicenseUrl, messageKind, routeRequest, shakaDrmConfig, type RouteHandler } from "./drm.js";
import { installPolyfills, loadShaka } from "./shaka-lib.js";
import type { ShakaAudioTrack, ShakaNamespace, ShakaPlayer, ShakaRequest, ShakaRequestContext, ShakaResponse, ShakaTrack } from "./shaka-types.js";

export const SHAKA_ENGINE_ID = "shaka";
export const SHAKA_VERSION_PINNED = "5.3.10";

export function shakaCapabilities(): EngineCapabilities {
  return { ...noCapabilities(), networkHooks: true, requestTimings: true, inbandEvents: true, lowLatency: true, trickPlay: true, pip: true, cea608: true, textRenderingNative: true };
}

const TEXT_MIME: Readonly<Record<string, string>> = { webvtt: "text/vtt", ttml: "application/ttml+xml", srt: "text/srt", ssa: "text/x-ssa" };

const bytesOf = (d: ArrayBuffer | ArrayBufferView | null | undefined): Uint8Array | null => {
  if (!d) return null;
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
};

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
};

type Video = HTMLMediaElement & { requestVideoFrameCallback?: (cb: () => void) => number };

/** The members of shaka.extern.DrmInfo the adapter reads. */
interface ShakaDrmInfoLike {
  keySystem: string;
  licenseServerUri?: string;
  videoRobustness?: string;
  audioRobustness?: string;
  encryptionScheme?: string | null;
  keyIds?: Set<string> | null;
}

export class ShakaEngine implements EngineAdapter {
  readonly id = SHAKA_ENGINE_ID;
  readonly capabilities: EngineCapabilities;
  private readonly emitter = new EngineEventEmitter();
  private shaka: ShakaNamespace | null;
  private player: ShakaPlayer | null = null;
  private video: Video | null = null;
  private services: EngineServices | null = null;
  private loaded = false;
  private format: MediaFormat = "dash";
  private url = "";
  private mime: string | null = null;
  private reqFilter: RequestFilter | null = null;
  private respFilter: ResponseFilter | null = null;
  private playRequested = false;
  private firstFrameSent = false;
  private lastVariantKey: string | null = null;
  private lastVariant: EngineVideoTrack | null = null;
  /** The rendered Shaka variant (total bandwidth for the restriction check). */
  private lastVariantRaw: ShakaTrack | null = null;
  /** ABR restrictions in force (setAbrConstraints, or the load configuration). */
  private restrictions: ReturnType<typeof restrictionsOf> | null = null;
  /** The caps changed and the rendered variant does not meet them: the switch that follows is a `constraint` one. */
  private constraintSwitch = false;
  /** Shaka's playhead has applied its start time (a task after `loadedmetadata`): positions can be set directly. */
  private started = false;
  /** A position set before that, applied once Shaka's start seek is done. */
  private pendingPosition: number | null = null;
  private pendingPositionListener: (() => void) | null = null;
  private audioById = new Map<string, ShakaAudioTrack>();
  private manifestRequestMs: number | null = null;
  private readonly starts = new WeakMap<object, number>();
  private readonly cleanups: Array<() => void> = [];
  private bridge: DrmBridge | null = null;
  /** The key system Shaka chose, confirmed with the bridge (once per load). */
  private confirmed: Promise<string> | null = null;
  /** The license-pipeline error of the current load, reported instead of Shaka's mapping. */
  private drmFailure: { code: number; message: string; httpStatus?: number } | null = null;

  constructor(opts: { shaka?: ShakaNamespace; capabilities?: EngineCapabilities } = {}) {
    this.shaka = opts.shaka ?? null;
    this.capabilities = opts.capabilities ?? shakaCapabilities();
  }

  private emit(e: Parameters<EngineEventEmitter["emit"]>[0]): void {
    if (this.loaded) this.emitter.emit(e);
  }

  private now(): number {
    return this.services ? this.services.clock.now() : 0;
  }

  private log(level: "debug" | "info" | "warn" | "error", msg: string, data?: Record<string, unknown>): void {
    this.services?.log(level, `shaka: ${msg}`, data as never);
  }

  async attach(view: unknown, services: EngineServices): Promise<void> {
    const v = view as Video | null;
    if (!v || typeof v.canPlayType !== "function") throw new EngineError(9001, "the Shaka engine needs an HTMLMediaElement view");
    this.services = services;
    this.video = v;
    const shaka = this.shaka ?? (await loadShaka());
    this.shaka = shaka;
    installPolyfills(shaka);
    installRetryPolicy(shaka);
    if (!shaka.Player.isBrowserSupported()) throw new EngineError(9001, `Shaka Player ${shaka.Player.version} does not support this browser`);
    const player = new shaka.Player();
    await player.attach(v);
    this.player = player;
    const on = (target: EventTarget | { addEventListener(t: string, f: (e: Event) => void): void; removeEventListener(t: string, f: (e: Event) => void): void }, type: string, fn: (e: Event) => void): void => {
      target.addEventListener(type, fn);
      this.cleanups.push(() => target.removeEventListener(type, fn));
    };
    const p = player as unknown as EventTarget;
    on(p, "error", (e) => this.onShakaError((e as Event & { detail?: unknown }).detail));
    on(p, "buffering", (e) => {
      if ((e as Event & { buffering?: boolean }).buffering) this.emit({ type: "waiting" });
    });
    on(p, "adaptation", () => this.onVariant("abr"));
    on(p, "variantchanged", () => this.onVariant("manual"));
    for (const t of ["trackschanged", "audiotrackschanged", "textchanged"]) on(p, t, () => this.publishTracks());
    on(p, "keystatuschanged", () => this.onKeyStatuses());
    on(p, "emsg", (e) => {
      const d = (e as Event & { detail?: unknown }).detail;
      if (d) this.emit(metadataFromEmsg(d as never, (t) => this.utcAt(t)));
    });
    on(p, "timelineregionadded", (e) => {
      const d = (e as Event & { detail?: unknown }).detail;
      if (d) this.emit(metadataFromRegion(d as never, this.format === "hls", (t) => this.utcAt(t)));
    });
    // Only ID3 frames: Shaka also reports every HLS DATERANGE attribute as a `metadata` event (metadataType = CLASS),
    // which the daterange source already covers through timelineregionadded (§S5).
    on(p, "metadata", (e) => {
      const m = e as Event & { startTime?: number; endTime?: number | null; payload?: unknown; metadataType?: string };
      if (m.metadataType !== undefined && m.metadataType !== "org.id3") return;
      if (typeof m.startTime === "number" && m.payload) this.emit(metadataFromId3(m.startTime, m.endTime, m.payload as never, (t) => this.utcAt(t)));
    });
    on(v, "playing", () => this.onPlaying());
    // At the end of the media the element fires `pause` just before `ended`: that pause is not reported (§S3 rule 5).
    on(v, "pause", () => {
      if (!v.ended) this.emit({ type: "paused" });
    });
    // Shaka's VideoWrapper applies the start time in its own `loadedmetadata` listener (registered during load(),
    // so after this one): positions set before that are applied in a task after the event (setPosition).
    on(v, "loadedmetadata", () => {
      const gen = this.emitter.generation;
      setTimeout(() => {
        if (!this.loaded || gen !== this.emitter.generation) return;
        this.started = true;
        this.flushPosition();
      }, 0);
    });
    on(v, "seeking", () => this.emit({ type: "seeking", to: v.currentTime }));
    on(v, "seeked", () => this.emit({ type: "seeked", position: v.currentTime }));
    on(v, "timeupdate", () => this.emit({ type: "timeupdate", position: v.currentTime }));
    on(v, "ratechange", () => this.emit({ type: "ratechange", rate: v.playbackRate }));
    on(v, "volumechange", () => this.emit({ type: "volumechange", volume: v.volume, muted: v.muted }));
    on(v, "ended", () => this.emit({ type: "ended" }));
    const ne = player.getNetworkingEngine();
    if (ne) {
      const req = (type: number, r: ShakaRequest, c?: ShakaRequestContext): Promise<void> | void => this.onRequest(type, r, c);
      const resp = (type: number, r: ShakaResponse, c?: ShakaRequestContext): Promise<void> | void => this.onResponse(type, r, c);
      ne.registerRequestFilter(req as never);
      ne.registerResponseFilter(resp as never);
      this.cleanups.push(() => {
        ne.unregisterRequestFilter(req as never);
        ne.unregisterResponseFilter(resp as never);
      });
    }
  }

  private onRequest(type: number, r: ShakaRequest, c?: ShakaRequestContext): Promise<void> | void {
    this.starts.set(r, this.now());
    const route = this.loaded ? this.routeFor(type, r) : null;
    if (route) {
      routeRequest(r, route);
      return;
    }
    const filter = this.reqFilter;
    if (!filter || !this.loaded) return;
    const net: NetRequest = { type: requestTypeOf(type, c?.type as number | undefined), url: r.uris[0] ?? "", method: r.method, headers: { ...r.headers }, body: bytesOf(r.body) };
    const seg = c?.segment;
    if (seg) net.segment = { startTime: seg.getStartTime(), endTime: seg.getEndTime(), ...(c?.stream?.type ? { mediaType: c.stream.type as "video" | "audio" | "text" } : {}) };
    return Promise.resolve(filter(net)).then((out) => {
      if (out.url !== net.url) r.uris = [out.url, ...r.uris.slice(1)];
      r.headers = { ...out.headers };
      r.method = out.method;
      if (out.body !== undefined) r.body = out.body ? new Uint8Array(out.body) : null;
    });
  }

  private onResponse(type: number, r: ShakaResponse, c?: ShakaRequestContext): Promise<void> | void {
    const rt = requestTypeOf(type, c?.type as number | undefined);
    const now = this.now();
    const start = this.starts.get(r.originalRequest);
    const durationMs = typeof r.timeMs === "number" ? r.timeMs : start !== undefined ? now - start : undefined;
    const body = bytesOf(r.data);
    const ev: Parameters<EngineEventEmitter["emit"]>[0] = { type: "request", requestType: rt, url: r.uri, status: typeof r.status === "number" ? r.status : 200, bytes: body ? body.byteLength : 0 };
    if (start !== undefined) ev.startTs = start;
    else if (durationMs !== undefined) ev.startTs = now - durationMs;
    if (durationMs !== undefined) ev.durationMs = durationMs;
    if (typeof r.originalRequest.timeToFirstByte === "number") ev.ttfbMs = r.originalRequest.timeToFirstByte;
    if (r.fromCache !== undefined) ev.fromCache = r.fromCache;
    const host = hostOf(r.uri);
    if (host) ev.cdnHost = host;
    this.emit(ev);
    if (rt === "manifest" && this.manifestRequestMs === null && durationMs !== undefined) this.manifestRequestMs = durationMs;
    const filter = this.respFilter;
    if (!filter || !this.loaded) return;
    return Promise.resolve(filter({ type: rt, url: r.uri, originalUrl: r.originalUri, status: typeof r.status === "number" ? r.status : 200, headers: { ...r.headers }, body: body ?? new Uint8Array(), ...(r.fromCache !== undefined ? { fromCache: r.fromCache } : {}) })).then((out) => {
      r.data = out.body;
      r.headers = { ...out.headers };
    });
  }

  /** A license-pipeline route for LICENSE, SERVER_CERTIFICATE and KEY requests (drm.ts), or null. */
  private routeFor(type: number, r: ShakaRequest): RouteHandler | null {
    const b = this.bridge;
    if (!b) return null;
    const gen = this.emitter.generation;
    const req = r as ShakaRequest & { drmInfo?: ShakaDrmInfoLike | null; licenseRequestType?: string | null; sessionId?: string | null };
    const fail = (e: unknown, uri: string): never => {
      const code = typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 4003;
      const status = (e as { httpStatus?: unknown }).httpStatus;
      if (this.loaded && gen === this.emitter.generation && code !== 9009) {
        this.drmFailure = { code, message: e instanceof Error ? e.message : String(e), ...(typeof status === "number" ? { httpStatus: status } : {}) };
      }
      throw this.networkError(uri, type, typeof status === "number" ? status : null, e);
    };
    if (type === RequestTypeCodes.LICENSE) {
      return async (uri) => {
        try {
          const ks = await this.confirmKeySystem(req.drmInfo ?? null);
          const msg: Parameters<DrmBridge["exchange"]>[0] = { kind: messageKind(req.licenseRequestType), keySystem: ks, message: bytesOf(req.body) ?? new Uint8Array() };
          if (req.sessionId) msg.sessionId = req.sessionId;
          const url = contentLicenseUrl(req.drmInfo?.licenseServerUri ?? uri);
          if (url) msg.url = url;
          const kids = req.drmInfo?.keyIds ? [...req.drmInfo.keyIds] : [];
          if (kids.length) msg.kids = kids;
          if (Object.keys(req.headers).length) msg.headers = { ...req.headers };
          return await b.exchange(msg);
        } catch (e) {
          return fail(e, uri);
        }
      };
    }
    if (type === RequestTypeCodes.SERVER_CERTIFICATE) {
      const uri0 = req.uris[0] ?? "";
      if (!uri0.startsWith(CERTIFICATE_PLACEHOLDER)) return null;
      const ks = uri0.slice(CERTIFICATE_PLACEHOLDER.length);
      return async (uri) => {
        try {
          return (await b.getServerCertificate(ks)) ?? new Uint8Array();
        } catch (e) {
          return fail(e, uri);
        }
      };
    }
    if (type === RequestTypeCodes.KEY && typeof b.fetchKey === "function") {
      return async (uri) => {
        try {
          return await b.fetchKey!({ url: uri, method: req.method || "GET", headers: { ...req.headers } });
        } catch (e) {
          return fail(e, uri);
        }
      };
    }
    return null;
  }

  /** A CRITICAL shaka.util.Error for a failed route (Shaka does not retry it). */
  private networkError(uri: string, type: number, status: number | null, cause: unknown): unknown {
    const E = (this.shaka as unknown as { util: { Error: new (...a: unknown[]) => unknown } }).util.Error;
    return status !== null ? new E(2, 1, 1001, uri, status, "", {}, type, uri) : new E(2, 1, 1002, uri, cause, type);
  }

  /** Confirms the key system Shaka chose with the bridge (§S6.3), once per load; resolves its stable name. */
  private confirmKeySystem(info: ShakaDrmInfoLike | null): Promise<string> {
    if (this.confirmed) return this.confirmed;
    const b = this.bridge;
    const ksString = info?.keySystem ?? "";
    if (!b || typeof b.confirmKeySystem !== "function" || !ksString) return Promise.resolve("");
    const sel: Parameters<NonNullable<DrmBridge["confirmKeySystem"]>>[0] = {
      keySystem: "", cdmId: ksString, robustness: { video: info?.videoRobustness ?? "", audio: info?.audioRobustness ?? "" }, encryptionScheme: info?.encryptionScheme ?? null,
    };
    this.confirmed = b.confirmKeySystem(sel).then((s) => s.keySystem);
    this.confirmed.catch(() => undefined);
    return this.confirmed;
  }

  private onKeyStatuses(): void {
    const p = this.player;
    if (!p || !this.loaded) return;
    let map: Record<string, string> = {};
    try {
      map = (p as unknown as { getKeyStatuses(): Record<string, string> }).getKeyStatuses();
    } catch {
      return;
    }
    for (const [kid, status] of Object.entries(map)) {
      if (kid === "00") continue;
      this.emit({ type: "drm", kind: "keystatus", kid: kid.toLowerCase(), status });
    }
  }

  private utcAt(t: number): string | undefined {
    try {
      const start = this.player?.getPresentationStartTimeAsDate();
      if (!start || !Number.isFinite(start.getTime())) return undefined;
      return new Date(start.getTime() + t * 1000).toISOString();
    } catch {
      return undefined;
    }
  }

  private mapError(e: ShakaErrorLike): { code: number | null; platformCode: string; message: string; fatal: boolean; httpStatus?: number; url?: string; requestType?: NetRequest["type"] } {
    const online = this.services?.platform.device.online?.() ?? null;
    const input = shakaMapInput(e, online);
    const f = this.drmFailure;
    const rt = input.context?.requestType;
    if (f && (input.platformCode === "shaka:6007" || input.platformCode === "shaka:6017" || rt === "license" || rt === "certificate" || rt === "key")) {
      // The license pipeline already decided the code (§S6.4 step 8); Shaka only wraps its failure.
      return { code: f.code, platformCode: input.platformCode, message: f.message, fatal: true, ...(f.httpStatus !== undefined ? { httpStatus: f.httpStatus } : {}), ...(rt ? { requestType: rt as NetRequest["type"] } : {}) };
    }
    if (input.platformCode === "shaka:4012" && this.hasRestrictedKeys()) {
      return { code: 4010, platformCode: input.platformCode, message: `${shakaMessage(e)}: every variant is output-restricted (§S6.5)`, fatal: true };
    }
    const mapped = this.services?.mapError(input, input.source === "shaka" ? SHAKA_MAPPING_TABLE : undefined) ?? null;
    const out: { code: number | null; platformCode: string; message: string; fatal: boolean; httpStatus?: number; url?: string; requestType?: NetRequest["type"] } = {
      code: mapped ? mapped.code : 3003,
      platformCode: input.platformCode,
      message: input.source === "shaka" ? shakaMessage(e) : `${shakaMessage(e)} → ${input.platformCode}`,
      fatal: e.severity === 2,
    };
    if (input.httpStatus !== undefined) out.httpStatus = input.httpStatus;
    if (input.url) out.url = input.url;
    if (input.context?.requestType) out.requestType = input.context.requestType as NetRequest["type"];
    return out;
  }

  /**
   * True when the manifest has encrypted streams. Shaka sets up MediaKeys for clear content too when licence servers
   * are configured (to be ready for encrypted periods); such a key system is not a selection (§S6.3).
   */
  private hasEncryptedStreams(): boolean {
    try {
      const m = (this.player as unknown as { getManifest?(): { variants: Array<{ video?: { encrypted?: boolean } | null; audio?: { encrypted?: boolean } | null }> } | null } | null)?.getManifest?.();
      if (!m) return true;
      return m.variants.some((v) => v.video?.encrypted === true || v.audio?.encrypted === true);
    } catch {
      return true;
    }
  }

  private hasRestrictedKeys(): boolean {
    try {
      const map = (this.player as unknown as { getKeyStatuses(): Record<string, string> } | null)?.getKeyStatuses() ?? {};
      return Object.values(map).includes("output-restricted");
    } catch {
      return false;
    }
  }

  private toEngineError(e: unknown): EngineError {
    if (!isShakaError(e)) return new EngineError(3003, `shaka load failed: ${e instanceof Error ? e.message : String(e)}`);
    const m = this.mapError(e);
    if (m.code === null) return new EngineError(9009, `${m.message} (load interrupted)`, { platformCode: m.platformCode });
    return new EngineError(m.code, m.message, { platformCode: m.platformCode, httpStatus: m.httpStatus, url: m.url, requestType: m.requestType, fatal: true });
  }

  private onShakaError(detail: unknown): void {
    if (!this.loaded || !isShakaError(detail)) return;
    const m = this.mapError(detail);
    if (m.code === null) return;
    const ev: Parameters<EngineEventEmitter["emit"]>[0] = { type: "error", code: m.code, platformCode: m.platformCode, message: m.message, fatal: m.fatal };
    if (m.httpStatus !== undefined) ev.httpStatus = m.httpStatus;
    if (m.url) ev.url = m.url;
    if (m.requestType) ev.requestType = m.requestType;
    this.emit(ev);
  }

  private trackLists(): EngineTrackLists {
    const p = this.player;
    if (!p) return { video: [], audio: [], text: [] };
    const audio = p.getAudioTracks();
    this.audioById = new Map(audio.map((a) => [audioTrackId(a), a] as const));
    return { video: videoTracksOf(p.getVariantTracks()), audio: audio.map(audioTrackOf), text: p.getTextTracks().map(textTrackOf) };
  }

  private publishTracks(): void {
    if (!this.loaded || !this.player || this.player.getLoadMode() < 2) return;
    this.emit({ type: "tracks", ...this.trackLists() });
  }

  /**
   * variantchange for the rendered variant. Reasons: startup for the first one of a load; manual after
   * selectVideo(id); constraint for the first switch to a variant that meets the ABR restrictions after a change of
   * caps that the rendered variant did not meet (setAbrConstraints: configuration caps or the API, §S5); abr
   * otherwise. A switch that relaxed caps merely allow is an ABR decision (abr).
   */
  private onVariant(reason: "abr" | "manual" | "startup"): void {
    const active = this.player?.getVariantTracks().find((t) => t.active);
    if (!active || (active.height === null && active.videoId === null)) return;
    const key = `${active.videoId ?? ""}:${active.width}x${active.height}@${active.videoBandwidth ?? active.bandwidth}`;
    if (key === this.lastVariantKey) return;
    const to = videoTrackOf(active);
    const from = this.lastVariant;
    this.lastVariantKey = key;
    this.lastVariant = to;
    this.lastVariantRaw = active;
    let r: VariantChangeReason = from ? reason : "startup";
    if (from && this.constraintSwitch) {
      if (reason === "manual") this.constraintSwitch = false;
      else if (this.restrictions && meetsRestrictions(active, this.restrictions)) {
        r = "constraint";
        this.constraintSwitch = false;
      }
    }
    this.emit({ type: "variantchange", from, to, reason: r });
  }

  private onPlaying(): void {
    this.emit({ type: "playing" });
    if (this.firstFrameSent || !this.playRequested) return;
    this.firstFrameSent = true;
    const v = this.video;
    const gen = this.emitter.generation;
    const send = (): void => {
      if (this.loaded && gen === this.emitter.generation) this.emit({ type: "firstframe", monoTs: this.now() });
    };
    if (v && typeof v.requestVideoFrameCallback === "function" && (v as HTMLVideoElement).videoWidth > 0) v.requestVideoFrameCallback(send);
    else send();
  }

  async load(req: EngineLoadRequest): Promise<EngineLoadResult> {
    const p = this.player;
    const v = this.video;
    if (!p || !v) throw new EngineError(9001, "Shaka engine not attached");
    if (req.format !== "dash" && req.format !== "hls" && req.format !== "mss" && req.format !== "progressive") throw new EngineError(2002, `Shaka does not play ${req.format}`);
    this.emitter.begin(req.generation);
    this.loaded = true;
    this.format = req.format;
    this.url = req.url;
    this.mime = req.mimeType ?? null;
    this.playRequested = false;
    this.firstFrameSent = false;
    this.lastVariant = null;
    this.lastVariantKey = null;
    this.lastVariantRaw = null;
    this.restrictions = restrictionsOf(req.abr);
    this.constraintSwitch = false;
    this.resetPosition();
    this.manifestRequestMs = null;
    const abrSection = this.services ? ((this.services.config().streaming as Record<string, unknown> | undefined)?.abr as Record<string, unknown> | undefined) ?? {} : {};
    this.confirmed = null;
    this.drmFailure = null;
    p.resetConfiguration();
    const cfg = shakaConfigFor(req, abrSection);
    const plan = this.bridge?.plan?.();
    if (plan) cfg.drm = shakaDrmConfig(plan);
    p.configure(cfg);
    if (Object.keys(req.headers).length > 0) this.log("info", "load headers are added by the player's request filter", { headers: Object.keys(req.headers) });
    v.muted = req.muted;
    v.volume = Math.min(1, Math.max(0, req.volume));
    v.playbackRate = req.playbackRate;
    // Shaka applies the start position itself; with MediaSource a negative one is an offset from the end of the seek
    // range (VOD end, live edge). In src= mode (progressive) Shaka ignores negative values: applied below.
    const sp = req.startPosition;
    const mse = req.format !== "progressive";
    const start = sp !== null && (sp >= 0 || mse) ? sp : null;
    const gen = req.generation;
    try {
      await p.load(req.url, start, this.mime);
    } catch (e) {
      if (!this.loaded || gen !== this.emitter.generation) throw new EngineError(9009, "load superseded");
      throw this.toEngineError(e);
    }
    if (!this.loaded || gen !== this.emitter.generation) throw new EngineError(9009, "load superseded");
    // The key system Shaka chose (no licence request yet, e.g. a clear lead): confirmed with the bridge (§S6.3).
    const drmInfo = (p as unknown as { drmInfo(): ShakaDrmInfoLike | null }).drmInfo?.() ?? null;
    if (drmInfo && drmInfo.keySystem && this.hasEncryptedStreams()) {
      try {
        await this.confirmKeySystem(drmInfo);
      } catch (e) {
        const code = typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 4001;
        throw new EngineError(code, e instanceof Error ? e.message : String(e));
      }
      if (!this.loaded || gen !== this.emitter.generation) throw new EngineError(9009, "load superseded");
    }
    // Shaka made the initial text choice (shakaConfigFor); later choices are the player's (TrackManager): Shaka must
    // not switch text on audio changes by itself.
    if (req.preferences.textTrackDefault !== "off") p.configure({ accessibility: { handleForcedSubtitlesAutomatically: false } });
    const live = p.isLive();
    const range = p.seekRange();
    const durationSec = live ? null : Number.isFinite(v.duration) ? v.duration : Number.isFinite(range.end) ? range.end : null;
    if (sp !== null && sp < 0 && !mse) {
      const target = live ? Math.max(range.start, range.end + sp) : durationSec !== null ? Math.max(0, durationSec + sp) : null;
      if (target !== null) this.setPosition(target);
    }
    const tracks = this.trackLists();
    const stats = p.getStats();
    const requestMs = this.manifestRequestMs ?? 0;
    const parseMs = Number.isFinite(stats.manifestTimeSeconds) ? Math.max(0, stats.manifestTimeSeconds * 1000 - requestMs) : 0;
    const manifestFormat: MediaFormat = this.format === "progressive" ? "progressive" : this.format;
    this.emit({ type: "manifestloaded", url: req.url, format: manifestFormat, isLive: live, durationSec, variants: tracks.video, audio: tracks.audio, text: tracks.text, protection: [], timing: { requestMs, parseMs } });
    this.emit({ type: "tracks", ...tracks });
    this.onVariant("startup");
    for (const t of req.textTracks) void this.addTextTrack(t).catch((e: unknown) => this.log("warn", "sideloaded text track not added", { error: String(e) }));
    return { format: manifestFormat, isLive: live, durationSec, tracks };
  }

  async play(): Promise<void> {
    const v = this.video;
    if (!v) return;
    this.playRequested = true;
    try {
      await v.play();
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      if (name === "NotAllowedError") throw new EngineError(9005, `play() refused by the autoplay policy (${name})`, { fatal: false });
      if (name === "NotSupportedError") return;
      throw e;
    }
  }

  pause(): void {
    this.video?.pause();
  }

  async seek(t: number, _mode: "accurate" | "fast"): Promise<void> {
    const v = this.video;
    if (!v) return;
    let target = t;
    if (this.player?.isLive()) {
      const r = this.player.seekRange();
      target = Math.min(Math.max(t, r.start), r.end);
    }
    this.setPosition(target);
  }

  /**
   * Sets the playback position. Before Shaka's playhead has applied its start time (it does so in its own
   * `loadedmetadata` listener), a write to currentTime would become the element's default playback start position
   * and Shaka's start seek would undo it (a seek() in ready, §S3 rule 13, then started at 0). Such a position is kept
   * and applied right after Shaka's listener: by a one-shot listener added now (after Shaka's), or by the task the
   * attach-time listener queues after the event, whichever comes first.
   */
  private setPosition(t: number): void {
    const v = this.video;
    if (!v) return;
    if (this.started) {
      this.pendingPosition = null;
      v.currentTime = t;
      return;
    }
    this.pendingPosition = t;
    if (this.pendingPositionListener) return;
    const fn = (): void => this.flushPosition();
    this.pendingPositionListener = fn;
    v.addEventListener("loadedmetadata", fn, { once: true });
  }

  private flushPosition(): void {
    const v = this.video;
    const t = this.pendingPosition;
    this.pendingPosition = null;
    if (this.pendingPositionListener) v?.removeEventListener("loadedmetadata", this.pendingPositionListener);
    this.pendingPositionListener = null;
    if (v && t !== null && this.loaded) v.currentTime = t;
  }

  private resetPosition(): void {
    this.started = false;
    this.pendingPosition = null;
    if (this.pendingPositionListener) this.video?.removeEventListener("loadedmetadata", this.pendingPositionListener);
    this.pendingPositionListener = null;
  }

  async recover(step: RecoveryStep, _attempt: number): Promise<void> {
    const v = this.video;
    const p = this.player;
    if (!v || !p) return;
    const pos = v.currentTime;
    if (step === "gap-jump") {
      const b = v.buffered;
      let next: number | null = null;
      for (let i = 0; i < b.length; i++) if (b.start(i) > pos && b.start(i) - pos <= 1) next = b.start(i);
      v.currentTime = next !== null ? next + 0.01 : pos + 0.1;
    } else if (step === "nudge") {
      v.currentTime = pos + 0.1;
    } else if (step === "reload-segment") {
      if (!p.retryStreaming()) v.currentTime = pos;
    } else {
      // a reload starts a new playhead: positions wait for its start again (setPosition)
      this.resetPosition();
      await p.load(this.url, pos, this.mime).catch(() => undefined);
      await v.play().catch(() => undefined);
    }
  }

  setPlaybackRate(r: number): void {
    if (this.video) this.video.playbackRate = r;
  }

  setVolume(vol: number): void {
    if (this.video) this.video.volume = Math.min(1, Math.max(0, vol));
  }

  setMuted(m: boolean): void {
    if (this.video) this.video.muted = m;
  }

  selectVideo(id: string | "auto"): void {
    const p = this.player;
    if (!p) return;
    if (id === "auto") {
      p.configure({ abr: { enabled: true } });
      // back to ABR from a fixed variant outside the caps: the switch into them is a constraint one
      this.constraintSwitch = this.lastVariantRaw !== null && this.restrictions !== null && !meetsRestrictions(this.lastVariantRaw, this.restrictions);
      return;
    }
    // the variant of that video stream with the audio being played (variants pair one video and one audio stream)
    const variants = p.getVariantTracks();
    const active = variants.find((x) => x.active);
    const same = variants.filter((x) => videoTrackId(x) === id);
    const t = (active ? (same.find((x) => x.audioId !== null && x.audioId === active.audioId) ?? same.find((x) => x.audioLanguage === active.audioLanguage)) : undefined) ?? same[0];
    if (!t) {
      this.log("warn", "unknown video variant", { id });
      return;
    }
    p.configure({ abr: { enabled: false } });
    p.selectVariantTrack(t, true);
  }

  selectAudio(id: string): void {
    const p = this.player;
    const t = this.audioById.get(id) ?? p?.getAudioTracks().find((a) => audioTrackId(a) === id);
    if (p && t) p.selectAudioTrack(t);
  }

  selectText(id: string | null): void {
    const p = this.player;
    if (!p) return;
    if (id === null) {
      p.selectTextTrack(null);
      return;
    }
    const t = p.getTextTracks().find((x) => String(x.id) === id);
    if (t) p.selectTextTrack(t);
  }

  setAbrConstraints(c: AbrConstraints): void {
    const r = restrictionsOf(c);
    const prev = this.restrictions;
    this.restrictions = r;
    this.player?.configure({ abr: { restrictions: r } });
    // New caps that the rendered variant does not meet: Shaka's ABR switches at its next evaluation, and that switch
    // is reported with reason constraint (onVariant).
    const changed = prev === null || (Object.keys(r) as Array<keyof typeof r>).some((k) => r[k] !== prev[k]);
    if (changed) this.constraintSwitch = this.lastVariantRaw !== null && !meetsRestrictions(this.lastVariantRaw, r);
  }

  setRequestFilter(f: RequestFilter | null): void {
    this.reqFilter = f;
  }

  setResponseFilter(f: ResponseFilter | null): void {
    this.respFilter = f;
  }

  setDrmBridge(b: DrmBridge): void {
    this.bridge = b;
  }

  async addTextTrack(t: SideloadedTextTrack): Promise<EngineTextTrack> {
    const p = this.player;
    if (!p) throw new EngineError(3008, "Shaka engine not attached");
    const mime = t.format && t.format !== "auto" ? TEXT_MIME[t.format] : undefined;
    try {
      const track = await p.addTextTrackAsync(t.url, t.language, t.kind ?? "subtitles", mime, undefined, t.label, t.forced === true);
      return { ...textTrackOf(track), sideloaded: true };
    } catch (e) {
      if (isShakaError(e)) {
        const m = this.mapError(e);
        throw new EngineError(m.code ?? 3008, m.message, { platformCode: m.platformCode, fatal: false });
      }
      throw e;
    }
  }

  snapshot(): EngineSnapshot {
    const v = this.video;
    const p = this.player;
    if (!v || !p) return emptySnapshot();
    const live = this.loaded && p.isLive();
    const r = this.loaded ? p.seekRange() : null;
    const buffered = [];
    for (let i = 0; i < v.buffered.length; i++) buffered.push({ start: v.buffered.start(i), end: v.buffered.end(i) });
    let pdt: string | null = null;
    try {
      const d = this.loaded ? p.getPlayheadTimeAsDate() : null;
      pdt = d && Number.isFinite(d.getTime()) ? d.toISOString() : null;
    } catch {
      pdt = null;
    }
    const vv = v as HTMLVideoElement;
    return {
      position: v.currentTime,
      durationSec: live ? Infinity : Number.isFinite(v.duration) ? v.duration : null,
      buffered,
      seekable: r && Number.isFinite(r.end) ? { start: r.start, end: r.end } : null,
      rate: v.playbackRate,
      volume: v.volume,
      muted: v.muted,
      latencySec: live ? p.getLiveLatency() : null,
      programDateTime: pdt,
      paused: v.paused,
      ended: v.ended,
      videoSize: vv.videoWidth > 0 ? { width: vv.videoWidth, height: vv.videoHeight } : null,
    };
  }

  stats(): EngineStats {
    const p = this.player;
    if (!p || !this.loaded) return emptyStats();
    const snap = this.snapshot();
    const r = snap.buffered.find((b) => b.start <= snap.position + 0.01 && b.end >= snap.position);
    return statsOf(p.getStats(), this.lastVariant, r ? Math.max(0, r.end - snap.position) : 0);
  }

  async unload(): Promise<void> {
    this.loaded = false;
    this.resetPosition();
    await this.player?.unload().catch(() => undefined);
  }

  async destroy(): Promise<void> {
    this.loaded = false;
    this.resetPosition();
    for (const c of this.cleanups.splice(0)) c();
    const p = this.player;
    this.player = null;
    await p?.destroy().catch(() => undefined);
    this.emitter.clear();
  }

  on(fn: (e: EngineEvent) => void): Unsubscribe {
    return this.emitter.on(fn);
  }
}

/** canPlay rule: DASH, HLS and MSS need MediaSource or ManagedMediaSource (50); progressive is a last resort (10). */
export function shakaCanPlay(info: SourceInfo, env: { mse: boolean }): number {
  if (info.format === "dash" || info.format === "hls" || info.format === "mss") return env.mse ? 50 : 0;
  if (info.format === "progressive") return 10;
  return 0;
}

export function shakaEngineFactory(opts: { shaka?: ShakaNamespace } = {}): EngineFactory {
  const caps = shakaCapabilities();
  return {
    id: SHAKA_ENGINE_ID,
    capabilities: caps,
    canPlay: (info: SourceInfo, _platform: PlatformServices) => {
      const w = (typeof globalThis !== "undefined" ? globalThis : {}) as Record<string, unknown>;
      const mse = typeof w.ManagedMediaSource === "function" || typeof w.MediaSource === "function" || typeof w.WebKitMediaSource === "function";
      return typeof w.document === "undefined" ? 0 : shakaCanPlay(info, { mse });
    },
    create: () => new ShakaEngine({ ...(opts.shaka ? { shaka: opts.shaka } : {}), capabilities: caps }),
  };
}

/** The engine as a plugin: OpenPlayer.registerPlugin(shakaEngine()). */
export function shakaEngine(opts: { shaka?: ShakaNamespace } = {}): Plugin {
  return { name: "engine-shaka", version: "0.0.0", engines: [shakaEngineFactory(opts)] };
}
