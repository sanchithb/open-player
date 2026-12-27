/**
 * Overlay scheduler (§S7.7 rules 1–12, §S7.13 proofs, §S7.12 tamper reaction) for every overlay source: the local
 * fingerprint schedule, the API, the command channel (EMM-class), in-band carriage (ECM-class) and the licence
 * piggyback. A platform host (render.ts) draws what the scheduler shows; without a host (reference agents) the
 * scheduler still places, times and proves every instance.
 *
 * Exact rules made precise for every platform (proposed spec text in the WEB-3 report; G0 rules kept):
 *  - Draw order (rule 12): an instance that is displayed when it becomes due draws its layout first (§S7.8), then
 *    the jitter of the next instance of the same schedule, round((2·rand() − 1)·jitterMs), drawn even when jitterMs
 *    is 0 and skipped only when no next instance exists. An instance that waits for a layer slot, is skipped (window,
 *    target, short text) or is held in the background draws only the jitter at its due time; its layout is drawn
 *    when it is displayed. round(v) = floor(v + 0.5). Instances due at the same instant start in layer order, then by
 *    overlay id (UTF-16 code units), then by creation order. repeat.count is the total number of instances; the next
 *    instance is due at the previous one's due time + intervalMs + jitter, whether or not that one waited.
 *  - Layer slots (rules 1–2): fingerprint 2 (one ECM-class = scope content, one EMM-class = scope global),
 *    emergency 1, forced 1, osd 2, ticker 1, rating 1, sprite 4. A due instance for a full layer suspends the
 *    lowest-priority active instance of its layer (fingerprint: of its class) when its own priority is higher and
 *    behavior.preempt is true (ties between lowest: the most recently started is suspended); otherwise it waits.
 *    Waiting and suspended instances take free slots by priority (descending), then arrival. A suspended instance
 *    keeps its remaining duration and position and resumes as a new displayed interval (one proof per interval).
 *  - timing.start (rule 3): now = when accepted (and notBefore passed); utc: on the wall clock (no server offset
 *    before WEB-4: offset 0), a time already passed starts at once; pts: when the playback position first reaches
 *    the value while the instance's window [pts, pts + durationMs) is still open (a position beyond it, e.g. after a
 *    seek, drops the overlay without display); event: the next occurrence after acceptance of content-start (first
 *    frame of a content), content-end (ended or unload), pause (a pause with reason user or api), zap (first frame
 *    of a content whose channelId differs from the previous content's channelId); ad-break-* never occur before WEB-6.
 *  - Repeats after a pts or event start follow rule 4 on the monotonic clock.
 *  - Daily windows (rule 5): an instance whose due time falls outside the window is skipped (counted, no proof).
 *    The overlay target (§S7.3) is evaluated when each instance is due; a non-matching instance is skipped likewise.
 *  - Duration (rule 6): an instance runs durationMs of monotonic time from its first display, whatever playback
 *    does. Tickers, marquees and bounces with loops end after the loops when that comes first (§S7.9).
 *  - Content change (rule 7): instances and schedules with scope content, or with behavior.persistAcrossContent
 *    false, end (hidden_reason content-change); the others continue.
 *  - Seek (rule 8): a pts overlay is shown once per content; seeking back before its pts re-arms it only with
 *    reshowOnSeek (shown again as the same instance).
 *  - Persistence (rule 9): command-channel overlays of scope global with instances left are stored (key
 *    openplayer.overlays.emm, at most 64, the one expiring first dropped) after every change and restored at
 *    create(): an instance that was displayed resumes for what is left of its wall-clock end; an overdue next
 *    instance starts at once, later ones follow rule 4. destroy() ends displayed intervals of stored overlays with
 *    hidden_reason app-background, every other instance with content-change.
 *  - Background (rule 10): displayed instances end their interval (app-background) and keep their remaining
 *    duration; instances that become due in the background wait; on return both are displayed again.
 *  - Proofs (§S7.13): one overlay_displayed per displayed interval when proofs are on (overlays.proofLog.enabled and
 *    compliance.proof, always for fingerprint, emergency and forced-message); overlay_hidden for every interval.
 *    app_screen and media_time_start are read when the interval starts. verification counts the host's checks of
 *    the interval; {samples: 0, failed: 0, topmost: null} without a host.
 *  - Tamper (§S7.12): a failed check re-creates the instance and increments tamper_count; when checks keep failing
 *    for graceMs (overlays.fingerprint.tamperPolicy.graceMs) the action applies once per instance (log, pause, stop,
 *    blackout) with overlay_tamper, overlay:tamper and 6003 (warning for log, recoverable for pause, fatal for stop
 *    and blackout).
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import type { OverlayHostScope, StorageService } from "../platform/services.js";
import type { RandomSource } from "../random/reference-generator.js";
import type { JsonObject, JsonValue } from "../types.js";
import { codePointLength } from "../util/encoding.js";
import { canonicalize, deepClone, isPlainObject } from "../util/json.js";
import { fixedTextBox, normalise, pxScale, resolveLength, videoContentRect, FIXED_LINE_HEIGHT, type Length, type Rect, type SafeArea, type ScalingMode, type Size } from "./geometry.js";
import { hop, place, placementRect, type LayoutSpec, type Placement } from "./layout.js";
import { LAYER_LIMITS, LAYER_ORDER, layerOfKind, layerRank, type HiddenReason, type NormalisedOverlay, type OverlayLayer, type OverlaySource, type OverlayStart } from "./model.js";
import { bounceDurationMs, scrollDurationMs } from "./motion.js";
import type { OverlayHostContext, OverlayRenderer, RenderedInstance, RenderFont, TamperCheckResult } from "./render.js";
import { resolveStyle, validateOverlay } from "./validate.js";
import { targetMismatch, type TargetFacts } from "../policy/target.js";

export { LAYER_ORDER, layerOfKind };
export type { OverlayLayer };

export const LOCAL_SCHEDULE_ID = "schedule.fingerprint";
export const RATING_CARD_ID = "schedule.rating-card";
export const EMM_STORAGE_KEY = "openplayer.overlays.emm";
const MAX_PERSISTED = 64;

/** Where an overlay came from; acks and proofs read it. */
export interface ItemOrigin {
  /** Addressing namespace: api, schedule, inband, license, cas or command:<issuer>. */
  namespace: string;
  issuer: string | null;
  commandSeq: number | null;
  commandId: string | null;
  commandType: string | null;
  sigKid: string | null;
  ack: { required: boolean; levels: string[] } | null;
}

export type ItemEvent =
  | { type: "displayed"; instance: number }
  | { type: "completed"; instance: number }
  | { type: "expired" }
  | { type: "acknowledged"; instance: number; input: string }
  | { type: "failed"; code: number; reason: string; message: string };

export interface SchedulerContext {
  /** Presentation time when an interval starts; null when no content is loaded. */
  position: number | null;
  subscriberIdHash: string | null;
  appScreen: string;
  /** First active compliance profile, or null. */
  profile: string | null;
  profiles: readonly string[];
  scopeAchieved: string;
  wallIso(ms: number): string;
  target: TargetFacts;
  /** Device time zone (IANA). */
  timezone: string;
  /** Strict compliance (§S4.2): failing overlay guards reject the instance. */
  strict: boolean;
}

export interface PlayerControl {
  pause(reason: string): void;
  play(): void;
  state(): string;
  setMuted(m: boolean): void;
  isMuted(): boolean;
  stop(): void;
}

export interface SchedulerEnvironment {
  clock: Clock;
  rng: RandomSource;
  view(): Size;
  /** Natural size of the video once the first frame is shown, else null. */
  videoNaturalSize(): Size | null;
  scaling(): ScalingMode;
  /** The `overlays` member of the active configuration. */
  overlaysConfig(): Record<string, unknown>;
  /** Expands overlay text macros (§S4.5, overlay text context). */
  resolveText(template: string, vars: { overlayId: string; instance: number; remaining?: string }): Promise<string>;
  sha256Hex(text: string): Promise<string>;
  emit(type: string, data: JsonObject): void;
  /** Compliance analytics: overlay_displayed (proof), overlay_hidden, overlay_ack, overlay_tamper. */
  analytics(name: string, data: JsonObject): void;
  warn(code: number, message: string, reason?: string, severity?: "warning" | "recoverable" | "fatal"): void;
  context(): SchedulerContext;
  /** Overlay guards of the active profiles (§S18.0 target overlay) for one placed instance. */
  guards?(doc: { command: JsonObject; placed: { x: number; y: number; w: number; h: number; anchor: string } }): Array<{ guardId: string; passed: boolean; message: string }>;
  /** Item lifecycle (command acknowledgements). */
  itemEvent?(origin: ItemOrigin, ev: ItemEvent): void;
  player?: PlayerControl;
  storage?: StorageService;
  /** When true, the fixed text metrics of §S19.2 are used even with a host. */
  fixedTextMetrics?: boolean;
  log?(level: "debug" | "info" | "warn", message: string, data?: Record<string, unknown>): void;
}

interface Item {
  seq: number;
  ov: NormalisedOverlay;
  source: OverlaySource;
  origin: ItemOrigin;
  layer: OverlayLayer;
  /** Instances counted so far (started, skipped or waiting). */
  counter: number;
  /** Instances left to schedule; Infinity for the local schedule. */
  remaining: number;
  /** Monotonic due time of the next instance (timer-driven), or null. */
  nextDue: number | null;
  /** Presentation-time start of the first instance (pts:), kept for reshowOnSeek. */
  ptsStart: number | null;
  ptsArmed: boolean;
  eventDue: string | null;
  heldUntil: number | null;
  minChars: number | null;
  /** The text template (content.text). */
  template: string | null;
  displayedSent: boolean;
  /** Instance numbers that were displayed in this content (rule 8). */
  shown: Set<number>;
  persisted: boolean;
  done: boolean;
  /** Local generated style for proofs (schedule). */
  generatedStyle: JsonObject | null;
  holdTimer: TimerHandle | null;
  /** Fires at timing.expiresAt: no instance starts after it and running ones end (§S7.4 rule 8). */
  expiryTimer: TimerHandle | null;
  /** A pts item with reshowOnSeek whose instances ran: kept until the content changes (rule 8). */
  dormant?: boolean;
  /** The automatic rating card (§S7.10) this item draws. */
  rating?: { system: string; value: string; descriptors: string[]; continuous: boolean; style: string; sizeFraction: number | null };
}

type InstanceState = "waiting" | "active" | "suspended" | "background" | "ended";

interface Interval {
  startMono: number;
  startWall: number;
  mediaTimeStart: number | null;
  appScreen: string;
  samples: number;
  failed: number;
  topmost: boolean | null;
}

