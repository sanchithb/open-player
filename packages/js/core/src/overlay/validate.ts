/**
 * Overlay command validation (§S7.4 rules 1–8, "Further rules and defaults"): the checks of
 * schemas/overlay/overlay-command.schema.json written out by hand (browsers carry no schema validator, and every
 * port must reach the same verdicts), the runtime rules the schema cannot express, and normalisation.
 *
 * Two kinds of failure, because the command channel treats them differently (schemas/commands/README.md):
 *  - `schema`: what the JSON Schema encodes (structure, rules 1–5, the 512-code-point limit as delivered). Inside an
 *    `overlay.show` envelope this fails verification step 1 (6107, reason schema-invalid); elsewhere it is 6004.
 *  - `rule`: what only the player can check — `repeat.jitterMs > intervalMs`, the span texts together above 512
 *    code points, an unknown time zone. Always 6004 (command channel: ack failed, reason overlay-invalid).
 * Expiry (rule 8, 6002), the resolved text (rules 2 and 7), signatures (rule 9, 6001) and profile guards (rule 10)
 * are checked by the scheduler and the in-band/command paths, which know the clock, the macros and the keys.
 *
 * Normalisation applies the defaults of §S7.4: scope by delivery channel, layer by kind, priority 50 (95 for an
 * emergency without one), persistAcrossContent true for scope global, proof always on for fingerprint, emergency
 * and forced-message, the values rules 2–4 force, layout fixed at 50 %/50 %, avoid [captions, controls], and the
 * style of overlays.defaults for absent members. Flash rates above overlays.seizureSafety.maxFlashHz (hard ceiling
 * 3 Hz) are clamped with warning 6007 (rule 6).
 */
import type { JsonObject } from "../types.js";
import { codePointLength } from "../util/encoding.js";
import { deepClone, isPlainObject } from "../util/json.js";
import type { Length } from "./geometry.js";
import {
  OVERLAY_KINDS, layerOfKind, type NormalisedOverlay, type OverlayKind, type OverlayLayer, type OverlayScope, type OverlayStart, type OverlayTarget,
  type OverlayWarning, type OverlayWindow, type ResolvedStyle,
} from "./model.js";

export interface OverlayValidationContext {
  /** Scope when the command has none: content (in-band, licence, API, schedule) or global (command channel). */
  defaultScope: OverlayScope;
  /** The `overlays` section of the configuration (defaults, ticker, seizureSafety). */
  overlaysConfig: Record<string, unknown>;
}

export type OverlayValidation =
  | { ok: true; overlay: NormalisedOverlay; warnings: OverlayWarning[] }
  | { ok: false; level: "schema" | "rule"; code: number; reason: string; message: string };

const ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const COLOR_RE = /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;
const LENGTH_RE = /^(0|[1-9][0-9]*)(\.[0-9]+)?(%|px|vh|vw)$/;
const LOCAL_TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const TZ_RE = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/;
const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;
const UTC_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$/;
const ASSET_RE = /^(https:\/\/|http:\/\/|bundle:\/\/|data:image\/|blob:)/;
const JWS_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+$/;
const START_RE = /^(now|utc:[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z|pts:(0|[1-9][0-9]*)(\.[0-9]+)?|event:(content-start|content-end|ad-break-start|ad-break-end|pause|zap))$/;
const PROFILE_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REGION_RE = /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/;
const PLATFORMS = new Set([
  "web", "tizen", "webos", "vidaa", "titan", "vizio", "whale", "foxxum", "hbbtv", "opapp", "cast", "playstation", "kaios", "android", "androidtv",
  "fireos", "vega", "ios", "ipados", "tvos", "macos", "visionos", "linux", "rdk", "windows", "xbox", "roku", "harmony",
]);
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const LAYERS: readonly OverlayLayer[] = ["fingerprint", "emergency", "forced", "osd", "ticker", "rating", "sprite"];
const PRESETS = ["top-left", "top-center", "top-right", "middle-left", "center", "middle-right", "bottom-left", "bottom-center", "bottom-right"];

/** Parses an ISO-8601 UTC timestamp of §S1 (0–9 fractional digits); NaN when invalid. */
export function parseUtc(s: string): number {
  if (!UTC_RE.test(s)) return NaN;
  const frac = /\.([0-9]+)Z$/.exec(s);
  const base = Date.parse(s.replace(/\.[0-9]+Z$/, "Z"));
  if (!Number.isFinite(base)) return NaN;
  return base + (frac ? Math.floor(Number(`0.${frac[1]}`) * 1000) : 0);
}

/** Minutes after midnight of an HH:MM local time. */
const localMinutes = (s: string): number => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

class Checker {
  readonly errors: string[] = [];
  fail(path: string, msg: string): void {
    if (this.errors.length < 20) this.errors.push(`${path || "/"} ${msg}`);
  }
  object(v: unknown, path: string, allowed: readonly string[] | null, required: readonly string[] = []): Record<string, unknown> | null {
    if (!isPlainObject(v)) {
      this.fail(path, "must be an object");
      return null;
    }
    if (allowed) for (const k of Object.keys(v)) if (!allowed.includes(k)) this.fail(`${path}/${k}`, "is not allowed");
    for (const k of required) if (v[k] === undefined) this.fail(`${path}/${k}`, "is required");
    return v;
  }
  string(v: unknown, path: string, o: { min?: number; max?: number; re?: RegExp; enum?: readonly string[] } = {}): v is string {
    if (typeof v !== "string") {
      this.fail(path, "must be a string");
      return false;
    }
    const n = codePointLength(v);
    if (o.min !== undefined && n < o.min) this.fail(path, `must have at least ${o.min} characters`);
    if (o.max !== undefined && n > o.max) this.fail(path, `must have at most ${o.max} characters`);
    if (o.re && !o.re.test(v)) this.fail(path, `does not match ${o.re.source}`);
    if (o.enum && !o.enum.includes(v)) this.fail(path, `must be one of ${o.enum.join(", ")}`);
    return true;
  }
  integer(v: unknown, path: string, o: { min?: number; max?: number; multipleOf?: number } = {}): v is number {
    if (typeof v !== "number" || !Number.isInteger(v)) {
      this.fail(path, "must be an integer");
      return false;
    }
    if (o.min !== undefined && v < o.min) this.fail(path, `must be ≥ ${o.min}`);
    if (o.max !== undefined && v > o.max) this.fail(path, `must be ≤ ${o.max}`);
    if (o.multipleOf !== undefined && v % o.multipleOf !== 0) this.fail(path, `must be a multiple of ${o.multipleOf}`);
    return true;
  }
  number(v: unknown, path: string, o: { min?: number; max?: number; exMin?: number; exMax?: number } = {}): v is number {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      this.fail(path, "must be a number");
      return false;
    }
    if (o.min !== undefined && v < o.min) this.fail(path, `must be ≥ ${o.min}`);
    if (o.max !== undefined && v > o.max) this.fail(path, `must be ≤ ${o.max}`);
    if (o.exMin !== undefined && v <= o.exMin) this.fail(path, `must be > ${o.exMin}`);
    if (o.exMax !== undefined && v >= o.exMax) this.fail(path, `must be < ${o.exMax}`);
    return true;
  }
  boolean(v: unknown, path: string): v is boolean {
    if (typeof v !== "boolean") {
      this.fail(path, "must be a boolean");
      return false;
    }
    return true;
  }
  length(v: unknown, path: string): void {
    if (typeof v === "number") {
      if (!Number.isFinite(v) || v < 0) this.fail(path, "must be a length ≥ 0");
    } else if (typeof v !== "string" || !LENGTH_RE.test(v)) this.fail(path, "must be a length (number, px, %, vh or vw)");
  }
  color(v: unknown, path: string): void {
    this.string(v, path, { re: COLOR_RE });
  }
  array(v: unknown, path: string, o: { min?: number; max?: number; unique?: boolean } = {}): v is unknown[] {
    if (!Array.isArray(v)) {
      this.fail(path, "must be an array");
      return false;
    }
    if (o.min !== undefined && v.length < o.min) this.fail(path, `must have at least ${o.min} items`);
    if (o.max !== undefined && v.length > o.max) this.fail(path, `must have at most ${o.max} items`);
    if (o.unique && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) this.fail(path, "must have unique items");
    return true;
  }
  nullable<T>(v: unknown, path: string, fn: (v: unknown, path: string) => T): void {
    if (v !== null) fn(v, path);
  }
}

