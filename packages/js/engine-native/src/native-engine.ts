/**
 * Native engine (§S5, WEB-1): HTMLMediaElement `src=` playback for Safari HLS and progressive MP4/WebM/MP3.
 *
 * Event mapping (media element → §S5): loadedmetadata → manifestloaded + tracks (load() resolves); playing →
 * playing (the first one after play() also gives firstframe, through requestVideoFrameCallback where available);
 * waiting → waiting; pause → paused (not the pause fired at the end of the media, just before ended);
 * seeking/seeked; timeupdate; ratechange; volumechange; ended; resize →
 * variantchange (the rendered size; native HLS hides its variant ladder); audioTracks/textTracks changes →
 * tracks; cuechange on metadata tracks → metadata (Safari HLS ID3 and EXT-X-DATERANGE); error → error, mapped
 * with schemas/errors/platform-mappings.json source web-mediaerror (MEDIA_ERR_ABORTED is ignored; any other
 * media element error is fatal because the element stops). A MediaError before loadedmetadata rejects load()
 * instead (2002 lets the SourceResolver try the next engine).
 *
 * Not available natively: request headers and filters (networkHooks), ABR caps on HLS (browsers expose no
 * control; logged once), video variant selection, routing native HLS AES-128 key requests (the element fetches
 * them itself). DRM: EME on the media element driven by OpenPlayer's selection and license pipeline (eme.ts).
 */
import {
  EngineError, EngineEventEmitter, emptySnapshot, emptyStats, noCapabilities, type AbrConstraints, type DrmBridge, type EngineAdapter,
  type EngineCapabilities, type EngineEvent, type EngineFactory, type EngineLoadRequest, type EngineLoadResult, type EngineServices,
  type EngineSnapshot, type EngineStats, type EngineTextTrack, type EngineVideoTrack, type MediaFormat, type PlatformServices, type Plugin,
  type RecoveryStep, type SideloadedTextTrack, type SourceInfo, type Unsubscribe,
} from "@openplayer/core";
import { EmeSession } from "./eme.js";
import { audioTracksOf, metadataFromCues, rangesOf, resolveStart, textTracksOf, type AudioTrackLike, type DataCueLike, type TextTrackLike } from "./media.js";

export const NATIVE_ENGINE_ID = "native";

type Video = HTMLVideoElement & {
  audioTracks?: ArrayLike<AudioTrackLike> & EventTarget;
  getStartDate?: () => Date;
  requestVideoFrameCallback?: (cb: () => void) => number;
};

function hlsSupported(): boolean {
  try {
    return typeof document !== "undefined" && document.createElement("video").canPlayType("application/vnd.apple.mpegurl") !== "";
  } catch {
    return false;
  }
}

export function nativeCapabilities(): EngineCapabilities {
  const hls = hlsSupported();
  return { ...noCapabilities(), pip: true, textRenderingNative: true, inbandEvents: hls, cea608: hls, trickPlay: false, lowLatency: hls };
}

export class NativeEngine implements EngineAdapter {
  readonly id = NATIVE_ENGINE_ID;
  readonly capabilities: EngineCapabilities;
  private readonly emitter = new EngineEventEmitter();
  private video: Video | null = null;
  private services: EngineServices | null = null;
  private loaded = false;
  private metadataReady = false;
  private firstFrameSent = false;
  private playRequested = false;
  private variant: EngineVideoTrack | null = null;
  private format: MediaFormat = "progressive";
  private url = "";
  private readonly cleanups: Array<() => void> = [];
  private readonly sideloaded = new Map<string, HTMLTrackElement>();
  private readonly cueListeners = new Map<TextTrack, () => void>();
  private pendingLoad: { resolve: (r: EngineLoadResult) => void; reject: (e: unknown) => void; started: number; req: EngineLoadRequest } | null = null;
  private warnedAbr = false;
  private bridge: DrmBridge | null = null;
  private drmConfig: Readonly<Record<string, unknown>> = {};
  private readonly eme = new EmeSession({
    bridge: () => this.bridge,
    drm: () => this.drmConfig,
    // The element does not expose its codecs before it decodes: probe with the H.264/AAC baseline of the reference streams.
    media: () => ({ videoTypes: ['video/mp4; codecs="avc1.42E01E"'], audioTypes: ['audio/mp4; codecs="mp4a.40.2"'] }),
    keyStatus: (kid, status, keySystem) => this.emit({ type: "drm", kind: "keystatus", kid, status, keySystem }),
    fail: (code, message, httpStatus) => {
      const ev: Parameters<EngineEventEmitter["emit"]>[0] = { type: "error", code, message, fatal: true, url: this.url };
      if (httpStatus !== undefined) (ev as { httpStatus?: number }).httpStatus = httpStatus;
      this.emit(ev);
    },
    log: (level, message, data) => this.log(level, `eme: ${message}`, data),
    setTimer: (fn, ms) => (this.services ? this.services.clock.setTimer(fn, ms) : setTimeout(fn, ms)),
    clearTimer: (h) => (this.services ? this.services.clock.clearTimer(h as never) : clearTimeout(h as ReturnType<typeof setTimeout>)),
  });

