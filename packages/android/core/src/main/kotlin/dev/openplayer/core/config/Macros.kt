package dev.openplayer.core.config

import dev.openplayer.core.clock.ClockTimeoutException
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.Ids
import dev.openplayer.core.util.JsNumber
import dev.openplayer.core.util.Time

/**
 * Macro expansion (§S4.5, Appendix C6/C16; port of packages/js/core/src/config/macros.ts).
 *
 * Grammar: `${` name `}` or `${` name `|` rest `}`; `$${` produces a literal `${`. The body ends at the first
 * `}`. Names are <namespace>.<key>, token:<provider> or one of the generators random, nonce, uuid. After the
 * first `|`, segments equal to a filter name are filters, applied left to right; the first segment that is not
 * a filter name starts the fallback, which is the rest of the body verbatim. The fallback is used, verbatim and
 * without filters or URL encoding, when the value is missing or empty.
 *
 * Exact rules (see the TS module and conformance/README.md "Rules made exact in G0"):
 *  - missing value without fallback → 7004; an empty string without fallback is a resolved empty value;
 *  - inside a URL the final value is percent-encoded once unless the chain contains `raw` or `urlencode`;
 *  - identifier macros in a URL raise 7004 unless the chain contains `sha256`, whether or not a value exists;
 *  - subscriber.* and overlay.* resolve only in overlay text, challenge.* only in DRM request templates;
 *  - an unterminated `${` or an invalid name is unresolved (7004);
 *  - generators always use the platform CSPRNG (never the seeded generator);
 *  - token providers are called once per distinct provider per request with ctx.url = the URL expanded with
 *    every non-token macro; a provider that fails or takes longer than 5 s raises 7009 (fallback unused);
 *  - numbers are written as ECMAScript Number::toString, booleans true/false, lists joined with ",".
 */
public object Macros {
    public val FILTERS: List<String> = listOf("urlencode", "raw", "sha256", "base64url", "lower", "upper")

    public val IDENTIFIER_MACROS: List<String> = listOf(
        "user.id", "user.profileId", "user.subscriberId", "user.householdId", "device.id", "session.id",
    )

    public val GENERATORS: List<String> = listOf("random", "nonce", "uuid")

    private val NAME_RE = Regex("^(?:[A-Za-z0-9_]+\\.[A-Za-z0-9_]+|token:[A-Za-z0-9_.-]+|random|nonce|uuid)$")

    public sealed class Part {
        public data class Text(val text: String) : Part()
        public data class Macro(val raw: String, val name: String, val filters: List<String>, val fallback: String?, val valid: Boolean) : Part()
    }

    /** Splits a template into literal text and macros; never throws. */
    public fun parse(template: String): List<Part> {
        val parts = mutableListOf<Part>()
        val text = StringBuilder()
        var i = 0
        while (i < template.length) {
            if (template.startsWith("$\${", i)) {
                text.append("\${")
                i += 3
                continue
            }
            if (template.startsWith("\${", i)) {
                val end = template.indexOf('}', i + 2)
                if (text.isNotEmpty()) parts.add(Part.Text(text.toString()))
                text.setLength(0)
                if (end < 0) {
                    parts.add(Part.Macro(template.substring(i), template.substring(i + 2), emptyList(), null, false))
                    i = template.length
                    break
                }
                parts.add(parseBody(template.substring(i, end + 1), template.substring(i + 2, end)))
                i = end + 1
                continue
            }
            text.append(template[i])
            i++
        }
        if (text.isNotEmpty()) parts.add(Part.Text(text.toString()))
        return parts
    }

    private fun parseBody(raw: String, body: String): Part.Macro {
        val bar = body.indexOf('|')
        val name = if (bar < 0) body else body.substring(0, bar)
        val filters = mutableListOf<String>()
        var fallback: String? = null
        if (bar >= 0) {
            var rest = body.substring(bar + 1)
            while (true) {
                val next = rest.indexOf('|')
                val seg = if (next < 0) rest else rest.substring(0, next)
                if (seg in FILTERS) {
                    filters.add(seg)
                    if (next < 0) break
                    rest = rest.substring(next + 1)
                    continue
                }
                fallback = rest
                break
            }
        }
        return Part.Macro(raw, name, filters, fallback, NAME_RE.matches(name))
    }

    public fun hasMacros(template: String): Boolean = parse(template).any { it is Part.Macro }

    /** Names of the token providers referenced by a template, in order of first use. */
    public fun tokenNames(template: String): List<String> {
        val out = mutableListOf<String>()
        for (p in parse(template)) {
            if (p is Part.Macro && p.valid && p.name.startsWith("token:")) {
                val n = p.name.substring(6)
                if (n !in out) out.add(n)
            }
        }
        return out
    }

