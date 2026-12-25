package dev.openplayer.core.player

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.engine.ContentProtectionSignal
import dev.openplayer.core.engine.DrmBridge
import dev.openplayer.core.engine.KeyStatus
import dev.openplayer.core.engine.KeySystemSelection
import dev.openplayer.core.engine.LicenseMessage
import dev.openplayer.core.engine.SelectionMedia
import dev.openplayer.core.errors.ErrorExtras
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.platform.KeyChain
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.section
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** A request built from templates (§S4.5): text body template, or binary body sent unchanged. */
public class TemplatedRequest(
    public val method: String,
    public val url: String,
    public val headers: Map<String, String> = emptyMap(),
    public val body: String? = null,
    public val bodyBytes: ByteArray? = null,
)

public class TemplatedRequestOptions(
    public val purpose: String,
    public val contentId: String? = null,
    public val keySystem: String? = null,
    public val drmTemplate: Boolean = false,
    public val challenge: ByteArray? = null,
    public val timeoutMs: Double? = null,
    /** Errors are fatal when the request is needed (license), warnings otherwise (remote config). */
    public val needed: Boolean,
)

/** Outcome of a templated request: a response, the error that stopped it (7004/7009), or a network failure. */
public class TemplatedResponse(public val response: HttpResponse? = null, public val error: OpenPlayerException? = null, public val networkError: String? = null)

internal interface LicenseContext {
    /** drm section merged with Source.drm. */
    fun drm(): JsonObject
    fun chain(): List<String>
    fun source(): JsonObject?
    suspend fun request(tpl: TemplatedRequest, opts: TemplatedRequestOptions): TemplatedResponse
    fun emit(type: String, data: JsonObject)
    val clock: Clock
    fun makeError(code: Int, extras: ErrorExtras): OpenPlayerException
}

/**
 * License exchange part of the DrmBridge (§S5, §S6.4 steps 1–6 and 9; port of packages/js/core/src/player/license.ts):
 * builds the license request from drm.keySystems.<keySystem> (URL, headers and body templates with macros, §S4.5),
 * sends it, and maps the outcome. Key-system selection, server certificates, response formats other than raw,
 * retries, failover and key status policy are P2 (ANDROID-2); until then selectKeySystem() returns the first
 * preferred key system the content signals.
 *
 * Outcomes: no license URL → 4009; macro error → 7004/7009 (the request is not sent); network failure → 4003; HTTP
 * 4xx → 4004; HTTP 5xx → 4003; HTTP 2xx → the response body. Every error is fatal (§S13.3). Events:
 * `drm:licenserequest {keySystem}` before the request is built, `drm:licenseresponse {latencyMs, status}` when an
 * HTTP response arrives.
 */
internal class LicenseBridge(private val c: LicenseContext) : DrmBridge {
    private fun preferred(): List<String> {
        val drm = c.drm()
        val pref = drm["preferred"].let { if (it is JsonObject) KeyChain.resolveMap(it, c.chain()) else it }
        return (pref as? JsonArray)?.mapNotNull { it.asString() } ?: emptyList()
    }

    override suspend fun selectKeySystem(signals: List<ContentProtectionSignal>, media: SelectionMedia?): KeySystemSelection? {
        val offered = signals.mapNotNull { it.keySystem }.toSet()
        for (ks in preferred()) {
            if (offered.isNotEmpty() && ks !in offered) continue
            return KeySystemSelection(keySystem = ks, cdmId = CDM_IDS[ks] ?: ks)
        }
        return null
    }

    override suspend fun getServerCertificate(keySystem: String): ByteArray? = null

    override suspend fun exchange(msg: LicenseMessage): ByteArray {
        val drm = c.drm()
        val ks = msg.keySystem.ifEmpty { preferred().firstOrNull() ?: "widevine" }
        val cfg = drm.section("keySystems").section(ks)
        val licenseUrl = cfg["licenseUrl"].asString() ?: msg.url
        if (licenseUrl.isNullOrEmpty()) throw c.makeError(4009, ErrorExtras(message = "no license URL for $ks (§S6.2)", keySystem = ks, severity = "fatal"))
        val req = cfg.section("request")
        val headers = LinkedHashMap<String, String>()
        (cfg["headers"] as? JsonObject)?.forEach { (k, v) -> headers[k] = v.asString() ?: (v as? JsonPrimitive)?.content ?: v.toString() }
        val tpl = if (req["format"].asString() == "json" && req["template"] is JsonObject) {
            TemplatedRequest("POST", licenseUrl, LinkedHashMap<String, String>().apply { put("Content-Type", "application/json"); putAll(headers) }, body = req["template"].toString())
        } else {
            TemplatedRequest("POST", licenseUrl, LinkedHashMap<String, String>().apply { put("Content-Type", "application/octet-stream"); putAll(headers) }, bodyBytes = msg.message)
        }
        c.emit("drm:licenserequest", JsonObject(mapOf("keySystem" to JsonPrimitive(ks))))
        val started = c.clock.now()
        val src = c.source() ?: JsonObject(emptyMap())
        val opts = TemplatedRequestOptions(purpose = "license", contentId = src["contentId"].asString(), keySystem = ks, drmTemplate = true, challenge = msg.message, needed = true)
        val r = c.request(tpl, opts)
        r.error?.let { throw it }
        val response = r.response
        if (r.networkError != null || response == null) throw c.makeError(4003, ErrorExtras(message = "license request failed: ${r.networkError ?: "no response"}", keySystem = ks, severity = "fatal"))
        val status = response.status
        c.emit("drm:licenseresponse", JsonObject(linkedMapOf("latencyMs" to jsonNum(c.clock.now() - started), "status" to JsonPrimitive(status))))
        if (status in 400..499) throw c.makeError(4004, ErrorExtras(message = "license server answered $status", httpStatus = status, keySystem = ks, severity = "fatal"))
        if (status >= 500) throw c.makeError(4003, ErrorExtras(message = "license server answered $status", httpStatus = status, keySystem = ks, severity = "fatal"))
        return response.body
    }

    override fun onKeyStatuses(statuses: List<KeyStatus>) {
        for (k in statuses) c.emit("drm:keystatus", JsonObject(linkedMapOf("kid" to JsonPrimitive(k.kid), "status" to JsonPrimitive(k.status))))
    }

    companion object {
        /** CDM identifiers of the key systems (§S6.1). */
        val CDM_IDS: Map<String, String> = mapOf(
            "widevine" to "com.widevine.alpha",
            "playready" to "com.microsoft.playready.recommendation",
            "fairplay" to "com.apple.fps",
            "clearkey" to "org.w3.clearkey",
            "wiseplay" to "com.huawei.wiseplay",
        )
    }
}
