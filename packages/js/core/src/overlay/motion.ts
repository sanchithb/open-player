/**
 * Motion and animation math (§S7.9, §S7.10): every position, frame and opacity is a function of the elapsed
 * monotonic time since the instance was first shown, never of a frame count, so hosts that drop frames still draw
 * the right state. Pure functions shared by every platform host and by the scheduler (end time of a ticker).
 *
 * Conventions (view pixels, speeds already scaled per §S1):
 *  - scroll (ticker): a pass starts with the text's leading edge at the far edge of the band and ends when its
 *    trailing edge has left the near edge (distance bandWidth + textWidth); the next pass starts gapPx / v later;
 *    `loops` passes (0: unlimited). rtl moves leftwards, ltr mirrors it, up/down crawl vertically over the band
 *    height + text height.
 *  - marquee: text that fits the inner box is static and centred; otherwise it scrolls inside the box like a ticker.
 *  - bounce: the text moves between the box edges and back (one pass = one edge-to-edge travel); text that fits
 *    travels the free width, longer text travels its overflow.
 *  - fade: opacity 0 → 1 over fadeMs at the start and 1 → 0 over the last fadeMs of a bounded instance.
 *  - slide-in: the box enters from the nearest edge of the view over fadeMs.
 *  - blink: visible during the first duty × periodMs of each period; colour cycle: palette[floor(t / intervalMs) mod n].
 *  - sprite: frame i = floor(t · fps / 1000) mod frames (min(…, frames − 1) without loop), cut row-major.
 *  - reduced motion (§S7.9): a ticker that is not compliance-locked shows its text in pages, 4 s each.
 */

export interface ScrollParams {
  /** Width (rtl/ltr) or height (up/down) of the band or inner box. */
  extent: number;
  /** Width (or height) of the text run. */
  textExtent: number;
  speedPx: number;
  gapPx: number;
  loops: number;
}

/** Duration of `loops` passes of a scroll (ms); Infinity for loops 0. */
export function scrollDurationMs(p: ScrollParams): number {
  if (p.loops <= 0 || !(p.speedPx > 0)) return Infinity;
  const pass = (p.extent + p.textExtent) / p.speedPx;
  const gap = p.gapPx / p.speedPx;
  return Math.round((p.loops * pass + (p.loops - 1) * gap) * 1000);
}

/**
 * Offset of the text's leading edge from the start edge of the band (rtl: from the left edge, the text starts at
 * `extent` and moves to −textExtent); `visible` false during the gap and after the last pass.
 */
export function scrollOffset(elapsedMs: number, p: ScrollParams): { offset: number; pass: number; visible: boolean; done: boolean } {
  const v = p.speedPx;
  if (!(v > 0)) return { offset: 0, pass: 0, visible: true, done: false };
  const passSec = (p.extent + p.textExtent) / v;
  const cycleSec = passSec + p.gapPx / v;
  const t = Math.max(0, elapsedMs) / 1000;
  const pass = Math.floor(t / cycleSec);
  if (p.loops > 0 && pass >= p.loops) return { offset: -p.textExtent, pass, visible: false, done: true };
  const tc = t - pass * cycleSec;
  if (tc >= passSec) return { offset: -p.textExtent, pass, visible: false, done: false };
  return { offset: p.extent - v * tc, pass, visible: true, done: false };
}

/** Marquee: static and centred when the text fits, else a scroll inside the box. */
export function marqueeOffset(elapsedMs: number, p: ScrollParams): { offset: number; visible: boolean; done: boolean; scrolling: boolean } {
  if (p.textExtent <= p.extent) return { offset: (p.extent - p.textExtent) / 2, visible: true, done: false, scrolling: false };
  const s = scrollOffset(elapsedMs, p);
  return { offset: s.offset, visible: s.visible, done: s.done, scrolling: true };
}

/** Bounce: triangle wave between the box edges; one pass = one edge-to-edge travel. */
export function bounceOffset(elapsedMs: number, p: ScrollParams): { offset: number; pass: number; done: boolean } {
  const travel = Math.abs(p.extent - p.textExtent);
  const start = p.textExtent <= p.extent ? 0 : 0;
  if (travel === 0 || !(p.speedPx > 0)) return { offset: start, pass: 0, done: false };
  const passSec = travel / p.speedPx;
  const t = Math.max(0, elapsedMs) / 1000;
  const pass = Math.floor(t / passSec);
  if (p.loops > 0 && pass >= p.loops) {
    const endAtStart = p.loops % 2 === 0;
    return { offset: offsetFor(endAtStart ? 0 : travel, p), pass, done: true };
  }
  const within = t - pass * passSec;
  const d = pass % 2 === 0 ? within * p.speedPx : travel - within * p.speedPx;
  return { offset: offsetFor(d, p), pass, done: false };
}

