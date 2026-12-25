package dev.openplayer.core.drm

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.sleep
import dev.openplayer.core.config.MacroException
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.jsonNum
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.roundToLong

/** What request filters receive and return (§S6.4 step 4, DrmApi.setRequestFilter). */
public data class DrmRequest(
    val type: String,
    val keySystem: String,
    val messageType: String?,
    val url: String,
    val method: String,
    val headers: Map<String, String>,
    val body: ByteArray?,
    val attempt: Int,
)

/** What response filters receive and return. */
public data class DrmResponse(
    val type: String,
    val keySystem: String,
    val messageType: String?,
    val url: String,
    val status: Int,
    val headers: Map<String, String>,
    val body: ByteArray,
    val attempt: Int,
)

public typealias DrmRequestFilter = suspend (DrmRequest) -> DrmRequest
public typealias DrmResponseFilter = suspend (DrmResponse) -> DrmResponse

/** Options of one template expansion (§S4.5). */
public class ExpandOptions(
    public val purpose: String,
    public val keySystem: String? = null,
    public val contentId: String? = null,
    public val challenge: ByteArray? = null,
    /** The retry after a 401/403: token providers are asked for a fresh token. */
    public val refresh: Boolean = false,
)

public class Expanded(public val url: String, public val headers: Map<String, String>, public val texts: List<String>)

public interface PipelineDeps {
    public val clock: Clock
    /** Uniform in [0, 1) from the CSPRNG (backoff jitter). */
    public fun random(): Double
    /** Expands URL, header and text templates with fresh tokens; throws [MacroException] (7004/7009). */
    public suspend fun expand(url: String, headers: Map<String, String>, texts: List<String>, o: ExpandOptions): Expanded
    /** One request: returns for every HTTP status, throws for network failures and timeouts. */
    public suspend fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?, purpose: String, timeoutMs: Double): HttpResponse
    public fun requestFilters(): List<DrmRequestFilter>
    public fun responseFilters(): List<DrmResponseFilter>
    public fun emit(type: String, data: JsonObject)
    public fun log(level: String, message: String)
}

public class PipelineCall(
    public val type: String,
    public val keySystem: String,
    public val messageType: String?,
    public val purpose: String,
    /** URL templates: the primary one, then the failover URLs. */
    public val urls: List<String>,
    public val method: String,
    public val headers: Map<String, String>,
    /** A binary body sent unchanged … */
    public val bodyBytes: ByteArray? = null,
    /** … or a JSON template whose string values are macro templates. */
    public val bodyJson: JsonElement? = null,
    public val challenge: ByteArray? = null,
    public val contentId: String? = null,
    public val maxAttempts: Int,
    public val baseDelayMs: Double,
    public val timeoutMs: Double,
    /** Monotonic time of the CDM message (latencyMs origin). */
    public val started: Double,
    public val aborted: () -> Boolean = { false },
)

public class PipelineResult(public val status: Int, public val headers: Map<String, String>, public val body: ByteArray, public val attempts: Int, public val url: String, public val latencyMs: Double)

/** Why the pipeline failed: reason macro | http | network | filter | aborted. */
public class PipelineFailure(
    public val reason: String,
    message: String,
    public val status: Int?,
    public val attempts: Int,
    public val latencyMs: Double,
    public val url: String?,
    public val macroCode: Int? = null,
) : Exception(message)

/**
 * Transport of the license pipeline (§S6.4 steps 4 and 5; port of packages/js/core/src/drm/pipeline.ts): retries of
 * network errors, timeouts, 408, 429 and 5xx with baseDelayMs·2ⁿ × U(0.8, 1.2) or Retry-After (≤ 30 s); one token
 * refresh and retry for 401/403; failover URLs after maxAttempts; filters; drm:licenserequest/licenseresponse.
 */