  constructor(caps: EngineCapabilities = nativeCapabilities()) {
    this.capabilities = caps;
  }

  private log(level: "debug" | "info" | "warn" | "error", msg: string, data?: Record<string, unknown>): void {
    this.services?.log(level, `native: ${msg}`, data as never);
  }

  private emit(e: Parameters<EngineEventEmitter["emit"]>[0]): void {
    if (this.loaded) this.emitter.emit(e);
  }

  async attach(view: unknown, services: EngineServices): Promise<void> {
    const v = view as Video | null;
    if (!v || typeof v.canPlayType !== "function") throw new EngineError(9001, "the native engine needs an HTMLMediaElement view");
    this.video = v;
    this.services = services;
    const on = (type: string, fn: () => void, target: EventTarget = v): void => {
      target.addEventListener(type, fn);
      this.cleanups.push(() => target.removeEventListener(type, fn));
    };
    on("loadedmetadata", () => this.onMetadata());
    on("playing", () => this.onPlaying());
    on("waiting", () => this.emit({ type: "waiting" }));
    // At the end of the media the element fires `pause` just before `ended`: that pause is not reported (§S3 rule 5).
    on("pause", () => {
      if (!v.ended) this.emit({ type: "paused" });
    });
    on("seeking", () => this.emit({ type: "seeking", to: v.currentTime }));
    on("seeked", () => this.emit({ type: "seeked", position: v.currentTime }));
    on("timeupdate", () => this.emit({ type: "timeupdate", position: v.currentTime }));
    on("ratechange", () => this.emit({ type: "ratechange", rate: v.playbackRate }));
    on("volumechange", () => this.emit({ type: "volumechange", volume: v.volume, muted: v.muted }));
    on("ended", () => this.emit({ type: "ended" }));
    on("resize", () => this.onResize());
    on("error", () => this.onError());
    this.cleanups.push(this.eme.attach(v));
    if (v.audioTracks && typeof v.audioTracks.addEventListener === "function") {
      for (const t of ["addtrack", "removetrack", "change"]) on(t, () => this.publishTracks(), v.audioTracks);
    }
    if (v.textTracks && typeof v.textTracks.addEventListener === "function") {
      for (const t of ["addtrack", "removetrack", "change"]) on(t, () => this.onTextTracksChanged(), v.textTracks);
    }
  }

  async load(req: EngineLoadRequest): Promise<EngineLoadResult> {
    const v = this.video;
    if (!v) throw new EngineError(9001, "native engine not attached");
    if (req.format !== "progressive" && req.format !== "hls") throw new EngineError(2002, `the native engine does not play ${req.format}`);
    if (req.format === "hls" && !hlsSupported()) throw new EngineError(2002, "this browser has no native HLS");
    this.resetSource();
    this.emitter.begin(req.generation);
    this.loaded = true;
    this.drmConfig = req.drm ?? {};
    this.eme.begin();
    this.format = req.format;
    this.url = req.url;
    if (Object.keys(req.headers).length > 0) this.log("warn", "request headers cannot be set on a media element src (no networkHooks); ignored", { headers: Object.keys(req.headers) });
    v.muted = req.muted;
    v.volume = Math.min(1, Math.max(0, req.volume));
    v.playbackRate = req.playbackRate;
    v.defaultPlaybackRate = req.playbackRate;
    v.preload = "auto";
    const started = this.services ? this.services.clock.now() : 0;
    const p = new Promise<EngineLoadResult>((resolve, reject) => {
      this.pendingLoad = { resolve, reject, started, req };
    });
    v.src = req.url;
    v.load();
    for (const t of req.textTracks) void this.addTextTrack(t).catch((e: unknown) => this.log("warn", "sideloaded text track not added", { error: String(e) }));
    return p;
  }

