package dev.openplayer.core.overlay

import dev.openplayer.core.random.RandomSource

/**
 * Layout algorithm (§S7.8, normative; port of packages/js/core/src/overlay/layout.ts):
 *
 *   R ← anchor == video ? videoContentRect : screenRect;  R ← shrink(R, safeArea);
 *   if region: R ← intersect(R, resolve(region, R));  A ← avoid rectangles;
 *   fixed → clampInto(alignBox(resolve(position, R), box), R); preset → 9-point grid inside R;
 *   random / random-hop → up to 32 attempts drawing x then y, else gridFallback(4, 4); grid → random valid cell.
 *
 * Every rand() call goes through the injected RandomSource in the order written here (§S1, §S7.7 rule 12), so
 * seeded runs are identical on every platform. Exact choices: a cell is valid when the (possibly scaled) box
 * centred in it does not intersect A; a box that fits no cell is scaled by s = min(cellW/box.w, cellH/box.h),
 * allowed when s ≥ 0.6; the 6008 fallback puts the box at R's top-left scaled by max(0.6, min(1, R.w/box.w,
 * R.h/box.h)); clampInto uses x = max(R.x, min(x, R.x + R.w − box.w)) (likewise y).
 */
public data class LayoutPosition(val x: Length, val y: Length)

public data class LayoutRegion(val x: Length, val y: Length, val w: Length, val h: Length)

public data class LayoutSpec(
    val anchor: String = "video",
    val mode: String,
    val position: LayoutPosition? = null,
    val align: String = "center",
    val valign: String = "middle",
    val preset: String? = null,
    val gridCols: Int? = null,
    val gridRows: Int? = null,
    val safeArea: String = "graphics",
    val region: LayoutRegion? = null,
)

public class PlacementContext(
    public val view: Size,
    /** The anchor box before the safe-area shrink: videoContentRect or the screen. */
    public val anchorRect: Rect,
    /** Avoid rectangles A (already filtered by the caller per §S7.8). */
    public val avoid: List<Rect>,
    public val rng: RandomSource,
)

public data class Placement(
    val rect: Rect,
    /** Scale applied to the box (1 unless a grid cell or the 6008 fallback scaled it). */
    val scale: Double,
    /** R after shrink and region. */
    val r: Rect,
    /** true when the 6008 fallback was used. */
    val fallback: Boolean,
    /** How the rectangle was found (diagnostics). */
    val how: String,
    val retries: Int = 0,
)

public object Layout {
    /** R for a layout: shrink the anchor box by the safe area, then intersect with the region. */
    public fun placementRect(spec: LayoutSpec, anchorRect: Rect, view: Size): Rect {
        var r = Geometry.shrink(anchorRect, spec.safeArea)
        val region = spec.region
        if (region != null) {
            val reg = Rect(
                r.x + Geometry.resolveLength(region.x, r.w, view),
                r.y + Geometry.resolveLength(region.y, r.h, view),
                Geometry.resolveLength(region.w, r.w, view),
                Geometry.resolveLength(region.h, r.h, view),
            )
            r = Geometry.intersect(r, reg) ?: Rect(reg.x, reg.y, 0.0, 0.0)
        }
        return r
    }

    private fun clampInto(b: Rect, r: Rect): Rect =
        Rect(maxOf(r.x, minOf(b.x, r.x + r.w - b.w)), maxOf(r.y, minOf(b.y, r.y + r.h - b.h)), b.w, b.h)

    private fun presetRect(preset: String, r: Rect, box: BoxSize): Rect {
        val (v, hz) = if (preset == "center") ("middle" to "center") else preset.split("-").let { it[0] to it.getOrElse(1) { "center" } }
        val x = when (hz) {
            "left" -> r.x
            "center" -> r.x + (r.w - box.w) / 2
            else -> r.x + r.w - box.w
        }
        val y = when (v) {
            "top" -> r.y
            "middle" -> r.y + (r.h - box.h) / 2
            else -> r.y + r.h - box.h
        }
        return Rect(x, y, box.w, box.h)
    }