public object LicensePipeline {
    public suspend fun run(call: PipelineCall, d: PipelineDeps): PipelineResult {
        val maxAttempts = max(1, call.maxAttempts)
        val isLicense = call.type == "license"
        val texts = call.bodyJson?.let { DrmFormats.templateStrings(it) } ?: emptyList()
        var total = 0
        var refreshed = false
        var lastStatus: Int? = null
        var lastUrl: String? = null
        var lastNet = ""
        fun latency(): Double = max(0.0, (d.clock.now() - call.started).roundToLong().toDouble())
        fun fail(reason: String, message: String, macroCode: Int? = null): PipelineFailure =
            PipelineFailure(reason, message, lastStatus, max(total, 1), latency(), lastUrl, macroCode)
        fun ev(vararg extra: Pair<String, JsonElement>): JsonObject {
            val m = LinkedHashMap<String, JsonElement>()
            m["keySystem"] = JsonPrimitive(call.keySystem)
            m["messageType"] = call.messageType?.let { JsonPrimitive(it) } ?: JsonNull
            for ((k, v) in extra) m[k] = v
            return JsonObject(m)
        }
        for (u in call.urls.indices) {
            var onUrl = 0
            var refreshNow = false
            while (true) {
                if (call.aborted()) throw fail("aborted", "superseded")
                onUrl++
                total++
                val expanded = try {
                    d.expand(call.urls[u], call.headers, texts, ExpandOptions(call.purpose, call.keySystem, call.contentId, call.challenge, refreshNow))
                } catch (e: MacroException) {
                    throw fail("macro", e.message ?: "macro error", e.code)
                }
                val body = if (call.bodyJson != null) Encoding.utf8(DrmFormats.fillTemplate(call.bodyJson, expanded.texts).toString()) else call.bodyBytes
                var req = DrmRequest(call.type, call.keySystem, call.messageType, expanded.url, call.method, LinkedHashMap(expanded.headers), body, total)
                try {
                    for (f in d.requestFilters()) req = f(req.copy(headers = LinkedHashMap(req.headers)))
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    throw fail("filter", "request filter failed: ${e.message ?: e}")
                }
                lastUrl = req.url
                if (isLicense) d.emit("drm:licenserequest", ev("attempt" to JsonPrimitive(total)))
                var status = 0
                var resp: DrmResponse? = null
                try {
                    val r = d.send(req.method, req.url, req.headers, req.body, call.purpose, call.timeoutMs)
                    resp = DrmResponse(call.type, call.keySystem, call.messageType, r.url.ifEmpty { req.url }, r.status, LinkedHashMap(r.headers), r.body, total)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    lastNet = e.message ?: e.toString()
                    d.log("warn", "${call.type} request failed: $lastNet")
                }
                if (resp != null) {
                    try {
                        for (f in d.responseFilters()) resp = f(resp!!.copy(headers = LinkedHashMap(resp!!.headers)))
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        throw fail("filter", "response filter failed: ${e.message ?: e}")
                    }
                    status = resp!!.status
                }
                lastStatus = status
                if (isLicense) d.emit("drm:licenseresponse", ev("attempt" to JsonPrimitive(total), "status" to JsonPrimitive(status), "latencyMs" to jsonNum(latency())))
                if (call.aborted()) throw fail("aborted", "superseded")
                val r = resp
                if (r != null && status in 200..299) return PipelineResult(status, r.headers, r.body, total, r.url, latency())
                if ((status == 401 || status == 403) && !refreshed) {
                    refreshed = true
                    refreshNow = true
                    onUrl--
                    d.log("info", "${call.type} request answered $status: refreshing the token and retrying once")
                    continue
                }
                refreshNow = false
                if (!DrmFormats.isRetryable(status)) throw fail("http", "${call.type} server answered $status")
                if (onUrl < maxAttempts) {
                    val ra = r?.let { DrmFormats.retryAfterMs(it.headers, d.clock.wallNow()) }
                    val delay = ra ?: (call.baseDelayMs * 2.0.pow(onUrl - 1) * (0.8 + 0.4 * d.random())).roundToLong().toDouble()
                    d.log("info", "${call.type} request ${if (status == 0) "failed" else "answered $status"}; retry in ${delay.toLong()} ms")
                    d.clock.sleep(delay)
                    continue
                }
                break
            }
        }
        val ls = lastStatus
        if (ls != null && ls != 0) throw fail("http", "${call.type} server answered $ls after retries and failover")
        throw fail("network", "${call.type} request failed after retries and failover: ${lastNet.ifEmpty { "network error" }}")
    }
}

// ---------------------------------------------------------------- JSON views for the Kotlin DrmApi filters

private fun headersJson(h: Map<String, String>): JsonObject = JsonObject(h.mapValues { JsonPrimitive(it.value) })

private fun headersOf(e: JsonElement?, fallback: Map<String, String>): Map<String, String> =
    (e as? JsonObject)?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.let { k to it.content } }?.toMap() ?: fallback

/** A request as the DrmApi filter sees it: {type, keySystem, messageType, url, method, headers, bodyBase64, attempt}. */
public fun drmRequestJson(r: DrmRequest): JsonObject = JsonObject(linkedMapOf(
    "type" to JsonPrimitive(r.type), "keySystem" to JsonPrimitive(r.keySystem), "messageType" to (r.messageType?.let { JsonPrimitive(it) } ?: JsonNull),
    "url" to JsonPrimitive(r.url), "method" to JsonPrimitive(r.method), "headers" to headersJson(r.headers),
    "bodyBase64" to (r.body?.let { JsonPrimitive(Encoding.base64(it)) } ?: JsonNull), "attempt" to JsonPrimitive(r.attempt),
))

/** The filter's answer applied to a request (members it leaves out keep their value). */
public fun drmRequestOf(j: JsonObject, r: DrmRequest): DrmRequest = r.copy(
    url = (j["url"] as? JsonPrimitive)?.content ?: r.url,
    method = (j["method"] as? JsonPrimitive)?.content ?: r.method,
    headers = headersOf(j["headers"], r.headers),
    body = when (val b = j["bodyBase64"]) {
        null -> r.body
        is JsonNull -> null
        else -> Encoding.base64Decode((b as JsonPrimitive).content)
    },
)

/** A response as the DrmApi filter sees it: {type, keySystem, messageType, url, status, headers, bodyBase64, attempt}. */
public fun drmResponseJson(r: DrmResponse): JsonObject = JsonObject(linkedMapOf(
    "type" to JsonPrimitive(r.type), "keySystem" to JsonPrimitive(r.keySystem), "messageType" to (r.messageType?.let { JsonPrimitive(it) } ?: JsonNull),
    "url" to JsonPrimitive(r.url), "status" to JsonPrimitive(r.status), "headers" to headersJson(r.headers), "bodyBase64" to JsonPrimitive(Encoding.base64(r.body)),
    "attempt" to JsonPrimitive(r.attempt),
))

public fun drmResponseOf(j: JsonObject, r: DrmResponse): DrmResponse = r.copy(
    status = (j["status"] as? JsonPrimitive)?.content?.toDoubleOrNull()?.toInt() ?: r.status,
    headers = headersOf(j["headers"], r.headers),
    body = (j["bodyBase64"] as? JsonPrimitive)?.takeIf { it.isString }?.let { Encoding.base64Decode(it.content) } ?: r.body,
)