  private resetSource(): void {
    this.metadataReady = false;
    this.firstFrameSent = false;
    this.playRequested = false;
    this.variant = null;
    for (const [track, fn] of this.cueListeners) track.removeEventListener("cuechange", fn);
    this.cueListeners.clear();
    for (const el of this.sideloaded.values()) el.remove();
    this.sideloaded.clear();
    if (this.pendingLoad) {
      this.pendingLoad.reject(new EngineError(9009, "load superseded"));
      this.pendingLoad = null;
    }
  }

  private seekableRange(): { start: number; end: number } | null {
    const r = rangesOf(this.video?.seekable);
    return r.length ? { start: r[0]!.start, end: r[r.length - 1]!.end } : null;
  }

  private onMetadata(): void {
    const v = this.video;
    if (!v || !this.loaded || this.metadataReady) return;
    this.metadataReady = true;
    const live = !Number.isFinite(v.duration);
    const durationSec = live ? null : v.duration;
    if (v.videoWidth > 0 && v.videoHeight > 0) this.variant = { id: `${v.videoWidth}x${v.videoHeight}`, width: v.videoWidth, height: v.videoHeight, active: true };
    const video = this.variant ? [this.variant] : [];
    const audio = audioTracksOf(v.audioTracks);
    const text = textTracksOf(v.textTracks, new Set(this.sideloaded.keys()));
    this.watchMetadataTracks();
    const requestMs = this.services && this.pendingLoad ? this.services.clock.now() - this.pendingLoad.started : 0;
    this.emit({ type: "manifestloaded", url: this.url, format: this.format, isLive: live, durationSec, variants: video, audio, text, protection: [], timing: { requestMs, parseMs: 0 } });
    this.emit({ type: "tracks", video, audio, text });
    const pending = this.pendingLoad;
    this.pendingLoad = null;
    if (pending) {
      const start = resolveStart(pending.req.startPosition, v.duration, this.seekableRange());
      if (start !== null) {
        try {
          v.currentTime = start;
        } catch {
          this.log("warn", "start position not applied", { start });
        }
      }
      pending.resolve({ format: this.format, isLive: live, durationSec, tracks: { video, audio, text } });
    }
  }

  private onPlaying(): void {
    this.emit({ type: "playing" });
    if (this.firstFrameSent || !this.playRequested) return;
    this.firstFrameSent = true;
    const v = this.video;
    const gen = this.emitter.generation;
    const send = (): void => {
      if (this.loaded && gen === this.emitter.generation) this.emit({ type: "firstframe", monoTs: this.services ? this.services.clock.now() : 0 });
    };
    if (v && typeof v.requestVideoFrameCallback === "function" && v.videoWidth > 0) v.requestVideoFrameCallback(send);
    else send();
  }

  private onResize(): void {
    const v = this.video;
    if (!v || !this.loaded || !(v.videoWidth > 0 && v.videoHeight > 0)) return;
    const to: EngineVideoTrack = { id: `${v.videoWidth}x${v.videoHeight}`, width: v.videoWidth, height: v.videoHeight, active: true };
    if (this.variant && this.variant.id === to.id && this.firstFrameSent) return;
    const from = this.variant;
    this.variant = to;
    this.emit({ type: "variantchange", from: from && from.id !== to.id ? from : null, to, reason: from && from.id !== to.id ? "abr" : "startup" });
  }

  private onError(): void {
    const v = this.video;
    if (!v || !this.loaded) return;
    const me = v.error;
    if (!me) return;
    const platformCode = `mediaerror:${me.code}`;
    const mapped = this.services?.mapError({ source: "web-mediaerror", platformCode, context: { fatal: true } }) ?? null;
    if (mapped && mapped.code === null) return;
    const code = mapped?.code ?? (me.code === 4 ? 2002 : 3003);
    const message = `${platformCode}${me.message ? `: ${me.message}` : ""}`;
    if (this.pendingLoad) {
      const p = this.pendingLoad;
      this.pendingLoad = null;
      p.reject(new EngineError(code, message, { platformCode, url: this.url, requestType: "manifest" }));
      return;
    }
    this.emit({ type: "error", code, platformCode, message, fatal: true, url: this.url });
  }

