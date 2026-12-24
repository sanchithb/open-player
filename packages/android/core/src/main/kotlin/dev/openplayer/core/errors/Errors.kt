package dev.openplayer.core.errors

import dev.openplayer.core.util.Digest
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

/**
 * Error objects and the catalogue (§S13.1, §S13.3, §S13.5; port of packages/js/core/src/errors/error.ts).
 * The full catalogue is schemas/errors/catalogue.json ([ErrorCatalogue.fromDocument]); a built-in table covers
 * the codes the core raises itself. The JSON form is exactly the closed OpenPlayerErrorObject
 * (schemas/errors/error-object.schema.json).
 */
public data class CatalogueEntry(
    val code: Int,
    val name: String,
    val category: String,
    /** Primary severity. */
    val severity: String,
    val severities: List<String>? = null,
    val retryable: Boolean? = null,
    val autoRetry: Boolean? = null,
    val userMessageKey: String? = null,
)

public object ErrorCodes {
    /** Codes that playback.autoRetry retries (§S13.4). */
    public val AUTO_RETRY_CODES: List<Int> = listOf(1001, 1002, 1003, 1007, 2004, 3005, 4003, 4021)

    /** End-user message key of a code (§S13.5). */
    public fun userMessageKeyFor(code: Int): String = when {
        code == 1001 -> "error.offline"
        code in listOf(1002, 1003, 1004, 1007, 2004, 3005, 4003, 4021) -> "error.network"
        code == 1008 -> "error.region"
        code in listOf(2002, 2003, 3002, 4001, 9001) -> "error.unsupported"
        code == 4010 -> "error.output"
        code == 4020 -> "error.concurrency"
        code == 4030 -> "error.entitlement"
        code in 4000..4999 -> "error.drm"
        code == 7012 -> "error.blocked"
        else -> "error.generic"
    }

    /** Category by range (schemas/errors/README.md). */
    public fun categoryFor(code: Int): String = when {
        code < 2000 -> "network"
        code < 3000 -> "manifest"
        code < 4000 -> "media"
        code < 5000 -> "drm"
        code < 6000 -> "ads"
        code < 6100 -> "overlay"
        code < 7000 -> "command"
        code <= 7007 -> "config"
        code == 7008 -> "platform"
        code < 8000 -> "security"
        code < 8004 -> "analytics"
        code < 9000 -> "storage"
        else -> "platform"
    }

    internal val CATEGORIES = setOf("network", "manifest", "media", "drm", "ads", "overlay", "command", "config", "security", "analytics", "storage", "platform")
    internal val SEVERITIES = setOf("fatal", "recoverable", "warning")

    /** Codes raised by the core modules (§S13.3), used when catalogue.json is not available. */
    internal val BUILTIN: List<CatalogueEntry> = listOf(
        CatalogueEntry(1002, "HTTP_ERROR", "network", "recoverable", listOf("recoverable", "fatal"), true),
        CatalogueEntry(1003, "REQUEST_TIMEOUT", "network", "recoverable", listOf("recoverable", "fatal"), true),
        CatalogueEntry(2009, "SOURCE_NOT_FOUND", "manifest", "fatal", null, false),
        CatalogueEntry(3003, "MEDIA_PIPELINE_ERROR", "media", "recoverable", listOf("recoverable", "fatal"), true),
        CatalogueEntry(3005, "STALL_UNRECOVERABLE", "media", "fatal", null, true),
        CatalogueEntry(6004, "OVERLAY_INVALID", "overlay", "warning", null, false),
        CatalogueEntry(6006, "OVERLAY_FINGERPRINT_TOO_SHORT", "overlay", "warning", null, false),
        CatalogueEntry(6008, "OVERLAY_LAYOUT_FALLBACK", "overlay", "warning", null, false),
        CatalogueEntry(7001, "CONFIG_INVALID", "config", "fatal", listOf("fatal", "recoverable"), false),
        CatalogueEntry(7003, "CONFIG_FETCH_FAILED", "config", "recoverable", listOf("recoverable", "fatal"), true),
        CatalogueEntry(7004, "CONFIG_MACRO_UNRESOLVED", "config", "warning", listOf("warning", "fatal"), false),
        CatalogueEntry(7005, "CONFIG_VERSION_UNSUPPORTED", "config", "recoverable", listOf("recoverable", "fatal"), false),
        CatalogueEntry(7006, "CONFIG_KEY_LOCKED", "config", "warning", null, false),
        CatalogueEntry(7009, "TOKEN_PROVIDER_FAILED", "security", "fatal", listOf("fatal", "warning"), true),
        CatalogueEntry(9003, "CAPABILITY_MISSING", "platform", "warning", null, false),
        CatalogueEntry(9004, "OVERLAY_SCOPE_DOWNGRADED", "platform", "warning", null, false),
        CatalogueEntry(9005, "AUTOPLAY_BLOCKED", "platform", "recoverable", null, true),
        CatalogueEntry(9009, "OPERATION_ABORTED", "platform", "warning", null, false),
        CatalogueEntry(9010, "INVALID_STATE", "platform", "warning", null, false),
    )
}

