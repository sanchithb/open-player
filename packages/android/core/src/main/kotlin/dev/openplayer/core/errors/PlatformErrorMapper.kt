package dev.openplayer.core.errors

import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

/**
 * Platform error mapping (§S13.2; port of packages/js/core/src/errors/mapping.ts), evaluated as
 * schemas/errors/README.md "Platform mappings" defines for schemas/errors/platform-mappings.json:
 *  1. `common` in array order; the first rule whose conditions all hold gives the code;
 *  2. otherwise the `rows` of the source in array order; the first row whose platformCode matches (exact, a
 *     prefix ending in "*", or "*" alone for any code of the source) and whose conditions all hold;
 *  3. otherwise the source's fallbackCode; 4. a null code means no error is raised.
 * Conditions (all must hold; an unknown input never holds): httpStatus, httpStatusRange {min, max},
 * requestType, fatal, online, codecSupported, reasonHeader (case-insensitive).
 * Severity: the catalogue severity, escalated to fatal for 1002–1004 when requestType is "manifest".
 */
public data class MappingSource(val id: String, val namespaces: List<String>, val fallbackCode: Int?)

public data class MappingConditions(
    val httpStatus: List<Int>? = null,
    val httpStatusRange: Pair<Double, Double>? = null,
    val requestType: List<String>? = null,
    val fatal: Boolean? = null,
    val online: Boolean? = null,
    val codecSupported: Boolean? = null,
    val reasonHeader: String? = null,
)

public data class MappingRule(
    val id: String,
    val source: String? = null,
    val platformCode: String? = null,
    val conditions: MappingConditions? = null,
    val code: Int?,
    val normative: Boolean? = null,
)

public data class MapContext(
    val requestType: String? = null,
    val fatal: Boolean? = null,
    val online: Boolean? = null,
    val codecSupported: Boolean? = null,
    val reasonHeader: String? = null,
)

public data class MapInput(
    val source: String,
    /** Namespaced code, e.g. media3:2004. */
    val platformCode: String,
    val httpStatus: Int? = null,
    val context: MapContext? = null,
)

public data class MapOutcome(
    /** "common" | "row" | "fallback" | "unknown-source" | "namespace-mismatch". */
    val via: String,
    val rule: MappingRule?,
    /** null when the native error is ignored (code null) or could not be mapped. */
    val code: Int?,
    val error: OpenPlayerException? = null,
)

public class PlatformErrorMapper(
    public val sources: List<MappingSource>,
    public val common: List<MappingRule>,
    public val rows: List<MappingRule>,
) {
    public fun sourceIds(): List<String> = sources.map { it.id }

    private fun holds(c: MappingConditions?, input: MapInput): Boolean {
        if (c == null) return true
        val ctx = input.context ?: MapContext()
        if (c.httpStatus != null && (input.httpStatus == null || input.httpStatus !in c.httpStatus)) return false
        if (c.httpStatusRange != null && (input.httpStatus == null || input.httpStatus < c.httpStatusRange.first || input.httpStatus > c.httpStatusRange.second)) return false
        if (c.requestType != null && (ctx.requestType == null || ctx.requestType !in c.requestType)) return false
        if (c.fatal != null && ctx.fatal != c.fatal) return false
        if (c.online != null && ctx.online != c.online) return false
        if (c.codecSupported != null && ctx.codecSupported != c.codecSupported) return false
        if (c.reasonHeader != null && (ctx.reasonHeader == null || !ctx.reasonHeader.equals(c.reasonHeader, ignoreCase = true))) return false
        return true
    }

    private fun codeMatches(pattern: String?, platformCode: String, source: MappingSource): Boolean {
        if (pattern == null || pattern == "*") return source.namespaces.any { platformCode.startsWith("$it:") }
        if (pattern.endsWith("*")) return platformCode.startsWith(pattern.dropLast(1))
        return pattern == platformCode
    }

    /** Evaluates the table (steps 1–4). */
    public fun resolve(input: MapInput): MapOutcome {
        val source = sources.firstOrNull { it.id == input.source } ?: return MapOutcome("unknown-source", null, null)
        if (source.namespaces.none { input.platformCode.startsWith("$it:") }) return MapOutcome("namespace-mismatch", null, null)
        for (r in common) if (holds(r.conditions, input)) return MapOutcome("common", r, r.code)
        for (r in rows) {
            if (r.source != input.source) continue
            if (codeMatches(r.platformCode, input.platformCode, source) && holds(r.conditions, input)) return MapOutcome("row", r, r.code)
        }
        return MapOutcome("fallback", null, source.fallbackCode)
    }

    /** Maps and builds the error object (§S13.1). */
    public fun map(input: MapInput, catalogue: ErrorCatalogue, runtime: ErrorRuntime? = null): MapOutcome {
        val r = resolve(input)
        val code = r.code ?: return r
        val entry = catalogue.get(code)
        var severity = entry.severity
        if (code in 1002..1004 && input.context?.requestType == "manifest") severity = "fatal"
        val via = if (r.rule != null) "${r.via} rule ${r.rule.id}" else r.via
        val extras = ErrorExtras(
            platformCode = input.platformCode,
            severity = severity,
            message = "${input.platformCode} mapped by $via to ${entry.name}",
            httpStatus = input.httpStatus,
        )
        return r.copy(error = OpenPlayerException(entry, extras, runtime))
    }

    public companion object {
        public fun fromDocument(doc: JsonElement?): PlatformErrorMapper {
            val o = doc as? JsonObject ?: return PlatformErrorMapper(emptyList(), emptyList(), emptyList())
            val sources = o["sources"].asArray()?.mapNotNull { s ->
                val so = s as? JsonObject ?: return@mapNotNull null
                val id = so["id"].asString() ?: return@mapNotNull null
                MappingSource(id, so["namespaces"].asArray()?.mapNotNull { it.asString() } ?: emptyList(), so["fallbackCode"].asNumber()?.toInt())
            } ?: emptyList()
            fun rule(r: JsonElement): MappingRule? {
                val ro = r as? JsonObject ?: return null
                val id = ro["id"].asString() ?: return null
                val codeEl = ro["code"]
                if (codeEl !is JsonNull && codeEl.asNumber() == null) return null
                val c = ro["conditions"] as? JsonObject
                return MappingRule(
                    id = id,
                    source = ro["source"].asString(),
                    platformCode = ro["platformCode"].asString(),
                    conditions = c?.let {
                        MappingConditions(
                            httpStatus = it["httpStatus"].asArray()?.mapNotNull { x -> x.asNumber()?.toInt() },
                            httpStatusRange = (it["httpStatusRange"] as? JsonObject)?.let { rg ->
                                (rg["min"].asNumber() ?: Double.NaN) to (rg["max"].asNumber() ?: Double.NaN)
                            },
                            requestType = it["requestType"].asArray()?.mapNotNull { x -> x.asString() },
                            fatal = it["fatal"].asBoolean(),
                            online = it["online"].asBoolean(),
                            codecSupported = it["codecSupported"].asBoolean(),
                            reasonHeader = it["reasonHeader"].asString(),
                        )
                    },
                    code = codeEl.asNumber()?.toInt(),
                    normative = ro["normative"].asBoolean(),
                )
            }
            val common = o["common"].asArray()?.mapNotNull(::rule) ?: emptyList()
            val rows = o["rows"].asArray()?.mapNotNull(::rule) ?: emptyList()
            return PlatformErrorMapper(sources, common, rows)
        }
    }
}