  private publishTracks(): void {
    const v = this.video;
    if (!v || !this.loaded || !this.metadataReady) return;
    this.emit({ type: "tracks", video: this.variant ? [this.variant] : [], audio: audioTracksOf(v.audioTracks), text: textTracksOf(v.textTracks, new Set(this.sideloaded.keys())) });
  }

  private onTextTracksChanged(): void {
    this.watchMetadataTracks();
    this.publishTracks();
  }

  /** Keeps metadata tracks "hidden" (cues fire without rendering) and forwards their cues as `metadata`. */
  private watchMetadataTracks(): void {
    const list = this.video?.textTracks;
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const t = list[i]!;
      if (t.kind !== "metadata" || this.cueListeners.has(t)) continue;
      if (t.mode === "disabled") t.mode = "hidden";
      const seen = new Set<TextTrackCue>();
      const fn = (): void => {
        const cues = t.activeCues;
        if (!cues) return;
        const fresh: DataCueLike[] = [];
        for (let k = 0; k < cues.length; k++) {
          const c = cues[k]!;
          if (seen.has(c)) continue;
          seen.add(c);
          fresh.push(c as unknown as DataCueLike);
        }
        for (const ev of metadataFromCues(fresh)) this.emit(ev);
      };
      t.addEventListener("cuechange", fn);
      this.cueListeners.set(t, fn);
    }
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
      if (name === "NotSupportedError") return; // the element's error event reports it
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
    if (!Number.isFinite(v.duration)) {
      const r = this.seekableRange();
      if (r) target = Math.min(Math.max(t, r.start), r.end);
    }
    v.currentTime = target;
  }

  async recover(step: RecoveryStep, _attempt: number): Promise<void> {
    const v = this.video;
    if (!v) return;
    const pos = v.currentTime;
    if (step === "gap-jump") {
      const next = rangesOf(v.buffered).find((r) => r.start > pos && r.start - pos <= 1);
      v.currentTime = next ? next.start + 0.01 : pos + 0.1;
    } else if (step === "nudge") {
      v.currentTime = pos + 0.1;
    } else if (step === "reload-segment") {
      v.currentTime = pos;
    } else {
      const src = v.currentSrc || this.url;
      v.src = src;
      v.load();
      v.currentTime = pos;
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
    if (id !== "auto") this.log("warn", "video variant selection is not available on the native engine", { id });
  }

  selectAudio(id: string): void {
    const list = this.video?.audioTracks;
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const t = list[i]!;
      t.enabled = (t.id || `audio-${i}`) === id;
    }
  }

  selectText(id: string | null): void {
    const list = this.video?.textTracks;
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const t = list[i]!;
      if (t.kind === "metadata" || t.kind === "chapters") continue;
      t.mode = id !== null && (t.id || `text-${i}`) === id ? "showing" : "disabled";
    }
  }

  setAbrConstraints(c: AbrConstraints): void {
    const any = Object.values(c).some((x) => typeof x === "number");
    if (any && !this.warnedAbr) {
      this.warnedAbr = true;
      this.log("info", "ABR caps cannot be applied to native playback (the browser runs its own ABR)", c as Record<string, unknown>);
    }
  }

  setDrmBridge(b: DrmBridge): void {
    this.bridge = b;
  }

  async addTextTrack(t: SideloadedTextTrack): Promise<EngineTextTrack> {
    const v = this.video;
    if (!v || typeof document === "undefined") throw new EngineError(3008, "native engine not attached");
    const format = t.format ?? "auto";
    if (format !== "auto" && format !== "webvtt") throw new EngineError(3008, `the native engine renders WebVTT only (got ${format}); other formats come with the caption renderer (WEB-5)`);
    const el = document.createElement("track");
    const id = `sideloaded-${this.sideloaded.size + 1}`;
    el.id = id;
    el.kind = t.kind ?? "subtitles";
    el.srclang = t.language;
    el.label = t.label ?? t.language;
    el.src = t.url;
    v.appendChild(el);
    this.sideloaded.set(id, el);
    if (el.track) el.track.mode = "disabled";
    const out: EngineTextTrack = { id, language: t.language, kind: el.kind, sideloaded: true, label: el.label };
    if (t.forced) out.forced = true;
    this.publishTracks();
    return out;
  }

  snapshot(): EngineSnapshot {
    const v = this.video;
    if (!v) return emptySnapshot();
    const live = !Number.isFinite(v.duration) && v.readyState > 0;
    const seekable = this.seekableRange();
    let pdt: string | null = null;
    try {
      const start = v.getStartDate?.();
      if (start && Number.isFinite(start.getTime())) pdt = new Date(start.getTime() + v.currentTime * 1000).toISOString();
    } catch {
      pdt = null;
    }
    return {
      position: v.currentTime,
      durationSec: Number.isNaN(v.duration) ? null : v.duration,
      buffered: rangesOf(v.buffered),
      seekable,
      rate: v.playbackRate,
      volume: v.volume,
      muted: v.muted,
      latencySec: live && seekable ? Math.max(0, seekable.end - v.currentTime) : null,
      programDateTime: pdt,
      paused: v.paused,
      ended: v.ended,
      videoSize: v.videoWidth > 0 ? { width: v.videoWidth, height: v.videoHeight } : null,
    };
  }

  stats(): EngineStats {
    const v = this.video;
    const s = emptyStats();
    if (!v) return s;
    const q = typeof v.getVideoPlaybackQuality === "function" ? v.getVideoPlaybackQuality() : null;
    if (q) {
      s.decodedFrames = q.totalVideoFrames;
      s.droppedFrames = q.droppedVideoFrames;
      s.corruptedFrames = (q as VideoPlaybackQuality & { corruptedVideoFrames?: number }).corruptedVideoFrames ?? null;
    }
    s.variant = this.variant;
    const snap = this.snapshot();
    const r = snap.buffered.find((b) => b.start <= snap.position + 0.01 && b.end >= snap.position);
    s.bufferSec = r ? Math.max(0, r.end - snap.position) : 0;
    s.latencySec = snap.latencySec;
    return s;
  }

  async unload(): Promise<void> {
    this.loaded = false;
    this.resetSource();
    await this.eme.end().catch(() => undefined);
    const v = this.video;
    if (!v) return;
    v.pause();
    v.removeAttribute("src");
    try {
      v.load();
    } catch {
      // ignore
    }
  }

  async destroy(): Promise<void> {
    await this.unload();
    for (const c of this.cleanups.splice(0)) c();
    this.emitter.clear();
    this.video = null;
  }

  on(fn: (e: EngineEvent) => void): Unsubscribe {
    return this.emitter.on(fn);
  }
}

