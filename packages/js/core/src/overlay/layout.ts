/**
 * Layout algorithm (§S7.8, normative) with every definition of Appendix C2:
 *
 *   R ← anchor == video ? videoContentRect : screenRect;  R ← shrink(R, safeArea);
 *   if region: R ← intersect(R, resolve(region, R));  A ← avoid rectangles;
 *   fixed → clampInto(alignBox(resolve(position, R), box), R); preset → 9-point grid inside R;
 *   random / random-hop → up to 32 attempts drawing x then y, else gridFallback(4, 4); grid → random valid cell.
 *
 * Draw accounting (§S1, §S7.7 rule 12): every rand() call goes through the injected RandomSource in the
 * order written here, so seeded runs are identical on every platform. Exact choices where the spec is
 * silent: a cell is valid when the (possibly scaled) box centred in it does not intersect A; the scale used
 * when the box fits no cell is s = min(cellW/box.w, cellH/box.h) (one step, not iterative), allowed when
 * s ≥ 0.6; the 6008 fallback puts the box at the top-left of R scaled by max(0.6, min(1, R.w/box.w,
 * R.h/box.h)); clampInto uses x = max(R.x, min(x, R.x + R.w − box.w)) (likewise y), so a box larger than R
 * is aligned to R's top-left.
 */
import type { RandomSource } from "../random/reference-generator.js";
import { centre, intersect, intersectsAny, resolveLength, shrink, type Length, type Rect, type SafeArea, type Size } from "./geometry.js";

export type LayoutMode = "fixed" | "preset" | "random" | "random-hop" | "grid";
export type Preset =
  | "top-left" | "top-center" | "top-right"
  | "middle-left" | "center" | "middle-right"
  | "bottom-left" | "bottom-center" | "bottom-right";

export interface LayoutSpec {
  anchor?: "video" | "screen";
  mode: LayoutMode;
  position?: { x: Length; y: Length } | null;
  align?: "start" | "center" | "end";
  valign?: "top" | "middle" | "bottom";
  preset?: Preset | null;
  grid?: { cols: number; rows: number } | null;
  safeArea?: SafeArea;
  region?: { x: Length; y: Length; w: Length; h: Length } | null;
}

export interface PlacementContext {
  view: Size;
  /** The anchor box before the safe-area shrink: videoContentRect or the screen. */
  anchorRect: Rect;
  /** Avoid rectangles A (already filtered by the caller per §S7.8). */
  avoid: readonly Rect[];
  rng: RandomSource;
}

export interface Placement {
  rect: Rect;
  /** Scale applied to the box (1 unless a grid cell or the 6008 fallback scaled it). */
  scale: number;
  /** R after shrink and region. */
  R: Rect;
  /** true when the 6008 fallback was used. */
  fallback: boolean;
  /** How the rectangle was found, for diagnostics: attempt number, grid cell, preset … */
  how: string;
}

/** R for a layout: shrink the anchor box by the safe area, then intersect with the region. */
export function placementRect(spec: LayoutSpec, ctx: Pick<PlacementContext, "anchorRect" | "view">): Rect {
  let R = shrink(ctx.anchorRect, spec.safeArea ?? "graphics");
  if (spec.region) {
    const reg: Rect = {
      x: R.x + resolveLength(spec.region.x, R.w, ctx.view),
      y: R.y + resolveLength(spec.region.y, R.h, ctx.view),
      w: resolveLength(spec.region.w, R.w, ctx.view),
      h: resolveLength(spec.region.h, R.h, ctx.view),
    };
    R = intersect(R, reg) ?? { x: reg.x, y: reg.y, w: 0, h: 0 };
  }
  return R;
}

function clampInto(b: Rect, R: Rect): Rect {
  return { x: Math.max(R.x, Math.min(b.x, R.x + R.w - b.w)), y: Math.max(R.y, Math.min(b.y, R.y + R.h - b.h)), w: b.w, h: b.h };
}

function presetRect(preset: Preset, R: Rect, box: { w: number; h: number }): Rect {
  const [v, hz] = preset === "center" ? ["middle", "center"] : (preset.split("-") as [string, string]);
  const x = hz === "left" ? R.x : hz === "center" ? R.x + (R.w - box.w) / 2 : R.x + R.w - box.w;
  const y = v === "top" ? R.y : v === "middle" ? R.y + (R.h - box.h) / 2 : R.y + R.h - box.h;
  return { x, y, w: box.w, h: box.h };
}

