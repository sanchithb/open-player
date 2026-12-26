package dev.openplayer.core.drm

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.engine.ContentProtectionSignal
import dev.openplayer.core.engine.DrmBridge
import dev.openplayer.core.engine.KeyRequest
import dev.openplayer.core.engine.KeyStatus
import dev.openplayer.core.engine.KeySystemSelection
import dev.openplayer.core.engine.LicenseMessage
import dev.openplayer.core.engine.SelectionMedia
import dev.openplayer.core.errors.ErrorExtras
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.jsonObjectOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.max
import kotlin.math.roundToLong

/** What the DrmManager needs from the player. */
public interface DrmManagerHost {
    public val clock: Clock
    public val chain: List<String>
    public fun randomBytes(n: Int): ByteArray
    /** The player's drm section (without Source.drm). */
    public fun baseConfig(): JsonObject
    /** drm merged with Source.drm (§S4.2 merge rules). */
    public fun mergeSource(base: JsonObject, perSource: JsonObject): JsonObject
    public suspend fun expand(url: String, headers: Map<String, String>, texts: List<String>, o: ExpandOptions): Expanded
    public suspend fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?, purpose: String, timeoutMs: Double): HttpResponse
    public fun emit(type: String, data: JsonObject)
    public fun analytics(name: String, data: JsonObject, purpose: String)
    public fun makeError(code: Int, extras: ErrorExtras): OpenPlayerException
    /** A non-fatal error (warning event). */
    public fun raise(e: OpenPlayerException)
    /** Fails the current load (fed to the state machine as an engine error). */
    public fun fatal(e: OpenPlayerException)
    public fun log(level: String, message: String)
    public fun capsChanged()
    public fun onFingerprintToken(token: String)
    public fun isLive(): Boolean
    /** The player's scope (its thread): heartbeat exchanges run there. */
    public val scope: CoroutineScope
    /** Fields of a concurrency heartbeat (§S6.7). */
    public fun heartbeatFacts(): HeartbeatFacts
    /** onDenied pause: pauses playback as pause() does. */
    public fun pausePlayback()
    /** SHA-256 hex of the host's subscriber ID (§S10.10 rule 2), or null. */
    public fun subscriberIdHash(): String?
}

/**
 * DrmManager (§S5 DrmBridge, §S6; port of packages/js/core/src/drm/manager.ts for the reference agents): license
 * URL precedence, the license pipeline with retries, failover, JSON formats and filters, server certificates,
 * HLS AES-128 keys, inline ClearKey keys, key statuses and the output policy, the §S6.3 order and the §S6.7
 * concurrency heartbeat ([ConcurrencyHeartbeat]: started at the first `playing` of a load, stopped at unload, at the
 * end of the media and on fatal errors). Not ported here (TypeScript only so far): platform probes, HDCP queries,
 * prefetchLicense.
 */
public class DrmManager(private val h: DrmManagerHost) {
    private class LoadState(val source: JsonObject, val cfg: JsonObject) {
        var aborted = false
        var selection: KeySystemSelection? = null
        val keyStatus = HashMap<String, String>()
        val internalErrors = HashMap<String, Int>()
        var restrictedRaised = false
        var securityCap: Double? = null
        var policyCap: Double? = null
    }

    private var load: LoadState? = null
    private val pluginRequestFilters = mutableListOf<DrmRequestFilter>()
    private val pluginResponseFilters = mutableListOf<DrmResponseFilter>()
    private var apiRequestFilter: DrmRequestFilter? = null
    private var apiResponseFilter: DrmResponseFilter? = null
    private val certificates = HashMap<String, Pair<Double, ByteArray>>()