public class ErrorCatalogue(entries: Iterable<CatalogueEntry> = emptyList(), public val complete: Boolean = false) {
    private val byCode = LinkedHashMap<Int, CatalogueEntry>()

    init {
        for (e in ErrorCodes.BUILTIN) byCode[e.code] = e
        for (e in entries) byCode[e.code] = e
    }

    public fun get(code: Int): CatalogueEntry =
        byCode[code] ?: CatalogueEntry(code, "UNKNOWN_$code", ErrorCodes.categoryFor(code), "warning")

    public fun has(code: Int): Boolean = byCode.containsKey(code)

    public companion object {
        /** Reads schemas/errors/catalogue.json ({ errors: [...] }); unknown members are ignored. */
        public fun fromDocument(doc: JsonElement?): ErrorCatalogue {
            val list: JsonArray = (doc as? JsonObject)?.get("errors").asArray() ?: doc.asArray() ?: JsonArray(emptyList())
            val entries = mutableListOf<CatalogueEntry>()
            for (r in list) {
                val o = r as? JsonObject ?: continue
                val code = o["code"].asNumber()?.toInt() ?: continue
                val name = o["name"].asString() ?: continue
                val severity = o["severity"].asString()?.takeIf { it in ErrorCodes.SEVERITIES } ?: "warning"
                entries.add(
                    CatalogueEntry(
                        code = code,
                        name = name,
                        category = o["category"].asString()?.takeIf { it in ErrorCodes.CATEGORIES } ?: ErrorCodes.categoryFor(code),
                        severity = severity,
                        severities = o["severities"].asArray()?.mapNotNull { it.asString()?.takeIf { s -> s in ErrorCodes.SEVERITIES } },
                        retryable = o["retryable"].asBoolean(),
                        autoRetry = o["autoRetry"].asBoolean(),
                        userMessageKey = o["userMessageKey"].asString(),
                    ),
                )
            }
            return ErrorCatalogue(entries, entries.isNotEmpty())
        }
    }
}

/** Runtime facts every error object carries (§S13.1), supplied by the player when an error is raised. */
public data class ErrorRuntime(
    /** Device wall-clock time as ISO-8601 with milliseconds. */
    val ts: String? = null,
    val sessionId: String? = null,
    /** First 4 base32 characters of SHA-256(lower-case session ID), or of the player ID without a session. */
    val supportSuffix: String? = null,
    val position: Double? = null,
)

/**
 * Optional members of one error occurrence. `position` is taken from the runtime unless [positionGiven] is
 * true (then `position`, possibly null, is used as is), mirroring `extras.position !== undefined` in TS.
 */
public data class ErrorExtras(
    val message: String? = null,
    val severity: String? = null,
    val platformCode: String? = null,
    val httpStatus: Int? = null,
    val url: String? = null,
    val vastCode: Int? = null,
    val keySystem: String? = null,
    val retryable: Boolean? = null,
    val attempts: Int? = null,
    val position: Double? = null,
    val positionGiven: Boolean = false,
    /** Machine-readable reason (guard id, locked pointer …); kept on the object, not in its JSON form. */
    val reason: String? = null,
    val cause: OpenPlayerException? = null,
    val causeMessage: String? = null,
) {
    /** A copy with an explicit position (the TS `{ ...extras, position }`). */
    public fun at(position: Double?): ErrorExtras = copy(position = position, positionGiven = true)
}

