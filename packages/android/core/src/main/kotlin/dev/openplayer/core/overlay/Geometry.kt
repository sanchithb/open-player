package dev.openplayer.core.overlay

import dev.openplayer.core.util.Encoding
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * Overlay geometry (§S1 lengths, §S7.8 definitions, §S19.2 fixed text metrics; port of
 * packages/js/core/src/overlay/geometry.ts). Coordinates are logical pixels of the view, origin top-left.
 */
public data class Rect(val x: Double, val y: Double, val w: Double, val h: Double)

public data class Size(val width: Double, val height: Double)

public data class BoxSize(val w: Double, val h: Double)

/** A §S1 length: a number (reference pixels) or a string "<n>px", "<n>%", "<n>vh", "<n>vw". */
public sealed class Length {
    public data class Px(val value: Double) : Length()
    public data class Text(val value: String) : Length()

    public companion object {
        public fun of(e: JsonElement?): Length? {
            val p = e as? JsonPrimitive ?: return null
            if (p.isString) return Text(p.content)
            return p.content.toDoubleOrNull()?.let { Px(it) }
        }

        public fun of(s: String): Length = Text(s)
    }
}

public object Geometry {
    public val SAFE_AREA_FACTOR: Map<String, Double> = mapOf("graphics" to 0.9, "action" to 0.93, "full" to 1.0)

    /**
     * videoContentRect (§S7.8): contain → s = min(W/w, H/h), content w·s × h·s centred in the view; cover →
     * s = max(W/w, H/h), the centred content intersected with the view; fill → the view. Without a natural size
     * (before the first frame) it equals the view.
     */
    public fun videoContentRect(view: Size, natural: Size?, mode: String): Rect {
        val w = view.width
        val h = view.height
        if (natural == null || !(natural.width > 0) || !(natural.height > 0) || mode == "fill") return Rect(0.0, 0.0, w, h)
        val s = if (mode == "contain") minOf(w / natural.width, h / natural.height) else maxOf(w / natural.width, h / natural.height)
        val cw = natural.width * s
        val ch = natural.height * s
        val content = Rect((w - cw) / 2, (h - ch) / 2, cw, ch)
        return if (mode == "contain") content else intersect(content, Rect(0.0, 0.0, w, h)) ?: Rect(0.0, 0.0, w, h)
    }

    /** shrink(R, f) keeps the centre (§S7.8). */
    public fun shrink(r: Rect, area: String): Rect {
        val f = SAFE_AREA_FACTOR[area] ?: 0.9
        return Rect(r.x + (r.w * (1 - f)) / 2, r.y + (r.h * (1 - f)) / 2, r.w * f, r.h * f)
    }

    /** a.x < b.x + b.w, b.x < a.x + a.w, a.y < b.y + b.h and b.y < a.y + a.h (touching edges do not intersect). */
    public fun intersects(a: Rect, b: Rect): Boolean = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

    public fun intersectsAny(a: Rect, list: List<Rect>): Boolean = list.any { intersects(a, it) }

    public fun intersect(a: Rect, b: Rect): Rect? {
        val x = maxOf(a.x, b.x)
        val y = maxOf(a.y, b.y)
        val r = minOf(a.x + a.w, b.x + b.w)
        val btm = minOf(a.y + a.h, b.y + b.h)
        if (r <= x || btm <= y) return null
        return Rect(x, y, r - x, btm - y)
    }

    /** §S1 pixel scale: min(W/1920, H/1080) of the view. */
    public fun pxScale(view: Size): Double = minOf(view.width / 1920, view.height / 1080)

    private val LENGTH_RE = Regex("^(0|[1-9][0-9]*)(\\.[0-9]+)?(%|px|vh|vw)$")

    /**
     * Resolves a §S1 length to view pixels: "%" of `percentOf` (the reference box chosen by the property),
     * numbers and "px" are reference pixels scaled by min(W/1920, H/1080), "vh"/"vw" percentages of the view.
     */
    public fun resolveLength(len: Length, percentOf: Double, view: Size): Double {
        return when (len) {
            is Length.Px -> len.value * pxScale(view)
            is Length.Text -> {
                val m = LENGTH_RE.matchEntire(len.value) ?: throw IllegalArgumentException("invalid length ${len.value}")
                val v = (m.groupValues[1] + m.groupValues[2]).toDouble()
                when (m.groupValues[3]) {
                    "%" -> (v / 100) * percentOf
                    "px" -> v * pxScale(view)
                    "vh" -> (v / 100) * view.height
                    else -> (v / 100) * view.width
                }
            }
        }
    }

    /** Fixed text metrics (§S19.2): each code point advances 0.6 × font size, a line is 1.2 × font size. */
    public const val FIXED_ADVANCE: Double = 0.6
    public const val FIXED_LINE_HEIGHT: Double = 1.2

    public data class TextBox(val lines: List<String>, val textWidth: Double, val textHeight: Double, val w: Double, val h: Double)

    /**
     * Lays out text with the fixed metrics: greedy wrapping at U+0020 so that each line's width ≤ the text width
     * available (a word longer than a line is broken between code points); the box is the widest line plus
     * 2·padding by the line count × line height plus 2·padding.
     */
    public fun fixedTextBox(text: String, fontPx: Double, paddingPx: Double, maxBoxWidth: Double): TextBox {
        val adv = FIXED_ADVANCE * fontPx
        val maxText = maxOf(adv, maxBoxWidth - 2 * paddingPx)
        fun width(s: String): Double = Encoding.codePointLength(s) * adv
        val lines = mutableListOf<String>()
        for (para in text.split("\n")) {
            var line = ""
            for (word in para.split(" ")) {
                val candidate = if (line.isEmpty()) word else "$line $word"
                if (width(candidate) <= maxText + 1e-9) {
                    line = candidate
                    continue
                }
                if (line.isNotEmpty()) lines.add(line)
                line = ""
                var w = word
                while (width(w) > maxText + 1e-9) {
                    val cps = Encoding.codePoints(w)
                    val n = maxOf(1, Math.floor((maxText + 1e-9) / adv).toInt())
                    lines.add(cps.take(n).joinToString(""))
                    w = cps.drop(n).joinToString("")
                }
                line = w
            }
            lines.add(line)
        }
        val textWidth = maxOf(0.0, lines.maxOfOrNull { width(it) } ?: 0.0)
        val textHeight = lines.size * FIXED_LINE_HEIGHT * fontPx
        return TextBox(lines, textWidth, textHeight, textWidth + 2 * paddingPx, textHeight + 2 * paddingPx)
    }

    /** Rectangle normalised to an anchor box (§S7.8 "Reported rectangles"). */
    public fun normalise(r: Rect, anchor: Rect): Rect = Rect((r.x - anchor.x) / anchor.w, (r.y - anchor.y) / anchor.h, r.w / anchor.w, r.h / anchor.h)

    public fun centre(r: Rect): Pair<Double, Double> = (r.x + r.w / 2) to (r.y + r.h / 2)
}