    private val heartbeat = ConcurrencyHeartbeat(object : HeartbeatDeps {
        override val clock: Clock get() = h.clock
        override val scope: CoroutineScope get() = h.scope
        override fun settings(): JsonObject = config()["concurrency"] as? JsonObject ?: JsonObject(emptyMap())
        override fun facts(): HeartbeatFacts = h.heartbeatFacts()
        override suspend fun build(urlTemplate: String): HeartbeatTarget {
            val e = h.expand(urlTemplate, mapOf("Authorization" to "Bearer \${token:drm|}"), emptyList(), ExpandOptions(purpose = "heartbeat", refresh = false))
            val auth = e.headers["Authorization"] ?: ""
            return HeartbeatTarget(e.url, if (auth.length > "Bearer ".length) auth else null)
        }
        override suspend fun send(url: String, headers: Map<String, String>, body: ByteArray, timeoutMs: Double): HttpResponse =
            h.send("POST", url, headers, body, "heartbeat", timeoutMs)
        override fun onToken(token: String) = h.onFingerprintToken(token)
        override fun onDenied(action: String, message: String?) = this@DrmManager.onDenied(action, message)
        override fun onLost(sinceFirstFailureMs: Double) {
            val e = error(4021, ErrorExtras(message = "concurrency heartbeat unreachable for ${Math.round(sinceFirstFailureMs / 1000)} s (drm.concurrency.offlineGraceSec)", severity = "fatal"))
            h.fatal(e)
        }
        override fun log(level: String, message: String) = h.log(level, "heartbeat: $message")
    })

    public val bridge: DrmBridge = object : DrmBridge {
        override suspend fun selectKeySystem(signals: List<ContentProtectionSignal>, media: SelectionMedia?): KeySystemSelection? = this@DrmManager.selectKeySystem(signals)
        override suspend fun getServerCertificate(keySystem: String): ByteArray? = this@DrmManager.getServerCertificate(keySystem)
        override suspend fun exchange(msg: LicenseMessage): ByteArray = this@DrmManager.exchange(msg)
        override fun onKeyStatuses(statuses: List<KeyStatus>) = this@DrmManager.onKeyStatuses(statuses)
        override suspend fun fetchKey(req: KeyRequest): ByteArray = this@DrmManager.fetchKey(req)
    }

    public fun config(): JsonObject = load?.cfg ?: h.baseConfig()

    public fun beginLoad(source: JsonObject) {
        endLoad()
        val per = source["drm"] as? JsonObject
        load = LoadState(source, if (per != null) h.mergeSource(h.baseConfig(), per) else h.baseConfig())
    }

    public fun endLoad() {
        heartbeat.stop()
        val l = load ?: return
        l.aborted = true
        load = null
        if (l.securityCap != null || l.policyCap != null) h.capsChanged()
    }

    /** Playback started (a `playing` of the load): starts the concurrency heartbeat when it is not running (§S6.7). */
    public fun onPlaybackStarted() {
        val l = load
        if (l != null && !l.aborted) heartbeat.start()
    }

    /** The media ended or a fatal error stopped the load. */
    public fun onPlaybackStopped() {
        heartbeat.stop()
    }

    /** True while the concurrency heartbeat runs. */
    public val heartbeatActive: Boolean get() = heartbeat.active

    public fun addPluginFilters(req: DrmRequestFilter?, resp: DrmResponseFilter?) {
        req?.let { pluginRequestFilters.add(it) }
        resp?.let { pluginResponseFilters.add(it) }
    }

    public fun setRequestFilter(f: DrmRequestFilter?) {
        apiRequestFilter = f
    }

    public fun setResponseFilter(f: DrmResponseFilter?) {
        apiResponseFilter = f
    }

    public fun keySystem(): String? = load?.selection?.keySystem

    public fun securityLevel(): String? = load?.selection?.securityLevel

    public fun maxHeightCap(): Double? = listOfNotNull(load?.securityCap, load?.policyCap).filter { it > 0 }.minOrNull()

    private fun error(code: Int, extras: ErrorExtras): OpenPlayerException {
        val e = h.makeError(code, extras)
        h.emit("drm:error", e.toJson())
        return e
    }

    private fun current(): LoadState {
        val l = load
        if (l == null || l.aborted) throw h.makeError(9009, ErrorExtras(message = "no current load (superseded or unloaded)"))
        return l
    }