/**
 * The OpenPlayerError of §S13.1 (Kotlin mapping §S2.3: OpenPlayerException : Exception). `name` is the
 * catalogue name (e.g. CONFIG_KEY_LOCKED).
 */
public class OpenPlayerException(entry: CatalogueEntry, extras: ErrorExtras = ErrorExtras(), runtime: ErrorRuntime? = null) :
    Exception(if (!extras.message.isNullOrEmpty()) extras.message else entry.name) {
    public val code: Int = entry.code
    public val name: String = entry.name
    public val category: String = entry.category
    public val severity: String = extras.severity ?: entry.severity
    public val platformCode: String? = extras.platformCode
    public val httpStatus: Int? = extras.httpStatus
    public val url: String? = extras.url
    public val vastCode: Int? = extras.vastCode
    public val keySystem: String? = extras.keySystem
    public val retryable: Boolean = extras.retryable ?: entry.retryable ?: (entry.code in ErrorCodes.AUTO_RETRY_CODES)
    public val attempts: Int = extras.attempts ?: 0
    public val sessionId: String? = runtime?.sessionId
    public val position: Double? = if (extras.positionGiven) extras.position else runtime?.position
    public val ts: String = runtime?.ts ?: "1970-01-01T00:00:00.000Z"
    public val supportCode: String = "OP-" + entry.code.toString().padStart(4, '0') + (runtime?.supportSuffix?.takeIf { it.isNotEmpty() }?.let { "-$it" } ?: "")
    public val userMessageKey: String = entry.userMessageKey ?: ErrorCodes.userMessageKeyFor(entry.code)
    public val reason: String? = extras.reason
    public val causeError: OpenPlayerException? = extras.cause
    public val causeMessage: String? = extras.causeMessage

    /** JSON form: exactly the members of OpenPlayerErrorObject. */
    public fun toJson(): JsonObject {
        val o = LinkedHashMap<String, JsonElement>()
        o["code"] = JsonPrimitive(code)
        o["name"] = JsonPrimitive(name)
        o["category"] = JsonPrimitive(category)
        o["severity"] = JsonPrimitive(severity)
        o["message"] = JsonPrimitive(message ?: name)
        platformCode?.let { o["platformCode"] = JsonPrimitive(it) }
        httpStatus?.let { o["httpStatus"] = JsonPrimitive(it) }
        url?.let { o["url"] = JsonPrimitive(it) }
        vastCode?.let { o["vastCode"] = JsonPrimitive(it) }
        keySystem?.let { o["keySystem"] = JsonPrimitive(it) }
        o["retryable"] = JsonPrimitive(retryable)
        o["attempts"] = JsonPrimitive(attempts)
        o["sessionId"] = sessionId?.let { JsonPrimitive(it) } ?: JsonNull
        o["position"] = position?.let { jsonNum(it) } ?: JsonNull
        o["ts"] = JsonPrimitive(ts)
        o["supportCode"] = JsonPrimitive(supportCode)
        o["userMessageKey"] = JsonPrimitive(userMessageKey)
        when {
            causeError != null -> o["cause"] = causeError.toJson()
            causeMessage != null -> o["cause"] = JsonObject(mapOf("message" to JsonPrimitive(causeMessage)))
        }
        return JsonObject(o)
    }

    override fun toString(): String = "OpenPlayerException($code $name: $message)"

    public companion object {
        /** Support-code suffix of an id (session or player): first 4 base32 characters of sha256(lower-case id). */
        public fun supportSuffix(id: String): String = Digest.supportSuffix(id)
    }
}

/** Factory bound to a catalogue and to the player's runtime facts. */
public fun interface ErrorFactory {
    public fun make(code: Int, extras: ErrorExtras): OpenPlayerException
}

public fun errorFactory(catalogue: ErrorCatalogue, runtime: () -> ErrorRuntime? = { null }): ErrorFactory =
    ErrorFactory { code, extras -> OpenPlayerException(catalogue.get(code), extras, runtime()) }