/** Common `Target` (schemas/common.schema.json). */
export function checkTarget(c: Checker, v: unknown, path: string): void {
  const t = c.object(v, path, ["all", "devices", "users", "subscribers", "households", "groups", "channels", "contents", "regions", "platforms", "percent"]);
  if (!t) return;
  if (t.all !== undefined) c.boolean(t.all, `${path}/all`);
  for (const k of ["devices", "users", "subscribers", "households", "groups", "channels", "contents"]) {
    if (t[k] === undefined) continue;
    if (c.array(t[k], `${path}/${k}`)) (t[k] as unknown[]).forEach((x, i) => c.string(x, `${path}/${k}/${i}`, { min: 1 }));
  }
  if (t.regions !== undefined && c.array(t.regions, `${path}/regions`)) (t.regions as unknown[]).forEach((x, i) => c.string(x, `${path}/regions/${i}`, { re: REGION_RE }));
  if (t.platforms !== undefined && c.array(t.platforms, `${path}/platforms`)) (t.platforms as unknown[]).forEach((x, i) => c.string(x, `${path}/platforms/${i}`, { enum: [...PLATFORMS] }));
  if (t.percent !== undefined) c.integer(t.percent, `${path}/percent`, { min: 0, max: 100 });
}

/** Normalised Target with the schema defaults. */
export function normaliseTarget(v: unknown): OverlayTarget {
  const t = isPlainObject(v) ? v : {};
  const list = (k: string): string[] => (Array.isArray(t[k]) ? (t[k] as unknown[]).filter((x): x is string => typeof x === "string") : []);
  return {
    all: t.all === true,
    devices: list("devices"),
    users: list("users"),
    subscribers: list("subscribers"),
    households: list("households"),
    groups: list("groups"),
    channels: list("channels"),
    contents: list("contents"),
    regions: list("regions"),
    platforms: list("platforms"),
    percent: typeof t.percent === "number" ? t.percent : 100,
  };
}