    // ------------------------------------------------------------------ selection (§S6.3, no probe)

    public suspend fun selectKeySystem(signals: List<ContentProtectionSignal>): KeySystemSelection? {
        val l = current()
        val mapping = KeySystems.mapping(l.cfg)
        val keySignals = signals.filter { s -> KeySystems.namesOfSignal(s, mapping).none { it == KeySystems.HLS_AES_128 } }
        if (keySignals.isEmpty()) return null
        val order = KeySystems.order(keySignals, l.cfg, h.chain)
        val ks = order.firstOrNull() ?: throw error(4001, ErrorExtras(message = "no supported key system (configured ${KeySystems.configured(l.cfg).joinToString(", ").ifEmpty { "none" }})", severity = "fatal"))
        val cfg = KeySystems.config(l.cfg, ks)
        val (s, v, a) = KeySystems.firstCandidate(ks, cfg, mapping)
        val url = cfg["licenseUrl"].asString() ?: keySignals.firstOrNull { it.licenseUrl != null && it.keySystem == ks }?.licenseUrl
        val sel = KeySystemSelection(keySystem = ks, cdmId = s, robustnessVideo = v, robustnessAudio = a, securityLevel = KeySystems.securityLevel(ks, s, v, cfg), licenseUrl = url, sessionType = "temporary", persistentState = "optional")
        record(l, sel)
        return sel
    }

    private fun record(l: LoadState, sel: KeySystemSelection) {
        l.selection = sel
        val video = sel.robustnessVideo ?: ""
        h.emit("drm:keysystem", jsonObjectOf(
            "id" to JsonPrimitive(sel.keySystem), "robustness" to (if (video.isNotEmpty()) JsonPrimitive(video) else JsonNull), "keySystemString" to JsonPrimitive(sel.cdmId),
            "securityLevel" to JsonPrimitive(sel.securityLevel ?: "unknown"), "encryptionScheme" to (sel.encryptionScheme?.let { JsonPrimitive(it) } ?: JsonNull),
        ))
        h.analytics("drm_keysystem_selected", jsonObjectOf(
            "key_system" to JsonPrimitive(sel.keySystem), "key_system_string" to JsonPrimitive(sel.cdmId), "video_robustness" to JsonPrimitive(video),
            "audio_robustness" to JsonPrimitive(sel.robustnessAudio ?: ""), "security_level" to JsonPrimitive(sel.securityLevel ?: "unknown"),
            "encryption_scheme" to JsonPrimitive(sel.encryptionScheme ?: "cenc"), "hdcp" to JsonNull, "session_type" to JsonPrimitive(sel.sessionType ?: "temporary"),
        ), "analytics")
        val byLevel = (l.cfg["outputPolicy"] as? JsonObject)?.get("maxHeightBySecurity") as? JsonObject
        val level = if (sel.securityLevel == "hardware-crypto") "hardware" else (sel.securityLevel ?: "unknown")
        l.securityCap = byLevel?.get(level).asNumber()?.takeIf { it > 0 }
        if (l.securityCap != null) h.capsChanged()
    }

    // ------------------------------------------------------------------ pipeline plumbing

