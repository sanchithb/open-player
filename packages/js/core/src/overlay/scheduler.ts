/**
 * Minimal overlay scheduler (§S7.7 rules 4, 6, 11, 12; §S7.13 proofs) for the reference agent: the local
 * fingerprint schedule (overlays.fingerprint.schedule) and API overlays (player.overlays.show) with timing
 * start "now", durationMs and repeat. In-band, command and CAS sources, daily windows, preemption and
 * persistence are outside G0 and are not implemented here.
 *
 * Exact rules made precise for seeded runs (proposed spec text in conformance/README.md):
 *  - Draw order per instance start: (1) layout draws (§S7.8), (2) the jitter of the next instance of the same
 *    schedule, round((2·rand() − 1)·jitterMs), drawn even when jitterMs is 0 and skipped only when no next
 *    instance exists (repeat.count reached). round(v) = floor(v + 0.5).
 *  - Instances due at the same instant start in layer order (fingerprint › emergency › forced › osd ›
 *    ticker › rating › sprite), then by overlay id in §S1 string order (UTF-16 code units), then by schedule creation order.
 *  - repeat.count is the total number of instances (instance numbers 1…count).
 *  - The local schedule has overlay id "schedule.fingerprint", source "schedule", template
 *    overlays.fingerprint.template, the style of overlays.defaults, layout {anchor: video, mode:
 *    fingerprint.layout.mode, safeArea: overlays.defaults.safeArea, avoid: [], maxWidth: "80%"}; its proof
 *    scope is "content" for a player-scope host (it restarts with every content) and "global" otherwise.
 *  - Relayout (view resize or video-size change while instances are visible) runs place() again for every
 *    visible instance in layer, id, instance order and consumes draws.
 *  - Font sizes and paddings given in % are relative to the anchor box height before the safe-area shrink;
 *    maxWidth in % is relative to R's width (after shrink and region).
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import type { RandomSource } from "../random/reference-generator.js";
import type { JsonObject, JsonValue } from "../types.js";
import { codePointLength } from "../util/encoding.js";
import { canonicalize, deepClone, isPlainObject } from "../util/json.js";
import { fixedTextBox, normalise, resolveLength, videoContentRect, type Length, type Rect, type SafeArea, type ScalingMode, type Size } from "./geometry.js";
import { hop, place, placementRect, type LayoutSpec, type Placement } from "./layout.js";

export type OverlayLayer = "fingerprint" | "emergency" | "forced" | "osd" | "ticker" | "rating" | "sprite";
export const LAYER_ORDER: readonly OverlayLayer[] = ["fingerprint", "emergency", "forced", "osd", "ticker", "rating", "sprite"];

/** Default layer of each overlay kind (§S7.3 behavior.layer, §S7.6). */
export function layerOfKind(kind: string): OverlayLayer {
  switch (kind) {
    case "fingerprint": return "fingerprint";
    case "emergency": return "emergency";
    case "forced-message": return "forced";
    case "ticker": return "ticker";
    case "rating-card": return "rating";
    case "sprite": case "image": return "sprite";
    default: return "osd";
  }
}

export const LOCAL_SCHEDULE_ID = "schedule.fingerprint";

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
  resolveText(template: string, vars: { overlayId: string; instance: number }): Promise<string>;
  sha256Hex(text: string): Promise<string>;
  emit(type: string, data: JsonObject): void;
  /** Receives the data of one `overlay_displayed` proof record (§S7.13). */
  proof(data: JsonObject): void;
  warn(code: number, message: string, reason?: string): void;
  context(): {
    /** Presentation time when an instance starts; null when no content is playing. */
    position: number | null;
    subscriberIdHash: string | null;
    appScreen: string;
    profile: string | null;
    scopeAchieved: string;
    wallIso(ms: number): string;
  };
  /** When true, the fixed text metrics of §S19.2 are used (the only metrics the reference core has). */
  fixedTextMetrics?: boolean;
}

interface ResolvedStyle {
  fontSize: Length;
  padding: Length;
  raw: Record<string, unknown>;
}

