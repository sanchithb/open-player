package dev.openplayer.core.drm

import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/**
 * License message and response formats (§S6.4 steps 3 and 6; port of packages/js/core/src/drm/formats.ts): JSON
 * request templates, JSON response unwrapping, ClearKey requests and JWK sets, PlayReady key messages, Retry-After.
 * The rules made exact are the TypeScript module's (WEB-2).
 */
public class LicenseFormatException(message: String) : Exception(message)

/** Result of unwrapping a licence response. */
public class UnwrappedLicense(
    public val license: ByteArray,
    public val policyMaxHeight: Double? = null,
    public val fingerprintToken: String? = null,
    public val overlays: JsonArray? = null,
)

public object DrmFormats {
    /** Maximum delay honoured for Retry-After (§S6.4 step 5). */
    public const val RETRY_AFTER_MAX_MS: Double = 30000.0

    /** Statuses the pipeline retries: network errors (0), 408, 429 and 5xx. */
    public fun isRetryable(status: Int): Boolean = status == 0 || status == 408 || status == 429 || status in 500..599

    /** Retry-After (delta-seconds or HTTP-date) in ms, capped at 30 s; null when absent or invalid. */
    public fun retryAfterMs(headers: Map<String, String>, wallNow: Double): Double? {
        val v = headers.entries.lastOrNull { it.key.equals("retry-after", ignoreCase = true) }?.value?.trim() ?: return null
        val ms: Double = if (v.matches(Regex("^\\d+$"))) v.toDouble() * 1000.0 else {
            try {
                val t = java.time.ZonedDateTime.parse(v, java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli().toDouble()
                maxOf(0.0, t - wallNow)
            } catch (_: Exception) {
                return null
            }
        }
        return minOf(RETRY_AFTER_MAX_MS, maxOf(0.0, ms))
    }

    /** String leaves of a JSON template, depth first. */
    public fun templateStrings(t: JsonElement, out: MutableList<String> = mutableListOf()): List<String> {
        when (t) {
            is JsonPrimitive -> if (t.isString) out.add(t.content)
            is JsonArray -> for (x in t) templateStrings(x, out)
            is JsonObject -> for (x in t.values) templateStrings(x, out)
            else -> Unit
        }
        return out
    }

    /** The template with its string leaves replaced, in walk order, by `values`. */
    public fun fillTemplate(t: JsonElement, values: List<String>): JsonElement {
        var i = 0
        fun walk(x: JsonElement): JsonElement = when (x) {
            is JsonPrimitive -> if (x.isString) JsonPrimitive(values.getOrElse(i++) { "" }) else x
            is JsonArray -> JsonArray(x.map { walk(it) })
            is JsonObject -> JsonObject(x.mapValues { walk(it.value) })
            else -> x
        }
        return walk(t)
    }

    /** Value at a dot path, or null. */
    public fun atDotPath(doc: JsonElement?, path: String): JsonElement? {
        var cur: JsonElement? = doc
        for (seg in path.split(".")) {
            cur = when {
                cur is JsonArray && seg.matches(Regex("^\\d+$")) -> cur.getOrNull(seg.toInt())
                cur is JsonObject && cur.containsKey(seg) -> cur[seg]
                else -> return null
            }
        }
        return cur
    }

    /** §S6.4 step 6: raw, or JSON with path + encoding and the op.* extensions. */
    public fun unwrapLicense(body: ByteArray, response: JsonObject): UnwrappedLicense {
        if (response["format"].asString() != "json") return UnwrappedLicense(body)
        val doc = try {
            Json.parseToJsonElement(body.toString(Charsets.UTF_8))
        } catch (_: Exception) {
            throw LicenseFormatException("license response is not JSON")
        }
        val path = response["path"].asString() ?: ""
        val v = if (path.isNotEmpty()) atDotPath(doc, path) else null
        val encoding = response["encoding"].asString() ?: "base64"
        val license = when {
            v is JsonPrimitive && v.isString -> decode(v.content, encoding)
            v != null && v !is JsonNull && v !is JsonPrimitive && encoding == "raw" -> Encoding.utf8(v.toString())
            else -> throw LicenseFormatException("license response has no $encoding string at ${path.ifEmpty { "(no path)" }}")
        }
        val maxHeight = atDotPath(doc, "op.policy.maxHeight").asNumber()?.takeIf { it > 0 }
        val token = atDotPath(doc, "op.fingerprintToken").asString()
        val overlays = atDotPath(doc, response["overlaysPath"].asString() ?: "op.overlays") as? JsonArray
        return UnwrappedLicense(license, maxHeight, token, overlays)
    }

    private fun decode(value: String, encoding: String): ByteArray = when (encoding) {
        "hex" -> if (value.matches(Regex("^([0-9a-fA-F]{2})*$"))) Encoding.fromHex(value) else throw LicenseFormatException("license is not hex")
        "raw" -> Encoding.utf8(value)
        else -> try {
            Encoding.base64Decode(value.replace(Regex("\\s+"), ""))
        } catch (_: Exception) {
            throw LicenseFormatException("license is not $encoding")
        }
    }

    /** Key IDs (base64url) and type of a ClearKey licence request, or null. */
    public fun clearKeyRequestKids(message: ByteArray): Pair<List<String>, String>? = try {
        val doc = Json.parseToJsonElement(message.toString(Charsets.UTF_8)).jsonObject
        val kids = doc["kids"]!!.jsonArray.mapNotNull { it.asString() }.map { Encoding.base64url(Encoding.base64Decode(it)) }
        Pair(kids, doc["type"].asString() ?: "temporary")
    } catch (_: Exception) {
        null
    }

    /** A ClearKey JWK set for the requested key IDs from known keys (base64url); returns the licence and the keys found. */
    public fun clearKeyLicense(kids: List<String>, keys: Map<String, String>, type: String = "temporary"): Pair<ByteArray, Int> {
        val norm = LinkedHashMap<String, String>()
        for ((k, v) in keys) {
            try {
                norm[Encoding.base64url(Encoding.base64Decode(k))] = Encoding.base64url(Encoding.base64Decode(v))
            } catch (_: Exception) {
                // invalid inline key: ignored
            }
        }
        val out = mutableListOf<JsonObject>()
        for (kid in kids) {
            val k = norm[kid] ?: continue
            if (out.any { it["kid"].asString() == kid }) continue
            out.add(JsonObject(linkedMapOf("kty" to JsonPrimitive("oct"), "kid" to JsonPrimitive(kid), "k" to JsonPrimitive(k))))
        }
        val doc = JsonObject(linkedMapOf("keys" to JsonArray(out), "type" to JsonPrimitive(type)))
        return Pair(Encoding.utf8(doc.toString()), out.size)
    }

    /** Lower-case hex of a key ID given in hex (with or without dashes) or base64(url). */
    public fun kidHex(kid: String): String =
        if (kid.matches(Regex("^[0-9a-fA-F-]{32,36}$"))) kid.replace("-", "").lowercase()
        else try {
            Encoding.hex(Encoding.base64Decode(kid))
        } catch (_: Exception) {
            kid.lowercase()
        }

    /** EME PlayReady key message → (challenge body, HttpHeaders), or null when it is not one. */
    public fun unpackPlayReady(message: ByteArray): Pair<ByteArray, Map<String, String>>? {
        if (message.size < 4) return null
        val text = String(message, Charsets.UTF_16LE)
        if (!text.contains("PlayReadyKeyMessage")) return null
        val ch = Regex("<Challenge[^>]*>([\\s\\S]*?)</Challenge>").find(text) ?: return null
        val body = try {
            Encoding.base64Decode(ch.groupValues[1].trim())
        } catch (_: Exception) {
            return null
        }
        val headers = LinkedHashMap<String, String>()
        for (m in Regex("<HttpHeader>\\s*<name>([\\s\\S]*?)</name>\\s*<value>([\\s\\S]*?)</value>\\s*</HttpHeader>").findAll(text)) headers[m.groupValues[1].trim()] = m.groupValues[2].trim()
        return Pair(body, headers)
    }

    /** Content-Type default per key system for raw licence bodies (§S6.4 step 3). */
    public fun defaultContentType(keySystem: String): String = when (keySystem) {
        "clearkey" -> "application/json"
        "playready" -> "text/xml; charset=utf-8"
        else -> "application/octet-stream"
    }

    /** Host (with port) of a URL, or null. */
    public fun urlHost(url: String): String? = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://([^/?#@]*@)?([^/?#]+)").find(url)?.groupValues?.get(2)?.lowercase()

    /** Merges header maps; later maps win, names compared case-insensitively. */
    public fun mergeHeaders(vararg maps: Map<String, String>): LinkedHashMap<String, String> {
        val out = LinkedHashMap<String, String>()
        for (m in maps) for ((k, v) in m) {
            out.keys.filter { it.equals(k, ignoreCase = true) }.forEach { out.remove(it) }
            out[k] = v
        }
        return out
    }
}