/** The structural checks of overlay-command.schema.json (§S7.3) and its allOf rules (§S7.4 rules 1–5). */
function checkStructure(c: Checker, cmd: Record<string, unknown>): void {
  c.object(cmd, "", ["id", "kind", "scope", "visibility", "target", "timing", "content", "style", "layout", "motion", "behavior", "compliance", "meta", "sig"], ["id", "kind", "content"]);
  if (cmd.id !== undefined) c.string(cmd.id, "/id", { re: ID_RE });
  if (cmd.kind !== undefined) c.string(cmd.kind, "/kind", { enum: OVERLAY_KINDS });
  if (cmd.scope !== undefined) c.string(cmd.scope, "/scope", { enum: ["content", "global"] });
  if (cmd.visibility !== undefined) c.string(cmd.visibility, "/visibility", { enum: ["overt", "covert"] });
  if (cmd.target !== undefined) checkTarget(c, cmd.target, "/target");
  if (cmd.sig !== undefined) c.string(cmd.sig, "/sig", { re: JWS_RE });

  if (cmd.timing !== undefined) {
    const t = c.object(cmd.timing, "/timing", ["start", "durationMs", "repeat", "window", "notBefore", "expiresAt", "reshowOnSeek"]);
    if (t) {
      if (t.start !== undefined) c.string(t.start, "/timing/start", { re: START_RE });
      if (t.durationMs !== undefined) c.integer(t.durationMs, "/timing/durationMs", { min: 0 });
      if (t.repeat !== undefined) c.nullable(t.repeat, "/timing/repeat", (v, p) => {
        const r = c.object(v, p, ["count", "intervalMs", "jitterMs"], ["count", "intervalMs"]);
        if (!r) return;
        if (r.count !== undefined) c.integer(r.count, `${p}/count`, { min: 1 });
        if (r.intervalMs !== undefined) c.integer(r.intervalMs, `${p}/intervalMs`, { min: 1 });
        if (r.jitterMs !== undefined) c.integer(r.jitterMs, `${p}/jitterMs`, { min: 0 });
      });
      if (t.window !== undefined) c.nullable(t.window, "/timing/window", (v, p) => {
        const w = c.object(v, p, ["from", "to", "tz", "days"], ["from", "to"]);
        if (!w) return;
        if (w.from !== undefined) c.string(w.from, `${p}/from`, { re: LOCAL_TIME_RE });
        if (w.to !== undefined) c.string(w.to, `${p}/to`, { re: LOCAL_TIME_RE });
        if (w.tz !== undefined) c.string(w.tz, `${p}/tz`, { re: TZ_RE });
        if (w.days !== undefined && c.array(w.days, `${p}/days`, { min: 1, unique: true })) (w.days as unknown[]).forEach((d, i) => c.string(d, `${p}/days/${i}`, { enum: WEEKDAYS }));
      });
      for (const k of ["notBefore", "expiresAt"]) if (t[k] !== undefined) c.nullable(t[k], `/timing/${k}`, (v, p) => c.string(v, p, { re: UTC_RE }));
      if (t.reshowOnSeek !== undefined) c.boolean(t.reshowOnSeek, "/timing/reshowOnSeek");
    }
  }

  const content = cmd.content === undefined ? null : c.object(cmd.content, "/content", ["text", "lang", "dir", "spans", "image", "sprite", "qr", "countdown", "ackLabel", "covertPoints"]);
  if (content) {
    if (content.text !== undefined) c.nullable(content.text, "/content/text", (v, p) => c.string(v, p, { min: 1, max: 512 }));
    if (content.lang !== undefined) c.string(content.lang, "/content/lang", { re: LANG_RE });
    if (content.dir !== undefined) c.string(content.dir, "/content/dir", { enum: ["auto", "ltr", "rtl"] });
    if (content.spans !== undefined) c.nullable(content.spans, "/content/spans", (v, p) => {
      if (!c.array(v, p, { min: 1 })) return;
      (v as unknown[]).forEach((s, i) => {
        const sp = c.object(s, `${p}/${i}`, ["text", "color", "weight", "italic"], ["text"]);
        if (!sp) return;
        if (sp.text !== undefined) c.string(sp.text, `${p}/${i}/text`, { min: 1, max: 512 });
        if (sp.color !== undefined) c.color(sp.color, `${p}/${i}/color`);
        if (sp.weight !== undefined) c.integer(sp.weight, `${p}/${i}/weight`, { min: 100, max: 900, multipleOf: 100 });
        if (sp.italic !== undefined) c.boolean(sp.italic, `${p}/${i}/italic`);
      });
      if (typeof content.text !== "string") c.fail("/content/text", "is required with spans");
    });
    if (content.image !== undefined) c.nullable(content.image, "/content/image", (v, p) => {
      const im = c.object(v, p, ["url", "width", "height", "fit"], ["url"]);
      if (!im) return;
      if (im.url !== undefined) c.string(im.url, `${p}/url`, { re: ASSET_RE });
      for (const k of ["width", "height"]) if (im[k] !== undefined) c.nullable(im[k], `${p}/${k}`, (x, q) => c.length(x, q));
      if (im.fit !== undefined) c.string(im.fit, `${p}/fit`, { enum: ["contain", "cover", "fill"] });
    });
    if (content.sprite !== undefined) c.nullable(content.sprite, "/content/sprite", (v, p) => {
      const sp = c.object(v, p, ["url", "frameWidth", "frameHeight", "frames", "columns", "fps", "loop"], ["url", "frameWidth", "frameHeight", "frames", "columns", "fps"]);
      if (!sp) return;
      if (sp.url !== undefined) c.string(sp.url, `${p}/url`, { re: ASSET_RE });
      for (const k of ["frameWidth", "frameHeight"]) if (sp[k] !== undefined) c.integer(sp[k], `${p}/${k}`, { min: 1, max: 4096 });
      for (const k of ["frames", "columns"]) if (sp[k] !== undefined) c.integer(sp[k], `${p}/${k}`, { min: 1 });
      if (sp.fps !== undefined) c.number(sp.fps, `${p}/fps`, { exMin: 0, max: 60 });
      if (sp.loop !== undefined) c.boolean(sp.loop, `${p}/loop`);
    });
    if (content.qr !== undefined) c.nullable(content.qr, "/content/qr", (v, p) => {
      const q = c.object(v, p, ["data", "ecc", "size", "quietZone", "colors"], ["data"]);
      if (!q) return;
      if (q.data !== undefined) c.string(q.data, `${p}/data`, { min: 1 });
      if (q.ecc !== undefined) c.string(q.ecc, `${p}/ecc`, { enum: ["l", "m", "q", "h"] });
      if (q.size !== undefined) c.length(q.size, `${p}/size`);
      if (q.quietZone !== undefined) c.integer(q.quietZone, `${p}/quietZone`, { min: 2, max: 10 });
      if (q.colors !== undefined) c.nullable(q.colors, `${p}/colors`, (x, r) => {
        const col = c.object(x, r, ["dark", "light"]);
        if (col?.dark !== undefined) c.color(col.dark, `${r}/dark`);
        if (col?.light !== undefined) c.color(col.light, `${r}/light`);
      });
    });
    if (content.countdown !== undefined) c.nullable(content.countdown, "/content/countdown", (v, p) => {
      const cd = c.object(v, p, ["to", "format"], ["to"]);
      if (cd?.to !== undefined) c.string(cd.to, `${p}/to`, { re: UTC_RE });
      if (cd?.format !== undefined) c.string(cd.format, `${p}/format`, { enum: ["auto", "hours", "minutes", "seconds"] });
    });
    if (content.ackLabel !== undefined) c.nullable(content.ackLabel, "/content/ackLabel", (v, p) => c.string(v, p, { min: 1, max: 64 }));
    if (content.covertPoints !== undefined) c.nullable(content.covertPoints, "/content/covertPoints", (v, p) => {
      if (!c.array(v, p, { min: 1, max: 1024 })) return;
      (v as unknown[]).forEach((pt, i) => {
        const o = c.object(pt, `${p}/${i}`, ["x", "y", "bit"], ["x", "y", "bit"]);
        if (!o) return;
        if (o.x !== undefined) c.number(o.x, `${p}/${i}/x`, { min: 0, max: 1 });
        if (o.y !== undefined) c.number(o.y, `${p}/${i}/y`, { min: 0, max: 1 });
        if (o.bit !== undefined && (o.bit !== 0 && o.bit !== 1)) c.fail(`${p}/${i}/bit`, "must be 0 or 1");
      });
    });
  }

  if (cmd.style !== undefined) {
    const s = c.object(cmd.style, "/style", ["font", "color", "opacity", "background", "outline", "shadow", "blink", "colorCycle", "rotationDeg"]);
    if (s) {
      if (s.font !== undefined) {
        const f = c.object(s.font, "/style/font", ["family", "size", "weight", "italic", "letterSpacing"]);
        if (f?.family !== undefined) c.string(f.family, "/style/font/family", { min: 1 });
        if (f?.size !== undefined) c.length(f.size, "/style/font/size");
        if (f?.weight !== undefined) c.integer(f.weight, "/style/font/weight", { min: 100, max: 900, multipleOf: 100 });
        if (f?.italic !== undefined) c.boolean(f.italic, "/style/font/italic");
        if (f?.letterSpacing !== undefined) c.number(f.letterSpacing, "/style/font/letterSpacing", { min: 0 });
      }
      if (s.color !== undefined) c.color(s.color, "/style/color");
      if (s.opacity !== undefined) c.number(s.opacity, "/style/opacity", { min: 0, max: 1 });
      if (s.background !== undefined) {
        const b = c.object(s.background, "/style/background", ["color", "opacity", "padding", "radius", "fullWidth"]);
        if (b?.color !== undefined) c.color(b.color, "/style/background/color");
        if (b?.opacity !== undefined) c.number(b.opacity, "/style/background/opacity", { min: 0, max: 1 });
        if (b?.padding !== undefined) c.length(b.padding, "/style/background/padding");
        if (b?.radius !== undefined) c.number(b.radius, "/style/background/radius", { min: 0 });
        if (b?.fullWidth !== undefined) c.boolean(b.fullWidth, "/style/background/fullWidth");
      }
      if (s.outline !== undefined) c.nullable(s.outline, "/style/outline", (v, p) => {
        const o = c.object(v, p, ["color", "width"], ["color", "width"]);
        if (o?.color !== undefined) c.color(o.color, `${p}/color`);
        if (o?.width !== undefined) c.number(o.width, `${p}/width`, { exMin: 0 });
      });
      if (s.shadow !== undefined) c.nullable(s.shadow, "/style/shadow", (v, p) => {
        const o = c.object(v, p, ["color", "blur", "dx", "dy"], ["color"]);
        if (o?.color !== undefined) c.color(o.color, `${p}/color`);
        if (o?.blur !== undefined) c.number(o.blur, `${p}/blur`, { min: 0 });
        if (o?.dx !== undefined) c.number(o.dx, `${p}/dx`);
        if (o?.dy !== undefined) c.number(o.dy, `${p}/dy`);
      });
      if (s.blink !== undefined) c.nullable(s.blink, "/style/blink", (v, p) => {
        const o = c.object(v, p, ["periodMs", "duty"], ["periodMs"]);
        if (o?.periodMs !== undefined) c.integer(o.periodMs, `${p}/periodMs`, { min: 1 });
        if (o?.duty !== undefined) c.number(o.duty, `${p}/duty`, { exMin: 0, exMax: 1 });
      });
      if (s.colorCycle !== undefined) c.nullable(s.colorCycle, "/style/colorCycle", (v, p) => {
        const o = c.object(v, p, ["palette", "intervalMs"], ["palette", "intervalMs"]);
        if (o?.palette !== undefined && c.array(o.palette, `${p}/palette`, { min: 2 })) (o.palette as unknown[]).forEach((x, i) => c.color(x, `${p}/palette/${i}`));
        if (o?.intervalMs !== undefined) c.integer(o.intervalMs, `${p}/intervalMs`, { min: 1 });
      });
      if (s.rotationDeg !== undefined) c.number(s.rotationDeg, "/style/rotationDeg", { min: -180, max: 180 });
    }
  }

  if (cmd.layout !== undefined) {
    const l = c.object(cmd.layout, "/layout", ["anchor", "mode", "position", "align", "valign", "preset", "hopIntervalMs", "grid", "safeArea", "region", "avoid", "maxWidth"]);
    if (l) {
      if (l.anchor !== undefined) c.string(l.anchor, "/layout/anchor", { enum: ["video", "screen"] });
      if (l.mode !== undefined) c.string(l.mode, "/layout/mode", { enum: ["fixed", "preset", "random", "random-hop", "grid"] });
      if (l.position !== undefined) {
        const p = c.object(l.position, "/layout/position", ["x", "y"], ["x", "y"]);
        if (p?.x !== undefined) c.length(p.x, "/layout/position/x");
        if (p?.y !== undefined) c.length(p.y, "/layout/position/y");
      }
      if (l.align !== undefined) c.string(l.align, "/layout/align", { enum: ["start", "center", "end"] });
      if (l.valign !== undefined) c.string(l.valign, "/layout/valign", { enum: ["top", "middle", "bottom"] });
      if (l.preset !== undefined) c.nullable(l.preset, "/layout/preset", (v, p) => c.string(v, p, { enum: PRESETS }));
      if (l.hopIntervalMs !== undefined) c.integer(l.hopIntervalMs, "/layout/hopIntervalMs", { min: 0 });
      if (l.grid !== undefined) c.nullable(l.grid, "/layout/grid", (v, p) => {
        const g = c.object(v, p, ["cols", "rows"], ["cols", "rows"]);
        if (g?.cols !== undefined) c.integer(g.cols, `${p}/cols`, { min: 1, max: 64 });
        if (g?.rows !== undefined) c.integer(g.rows, `${p}/rows`, { min: 1, max: 64 });
      });
      if (l.safeArea !== undefined) c.string(l.safeArea, "/layout/safeArea", { enum: ["graphics", "action", "full"] });
      if (l.region !== undefined) c.nullable(l.region, "/layout/region", (v, p) => {
        const r = c.object(v, p, ["x", "y", "w", "h"], ["x", "y", "w", "h"]);
        for (const k of ["x", "y", "w", "h"]) if (r?.[k] !== undefined) c.length(r[k], `${p}/${k}`);
      });
      if (l.avoid !== undefined && c.array(l.avoid, "/layout/avoid", { unique: true })) (l.avoid as unknown[]).forEach((a, i) => c.string(a, `/layout/avoid/${i}`, { enum: ["captions", "controls", "overlays"] }));
      if (l.maxWidth !== undefined) c.length(l.maxWidth, "/layout/maxWidth");
      if (l.mode === "preset" && typeof l.preset !== "string") c.fail("/layout/preset", "is required by mode preset");
      if (l.mode === "grid" && !isPlainObject(l.grid)) c.fail("/layout/grid", "is required by mode grid");
      if (l.mode === "random-hop" && !(typeof l.hopIntervalMs === "number" && l.hopIntervalMs >= 1)) c.fail("/layout/hopIntervalMs", "must be ≥ 1 for mode random-hop");
    }
  }

  if (cmd.motion !== undefined) {
    const m = c.object(cmd.motion, "/motion", ["type", "direction", "speedPxPerSec", "loops", "gapPx", "fadeMs"]);
    if (m) {
      if (m.type !== undefined) c.string(m.type, "/motion/type", { enum: ["none", "scroll", "marquee", "bounce", "fade", "slide-in"] });
      if (m.direction !== undefined) c.string(m.direction, "/motion/direction", { enum: ["rtl", "ltr", "up", "down"] });
      if (m.speedPxPerSec !== undefined) c.number(m.speedPxPerSec, "/motion/speedPxPerSec", { exMin: 0 });
      if (m.loops !== undefined) c.integer(m.loops, "/motion/loops", { min: 0 });
      if (m.gapPx !== undefined) c.number(m.gapPx, "/motion/gapPx", { min: 0 });
      if (m.fadeMs !== undefined) c.integer(m.fadeMs, "/motion/fadeMs", { min: 0 });
    }
  }

  if (cmd.behavior !== undefined) {
    const b = c.object(cmd.behavior, "/behavior", ["layer", "priority", "preempt", "dismissible", "requireAck", "modal", "persistAcrossContent", "persistAcrossUi", "showDuringAds", "showInPip", "pausePlayback", "muteAudio"]);
    if (b) {
      if (b.layer !== undefined) c.string(b.layer, "/behavior/layer", { enum: LAYERS });
      if (b.priority !== undefined) c.integer(b.priority, "/behavior/priority", { min: 0, max: 100 });
      if (b.modal !== undefined) c.string(b.modal, "/behavior/modal", { enum: ["player", "app"] });
      for (const k of ["preempt", "dismissible", "requireAck", "persistAcrossContent", "persistAcrossUi", "showDuringAds", "showInPip", "pausePlayback", "muteAudio"]) {
        if (b[k] !== undefined) c.boolean(b[k], `/behavior/${k}`);
      }
    }
  }

  if (cmd.compliance !== undefined) {
    const o = c.object(cmd.compliance, "/compliance", ["profile", "proof", "tamperAction"]);
    if (o?.profile !== undefined) c.string(o.profile, "/compliance/profile", { re: PROFILE_RE });
    if (o?.proof !== undefined) c.boolean(o.proof, "/compliance/proof");
    if (o?.tamperAction !== undefined) c.string(o.tamperAction, "/compliance/tamperAction", { enum: ["log", "pause", "stop", "blackout"] });
  }

  if (cmd.meta !== undefined) {
    const o = c.object(cmd.meta, "/meta", null);
    if (o) {
      for (const [k, v] of Object.entries(o)) {
        if (k === "issuer" || k === "campaignId") c.string(v, `/meta/${k}`, { min: 1 });
        else if (!(typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)))) c.fail(`/meta/${k}`, "must be a string, number or boolean");
      }
    }
  }

  // allOf rules of the root (§S7.4 rules 1–5 and the reservations of "Further rules").
  const kind = cmd.kind;
  const beh = isPlainObject(cmd.behavior) ? cmd.behavior : {};
  const lay = isPlainObject(cmd.layout) ? cmd.layout : {};
  const mot = isPlainObject(cmd.motion) ? cmd.motion : null;
  if (content) {
    const has = (k: string): boolean => content[k] !== undefined && content[k] !== null;
    const covertOnly = kind === "fingerprint" && cmd.visibility === "covert" && Array.isArray(content.covertPoints);
    if (!(typeof content.text === "string" || has("image") || has("sprite") || has("qr") || covertOnly)) c.fail("/content", "needs text, image, sprite or qr (§S7.4 rule 1)");
    if (Array.isArray(content.covertPoints) && !(kind === "fingerprint" && cmd.visibility === "covert")) c.fail("/content/covertPoints", "is allowed only on a covert fingerprint");
  }
  if (cmd.visibility === "covert" && kind !== "fingerprint") c.fail("/visibility", "covert is allowed only for kind fingerprint");
  if (kind === "fingerprint") {
    if (beh.dismissible !== undefined && beh.dismissible !== false) c.fail("/behavior/dismissible", "must be false for a fingerprint (§S7.4 rule 2)");
    if (beh.requireAck !== undefined && beh.requireAck !== false) c.fail("/behavior/requireAck", "must be false for a fingerprint (§S7.4 rule 2)");
    if (beh.layer !== undefined && beh.layer !== "fingerprint") c.fail("/behavior/layer", "must be fingerprint for a fingerprint (§S7.4 rule 2)");
  }
  if (kind === "forced-message" && beh.requireAck !== undefined && beh.requireAck !== true) c.fail("/behavior/requireAck", "must be true for a forced message (§S7.4 rule 3)");
  if (kind === "emergency") {
    if (typeof beh.priority === "number" && beh.priority < 95) c.fail("/behavior/priority", "must be ≥ 95 for an emergency (§S7.4 rule 4)");
    if (beh.layer !== undefined && beh.layer !== "emergency") c.fail("/behavior/layer", "must be emergency for an emergency (§S7.4 rule 4)");
    if (beh.persistAcrossUi !== undefined && beh.persistAcrossUi !== true) c.fail("/behavior/persistAcrossUi", "must be true for an emergency (§S7.4 rule 4)");
  }
  if ((beh.layer === "fingerprint" && kind !== "fingerprint") || (beh.layer === "emergency" && kind !== "emergency")) c.fail("/behavior/layer", `the ${String(beh.layer)} layer is reserved for its own kind`);
  if (kind === "ticker" && !(mot && mot.type === "scroll")) c.fail("/motion/type", "must be scroll for a ticker (§S7.4 rule 5)");
  if (kind === "marquee") {
    if (!(mot && (mot.type === "marquee" || mot.type === "bounce"))) c.fail("/motion/type", "must be marquee or bounce for a marquee (§S7.4 rule 5)");
    if (lay.maxWidth === undefined) c.fail("/layout/maxWidth", "is required for a marquee (§S7.4 rule 5)");
  }
  if (kind === "countdown" && !(content && isPlainObject(content.countdown) && typeof content.text === "string")) c.fail("/content/countdown", "a countdown needs content.countdown and content.text");
}

