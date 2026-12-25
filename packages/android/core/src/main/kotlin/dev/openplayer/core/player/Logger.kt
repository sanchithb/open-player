package dev.openplayer.core.player

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.platform.LogLevels
import dev.openplayer.core.platform.LogRecord
import dev.openplayer.core.platform.LogSink
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.Time
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.concurrent.atomic.AtomicInteger

/**
 * Logger (§S11; port of packages/js/core/src/player/logger.ts): structured records in a ring buffer, mirrored to
 * the platform console when logging.console is on, with redaction by logging.redact.
 *
 * Rules (as in the TS module):
 *  - A record is kept when its level is at or above the current threshold (logging.level, or the level set with
 *    diagnostics.setLogLevel()); the same threshold applies to the console.
 *  - The ring buffer keeps at most logging.ringBufferSize records and at most 512 KiB (UTF-16 length of the JSON
 *    form as the size estimate); the oldest records are dropped first.
 *  - Redaction: an object member whose name contains one of the logging.redact strings (case-insensitive) is
 *    replaced by "[redacted]"; in every string (msg included) the values of URL query parameters and of
 *    `name=value` pairs whose name contains one of them are replaced by "[redacted]". Binary values (ByteArray:
 *    DRM challenges and licenses) are logged as {size, sha256}.
 *  - `seq` is per process: every player shares the counter (schemas/diagnostics/log-record.schema.json).
 */
