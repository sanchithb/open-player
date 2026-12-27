/**
 * The player's view in the page (§S2.1 CreateOptions.container): a `<video playsinline>` appended to the
 * container (or the container itself when it is a media element), its size (ResizeObserver), fullscreen
 * (element fullscreen; iPhone falls back to webkitEnterFullscreen on the video), picture-in-picture (standard API;
 * Safari presentation mode) and the page visibility. Implements PlatformServices.display.
 *
 * Rules: the element created here gets playsinline and webkit-playsinline (iOS inline playback), preload auto,
 * no native controls, width and height 100 % and object-fit contain; with ManagedMediaSource available it gets
 * disableRemotePlayback (Safari only uses ManagedMediaSource when AirPlay is disabled or an alternative source
 * exists). release() removes only what this class added.
 *
 * §S7.15 prevent: when the platform offers no element fullscreen (iPhone) and `preventNativeFullscreen()` is true
 * (a compliance overlay is visible or scheduled), setFullscreen(true) uses pseudo-fullscreen — the container fills the
 * viewport with the video inline — instead of webkitEnterFullscreen, which would bypass the overlay host.
 */
import type { DisplayService, OverlayHostScope } from "@openplayer/core";
import { isPseudoFullscreen, pseudoFullscreen } from "../overlay/dom-host.js";

type Fn = (size: { width: number; height: number }) => void;

export interface VideoHostEvents {
  fullscreenchange(fullscreen: boolean): void;
  pipchange(pip: boolean): void;
  visibilitychange(visible: boolean): void;
}

export class VideoHost implements DisplayService {
  readonly video: HTMLVideoElement | null;
  readonly overlayScopes: readonly OverlayHostScope[] = ["player", "app"];
  private readonly container: HTMLElement | null;
  private readonly created: boolean;
  private size: { width: number; height: number };
  private readonly resizeListeners = new Set<Fn>();
  private observer: ResizeObserver | null = null;
  private readonly cleanups: Array<() => void> = [];
  private events: VideoHostEvents | null = null;
  private preventNative: (() => boolean) | null;