/** Raises a flash period to 1000/maxFlashHz (§S7.4 rule 6). */
function clampFlash(periodMs: number, maxHz: number): number {
  return Math.max(periodMs, Math.ceil(1000 / maxHz));
}

function str<T extends string>(v: unknown, fallback: T): T {
  return (typeof v === "string" ? v : fallback) as T;
}

/** Style with overlays.defaults applied; flash rates clamped (§S7.4 rule 6). */
export function resolveStyle(style: unknown, overlaysConfig: Record<string, unknown>, warnings: OverlayWarning[] | null, id: string): ResolvedStyle {
  const d = isPlainObject(overlaysConfig.defaults) ? overlaysConfig.defaults : {};
  const df = isPlainObject(d.font) ? d.font : {};
  const db = isPlainObject(d.background) ? d.background : {};
  const s = isPlainObject(style) ? style : {};
  const f = isPlainObject(s.font) ? s.font : {};
  const b = isPlainObject(s.background) ? s.background : {};
  const ss = isPlainObject(overlaysConfig.seizureSafety) ? overlaysConfig.seizureSafety : {};
  const maxHz = Math.min(3, typeof ss.maxFlashHz === "number" && ss.maxFlashHz > 0 ? ss.maxFlashHz : 2);
  const out: ResolvedStyle = {
    font: {
      family: str(f.family, str(df.family, "system-ui, 'Noto Sans', sans-serif")),
      size: (f.size as Length | undefined) ?? (df.size as Length | undefined) ?? "3.2%",
      weight: typeof f.weight === "number" ? f.weight : typeof df.weight === "number" ? df.weight : 600,
      italic: f.italic === true,
      letterSpacing: typeof f.letterSpacing === "number" ? f.letterSpacing : 0,
    },
    color: str(s.color, str(d.color, "#FFFFFF")),
    opacity: typeof s.opacity === "number" ? s.opacity : typeof d.opacity === "number" ? d.opacity : 0.9,
    background: {
      color: str(b.color, str(db.color, "#000000")),
      opacity: typeof b.opacity === "number" ? b.opacity : typeof db.opacity === "number" ? db.opacity : 0.35,
      padding: (b.padding as Length | undefined) ?? (db.padding as Length | undefined) ?? "0.4%",
      radius: (b.radius as Length | undefined) ?? (db.radius as Length | undefined) ?? 4,
      fullWidth: b.fullWidth === true,
    },
    outline: isPlainObject(s.outline) ? { color: String(s.outline.color), width: Number(s.outline.width) } : null,
    shadow: isPlainObject(s.shadow)
      ? { color: String(s.shadow.color), blur: typeof s.shadow.blur === "number" ? s.shadow.blur : 0, dx: typeof s.shadow.dx === "number" ? s.shadow.dx : 0, dy: typeof s.shadow.dy === "number" ? s.shadow.dy : 0 }
      : null,
    blink: null,
    colorCycle: null,
    rotationDeg: typeof s.rotationDeg === "number" ? s.rotationDeg : 0,
  };
  if (isPlainObject(s.blink) && typeof s.blink.periodMs === "number") {
    const period = clampFlash(s.blink.periodMs, maxHz);
    if (period !== s.blink.periodMs) warnings?.push({ code: 6007, message: `overlay ${id}: blink of ${s.blink.periodMs} ms exceeds ${maxHz} Hz; clamped to ${period} ms (§S7.4 rule 6)`, reason: "blink" });
    out.blink = { periodMs: period, duty: typeof s.blink.duty === "number" ? s.blink.duty : 0.5 };
  }
  if (isPlainObject(s.colorCycle) && typeof s.colorCycle.intervalMs === "number" && Array.isArray(s.colorCycle.palette)) {
    const iv = clampFlash(s.colorCycle.intervalMs, maxHz);
    if (iv !== s.colorCycle.intervalMs) warnings?.push({ code: 6007, message: `overlay ${id}: colour cycle of ${s.colorCycle.intervalMs} ms exceeds ${maxHz} Hz; clamped to ${iv} ms (§S7.4 rule 6)`, reason: "color-cycle" });
    out.colorCycle = { palette: s.colorCycle.palette.filter((x): x is string => typeof x === "string"), intervalMs: iv };
  }
  return out;
}

