/**
 * Pure helpers of the DOM overlay host (no DOM access, unit-tested in Node): colours and alpha (§S7.10 opacity
 * rules), text wrapping (§S7.8 greedy wrapping at U+0020), the QR symbol as an SVG path (§S7.10), sprite frame
 * positions (§S7.10), the unrotated box of a rotated placement (§S7.3 rotationDeg) and the evaluation of one tamper
 * check from measured facts (§S7.12).
 */
import { spriteFrame, spriteSourceRect, type QrSymbol, type TamperCheckResult } from "@openplayer/core";

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0–1. */
  a: number;
}

/** Parses #RRGGBB or #RRGGBBAA (§S1 Color); anything else is opaque white. */
export function parseColor(hex: string | null | undefined): Rgba {
  const m = typeof hex === "string" ? /^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})?$/.exec(hex) : null;
  if (!m) return { r: 255, g: 255, b: 255, a: 1 };
  return { r: parseInt(m[1]!, 16), g: parseInt(m[2]!, 16), b: parseInt(m[3]!, 16), a: m[4] !== undefined ? parseInt(m[4], 16) / 255 : 1 };
}

const round4 = (v: number): number => Math.round(v * 10000) / 10000;

/**
 * A colour with its own alpha multiplied by `mul` (§S7.10: style.opacity multiplies the text's alpha,
 * background.opacity the box's alpha; a #RRGGBBAA alpha is kept and multiplied in). Clamped to 0–1.
 */
export function rgba(hex: string | null | undefined, mul = 1): { css: string; alpha: number } {
  const c = parseColor(hex);
  const alpha = round4(Math.min(1, Math.max(0, c.a * mul)));
  return { css: `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha})`, alpha };
}

/** One code point after another, so a word longer than a line breaks between code points (§S7.8). */
function splitLong(word: string, max: number, width: (s: string) => number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of word) {
    if (cur !== "" && width(cur + ch) > max + 1e-9) {
      out.push(cur);
      cur = ch;
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Greedy wrapping at U+0020 like the core's fixedTextBox (§S7.8 "fixed text metrics ignore letterSpacing and wrap
 * greedily at U+0020"): a word moves to the next line when the line would exceed `maxWidth`; a word longer than a line
 * is broken between code points. Explicit newlines start new paragraphs.
 */
export function wrapText(text: string, maxWidth: number, width: (s: string) => number): { lines: string[]; width: number } {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      const candidate = line === "" ? word : `${line} ${word}`;
      if (width(candidate) <= maxWidth + 1e-9) {
        line = candidate;
        continue;
      }
      if (line !== "") lines.push(line);
      line = "";
      if (width(word) > maxWidth + 1e-9) {
        const parts = splitLong(word, maxWidth, width);
        lines.push(...parts.slice(0, -1));
        line = parts[parts.length - 1]!;
      } else line = word;
    }
    lines.push(line);
  }
  return { lines, width: Math.max(0, ...lines.map(width)) };
}

/** The dark modules of a QR symbol as one SVG path, offset by the quiet zone; viewBox side = size + 2·quiet. */
export function qrSvg(sym: Pick<QrSymbol, "size" | "get">, quietZone: number): { d: string; side: number } {
  const parts: string[] = [];
  for (let y = 0; y < sym.size; y++) {
    let x = 0;
    while (x < sym.size) {
      if (!sym.get(x, y)) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < sym.size && sym.get(x + run, y)) run++;
      parts.push(`M${x + quietZone} ${y + quietZone}h${run}v1h-${run}z`);
      x += run;
    }
  }
  return { d: parts.join(""), side: sym.size + 2 * quietZone };
}

/**
 * Sprite frame at `elapsedMs` (§S7.10) and its CSS background-position for a sheet drawn at `scale` (view pixels
 * per sheet pixel): the source rectangle's origin, negated and scaled.
 */
export function spritePosition(elapsedMs: number, s: { fps: number; frames: number; loop: boolean; columns: number; frameWidth: number; frameHeight: number }, scale: number): { frame: number; sx: number; sy: number; x: number; y: number } {
  const frame = spriteFrame(elapsedMs, s.fps, s.frames, s.loop);
  const r = spriteSourceRect(frame, s.columns, s.frameWidth, s.frameHeight);
  return { frame, sx: r.x, sy: r.y, x: -r.x * scale, y: -r.y * scale };
}