const PROGRESSIVE_GUESS: Readonly<Record<string, string>> = { mp4: "video/mp4", m4v: "video/mp4", m4a: "audio/mp4", webm: "video/webm", mp3: "audio/mpeg", ogg: "audio/ogg", ogv: "video/ogg", wav: "audio/wav", aac: "audio/aac", flac: "audio/flac" };

/**
 * canPlay rule: native HLS → 100 (the platform's preferred path) where the media element exposes HLS audio and text
 * renditions (`audioTracks` on media elements: Safari), else 10 (last resort: Chromium's native HLS exposes one
 * video track and no audio or text tracks, so the MSE engines are preferred there); progressive → 40/30 by
 * canPlayType, 20 unknown.
 */
export function nativeCanPlay(info: SourceInfo, canPlayType: (mime: string) => string, env: { mediaTracks: boolean }): number {
  if (info.format === "hls") return canPlayType("application/vnd.apple.mpegurl") === "" ? 0 : env.mediaTracks ? 100 : 10;
  if (info.format !== "progressive") return 0;
  const ext = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(info.url)?.[1]?.toLowerCase();
  const mime = info.mimeType ?? (ext ? PROGRESSIVE_GUESS[ext] : undefined);
  if (!mime) return 20;
  const r = canPlayType(mime);
  return r === "probably" ? 40 : r === "maybe" ? 30 : 0;
}

export function nativeEngineFactory(): EngineFactory {
  const caps = nativeCapabilities();
  return {
    id: NATIVE_ENGINE_ID,
    capabilities: caps,
    canPlay: (info: SourceInfo, _platform: PlatformServices) => {
      if (typeof document === "undefined") return 0;
      const probe = document.createElement("video");
      return nativeCanPlay(info, (m) => probe.canPlayType(m), { mediaTracks: "audioTracks" in probe });
    },
    create: () => new NativeEngine(caps),
  };
}

/** The engine as a plugin: OpenPlayer.registerPlugin(nativeEngine()). */
export function nativeEngine(): Plugin {
  return { name: "engine-native", version: "0.0.0", engines: [nativeEngineFactory()] };
}