    /** Identifier macros used in a URL template without |sha256 (§S4.5, §S17.5). */
    public fun identifierViolations(template: String): List<String> =
        parse(template).filterIsInstance<Part.Macro>().filter { it.name in IDENTIFIER_MACROS && "sha256" !in it.filters }.map { it.raw }

    private fun stringify(v: Any?): String? = when (v) {
        null -> null
        is List<*> -> v.joinToString(",") { x -> if (x is Number) JsNumber.toString(x.toDouble()) else x.toString() }
        is Double -> if (v.isFinite()) JsNumber.toString(v) else null
        is Float -> if (v.isFinite()) JsNumber.toString(v.toDouble()) else null
        is Number -> JsNumber.toString(v.toDouble())
        is Boolean -> if (v) "true" else "false"
        else -> v.toString()
    }

    private fun lookup(name: String, ctx: ExpandContext, rt: MacroRuntime): Pair<String?, Boolean> {
        when (name) {
            "random" -> {
                val b = rt.randomBytes(4)
                val v = ((b[0].toLong() and 0xFF) shl 24) or ((b[1].toLong() and 0xFF) shl 16) or ((b[2].toLong() and 0xFF) shl 8) or (b[3].toLong() and 0xFF)
                return v.toString() to true
            }
            "nonce" -> return Encoding.base64url(rt.randomBytes(16)) to true
            "uuid" -> return Ids.uuidv4(rt.randomBytes(16)) to true
        }
        val dot = name.indexOf('.')
        val ns = name.substring(0, dot)
        val key = name.substring(dot + 1)
        if ((ns == "subscriber" || ns == "overlay") && !ctx.overlayText) return null to false
        if (ns == "challenge" && !ctx.drmTemplate) return null to false
        if (ns == "time") {
            val now = rt.wallNow()
            return when (key) {
                "now" -> Time.isoMs(now) to true
                "epochMs" -> Math.floor(now).toLong().toString() to true
                "date" -> (rt.localDate?.invoke(now) ?: Time.isoMs(now).substring(0, 10)) to true
                else -> null to true
            }
        }
        val table = ctx.values[ns] ?: return null to true
        if (!table.containsKey(key)) return null to true
        return stringify(table[key]) to true
    }

    private fun applyFilters(value: String, filters: List<String>): String {
        var v = value
        for (f in filters) {
            v = when (f) {
                "sha256" -> Digest.sha256Hex(v)
                "base64url" -> Encoding.base64url(Encoding.utf8(v))
                "lower" -> v.lowercase()
                "upper" -> v.uppercase()
                "urlencode" -> Encoding.encodeUriComponentStrict(v)
                else -> v
            }
        }
        return v
    }

    /** Expands one template; throws [MacroException] (7004) when a macro cannot be resolved. */
    public fun expand(template: String, ctx: ExpandContext, rt: MacroRuntime): String {
        val out = StringBuilder()
        for (part in parse(template)) {
            if (part is Part.Text) {
                out.append(part.text)
                continue
            }
            part as Part.Macro
            if (!part.valid) throw MacroException(7004, "invalid-macro", part.raw, "invalid macro ${part.raw}")
            if (ctx.kind == ExpandKind.URL && part.name in IDENTIFIER_MACROS && "sha256" !in part.filters) {
                throw MacroException(7004, "identifier-in-url", part.raw, "identifier macro ${part.raw} in a URL must be hashed with |sha256")
            }
            val value: String?
            if (part.name.startsWith("token:")) {
                if (ctx.keepTokens) {
                    out.append(part.raw)
                    continue
                }
                value = ctx.tokens[part.name.substring(6)]
            } else {
                val (v, allowed) = lookup(part.name, ctx, rt)
                if (!allowed) throw MacroException(7004, "namespace-not-allowed", part.raw, "macro ${part.raw} is not available in this context")
                value = v
            }
            if (value == null || value.isEmpty()) {
                if (part.fallback != null) {
                    out.append(part.fallback)
                    continue
                }
                if (value == null) throw MacroException(7004, "unresolved", part.raw, "macro ${part.raw} is unresolved")
            }
            var v = applyFilters(value, part.filters)
            if (ctx.kind == ExpandKind.URL && "raw" !in part.filters && "urlencode" !in part.filters) v = Encoding.encodeUriComponentStrict(v)
            out.append(v)
        }
        return out.toString()
    }