    private fun deps(l: LoadState?, kidCount: Int = 0, urlHost: String? = null): PipelineDeps = object : PipelineDeps {
        override val clock: Clock get() = h.clock
        override fun random(): Double {
            val b = h.randomBytes(4)
            val v = ((b[0].toLong() and 0xFF) shl 24) or ((b[1].toLong() and 0xFF) shl 16) or ((b[2].toLong() and 0xFF) shl 8) or (b[3].toLong() and 0xFF)
            return v.toDouble() / 4294967296.0
        }
        override suspend fun expand(url: String, headers: Map<String, String>, texts: List<String>, o: ExpandOptions): Expanded = h.expand(url, headers, texts, o)
        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?, purpose: String, timeoutMs: Double): HttpResponse =
            h.send(method, url, headers, body, purpose, timeoutMs)
        override fun requestFilters(): List<DrmRequestFilter> = pluginRequestFilters + listOfNotNull(apiRequestFilter)
        override fun responseFilters(): List<DrmResponseFilter> = listOfNotNull(apiResponseFilter) + pluginResponseFilters
        override fun emit(type: String, data: JsonObject) {
            if (l?.aborted == true) return
            h.emit(type, data)
            if (type == "drm:licenserequest" && data["attempt"].asNumber() == 1.0) {
                h.analytics("drm_license_requested", jsonObjectOf(
                    "key_system" to (data["keySystem"] ?: JsonNull), "message_type" to (data["messageType"]?.takeIf { it !is JsonNull } ?: JsonPrimitive("license-request")),
                    "kid_count" to JsonPrimitive(kidCount), "url_host" to (urlHost?.let { JsonPrimitive(it) } ?: JsonNull),
                ), "analytics")
            }
        }
        override fun log(level: String, message: String) = h.log(level, message)
    }

    private fun retry(cfg: JsonObject): Triple<Int, Double, Double> {
        val r = cfg["retry"] as? JsonObject
        return Triple(max(1, (r?.get("maxAttempts").asNumber() ?: 3.0).toInt()), max(0.0, r?.get("baseDelayMs").asNumber() ?: 500.0), max(1.0, r?.get("timeoutMs").asNumber() ?: 10000.0))
    }

    private fun licenseUrlFor(cfg: JsonObject, ks: String, contentUrl: String?): String? =
        KeySystems.config(cfg, ks)["licenseUrl"].asString()?.takeIf { it.isNotEmpty() } ?: contentUrl?.takeIf { it.isNotEmpty() }

    private fun mapFailure(f: PipelineFailure, ks: String, what: String): OpenPlayerException {
        val status = f.status?.takeIf { it > 0 }
        val x = ErrorExtras(message = "$what ${f.message}", severity = "fatal", keySystem = ks, httpStatus = status)
        return when {
            f.reason == "aborted" -> h.makeError(9009, ErrorExtras(message = "$what request abandoned: the load was superseded"))
            f.reason == "macro" -> error(f.macroCode ?: 7004, x.copy(message = "$what request not sent: ${f.message}"))
            f.reason == "http" && status != null && status in 400..499 -> error(4004, x)
            else -> error(4003, x)
        }
    }

    private fun strMap(e: JsonElement?): Map<String, String> = (e as? JsonObject)?.mapNotNull { (k, v) -> v.asString()?.let { k to it } }?.toMap() ?: emptyMap()

    // ------------------------------------------------------------------ licences (§S6.4)

    public suspend fun exchange(msg: LicenseMessage): ByteArray {
        val l = current()
        val cfg = l.cfg
        val ks = msg.keySystem.ifEmpty { l.selection?.keySystem ?: KeySystems.configured(cfg).firstOrNull() ?: "widevine" }
        val ksCfg = KeySystems.config(cfg, ks)
        val messageType = when (msg.kind) {
            "renewal" -> "license-renewal"
            "release" -> "license-release"
            "provisioning" -> "provisioning"
            "individualization" -> "individualization-request"
            else -> "license-request"
        }
        val started = h.clock.now()
        val kids = msg.kids ?: DrmFormats.clearKeyRequestKids(msg.message)?.first?.map { DrmFormats.kidHex(it) } ?: emptyList()
        if (ks == "clearkey" && msg.kind == "license") {
            val keys = strMap(ksCfg["keys"])
            val req = DrmFormats.clearKeyRequestKids(msg.message)
            if (keys.isNotEmpty() && req != null) {
                val (lic, found) = DrmFormats.clearKeyLicense(req.first, keys, req.second)
                if (found == 0) throw error(4004, ErrorExtras(message = "no inline ClearKey key (drm.keySystems.clearkey.keys) for the requested key IDs", severity = "fatal", keySystem = ks))
                h.analytics("drm_license_received", jsonObjectOf("key_system" to JsonPrimitive(ks), "message_type" to JsonPrimitive(messageType), "latency_ms" to JsonPrimitive(0), "bytes" to JsonPrimitive(lic.size), "renewal" to JsonPrimitive(false), "attempts" to JsonPrimitive(1), "url_host" to JsonNull), "analytics")
                return lic
            }
        }
        val primary: String? = when (msg.kind) {
            "renewal" -> ((cfg["renewal"] as? JsonObject)?.get("url").asString()?.takeIf { it.isNotEmpty() }) ?: licenseUrlFor(cfg, ks, msg.url)
            "provisioning", "individualization" -> cfg["provisioningUrl"].asString()?.takeIf { it.isNotEmpty() } ?: msg.url
                ?: throw error(4007, ErrorExtras(message = "no ${msg.kind} URL (drm.provisioningUrl, §S6.4 step 9)", severity = "fatal", keySystem = ks))
            else -> licenseUrlFor(cfg, ks, msg.url)
        }
        if (primary == null) throw error(4009, ErrorExtras(message = "no license URL for $ks: Source.drm, drm.keySystems.$ks.licenseUrl and the content give none (§S6.2)", severity = "fatal", keySystem = ks))
        val failover = if (msg.kind == "license" || msg.kind == "renewal") (cfg["failoverLicenseUrls"].asArray()?.mapNotNull { it.asString()?.takeIf { s -> s.isNotEmpty() } } ?: emptyList()) else emptyList()
        val reqCfg = ksCfg["request"] as? JsonObject
        val json = reqCfg?.get("format").asString() == "json" && reqCfg?.get("template") != null
        var defaults: Map<String, String> = mapOf("Content-Type" to if (json) "application/json" else DrmFormats.defaultContentType(ks))
        var bytes: ByteArray = msg.message
        if (!json && ks == "playready") DrmFormats.unpackPlayReady(msg.message)?.let { (b, hd) ->
            bytes = b
            defaults = DrmFormats.mergeHeaders(defaults, hd)
        }
        val headers = DrmFormats.mergeHeaders(defaults, strMap(ksCfg["headers"]))
        val (maxAttempts, baseDelay, timeout) = retry(cfg)
        val contentId = if (ks == "fairplay" && msg.contentId != null) {
            when (ksCfg["contentIdFrom"].asString() ?: "skd-host") {
                "content.id" -> l.source["contentId"].asString()
                "skd-full" -> msg.contentId
                else -> Regex("^skd://([^/?#]*)", RegexOption.IGNORE_CASE).find(msg.contentId)?.groupValues?.get(1) ?: msg.contentId.removePrefix("skd://")
            }
        } else null
        val call = PipelineCall(
            type = "license", keySystem = ks, messageType = messageType, purpose = "license", urls = listOf(primary) + failover, method = "POST", headers = headers,
            bodyBytes = if (json) null else bytes, bodyJson = if (json) reqCfg!!["template"] else null, challenge = msg.message, contentId = contentId,
            maxAttempts = maxAttempts, baseDelayMs = baseDelay, timeoutMs = timeout, started = started, aborted = { l.aborted },
        )
        val result = try {
            LicensePipeline.run(call, deps(l, kids.size, DrmFormats.urlHost(primary)))
        } catch (f: PipelineFailure) {
            val err = mapFailure(f, ks, "license")
            if (err.code != 9009) {
                h.analytics("drm_license_failed", jsonObjectOf(
                    "key_system" to JsonPrimitive(ks), "message_type" to JsonPrimitive(messageType), "http_status" to (f.status?.takeIf { it > 0 }?.let { JsonPrimitive(it) } ?: JsonNull),
                    "code" to JsonPrimitive(err.code), "attempts" to JsonPrimitive(f.attempts), "latency_ms" to jsonNum(f.latencyMs),
                    "url_host" to ((f.url?.let { DrmFormats.urlHost(it) } ?: DrmFormats.urlHost(primary))?.let { JsonPrimitive(it) } ?: JsonNull),
                ), "analytics")
            }
            throw err
        }
        val unwrapped = try {
            DrmFormats.unwrapLicense(result.body, ksCfg["response"] as? JsonObject ?: JsonObject(emptyMap()))
        } catch (e: LicenseFormatException) {
            h.analytics("drm_license_failed", jsonObjectOf(
                "key_system" to JsonPrimitive(ks), "message_type" to JsonPrimitive(messageType), "http_status" to JsonPrimitive(result.status), "code" to JsonPrimitive(4005),
                "attempts" to JsonPrimitive(result.attempts), "latency_ms" to jsonNum(result.latencyMs), "url_host" to (DrmFormats.urlHost(result.url)?.let { JsonPrimitive(it) } ?: JsonNull),
            ), "analytics")
            throw error(4005, ErrorExtras(message = "license response rejected: ${e.message}", severity = "fatal", keySystem = ks))
        }
        unwrapped.policyMaxHeight?.let {
            if (!l.aborted) {
                l.policyCap = it
                h.capsChanged()
            }
        }
        unwrapped.fingerprintToken?.let { h.onFingerprintToken(it) }
        h.analytics("drm_license_received", jsonObjectOf(
            "key_system" to JsonPrimitive(ks), "message_type" to JsonPrimitive(messageType), "latency_ms" to jsonNum(max(0.0, (h.clock.now() - started).roundToLong().toDouble())),
            "bytes" to JsonPrimitive(unwrapped.license.size), "renewal" to JsonPrimitive(msg.kind == "renewal"), "attempts" to JsonPrimitive(result.attempts),
            "url_host" to (DrmFormats.urlHost(result.url)?.let { JsonPrimitive(it) } ?: JsonNull),
        ), "analytics")
        return unwrapped.license
    }

    // ------------------------------------------------------------------ certificates and keys

    public suspend fun getServerCertificate(keySystem: String): ByteArray? {
        val l = current()
        val tpl = KeySystems.config(l.cfg, keySystem)["certificateUrl"].asString()?.takeIf { it.isNotEmpty() } ?: return null
        val key = "$keySystem|$tpl"
        certificates[key]?.let { (at, cert) -> if (h.clock.wallNow() - at < 24 * 3600 * 1000.0) return cert }
        val (maxAttempts, baseDelay, timeout) = retry(l.cfg)
        return try {
            val r = LicensePipeline.run(PipelineCall("certificate", keySystem, null, "certificate", listOf(tpl), "GET", emptyMap(), maxAttempts = maxAttempts, baseDelayMs = baseDelay, timeoutMs = timeout, started = h.clock.now(), aborted = { l.aborted }), deps(l))
            if (r.body.isEmpty()) throw PipelineFailure("http", "certificate response is empty", r.status, r.attempts, r.latencyMs, r.url)
            certificates[key] = Pair(h.clock.wallNow(), r.body)
            r.body
        } catch (f: PipelineFailure) {
            if (f.reason == "aborted") throw h.makeError(9009, ErrorExtras(message = "certificate request abandoned: the load was superseded"))
            val fatal = keySystem == "fairplay"
            val e = error(4002, ErrorExtras(message = "server certificate for $keySystem not available: ${f.message}", severity = if (fatal) "fatal" else "recoverable", keySystem = keySystem, httpStatus = f.status?.takeIf { it > 0 }))
            if (fatal) throw e
            h.raise(e)
            null
        }
    }

    public suspend fun fetchKey(req: KeyRequest): ByteArray {
        val l = current()
        val kcfg = KeySystems.config(l.cfg, KeySystems.HLS_AES_128)
        val (maxAttempts, baseDelay, timeout) = retry(l.cfg)
        val literal = req.url.replace("\${", "\$\${")
        val headers = DrmFormats.mergeHeaders(req.headers.mapValues { it.value.replace("\${", "\$\${") }, strMap(kcfg["headers"]))
        return try {
            LicensePipeline.run(PipelineCall("key", KeySystems.HLS_AES_128, null, "key", listOf(literal), req.method, headers, maxAttempts = maxAttempts, baseDelayMs = baseDelay, timeoutMs = timeout, started = h.clock.now(), aborted = { l.aborted }), deps(l)).body
        } catch (f: PipelineFailure) {
            throw mapFailure(f, KeySystems.HLS_AES_128, "key")
        }
    }

    // ------------------------------------------------------------------ key statuses (§S6.5)

    public fun onKeyStatuses(statuses: List<KeyStatus>) {
        val l = load ?: return
        if (l.aborted) return
        val ks0 = l.selection?.keySystem ?: statuses.firstNotNullOfOrNull { it.keySystem } ?: KeySystems.configured(l.cfg).firstOrNull() ?: "unknown"
        for (s in statuses) {
            val kid = DrmFormats.kidHex(s.kid)
            if (l.keyStatus[kid] == s.status) continue
            l.keyStatus[kid] = s.status
            val ks = s.keySystem ?: ks0
            h.emit("drm:keystatus", jsonObjectOf("kid" to JsonPrimitive(kid), "status" to JsonPrimitive(s.status), "keySystem" to JsonPrimitive(ks)))
            val kidHash = try {
                Encoding.hex(Digest.sha256(Encoding.fromHex(kid)))
            } catch (_: Exception) {
                Digest.sha256Hex(kid)
            }
            h.analytics("drm_key_status", jsonObjectOf("key_system" to JsonPrimitive(ks), "kid_hash" to JsonPrimitive(kidHash), "status" to JsonPrimitive(s.status)), "analytics")
            applyStatus(l, kid, s.status, ks)
        }
    }

    private fun applyStatus(l: LoadState, kid: String, status: String, ks: String) {
        when (status) {
            "output-restricted" -> {
                val policy = l.cfg["outputPolicy"] as? JsonObject
                if (policy?.get("onOutputRestricted").asString() == "error") {
                    h.fatal(error(4010, ErrorExtras(message = "key $kid is output-restricted (drm.outputPolicy.onOutputRestricted error)", severity = "fatal", keySystem = ks)))
                } else if (!l.restrictedRaised) {
                    l.restrictedRaised = true
                    h.raise(error(4010, ErrorExtras(message = "key $kid is output-restricted: variants using it are removed (downgrade)", severity = "recoverable", keySystem = ks)))
                }
            }
            "expired" -> if (h.isLive()) h.raise(error(4011, ErrorExtras(message = "key $kid expired; live content waits for a new licence", severity = "warning", keySystem = ks)))
                else h.fatal(error(4011, ErrorExtras(message = "key $kid expired and is not renewable", severity = "fatal", keySystem = ks)))
            "internal-error" -> {
                val n = (l.internalErrors[kid] ?: 0) + 1
                l.internalErrors[kid] = n
                if (n >= 2) h.fatal(error(4012, ErrorExtras(message = "CDM internal error for key $kid after one session recreation", severity = "fatal", keySystem = ks)))
                else h.log("warn", "CDM internal error for key $kid: the engine recreates the session once")
            }
        }
    }

    // ------------------------------------------------------------------ concurrency (§S6.7)

    private fun onDenied(action: String, message: String?) {
        h.analytics("concurrency_denied", jsonObjectOf("action" to JsonPrimitive(action), "subscriber_id_hash" to (h.subscriberIdHash()?.let { JsonPrimitive(it) } ?: JsonNull)), "compliance")
        val text = message ?: "error.concurrency"
        when (action) {
            "stop-with-message" -> h.fatal(error(4020, ErrorExtras(message = "concurrency limit: $text", severity = "fatal")))
            "pause" -> {
                h.pausePlayback()
                h.raise(error(4020, ErrorExtras(message = "concurrency limit (paused): $text", severity = "recoverable")))
            }
            else -> h.raise(error(4020, ErrorExtras(message = "concurrency limit (logged): $text", severity = "warning")))
        }
    }
}
