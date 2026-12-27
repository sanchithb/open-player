/**
 * The browser overlay host (§S7.6, §S7.9, §S7.10, §S7.12, §S7.15, WEB-3): draws what the core scheduler shows in a
 * closed shadow root, runs the tamper checks and applies the unrenderable-surface policy.
 *
 * - Host: one `<div data-openplayer-overlay-host>` with a closed shadow root whose stylesheet starts with
 *   `:host{all:initial}`; every node inside is styled explicitly, so host-page CSS cannot leak in. Scope app: the host
 *   is `position:fixed; inset:0` at the configured z-index in document.body (in document.fullscreenElement while one
 *   exists, in the Document Picture-in-Picture window's body while the player lives there), and instances are
 *   positioned relative to the player container's client rectangle (followed on resize, scroll and every animation
 *   frame while instances are visible). Scope player: the host is `position:absolute; inset:0` inside the container.
 *   Every inline declaration of the host carries !important, so page stylesheets cannot override it.
 * - Rendering (§S7.10): text as lines (textContent only, never markup), spans as <span>s, outline as
 *   -webkit-text-stroke with paint-order stroke fill, text-shadow, a background box; style.opacity multiplies the alpha
 *   of the text colours and background.opacity the box colour's alpha (rgba colours, so box and text fade
 *   independently). Images and sprite sheets are fetched and decoded once per URL; QR codes are an SVG path of
 *   encodeQr(); rating cards (default and kr-circle), emergency banners and forced messages with a focusable button.
 * - Motion (§S7.9): requestAnimationFrame with translate3d only; positions, frames, blink and colour cycles are
 *   functions of the monotonic time since the instance was first shown (the player clock, so a virtual clock drives
 *   them too). Reduced motion: a ticker that is not compliance-locked shows 4-second pages, a marquee an ellipsis.
 * - Tamper detection (§S7.12): while an overt instance is visible, every 500 ms on the player clock (counted from the
 *   first instance shown after none was) and on every mutation of the host, its attributes or its parent
 *   (MutationObserver on the host's parent and on document.body), each visible overt instance is checked
 *   (detached, size, viewport, transform, opacity of the host and its ancestors, elementsFromPoint at five points);
 *   the scheduler re-creates the instance and applies the tamper action.
 * - Unrenderable surfaces (§S7.15): with prevent (default) or receiver, while a compliance overlay is visible or
 *   scheduled, the video gets disablePictureInPicture and disableRemotePlayback (restored afterwards) and fullscreen
 *   without an element fullscreen API becomes pseudo-fullscreen (VideoHost); with allow, entering system PiP or native
 *   fullscreen is reported (6009, hidden_reason unrenderable-surface); with text-track, the visible texts are mirrored
 *   as cues of a hidden subtitle track that shows while the video is on a native surface.
 */
import {
  blinkVisible, bounceOffset, colorCycleIndex, encodeQr, fadeFactor, marqueeOffset, pageIndex, paginate, scrollOffset, slideInOffset,
  type OverlayHostContext, type OverlayHostScope, type OverlayRenderer, type RenderFont, type RenderedInstance, type Size, type TimerHandle,
} from "@openplayer/core";
import { codePoints, cssFont, evaluateCheck, parseRating, qrSvg, rgba, samplePoints, spritePosition, unrotatedSize, wrapText, type CheckFacts } from "./dom-helpers.js";

export const HOST_ATTRIBUTE = "data-openplayer-overlay-host";
const SVG_NS = "http://www.w3.org/2000/svg";
const CHECK_MS = 500;
const DEFAULT_Z = 2147483000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_SPRITE_BYTES = 4 * 1024 * 1024;
const MAX_SPRITE_SIDE = 4096;

const SHADOW_CSS = `
:host{all:initial}
.root{position:absolute;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;overflow:visible;pointer-events:none;contain:none}
.w{position:absolute;box-sizing:border-box;margin:0;padding:0;border:0;overflow:visible;pointer-events:none;background:transparent}
.b{position:absolute;box-sizing:border-box;display:flex;flex-direction:row;align-items:center;justify-content:flex-start;margin:0;border:0;overflow:hidden;transform-origin:50% 50%}
.t{display:block;margin:0;padding:0;border:0;white-space:pre;font-kerning:normal;text-align:start}
.ln{display:block;white-space:pre;margin:0;padding:0}
.clip{position:absolute;overflow:hidden;margin:0;padding:0;border:0}
.run{position:absolute;left:0;top:0;white-space:pre;margin:0;padding:0;will-change:transform}
.el{display:block;flex:none;margin:0;padding:0;border:0}
.btn{position:absolute;pointer-events:auto;cursor:pointer;margin:0;box-sizing:border-box;font-family:system-ui,sans-serif;border-radius:6px;border:2px solid #FFFFFF;background:#1A1A1A;color:#FFFFFF;outline:none}
.btn:focus-visible,.btn:focus{outline:3px solid #3D7EFF;outline-offset:2px}
.close{position:absolute;pointer-events:auto;cursor:pointer;margin:0;padding:0;box-sizing:border-box;border:0;border-radius:50%;background:rgba(0,0,0,0.6);color:#FFFFFF;font-family:system-ui,sans-serif;line-height:1}
.modal{pointer-events:auto;background:transparent;margin:0;padding:0;border:0}
.blackout{position:absolute;left:0;top:0;width:100%;height:100%;background:#000000;color:#FFFFFF;display:flex;align-items:center;justify-content:center;text-align:center;font:600 20px system-ui,sans-serif;pointer-events:auto;margin:0;padding:0;border:0}
.dots{position:absolute;left:0;top:0;width:0;height:0;pointer-events:none}
.dot{position:absolute;width:3px;height:3px;border-radius:50%;margin:0;padding:0;border:0}
`;

interface View {
  v: RenderedInstance;
  wrap: HTMLDivElement;
  box: HTMLDivElement;
  text: HTMLDivElement | null;
  clip: HTMLDivElement | null;
  run: HTMLDivElement | null;
  img: HTMLImageElement | null;
  sprite: HTMLDivElement | null;
  qr: { version: number; size: number; ecc: string; quietZone: number } | null;
  button: HTMLButtonElement | null;
  close: HTMLButtonElement | null;
  modal: HTMLDivElement | null;
  dots: HTMLDivElement | null;
  spriteTimer: TimerHandle | null;
  /** How the text moves: none, scroll, marquee, bounce, pages (reduced-motion ticker), ellipsis (reduced-motion marquee). */
  mode: "none" | "scroll" | "marquee" | "bounce" | "pages" | "ellipsis";
  pages: string[] | null;
  /** Current offset of the moving run (view px) and the slide-in offset of the box. */
  offset: number;
  slide: { dx: number; dy: number };
  visible: boolean;
  /** The text colour (CSS) and its alpha, after colour cycling. */
  color: string;
  textAlpha: number;
}

interface Asset {
  src: string | null;
  natural: Size | null;
  bytes: number | null;
  loaded: boolean;
  error: string | null;
  waiters: Array<() => void>;
}

export interface DomOverlayHostOptions {
  container: HTMLElement | null;
  video?: HTMLVideoElement | null;
  doc?: Document;
  zIndex?: number;
  overlaysConfig?: () => Record<string, unknown>;
  complianceActive?: () => boolean;
  onSurface?: (on: boolean, surface: string) => void;
}