/** Parses timing.start (§S7.7 rule 3). */
export function parseStart(s: unknown): OverlayStart {
  if (typeof s !== "string" || s === "now") return { kind: "now" };
  if (s.startsWith("utc:")) return { kind: "utc", ms: parseUtc(s.slice(4)) };
  if (s.startsWith("pts:")) return { kind: "pts", sec: Number(s.slice(4)) };
  return { kind: "event", name: s.slice(6) as Extract<OverlayStart, { kind: "event" }>["name"] };
}

/** True when `tz` names a time zone the platform knows. */
function knownTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates and normalises an overlay command. `cmd` is not modified.
 */
export function validateOverlay(input: unknown, ctx: OverlayValidationContext): OverlayValidation {
  if (!isPlainObject(input)) return { ok: false, level: "schema", code: 6004, reason: "schema", message: "overlay command must be an object" };
  const c = new Checker();
  checkStructure(c, input);
  if (c.errors.length) return { ok: false, level: "schema", code: 6004, reason: "schema", message: `overlay command invalid: ${c.errors.join("; ")}` };
  const cmd = input as JsonObject;
  const id = cmd.id as string;
  const kind = cmd.kind as OverlayKind;
  const warnings: OverlayWarning[] = [];
  const timing = isPlainObject(cmd.timing) ? cmd.timing : {};
  const content = cmd.content as Record<string, unknown>;
  const layout = isPlainObject(cmd.layout) ? cmd.layout : {};
  const motion = isPlainObject(cmd.motion) ? cmd.motion : {};
  const beh = isPlainObject(cmd.behavior) ? cmd.behavior : {};
  const compliance = isPlainObject(cmd.compliance) ? cmd.compliance : {};
  const ov = ctx.overlaysConfig;
  const defaults = isPlainObject(ov.defaults) ? ov.defaults : {};
  const ticker = isPlainObject(ov.ticker) ? ov.ticker : {};

  // Runtime rules (6004, level rule).
  const repeat = isPlainObject(timing.repeat) ? timing.repeat : null;
  if (repeat && typeof repeat.jitterMs === "number" && repeat.jitterMs > (repeat.intervalMs as number)) {
    return { ok: false, level: "rule", code: 6004, reason: "jitter-exceeds-interval", message: `overlay ${id}: repeat.jitterMs ${repeat.jitterMs} exceeds intervalMs ${String(repeat.intervalMs)} (§S7.4)` };
  }
  if (Array.isArray(content.spans)) {
    const total = (content.spans as Array<Record<string, unknown>>).reduce((n, s) => n + codePointLength(String(s.text)), 0);
    if (total > 512) return { ok: false, level: "rule", code: 6004, reason: "text-too-long", message: `overlay ${id}: the span texts have ${total} characters together, more than 512 (§S7.4 rule 7)` };
  }
  const window = isPlainObject(timing.window) ? timing.window : null;
  if (window && typeof window.tz === "string" && !knownTimeZone(window.tz)) {
    return { ok: false, level: "rule", code: 6004, reason: "unknown-time-zone", message: `overlay ${id}: unknown time zone ${window.tz}` };
  }

  const scope: OverlayScope = cmd.scope === "content" || cmd.scope === "global" ? cmd.scope : ctx.defaultScope;
  const layer: OverlayLayer = typeof beh.layer === "string" ? (beh.layer as OverlayLayer) : layerOfKind(kind);
  const priority = typeof beh.priority === "number" ? beh.priority : kind === "emergency" ? 95 : 50;
  const win: OverlayWindow | null = window
    ? {
        from: localMinutes(String(window.from)),
        to: localMinutes(String(window.to)),
        tz: typeof window.tz === "string" ? window.tz : null,
        days: (Array.isArray(window.days) ? (window.days as string[]) : [...WEEKDAYS]).map((d) => WEEKDAYS.indexOf(d as (typeof WEEKDAYS)[number])),
      }
    : null;
  const qr = isPlainObject(content.qr) ? content.qr : null;
  const image = isPlainObject(content.image) ? content.image : null;
  const sprite = isPlainObject(content.sprite) ? content.sprite : null;
  const countdown = isPlainObject(content.countdown) ? content.countdown : null;
  const proofAlways = kind === "fingerprint" || kind === "emergency" || kind === "forced-message";
  const raw = deepClone(cmd);
  delete raw.sig;
  const overlay: NormalisedOverlay = {
    id,
    kind,
    scope,
    visibility: cmd.visibility === "covert" ? "covert" : "overt",
    target: cmd.target !== undefined ? normaliseTarget(cmd.target) : null,
    timing: {
      start: parseStart(timing.start),
      durationMs: typeof timing.durationMs === "number" ? timing.durationMs : 0,
      repeat: repeat ? { count: repeat.count as number, intervalMs: repeat.intervalMs as number, jitterMs: typeof repeat.jitterMs === "number" ? repeat.jitterMs : 0 } : null,
      window: win,
      notBefore: typeof timing.notBefore === "string" ? parseUtc(timing.notBefore) : null,
      expiresAt: typeof timing.expiresAt === "string" ? parseUtc(timing.expiresAt) : null,
      reshowOnSeek: timing.reshowOnSeek === true,
    },
    content: {
      text: typeof content.text === "string" ? content.text : null,
      lang: typeof content.lang === "string" ? content.lang : null,
      dir: content.dir === "ltr" || content.dir === "rtl" ? content.dir : "auto",
      spans: Array.isArray(content.spans) ? (deepClone(content.spans) as unknown as NormalisedOverlay["content"]["spans"]) : null,
      image: image ? { url: String(image.url), width: (image.width as Length | null | undefined) ?? null, height: (image.height as Length | null | undefined) ?? null, fit: str(image.fit, "contain") } : null,
      sprite: sprite
        ? {
            url: String(sprite.url), frameWidth: sprite.frameWidth as number, frameHeight: sprite.frameHeight as number, frames: sprite.frames as number,
            columns: sprite.columns as number, fps: sprite.fps as number, loop: sprite.loop !== false,
          }
        : null,
      qr: qr
        ? {
            data: String(qr.data), ecc: str(qr.ecc, "m"), size: (qr.size as Length | undefined) ?? "10%", quietZone: typeof qr.quietZone === "number" ? qr.quietZone : 4,
            colors: { dark: isPlainObject(qr.colors) ? str(qr.colors.dark, "#000000") : "#000000", light: isPlainObject(qr.colors) ? str(qr.colors.light, "#FFFFFF") : "#FFFFFF" },
          }
        : null,
      countdown: countdown ? { to: parseUtc(String(countdown.to)), format: str(countdown.format, "auto") } : null,
      ackLabel: typeof content.ackLabel === "string" ? content.ackLabel : null,
      covertPoints: Array.isArray(content.covertPoints) ? (deepClone(content.covertPoints) as Array<{ x: number; y: number; bit: number }>) : null,
    },
    style: resolveStyle(cmd.style, ov, warnings, id),
    styleAsReceived: isPlainObject(cmd.style) ? (deepClone(cmd.style) as JsonObject) : {},
    layout: {
      anchor: layout.anchor === "screen" ? "screen" : "video",
      mode: str(layout.mode, "fixed"),
      position: isPlainObject(layout.position) ? { x: layout.position.x as Length, y: layout.position.y as Length } : { x: "50%", y: "50%" },
      align: str(layout.align, "center"),
      valign: str(layout.valign, "middle"),
      preset: typeof layout.preset === "string" ? (layout.preset as NormalisedOverlay["layout"]["preset"]) : null,
      hopIntervalMs: typeof layout.hopIntervalMs === "number" ? layout.hopIntervalMs : 0,
      grid: isPlainObject(layout.grid) ? { cols: layout.grid.cols as number, rows: layout.grid.rows as number } : null,
      safeArea: str(layout.safeArea, str(defaults.safeArea, "graphics")),
      region: isPlainObject(layout.region) ? { x: layout.region.x as Length, y: layout.region.y as Length, w: layout.region.w as Length, h: layout.region.h as Length } : null,
      avoid: Array.isArray(layout.avoid) ? (layout.avoid as NormalisedOverlay["layout"]["avoid"]) : ["captions", "controls"],
      maxWidth: (layout.maxWidth as Length | undefined) ?? null,
    },
    motion: {
      type: str(motion.type, "none"),
      direction: str(motion.direction, "rtl"),
      speedPxPerSec: typeof motion.speedPxPerSec === "number" ? motion.speedPxPerSec : typeof ticker.speedPxPerSec === "number" ? ticker.speedPxPerSec : 120,
      loops: typeof motion.loops === "number" ? motion.loops : kind === "ticker" ? (typeof ticker.loops === "number" ? ticker.loops : 3) : 0,
      gapPx: typeof motion.gapPx === "number" ? motion.gapPx : 96,
      fadeMs: typeof motion.fadeMs === "number" ? motion.fadeMs : 250,
    },
    behavior: {
      layer,
      priority,
      preempt: beh.preempt === true,
      dismissible: kind === "fingerprint" ? false : beh.dismissible === true,
      requireAck: kind === "forced-message" ? true : kind === "fingerprint" ? false : beh.requireAck === true,
      modal: beh.modal === "app" ? "app" : "player",
      persistAcrossContent: typeof beh.persistAcrossContent === "boolean" ? beh.persistAcrossContent : scope === "global",
      persistAcrossUi: kind === "emergency" ? true : beh.persistAcrossUi === true,
      showDuringAds: beh.showDuringAds !== false,
      showInPip: beh.showInPip !== false,
      pausePlayback: beh.pausePlayback === true,
      muteAudio: beh.muteAudio === true,
    },
    compliance: {
      profile: typeof compliance.profile === "string" ? compliance.profile : null,
      proof: proofAlways || compliance.proof !== false,
      tamperAction: typeof compliance.tamperAction === "string" ? (compliance.tamperAction as NormalisedOverlay["compliance"]["tamperAction"]) : null,
    },
    meta: isPlainObject(cmd.meta) ? (deepClone(cmd.meta) as JsonObject) : {},
    raw,
    sig: typeof cmd.sig === "string" ? cmd.sig : null,
  };
  return { ok: true, overlay, warnings };
}

/** RFC 7396 JSON merge patch (overlay.update, OverlayApi.update). */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isPlainObject(patch)) return deepClone(patch);
  const out: Record<string, unknown> = isPlainObject(target) ? deepClone(target) : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

/** Structural check of a common Target on its own (envelope step 1). Returns the error texts. */
export function targetErrors(v: unknown, path = "/target"): string[] {
  const c = new Checker();
  checkTarget(c, v, path);
  return c.errors;
}

/** Re-exported for the command-envelope checks. */
export { Checker as JsonChecker, UTC_RE, ID_RE, JWS_RE, LANG_RE };