    /**
     * Builds a request from templates (§S4.5): URL macros are percent-encoded, header and body macros are
     * inserted unchanged. Order: (1) identifier check of the URL; (2) every non-token macro of the URL is
     * expanded, token macros kept, giving ctx.url; (3) each distinct provider is awaited once; (4) URL, headers
     * and body are expanded with the token values. Any [MacroException] means the request must not be sent.
     */
    public suspend fun expandRequest(tpl: RequestTemplate, opts: RequestExpandOptions, rt: MacroRuntime): ExpandedRequest {
        val ids = identifierViolations(tpl.url)
        if (ids.isNotEmpty()) throw MacroException(7004, "identifier-in-url", ids[0], "identifier macro ${ids[0]} in a URL must be hashed with |sha256")
        val names = mutableListOf<String>()
        for (t in listOf(tpl.url) + tpl.headers.values + listOf(tpl.body ?: "") + tpl.texts) for (n in tokenNames(t)) if (n !in names) names.add(n)
        val ctxUrl = expand(tpl.url, ExpandContext(ExpandKind.URL, opts.values, keepTokens = true, drmTemplate = opts.drmTemplate), rt)
        val tokens = LinkedHashMap<String, String>()
        for (n in names) {
            val provider = opts.tokenProviders[n] ?: continue
            val ctx = TokenContext(opts.purpose, ctxUrl, opts.contentId, opts.keySystem, opts.refresh)
            try {
                val timeout = opts.timeout
                val v = if (timeout != null) timeout(opts.tokenTimeoutMs, "token provider $n timed out after ${JsNumber.toString(opts.tokenTimeoutMs)} ms") { provider(ctx) }
                else provider(ctx)
                tokens[n] = v
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: ClockTimeoutException) {
                throw MacroException(7009, "token-failed", "\${token:$n}", e.message ?: "timeout")
            } catch (e: Exception) {
                throw MacroException(7009, "token-failed", "\${token:$n}", e.message ?: e.toString())
            }
        }
        val base = ExpandContext(ExpandKind.URL, opts.values, tokens = tokens, drmTemplate = opts.drmTemplate)
        val url = expand(tpl.url, base, rt)
        val headers = LinkedHashMap<String, String>()
        for ((k, v) in tpl.headers) headers[k] = expand(v, base.copy(kind = ExpandKind.TEXT), rt)
        val body = tpl.body?.let { expand(it, base.copy(kind = ExpandKind.TEXT), rt) }
        val texts = tpl.texts.map { expand(it, base.copy(kind = ExpandKind.TEXT), rt) }
        return ExpandedRequest(url, headers, body, names.filter { it in tokens }, texts)
    }
}

public class MacroException(
    public val code: Int,
    public val reason: String,
    public val macro: String,
    message: String,
) : Exception(message)

/** Values of the static namespaces: namespace → key → String, Number, Boolean, List or null. */
public typealias MacroValues = Map<String, Map<String, Any?>>

public class MacroRuntime(
    /** Platform CSPRNG. */
    public val randomBytes: (Int) -> ByteArray = Ids::randomBytes,
    /** Wall-clock epoch milliseconds (virtual under the harness). */
    public val wallNow: () -> Double,
    /** YYYY-MM-DD of an instant in the device time zone; defaults to UTC. */
    public val localDate: ((Double) -> String)? = null,
)

public enum class ExpandKind { URL, TEXT }

public data class ExpandContext(
    val kind: ExpandKind,
    val values: MacroValues,
    /** Overlay text may use subscriber.* and overlay.*. */
    val overlayText: Boolean = false,
    /** DRM request templates may use challenge.*. */
    val drmTemplate: Boolean = false,
    /** Token values already obtained for this request, by provider name. */
    val tokens: Map<String, String> = emptyMap(),
    /** Leave token macros as written (used to build ctx.url for providers). */
    val keepTokens: Boolean = false,
)

/** Context handed to a token provider (§S4.5, §S2.1 TokenProvider). */
/** `refresh` is true when the player asks again after a 401/403 from a license server (§S6.4 step 5). */
public data class TokenContext(val purpose: String, val url: String, val contentId: String? = null, val keySystem: String? = null, val refresh: Boolean = false)

/** A token provider: a suspend function returning the token (§S2.3: suspend fun). */
public typealias TokenProvider = suspend (TokenContext) -> String

/** `texts`: further text templates expanded with the same tokens (the string values of a JSON body template). */
public data class RequestTemplate(val url: String, val headers: Map<String, String> = emptyMap(), val body: String? = null, val texts: List<String> = emptyList())

public data class ExpandedRequest(val url: String, val headers: Map<String, String>, val body: String?, val tokensUsed: List<String>, val texts: List<String> = emptyList())

public class RequestExpandOptions(
    public val purpose: String,
    public val values: MacroValues,
    public val contentId: String? = null,
    public val keySystem: String? = null,
    public val drmTemplate: Boolean = false,
    public val tokenProviders: Map<String, TokenProvider> = emptyMap(),
    /** Passed to the providers as ctx.refresh (the retry after a 401/403, §S6.4 step 5). */
    public val refresh: Boolean = false,
    /** Races a provider call against a timer (the 5 s provider timeout); null disables the timeout. */
    public val timeout: (suspend (ms: Double, message: String, block: suspend () -> String) -> String)? = null,
    public val tokenTimeoutMs: Double = 5000.0,
)
