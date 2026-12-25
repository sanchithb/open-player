package dev.openplayer.core.util

import java.security.SecureRandom
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Version comparison for device conditions (§S4.4, Appendix C3; port of util/version.ts): dot-separated decimal
 * components compared numerically from the left, missing components counting as 0. A version is read up to its
 * first character that is neither a digit nor a dot; a version that does not start with a digit cannot be
 * compared, which makes every comparison false.
 */
public object Versions {
    private val LEAD = Regex("^[0-9][0-9.]*")

    public fun components(version: String): List<Double>? {
        val m = LEAD.find(version.trim()) ?: return null
        return m.value.split(".").map { if (it.isEmpty()) 0.0 else it.toDouble() }
    }

    /** -1, 0 or 1; null when either version cannot be compared. */
    public fun compare(a: String, b: String): Int? {
        val x = components(a) ?: return null
        val y = components(b) ?: return null
        val n = maxOf(x.size, y.size)
        for (i in 0 until n) {
            val d = (x.getOrNull(i) ?: 0.0) - (y.getOrNull(i) ?: 0.0)
            if (d != 0.0) return if (d < 0) -1 else 1
        }
        return 0
    }

    public val OPERATORS: List<String> = listOf("lt", "lte", "gt", "gte", "eq")

    /** Every operator present in `cond` must hold; at least one must be present. */
    public fun matches(actual: String, cond: Map<String, String?>): Boolean {
        var any = false
        for (op in OPERATORS) {
            val ref = cond[op] ?: continue
            any = true
            val c = compare(actual, ref) ?: return false
            val ok = when (op) {
                "lt" -> c < 0
                "lte" -> c <= 0
                "gt" -> c > 0
                "gte" -> c >= 0
                else -> c == 0
            }
            if (!ok) return false
        }
        return any
    }
}

/** Identifiers (§S1: UUIDv7 for events, sessions, batches) from the platform CSPRNG, never the seeded generator. */
public object Ids {
    private val random = SecureRandom()

    public fun randomBytes(n: Int): ByteArray = ByteArray(n).also { random.nextBytes(it) }

    /** Lower-case UUID version 7 (RFC 9562) from a wall-clock time in ms and CSPRNG bits. */
    public fun uuidv7(epochMs: Double): String = uuidv7(epochMs, ::randomBytes)

    /** Lower-case UUID version 7 (RFC 9562) from a wall-clock time in ms and the platform CSPRNG [randomBytes]. */
    public fun uuidv7(epochMs: Double, randomBytes: (Int) -> ByteArray): String {
        val b = ByteArray(16)
        val rnd = randomBytes(10)
        var t = maxOf(0L, Math.floor(epochMs).toLong())
        for (i in 5 downTo 0) {
            b[i] = (t % 256).toByte()
            t /= 256
        }
        b[6] = (0x70 or (rnd[0].toInt() and 0x0F)).toByte()
        b[7] = rnd[1]
        b[8] = (0x80 or (rnd[2].toInt() and 0x3F)).toByte()
        for (i in 0 until 7) b[9 + i] = rnd[3 + i]
        return format(b)
    }

    /** Lower-case UUID version 4 from 16 random bytes (§S4.5 ${uuid}). */
    public fun uuidv4(bytes: ByteArray): String {
        val b = bytes.copyOf(16)
        b[6] = ((b[6].toInt() and 0x0F) or 0x40).toByte()
        b[8] = ((b[8].toInt() and 0x3F) or 0x80).toByte()
        return format(b)
    }

    private fun format(b: ByteArray): String {
        val h = Encoding.hex(b)
        return "${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}"
    }
}

/** Wall-clock formatting (§S1: ISO-8601 UTC with milliseconds). */
public object Time {
    private val ISO_MS: DateTimeFormatter = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

    /** `new Date(ms).toISOString()`: the time value is truncated to whole milliseconds. */
    public fun isoMs(epochMs: Double): String {
        val ms = if (epochMs >= 0) Math.floor(epochMs) else Math.ceil(epochMs)
        return ISO_MS.format(Instant.ofEpochMilli(ms.toLong()))
    }

    /** `Date.parse` for the ISO-8601 forms the harness uses; null when the text is not a date-time. */
    public fun parseIso(text: String): Double? {
        return try {
            Instant.parse(text).toEpochMilli().toDouble()
        } catch (_: Exception) {
            try {
                OffsetDateTime.parse(text).toInstant().toEpochMilli().toDouble()
            } catch (_: Exception) {
                null
            }
        }
    }
}