interface Instance {
  item: Item;
  n: number;
  state: InstanceState;
  arrival: number;
  text: string | null;
  spans: NormalisedOverlay["content"]["spans"];
  qrData: string | null;
  box: { w: number; h: number; lines: string[]; textWidth: number; lineHeight: number; fontPx: number; padPx: number };
  placement: Placement | null;
  anchorRect: Rect | null;
  /** Remaining display time (ms); Infinity until hidden. */
  remainingMs: number;
  /** Monotonic time of the first display (motion, sprites). */
  firstShownMono: number | null;
  activeSince: number | null;
  interval: Interval | null;
  endTimer: TimerHandle | null;
  hopTimer: TimerHandle | null;
  tickTimer: TimerHandle | null;
  hops: number;
  /** Tamper state (§S7.12). */
  tamperCount: number;
  firstFailure: number | null;
  tamperApplied: boolean;
  pausedPlayback: boolean;
  mutedAudio: boolean;
  previousMute: boolean;
  totalDurationMs: number;
}

const roundHalfUp = (v: number): number => Math.floor(v + 0.5);
const cmpId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const WEEKDAY_INDEX: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const tzFormatters = new Map<string, Intl.DateTimeFormat>();

/** Weekday (0 = Monday) and minutes after midnight of `ms` in `tz`. */
export function zonedDayMinutes(ms: number, tz: string): { day: number; minutes: number } {
  let f = tzFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    tzFormatters.set(tz, f);
  }
  const parts = f.formatToParts(new Date(ms));
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour")) % 24;
  return { day: WEEKDAY_INDEX[get("weekday")] ?? 0, minutes: hour * 60 + Number(get("minute")) };
}

/** §S7.7 rule 5: is a start at `ms` inside the daily window? */
export function inWindow(w: NonNullable<NormalisedOverlay["timing"]["window"]>, ms: number, deviceTz: string): boolean {
  const { day, minutes } = zonedDayMinutes(ms, w.tz ?? deviceTz);
  if (w.from < w.to) return w.days.includes(day) && minutes >= w.from && minutes < w.to;
  // The window crosses midnight: it opens on a listed day at `from` and closes the next day at `to`.
  const prev = (day + 6) % 7;
  return (w.days.includes(day) && minutes >= w.from) || (w.days.includes(prev) && minutes < w.to);
}

export class OverlayScheduler {
  private items: Item[] = [];
  private instances: Instance[] = [];
  private timer: TimerHandle | null = null;
  private timerAt: number | null = null;
  private seq = 0;
  private arrivals = 0;
  private queue: Promise<void> = Promise.resolve();
  /** Reasons that hide every instance (app-background, unrenderable-surface; rule 10, §S7.15). */
  private readonly hiddenBy = new Set<"app-background" | "unrenderable-surface">();
  private lastPosition: number | null = null;
  private renderer: OverlayRenderer | null = null;
  private blackoutOn = false;
  private restored = false;

  constructor(private readonly env: SchedulerEnvironment) {}

  // ------------------------------------------------------------------ host

  /** Attaches a platform host (§S7.6). */
  attachRenderer(r: OverlayRenderer | null, scope: OverlayHostScope): void {
    this.renderer = r;
    if (!r) return;
    const ctx: OverlayHostContext = {
      scope,
      clock: this.env.clock,
      acknowledge: (key, input) => this.enqueue(async () => {
        await this.viewerAction(key, "acknowledged", input);
      }),
      dismiss: (key, input) => this.enqueue(async () => {
        await this.viewerAction(key, "dismissed", input);
      }),
      check: (key, result) => this.onCheck(key, result),
      assetError: (key, code, message) => this.enqueue(async () => this.assetError(key, code, message)),
      log: (level, message, data) => this.env.log?.(level, message, data),
    };
    r.attach(ctx);
  }

  get host(): OverlayRenderer | null {
    return this.renderer;
  }

  // ------------------------------------------------------------------ helpers

  private cfg(): Record<string, unknown> {
    return this.env.overlaysConfig();
  }

  private defaults(): Record<string, unknown> {
    const o = this.cfg();
    return isPlainObject(o.defaults) ? o.defaults : {};
  }

  private fingerprintCfg(): Record<string, unknown> {
    const o = this.cfg();
    return isPlainObject(o.fingerprint) ? o.fingerprint : {};
  }

  private layoutSpec(ov: NormalisedOverlay): LayoutSpec {
    const l = ov.layout;
    return { anchor: l.anchor, mode: l.mode, position: l.position, align: l.align, valign: l.valign, preset: l.preset, grid: l.grid, safeArea: l.safeArea, region: l.region };
  }

  private anchorRectFor(anchor: "video" | "screen"): Rect {
    const view = this.env.view();
    if (anchor === "screen") return { x: 0, y: 0, w: view.width, h: view.height };
    return videoContentRect(view, this.env.videoNaturalSize(), this.env.scaling());
  }

  private font(ov: NormalisedOverlay, anchorRect: Rect): RenderFont {
    const view = this.env.view();
    return {
      family: ov.style.font.family,
      sizePx: resolveLength(ov.style.font.size, anchorRect.h, view),
      weight: ov.style.font.weight,
      italic: ov.style.font.italic,
      letterSpacingPx: ov.style.font.letterSpacing * pxScale(view),
    };
  }

  private isBand(ov: NormalisedOverlay): boolean {
    return ov.motion.type === "scroll";
  }

  private isBoxedScroll(ov: NormalisedOverlay): boolean {
    return ov.motion.type === "marquee" || ov.motion.type === "bounce";
  }