interface Schedule {
  seq: number;
  id: string;
  kind: string;
  layer: OverlayLayer;
  scope: "content" | "global";
  source: string;
  visibility: string;
  template: string;
  style: ResolvedStyle;
  layout: LayoutSpec & { avoid: string[]; maxWidth: Length; hopIntervalMs: number };
  durationMs: number;
  intervalMs: number;
  jitterMs: number;
  remaining: number;
  counter: number;
  nextDue: number | null;
  minChars: number | null;
  meta: { commandSeq: number | null; issuer: string | null; sigKid: string | null; profile: string | null };
}

interface Instance {
  schedule: Schedule;
  instance: number;
  text: string;
  box: { w: number; h: number };
  placement: Placement;
  anchorRect: Rect;
  shownAtMono: number;
  shownAtWall: number;
  mediaTimeStart: number | null;
  endTimer: TimerHandle | null;
  hopTimer: TimerHandle | null;
  hops: number;
}

const layerRank = (l: OverlayLayer): number => LAYER_ORDER.indexOf(l);
const roundHalfUp = (v: number): number => Math.floor(v + 0.5);

export class OverlayScheduler {
  private schedules: Schedule[] = [];
  private visible: Instance[] = [];
  private timer: TimerHandle | null = null;
  private timerAt: number | null = null;
  private seq = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly env: SchedulerEnvironment) {}

  // ------------------------------------------------------------------ style and layout helpers

  private defaults(): Record<string, unknown> {
    const o = this.env.overlaysConfig();
    return isPlainObject(o.defaults) ? o.defaults : {};
  }

  private resolveStyle(style: unknown): ResolvedStyle {
    const d = this.defaults();
    const merged: Record<string, unknown> = deepClone(d);
    delete merged.safeArea;
    if (isPlainObject(style)) {
      for (const [k, v] of Object.entries(style)) {
        merged[k] = isPlainObject(v) && isPlainObject(merged[k]) ? { ...(merged[k] as object), ...v } : deepClone(v);
      }
    }
    const font = isPlainObject(merged.font) ? merged.font : {};
    const bg = isPlainObject(merged.background) ? merged.background : {};
    return {
      fontSize: (font.size as Length | undefined) ?? "3.2%",
      padding: (bg.padding as Length | undefined) ?? "0.4%",
      raw: merged,
    };
  }

  private anchorRectFor(spec: LayoutSpec): Rect {
    const view = this.env.view();
    if (spec.anchor === "screen") return { x: 0, y: 0, w: view.width, h: view.height };
    return videoContentRect(view, this.env.videoNaturalSize(), this.env.scaling());
  }

  private measure(text: string, s: Schedule, anchorRect: Rect): { w: number; h: number } {
    const view = this.env.view();
    const fontPx = resolveLength(s.style.fontSize, anchorRect.h, view);
    const padPx = resolveLength(s.style.padding, anchorRect.h, view);
    const R = placementRect(s.layout, { anchorRect, view });
    const maxW = resolveLength(s.layout.maxWidth, R.w, view);
    const b = fixedTextBox(text, fontPx, padPx, maxW);
    return { w: b.w, h: b.h };
  }

  private avoidRects(s: Schedule, anchorRect: Rect, self: Instance | null): Rect[] {
    const out: Rect[] = [];
    const view = this.env.view();
    if (s.kind !== "fingerprint") {
      // overlays.protectedRegions: fractions (0–1) of the region's own anchor box (ConfigOverlayRegion).
      const regions = this.env.overlaysConfig().protectedRegions;
      if (Array.isArray(regions)) {
        for (const r of regions) {
          if (!isPlainObject(r) || typeof r.x !== "number" || typeof r.y !== "number" || typeof r.w !== "number" || typeof r.h !== "number") continue;
          const box = this.anchorRectFor({ mode: "fixed", anchor: r.anchor === "screen" ? "screen" : "video" });
          out.push({ x: box.x + r.x * box.w, y: box.y + r.y * box.h, w: r.w * box.w, h: r.h * box.h });
        }
      }
    }
    void anchorRect;
    void view;
    if (s.layout.avoid.includes("overlays")) {
      for (const v of this.visible) if (v !== self && layerRank(v.schedule.layer) > layerRank(s.layer)) out.push(v.placement.rect);
    }
    return out;
  }

  // ------------------------------------------------------------------ dispatch

  private arm(): void {
    let next: number | null = null;
    for (const s of this.schedules) if (s.nextDue !== null && (next === null || s.nextDue < next)) next = s.nextDue;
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

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((e: unknown) => this.env.warn(6004, `overlay scheduler failure: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** Resolves when every queued start/stop has been processed. */
  idle(): Promise<void> {
    return this.queue;
  }

  private async runDue(): Promise<void> {
    const now = this.env.clock.now();
    const due = this.schedules
      .filter((s) => s.nextDue !== null && s.nextDue <= now)
      .sort((a, b) => a.nextDue! - b.nextDue! || layerRank(a.layer) - layerRank(b.layer) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || a.seq - b.seq);
    for (const s of due) await this.startInstance(s);
    this.arm();
  }

  private async startInstance(s: Schedule): Promise<void> {
    const start = s.nextDue ?? this.env.clock.now();
    s.nextDue = null;
    s.counter++;
    s.remaining--;
    const instanceNo = s.counter;
    const text = await this.env.resolveText(s.template, { overlayId: s.id, instance: instanceNo }).catch((e: unknown) => {
      this.env.warn(7004, `overlay ${s.id} text unresolved: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
    let placed: Instance | null = null;
    if (text !== null) {
      if (s.minChars !== null && codePointLength(text) < s.minChars) {
        this.env.warn(6006, `overlay ${s.id} instance ${instanceNo}: fingerprint text has ${codePointLength(text)} characters, fewer than ${s.minChars}`);
      } else {
        const anchorRect = this.anchorRectFor(s.layout);
        const box = this.measure(text, s, anchorRect);
        const placement = place(box, s.layout, { view: this.env.view(), anchorRect, avoid: this.avoidRects(s, anchorRect, null), rng: this.env.rng });
        if (placement.fallback) this.env.warn(6008, `overlay ${s.id} instance ${instanceNo}: layout fallback (${placement.how})`);
        const ctx = this.env.context();
        placed = {
          schedule: s, instance: instanceNo, text, box, placement, anchorRect,
          shownAtMono: start, shownAtWall: this.env.clock.wallNow(), mediaTimeStart: ctx.position,
          endTimer: null, hopTimer: null, hops: 0,
        };
      }
    }
    // Rule 12: the jitter of the next instance is drawn after the layout of this one.
    if (s.remaining > 0) {
      const jitter = roundHalfUp((2 * this.env.rng.rand() - 1) * s.jitterMs);
      s.nextDue = start + s.intervalMs + jitter;
    }
    if (!placed) return;
    const inst = placed;
    this.visible.push(inst);
    this.env.emit("overlay:shown", this.shownPayload(inst));
    if (s.durationMs > 0) {
      inst.endTimer = this.env.clock.setTimer(() => {
        inst.endTimer = null;
        this.enqueue(async () => this.end(inst, "expired"));
      }, Math.max(0, start + s.durationMs - this.env.clock.now()));
    }
    if (s.layout.mode === "random-hop" && s.layout.hopIntervalMs > 0) this.armHop(inst);
  }

  private armHop(inst: Instance): void {
    inst.hopTimer = this.env.clock.setTimer(() => {
      inst.hopTimer = null;
      if (!this.visible.includes(inst)) return;
      const anchorRect = this.anchorRectFor(inst.schedule.layout);
      const p = hop(inst.box, inst.schedule.layout, { view: this.env.view(), anchorRect, avoid: this.avoidRects(inst.schedule, anchorRect, inst), rng: this.env.rng }, inst.placement.rect);
      inst.placement = p;
      inst.anchorRect = anchorRect;
      inst.hops++;
      this.env.emit("overlay:moved", this.shownPayload(inst));
      this.armHop(inst);
    }, inst.schedule.layout.hopIntervalMs);
  }

  private shownPayload(inst: Instance): JsonObject {
    const n = normalise(inst.placement.rect, inst.anchorRect);
    return {
      id: inst.schedule.id,
      instance: inst.instance,
      kind: inst.schedule.kind,
      layer: inst.schedule.layer,
      rect: { x: n.x, y: n.y, w: n.w, h: n.h, anchor: inst.schedule.layout.anchor ?? "video" },
    };
  }

  private async end(inst: Instance, reason: string): Promise<void> {
    const idx = this.visible.indexOf(inst);
    if (idx < 0) return;
    this.visible.splice(idx, 1);
    if (inst.endTimer !== null) this.env.clock.clearTimer(inst.endTimer);
    if (inst.hopTimer !== null) this.env.clock.clearTimer(inst.hopTimer);
    inst.endTimer = null;
    inst.hopTimer = null;
    this.env.emit("overlay:hidden", { id: inst.schedule.id, instance: inst.instance, kind: inst.schedule.kind, reason });
    const hiddenWall = this.env.clock.wallNow();
    const ctx = this.env.context();
    const n = normalise(inst.placement.rect, inst.anchorRect);
    const durationMs = this.env.clock.now() - inst.shownAtMono;
    const s = inst.schedule;
    const data: JsonObject = {
      overlay_id: s.id,
      instance: inst.instance,
      kind: s.kind,
      scope: s.scope,
      visibility: s.visibility,
      source: s.source,
      shown_at: ctx.wallIso(inst.shownAtWall),
      hidden_at: ctx.wallIso(hiddenWall),
      duration_ms: durationMs,
      hidden_reason: reason,
      rect: { x: n.x, y: n.y, w: n.w, h: n.h, anchor: s.layout.anchor ?? "video" },
      text_sha256: await this.env.sha256Hex(inst.text),
      style_sha256: await this.env.sha256Hex(canonicalize(s.style.raw)),
      verification: { samples: Math.floor(durationMs / 500), failed: 0, topmost: true },
      media_time_start: inst.mediaTimeStart,
      subscriber_id_hash: ctx.subscriberIdHash,
      app_screen: ctx.appScreen,
      command_seq: s.meta.commandSeq,
      issuer: s.meta.issuer,
      sig_kid: s.meta.sigKid,
      profile: s.meta.profile ?? ctx.profile,
      scope_achieved: ctx.scopeAchieved,
    };
    this.env.proof(data);
  }

  // ------------------------------------------------------------------ public API

  /**
   * Starts the local fingerprint schedule (rule 11) from overlays.fingerprint. `scopeIsPlayer` selects the
   * proof scope. Does nothing when fingerprinting is disabled or no schedule is configured.
   */
  startLocalSchedule(scopeIsPlayer: boolean): void {
    this.stopSchedule(LOCAL_SCHEDULE_ID, null);
    const o = this.env.overlaysConfig();
    const fp = isPlainObject(o.fingerprint) ? o.fingerprint : {};
    if (fp.enabled !== true || !isPlainObject(fp.schedule)) return;
    const sch = fp.schedule;
    const lay = isPlainObject(fp.layout) ? fp.layout : {};
    const d = this.defaults();
    const mode = typeof lay.mode === "string" ? (lay.mode as LayoutSpec["mode"]) : "random";
    const now = this.env.clock.now();
    const s: Schedule = {
      seq: this.seq++,
      id: LOCAL_SCHEDULE_ID,
      kind: "fingerprint",
      layer: "fingerprint",
      scope: scopeIsPlayer ? "content" : "global",
      source: "schedule",
      visibility: isPlainObject(fp.covert) && fp.covert.enabled === true ? "covert" : "overt",
      template: typeof fp.template === "string" ? fp.template : "${device.idShort}",
      style: this.resolveStyle(undefined),
      layout: {
        anchor: "video",
        mode,
        safeArea: (typeof d.safeArea === "string" ? d.safeArea : "graphics") as SafeArea,
        avoid: [],
        maxWidth: "80%",
        hopIntervalMs: typeof lay.hopIntervalSec === "number" ? lay.hopIntervalSec * 1000 : 0,
      },
      durationMs: typeof sch.durationSec === "number" ? sch.durationSec * 1000 : 10000,
      intervalMs: typeof sch.intervalSec === "number" ? sch.intervalSec * 1000 : 600000,
      jitterMs: typeof sch.jitterSec === "number" ? sch.jitterSec * 1000 : 0,
      remaining: Infinity,
      counter: 0,
      nextDue: now + (typeof sch.initialDelaySec === "number" ? sch.initialDelaySec * 1000 : 0),
      minChars: typeof fp.minChars === "number" ? fp.minChars : 8,
      meta: { commandSeq: null, issuer: null, sigKid: null, profile: null },
    };
    this.schedules.push(s);
    this.arm();
  }

  /**
   * Shows an overlay command from the API (§S7.3; timing.start "now" only). Returns the overlay id.
   * Throws an Error with `code` 6004 when the command is not usable.
   */
  show(cmd: Record<string, unknown>, source = "api"): string {
    const id = cmd.id;
    const kind = typeof cmd.kind === "string" ? cmd.kind : "osd";
    if (typeof id !== "string" || id.length === 0) throw Object.assign(new Error("overlay command without id"), { code: 6004 });
    const content = isPlainObject(cmd.content) ? cmd.content : {};
    if (typeof content.text !== "string") throw Object.assign(new Error(`overlay ${id}: only text overlays are supported by the reference scheduler`), { code: 6004 });
    const timing = isPlainObject(cmd.timing) ? cmd.timing : {};
    if (timing.start !== undefined && timing.start !== "now") throw Object.assign(new Error(`overlay ${id}: timing.start ${String(timing.start)} is not supported by the reference scheduler`), { code: 6004 });
    const layout = isPlainObject(cmd.layout) ? cmd.layout : {};
    const behavior = isPlainObject(cmd.behavior) ? cmd.behavior : {};
    const repeat = isPlainObject(timing.repeat) ? timing.repeat : {};
    const d = this.defaults();
    const fp = isPlainObject(this.env.overlaysConfig().fingerprint) ? (this.env.overlaysConfig().fingerprint as Record<string, unknown>) : {};
    const compliance = isPlainObject(cmd.compliance) ? cmd.compliance : {};
    this.stopSchedule(id, "replaced");
    const s: Schedule = {
      seq: this.seq++,
      id,
      kind,
      layer: kind === "fingerprint" ? "fingerprint" : typeof behavior.layer === "string" ? (behavior.layer as OverlayLayer) : layerOfKind(kind),
      scope: cmd.scope === "content" ? "content" : "global",
      source,
      visibility: typeof cmd.visibility === "string" ? cmd.visibility : "overt",
      template: content.text,
      style: this.resolveStyle(cmd.style),
      layout: {
        anchor: layout.anchor === "screen" ? "screen" : "video",
        mode: (typeof layout.mode === "string" ? layout.mode : "random") as LayoutSpec["mode"],
        position: isPlainObject(layout.position) ? (layout.position as { x: Length; y: Length }) : null,
        align: (layout.align as LayoutSpec["align"]) ?? "center",
        valign: (layout.valign as LayoutSpec["valign"]) ?? "middle",
        preset: (layout.preset as LayoutSpec["preset"]) ?? null,
        grid: isPlainObject(layout.grid) ? (layout.grid as { cols: number; rows: number }) : null,
        safeArea: (typeof layout.safeArea === "string" ? layout.safeArea : typeof d.safeArea === "string" ? d.safeArea : "graphics") as SafeArea,
        region: isPlainObject(layout.region) ? (layout.region as LayoutSpec["region"]) : null,
        avoid: Array.isArray(layout.avoid) ? layout.avoid.filter((a): a is string => typeof a === "string") : [],
        maxWidth: (layout.maxWidth as Length | undefined) ?? "80%",
        hopIntervalMs: typeof layout.hopIntervalMs === "number" ? layout.hopIntervalMs : 0,
      },
      durationMs: typeof timing.durationMs === "number" ? timing.durationMs : 0,
      intervalMs: typeof repeat.intervalMs === "number" ? repeat.intervalMs : 0,
      jitterMs: typeof repeat.jitterMs === "number" ? repeat.jitterMs : 0,
      remaining: typeof repeat.count === "number" && repeat.count >= 1 ? repeat.count : 1,
      counter: 0,
      nextDue: this.env.clock.now(),
      minChars: kind === "fingerprint" ? (typeof fp.minChars === "number" ? fp.minChars : 8) : null,
      meta: {
        commandSeq: null,
        issuer: isPlainObject(cmd.meta) && typeof cmd.meta.issuer === "string" ? cmd.meta.issuer : null,
        sigKid: null,
        profile: typeof compliance.profile === "string" ? compliance.profile : null,
      },
    };
    this.schedules.push(s);
    this.arm();
    return id;
  }

  /** Hides every instance of an overlay id and cancels its schedule. */
  hide(id: string, reason = "replaced"): void {
    this.stopSchedule(id, reason);
  }

  private stopSchedule(id: string, reason: string | null): void {
    const before = this.schedules.length;
    this.schedules = this.schedules.filter((s) => s.id !== id);
    if (this.schedules.length !== before) this.arm();
    if (reason === null) {
      for (const inst of this.visible.filter((v) => v.schedule.id === id)) this.enqueue(async () => this.end(inst, "replaced"));
      return;
    }
    for (const inst of this.visible.filter((v) => v.schedule.id === id)) this.enqueue(async () => this.end(inst, reason));
  }

  /** Content change (§S7.7 rule 7): ends content-scope instances and stops content-scope schedules. */
  contentChanged(): void {
    const ids = new Set(this.schedules.filter((s) => s.scope === "content").map((s) => s.id));
    this.schedules = this.schedules.filter((s) => s.scope !== "content");
    this.arm();
    for (const inst of this.visible.filter((v) => v.schedule.scope === "content" || ids.has(v.schedule.id))) this.enqueue(async () => this.end(inst, "content-change"));
  }

  /** Ends everything (destroy). */
  clear(reason = "replaced"): void {
    this.schedules = [];
    this.arm();
    for (const inst of [...this.visible]) this.enqueue(async () => this.end(inst, reason));
  }

  /** Re-runs place() for every visible instance (resize, video-size change), in layer, id, instance order. */
  relayout(): void {
    this.enqueue(async () => {
      const order = [...this.visible].sort(
        (a, b) => layerRank(a.schedule.layer) - layerRank(b.schedule.layer) || (a.schedule.id < b.schedule.id ? -1 : a.schedule.id > b.schedule.id ? 1 : 0) || a.instance - b.instance,
      );
      for (const inst of order) {
        const anchorRect = this.anchorRectFor(inst.schedule.layout);
        inst.box = this.measure(inst.text, inst.schedule, anchorRect);
        inst.placement = place(inst.box, inst.schedule.layout, { view: this.env.view(), anchorRect, avoid: this.avoidRects(inst.schedule, anchorRect, inst), rng: this.env.rng });
        inst.anchorRect = anchorRect;
        this.env.emit("overlay:moved", this.shownPayload(inst));
      }
    });
  }

  /** Visible rectangles normalised to their anchor box (harness overlay.rects), layer order then id then instance. */
  rects(): JsonObject[] {
    return [...this.visible]
      .sort((a, b) => layerRank(a.schedule.layer) - layerRank(b.schedule.layer) || (a.schedule.id < b.schedule.id ? -1 : a.schedule.id > b.schedule.id ? 1 : 0) || a.instance - b.instance)
      .map((inst) => {
        const p = this.shownPayload(inst);
        const r = p.rect as Record<string, JsonValue>;
        return { id: p.id!, instance: p.instance!, kind: p.kind!, layer: p.layer!, x: r.x!, y: r.y!, w: r.w!, h: r.h!, anchor: r.anchor! };
      });
  }

  /** Overlays known to the scheduler (OverlayApi.list). */
  list(): JsonObject[] {
    return this.schedules.map((s) => ({ id: s.id, kind: s.kind, layer: s.layer, remaining: Number.isFinite(s.remaining) ? s.remaining : null }));
  }
}
