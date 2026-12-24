package dev.openplayer.core.util

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode

/**
 * ECMAScript Number::toString (ECMA-262 §6.1.6.1.20) for doubles, so that numbers written into macro values,
 * canonical JSON (JCS, RFC 8785 §3.2.2.3) and harness messages are spelled exactly as the TypeScript reference
 * writes them ("1920", "596.48", "1e+21", "1.5e-7"). The digits are the shortest decimal that rounds back to
 * the same double (found with BigDecimal, independent of the JDK's Double.toString algorithm).
 */
public object JsNumber {
    public fun toString(value: Double): String {
        if (value.isNaN()) return "NaN"
        if (value == 0.0) return "0"
        if (value.isInfinite()) return if (value > 0) "Infinity" else "-Infinity"
        if (value < 0) return "-" + toString(-value)
        // Integers below 2^53 print without a fraction and never need the exponent form below 1e21.
        if (value < 9.007199254740992E15 && value == Math.floor(value)) return value.toLong().toString()
        val (digits, n) = shortestDigits(value)
        val k = digits.length
        return when {
            n in k..21 -> digits + "0".repeat(n - k)
            n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
            n in -5..0 -> "0." + "0".repeat(-n) + digits
            else -> {
                val e = n - 1
                val sign = if (e >= 0) "+" else "-"
                if (k == 1) digits + "e" + sign + Math.abs(e)
                else digits[0] + "." + digits.substring(1) + "e" + sign + Math.abs(e)
            }
        }
    }

    /** Shortest digit string s and exponent n with s × 10^(n − len(s)) == value (value > 0, finite). */
    private fun shortestDigits(value: Double): Pair<String, Int> {
        val exact = BigDecimal(value)
        for (p in 1..17) {
            val r = exact.round(MathContext(p, RoundingMode.HALF_EVEN))
            if (r.toDouble() == value) return normalise(r)
        }
        return normalise(exact.round(MathContext(17, RoundingMode.HALF_EVEN)))
    }

    private fun normalise(d: BigDecimal): Pair<String, Int> {
        val stripped = d.stripTrailingZeros()
        val digits = stripped.unscaledValue().abs().toString()
        // value = unscaled × 10^(−scale) = digits × 10^(n − k)  →  n = k − scale
        val n = digits.length - stripped.scale()
        return digits to n
    }
}

/** A [Number] whose toString is the ECMAScript spelling; lets kotlinx JsonPrimitive emit JS-identical numbers. */
public class JsNum(public val value: Double) : Number() {
    override fun toByte(): Byte = value.toInt().toByte()
    override fun toDouble(): Double = value
    override fun toFloat(): Float = value.toFloat()
    override fun toInt(): Int = value.toInt()
    override fun toLong(): Long = value.toLong()
    override fun toShort(): Short = value.toInt().toShort()
    override fun toString(): String = JsNumber.toString(value)
    override fun equals(other: Any?): Boolean = other is JsNum && other.value == value
    override fun hashCode(): Int = value.hashCode()
}