  /** Measures the content box (§S7.4 "Content", §S7.9, §S19.2 fixed text metrics). */
  private measure(inst: Instance, anchorRect: Rect): Instance["box"] {
    const ov = inst.item.ov;
    const view = this.env.view();
    const font = this.font(ov, anchorRect);
    const fontPx = font.sizePx;
    const padPx = resolveLength(ov.style.background.padding, anchorRect.h, view);
    const R = placementRect(this.layoutSpec(ov), { anchorRect, view });
    const maxW = ov.layout.maxWidth !== null ? resolveLength(ov.layout.maxWidth, R.w, view) : R.w;
    const useFixed = this.env.fixedTextMetrics === true || !this.renderer?.measureText;
    const lineMeasure = (s: string): number => {
      if (useFixed) return codePointLength(s) * 0.6 * fontPx;
      return this.renderer!.measureText!(s, font, Infinity)?.width ?? codePointLength(s) * 0.6 * fontPx;
    };
    const lineHeight = useFixed ? FIXED_LINE_HEIGHT * fontPx : (this.renderer!.measureText!("Hg", font, Infinity)?.lineHeight ?? FIXED_LINE_HEIGHT * fontPx);
    // Elements other than text, laid out before it (image, sprite, QR).
    const els: Array<{ w: number; h: number }> = [];
    const c = ov.content;
    if (c.image) {
      const intrinsic = this.renderer?.imageSize?.(c.image.url) ?? null;
      let w = c.image.width !== null ? resolveLength(c.image.width, R.w, view) : null;
      let h = c.image.height !== null ? resolveLength(c.image.height, R.h, view) : null;
      const ratio = intrinsic && intrinsic.height > 0 ? intrinsic.width / intrinsic.height : null;
      if (w === null && h === null) {
        w = intrinsic ? intrinsic.width * pxScale(view) : 0;
        h = intrinsic ? intrinsic.height * pxScale(view) : 0;
      } else if (w === null) w = ratio !== null ? h! * ratio : h!;
      else if (h === null) h = ratio !== null ? w / ratio : w;
      els.push({ w, h: h! });
    }
    if (c.sprite) els.push({ w: c.sprite.frameWidth * pxScale(view), h: c.sprite.frameHeight * pxScale(view) });
    if (c.qr) {
      const s = resolveLength(c.qr.size, R.h, view);
      els.push({ w: s, h: s });
    }
    // Elements before the text, each followed by a gap of one padding (§S7.4 "Content").
    const otherW = els.reduce((n, e) => n + e.w, 0) + els.length * padPx;
    const otherH = els.reduce((n, e) => Math.max(n, e.h), 0);
    let w: number;
    let h: number;
    let lines: string[] = [];
    let textWidth = 0;
    const text = inst.text;
    if (inst.item.rating) {
      // §S7.10 rating card: kr-circle is a square of sizeDiagonalFraction (default 0.05) of the view diagonal; the default
      // style is a box with the value on the first line and the descriptors on the second.
      const rt = inst.item.rating;
      if (rt.style === "kr-circle") {
        const side = (rt.sizeFraction ?? 0.05) * Math.hypot(view.width, view.height);
        return { w: side, h: side, lines: [rt.value], textWidth: lineMeasure(rt.value), lineHeight, fontPx, padPx };
      }
      const rl = [rt.value, ...(rt.descriptors.length ? [rt.descriptors.join(", ")] : [])];
      const tw = Math.max(...rl.map(lineMeasure));
      return { w: tw + 2 * padPx, h: rl.length * lineHeight + 2 * padPx, lines: rl, textWidth: tw, lineHeight, fontPx, padPx };
    }
    if (this.isBand(ov)) {
      textWidth = text !== null ? lineMeasure(text) : 0;
      lines = text !== null ? [text] : [];
      w = R.w;
      h = Math.max(lineHeight, otherH) + 2 * padPx;
    } else if (this.isBoxedScroll(ov)) {
      textWidth = text !== null ? lineMeasure(text) : 0;
      lines = text !== null ? [text] : [];
      w = maxW;
      h = Math.max(lineHeight, otherH) + 2 * padPx;
    } else if (text !== null) {
      const avail = Math.max(0, maxW - otherW);
      if (useFixed) {
        const b = fixedTextBox(text, fontPx, padPx, avail);
        lines = b.lines;
        textWidth = b.textWidth;
        w = b.w + otherW;
        h = Math.max(b.textHeight, otherH) + 2 * padPx;
      } else {
        const m = this.renderer!.measureText!(text, font, Math.max(1, avail - 2 * padPx));
        lines = m?.lines ?? [text];
        textWidth = m?.width ?? lineMeasure(text);
        const th = lines.length * (m?.lineHeight ?? lineHeight);
        w = textWidth + 2 * padPx + otherW;
        h = Math.max(th, otherH) + 2 * padPx;
      }
    } else {
      w = els.reduce((n, e) => n + e.w, 0) + (els.length > 1 ? (els.length - 1) * padPx : 0) + 2 * padPx;
      h = otherH + 2 * padPx;
    }
    if (ov.style.background.fullWidth) w = R.w;
    if (ov.style.rotationDeg !== 0) {
      const a = (ov.style.rotationDeg * Math.PI) / 180;
      const rw = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a));
      const rh = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a));
      w = rw;
      h = rh;
    }
    return { w, h, lines, textWidth, lineHeight, fontPx, padPx };
  }

  private avoidRects(inst: Instance, self: Instance | null): Rect[] {
    const out: Rect[] = [];
    const ov = inst.item.ov;
    if (ov.kind !== "fingerprint") {
      // overlays.protectedRegions: fractions (0–1) of the region's own anchor box (ConfigOverlayRegion).
      const regions = this.cfg().protectedRegions;
      if (Array.isArray(regions)) {
        for (const r of regions) {
          if (!isPlainObject(r) || typeof r.x !== "number" || typeof r.y !== "number" || typeof r.w !== "number" || typeof r.h !== "number") continue;
          const box = this.anchorRectFor(r.anchor === "screen" ? "screen" : "video");
          out.push({ x: box.x + r.x * box.w, y: box.y + r.y * box.h, w: r.w * box.w, h: r.h * box.h });
        }
      }
    }
    if (ov.layout.avoid.includes("overlays")) {
      for (const v of this.instances) if (v !== self && v.state === "active" && v.placement && layerRank(v.item.layer) > layerRank(inst.item.layer)) out.push(v.placement.rect);
    }
    return out;
  }

  // ------------------------------------------------------------------ queue and timers

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((e: unknown) => this.env.warn(6004, `overlay scheduler failure: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));
  }

  /** Resolves when every queued start/stop has been processed. */
  idle(): Promise<void> {
    return this.queue;
  }

  private arm(): void {
    let next: number | null = null;
    for (const s of this.items) if (!s.done && s.nextDue !== null && (next === null || s.nextDue < next)) next = s.nextDue;
    if (next === this.timerAt) return;
    if (this.timer !== null) this.env.clock.clearTimer(this.timer);
    this.timer = null;
    this.timerAt = next;
    if (next === null) return;
    this.timer = this.env.clock.setTimer(() => {
      this.timer = null;
      this.timerAt = null;
      this.enqueue(() => this.runDue());
    }, Math.max(0, next - this.env.clock.now()));
  }

  private async runDue(): Promise<void> {
    const now = this.env.clock.now();
    const due = this.items
      .filter((s) => !s.done && s.nextDue !== null && s.nextDue <= now)
      .sort((a, b) => a.nextDue! - b.nextDue! || layerRank(a.layer) - layerRank(b.layer) || cmpId(a.ov.id, b.ov.id) || a.seq - b.seq);
    for (const s of due) {
      if (s.done || s.nextDue === null) continue;
      const at = s.nextDue;
      s.nextDue = null;
      await this.instanceDue(s, at);
    }
    this.arm();
    await this.persist();
  }

  // ------------------------------------------------------------------ acceptance

  /**
   * Accepts a validated overlay. Returns "expired" when timing.expiresAt has passed (rule 8: 6002 is raised by the
   * caller, nothing is displayed). An overlay with the same id in the same namespace is replaced.
   */
  accept(ov: NormalisedOverlay, source: OverlaySource, origin: ItemOrigin, opts: { minChars?: number | null } = {}): "accepted" | "expired" {
    const wall = this.env.clock.wallNow();
    if (ov.timing.expiresAt !== null && ov.timing.expiresAt <= wall) return "expired";
    this.replace(origin.namespace, ov.id, "replaced");
    const fp = this.fingerprintCfg();
    const item: Item = {
      seq: this.seq++,
      ov,
      source,
      origin,
      layer: ov.behavior.layer,
      counter: 0,
      remaining: ov.timing.repeat ? ov.timing.repeat.count : 1,
      nextDue: null,
      ptsStart: null,
      ptsArmed: false,
      eventDue: null,
      heldUntil: null,
      minChars: ov.kind === "fingerprint" ? (opts.minChars !== undefined ? opts.minChars : typeof fp.minChars === "number" ? fp.minChars : 8) : null,
      template: ov.content.text,
      displayedSent: false,
      shown: new Set(),
      persisted: source === "command" && ov.scope === "global",
      done: false,
      generatedStyle: null,
      holdTimer: null,
      expiryTimer: null,
    };
    this.items.push(item);
    this.armExpiry(item);
    if (ov.timing.notBefore !== null && ov.timing.notBefore > wall) {
      item.heldUntil = ov.timing.notBefore;
      item.holdTimer = this.env.clock.setTimer(() => {
        item.holdTimer = null;
        item.heldUntil = null;
        if (item.done) return;
        if (item.ov.timing.expiresAt !== null && item.ov.timing.expiresAt <= this.env.clock.wallNow()) {
          this.enqueue(async () => this.expireItem(item));
          return;
        }
        this.armStart(item, item.ov.timing.start);
        this.arm();
        this.enqueue(async () => this.persist());
      }, ov.timing.notBefore - wall);
    } else {
      this.armStart(item, ov.timing.start);
    }
    this.arm();
    this.enqueue(async () => this.persist());
    return "accepted";
  }

  private armExpiry(item: Item): void {
    const at = item.ov.timing.expiresAt;
    if (at === null) return;
    item.expiryTimer = this.env.clock.setTimer(() => {
      item.expiryTimer = null;
      this.enqueue(async () => this.expireItem(item));
    }, Math.max(0, at - this.env.clock.wallNow()));
  }

  private armStart(item: Item, start: OverlayStart): void {
    const now = this.env.clock.now();
    switch (start.kind) {
      case "now":
        item.nextDue = now;
        break;
      case "utc":
        item.nextDue = now + Math.max(0, start.ms - this.env.clock.wallNow());
        break;
      case "pts":
        item.ptsStart = start.sec;
        item.ptsArmed = true;
        if (this.lastPosition !== null) this.checkPts(item, this.lastPosition);
        break;
      case "event":
        item.eventDue = start.name;
        break;
    }
  }

  private checkPts(item: Item, pos: number): void {
    if (!item.ptsArmed || item.ptsStart === null || item.done) return;
    if (pos < item.ptsStart) return;
    item.ptsArmed = false;
    const d = item.ov.timing.durationMs;
    if (d > 0 && pos >= item.ptsStart + d / 1000) {
      this.env.log?.("debug", `overlay ${item.ov.id}: position ${pos} is past pts ${item.ptsStart} + duration; not displayed`);
      if (item.counter === 0) this.dropItem(item);
      return;
    }
    if (item.counter > 0 && item.shown.has(1) && !item.ov.timing.reshowOnSeek) return;
    item.nextDue = this.env.clock.now();
  }

  // ------------------------------------------------------------------ instance lifecycle

  private async instanceDue(item: Item, dueAt: number): Promise<void> {
    if (item.done) return;
    const wall = this.env.clock.wallNow();
    if (item.ov.timing.expiresAt !== null && item.ov.timing.expiresAt <= wall) {
      this.expireItem(item);
      return;
    }
    const n = ++item.counter;
    item.remaining--;
    const ctx = this.env.context();
    let skip: string | null = null;
    if (item.ov.timing.window && !inWindow(item.ov.timing.window, wall, ctx.timezone)) skip = "outside the daily window";
    else if (item.ov.target && item.source !== "schedule" && !item.source.startsWith("inband")) {
      const why = targetMismatch(item.ov.target, ctx.target, item.ov.id);
      if (why) skip = `target does not match (${why})`;
    }
    let inst: Instance | null = null;
    if (!skip) {
      let text: string | null = null;
      if (item.template !== null) {
        text = await this.env.resolveText(item.template, { overlayId: item.ov.id, instance: n, ...(item.ov.content.countdown ? { remaining: this.remainingText(item) } : {}) }).catch((e: unknown) => {
          this.env.warn(7004, `overlay ${item.ov.id} text unresolved: ${e instanceof Error ? e.message : String(e)}`);
          return null;
        });
        if (text === null) skip = "text unresolved";
        else if (codePointLength(text) > 512) {
          this.env.warn(6004, `overlay ${item.ov.id} instance ${n}: resolved text has ${codePointLength(text)} characters, more than 512 (§S7.4 rule 7)`, "text-too-long");
          skip = "text too long";
        } else if (item.minChars !== null && codePointLength(text) < item.minChars) {
          this.env.warn(6006, `overlay ${item.ov.id} instance ${n}: fingerprint text has ${codePointLength(text)} characters, fewer than ${item.minChars}`, "fingerprint-too-short");
          skip = "fingerprint text too short";
        }
      }
      if (!skip) {
        let qrData: string | null = null;
        if (item.ov.content.qr) {
          qrData = await this.env.resolveText(item.ov.content.qr.data, { overlayId: item.ov.id, instance: n }).catch(() => null);
          if (qrData === null) skip = "qr data unresolved";
        }
        let spans = item.ov.content.spans;
        if (!skip && spans) {
          const out: NonNullable<typeof spans> = [];
          for (const s of spans) out.push({ ...s, text: (await this.env.resolveText(s.text, { overlayId: item.ov.id, instance: n }).catch(() => s.text)) });
          spans = out;
        }
        if (!skip) {
          inst = {
            item, n, state: "waiting", arrival: this.arrivals++, text, spans, qrData,
            box: { w: 0, h: 0, lines: [], textWidth: 0, lineHeight: 0, fontPx: 0, padPx: 0 },
            placement: null, anchorRect: null,
            remainingMs: item.ov.timing.durationMs > 0 ? item.ov.timing.durationMs : Infinity,
            firstShownMono: null, activeSince: null, interval: null, endTimer: null, hopTimer: null, tickTimer: null, hops: 0,
            tamperCount: 0, firstFailure: null, tamperApplied: false, pausedPlayback: false, mutedAudio: false, previousMute: false,
            totalDurationMs: item.ov.timing.durationMs,
          };
        }
      }
    }
    if (skip) this.env.log?.("debug", `overlay ${item.ov.id} instance ${n} skipped: ${skip}`);
    if (inst) {
      this.instances.push(inst);
      if (this.hiddenBy.size === 0) this.admit(inst);
    }
    // Rule 12: the jitter of the next instance is drawn after the layout of this one.
    if (item.remaining > 0) {
      const rep = item.ov.timing.repeat;
      const jitterMs = rep ? rep.jitterMs : 0;
      const jitter = roundHalfUp((2 * this.env.rng.rand() - 1) * jitterMs);
      item.nextDue = dueAt + (rep ? rep.intervalMs : 0) + jitter;
    }
    if (inst && inst.state === "ended") {
      // Rejected at placement (guard) — nothing more to do.
    }
    this.maybeComplete(item, n);
  }

  private remainingText(item: Item): string {
    const cd = item.ov.content.countdown;
    if (!cd) return "";
    const left = Math.max(0, Math.ceil((cd.to - this.env.clock.wallNow()) / 1000));
    const h = Math.floor(left / 3600);
    const m = Math.floor((left % 3600) / 60);
    const s = left % 60;
    const p2 = (v: number): string => String(v).padStart(2, "0");
    switch (cd.format) {
      case "seconds": return String(left);
      case "minutes": return `${Math.floor(left / 60)}:${p2(s)}`;
      case "hours": return `${h}:${p2(m)}:${p2(s)}`;
      default: return h > 0 ? `${h}:${p2(m)}:${p2(s)}` : `${m}:${p2(s)}`;
    }
  }

  private fits(inst: Instance): boolean {
    const layer = inst.item.layer;
    const active = this.instances.filter((v) => v.item.layer === layer && (v.state === "active" || v.state === "background"));
    if (layer === "fingerprint") return !active.some((v) => v.item.ov.scope === inst.item.ov.scope);
    return active.length < LAYER_LIMITS[layer];
  }

  /** Rule 2: activate, preempt, or wait. */
  private admit(inst: Instance): void {
    if (this.fits(inst)) {
      this.activate(inst);
      return;
    }
    const ov = inst.item.ov;
    const pool = this.instances.filter((v) => v.item.layer === inst.item.layer && v.state === "active" && (inst.item.layer !== "fingerprint" || v.item.ov.scope === ov.scope));
    if (ov.behavior.preempt && pool.length > 0) {
      const lowest = pool.reduce((a, b) => (b.item.ov.behavior.priority < a.item.ov.behavior.priority || (b.item.ov.behavior.priority === a.item.ov.behavior.priority && (b.activeSince ?? 0) > (a.activeSince ?? 0)) ? b : a));
      if (ov.behavior.priority > lowest.item.ov.behavior.priority) {
        this.suspend(lowest);
        this.activate(inst);
        return;
      }
    }
    inst.state = "waiting";
  }

  /** Free slots of `layer` go to waiting and suspended instances by priority, then arrival. */
  private fill(layer: OverlayLayer): void {
    if (this.hiddenBy.size > 0) return;
    for (;;) {
      const cand = this.instances
        .filter((v) => v.item.layer === layer && (v.state === "waiting" || v.state === "suspended"))
        .sort((a, b) => b.item.ov.behavior.priority - a.item.ov.behavior.priority || a.arrival - b.arrival);
      const next = cand.find((v) => this.fits(v));
      if (!next) return;
      this.activate(next);
    }
  }

  private activate(inst: Instance): void {
    const ov = inst.item.ov;
    const resume = inst.placement !== null;
    const anchorRect = this.anchorRectFor(ov.layout.anchor);
    if (!resume || !sameRect(anchorRect, inst.anchorRect)) {
      inst.box = this.measure(inst, anchorRect);
      const placement = place({ w: inst.box.w, h: inst.box.h }, this.layoutSpec(ov), { view: this.env.view(), anchorRect, avoid: this.avoidRects(inst, inst), rng: this.env.rng });
      if (placement.fallback) this.env.warn(6008, `overlay ${ov.id} instance ${inst.n}: layout fallback (${placement.how})`);
      inst.placement = placement;
      inst.anchorRect = anchorRect;
      if (!resume && !this.guardsPass(inst)) {
        inst.state = "ended";
        this.removeInstance(inst);
        this.fill(inst.item.layer);
        this.maybeComplete(inst.item, inst.n);
        return;
      }
    }
    const now = this.env.clock.now();
    inst.state = "active";
    inst.activeSince = now;
    if (inst.firstShownMono === null) {
      inst.firstShownMono = now;
      const rt = inst.item.rating;
      if (rt) {
        this.env.analytics("rating_card_shown", {
          rating_system: rt.system, rating: rt.value, descriptors: rt.descriptors,
          trigger: rt.continuous ? "continuous" : inst.n === 1 ? "content-start" : "repeat", duration_ms: rt.continuous ? 0 : ov.timing.durationMs,
          subscriber_id_hash: this.env.context().subscriberIdHash,
        });
      }
      inst.totalDurationMs = this.effectiveDuration(inst);
      inst.remainingMs = inst.totalDurationMs > 0 ? inst.totalDurationMs : Infinity;
    }
    const ctx = this.env.context();
    inst.interval = { startMono: now, startWall: this.env.clock.wallNow(), mediaTimeStart: ctx.position, appScreen: ctx.appScreen, samples: 0, failed: 0, topmost: null };
    inst.item.shown.add(inst.n);
    this.renderer?.show(this.rendered(inst));
    this.env.emit("overlay:shown", this.shownPayload(inst));
    if (Number.isFinite(inst.remainingMs)) {
      inst.endTimer = this.env.clock.setTimer(() => {
        inst.endTimer = null;
        this.enqueue(async () => this.finish(inst, "expired"));
      }, inst.remainingMs);
    }
    if (ov.layout.mode === "random-hop" && ov.layout.hopIntervalMs > 0) this.armHop(inst);
    if (ov.content.countdown) this.armTick(inst);
    this.sideEffectsOn(inst);
    if (!inst.item.displayedSent) {
      inst.item.displayedSent = true;
      this.env.itemEvent?.(inst.item.origin, { type: "displayed", instance: inst.n });
    }
  }

  private effectiveDuration(inst: Instance): number {
    const ov = inst.item.ov;
    let d = ov.timing.durationMs;
    const view = this.env.view();
    const speed = ov.motion.speedPxPerSec * pxScale(view);
    const gap = ov.motion.gapPx * pxScale(view);
    let motionMs = Infinity;
    if (ov.motion.type === "scroll" && inst.placement) {
      const vertical = ov.motion.direction === "up" || ov.motion.direction === "down";
      const extent = vertical ? inst.placement.R.h : inst.placement.R.w;
      const textExtent = vertical ? inst.box.lines.length * inst.box.lineHeight : inst.box.textWidth;
      motionMs = scrollDurationMs({ extent, textExtent, speedPx: speed, gapPx: gap, loops: ov.motion.loops });
    } else if ((ov.motion.type === "marquee" || ov.motion.type === "bounce") && inst.placement) {
      const inner = inst.box.w - 2 * inst.box.padPx;
      if (inst.box.textWidth > inner || ov.motion.type === "bounce") {
        motionMs = ov.motion.type === "bounce"
          ? bounceDurationMs({ extent: inner, textExtent: inst.box.textWidth, speedPx: speed, gapPx: gap, loops: ov.motion.loops })
          : scrollDurationMs({ extent: inner, textExtent: inst.box.textWidth, speedPx: speed, gapPx: gap, loops: ov.motion.loops });
      }
    }
    if (Number.isFinite(motionMs)) d = d > 0 ? Math.min(d, motionMs) : motionMs;
    return d;
  }

  private guardsPass(inst: Instance): boolean {
    if (!this.env.guards || !inst.placement || !inst.anchorRect) return true;
    const n = normalise(inst.placement.rect, inst.anchorRect);
    const results = this.env.guards({ command: inst.item.ov.raw, placed: { x: n.x, y: n.y, w: n.w, h: n.h, anchor: inst.item.ov.layout.anchor } });
    const failed = results.filter((r) => !r.passed);
    if (failed.length === 0) return true;
    const strict = this.env.context().strict;
    for (const g of failed) this.env.warn(6004, `overlay ${inst.item.ov.id} instance ${inst.n}: guard ${g.guardId} failed: ${g.message}${strict ? "" : " (not strict: displayed)"}`, g.guardId);
    if (strict) {
      this.env.itemEvent?.(inst.item.origin, { type: "failed", code: 6004, reason: "overlay-invalid", message: `guard ${failed[0]!.guardId} failed` });
      return false;
    }
    return true;
  }

  private armHop(inst: Instance): void {
    inst.hopTimer = this.env.clock.setTimer(() => {
      inst.hopTimer = null;
      if (inst.state !== "active") return;
      this.enqueue(async () => {
        if (inst.state !== "active" || !inst.placement) return;
        const ov = inst.item.ov;
        const anchorRect = this.anchorRectFor(ov.layout.anchor);
        inst.placement = hop({ w: inst.box.w, h: inst.box.h }, this.layoutSpec(ov), { view: this.env.view(), anchorRect, avoid: this.avoidRects(inst, inst), rng: this.env.rng }, inst.placement.rect);
        inst.anchorRect = anchorRect;
        inst.hops++;
        this.renderer?.update(this.rendered(inst));
        this.env.emit("overlay:moved", this.shownPayload(inst));
        this.armHop(inst);
      });
    }, inst.item.ov.layout.hopIntervalMs);
  }

  private armTick(inst: Instance): void {
    inst.tickTimer = this.env.clock.setTimer(() => {
      inst.tickTimer = null;
      this.enqueue(async () => {
        if (inst.state !== "active") return;
        const item = inst.item;
        const cd = item.ov.content.countdown!;
        if (this.env.clock.wallNow() >= cd.to) {
          await this.finish(inst, "expired");
          return;
        }
        if (item.template !== null) {
          inst.text = await this.env.resolveText(item.template, { overlayId: item.ov.id, instance: inst.n, remaining: this.remainingText(item) }).catch(() => inst.text);
          this.renderer?.update(this.rendered(inst));
        }
        this.armTick(inst);
      });
    }, 1000);
  }

  private sideEffectsOn(inst: Instance): void {
    const b = inst.item.ov.behavior;
    const p = this.env.player;
    if (!p) return;
    if (b.pausePlayback && !inst.pausedPlayback && (p.state() === "playing" || p.state() === "buffering")) {
      inst.pausedPlayback = true;
      p.pause("command");
    }
    if (b.muteAudio && !inst.mutedAudio) {
      inst.mutedAudio = true;
      inst.previousMute = p.isMuted();
      p.setMuted(true);
    }
  }

  private sideEffectsOff(inst: Instance): void {
    const p = this.env.player;
    if (!p) return;
    if (inst.pausedPlayback) {
      inst.pausedPlayback = false;
      // Resume unless the viewer paused meanwhile (the state is still the pause this overlay caused).
      if (p.state() === "paused") p.play();
    }
    if (inst.mutedAudio) {
      inst.mutedAudio = false;
      p.setMuted(inst.previousMute);
    }
  }

  /** Ends the current displayed interval: proof, overlay_hidden, overlay:hidden. */
  private async endInterval(inst: Instance, reason: HiddenReason): Promise<void> {
    const iv = inst.interval;
    inst.interval = null;
    if (inst.endTimer !== null) this.env.clock.clearTimer(inst.endTimer);
    if (inst.hopTimer !== null) this.env.clock.clearTimer(inst.hopTimer);
    if (inst.tickTimer !== null) this.env.clock.clearTimer(inst.tickTimer);
    inst.endTimer = null;
    inst.hopTimer = null;
    inst.tickTimer = null;
    if (!iv) return;
    const now = this.env.clock.now();
    if (inst.activeSince !== null && Number.isFinite(inst.remainingMs)) inst.remainingMs = Math.max(0, inst.remainingMs - (now - inst.activeSince));
    inst.activeSince = null;
    this.renderer?.hide(keyOf(inst));
    this.sideEffectsOff(inst);
    const s = inst.item;
    const ov = s.ov;
    this.env.emit("overlay:hidden", { id: ov.id, instance: inst.n, kind: ov.kind, reason });
    const ctx = this.env.context();
    const durationMs = Math.round(now - iv.startMono);
    this.env.analytics("overlay_hidden", { overlay_id: ov.id, instance: inst.n, kind: ov.kind, hidden_reason: reason, duration_ms: durationMs, subscriber_id_hash: ctx.subscriberIdHash });
    const proofCfg = isPlainObject(this.cfg().proofLog) ? (this.cfg().proofLog as Record<string, unknown>) : {};
    if (!ov.compliance.proof || proofCfg.enabled === false) return;
    const covertDots = ov.visibility === "covert" && ov.content.covertPoints !== null && ov.content.text === null;
    const n = inst.placement && inst.anchorRect ? normalise(inst.placement.rect, inst.anchorRect) : null;
    const text = inst.spans ? inst.spans.map((x) => x.text).join("") : inst.text;
    const data: JsonObject = {
      overlay_id: ov.id,
      instance: inst.n,
      kind: ov.kind,
      scope: ov.scope,
      visibility: ov.visibility,
      source: s.source,
      shown_at: ctx.wallIso(iv.startWall),
      hidden_at: ctx.wallIso(this.env.clock.wallNow()),
      duration_ms: durationMs,
      hidden_reason: reason,
      rect: covertDots || !n ? null : { x: n.x, y: n.y, w: n.w, h: n.h, anchor: ov.layout.anchor },
      text_sha256: text !== null ? await this.env.sha256Hex(text) : null,
      style_sha256: await this.env.sha256Hex(canonicalize(s.generatedStyle ?? ov.styleAsReceived)),
      verification: { samples: iv.samples, failed: iv.failed, topmost: iv.samples > 0 ? iv.topmost : null },
      media_time_start: iv.mediaTimeStart,
      subscriber_id_hash: ctx.subscriberIdHash,
      app_screen: iv.appScreen,
      command_seq: s.origin.commandSeq,
      issuer: s.origin.issuer ?? (typeof ov.meta.issuer === "string" ? ov.meta.issuer : null),
      sig_kid: s.origin.sigKid,
      profile: ov.compliance.profile ?? ctx.profile,
      scope_achieved: ctx.scopeAchieved,
    };
    this.env.analytics("overlay_displayed", data);
  }

  private suspend(inst: Instance): void {
    // Synchronous part first so the slot frees at once; the proof is written in the queue.
    inst.state = "suspended";
    const p = this.endInterval(inst, "preempted");
    this.queue = this.queue.then(() => p).catch(() => undefined);
  }

  /** Ends an instance for good. */
  private async finish(inst: Instance, reason: HiddenReason): Promise<void> {
    if (inst.state === "ended") return;
    const wasVisible = inst.state === "active";
    inst.state = "ended";
    if (wasVisible) await this.endInterval(inst, reason);
    else {
      if (inst.endTimer !== null) this.env.clock.clearTimer(inst.endTimer);
      inst.endTimer = null;
    }
    this.removeInstance(inst);
    if (reason === "acknowledged") this.env.itemEvent?.(inst.item.origin, { type: "completed", instance: inst.n });
    this.fill(inst.item.layer);
    this.maybeComplete(inst.item, inst.n, reason);
    await this.persist();
  }

  private removeInstance(inst: Instance): void {
    const i = this.instances.indexOf(inst);
    if (i >= 0) this.instances.splice(i, 1);
  }

  /** An item with no instance left to show is done; completed is acknowledged after a normal end. */
  private maybeComplete(item: Item, lastInstance: number, reason?: HiddenReason): void {
    if (item.done) return;
    const live = this.instances.some((v) => v.item === item);
    const pending = item.remaining > 0 || item.ptsArmed || item.eventDue !== null || item.heldUntil !== null;
    if (live || pending) return;
    if (item.ptsStart !== null && item.ov.timing.reshowOnSeek && !item.dormant) {
      // Rule 8: kept (dormant) for the rest of the content, so a seek back before its pts can show it again.
      item.dormant = true;
      if (reason === "expired" || reason === "dismissed") this.env.itemEvent?.(item.origin, { type: "completed", instance: lastInstance });
      return;
    }
    if (item.dormant) return;
    item.done = true;
    if (item.expiryTimer !== null) this.env.clock.clearTimer(item.expiryTimer);
    item.expiryTimer = null;
    this.items = this.items.filter((x) => x !== item);
    if (reason === "expired" || reason === "dismissed") this.env.itemEvent?.(item.origin, { type: "completed", instance: lastInstance });
    if (!item.displayedSent && item.counter > 0 && reason === undefined) {
      // Every instance was skipped: nothing was displayed.
      this.env.itemEvent?.(item.origin, { type: "completed", instance: lastInstance });
    }
  }

  private expireItem(item: Item): void {
    if (item.done) return;
    const shownBefore = item.displayedSent;
    item.done = true;
    item.remaining = 0;
    item.nextDue = null;
    if (item.holdTimer !== null) this.env.clock.clearTimer(item.holdTimer);
    if (item.expiryTimer !== null) this.env.clock.clearTimer(item.expiryTimer);
    item.expiryTimer = null;
    this.items = this.items.filter((x) => x !== item);
    const live = this.instances.filter((v) => v.item === item);
    for (const v of live) this.enqueue(async () => this.finishSilently(v, "expired"));
    if (!shownBefore) {
      this.env.warn(6002, `overlay ${item.ov.id} expired before it was displayed (§S7.4 rule 8)`);
      this.env.itemEvent?.(item.origin, { type: "expired" });
    } else if (live.length === 0) {
      this.env.itemEvent?.(item.origin, { type: "completed", instance: item.counter });
    }
    this.arm();
  }

  /** Ends an instance whose item is already done (expiry, removal). */
  private async finishSilently(inst: Instance, reason: HiddenReason): Promise<void> {
    if (inst.state === "ended") return;
    const wasVisible = inst.state === "active";
    inst.state = "ended";
    if (wasVisible) await this.endInterval(inst, reason);
    this.removeInstance(inst);
    if (reason === "expired") this.env.itemEvent?.(inst.item.origin, { type: "completed", instance: inst.n });
    this.fill(inst.item.layer);
  }

  private dropItem(item: Item): void {
    item.done = true;
    if (item.holdTimer !== null) this.env.clock.clearTimer(item.holdTimer);
    if (item.expiryTimer !== null) this.env.clock.clearTimer(item.expiryTimer);
    item.expiryTimer = null;
    this.items = this.items.filter((x) => x !== item);
  }

  /** Ends every instance of an item and cancels its schedule. */
  private removeItem(item: Item, reason: HiddenReason): void {
    this.dropItem(item);
    item.remaining = 0;
    for (const v of this.instances.filter((x) => x.item === item)) this.enqueue(async () => this.finishSilently(v, reason));
    this.arm();
    this.enqueue(async () => this.persist());
  }

  private replace(namespace: string, id: string, reason: HiddenReason): void {
    for (const it of this.items.filter((x) => x.origin.namespace === namespace && x.ov.id === id)) this.removeItem(it, reason);
    for (const v of this.instances.filter((x) => x.item.origin.namespace === namespace && x.item.ov.id === id && x.item.done)) this.enqueue(async () => this.finishSilently(v, reason));
  }

  // ------------------------------------------------------------------ viewer actions and tamper

  private findByKey(key: string): Instance | undefined {
    return this.instances.find((v) => keyOf(v) === key);
  }

  /** Acknowledges a forced message or dismisses a dismissible overlay (§S7.1, §S7.10). Returns false when not applicable. */
  async viewerAction(key: string, action: "acknowledged" | "dismissed", input: string): Promise<boolean> {
    const inst = this.findByKey(key);
    if (!inst || inst.state !== "active") return false;
    const b = inst.item.ov.behavior;
    if (action === "acknowledged") {
      if (!b.requireAck) return false;
      const responseMs = Math.round(this.env.clock.now() - (inst.firstShownMono ?? this.env.clock.now()));
      const ctx = this.env.context();
      this.env.emit("overlay:ack", { id: inst.item.ov.id, instance: inst.n, input, responseMs });
      this.env.analytics("overlay_ack", { overlay_id: inst.item.ov.id, instance: inst.n, response_ms: responseMs, input, subscriber_id_hash: ctx.subscriberIdHash });
      this.env.itemEvent?.(inst.item.origin, { type: "acknowledged", instance: inst.n, input });
      // The forced message is done: no further instances.
      inst.item.remaining = 0;
      inst.item.nextDue = null;
      await this.finish(inst, "acknowledged");
      this.arm();
      return true;
    }
    if (!b.dismissible) return false;
    await this.finish(inst, "dismissed");
    return true;
  }

  /** Harness and API access to viewer actions by overlay id (the newest visible instance). */
  async actOn(id: string, action: "acknowledged" | "dismissed", input: string): Promise<boolean> {
    await this.idle();
    const inst = [...this.instances].reverse().find((v) => v.item.ov.id === id && v.state === "active");
    if (!inst) return false;
    const p = this.viewerAction(keyOf(inst), action, input);
    this.queue = this.queue.then(() => p.then(() => undefined));
    return p;
  }

  private async assetError(key: string, code: number, message: string): Promise<void> {
    const inst = this.findByKey(key);
    if (!inst || inst.state === "ended") return;
    this.env.warn(code, `overlay ${inst.item.ov.id} instance ${inst.n}: ${message}`);
    await this.finish(inst, "error");
  }

  private onCheck(key: string, r: TamperCheckResult): void {
    const inst = this.findByKey(key);
    if (!inst || inst.state !== "active" || !inst.interval) return;
    const iv = inst.interval;
    iv.samples++;
    if (!r.ok) iv.failed++;
    iv.topmost = (iv.topmost ?? true) && r.topmost;
    const now = this.env.clock.now();
    if (r.ok) {
      inst.firstFailure = null;
      return;
    }
    if (inst.firstFailure === null) inst.firstFailure = now;
    inst.tamperCount++;
    this.env.log?.("warn", `overlay ${inst.item.ov.id} instance ${inst.n}: tamper check failed (${r.check}); re-created (${inst.tamperCount})`);
    this.renderer?.recreate(key);
    const fp = this.fingerprintCfg();
    const pol = isPlainObject(fp.tamperPolicy) ? fp.tamperPolicy : {};
    const graceMs = typeof pol.graceMs === "number" ? pol.graceMs : 2000;
    if (!inst.tamperApplied && now - inst.firstFailure >= graceMs) {
      inst.tamperApplied = true;
      const action = inst.item.ov.compliance.tamperAction ?? (typeof pol.action === "string" ? (pol.action as "log" | "pause" | "stop" | "blackout") : "pause");
      this.applyTamper(inst, r.check, action, Math.round(now - inst.firstFailure));
    }
  }

  private applyTamper(inst: Instance, check: string, action: "log" | "pause" | "stop" | "blackout", failureMs: number): void {
    const ov = inst.item.ov;
    const ctx = this.env.context();
    this.env.emit("overlay:tamper", { id: ov.id, instance: inst.n, kind: ov.kind, check, action, tamperCount: inst.tamperCount });
    this.env.analytics("overlay_tamper", { overlay_id: ov.id, instance: inst.n, kind: ov.kind, check, tamper_count: inst.tamperCount, action, failure_ms: failureMs, subscriber_id_hash: ctx.subscriberIdHash });
    const severity = action === "log" ? "warning" : action === "pause" ? "recoverable" : "fatal";
    this.env.warn(6003, `overlay ${ov.id} instance ${inst.n}: tamper check ${check} failed for ${failureMs} ms; action ${action}`, check, severity);
    const p = this.env.player;
    if (action === "pause") p?.pause("system");
    else if (action === "stop") p?.stop();
    else if (action === "blackout") {
      this.blackoutOn = true;
      this.renderer?.blackout(true, "Playback is unavailable");
      p?.pause("system");
    }
  }

  get blackedOut(): boolean {
    return this.blackoutOn;
  }

  // ------------------------------------------------------------------ rendering model

  private zOf(inst: Instance): number {
    return (LAYER_ORDER.length - layerRank(inst.item.layer)) * 1_000_000 + inst.item.ov.behavior.priority * 1000 + (inst.arrival % 1000);
  }

  private rendered(inst: Instance): RenderedInstance {
    const ov = inst.item.ov;
    const anchorRect = inst.anchorRect ?? this.anchorRectFor(ov.layout.anchor);
    const view = this.env.view();
    const R = inst.placement?.R ?? placementRect(this.layoutSpec(ov), { anchorRect, view });
    const font = this.font(ov, anchorRect);
    const fp = this.fingerprintCfg();
    const covert = isPlainObject(fp.covert) ? fp.covert : {};
    const method = covert.method === "dot-pattern" ? "dot-pattern" : "low-alpha-text";
    const alphaRange = method === "dot-pattern" ? [0.04, 0.08] : [0.02, 0.05];
    const alpha = Math.min(alphaRange[1]!, Math.max(alphaRange[0]!, typeof covert.alpha === "number" ? covert.alpha : 0.03));
    const pol = isPlainObject(fp.tamperPolicy) ? fp.tamperPolicy : {};
    const els = (() => {
      const c = ov.content;
      const out: { image: RenderedInstance["image"]; sprite: RenderedInstance["sprite"]; qr: RenderedInstance["qr"] } = { image: null, sprite: null, qr: null };
      if (c.image) {
        const intrinsic = this.renderer?.imageSize?.(c.image.url) ?? null;
        let w = c.image.width !== null ? resolveLength(c.image.width, R.w, view) : null;
        let h = c.image.height !== null ? resolveLength(c.image.height, R.h, view) : null;
        const ratio = intrinsic && intrinsic.height > 0 ? intrinsic.width / intrinsic.height : null;
        if (w === null && h === null) {
          w = intrinsic ? intrinsic.width * pxScale(view) : 0;
          h = intrinsic ? intrinsic.height * pxScale(view) : 0;
        } else if (w === null) w = ratio !== null ? h! * ratio : h!;
        else if (h === null) h = ratio !== null ? w / ratio : w;
        out.image = { url: c.image.url, wPx: w, hPx: h!, fit: c.image.fit };
      }
      if (c.sprite) out.sprite = { ...c.sprite, wPx: c.sprite.frameWidth * pxScale(view), hPx: c.sprite.frameHeight * pxScale(view) };
      if (c.qr) out.qr = { data: inst.qrData ?? c.qr.data, ecc: c.qr.ecc, sizePx: resolveLength(c.qr.size, R.h, view), quietZone: c.qr.quietZone, colors: c.qr.colors };
      return out;
    })();
    return {
      key: keyOf(inst),
      id: ov.id,
      instance: inst.n,
      kind: ov.kind,
      layer: inst.item.layer,
      priority: ov.behavior.priority,
      z: this.zOf(inst),
      visibility: ov.visibility,
      text: inst.text,
      spans: inst.spans,
      lines: inst.box.lines,
      lang: ov.content.lang,
      dir: ov.content.dir,
      image: els.image,
      sprite: els.sprite,
      qr: els.qr,
      covertPoints: ov.content.covertPoints,
      covertAlpha: alpha,
      rect: inst.placement?.rect ?? { x: 0, y: 0, w: 0, h: 0 },
      anchorRect,
      placementRect: R,
      view,
      font,
      lineHeightPx: inst.box.lineHeight || FIXED_LINE_HEIGHT * font.sizePx,
      paddingPx: inst.box.padPx,
      radiusPx: resolveLength(ov.style.background.radius, anchorRect.h, view),
      textWidthPx: inst.box.textWidth,
      style: ov.style,
      motion: { ...ov.motion, speedPx: ov.motion.speedPxPerSec * pxScale(view), gapPxScaled: ov.motion.gapPx * pxScale(view) },
      behavior: ov.behavior,
      ackLabel: ov.content.ackLabel,
      startedAtMono: inst.firstShownMono ?? this.env.clock.now(),
      durationMs: inst.totalDurationMs,
      complianceLocked: ov.compliance.profile !== null && this.env.context().profiles.includes(ov.compliance.profile),
      tamper: { action: ov.compliance.tamperAction ?? (typeof pol.action === "string" ? (pol.action as "log") : "pause"), graceMs: typeof pol.graceMs === "number" ? pol.graceMs : 2000 },
    };
  }

  private shownPayload(inst: Instance): JsonObject {
    const n = inst.placement && inst.anchorRect ? normalise(inst.placement.rect, inst.anchorRect) : { x: 0, y: 0, w: 0, h: 0 };
    return {
      id: inst.item.ov.id,
      instance: inst.n,
      kind: inst.item.ov.kind,
      layer: inst.item.layer,
      source: inst.item.source,
      rect: { x: n.x, y: n.y, w: n.w, h: n.h, anchor: inst.item.ov.layout.anchor },
    };
  }

  // ------------------------------------------------------------------ public API

  /**
   * Starts the local fingerprint schedule (rule 11) from overlays.fingerprint. `scopeIsPlayer` selects the
   * proof scope. Does nothing when fingerprinting is disabled or no schedule is configured.
   */
  startLocalSchedule(scopeIsPlayer: boolean): void {
    this.replace("schedule", LOCAL_SCHEDULE_ID, "replaced");
    const fp = this.fingerprintCfg();
    if (fp.enabled !== true || !isPlainObject(fp.schedule)) return;
    const sch = fp.schedule;
    const lay = isPlainObject(fp.layout) ? fp.layout : {};
    const d = this.defaults();
    const generated: Record<string, unknown> = deepClone(d);
    delete generated.safeArea;
    const covert = isPlainObject(fp.covert) && fp.covert.enabled === true;
    const ov: NormalisedOverlay = {
      id: LOCAL_SCHEDULE_ID,
      kind: "fingerprint",
      scope: scopeIsPlayer ? "content" : "global",
      visibility: covert ? "covert" : "overt",
      target: null,
      timing: {
        start: { kind: "now" },
        durationMs: typeof sch.durationSec === "number" ? sch.durationSec * 1000 : 10000,
        repeat: { count: Number.MAX_SAFE_INTEGER, intervalMs: typeof sch.intervalSec === "number" ? sch.intervalSec * 1000 : 600000, jitterMs: typeof sch.jitterSec === "number" ? sch.jitterSec * 1000 : 0 },
        window: null, notBefore: null, expiresAt: null, reshowOnSeek: false,
      },
      content: { text: typeof fp.template === "string" ? fp.template : "${device.idShort}", lang: null, dir: "auto", spans: null, image: null, sprite: null, qr: null, countdown: null, ackLabel: null, covertPoints: null },
      style: resolveStyle(undefined, this.cfg(), null, LOCAL_SCHEDULE_ID),
      styleAsReceived: generated as JsonObject,
      layout: {
        anchor: "video",
        mode: (typeof lay.mode === "string" ? lay.mode : "random") as NormalisedOverlay["layout"]["mode"],
        position: { x: "50%", y: "50%" }, align: "center", valign: "middle", preset: null,
        hopIntervalMs: typeof lay.hopIntervalSec === "number" ? lay.hopIntervalSec * 1000 : 0,
        grid: null,
        safeArea: (typeof d.safeArea === "string" ? d.safeArea : "graphics") as SafeArea,
        region: null, avoid: [], maxWidth: "80%",
      },
      motion: { type: "none", direction: "rtl", speedPxPerSec: 120, loops: 0, gapPx: 96, fadeMs: 250 },
      behavior: { layer: "fingerprint", priority: 50, preempt: false, dismissible: false, requireAck: false, modal: "player", persistAcrossContent: !scopeIsPlayer, persistAcrossUi: true, showDuringAds: true, showInPip: true, pausePlayback: false, muteAudio: false },
      compliance: { profile: null, proof: true, tamperAction: null },
      meta: {},
      raw: { id: LOCAL_SCHEDULE_ID, kind: "fingerprint" },
      sig: null,
    };
    const now = this.env.clock.now();
    const item: Item = {
      seq: this.seq++, ov, source: "schedule",
      origin: { namespace: "schedule", issuer: null, commandSeq: null, commandId: null, commandType: null, sigKid: null, ack: null },
      layer: "fingerprint", counter: 0, remaining: Infinity,
      nextDue: now + (typeof sch.initialDelaySec === "number" ? sch.initialDelaySec * 1000 : 0),
      ptsStart: null, ptsArmed: false, eventDue: null, heldUntil: null,
      minChars: typeof fp.minChars === "number" ? fp.minChars : 8,
      template: ov.content.text, displayedSent: false, shown: new Set(), persisted: false, done: false,
      generatedStyle: generated as JsonObject, holdTimer: null, expiryTimer: null,
    };
    this.items.push(item);
    this.arm();
  }

  /**
   * The automatic rating card (§S7.10, §S18): at a content's first frame when Source.rating is present and both
   * parental.ratingCards and overlays.ratingCard.enabled are true. Exact rules (proposed for §S7.10): id
   * schedule.rating-card, kind rating-card, scope content, source schedule, layer rating, layout preset at
   * overlays.ratingCard.position (graphics safe area, no avoid list); durationSec each time, repeated every
   * repeatEveryMin (0: once); a value in continuousRatings stays for the whole programme; the kr-circle style draws no
   * card for the value All. The text handed to the host is "<value>|<descriptor>,<descriptor>…".
   */
  startRatingCard(rating: { system: string; value: string; descriptors?: string[] } | null, parentalOn: boolean): void {
    this.replace("schedule", RATING_CARD_ID, "replaced");
    const o = this.cfg();
    const rc = isPlainObject(o.ratingCard) ? o.ratingCard : {};
    if (!rating || !parentalOn || rc.enabled === false) return;
    const style = rc.style === "kr-circle" ? "kr-circle" : "default";
    if (style === "kr-circle" && /^all$/i.test(rating.value)) return;
    const continuous = Array.isArray(rc.continuousRatings) && rc.continuousRatings.includes(rating.value);
    const durationMs = continuous ? 0 : (typeof rc.durationSec === "number" ? rc.durationSec : 10) * 1000;
    const everyMin = typeof rc.repeatEveryMin === "number" ? rc.repeatEveryMin : 0;
    const descriptors = Array.isArray(rating.descriptors) ? rating.descriptors.filter((d): d is string => typeof d === "string") : [];
    const position = typeof rc.position === "string" ? rc.position : "top-left";
    const generated: JsonObject = { ratingCard: { style, position } };
    const v = validateOverlay(
      {
        id: RATING_CARD_ID, kind: "rating-card", scope: "content",
        timing: { durationMs, ...(!continuous && everyMin > 0 ? { repeat: { count: 1_000_000, intervalMs: everyMin * 60000 } } : {}) },
        content: { text: `${rating.value}|${descriptors.join(",")}` },
        layout: { anchor: "video", mode: "preset", preset: position, avoid: [] },
      },
      { defaultScope: "content", overlaysConfig: o },
    );
    if (!v.ok) {
      this.env.log?.("warn", `rating card not shown: ${v.message}`);
      return;
    }
    const origin: ItemOrigin = { namespace: "schedule", issuer: null, commandSeq: null, commandId: null, commandType: null, sigKid: null, ack: null };
    this.accept(v.overlay, "schedule", origin);
    const item = this.items.find((x) => x.origin.namespace === "schedule" && x.ov.id === RATING_CARD_ID && !x.done);
    if (item) {
      item.generatedStyle = generated;
      item.rating = { system: rating.system, value: rating.value, descriptors, continuous, style, sizeFraction: typeof rc.sizeDiagonalFraction === "number" ? rc.sizeDiagonalFraction : null };
    }
  }

  /**
   * Shows an overlay from the API (§S2.1 OverlayApi.show). Throws an Error with `code` (6004, 6002 …) when the
   * command is not usable. Returns the overlay id and the 6007 warnings raised.
   */
  show(cmd: Record<string, unknown>, source: OverlaySource = "api", origin?: Partial<ItemOrigin>): string {
    const v = validateOverlay(cmd, { defaultScope: source === "command" ? "global" : "content", overlaysConfig: this.cfg() });
    if (!v.ok) throw Object.assign(new Error(v.message), { code: v.code, reason: v.reason, level: v.level });
    for (const w of v.warnings) this.env.warn(w.code, w.message, w.reason);
    const o: ItemOrigin = { namespace: source === "api" ? "api" : source.startsWith("inband") ? "inband" : source, issuer: null, commandSeq: null, commandId: null, commandType: null, sigKid: null, ack: null, ...origin };
    const r = this.accept(v.overlay, source, o);
    if (r === "expired") {
      this.env.warn(6002, `overlay ${v.overlay.id} expired before it was displayed (§S7.4 rule 8)`);
      throw Object.assign(new Error(`overlay ${v.overlay.id} has expired`), { code: 6002, reason: "expired" });
    }
    return v.overlay.id;
  }

  /** Items of a namespace with this id (overlay.update/hide: same issuer only). */
  has(namespace: string, id: string): boolean {
    return this.items.some((x) => x.origin.namespace === namespace && x.ov.id === id) || this.instances.some((v) => v.item.origin.namespace === namespace && v.item.ov.id === id);
  }

  /** Hides every instance of an overlay and cancels its schedule (hidden_reason removed). Returns false when unknown. */
  hide(id: string, namespace = "api", reason: HiddenReason = "removed"): boolean {
    const items = this.items.filter((x) => x.origin.namespace === namespace && x.ov.id === id);
    const orphan = this.instances.filter((v) => v.item.origin.namespace === namespace && v.item.ov.id === id && v.item.done);
    if (items.length === 0 && orphan.length === 0) return false;
    for (const it of items) this.removeItem(it, reason);
    for (const v of orphan) this.enqueue(async () => this.finishSilently(v, reason));
    return true;
  }

  /** Hides every overlay of a namespace matching the filter (overlay.clear, OverlayApi.clear). */
  clearNamespace(namespace: string, filter: { layer?: string; kind?: string } = {}, reason: HiddenReason = "removed"): number {
    const match = (it: Item): boolean => it.origin.namespace === namespace && (filter.layer === undefined || it.layer === filter.layer) && (filter.kind === undefined || it.ov.kind === filter.kind);
    const items = this.items.filter(match);
    const ids = new Set(items.map((x) => x.ov.id));
    for (const it of items) this.removeItem(it, reason);
    for (const v of this.instances.filter((x) => match(x.item) && x.item.done && !ids.has(x.item.ov.id))) this.enqueue(async () => this.finishSilently(v, reason));
    return ids.size;
  }

  /**
   * overlay.update / OverlayApi.update: merges `next` (already validated, same id and kind) into the overlay.
   * Running instances re-render with the new content, style, layout, motion and behaviour without restarting their
   * duration; timing changes apply to instances that have not started.
   */
  update(namespace: string, next: NormalisedOverlay): boolean {
    const item = this.items.find((x) => x.origin.namespace === namespace && x.ov.id === next.id) ?? this.instances.find((v) => v.item.origin.namespace === namespace && v.item.ov.id === next.id)?.item;
    if (!item) return false;
    const before = item.ov;
    item.ov = next;
    item.layer = next.behavior.layer;
    item.template = next.content.text;
    const newCount = next.timing.repeat ? next.timing.repeat.count : 1;
    if (!item.done) item.remaining = Math.max(0, newCount - item.counter);
    this.enqueue(async () => {
      for (const inst of this.instances.filter((v) => v.item === item && v.state === "active")) {
        if (item.template !== null) inst.text = await this.env.resolveText(item.template, { overlayId: next.id, instance: inst.n }).catch(() => inst.text);
        const anchorRect = this.anchorRectFor(next.layout.anchor);
        inst.box = this.measure(inst, anchorRect);
        const layoutChanged = canonicalize(before.raw.layout ?? null) !== canonicalize(next.raw.layout ?? null) || inst.box.w !== inst.placement?.rect.w || inst.box.h !== inst.placement?.rect.h;
        if (layoutChanged) {
          inst.placement = place({ w: inst.box.w, h: inst.box.h }, this.layoutSpec(next), { view: this.env.view(), anchorRect, avoid: this.avoidRects(inst, inst), rng: this.env.rng });
          inst.anchorRect = anchorRect;
        }
        this.renderer?.update(this.rendered(inst));
        this.env.emit("overlay:moved", this.shownPayload(inst));
      }
      await this.persist();
    });
    this.arm();
    return true;
  }

  /** The current normalised overlay of a namespace/id (for update merging). */
  current(namespace: string, id: string): NormalisedOverlay | null {
    return this.items.find((x) => x.origin.namespace === namespace && x.ov.id === id)?.ov ?? this.instances.find((v) => v.item.origin.namespace === namespace && v.item.ov.id === id)?.item.ov ?? null;
  }

  /** Content change (rule 7): ends content-scope work and work that does not persist across content. */
  contentChanged(): void {
    const ends = (it: Item): boolean => it.ov.scope === "content" || !it.ov.behavior.persistAcrossContent;
    for (const it of this.items.filter(ends)) this.removeItem(it, "content-change");
    for (const v of this.instances.filter((x) => ends(x.item) && x.state !== "ended")) this.enqueue(async () => this.finishSilently(v, "content-change"));
    for (const it of this.items) it.shown.clear();
    this.lastPosition = null;
  }

  /** Ends everything (destroy): stored overlays end their intervals with app-background and stay stored. */
  async shutdown(): Promise<void> {
    await this.idle();
    await this.persist();
    for (const it of this.items) {
      if (it.holdTimer !== null) this.env.clock.clearTimer(it.holdTimer);
      if (it.expiryTimer !== null) this.env.clock.clearTimer(it.expiryTimer);
      it.holdTimer = null;
      it.expiryTimer = null;
    }
    const all = [...this.instances];
    for (const v of all) {
      if (v.state === "active") await this.endInterval(v, v.item.persisted ? "app-background" : "content-change");
      v.state = "ended";
    }
    this.instances = [];
    this.items = [];
    this.arm();
    if (this.blackoutOn) this.renderer?.blackout(false, null);
    this.renderer?.detach();
    this.renderer = null;
  }

  /** Ends everything without keeping state (API clear of every namespace, tests). */
  clear(reason: HiddenReason = "replaced"): void {
    for (const it of [...this.items]) this.removeItem(it, reason);
  }

  /** Re-runs place() for every visible instance (resize, video-size change), in layer, id, instance order. */
  relayout(): void {
    this.enqueue(async () => {
      const order = this.instances
        .filter((v) => v.state === "active")
        .sort((a, b) => layerRank(a.item.layer) - layerRank(b.item.layer) || cmpId(a.item.ov.id, b.item.ov.id) || a.n - b.n);
      for (const inst of order) {
        const ov = inst.item.ov;
        const anchorRect = this.anchorRectFor(ov.layout.anchor);
        inst.box = this.measure(inst, anchorRect);
        inst.placement = place({ w: inst.box.w, h: inst.box.h }, this.layoutSpec(ov), { view: this.env.view(), anchorRect, avoid: this.avoidRects(inst, inst), rng: this.env.rng });
        inst.anchorRect = anchorRect;
        this.renderer?.update(this.rendered(inst));
        this.env.emit("overlay:moved", this.shownPayload(inst));
      }
    });
  }

  /** Playback position (§S7.7 rules 3 and 8): pts starts and seek de-duplication. */
  onPosition(pos: number, cause: "timeupdate" | "seeked" | "firstframe"): void {
    if (!Number.isFinite(pos)) return;
    const prev = this.lastPosition;
    this.lastPosition = pos;
    if (cause === "seeked" && prev !== null && pos < prev) {
      for (const it of this.items) {
        if (it.ptsStart === null || it.ptsArmed || !it.ov.timing.reshowOnSeek || pos >= it.ptsStart) continue;
        if (this.instances.some((v) => v.item === it)) continue;
        it.dormant = false;
        it.counter = 0;
        it.remaining = it.ov.timing.repeat ? it.ov.timing.repeat.count : 1;
        it.nextDue = null;
        it.ptsArmed = true;
      }
    }
    let changed = false;
    for (const it of this.items) {
      if (it.ptsArmed && it.ptsStart !== null && pos >= it.ptsStart) {
        this.checkPts(it, pos);
        changed = true;
      }
    }
    if (changed) this.arm();
  }

  /** Lifecycle events for event: starts (§S7.7 rule 3). */
  lifecycle(name: "content-start" | "content-end" | "pause" | "zap" | "ad-break-start" | "ad-break-end"): void {
    let changed = false;
    for (const it of this.items) {
      if (it.eventDue === name && !it.done) {
        it.eventDue = null;
        it.nextDue = this.env.clock.now();
        changed = true;
      }
    }
    if (changed) this.arm();
  }

  /** App background (rule 10). */
  setBackground(on: boolean): void {
    this.setHidden("app-background", on);
  }

  get inBackground(): boolean {
    return this.hiddenBy.has("app-background");
  }

  /**
   * Hides every instance while one of the reasons holds (app background, rule 10; an unrenderable surface under
   * overlays.unrenderableSurface allow, §S7.15): displayed instances end their interval with that reason and keep
   * their remaining time; instances that become due meanwhile wait; when no reason is left, both are displayed.
   */
  setHidden(reason: "app-background" | "unrenderable-surface", on: boolean): void {
    const was = this.hiddenBy.size > 0;
    if (on) {
      if (this.hiddenBy.has(reason)) return;
      this.hiddenBy.add(reason);
      if (was) return;
      for (const v of this.instances.filter((x) => x.state === "active")) {
        v.state = "background";
        const p = this.endInterval(v, reason);
        this.queue = this.queue.then(() => p).catch(() => undefined);
      }
      return;
    }
    if (!this.hiddenBy.delete(reason) || this.hiddenBy.size > 0) return;
    this.enqueue(async () => {
      if (this.hiddenBy.size > 0) return;
      for (const v of this.instances.filter((x) => x.state === "background").sort((a, b) => a.arrival - b.arrival)) this.activate(v);
      for (const l of LAYER_ORDER) this.fill(l);
    });
  }

  /** Visible rectangles normalised to their anchor box (harness overlay.rects), layer order then id then instance. */
  rects(): JsonObject[] {
    return this.instances
      .filter((v) => v.state === "active" && v.placement && v.anchorRect)
      .sort((a, b) => layerRank(a.item.layer) - layerRank(b.item.layer) || cmpId(a.item.ov.id, b.item.ov.id) || a.n - b.n)
      .map((inst) => {
        const p = this.shownPayload(inst);
        const r = p.rect as Record<string, JsonValue>;
        return { id: p.id!, instance: p.instance!, kind: p.kind!, layer: p.layer!, x: r.x!, y: r.y!, w: r.w!, h: r.h!, anchor: r.anchor! };
      });
  }

  /** Overlays known to the scheduler (OverlayApi.list). */
  list(): JsonObject[] {
    const out: JsonObject[] = [];
    const seen = new Set<Item>();
    for (const s of [...this.items, ...this.instances.map((v) => v.item)]) {
      if (seen.has(s)) continue;
      seen.add(s);
      const states = this.instances.filter((v) => v.item === s).map((v) => v.state);
      out.push({
        id: s.ov.id,
        kind: s.ov.kind,
        layer: s.layer,
        source: s.source,
        scope: s.ov.scope,
        priority: s.ov.behavior.priority,
        remaining: Number.isFinite(s.remaining) ? s.remaining : null,
        state: states.includes("active") ? "visible" : states.includes("suspended") ? "suspended" : states.includes("waiting") || states.includes("background") ? "waiting" : s.heldUntil !== null ? "held" : "scheduled",
        ...(s.origin.issuer ? { issuer: s.origin.issuer } : {}),
      });
    }
    return out;
  }

  /** True while an overlay of these kinds is visible or scheduled (§S7.15 compliance overlays). */
  hasCompliance(): boolean {
    const kinds = new Set(["fingerprint", "emergency", "forced-message"]);
    return this.items.some((x) => kinds.has(x.ov.kind)) || this.instances.some((v) => kinds.has(v.item.ov.kind));
  }

  // ------------------------------------------------------------------ persistence (rule 9)

  private async persist(): Promise<void> {
    const st = this.env.storage;
    if (!st || !this.restored) return;
    const wall = this.env.clock.wallNow();
    const now = this.env.clock.now();
    const recs: JsonObject[] = [];
    const items = new Set<Item>([...this.items, ...this.instances.map((v) => v.item)]);
    for (const it of items) {
      if (!it.persisted) continue;
      const live = this.instances.filter((v) => v.item === it && v.state !== "ended");
      if (it.done && live.length === 0) continue;
      recs.push({
        overlay: it.ov.raw,
        source: it.source,
        origin: it.origin as unknown as JsonObject,
        counter: it.counter,
        remaining: it.done ? 0 : it.remaining,
        nextDueWall: it.nextDue !== null ? wall + (it.nextDue - now) : null,
        displayedSent: it.displayedSent,
        expiresAt: it.ov.timing.expiresAt,
        running: live.map((v) => ({
          n: v.n,
          text: v.text,
          endsAtWall: v.state === "active" && Number.isFinite(v.remainingMs) && v.activeSince !== null ? wall + Math.max(0, v.remainingMs - (now - v.activeSince)) : null,
          remainingMs: Number.isFinite(v.remainingMs) ? (v.state === "active" && v.activeSince !== null ? Math.max(0, v.remainingMs - (now - v.activeSince)) : v.remainingMs) : null,
          displayed: v.firstShownMono !== null,
        })),
      });
    }
    recs.sort((a, b) => ((a.expiresAt as number | null) ?? Infinity) - ((b.expiresAt as number | null) ?? Infinity));
    while (recs.length > MAX_PERSISTED) recs.shift();
    try {
      if (recs.length === 0) await st.remove(EMM_STORAGE_KEY);
      else await st.set(EMM_STORAGE_KEY, JSON.stringify({ v: 1, items: recs }));
    } catch (e) {
      this.env.log?.("warn", `overlays not stored: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Restores stored EMM-class overlays (rule 9) at create(); returns how many were restored. */
  async restore(): Promise<number> {
    const st = this.env.storage;
    this.restored = true;
    if (!st) return 0;
    let doc: unknown;
    try {
      const text = await st.get(EMM_STORAGE_KEY);
      doc = text ? JSON.parse(text) : null;
    } catch {
      doc = null;
    }
    if (!isPlainObject(doc) || !Array.isArray(doc.items)) return 0;
    const wall = this.env.clock.wallNow();
    const now = this.env.clock.now();
    let count = 0;
    for (const rec of doc.items) {
      if (!isPlainObject(rec)) continue;
      const v = validateOverlay(rec.overlay, { defaultScope: "global", overlaysConfig: this.cfg() });
      if (!v.ok) continue;
      if (v.overlay.timing.expiresAt !== null && v.overlay.timing.expiresAt <= wall) continue;
      const origin = (isPlainObject(rec.origin) ? rec.origin : {}) as unknown as ItemOrigin;
      const running = Array.isArray(rec.running) ? rec.running.filter(isPlainObject) : [];
      const remaining = typeof rec.remaining === "number" ? rec.remaining : 0;
      const liveRunning = running.filter((r) => r.endsAtWall === null ? typeof r.remainingMs !== "number" || r.remainingMs > 0 : (r.endsAtWall as number) > wall);
      if (remaining <= 0 && liveRunning.length === 0) continue;
      const fp = this.fingerprintCfg();
      const item: Item = {
        seq: this.seq++, ov: v.overlay, source: (typeof rec.source === "string" ? rec.source : "command") as OverlaySource, origin,
        layer: v.overlay.behavior.layer, counter: typeof rec.counter === "number" ? rec.counter : 0, remaining,
        nextDue: null, ptsStart: null, ptsArmed: false, eventDue: null, heldUntil: null,
        minChars: v.overlay.kind === "fingerprint" ? (typeof fp.minChars === "number" ? fp.minChars : 8) : null,
        template: v.overlay.content.text, displayedSent: rec.displayedSent === true, shown: new Set(), persisted: true, done: false,
        generatedStyle: null, holdTimer: null, expiryTimer: null,
      };
      this.armExpiry(item);
      if (remaining > 0) item.nextDue = typeof rec.nextDueWall === "number" ? now + Math.max(0, rec.nextDueWall - wall) : now;
      this.items.push(item);
      for (const r of liveRunning) {
        const left = r.endsAtWall !== null && typeof r.endsAtWall === "number" ? r.endsAtWall - wall : typeof r.remainingMs === "number" ? r.remainingMs : Infinity;
        const inst: Instance = {
          item, n: typeof r.n === "number" ? r.n : 1, state: "waiting", arrival: this.arrivals++, text: typeof r.text === "string" ? r.text : v.overlay.content.text,
          spans: v.overlay.content.spans, qrData: null,
          box: { w: 0, h: 0, lines: [], textWidth: 0, lineHeight: 0, fontPx: 0, padPx: 0 }, placement: null, anchorRect: null,
          remainingMs: left, firstShownMono: r.displayed === true ? now : null, activeSince: null, interval: null, endTimer: null, hopTimer: null, tickTimer: null, hops: 0,
          tamperCount: 0, firstFailure: null, tamperApplied: false, pausedPlayback: false, mutedAudio: false, previousMute: false,
          totalDurationMs: v.overlay.timing.durationMs,
        };
        this.instances.push(inst);
        this.enqueue(async () => {
          if (inst.state !== "waiting" || this.hiddenBy.size > 0) return;
          this.admit(inst);
        });
      }
      count++;
    }
    this.arm();
    if (count) this.env.log?.("info", `${count} stored overlay command(s) restored (§S7.7 rule 9)`);
    return count;
  }
}

function keyOf(inst: Instance): string {
  return `${inst.item.origin.namespace}|${inst.item.ov.id}#${inst.n}`;
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

export type { Length, Placement, ScalingMode, Size };