  constructor(container?: unknown, doc: Document | undefined = typeof document !== "undefined" ? document : undefined, opts: { preventNativeFullscreen?: () => boolean } = {}) {
    this.preventNative = opts.preventNativeFullscreen ?? null;
    const el = container as HTMLElement | null | undefined;
    const isMedia = !!el && typeof (el as HTMLMediaElement).canPlayType === "function";
    this.container = el && !isMedia ? el : el && isMedia ? (el.parentElement as HTMLElement | null) : null;
    if (isMedia) {
      this.video = el as HTMLVideoElement;
      this.created = false;
    } else if (doc) {
      const v = doc.createElement("video");
      v.setAttribute("playsinline", "");
      v.setAttribute("webkit-playsinline", "");
      v.playsInline = true;
      v.preload = "auto";
      v.controls = false;
      v.style.width = "100%";
      v.style.height = "100%";
      v.style.objectFit = "contain";
      v.style.display = "block";
      if (typeof (globalThis as Record<string, unknown>).ManagedMediaSource === "function") (v as HTMLVideoElement & { disableRemotePlayback: boolean }).disableRemotePlayback = true;
      if (this.container) this.container.appendChild(v);
      this.video = v;
      this.created = true;
    } else {
      this.video = null;
      this.created = false;
    }
    this.size = this.measure() ?? { width: 1920, height: 1080 };
    const target = this.container ?? this.video;
    if (target && typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => this.onResize());
      this.observer.observe(target);
    }
    if (doc) this.listenDocument(doc);
  }

  /** The element the player draws in (the container, or the media element's parent), or null. */
  get containerElement(): HTMLElement | null {
    return this.container;
  }

  /** §S7.15: whether native (bypassing) fullscreen must be replaced by pseudo-fullscreen now. */
  setPreventNativeFullscreen(fn: (() => boolean) | null): void {
    this.preventNative = fn;
  }

  /** Connects the host to the player's display events (done by OpenPlayer.create). */
  bind(events: VideoHostEvents): void {
    this.events = events;
  }

  private measure(): { width: number; height: number } | null {
    const t = this.container ?? this.video;
    if (!t || typeof t.getBoundingClientRect !== "function") return null;
    const r = t.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    return { width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100 };
  }

  private onResize(): void {
    const s = this.measure();
    if (!s || (s.width === this.size.width && s.height === this.size.height)) return;
    this.size = s;
    for (const fn of [...this.resizeListeners]) fn({ ...s });
  }

  private listenDocument(doc: Document): void {
    const on = (target: EventTarget, type: string, fn: () => void): void => {
      target.addEventListener(type, fn);
      this.cleanups.push(() => target.removeEventListener(type, fn));
    };
    const fs = (): void => this.events?.fullscreenchange(this.isFullscreen());
    on(doc, "fullscreenchange", fs);
    on(doc, "webkitfullscreenchange", fs);
    if (this.video) {
      on(this.video, "webkitbeginfullscreen", () => this.events?.fullscreenchange(true));
      on(this.video, "webkitendfullscreen", () => this.events?.fullscreenchange(false));
      on(this.video, "enterpictureinpicture", () => this.events?.pipchange(true));
      on(this.video, "leavepictureinpicture", () => this.events?.pipchange(false));
      on(this.video, "webkitpresentationmodechanged", () => this.events?.pipchange(this.isPictureInPicture()));
    }
    on(doc, "visibilitychange", () => this.events?.visibilitychange(doc.visibilityState !== "hidden"));
  }

  mediaView(): unknown {
    return this.video;
  }

  viewSize(): { width: number; height: number } {
    return { ...this.size };
  }

  onViewResize(cb: Fn): () => void {
    this.resizeListeners.add(cb);
    return () => {
      this.resizeListeners.delete(cb);
    };
  }

  isFullscreen(): boolean {
    if (typeof document === "undefined") return false;
    const d = document as Document & { webkitFullscreenElement?: Element | null };
    const fsEl = d.fullscreenElement ?? d.webkitFullscreenElement ?? null;
    const v = this.video as (HTMLVideoElement & { webkitDisplayingFullscreen?: boolean }) | null;
    return (!!fsEl && (fsEl === this.container || fsEl === this.video)) || v?.webkitDisplayingFullscreen === true || isPseudoFullscreen(this.container);
  }

  async setFullscreen(on: boolean): Promise<void> {
    const d = document as Document & { webkitExitFullscreen?: () => Promise<void> | void; webkitFullscreenElement?: Element | null };
    const target = (this.container ?? this.video) as (HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    const v = this.video as (HTMLVideoElement & { webkitEnterFullscreen?: () => void; webkitExitFullscreen?: () => void }) | null;
    if (on) {
      if (this.isFullscreen()) return;
      if (target?.requestFullscreen) await target.requestFullscreen();
      else if (target?.webkitRequestFullscreen) await target.webkitRequestFullscreen();
      else if (this.container && this.preventNative?.() === true) {
        pseudoFullscreen(this.container, true);
        this.events?.fullscreenchange(true);
      } else if (v?.webkitEnterFullscreen) v.webkitEnterFullscreen();
      else throw new Error("fullscreen is not available");
      return;
    }
    if (!this.isFullscreen()) return;
    if (isPseudoFullscreen(this.container)) {
      pseudoFullscreen(this.container!, false);
      this.events?.fullscreenchange(false);
      return;
    }
    if (d.fullscreenElement && d.exitFullscreen) await d.exitFullscreen();
    else if (d.webkitFullscreenElement && d.webkitExitFullscreen) await d.webkitExitFullscreen();
    else v?.webkitExitFullscreen?.();
  }

  isPictureInPicture(): boolean {
    if (typeof document === "undefined" || !this.video) return false;
    const v = this.video as HTMLVideoElement & { webkitPresentationMode?: string };
    return (document as Document & { pictureInPictureElement?: Element | null }).pictureInPictureElement === this.video || v.webkitPresentationMode === "picture-in-picture";
  }

  async setPictureInPicture(on: boolean): Promise<void> {
    const v = this.video as (HTMLVideoElement & { webkitSetPresentationMode?: (m: string) => void; requestPictureInPicture?: () => Promise<unknown> }) | null;
    if (!v) throw new Error("picture-in-picture needs a video element");
    const d = document as Document & { exitPictureInPicture?: () => Promise<void> };
    if (on) {
      if (this.isPictureInPicture()) return;
      if (typeof v.requestPictureInPicture === "function") await v.requestPictureInPicture();
      else if (typeof v.webkitSetPresentationMode === "function") v.webkitSetPresentationMode("picture-in-picture");
      else throw new Error("picture-in-picture is not available");
      return;
    }
    if (!this.isPictureInPicture()) return;
    if (typeof d.exitPictureInPicture === "function" && (d as Document & { pictureInPictureElement?: Element | null }).pictureInPictureElement) await d.exitPictureInPicture();
    else v.webkitSetPresentationMode?.("inline");
  }

  release(): void {
    if (this.container && isPseudoFullscreen(this.container)) pseudoFullscreen(this.container, false);
    this.observer?.disconnect();
    this.observer = null;
    for (const c of this.cleanups.splice(0)) c();
    this.resizeListeners.clear();
    this.events = null;
    if (this.created && this.video) {
      try {
        this.video.removeAttribute("src");
        this.video.load();
      } catch {
        // ignore
      }
      this.video.remove();
    }
  }
}