public class Logger(
    private val clock: Clock,
    /** Platform console. */
    private val sink: LogSink,
    /** Every stored record (harness log capture, crash reporting). */
    private val onRecord: ((LogRecord) -> Unit)? = null,
    private val playerId: () -> String? = { null },
    private val sessionId: () -> String? = { null },
) {
    private var level: String = LogLevels.WARN
    private var configuredLevel: String = LogLevels.WARN
    private var levelOverridden = false
    private var console = false
    private var capacity = 2000
    private var patterns: List<String> = DEFAULT_REDACT
    private val buffer = ArrayDeque<Pair<LogRecord, Int>>()
    private var bytes = 0

    /** Applies the logging section (§S4.6 hot). */
    public fun configure(section: JsonObject) {
        section["level"].asString()?.takeIf { LogLevels.isLevel(it) }?.let { configuredLevel = it }
        if (!levelOverridden) level = configuredLevel
        console = section["console"].asBoolean() == true
        section["ringBufferSize"].asNumber()?.takeIf { it > 0 }?.let { capacity = Math.floor(it).toInt() }
        section["redact"].asArray()?.let { arr -> patterns = arr.mapNotNull { it.asString() } }
        trim()
    }

    /** diagnostics.setLogLevel(): overrides logging.level until the player is destroyed. */
    public fun setLevel(l: String) {
        level = l
        levelOverridden = true
    }

    public fun getLevel(): String = level

    public val redactPatterns: List<String> get() = patterns

    public fun enabled(level: String): Boolean = LogLevels.index(level) >= LogLevels.index(this.level)

    public fun redactUrl(url: String): String = redactText(url, patterns)

    /** Logs a record; [data] may be a JsonObject, a Map, a ByteArray or any value (redacted as described). */
    public fun log(level: String, cat: String, msg: String, data: Any? = null): LogRecord? {
        if (!enabled(level)) return null
        val d = if (data == null) JsonObject(emptyMap()) else redactValue(data, patterns)
        val rec = LogRecord(
            ts = Time.isoMs(clock.wallNow()),
            monoMs = maxOf(0.0, Math.floor(clock.now())),
            level = level,
            cat = cat,
            msg = redactText(msg.ifEmpty { "(empty)" }, patterns),
            data = d as? JsonObject ?: JsonObject(mapOf("value" to d)),
            sessionId = sessionId(),
            seq = SEQ.incrementAndGet(),
            playerId = playerId()?.takeIf { it.isNotEmpty() },
        )
        val size = rec.toJson().toString().length
        buffer.addLast(rec to size)
        bytes += size
        trim()
        if (console) {
            try {
                sink.write(rec)
            } catch (_: Exception) {
                // console failures are ignored
            }
        }
        onRecord?.invoke(rec)
        return rec
    }

    private fun trim() {
        while (buffer.isNotEmpty() && (buffer.size > capacity || bytes > RING_BUFFER_MAX_BYTES)) {
            bytes -= buffer.removeFirst().second
        }
    }

    /** The newest [n] records (all when null), oldest first. */
    public fun records(n: Double? = null): List<LogRecord> {
        val all = buffer.map { it.first }
        if (n == null || !n.isFinite()) return all
        val k = maxOf(0, Math.floor(n).toInt())
        return if (k == 0) emptyList() else all.takeLast(k)
    }

    public companion object {
        public val DEFAULT_REDACT: List<String> = listOf("authorization", "cookie", "token", "hdnts", "spc", "ckc", "challenge", "pin", "x-dt-custom-data", "x-axdrm-message", "customdata")
        public const val RING_BUFFER_MAX_BYTES: Int = 512 * 1024
        public const val REDACTED: String = "[redacted]"
        private val SEQ = AtomicInteger(0)

        /** Next per-process sequence number (§S11 seq). */
        public fun nextLogSeq(): Int = SEQ.incrementAndGet()

        private fun matches(name: String, patterns: List<String>): Boolean {
            val n = name.lowercase()
            return patterns.any { it.isNotEmpty() && n.contains(it.lowercase()) }
        }

        private val PAIR = Regex("([?&;#\\s,]|^)([^=&?#;\\s,\"'<>]+)=([^&?#;\\s,\"'<>]*)")

        /** Redacts the values of `name=value` pairs (URL query parameters, cookies, form bodies) whose name matches. */
        public fun redactText(text: String, patterns: List<String>): String {
            if (patterns.isEmpty() || text.indexOf('=') < 0) return text
            return PAIR.replace(text) { m ->
                val pre = m.groupValues[1]
                val name = m.groupValues[2]
                if (matches(name, patterns)) "$pre$name=$REDACTED" else m.value
            }
        }

        /** Deep redaction of a log data value (see the class rules). */
        public fun redactValue(v: Any?, patterns: List<String>, depth: Int = 0): JsonElement {
            if (depth > 12) return JsonPrimitive("[depth]")
            return when (v) {
                null, JsonNull -> JsonNull
                is String -> JsonPrimitive(redactText(v, patterns))
                is JsonPrimitive -> if (v.isString) JsonPrimitive(redactText(v.content, patterns)) else v.asNumber()?.let { jsonNum(it) } ?: v
                is Double -> jsonNum(v)
                is Float -> jsonNum(v.toDouble())
                is Number -> JsonPrimitive(v)
                is Boolean -> JsonPrimitive(v)
                is ByteArray -> JsonObject(linkedMapOf("size" to JsonPrimitive(v.size), "sha256" to JsonPrimitive(Encoding.hex(Digest.sha256(v)))))
                is JsonArray -> JsonArray(v.map { redactValue(it, patterns, depth + 1) })
                is List<*> -> JsonArray(v.map { redactValue(it, patterns, depth + 1) })
                is Throwable -> JsonObject(linkedMapOf("name" to JsonPrimitive(v::class.java.simpleName), "message" to JsonPrimitive(redactText(v.message ?: "", patterns))))
                is JsonObject -> JsonObject(LinkedHashMap<String, JsonElement>().also { out ->
                    for ((k, x) in v) out[k] = if (matches(k, patterns)) JsonPrimitive(REDACTED) else redactValue(x, patterns, depth + 1)
                })
                is Map<*, *> -> JsonObject(LinkedHashMap<String, JsonElement>().also { out ->
                    for ((k, x) in v) {
                        val key = k.toString()
                        out[key] = if (matches(key, patterns)) JsonPrimitive(REDACTED) else redactValue(x, patterns, depth + 1)
                    }
                })
                else -> JsonPrimitive(v.toString())
            }
        }
    }
}