    /** Grid pick shared by `grid` and gridFallback (row-major cells; no draw when no cell is valid). */
    private fun gridPick(box: BoxSize, cols: Int, rows: Int, r: Rect, ctx: PlacementContext, label: String): Placement {
        val cw = r.w / cols
        val ch = r.h / rows
        var s = 1.0
        if (box.w > cw || box.h > ch) {
            s = minOf(cw / box.w, ch / box.h)
            if (s < 0.6) return topLeftFallback(box, r, "$label:box-too-large")
        }
        val bw = box.w * s
        val bh = box.h * s
        val valid = mutableListOf<Rect>()
        for (i in 0 until cols * rows) {
            val cx = r.x + (i % cols) * cw
            val cy = r.y + Math.floor(i.toDouble() / cols) * ch
            val rect = Rect(cx + (cw - bw) / 2, cy + (ch - bh) / 2, bw, bh)
            if (!Geometry.intersectsAny(rect, ctx.avoid)) valid.add(rect)
        }
        if (valid.isEmpty()) return topLeftFallback(box, r, "$label:no-valid-cell")
        val idx = Math.floor(ctx.rng.rand() * valid.size).toInt()
        return Placement(valid[idx], s, r, false, "$label:cell ${idx + 1}/${valid.size}")
    }

    private fun topLeftFallback(box: BoxSize, r: Rect, how: String): Placement {
        val s = maxOf(0.6, minOf(1.0, r.w / box.w, r.h / box.h))
        return Placement(Rect(r.x, r.y, box.w * s, box.h * s), s, r, true, how)
    }

    /** place(box, ctx) of §S7.8 for one instance; `box` is the overlay's measured size in view pixels. */
    public fun place(box: BoxSize, spec: LayoutSpec, ctx: PlacementContext): Placement {
        val r = placementRect(spec, ctx.anchorRect, ctx.view)
        when (spec.mode) {
            "fixed" -> {
                val pos = spec.position ?: LayoutPosition(Length.Text("50%"), Length.Text("50%"))
                val px = r.x + Geometry.resolveLength(pos.x, r.w, ctx.view)
                val py = r.y + Geometry.resolveLength(pos.y, r.h, ctx.view)
                val x = when (spec.align) {
                    "start" -> px
                    "center" -> px - box.w / 2
                    else -> px - box.w
                }
                val y = when (spec.valign) {
                    "top" -> py
                    "middle" -> py - box.h / 2
                    else -> py - box.h
                }
                return Placement(clampInto(Rect(x, y, box.w, box.h), r), 1.0, r, false, "fixed")
            }
            "preset" -> {
                val p = spec.preset ?: "center"
                return Placement(presetRect(p, r, box), 1.0, r, false, "preset:$p")
            }
            "grid" -> return gridPick(box, spec.gridCols ?: 4, spec.gridRows ?: 4, r, ctx, "grid")
            "random", "random-hop" -> {
                for (attempt in 1..32) {
                    val x = r.x + ctx.rng.rand() * (r.w - box.w)
                    val y = r.y + ctx.rng.rand() * (r.h - box.h)
                    val rect = Rect(x, y, box.w, box.h)
                    if (!Geometry.intersectsAny(rect, ctx.avoid)) return Placement(rect, 1.0, r, false, "random:attempt $attempt")
                }
                return gridPick(box, 4, 4, r, ctx, "gridFallback")
            }
            else -> throw IllegalArgumentException("unknown layout mode ${spec.mode}")
        }
    }

    /**
     * One random-hop step (§S7.8): place() again; while the new centre is closer than 25 % of R's diagonal to the
     * previous centre, place() again, at most 16 more times; the last result is kept.
     */
    public fun hop(box: BoxSize, spec: LayoutSpec, ctx: PlacementContext, previous: Rect): Placement {
        var p = place(box, spec, ctx)
        val diag = Math.hypot(p.r.w, p.r.h)
        val (c0x, c0y) = Geometry.centre(previous)
        var retries = 0
        fun far(rect: Rect): Boolean {
            val (cx, cy) = Geometry.centre(rect)
            return Math.hypot(cx - c0x, cy - c0y) >= 0.25 * diag
        }
        while (!far(p.rect) && retries < 16) {
            p = place(box, spec, ctx)
            retries++
        }
        return p.copy(retries = retries)
    }
}