/** Grid pick shared by `grid` and gridFallback (row-major cells; no draw when no cell is valid). */
function gridPick(box: { w: number; h: number }, cols: number, rows: number, R: Rect, ctx: PlacementContext, label: string): Placement {
  const cw = R.w / cols;
  const ch = R.h / rows;
  let s = 1;
  if (box.w > cw || box.h > ch) {
    s = Math.min(cw / box.w, ch / box.h);
    if (s < 0.6) return topLeftFallback(box, R, `${label}:box-too-large`);
  }
  const bw = box.w * s;
  const bh = box.h * s;
  const valid: Rect[] = [];
  for (let i = 0; i < cols * rows; i++) {
    const cx = R.x + (i % cols) * cw;
    const cy = R.y + Math.floor(i / cols) * ch;
    const r: Rect = { x: cx + (cw - bw) / 2, y: cy + (ch - bh) / 2, w: bw, h: bh };
    if (!intersectsAny(r, ctx.avoid)) valid.push(r);
  }
  if (valid.length === 0) return topLeftFallback(box, R, `${label}:no-valid-cell`);
  const idx = Math.floor(ctx.rng.rand() * valid.length);
  return { rect: valid[idx]!, scale: s, R, fallback: false, how: `${label}:cell ${idx + 1}/${valid.length}` };
}

function topLeftFallback(box: { w: number; h: number }, R: Rect, how: string): Placement {
  const s = Math.max(0.6, Math.min(1, R.w / box.w, R.h / box.h));
  return { rect: { x: R.x, y: R.y, w: box.w * s, h: box.h * s }, scale: s, R, fallback: true, how };
}

/** place(box, ctx) of §S7.8 for one instance. `box` is the overlay's measured size in view pixels. */
export function place(box: { w: number; h: number }, spec: LayoutSpec, ctx: PlacementContext): Placement {
  const R = placementRect(spec, ctx);
  switch (spec.mode) {
    case "fixed": {
      const pos = spec.position ?? { x: "50%", y: "50%" };
      const px = R.x + resolveLength(pos.x, R.w, ctx.view);
      const py = R.y + resolveLength(pos.y, R.h, ctx.view);
      const align = spec.align ?? "center";
      const valign = spec.valign ?? "middle";
      const x = align === "start" ? px : align === "center" ? px - box.w / 2 : px - box.w;
      const y = valign === "top" ? py : valign === "middle" ? py - box.h / 2 : py - box.h;
      return { rect: clampInto({ x, y, w: box.w, h: box.h }, R), scale: 1, R, fallback: false, how: "fixed" };
    }
    case "preset":
      return { rect: presetRect(spec.preset ?? "center", R, box), scale: 1, R, fallback: false, how: `preset:${spec.preset ?? "center"}` };
    case "grid": {
      const g = spec.grid ?? { cols: 4, rows: 4 };
      return gridPick(box, g.cols, g.rows, R, ctx, "grid");
    }
    case "random":
    case "random-hop": {
      for (let attempt = 1; attempt <= 32; attempt++) {
        const x = R.x + ctx.rng.rand() * (R.w - box.w);
        const y = R.y + ctx.rng.rand() * (R.h - box.h);
        const r: Rect = { x, y, w: box.w, h: box.h };
        if (!intersectsAny(r, ctx.avoid)) return { rect: r, scale: 1, R, fallback: false, how: `random:attempt ${attempt}` };
      }
      return gridPick(box, 4, 4, R, ctx, "gridFallback");
    }
  }
}

/**
 * One random-hop step (§S7.8): place() again; while the new centre is closer than 25 % of R's diagonal to
 * `previous`'s centre, place() again, at most 16 more times; the last result is kept.
 */
export function hop(box: { w: number; h: number }, spec: LayoutSpec, ctx: PlacementContext, previous: Rect): Placement & { retries: number } {
  let p = place(box, spec, ctx);
  const diag = Math.hypot(p.R.w, p.R.h);
  const c0 = centre(previous);
  let retries = 0;
  const far = (r: Rect): boolean => {
    const c = centre(r);
    return Math.hypot(c.x - c0.x, c.y - c0.y) >= 0.25 * diag;
  };
  while (!far(p.rect) && retries < 16) {
    p = place(box, spec, ctx);
    retries++;
  }
  return { ...p, retries };
}