function offsetFor(d: number, p: ScrollParams): number {
  // Text that fits moves from the left edge (0) to the right edge (extent − textExtent); longer text moves from
  // its start aligned (0) to its end aligned (extent − textExtent < 0).
  return p.textExtent <= p.extent ? d : -d;
}

export function bounceDurationMs(p: ScrollParams): number {
  const travel = Math.abs(p.extent - p.textExtent);
  if (p.loops <= 0 || travel === 0 || !(p.speedPx > 0)) return Infinity;
  return Math.round((p.loops * travel * 1000) / p.speedPx);
}

/** Fade factor (0–1) at `elapsedMs` of an instance lasting `durationMs` (0: unbounded). */
export function fadeFactor(elapsedMs: number, fadeMs: number, durationMs: number): number {
  if (fadeMs <= 0) return 1;
  let f = Math.min(1, Math.max(0, elapsedMs / fadeMs));
  if (durationMs > 0) f = Math.min(f, Math.max(0, (durationMs - elapsedMs) / fadeMs));
  return f;
}

/** Slide-in: offset (view pixels) of the box from its placed position, from the nearest view edge, over fadeMs. */
export function slideInOffset(elapsedMs: number, fadeMs: number, rect: { x: number; y: number; w: number; h: number }, view: { width: number; height: number }): { dx: number; dy: number } {
  const k = fadeMs <= 0 ? 1 : Math.min(1, Math.max(0, elapsedMs / fadeMs));
  const toLeft = rect.x + rect.w;
  const toRight = view.width - rect.x;
  const toTop = rect.y + rect.h;
  const toBottom = view.height - rect.y;
  const m = Math.min(toLeft, toRight, toTop, toBottom);
  const rest = 1 - k;
  if (m === toLeft) return { dx: -toLeft * rest, dy: 0 };
  if (m === toRight) return { dx: toRight * rest, dy: 0 };
  if (m === toTop) return { dx: 0, dy: -toTop * rest };
  return { dx: 0, dy: toBottom * rest };
}

/** Blink visibility (§S7.3 style.blink). */
export function blinkVisible(elapsedMs: number, periodMs: number, duty: number): boolean {
  if (!(periodMs > 0)) return true;
  const t = ((elapsedMs % periodMs) + periodMs) % periodMs;
  return t < duty * periodMs;
}

/** Colour-cycle index (§S7.3 style.colorCycle). */
export function colorCycleIndex(elapsedMs: number, intervalMs: number, n: number): number {
  if (n <= 0 || !(intervalMs > 0)) return 0;
  return Math.floor(Math.max(0, elapsedMs) / intervalMs) % n;
}

/** Sprite frame index (§S7.10). */
export function spriteFrame(elapsedMs: number, fps: number, frames: number, loop: boolean): number {
  const i = Math.floor((Math.max(0, elapsedMs) * fps) / 1000);
  return loop ? i % frames : Math.min(i, frames - 1);
}

/** Source rectangle of sprite frame i in sheet pixels (§S7.10). */
export function spriteSourceRect(i: number, columns: number, frameWidth: number, frameHeight: number): { x: number; y: number; w: number; h: number } {
  return { x: (i % columns) * frameWidth, y: Math.floor(i / columns) * frameHeight, w: frameWidth, h: frameHeight };
}

/** Reduced motion (§S7.9): ticker text split into pages that fit `width` (greedy at U+0020), 4 s per page. */
export const PAGE_MS = 4000;
export function paginate(words: string[], fits: (line: string) => boolean): string[] {
  const pages: string[] = [];
  let cur = "";
  for (const w of words) {
    const cand = cur === "" ? w : `${cur} ${w}`;
    if (cur !== "" && !fits(cand)) {
      pages.push(cur);
      cur = w;
    } else cur = cand;
  }
  if (cur !== "") pages.push(cur);
  return pages.length ? pages : [""];
}

export function pageIndex(elapsedMs: number, pages: number): number {
  return pages <= 0 ? 0 : Math.floor(Math.max(0, elapsedMs) / PAGE_MS) % pages;
}