/**
 * The box before rotation, from the rotation-bounding box W × H the scheduler placed (§S7.3 rotationDeg): solves
 * W = w|cos| + h|sin|, H = w|sin| + h|cos|; near 45° the system is singular and `fallback` (the content size) is used.
 */
export function unrotatedSize(W: number, H: number, deg: number, fallback: { w: number; h: number }): { w: number; h: number } {
  if (deg === 0) return { w: W, h: H };
  const a = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  const det = c * c - s * s;
  if (Math.abs(det) < 0.05) return fallback;
  const w = (W * c - H * s) / det;
  const h = (H * c - W * s) / det;
  return w > 0 && h > 0 ? { w, h } : fallback;
}

/** Facts measured for one tamper check of one instance (§S7.12). */
export interface CheckFacts {
  /** The host element and the instance node are connected and the host has its expected parent. */
  attached: boolean;
  /** The instance's client rectangle. */
  rect: { x: number; y: number; w: number; h: number };
  /** The size the scheduler placed. */
  placed: { w: number; h: number };
  viewport: { w: number; h: number };
  /** Product of the computed opacities (and visibility) of the host and its ancestors. */
  opacity: number;
  /** For each sample point inside the viewport: whether elementsFromPoint returned the host first. */
  topmostSamples: boolean[];
}

/** Five sample points: the centre and the four points 20 % in from the corners (§S7.12). */
export function samplePoints(r: { x: number; y: number; w: number; h: number }): Array<{ x: number; y: number }> {
  return [
    { x: r.x + r.w / 2, y: r.y + r.h / 2 },
    { x: r.x + 0.2 * r.w, y: r.y + 0.2 * r.h },
    { x: r.x + 0.8 * r.w, y: r.y + 0.2 * r.h },
    { x: r.x + 0.2 * r.w, y: r.y + 0.8 * r.h },
    { x: r.x + 0.8 * r.w, y: r.y + 0.8 * r.h },
  ];
}

/**
 * Evaluates one check (§S7.12), first failure wins: detached → size (≤ 1 px) → viewport (no overlap) → transform
 * (client size off the placed size by more than 50 %) → opacity (below 90 % of the configured 1) → not-topmost.
 */
export function evaluateCheck(f: CheckFacts): TamperCheckResult {
  const topmost = f.topmostSamples.length > 0 && f.topmostSamples.every(Boolean);
  if (!f.attached) return { ok: false, check: "detached", topmost: false };
  if (!(f.rect.w > 1) || !(f.rect.h > 1)) return { ok: false, check: "size", topmost: false };
  const inside = f.rect.x < f.viewport.w && f.rect.y < f.viewport.h && f.rect.x + f.rect.w > 0 && f.rect.y + f.rect.h > 0;
  if (!inside) return { ok: false, check: "viewport", topmost: false };
  const rw = f.placed.w > 0 ? f.rect.w / f.placed.w : 1;
  const rh = f.placed.h > 0 ? f.rect.h / f.placed.h : 1;
  if (Math.abs(rw - 1) > 0.5 || Math.abs(rh - 1) > 0.5) return { ok: false, check: "transform", topmost };
  if (f.opacity < 0.9) return { ok: false, check: "opacity", topmost };
  if (!topmost) return { ok: false, check: "not-topmost", topmost: false };
  return { ok: true, check: "ok", topmost: true };
}

/** Rating-card text "<value>|<descriptor,…>" (the scheduler's rating-card content). */
export function parseRating(text: string | null): { value: string; descriptors: string[] } {
  if (!text) return { value: "", descriptors: [] };
  const bar = text.indexOf("|");
  if (bar < 0) return { value: text, descriptors: [] };
  return { value: text.slice(0, bar), descriptors: text.slice(bar + 1).split(",").map((s) => s.trim()).filter(Boolean) };
}

/** CSS font shorthand for canvas measurement. */
export function cssFont(f: { family: string; sizePx: number; weight: number; italic: boolean }): string {
  return `${f.italic ? "italic " : ""}${f.weight} ${f.sizePx}px ${f.family}`;
}

/** Number of code points (letterSpacing is added once per code point). */
export function codePoints(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}