type Doc = Document & { webkitFullscreenElement?: Element | null };
type Video = HTMLVideoElement & {
  disablePictureInPicture?: boolean;
  disableRemotePlayback?: boolean;
  webkitPresentationMode?: string;
  webkitSetPresentationMode?: (mode: string) => void;
  webkitDisplayingFullscreen?: boolean;
  webkitExitFullscreen?: () => void;
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Pseudo-fullscreen (§S7.15 prevent): the container fills the viewport, the video stays inline. */
const pseudoSaved = new WeakMap<HTMLElement, string>();
export function pseudoFullscreen(container: HTMLElement, on: boolean, zIndex = DEFAULT_Z - 1): void {
  if (on) {
    if (pseudoSaved.has(container)) return;
    pseudoSaved.set(container, container.style.cssText);
    const s = container.style;
    s.setProperty("position", "fixed", "important");
    s.setProperty("inset", "0", "important");
    // inset 0 with auto size fills the visible viewport (100vh is taller than it under iOS's toolbars).
    for (const k of ["left", "top", "right", "bottom"]) s.setProperty(k, "0", "important");
    s.setProperty("width", "auto", "important");
    s.setProperty("height", "auto", "important");
    s.setProperty("box-sizing", "border-box", "important");
    s.setProperty("border", "0", "important");
    s.setProperty("transform", "none", "important");
    s.setProperty("max-width", "none", "important");
    s.setProperty("max-height", "none", "important");
    s.setProperty("margin", "0", "important");
    s.setProperty("z-index", String(zIndex), "important");
    s.setProperty("background", "#000000", "important");
    container.setAttribute("data-openplayer-pseudo-fullscreen", "");
    for (const v of Array.from(container.querySelectorAll("video"))) {
      v.playsInline = true;
      v.setAttribute("playsinline", "");
    }
    return;
  }
  const prev = pseudoSaved.get(container);
  if (prev === undefined) return;
  pseudoSaved.delete(container);
  container.style.cssText = prev;
  container.removeAttribute("data-openplayer-pseudo-fullscreen");
}

export function isPseudoFullscreen(container: HTMLElement | null): boolean {
  return !!container && pseudoSaved.has(container);
}

export class DomOverlayHost implements OverlayRenderer {
  readonly scopes: readonly OverlayHostScope[] = Object.freeze(["player", "app"] as OverlayHostScope[]);
  private ctx: OverlayHostContext | null = null;
  private scope: OverlayHostScope = "player";
  private readonly doc: Doc | null;
  private readonly container: HTMLElement | null;
  private readonly video: Video | null;
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private root: HTMLDivElement | null = null;
  private blackoutEl: HTMLDivElement | null = null;
  private readonly views = new Map<string, View>();
  private readonly assets = new Map<string, Asset>();
  private checkTimer: TimerHandle | null = null;
  private raf: number | null = null;
  private rafWin: Window | null = null;
  private observers: MutationObserver[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private cleanups: Array<() => void> = [];
  private containerPosition: string | null = null;
  private policyApplied: { pip: boolean | undefined; remote: boolean | undefined } | null = null;
  private textTrack: TextTrack | null = null;
  private readonly cues = new Map<string, VTTCue>();
  private onSurfaceState = false;
  private canvas: CanvasRenderingContext2D | null | undefined;
  private reduced: MediaQueryList | null = null;
  private bound: { overlaysConfig?: () => Record<string, unknown>; complianceActive?: () => boolean; onSurface?: (on: boolean, surface: string) => void } = {};
  private checking = false;

  constructor(private readonly opts: DomOverlayHostOptions) {
    this.doc = (opts.doc ?? (typeof document !== "undefined" ? document : null)) as Doc | null;
    this.container = opts.container;
    this.video = (opts.video ?? null) as Video | null;
  }

  /** Late binding to the player (configuration, compliance state, surface reports) once it exists. */
  bindPlayer(b: { overlaysConfig?: () => Record<string, unknown>; complianceActive?: () => boolean; onSurface?: (on: boolean, surface: string) => void }): void {
    this.bound = { ...this.bound, ...b };
    // The configuration (overlays.host.zIndex) is known only now: apply it to a host attached during create().
    if (this.host) this.placeHost();
    this.evaluateSurfacePolicy();
  }

  private overlaysCfg(): Record<string, unknown> {
    try {
      const c = (this.bound.overlaysConfig ?? this.opts.overlaysConfig)?.();
      return isObj(c) ? c : {};
    } catch {
      return {};
    }
  }

  private complianceActive(): boolean {
    try {
      return (this.bound.complianceActive ?? this.opts.complianceActive)?.() === true;
    } catch {
      return false;
    }
  }

  private surface(on: boolean, s: string): void {
    (this.bound.onSurface ?? this.opts.onSurface)?.(on, s);
  }

  private zIndex(): number {
    if (typeof this.opts.zIndex === "number") return this.opts.zIndex;
    const host = this.overlaysCfg().host;
    return isObj(host) && typeof host.zIndex === "number" ? host.zIndex : DEFAULT_Z;
  }

  private win(): Window | null {
    return this.host?.ownerDocument.defaultView ?? this.doc?.defaultView ?? null;
  }

  // ------------------------------------------------------------------ host element

  attach(ctx: OverlayHostContext): void {
    if (this.ctx || !this.doc) return;
    this.ctx = ctx;
    this.scope = ctx.scope === "player" && (this.container || this.video?.parentElement) ? "player" : "app";
    const host = this.doc.createElement("div");
    host.setAttribute(HOST_ATTRIBUTE, "");
    const shadow = host.attachShadow({ mode: "closed" });
    const style = this.doc.createElement("style");
    style.textContent = SHADOW_CSS;
    shadow.appendChild(style);
    const root = this.doc.createElement("div");
    root.className = "root";
    shadow.appendChild(root);
    this.host = host;
    this.shadow = shadow;
    this.root = root;
    if (this.scope === "player") {
      const c = this.playerParent();
      if (c && this.doc.defaultView && this.doc.defaultView.getComputedStyle(c).position === "static") {
        this.containerPosition = c.style.position;
        c.style.position = "relative";
      }
    }
    this.placeHost();
    this.listen();
    this.armCheck();
    this.reduced = this.doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
    this.evaluateSurfacePolicy();
  }

  private playerParent(): HTMLElement | null {
    return this.container ?? (this.video?.parentElement as HTMLElement | null) ?? null;
  }

  /** Where the host belongs now (§S7.6): the container (player scope); else the PiP body, the fullscreen element or body. */
  private expectedParent(): Element | null {
    if (!this.doc) return null;
    if (this.scope === "player") return this.playerParent() ?? this.doc.body;
    const cdoc = this.container?.ownerDocument ?? this.doc;
    if (cdoc !== this.doc && cdoc.body) return cdoc.body;
    const fs = this.doc.fullscreenElement ?? this.doc.webkitFullscreenElement ?? null;
    if (fs && fs !== this.doc.documentElement && !(fs instanceof HTMLMediaElement)) return fs;
    return this.doc.body;
  }

  private hostStyle(): string {
    const z = this.zIndex();
    const common = `inset:0!important;left:0!important;top:0!important;right:0!important;bottom:0!important;width:auto!important;height:auto!important;z-index:${z}!important;pointer-events:none!important;overflow:hidden!important;display:block!important;opacity:1!important;visibility:visible!important;transform:none!important;filter:none!important;clip-path:none!important;mask:none!important;mix-blend-mode:normal!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;contain:layout!important`;
    return this.scope === "app" ? `position:fixed!important;${common}` : `position:absolute!important;${common}`;
  }

  /** (Re)places the host under its expected parent with its inline style restored. */
  private placeHost(): void {
    const host = this.host;
    const parent = this.expectedParent();
    if (!host || !parent) return;
    if (host.getAttribute("style") !== this.hostStyle()) host.setAttribute("style", this.hostStyle());
    if (host.parentNode !== parent) parent.appendChild(host);
    else if (this.scope === "app" && parent.lastElementChild !== host && parent === this.doc?.body) {
      // Stay the last child of body so equal z-indexes resolve in the host's favour.
      parent.appendChild(host);
    }
    for (const o of this.observers) o.takeRecords();
    this.observe();
    this.layoutRoot();
  }

  private observe(): void {
    for (const o of this.observers) o.disconnect();
    this.observers = [];
    const host = this.host;
    const W = this.win() as (Window & typeof globalThis) | null;
    if (!host || !W || typeof W.MutationObserver !== "function") return;
    const mo = new W.MutationObserver((records) => {
      const relevant = records.some((r) => r.target === host || Array.from(r.removedNodes).some((n) => n === host || (n as Node).contains?.(host)) || (r.type === "attributes" && (r.target as Node).contains?.(host)));
      if (relevant) this.scheduleCheck();
    });
    mo.observe(host, { attributes: true });
    if (host.parentNode) mo.observe(host.parentNode, { childList: true, attributes: true });
    const body = host.ownerDocument.body;
    if (body && body !== host.parentNode) mo.observe(body, { childList: true, attributes: true });
    mo.observe(host.ownerDocument.documentElement, { attributes: true });
    this.observers.push(mo);
  }

  private pendingCheck = false;
  private scheduleCheck(): void {
    if (this.pendingCheck) return;
    this.pendingCheck = true;
    void Promise.resolve().then(() => {
      this.pendingCheck = false;
      this.runChecks();
    });
  }

  private listen(): void {
    const doc = this.doc!;
    const on = (t: EventTarget, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions): void => {
      t.addEventListener(type, fn, opts);
      this.cleanups.push(() => t.removeEventListener(type, fn, opts));
    };
    const replace = (): void => this.placeHost();
    on(doc, "fullscreenchange", replace);
    on(doc, "webkitfullscreenchange", replace);
    const w = doc.defaultView;
    if (w) {
      on(w, "scroll", () => this.layoutRoot(), { capture: true, passive: true });
      on(w, "resize", () => this.layoutRoot());
      const dpip = (w as Window & { documentPictureInPicture?: EventTarget }).documentPictureInPicture;
      if (dpip) {
        on(dpip, "enter", (e) => {
          const pipWin = (e as Event & { window?: Window }).window;
          // The app moves the player into the PiP window right after it opens: follow it on the next frames.
          const follow = (n: number): void => {
            this.placeHost();
            if (n > 0) (pipWin ?? w).requestAnimationFrame(() => follow(n - 1));
          };
          follow(10);
          pipWin?.addEventListener("pagehide", () => setTimeout(() => this.placeHost(), 0), { once: true });
        });
      }
    }
    const target = this.container ?? this.video;
    const W = w as (Window & typeof globalThis) | null;
    if (target && W && typeof W.ResizeObserver === "function") {
      this.resizeObserver = new W.ResizeObserver(() => this.layoutRoot());
      this.resizeObserver.observe(target);
    }
    const v = this.video;
    if (v) {
      const surf = (onSurface: boolean, name: string) => () => this.onVideoSurface(onSurface, name);
      on(v, "enterpictureinpicture", surf(true, "pip"));
      on(v, "leavepictureinpicture", surf(false, "pip"));
      on(v, "webkitbeginfullscreen", surf(true, "native-fullscreen"));
      on(v, "webkitendfullscreen", surf(false, "native-fullscreen"));
      on(v, "webkitpresentationmodechanged", () => {
        const mode = (v as HTMLVideoElement & { webkitPresentationMode?: string }).webkitPresentationMode;
        this.onVideoSurface(mode === "picture-in-picture" || mode === "fullscreen", mode === "fullscreen" ? "native-fullscreen" : "pip");
      });
    }
  }

  /** The video moved to (or left) a surface the host cannot draw on (§S7.15). */
  private onVideoSurface(on: boolean, name: string): void {
    const mode = this.overlaysCfg().unrenderableSurface ?? "prevent";
    if (mode === "text-track") {
      if (this.textTrack) this.textTrack.mode = on ? "showing" : "hidden";
      return;
    }
    if (on && (mode === "prevent" || mode === "receiver") && this.complianceActive()) {
      this.leaveNativeSurfaces();
      return;
    }
    if (mode !== "allow") return;
    if (on === this.onSurfaceState) return;
    this.onSurfaceState = on;
    this.surface(on, name);
  }

  private layoutRoot(): void {
    const root = this.root;
    if (!root) return;
    if (this.scope === "player") {
      // View coordinates start at the container's border box (what the video host measures as the view), so the
      // root is moved out by the container's border widths (the host itself covers the padding box).
      const p = this.playerParent();
      const cs = p ? this.win()?.getComputedStyle(p) : null;
      const bw = (k: "borderLeftWidth" | "borderTopWidth" | "borderRightWidth" | "borderBottomWidth"): number => (cs ? parseFloat(cs[k]) || 0 : 0);
      const [bl, bt, br, bb] = [bw("borderLeftWidth"), bw("borderTopWidth"), bw("borderRightWidth"), bw("borderBottomWidth")];
      root.style.left = `${-bl}px`;
      root.style.top = `${-bt}px`;
      root.style.width = bl + br ? `calc(100% + ${bl + br}px)` : "100%";
      root.style.height = bt + bb ? `calc(100% + ${bt + bb}px)` : "100%";
      return;
    }
    const r = this.container?.getBoundingClientRect();
    root.style.left = `${r ? r.left : 0}px`;
    root.style.top = `${r ? r.top : 0}px`;
    root.style.width = `${r ? r.width : 0}px`;
    root.style.height = `${r ? r.height : 0}px`;
  }

  // ------------------------------------------------------------------ assets

  private asset(url: string, sprite: boolean): Asset {
    let a = this.assets.get(url);
    if (a) return a;
    a = { src: null, natural: null, bytes: null, loaded: false, error: null, waiters: [] };
    this.assets.set(url, a);
    void this.load(url, a, sprite);
    return a;
  }

  private async load(url: string, a: Asset, sprite: boolean): Promise<void> {
    const W = this.doc?.defaultView as (Window & typeof globalThis) | null;
    if (!W) return;
    let src = url;
    try {
      if (/^(https?:|data:|blob:)/.test(url) && typeof W.fetch === "function") {
        const res = await W.fetch(url, { mode: "cors", credentials: "omit", cache: "force-cache" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        a.bytes = blob.size;
        src = W.URL.createObjectURL(blob);
      }
    } catch {
      // CORS or network: the element loads it directly; the byte limit cannot be checked then.
      src = url;
    }
    const img = new W.Image();
    img.decoding = "async";
    await new Promise<void>((resolve) => {
      img.onload = () => resolve();
      img.onerror = () => {
        a.error = "the image does not load or decode";
        resolve();
      };
      img.src = src;
    });
    if (!a.error) {
      try {
        await img.decode();
      } catch {
        // decoded at paint
      }
      a.natural = { width: img.naturalWidth, height: img.naturalHeight };
      a.src = src;
      const limit = sprite ? MAX_SPRITE_BYTES : MAX_IMAGE_BYTES;
      if (a.bytes !== null && a.bytes > limit) a.error = `${sprite ? "sprite sheet" : "image"} of ${a.bytes} bytes exceeds ${limit} (§S7.4 rule 7)`;
      else if (sprite && (img.naturalWidth > MAX_SPRITE_SIDE || img.naturalHeight > MAX_SPRITE_SIDE)) a.error = `sprite sheet of ${img.naturalWidth}×${img.naturalHeight} px exceeds 4096×4096 (§S7.4 rule 7)`;
    }
    a.loaded = !a.error;
    for (const w of a.waiters.splice(0)) w();
  }

  imageSize(url: string): Size | null {
    const a = this.asset(url, false);
    return a.loaded ? a.natural : null;
  }

  preload(url: string): void {
    this.asset(url, false);
  }

  // ------------------------------------------------------------------ text metrics

  measureText(text: string, font: RenderFont, maxWidthPx: number): { lines: string[]; width: number; lineHeight: number } | null {
    if (this.canvas === undefined) {
      try {
        const W = this.doc?.defaultView as (Window & typeof globalThis) | null;
        const c = W && typeof W.OffscreenCanvas === "function" ? new W.OffscreenCanvas(1, 1).getContext("2d") : this.doc?.createElement("canvas").getContext("2d");
        this.canvas = (c as CanvasRenderingContext2D | null) ?? null;
      } catch {
        this.canvas = null;
      }
    }
    const ctx = this.canvas;
    if (!ctx) return null;
    ctx.font = cssFont(font);
    const width = (s: string): number => ctx.measureText(s).width + font.letterSpacingPx * codePoints(s);
    const r = wrapText(text, maxWidthPx, width);
    return { lines: r.lines, width: r.width, lineHeight: 1.2 * font.sizePx };
  }

  // ------------------------------------------------------------------ instances

  show(v: RenderedInstance): void {
    if (!this.root || !this.doc) return;
    const old = this.views.get(v.key);
    if (old) this.removeView(old);
    const view = this.build(v);
    this.views.set(v.key, view);
    this.armCheck();
    if (view.button) view.button.focus({ preventScroll: true });
    this.evaluateSurfacePolicy();
    this.trackCue(v, true);
    this.layoutRoot();
    this.animate(view, this.now());
    this.requestFrame();
  }

  update(v: RenderedInstance): void {
    const old = this.views.get(v.key);
    if (!old) {
      this.show(v);
      return;
    }
    const focused = !!old.button && this.shadow?.activeElement === old.button;
    this.removeView(old);
    const view = this.build(v);
    this.views.set(v.key, view);
    if (focused && view.button) view.button.focus({ preventScroll: true });
    this.trackCue(v, true);
    this.animate(view, this.now());
    this.requestFrame();
  }

  hide(key: string): void {
    const view = this.views.get(key);
    if (!view) return;
    this.views.delete(key);
    this.removeView(view);
    this.disarmCheckIfIdle();
    this.trackCue(view.v, false);
    this.evaluateSurfacePolicy();
  }

  recreate(key: string): void {
    this.placeHost();
    const view = this.views.get(key);
    if (!view) return;
    this.removeView(view);
    const fresh = this.build(view.v);
    this.views.set(key, fresh);
    this.animate(fresh, this.now());
    this.requestFrame();
    for (const o of this.observers) o.takeRecords();
  }

  blackout(on: boolean, message: string | null): void {
    if (!this.root || !this.doc) return;
    if (!on) {
      this.blackoutEl?.remove();
      this.blackoutEl = null;
      return;
    }
    if (!this.blackoutEl) {
      const b = this.doc.createElement("div");
      b.className = "blackout";
      b.style.zIndex = "2147483647";
      b.setAttribute("role", "alert");
      this.blackoutEl = b;
    }
    this.blackoutEl.textContent = message ?? "";
    this.root.appendChild(this.blackoutEl);
  }

  private now(): number {
    return this.ctx ? this.ctx.clock.now() : 0;
  }

  private removeView(view: View): void {
    view.wrap.remove();
    view.modal?.remove();
    view.dots?.remove();
    if (view.spriteTimer !== null && this.ctx) this.ctx.clock.clearTimer(view.spriteTimer);
    view.spriteTimer = null;
  }

  private announce(): string {
    const a = this.overlaysCfg().announce;
    return a === "never" || a === "all" ? a : "emergency";
  }

  private reducedMotion(): boolean {
    return this.reduced?.matches === true;
  }

  /** Builds the DOM of one instance (§S7.10). */
  private build(v: RenderedInstance): View {
    const doc = this.doc!;
    const el = (cls: string): HTMLDivElement => {
      const d = doc.createElement("div");
      d.className = cls;
      return d;
    };
    const wrap = el("w");
    wrap.style.left = `${v.rect.x}px`;
    wrap.style.top = `${v.rect.y}px`;
    wrap.style.width = `${v.rect.w}px`;
    wrap.style.height = `${v.rect.h}px`;
    wrap.style.zIndex = String(Math.max(1, Math.round(v.z)));
    const covert = v.visibility === "covert";
    const textMul = covert ? v.covertAlpha : v.style.opacity;
    const textColor = rgba(v.style.color, textMul);
    const bgColor = covert ? rgba("#00000000", 0) : rgba(v.style.background.color, v.style.background.opacity);
    // The unrotated box inside its rotation-bounding rectangle.
    const els: Array<{ w: number; h: number }> = [];
    if (v.image) els.push({ w: v.image.wPx, h: v.image.hPx });
    if (v.sprite) els.push({ w: v.sprite.wPx, h: v.sprite.hPx });
    if (v.qr) els.push({ w: v.qr.sizePx, h: v.qr.sizePx });
    const textW = v.text !== null ? v.textWidthPx : 0;
    const textH = v.text !== null ? v.lines.length * v.lineHeightPx : 0;
    const contentW = els.reduce((n, e) => n + e.w, 0) + els.length * (v.text !== null ? v.paddingPx : 0) + Math.max(0, els.length - 1) * (v.text === null ? v.paddingPx : 0) + textW + 2 * v.paddingPx;
    const contentH = Math.max(textH, ...els.map((e) => e.h), 0) + 2 * v.paddingPx;
    const size = unrotatedSize(v.rect.w, v.rect.h, v.style.rotationDeg, { w: contentW, h: contentH });
    const box = el("b");
    box.style.width = `${size.w}px`;
    box.style.height = `${size.h}px`;
    box.style.left = `${(v.rect.w - size.w) / 2}px`;
    box.style.top = `${(v.rect.h - size.h) / 2}px`;
    box.style.padding = `${v.paddingPx}px`;
    box.style.gap = `${v.paddingPx}px`;
    box.style.borderRadius = `${v.radiusPx}px`;
    box.style.background = bgColor.css;
    if (v.style.rotationDeg !== 0) box.style.transform = `rotate(${v.style.rotationDeg}deg)`;
    box.setAttribute("dir", v.dir);
    if (v.lang) box.setAttribute("lang", v.lang);
    wrap.appendChild(box);
    const view: View = {
      v, wrap, box, text: null, clip: null, run: null, img: null, sprite: null, qr: null, button: null, close: null, modal: null, dots: null,
      spriteTimer: null, mode: "none", pages: null, offset: 0, slide: { dx: 0, dy: 0 }, visible: true, color: textColor.css, textAlpha: textColor.alpha,
    };
    // Accessibility (§S7.14).
    if (v.kind === "fingerprint" || covert) wrap.setAttribute("aria-hidden", "true");
    else if (v.kind === "emergency" && this.announce() !== "never") {
      wrap.setAttribute("role", "alert");
      wrap.setAttribute("aria-live", "assertive");
    } else if ((v.kind === "osd" || v.kind === "ticker") && this.announce() === "all") {
      wrap.setAttribute("role", "status");
      wrap.setAttribute("aria-live", "polite");
    }
    if (v.image) {
      const a = this.asset(v.image.url, false);
      const img = doc.createElement("img");
      img.className = "el";
      img.alt = "";
      img.draggable = false;
      img.style.width = `${v.image.wPx}px`;
      img.style.height = `${v.image.hPx}px`;
      img.style.objectFit = v.image.fit;
      const set = (): void => {
        if (a.error) this.ctx?.assetError(v.key, 6004, a.error);
        else if (a.src) img.src = a.src;
      };
      if (a.loaded || a.error) set();
      else a.waiters.push(set);
      view.img = img;
      box.appendChild(img);
    }
    if (v.sprite) {
      const sp = v.sprite;
      const a = this.asset(sp.url, true);
      const d = el("el");
      d.style.width = `${sp.wPx}px`;
      d.style.height = `${sp.hPx}px`;
      d.style.backgroundRepeat = "no-repeat";
      const apply = (): void => {
        if (a.error) {
          this.ctx?.assetError(v.key, 6004, a.error);
          return;
        }
        if (!a.src || !a.natural) return;
        const scale = sp.wPx / sp.frameWidth;
        d.style.backgroundImage = `url("${a.src}")`;
        d.style.backgroundSize = `${a.natural.width * scale}px ${a.natural.height * scale}px`;
        if (view.spriteTimer !== null && this.ctx) this.ctx.clock.clearTimer(view.spriteTimer);
        view.spriteTimer = null;
      };
      if (a.loaded || a.error) apply();
      else {
        a.waiters.push(apply);
        // §S7.10: wait up to 1 s after the start for the sheet, then skip the instance with 6005.
        if (this.ctx) {
          view.spriteTimer = this.ctx.clock.setTimer(() => {
            view.spriteTimer = null;
            if (!a.loaded && this.views.get(v.key) === view) this.ctx?.assetError(v.key, 6005, `sprite sheet ${sp.url} not ready 1 s after the start (§S7.10)`);
          }, 1000);
        }
      }
      view.sprite = d;
      box.appendChild(d);
    }
    if (v.qr) {
      const sym = encodeQr(v.qr.data, v.qr.ecc);
      if (!sym) {
        this.ctx?.assetError(v.key, 6004, "QR data does not fit a QR symbol at this error-correction level (§S7.10)");
      } else {
        const p = qrSvg(sym, v.qr.quietZone);
        const svg = doc.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", "el");
        svg.setAttribute("viewBox", `0 0 ${p.side} ${p.side}`);
        svg.setAttribute("width", String(v.qr.sizePx));
        svg.setAttribute("height", String(v.qr.sizePx));
        svg.setAttribute("shape-rendering", "crispEdges");
        svg.setAttribute("aria-hidden", "true");
        const bg = doc.createElementNS(SVG_NS, "rect");
        bg.setAttribute("width", String(p.side));
        bg.setAttribute("height", String(p.side));
        bg.setAttribute("fill", v.qr.colors.light);
        const path = doc.createElementNS(SVG_NS, "path");
        path.setAttribute("d", p.d);
        path.setAttribute("fill", v.qr.colors.dark);
        svg.appendChild(bg);
        svg.appendChild(path);
        box.appendChild(svg);
        view.qr = { version: sym.version, size: sym.size, ecc: sym.ecc, quietZone: v.qr.quietZone };
      }
    }
    if (v.kind === "rating-card") this.buildRating(view);
    else if (v.text !== null) this.buildText(view, textColor.css);
    if (v.covertPoints && v.covertPoints.length) {
      const dots = el("dots");
      for (const p of v.covertPoints) {
        const d = el("dot");
        d.style.left = `${v.anchorRect.x + p.x * v.anchorRect.w - 1.5}px`;
        d.style.top = `${v.anchorRect.y + p.y * v.anchorRect.h - 1.5}px`;
        d.style.background = rgba(p.bit === 1 ? "#FFFFFF" : "#000000", v.covertAlpha).css;
        dots.appendChild(d);
      }
      dots.setAttribute("aria-hidden", "true");
      view.dots = dots;
    }
    if (v.behavior.requireAck) this.buildAck(view);
    else if (v.behavior.dismissible) this.buildClose(view);
    if (view.modal) this.root!.appendChild(view.modal);
    this.root!.appendChild(wrap);
    if (view.dots) this.root!.appendChild(view.dots);
    if (this.blackoutEl) this.root!.appendChild(this.blackoutEl);
    return view;
  }

  private textStyle(t: HTMLElement, v: RenderedInstance, color: string): void {
    const s = t.style;
    s.fontFamily = v.font.family;
    s.fontSize = `${v.font.sizePx}px`;
    s.fontWeight = String(v.font.weight);
    s.fontStyle = v.font.italic ? "italic" : "normal";
    s.letterSpacing = `${v.font.letterSpacingPx}px`;
    s.lineHeight = `${v.lineHeightPx}px`;
    s.color = color;
    const scale = Math.min(v.view.width / 1920, v.view.height / 1080);
    const covert = v.visibility === "covert";
    if (v.style.outline && !covert) {
      const o = rgba(v.style.outline.color, v.style.opacity);
      s.setProperty("-webkit-text-stroke", `${v.style.outline.width * scale}px ${o.css}`);
      s.setProperty("paint-order", "stroke fill");
    }
    if (v.style.shadow && !covert) {
      const sh = v.style.shadow;
      s.textShadow = `${sh.dx * scale}px ${sh.dy * scale}px ${sh.blur * scale}px ${rgba(sh.color, v.style.opacity).css}`;
    }
  }

  /** Text lines, rich-text spans, or a moving run (ticker, marquee, bounce, §S7.9). */
  private buildText(view: View, color: string): void {
    const v = view.v;
    const doc = this.doc!;
    const t = doc.createElement("div");
    t.className = "t";
    this.textStyle(t, v, color);
    const reduced = this.reducedMotion() && !v.complianceLocked;
    const moving = v.motion.type === "scroll" || v.motion.type === "marquee" || v.motion.type === "bounce";
    const fill = (target: HTMLElement, text: string): void => {
      if (v.spans && text === v.text) {
        for (const sp of v.spans) {
          const s = doc.createElement("span");
          s.textContent = sp.text;
          if (sp.color) s.style.color = rgba(sp.color, v.visibility === "covert" ? v.covertAlpha : v.style.opacity).css;
          if (sp.weight) s.style.fontWeight = String(sp.weight);
          if (sp.italic !== undefined) s.style.fontStyle = sp.italic ? "italic" : "normal";
          target.appendChild(s);
        }
      } else target.textContent = text;
    };
    if (!moving) {
      if (v.spans) {
        const ln = doc.createElement("div");
        ln.className = "ln";
        ln.style.whiteSpace = "pre-wrap";
        fill(ln, v.text ?? "");
        t.appendChild(ln);
      } else {
        for (const line of v.lines.length ? v.lines : [v.text ?? ""]) {
          const ln = doc.createElement("div");
          ln.className = "ln";
          ln.textContent = line;
          t.appendChild(ln);
        }
      }
      view.text = t;
      view.box.appendChild(t);
      return;
    }
    // A clipped area with a run moved by translate3d (§S7.9: compositor transforms, never re-laid out per frame).
    const clip = doc.createElement("div");
    clip.className = "clip";
    const inset = v.motion.type === "scroll" ? 0 : v.paddingPx;
    clip.style.left = `${inset}px`;
    clip.style.right = `${inset}px`;
    clip.style.top = "0px";
    clip.style.bottom = "0px";
    const run = doc.createElement("div");
    run.className = "run";
    this.textStyle(run, v, color);
    run.style.top = `${v.paddingPx}px`;
    if (reduced && v.motion.type === "scroll") {
      const inner = v.rect.w - 2 * v.paddingPx;
      const measure = (s: string): number => this.measureText(s, v.font, Infinity)?.width ?? codePoints(s) * 0.6 * v.font.sizePx;
      view.pages = paginate((v.text ?? "").split(" "), (line) => measure(line) <= inner);
      view.mode = "pages";
      run.style.left = `${v.paddingPx}px`;
    } else if (reduced && (v.motion.type === "marquee" || v.motion.type === "bounce")) {
      view.mode = "ellipsis";
      run.style.position = "static";
      run.style.display = "block";
      run.style.overflow = "hidden";
      run.style.textOverflow = "ellipsis";
      run.style.whiteSpace = "nowrap";
      run.style.width = "100%";
      run.style.boxSizing = "border-box";
      run.style.paddingTop = `${v.paddingPx}px`;
      run.style.top = "0px";
    } else {
      view.mode = v.motion.type === "scroll" ? "scroll" : v.motion.type === "marquee" ? "marquee" : "bounce";
    }
    if (view.mode !== "pages") fill(run, v.text ?? "");
    clip.appendChild(run);
    t.appendChild(clip);
    t.style.position = "absolute";
    t.style.left = "0px";
    t.style.top = "0px";
    t.style.width = "100%";
    t.style.height = "100%";
    view.text = t;
    view.clip = clip;
    view.run = run;
    view.box.appendChild(t);
  }

  /** Rating card (§S7.10): default box, or the Korean yellow circle (§S18.6). */
  private buildRating(view: View): void {
    const v = view.v;
    const doc = this.doc!;
    const { value, descriptors } = parseRating(v.text);
    const rc = this.overlaysCfg().ratingCard;
    const style = isObj(rc) && rc.style === "kr-circle" ? "kr-circle" : "default";
    view.box.setAttribute("data-rating-style", style);
    const t = doc.createElement("div");
    t.className = "t";
    this.textStyle(t, v, view.color);
    if (style === "kr-circle") {
      const d = Math.max(1, Math.min(v.rect.w, v.rect.h) - 2);
      view.box.style.background = "transparent";
      const circle = doc.createElement("div");
      circle.className = "el";
      circle.style.width = `${d}px`;
      circle.style.height = `${d}px`;
      circle.style.borderRadius = "50%";
      circle.style.boxSizing = "border-box";
      circle.style.border = `${Math.max(2, d * 0.08)}px solid #FFFFFF`;
      circle.style.background = "rgba(255, 204, 0, 0.85)";
      circle.style.color = "#000000";
      circle.style.display = "flex";
      circle.style.alignItems = "center";
      circle.style.justifyContent = "center";
      circle.style.fontFamily = v.font.family;
      circle.style.fontWeight = "800";
      circle.style.fontSize = `${d * 0.5}px`;
      circle.style.lineHeight = "1";
      circle.textContent = value;
      view.box.style.justifyContent = "center";
      view.box.style.padding = "0px";
      view.box.appendChild(circle);
      view.text = circle;
      return;
    }
    // Default: the value on the first line and the descriptors on the second, exactly as the scheduler measured them
    // (its lines and box); a manual card whose single line still holds the "|" separator shows it as a space.
    const lines = v.lines.length ? v.lines : [value, ...(descriptors.length ? [descriptors.join(", ")] : [])];
    for (const [i, line] of lines.entries()) {
      const ln = doc.createElement("div");
      ln.className = "ln";
      ln.textContent = lines.length === 1 ? line.replace("|", " ") : line;
      if (i === 0) ln.setAttribute("data-rating-value", value);
      t.appendChild(ln);
    }
    view.box.style.flexDirection = "column";
    view.box.style.justifyContent = "center";
    view.text = t;
    view.box.appendChild(t);
  }

  /** Forced message (§S7.10): a focusable acknowledgement button; modal player or app blocks input. */
  private buildAck(view: View): void {
    const v = view.v;
    const doc = this.doc!;
    const b = doc.createElement("button");
    b.type = "button";
    b.className = "btn";
    b.textContent = v.ackLabel ?? "OK";
    const fs = Math.max(12, v.font.sizePx * 0.8);
    b.style.fontSize = `${fs}px`;
    b.style.padding = `${fs * 0.35}px ${fs}px`;
    b.style.left = "50%";
    b.style.top = `calc(100% + ${Math.max(4, v.paddingPx)}px)`;
    b.style.transform = "translateX(-50%)";
    let viaKey = false;
    b.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        viaKey = true;
        this.ctx?.acknowledge(v.key, "key");
      }
    });
    b.addEventListener("click", (e) => {
      if (viaKey) return;
      const pt = (e as PointerEvent).pointerType;
      this.ctx?.acknowledge(v.key, pt === "touch" ? "touch" : (e as MouseEvent).detail === 0 && !pt ? "key" : "mouse");
    });
    view.button = b;
    view.wrap.appendChild(b);
    view.wrap.setAttribute("role", "alertdialog");
    view.wrap.setAttribute("aria-modal", v.behavior.modal === "app" ? "true" : "false");
    const modal = doc.createElement("div");
    modal.className = "modal";
    modal.style.position = v.behavior.modal === "app" ? "fixed" : "absolute";
    modal.style.left = "0px";
    modal.style.top = "0px";
    modal.style.width = v.behavior.modal === "app" ? "100vw" : "100%";
    modal.style.height = v.behavior.modal === "app" ? "100vh" : "100%";
    modal.style.zIndex = String(Math.max(1, Math.round(v.z) - 1));
    modal.setAttribute("data-modal", v.behavior.modal);
    view.modal = modal;
  }

  private buildClose(view: View): void {
    const v = view.v;
    const b = this.doc!.createElement("button");
    b.type = "button";
    b.className = "close";
    b.textContent = "×";
    b.setAttribute("aria-label", "Close");
    const s = Math.max(16, v.font.sizePx * 0.8);
    b.style.width = `${s}px`;
    b.style.height = `${s}px`;
    b.style.fontSize = `${s * 0.8}px`;
    b.style.right = `${-s / 2}px`;
    b.style.top = `${-s / 2}px`;
    b.addEventListener("click", (e) => {
      const pt = (e as PointerEvent).pointerType;
      this.ctx?.dismiss(v.key, pt === "touch" ? "touch" : (e as MouseEvent).detail === 0 ? "key" : "mouse");
    });
    view.close = b;
    view.wrap.appendChild(b);
  }

  // ------------------------------------------------------------------ animation (§S7.9)

  private requestFrame(): void {
    const w = this.win();
    if (this.raf !== null || !w || typeof w.requestAnimationFrame !== "function") return;
    this.rafWin = w;
    this.raf = w.requestAnimationFrame(() => {
      this.raf = null;
      if (!this.ctx || !this.host) return;
      if (this.scope === "app") this.layoutRoot();
      const now = this.now();
      let more = false;
      for (const view of this.views.values()) more = this.animate(view, now) || more;
      if (more || (this.scope === "app" && this.views.size > 0)) this.requestFrame();
    });
  }

  /** Applies the state at `now`; returns true while the instance keeps changing. */
  private animate(view: View, now: number): boolean {
    const v = view.v;
    const t = Math.max(0, now - v.startedAtMono);
    let changing = false;
    // Fade and slide-in act on the whole instance.
    if (v.motion.type === "fade") {
      view.wrap.style.opacity = String(fadeFactor(t, v.motion.fadeMs, v.durationMs));
      changing = true;
    }
    view.slide = { dx: 0, dy: 0 };
    if (v.motion.type === "slide-in") {
      view.slide = slideInOffset(t, v.motion.fadeMs, v.rect, v.view);
      view.wrap.style.transform = `translate3d(${view.slide.dx}px, ${view.slide.dy}px, 0)`;
      changing = t < v.motion.fadeMs;
    }
    // Moving runs.
    if (view.run && (view.mode === "scroll" || view.mode === "marquee" || view.mode === "bounce")) {
      const vertical = v.motion.direction === "up" || v.motion.direction === "down";
      const inner = view.mode === "scroll" ? (vertical ? v.rect.h : v.rect.w) : v.rect.w - 2 * v.paddingPx;
      const textExtent = vertical ? v.lines.length * v.lineHeightPx : v.textWidthPx;
      const p = { extent: inner, textExtent, speedPx: v.motion.speedPx, gapPx: v.motion.gapPxScaled, loops: v.motion.loops };
      let offset: number;
      let visible = true;
      if (view.mode === "scroll") {
        const s = scrollOffset(t, p);
        offset = s.offset;
        visible = s.visible;
      } else if (view.mode === "marquee") {
        const m = marqueeOffset(t, p);
        offset = m.offset;
        visible = m.visible;
      } else offset = bounceOffset(t, p).offset;
      const mirrored = v.motion.direction === "ltr" || v.motion.direction === "down";
      if (mirrored && view.mode !== "bounce") offset = inner - textExtent - offset;
      view.offset = offset;
      view.run.style.visibility = visible ? "visible" : "hidden";
      view.run.style.transform = vertical ? `translate3d(0, ${offset - v.paddingPx}px, 0)` : `translate3d(${offset}px, 0, 0)`;
      changing = true;
    } else if (view.run && view.mode === "pages" && view.pages) {
      const page = view.pages[pageIndex(t, view.pages.length)] ?? "";
      if (view.run.textContent !== page) view.run.textContent = page;
      changing = view.pages.length > 1;
    }
    // Blink and colour cycle (clamped by seizure safety in the core).
    let shown = true;
    if (v.style.blink) {
      shown = blinkVisible(t, v.style.blink.periodMs, v.style.blink.duty);
      view.box.style.visibility = shown ? "visible" : "hidden";
      changing = true;
    }
    view.visible = shown;
    if (v.style.colorCycle && v.style.colorCycle.palette.length && view.text) {
      const c = rgba(v.style.colorCycle.palette[colorCycleIndex(t, v.style.colorCycle.intervalMs, v.style.colorCycle.palette.length)], v.style.opacity);
      view.color = c.css;
      view.textAlpha = c.alpha;
      view.text.style.color = c.css;
      if (view.run) view.run.style.color = c.css;
      changing = true;
    }
    if (view.sprite && v.sprite) {
      const a = this.assets.get(v.sprite.url);
      if (a?.loaded) {
        const pos = spritePosition(t, v.sprite, v.sprite.wPx / v.sprite.frameWidth);
        view.sprite.style.backgroundPosition = `${pos.x}px ${pos.y}px`;
      }
      changing = true;
    }
    return changing;
  }

  // ------------------------------------------------------------------ tamper detection (§S7.12)

  /**
   * The 500 ms check runs while an overt instance is visible (§S7.12), counted from the moment the first one appeared
   * after none was; with nothing overt on screen no timer runs (long virtual-clock advances stay cheap).
   */
  private armCheck(): void {
    if (!this.ctx || this.checkTimer !== null || !this.hasOvert()) return;
    this.checkTimer = this.ctx.clock.setTimer(() => {
      this.checkTimer = null;
      this.runChecks();
      this.armCheck();
    }, CHECK_MS);
  }

  private hasOvert(): boolean {
    for (const view of this.views.values()) if (view.v.visibility !== "covert") return true;
    return false;
  }

  /** Stops the check timer when no overt instance is left. */
  private disarmCheckIfIdle(): void {
    if (this.checkTimer === null || this.hasOvert() || !this.ctx) return;
    this.ctx.clock.clearTimer(this.checkTimer);
    this.checkTimer = null;
  }

  private ancestorsOpacity(): number {
    const host = this.host;
    const W = this.win();
    if (!host || !W) return 1;
    let product = 1;
    for (let el: Element | null = host; el; el = el.parentElement) {
      const cs = W.getComputedStyle(el);
      const o = Number.parseFloat(cs.opacity);
      if (Number.isFinite(o)) product *= o;
      const f = /opacity\(\s*([0-9.]+)(%?)\s*\)/.exec(cs.filter ?? "");
      if (f) product *= f[2] === "%" ? Number(f[1]) / 100 : Number(f[1]);
      if (el === host && (cs.visibility === "hidden" || cs.visibility === "collapse")) product = 0;
    }
    return product;
  }

  private facts(view: View): CheckFacts {
    const host = this.host!;
    const doc = host.ownerDocument;
    const W = doc.defaultView;
    const attached = host.isConnected && view.wrap.isConnected && host.parentNode === this.expectedParent();
    const r = view.wrap.getBoundingClientRect();
    const rect = { x: r.left - view.slide.dx, y: r.top - view.slide.dy, w: r.width, h: r.height };
    const viewport = { w: W?.innerWidth ?? 0, h: W?.innerHeight ?? 0 };
    const samples: boolean[] = [];
    if (attached && rect.w > 1 && rect.h > 1) {
      // The host does not take pointer events; its box does while the points are tested (inside the closed shadow
      // root, so the page's observers see nothing), then the state is restored.
      const prev = view.wrap.style.pointerEvents;
      view.wrap.style.pointerEvents = "auto";
      try {
        for (const p of samplePoints({ x: r.left, y: r.top, w: r.width, h: r.height })) {
          if (p.x < 0 || p.y < 0 || p.x >= viewport.w || p.y >= viewport.h) continue;
          const hit = doc.elementsFromPoint(p.x, p.y);
          samples.push(hit[0] === host);
        }
      } finally {
        view.wrap.style.pointerEvents = prev;
      }
    }
    return { attached, rect, placed: { w: view.v.rect.w, h: view.v.rect.h }, viewport, opacity: this.ancestorsOpacity(), topmostSamples: samples };
  }

  private runChecks(): void {
    if (!this.ctx || !this.host || this.checking) return;
    this.checking = true;
    try {
      this.evaluateSurfacePolicy();
      for (const view of [...this.views.values()]) {
        if (view.v.visibility === "covert") continue;
        const result = evaluateCheck(this.facts(view));
        this.ctx.check(view.v.key, result);
      }
    } finally {
      this.checking = false;
      for (const o of this.observers) o.takeRecords();
    }
  }

  // ------------------------------------------------------------------ §S7.15

  private evaluateSurfacePolicy(): void {
    const v = this.video;
    if (!v) return;
    const mode = this.overlaysCfg().unrenderableSurface ?? "prevent";
    const prevent = (mode === "prevent" || mode === "receiver") && this.complianceActive();
    if (prevent && !this.policyApplied) {
      this.policyApplied = { pip: v.disablePictureInPicture, remote: v.disableRemotePlayback };
      v.disablePictureInPicture = true;
      v.disableRemotePlayback = true;
      this.leaveNativeSurfaces();
    } else if (!prevent && this.policyApplied) {
      const prev = this.policyApplied;
      this.policyApplied = null;
      v.disablePictureInPicture = prev.pip === true;
      v.disableRemotePlayback = prev.remote === true;
    }
  }

  /** §S7.15 prevent: leaves system PiP and native fullscreen when compliance overlays start (best effort). */
  private leaveNativeSurfaces(): void {
    const v = this.video as Video | null;
    const doc = this.doc as (Document & { pictureInPictureElement?: Element | null; exitPictureInPicture?: () => Promise<void> }) | null;
    if (!v || !doc) return;
    try {
      if (doc.pictureInPictureElement === v) doc.exitPictureInPicture?.().catch(() => undefined);
      if (v.webkitPresentationMode && v.webkitPresentationMode !== "inline") v.webkitSetPresentationMode?.("inline");
      if (v.webkitDisplayingFullscreen) v.webkitExitFullscreen?.();
    } catch {
      // ignore: the surface may already be closing
    }
  }

  /** §S7.15 text-track: visible texts mirrored as cues of a hidden subtitle track shown on native surfaces. */
  private trackCue(v: RenderedInstance, on: boolean): void {
    const video = this.video;
    if (!video || (this.overlaysCfg().unrenderableSurface ?? "prevent") !== "text-track") return;
    const W = this.win() as (Window & typeof globalThis) | null;
    if (!W || typeof W.VTTCue !== "function" || typeof video.addTextTrack !== "function") return;
    if (!this.textTrack) {
      this.textTrack = video.addTextTrack("subtitles", "OpenPlayer overlays", v.lang ?? "und");
      this.textTrack.mode = "hidden";
    }
    const old = this.cues.get(v.key);
    if (old) {
      try {
        this.textTrack.removeCue(old);
      } catch {
        // already gone
      }
      this.cues.delete(v.key);
    }
    if (!on || v.text === null || v.visibility === "covert") return;
    const start = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const cue = new W.VTTCue(start, start + 86400, v.text);
    cue.snapToLines = false;
    cue.line = Math.round((100 * (v.rect.y + v.rect.h)) / Math.max(1, v.view.height));
    cue.position = Math.min(100, Math.max(0, Math.round((100 * (v.rect.x + v.rect.w / 2)) / Math.max(1, v.view.width))));
    cue.align = "center";
    this.textTrack.addCue(cue);
    this.cues.set(v.key, cue);
  }

  // ------------------------------------------------------------------ harness

  private parentKind(): string {
    const host = this.host;
    if (!host || !host.isConnected) return "detached";
    if (this.doc && host.ownerDocument !== this.doc) return "pip";
    const p = host.parentNode;
    const fs = this.doc ? (this.doc.fullscreenElement ?? this.doc.webkitFullscreenElement ?? null) : null;
    if (fs && p === fs) return "fullscreen";
    if (this.scope === "player" && p === this.playerParent()) return "player";
    if (p === host.ownerDocument.body) return "body";
    return "other";
  }

  describe(): Record<string, unknown> {
    const host = this.host;
    const W = this.win();
    const cs = host && W ? W.getComputedStyle(host) : null;
    const now = this.now();
    const views = [...this.views.values()].sort((a, b) => a.v.z - b.v.z);
    for (const view of views) this.animate(view, now);
    const instances = views.map((view) => {
      const v = view.v;
      const r = view.wrap.getBoundingClientRect();
      const bg = v.visibility === "covert" ? 0 : rgba(v.style.background.color, v.style.background.opacity).alpha;
      const sp = v.sprite ? spritePosition(Math.max(0, now - v.startedAtMono), v.sprite, v.sprite.wPx / v.sprite.frameWidth) : null;
      const asset = v.image ? this.assets.get(v.image.url) : null;
      return {
        key: v.key,
        id: v.id,
        instance: v.instance,
        kind: v.kind,
        layer: v.layer,
        z: v.z,
        rect: { x: v.rect.x, y: v.rect.y, w: v.rect.w, h: v.rect.h },
        clientRect: { x: r.left, y: r.top, w: r.width, h: r.height },
        text: v.text,
        lines: v.lines,
        color: view.color,
        textAlpha: view.textAlpha,
        backgroundAlpha: bg,
        fontPx: v.font.sizePx,
        outline: v.style.outline && v.visibility !== "covert" ? { color: rgba(v.style.outline.color, v.style.opacity).css, width: v.style.outline.width } : null,
        shadow: v.style.shadow && v.visibility !== "covert" ? { color: rgba(v.style.shadow.color, v.style.opacity).css, blur: v.style.shadow.blur, dx: v.style.shadow.dx, dy: v.style.shadow.dy } : null,
        image: v.image ? { url: v.image.url, fit: v.image.fit, loaded: asset?.loaded === true } : null,
        sprite: sp ? { frame: sp.frame, sx: sp.sx, sy: sp.sy } : null,
        qr: view.qr ? { version: view.qr.version, modules: view.qr.size, ecc: view.qr.ecc, quietZone: view.qr.quietZone } : null,
        button: view.button ? { label: view.button.textContent ?? "", focused: this.shadow?.activeElement === view.button } : null,
        dismiss: view.close !== null,
        modal: view.modal ? (v.behavior.modal === "app" ? "app" : "player") : null,
        motion: v.motion.type !== "none" ? { type: view.mode === "none" ? v.motion.type : view.mode, offsetPx: Math.round(view.offset * 1000) / 1000 } : null,
        visible: view.visible && view.wrap.isConnected && host?.isConnected === true && (view.run ? view.run.style.visibility !== "hidden" : true),
        ariaHidden: view.wrap.getAttribute("aria-hidden") === "true",
        role: view.wrap.getAttribute("role"),
        ariaLive: view.wrap.getAttribute("aria-live"),
        ratingStyle: view.box.getAttribute("data-rating-style"),
      };
    });
    return {
      scope: this.scope,
      attached: host?.isConnected === true,
      parent: this.parentKind(),
      shadow: "closed",
      position: cs?.position ?? null,
      zIndex: cs ? Number.parseInt(cs.zIndex, 10) : null,
      allInitial: true,
      blackout: this.blackoutEl?.isConnected === true,
      pseudoFullscreen: isPseudoFullscreen(this.container),
      pipDisabled: this.video?.disablePictureInPicture === true,
      remotePlaybackDisabled: this.video?.disableRemotePlayback === true,
      reducedMotion: this.reducedMotion(),
      instances,
    };
  }

  /** The host element (light DOM), for tests and the harness's tamper simulation. */
  get element(): HTMLElement | null {
    return this.host;
  }

  detach(): void {
    if (this.checkTimer !== null && this.ctx) this.ctx.clock.clearTimer(this.checkTimer);
    this.checkTimer = null;
    if (this.raf !== null && this.rafWin) this.rafWin.cancelAnimationFrame(this.raf);
    this.raf = null;
    for (const o of this.observers) o.disconnect();
    this.observers = [];
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    for (const c of this.cleanups.splice(0)) c();
    for (const view of this.views.values()) this.removeView(view);
    this.views.clear();
    if (this.policyApplied && this.video) {
      this.video.disablePictureInPicture = this.policyApplied.pip === true;
      this.video.disableRemotePlayback = this.policyApplied.remote === true;
      this.policyApplied = null;
    }
    if (this.textTrack) this.textTrack.mode = "disabled";
    this.host?.remove();
    const c = this.playerParent();
    if (c && this.containerPosition !== null) c.style.position = this.containerPosition;
    for (const a of this.assets.values()) if (a.src?.startsWith("blob:")) this.doc?.defaultView?.URL.revokeObjectURL(a.src);
    this.assets.clear();
    this.host = null;
    this.shadow = null;
    this.root = null;
    this.blackoutEl = null;
    this.ctx = null;
  }
}
