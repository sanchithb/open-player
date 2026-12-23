/**
 * Overlay geometry (§S1 lengths, §S7.8 definitions, §S19.2 fixed text metrics). All coordinates are logical
 * pixels of the view, origin top-left.
 */
import { codePointLength } from "../util/encoding.js";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Size {
  width: number;
  height: number;
}
export type ScalingMode = "contain" | "cover" | "fill";
export type SafeArea = "graphics" | "action" | "full";
/** §S1 Length: number or "<n>px" (reference pixels), "<n>%", "<n>vh", "<n>vw". */
export type Length = number | string;

export const SAFE_AREA_FACTOR: Readonly<Record<SafeArea, number>> = { graphics: 0.9, action: 0.93, full: 1.0 };

/**
 * videoContentRect (§S7.8): contain → s = min(W/w, H/h), content w·s × h·s centred in the view; cover →
 * s = max(W/w, H/h), the centred content intersected with the view; fill → the view. Without a natural size
 * (before the first frame) it equals the view.
 */
export function videoContentRect(view: Size, natural: Size | null | undefined, mode: ScalingMode): Rect {
  const W = view.width;
  const H = view.height;
  if (!natural || !(natural.width > 0) || !(natural.height > 0) || mode === "fill") return { x: 0, y: 0, w: W, h: H };
  const s = mode === "contain" ? Math.min(W / natural.width, H / natural.height) : Math.max(W / natural.width, H / natural.height);
  const cw = natural.width * s;
  const ch = natural.height * s;
  const content: Rect = { x: (W - cw) / 2, y: (H - ch) / 2, w: cw, h: ch };
  return mode === "contain" ? content : intersect(content, { x: 0, y: 0, w: W, h: H }) ?? { x: 0, y: 0, w: W, h: H };
}

/** shrink(R, f) keeps the centre (§S7.8). */
export function shrink(r: Rect, area: SafeArea): Rect {
  const f = SAFE_AREA_FACTOR[area];
  return { x: r.x + (r.w * (1 - f)) / 2, y: r.y + (r.h * (1 - f)) / 2, w: r.w * f, h: r.h * f };
}

/** True when a.x < b.x + b.w, b.x < a.x + a.w, a.y < b.y + b.h and b.y < a.y + a.h (touching edges do not intersect). */
export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function intersectsAny(a: Rect, list: readonly Rect[]): boolean {
  return list.some((b) => intersects(a, b));
}

export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w);
  const btm = Math.min(a.y + a.h, b.y + b.h);
  if (r <= x || btm <= y) return null;
  return { x, y, w: r - x, h: btm - y };
}

/** §S1 pixel scale: min(W/1920, H/1080) of the view. */
export function pxScale(view: Size): number {
  return Math.min(view.width / 1920, view.height / 1080);
}

const LENGTH_RE = /^(0|[1-9][0-9]*)(\.[0-9]+)?(%|px|vh|vw)$/;

/**
 * Resolves a §S1 length to view pixels. `percentOf` is the size a "%" refers to (the reference box chosen by
 * the property), numbers and "px" are reference pixels scaled by min(W/1920, H/1080), "vh"/"vw" are
 * percentages of the view height/width.
 */
export function resolveLength(len: Length, percentOf: number, view: Size): number {
  if (typeof len === "number") return len * pxScale(view);
  const m = LENGTH_RE.exec(len);
  if (!m) throw new Error(`invalid length ${len}`);
  const v = Number(m[1]! + (m[2] ?? ""));
  switch (m[3]) {
    case "%": return (v / 100) * percentOf;
    case "px": return v * pxScale(view);
    case "vh": return (v / 100) * view.height;
    default: return (v / 100) * view.width;
  }
}

/** Fixed text metrics (§S19.2): each code point advances 0.6 × font size, a line is 1.2 × font size, no kerning or shaping. */
export const FIXED_ADVANCE = 0.6;
export const FIXED_LINE_HEIGHT = 1.2;

export interface TextBox {
  lines: string[];
  /** Width and height of the text block. */
  textWidth: number;
  textHeight: number;
  /** Text block plus padding on every side. */
  w: number;
  h: number;
}

/**
 * Lays out text with the fixed metrics: greedy wrapping at U+0020 so that each line's width ≤
 * maxTextWidth (a word longer than a line is broken between code points), then the box is the widest line
 * plus 2·padding by the line count × line height plus 2·padding. Text without spaces that fits is one line.
 */
export function fixedTextBox(text: string, fontPx: number, paddingPx: number, maxBoxWidth: number): TextBox {
  const adv = FIXED_ADVANCE * fontPx;
  const maxText = Math.max(adv, maxBoxWidth - 2 * paddingPx);
  const width = (s: string): number => codePointLength(s) * adv;
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      const candidate = line === "" ? word : `${line} ${word}`;
      if (width(candidate) <= maxText + 1e-9) {
        line = candidate;
        continue;
      }
      if (line !== "") lines.push(line);
      line = "";
      let w = word;
      while (width(w) > maxText + 1e-9) {
        const cps = [...w];
        const n = Math.max(1, Math.floor((maxText + 1e-9) / adv));
        lines.push(cps.slice(0, n).join(""));
        w = cps.slice(n).join("");
      }
      line = w;
    }
    lines.push(line);
  }
  const textWidth = Math.max(0, ...lines.map(width));
  const textHeight = lines.length * FIXED_LINE_HEIGHT * fontPx;
  return { lines, textWidth, textHeight, w: textWidth + 2 * paddingPx, h: textHeight + 2 * paddingPx };
}

/** Rectangle normalised to an anchor box (§S7.8 "Reported rectangles"). */
export function normalise(r: Rect, anchor: Rect): Rect {
  return { x: (r.x - anchor.x) / anchor.w, y: (r.y - anchor.y) / anchor.h, w: r.w / anchor.w, h: r.h / anchor.h };
}

export function centre(r: Rect): { x: number; y: number } {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}
