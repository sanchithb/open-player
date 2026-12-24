package dev.openplayer.core.player

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.ClockTimeoutException
import dev.openplayer.core.clock.RealClock
import dev.openplayer.core.clock.VirtualClock
import dev.openplayer.core.clock.raceTimeout
import dev.openplayer.core.clock.sleep
import dev.openplayer.core.config.ActiveConfig
import dev.openplayer.core.config.ConfigIssue
import dev.openplayer.core.config.ConfigManager
import dev.openplayer.core.config.DeviceFacts
import dev.openplayer.core.config.ExpandContext
import dev.openplayer.core.config.ExpandKind
import dev.openplayer.core.config.MacroException
import dev.openplayer.core.config.MacroRuntime
import dev.openplayer.core.config.MacroValues
import dev.openplayer.core.config.Macros
import dev.openplayer.core.config.Merge
import dev.openplayer.core.config.RemoteLayer
import dev.openplayer.core.config.RequestExpandOptions
import dev.openplayer.core.config.RequestTemplate
import dev.openplayer.core.config.TokenProvider
import dev.openplayer.core.errors.ErrorExtras
import dev.openplayer.core.errors.ErrorRuntime
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.overlay.OverlayCommandException
import dev.openplayer.core.overlay.OverlayContext
import dev.openplayer.core.overlay.OverlayScheduler
import dev.openplayer.core.overlay.SchedulerEnvironment
import dev.openplayer.core.overlay.Size
import dev.openplayer.core.platform.KeyChain
import dev.openplayer.core.platform.KeyChainDevice
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.policy.Guards
import dev.openplayer.core.random.CsprngRandom
import dev.openplayer.core.random.RandomSource
import dev.openplayer.core.random.ReferenceGenerator
import dev.openplayer.core.state.CallSession
import dev.openplayer.core.state.PlaybackStateMachine
import dev.openplayer.core.state.StateMachineSettings
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.Ids
import dev.openplayer.core.util.JsonUtil
import dev.openplayer.core.util.Time
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.isTrue
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.jsonObjectOf
import dev.openplayer.core.util.section
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * ReferencePlayer: the platform-neutral composition the conformance agents drive — the :core modules wired the
 * way a package wires them (§7 module model), with an injected engine adapter and network service. Kotlin port
 * of the Node reference agent's player (conformance/agents/stub-node/src/player.ts at G0).
 *
 * Implemented: configuration layers 1–9 with remote and extends documents (§S4.2–§S4.6), locks and guards
 * (§S18.0), macros in remote-config and license requests (§S4.5, §S6.4 request building only), the playback
 * state machine (§S3), the overlay host with the local fingerprint schedule and API overlays (§S7.6–§S7.8,
 * §S7.13) and error objects (§S13.1). Everything else answers "not supported".
 *
 * Threading: every method must run on the player's [dev.openplayer.core.clock.EventLoop] (services.loop).
 */
public class ReferencePlayer private constructor(
    private val s: PlayerServices,
    public val clock: Clock,
    public val virtual: VirtualClock?,
    private val rng: RandomSource,
    private val cm: ConfigManager,
    resolvedConfig: JsonObject,
    resolvedLocks: List<String>,
    resolvedProfiles: List<ComplianceProfile>,
    private val baseExtends: List<JsonObject>,
    private val baseMain: JsonObject,
    private val baseConfigOverrides: JsonObject?,
    private val host: JsonObject,
    private val deviceId: String,
    private val idShort: String,
    private val tokenProviders: Map<String, TokenProvider>,
    private var view: Size,
    private val scaling: String,
    private val scope: String,
    private val scopeAchieved: String,
) {
    public val id: String = Ids.uuidv7(clock.wallNow())
    private val playerSuffix = Digest.supportSuffix(id)
    private var config: JsonObject = resolvedConfig
    private var locks: List<String> = resolvedLocks
    private var profiles: List<ComplianceProfile> = resolvedProfiles
    private val patches = mutableListOf<JsonObject>()
    private var naturalSize: Size? = null
    private var pendingNaturalSize: Size? = null
    private var source: JsonObject? = null
    private var sessionId: String? = null
    private var sessionStartedAt: String? = null
    private var sessionSeq = 0
    private var playerSeq = 0
    private var appScreen = "player"
    private var destroyed = false

    /** Coroutines of this player (license exchanges, overlay tasks) run on its event loop. */
    public val coroutineScope: CoroutineScope = CoroutineScope(s.loop + SupervisorJob())
    private val rt = MacroRuntime(wallNow = { clock.wallNow() })

    private val eventFlow = MutableSharedFlow<PlayerEvent>(extraBufferCapacity = 1024, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** Player events (§S2.2, §S2.3 Kotlin mapping). */
    public val events: SharedFlow<PlayerEvent> = eventFlow

    private val engine: EngineAdapter = s.engine.create(
        EngineContext(clock = { clock }, generation = { sm.generation }, log = { m, d -> s.log("debug", "engine", m, d) }),
    )

    private val sm: PlaybackStateMachine
    private val scheduler: OverlayScheduler

    init {
        sm = PlaybackStateMachine(
            clock = clock,
            engine = engine,
            emitFn = { type, data -> onStateMachineEvent(type, data) },
            settingsFn = {
                val pb = section("playback")
                val st = section("streaming")
                StateMachineSettings(
                    autoplay = pb["autoplay"].isTrue() || pb["autoplay"].asString() == "muted-fallback",
                    stallWatchdogMs = st["stallWatchdogMs"].asNumber() ?: 2000.0,
                    stallMaxRecoveries = st["stallMaxRecoveries"].asNumber()?.toInt() ?: 3,
                    startPosition = pb["startPosition"].asNumber(),
                )
            },
            makeError = { code, extras -> makeError(code, extras) },
            makeCallError = { code, extras, call -> makeError(code, extras, call) },
            callSession = { sessionId },
            onFirstFrameCb = { onFirstFrame() },
            onSourceEnd = { _, _ -> },
            log = { msg, data -> s.log("debug", "engine", msg, data) },
        )
        val player = this
        scheduler = OverlayScheduler(object : SchedulerEnvironment {
            override val clock: Clock get() = player.clock
            override val rng: RandomSource get() = player.rng
            override val scope: CoroutineScope get() = player.coroutineScope
            override fun view(): Size = player.view
            override fun videoNaturalSize(): Size? = player.naturalSize
            override fun scaling(): String = player.scaling
            override fun overlaysConfig(): JsonObject = section("overlays")
            override suspend fun resolveText(template: String, overlayId: String, instance: Int): String {
                val values = macroValues().toMutableMap()
                values["overlay"] = mapOf("id" to overlayId, "instance" to instance.toDouble())
                return Macros.expand(template, ExpandContext(ExpandKind.TEXT, values, overlayText = true), rt)
            }
            override fun sha256Hex(text: String): String = Digest.sha256Hex(text)
            override fun emit(type: String, data: JsonObject) = emitEvent(type, data)
            override fun proof(data: JsonObject) = analyticsEvent("overlay_displayed", data, "compliance")
            override fun warn(code: Int, message: String) {
                raise(code, ErrorExtras(message = message))
            }
            override fun context(): OverlayContext = OverlayContext(
                position = if (source != null) sm.position else null,
                subscriberIdHash = host["subscriberId"].asString()?.let { Digest.sha256Hex(it) },
                appScreen = appScreen,
                profile = profiles.firstOrNull()?.id,
                scopeAchieved = scopeAchieved,
                wallIso = Time::isoMs,
            )
        })
    }

    // ------------------------------------------------------------------ helpers

    public fun section(name: String): JsonObject = config.section(name)

    private fun runtime(): ErrorRuntime = ErrorRuntime(
        ts = Time.isoMs(clock.wallNow()),
        sessionId = sessionId,
        supportSuffix = sessionId?.let { Digest.supportSuffix(it) } ?: playerSuffix,
        position = if (source != null) sm.position else null,
    )

    public fun makeError(code: Int, extras: ErrorExtras = ErrorExtras(), call: CallSession? = null): OpenPlayerException {
        val rt = runtime()
        // An error that rejects an API call carries the session in which the call was made (§S13.1).
        val r = if (call == null) rt else rt.copy(sessionId = call.sessionId, supportSuffix = call.sessionId?.let { Digest.supportSuffix(it) } ?: playerSuffix)
        return OpenPlayerException(s.resources.catalogue.get(code), extras, r)
    }

    private fun emitEvent(type: String, data: JsonObject) {
        s.emit(type, data)
        eventFlow.tryEmit(PlayerEvent(type, data))
    }

    /** Emits an error object as `error` (fatal) or `warning` (§S13.1) and logs it (§S11). */
    public fun emitError(e: OpenPlayerException) {
        val level = when (e.severity) {
            "fatal" -> "fatal"
            "recoverable" -> "error"
            else -> "warn"
        }
        s.log(level, "platform", "${e.code} ${e.name}: ${e.message}", jsonObjectOf("code" to JsonPrimitive(e.code)))
        emitEvent(if (e.severity == "fatal") "error" else "warning", e.toJson())
    }

    /** Raises a non-fatal error (warning event). */
    public fun raise(code: Int, extras: ErrorExtras = ErrorExtras()): OpenPlayerException {
        val e = makeError(code, extras)
        emitError(e)
        return e
    }

    private fun emitIssue(i: ConfigIssue) {
        val e = makeError(i.code, ErrorExtras(message = i.message, severity = if (i.code == 7001) "recoverable" else "warning", reason = i.reason))
        emitError(e)
    }

    private fun onStateMachineEvent(type: String, data: JsonObject) {
        if (type == "error") {
            s.log("fatal", "platform", "${data["code"]?.let { (it as? JsonPrimitive)?.content }} ${data["name"].asString()}: ${data["message"].asString()}", jsonObjectOf("code" to (data["code"] ?: JsonNull)))
        }
        emitEvent(type, data)
    }

    private fun onFirstFrame() {
        pendingNaturalSize?.let { naturalSize = it }
        if (scope == "player") scheduler.startLocalSchedule(true)
        else if (naturalSize != null) scheduler.relayout()
    }

    /** Waits until queued overlay work and coroutines have run (so their events precede a response). */
    public suspend fun flush() {
        repeat(3) {
            s.loop.settle()
            scheduler.idle()
        }
    }

    /** Converts a JSON value to a macro value (string, number, boolean, list, null). */
    private fun mv(e: JsonElement?): Any? = when {
        e == null || e is JsonNull -> null
        e is JsonArray -> e.map { mv(it) }
        e is JsonObject -> "[object Object]"
        else -> e.asString() ?: e.asBoolean() ?: e.asNumber()
    }

    private fun live(): Boolean = source?.get("isLive").isTrue() || sm.isLive()

    public fun macroValues(): MacroValues {
        val app = section("app")
        val src = source ?: JsonObject(emptyMap())
        val attrs = host.section("attributes")
        val geo = host.section("geo")
        val d = s.device
        val content: Map<String, Any?> = if (source != null) {
            val dur = sm.getDuration()
            mapOf(
                "id" to mv(src["contentId"]),
                "channelId" to mv(src["channelId"]),
                "type" to if (live()) (if (src["channelId"].asString() != null) "linear" else "live") else "vod",
                "title" to mv(src["title"]),
                "durationSec" to if (dur.isFinite()) dur else null,
            )
        } else emptyMap()
        return mapOf(
            "device" to mapOf(
                "id" to deviceId, "idShort" to idShort, "platform" to d.platform, "os" to d.os, "osVersion" to d.osVersion,
                "model" to d.model, "manufacturer" to d.manufacturer, "deviceClass" to d.deviceClass,
                "screenWidth" to view.width, "screenHeight" to view.height, "locale" to d.locale, "timezone" to d.timezone,
            ),
            "app" to mapOf("id" to mv(app["id"]), "name" to mv(app["name"]), "version" to mv(app["version"]), "tenantId" to mv(app["tenantId"])),
            "user" to mapOf(
                "id" to mv(host["userId"]), "profileId" to mv(host["profileId"]), "subscriberId" to mv(host["subscriberId"]),
                "householdId" to mv(host["householdId"]), "groups" to (host["groups"] as? JsonArray)?.let { mv(it) },
            ),
            "host" to attrs.mapValues { mv(it.value) },
            "session" to mapOf("id" to sessionId, "startedAt" to sessionStartedAt),
            "content" to content,
            "player" to mapOf("version" to s.packageVersion, "specVersion" to s.specVersion, "engine" to engine.id),
            "geo" to geo.mapValues { mv(it.value) },
            "subscriber" to mapOf("id" to mv(host["subscriberId"]), "vc" to mv(attrs["vc"])),
        )
    }

    /** Outcome of [request]: a response, the error that stopped the request (7004/7009), or a network failure. */
    public class RequestOutcome(public val response: HttpResponse? = null, public val error: OpenPlayerException? = null, public val networkError: String? = null)

    public class HttpTemplate(
        public val method: String,
        public val url: String,
        public val headers: Map<String, String> = emptyMap(),
        public val body: String? = null,
        public val bodyBytes: ByteArray? = null,
    )

    /** Builds and sends one request from templates (§S4.5). */
    public suspend fun request(
        tpl: HttpTemplate,
        purpose: String,
        needed: Boolean,
        contentId: String? = null,
        keySystem: String? = null,
        drmTemplate: Boolean = false,
        challenge: ByteArray? = null,
        timeoutMs: Double? = null,
    ): RequestOutcome {
        val values = macroValues().toMutableMap()
        if (challenge != null) {
            values["challenge"] = mapOf("base64" to Encoding.base64(challenge), "base64url" to Encoding.base64url(challenge), "hex" to Encoding.hex(challenge))
        }
        val expanded = try {
            Macros.expandRequest(
                RequestTemplate(tpl.url, tpl.headers, tpl.body),
                RequestExpandOptions(
                    purpose = purpose, values = values, contentId = contentId, keySystem = keySystem, drmTemplate = drmTemplate,
                    tokenProviders = tokenProviders,
                    timeout = { ms, message, block -> raceTimeout(clock, coroutineScope, ms, message, block) },
                ),
                rt,
            )
        } catch (e: MacroException) {
            return RequestOutcome(error = makeError(e.code, ErrorExtras(message = "$purpose request not sent: ${e.message}", severity = if (needed) "fatal" else "warning")))
        }
        return try {
            val body = tpl.bodyBytes ?: expanded.body?.let { Encoding.utf8(it) }
            val req = HttpRequest(tpl.method, expanded.url, expanded.headers, body, purpose)
            val response = if (timeoutMs != null) raceTimeout(clock, coroutineScope, timeoutMs, "timeout after ${dev.openplayer.core.util.JsNumber.toString(timeoutMs)} ms") { s.http.fetch(req) }
            else s.http.fetch(req)
            RequestOutcome(response = response)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            RequestOutcome(networkError = e.message ?: e.toString())
        }
    }

    private fun analyticsEvent(name: String, data: JsonObject, purpose: String) {
        val sinks = section("analytics")["sinks"].asArray() ?: JsonArray(emptyList())
        val sink = sinks.firstOrNull {
            it is JsonObject && (it["purpose"]?.takeIf { p -> p !is JsonNull }?.asString() ?: "analytics") == purpose && it["id"].asString() != null
        } as JsonObject?
        val inSession = sessionId != null && source != null
        val src = source ?: JsonObject(emptyMap())
        val seq = if (inSession) ++sessionSeq else ++playerSeq
        val dur = sm.getDuration()
        val content: JsonElement = if (inSession) jsonObjectOf(
            "id" to (src["contentId"].asString()?.let { JsonPrimitive(it) } ?: JsonNull),
            "type" to JsonPrimitive(if (live()) (if (src["channelId"].asString() != null) "linear" else "live") else "vod"),
            "channel_id" to (src["channelId"].asString()?.let { JsonPrimitive(it) } ?: JsonNull),
            "duration_s" to (if (dur.isFinite()) jsonNum(dur) else JsonNull),
            "rating" to JsonNull,
        ) else JsonNull
        val playback: JsonElement = if (inSession) jsonObjectOf(
            "position_s" to jsonNum(sm.position), "state" to JsonPrimitive(sm.state), "context" to JsonPrimitive("content"),
            "engine" to JsonNull, "bitrate_kbps" to JsonNull,
            "width" to (naturalSize?.let { jsonNum(it.width) } ?: JsonNull), "height" to (naturalSize?.let { jsonNum(it.height) } ?: JsonNull),
            "fps" to JsonNull, "video_codec" to JsonNull, "audio_codec" to JsonNull, "audio_lang" to JsonNull, "text_lang" to JsonNull,
            "rate" to JsonPrimitive(1), "volume" to JsonPrimitive(1), "muted" to JsonPrimitive(false), "fullscreen" to JsonPrimitive(false),
            "pip" to JsonPrimitive(false), "casting" to JsonPrimitive(false), "live_latency_s" to JsonNull, "buffer_s" to JsonNull,
            "bandwidth_kbps" to JsonNull, "cdn" to JsonNull,
        ) else JsonNull
        val event = jsonObjectOf(
            "event_id" to JsonPrimitive(Ids.uuidv7(clock.wallNow())),
            "event" to JsonPrimitive(name),
            "seq" to JsonPrimitive(seq),
            "ts" to JsonPrimitive(Time.isoMs(clock.wallNow())),
            "mono_ms" to jsonNum(Math.floor(clock.now())),
            "clock_offset_ms" to JsonNull,
            "session_id" to (if (inSession) JsonPrimitive(sessionId) else JsonNull),
            "player_id" to JsonPrimitive(id),
            "content" to content,
            "playback" to playback,
            "data" to data,
        )
        s.analytics(sink?.get("id").asString() ?: "capture", purpose, event)
    }

    // ------------------------------------------------------------------ harness hooks

    public fun snapshot(): JsonObject = sm.snapshot().toJson()

    public fun rects(): List<JsonObject> = scheduler.rects()

    public fun resize(width: Double, height: Double) {
        view = Size(width, height)
        emitEvent("resize", jsonObjectOf("width" to jsonNum(width), "height" to jsonNum(height)))
        scheduler.relayout()
    }

    /** engine.emit: generation check by the state machine (§S3 rule 14), then side effects of accepted events. */
    public fun handleEngineEvents(events: List<JsonObject>): Pair<Int, Int> {
        var accepted = 0
        var discarded = 0
        for (raw in events) {
            val ev = if (raw["generation"].asNumber() == null) JsonObject(LinkedHashMap(raw).apply { put("generation", JsonPrimitive(sm.generation)) }) else raw
            val gen = ev["generation"].asNumber()
            if (ev["type"].asString() == "variantchange" && ev["to"] is JsonObject) {
                // Remember the size before the state machine sees the event, so a first frame in the same batch uses it.
                val st = sm.state
                if (gen == sm.generation.toDouble() && st != "idle" && st != "stopped" && st != "destroyed") {
                    val to = ev["to"] as JsonObject
                    val w = to["width"].asNumber()
                    val h = to["height"].asNumber()
                    if (w != null && h != null) pendingNaturalSize = Size(w, h)
                }
            }
            if (!sm.handleEngineEvent(ev)) {
                discarded++
                continue
            }
            accepted++
            val pending = pendingNaturalSize
            if (ev["type"].asString() == "variantchange" && sm.firstFrameShown && pending != null) {
                val ns = naturalSize
                val changed = ns == null || ns.width != pending.width || ns.height != pending.height
                naturalSize = pending
                if (changed) scheduler.relayout()
            }
            if (ev["type"].asString() == "drm" && ev["kind"].asString() == "challenge") licenseExchange(ev)
        }
        return accepted to discarded
    }

    /** Minimal license exchange (§S6.4 request building): URL, headers and body from drm.keySystems.<ks>. */
    private fun licenseExchange(ev: JsonObject) {
        val gen = sm.generation
        val drm = section("drm")
        val d = s.device
        val chain = KeyChain.of(KeyChainDevice(deviceClass = d.deviceClass, platform = d.platform, family = d.family, formFactor = d.formFactor))
        val preferred = (drm["preferred"] as? JsonObject)?.let { KeyChain.resolvePerPlatform(it, chain) }.asArray()
        val ks = ev["keySystem"].asString() ?: preferred?.firstOrNull().asString() ?: "widevine"
        val cfg = drm.section("keySystems").section(ks)
        val src = source ?: JsonObject(emptyMap())
        fun fail(code: Int, message: String) {
            if (sm.generation != gen) return
            sm.handleEngineEvent(jsonObjectOf("type" to JsonPrimitive("error"), "code" to JsonPrimitive(code), "fatal" to JsonPrimitive(true), "message" to JsonPrimitive(message), "generation" to JsonPrimitive(gen)))
        }
        val licenseUrl = cfg["licenseUrl"].asString()
        if (licenseUrl == null) {
            fail(4009, "no license URL for $ks (§S6.2)")
            return
        }
        val challenge = ev["challengeBase64"].asString()?.let { Encoding.base64Decode(it) } ?: ByteArray(0)
        val req = cfg.section("request")
        val headers = LinkedHashMap<String, String>()
        (cfg["headers"] as? JsonObject)?.forEach { (k, v) -> headers[k] = v.asString() ?: (v as? JsonPrimitive)?.content ?: v.toString() }
        val tpl: HttpTemplate = if (req["format"].asString() == "json" && req["template"] is JsonObject) {
            // Every string value of the template is a macro template; values are inserted as JSON strings.
            HttpTemplate("POST", licenseUrl, linkedMapOf("Content-Type" to "application/json").apply { putAll(headers) }, body = req["template"].toString())
        } else {
            HttpTemplate("POST", licenseUrl, linkedMapOf("Content-Type" to "application/octet-stream").apply { putAll(headers) }, bodyBytes = challenge)
        }
        emitEvent("drm:licenserequest", jsonObjectOf("keySystem" to JsonPrimitive(ks)))
        val started = clock.now()
        val contentId = src["contentId"].asString()
        coroutineScope.launch(start = CoroutineStart.UNDISPATCHED) {
            // The TS reference awaits here: the rest runs after the current batch of engine events.
            yield()
            val r = request(tpl, "license", needed = true, contentId = contentId, keySystem = ks, drmTemplate = true, challenge = challenge)
            if (sm.generation != gen) return@launch
            val error = r.error
            if (error != null) {
                sm.handleEngineEvent(jsonObjectOf("type" to JsonPrimitive("error"), "code" to JsonPrimitive(error.code), "fatal" to JsonPrimitive(true), "message" to JsonPrimitive(error.message ?: ""), "generation" to JsonPrimitive(gen)))
                return@launch
            }
            val response = r.response
            if (r.networkError != null || response == null) {
                fail(4003, "license request failed: ${r.networkError ?: "no response"}")
                return@launch
            }
            val status = response.status
            emitEvent("drm:licenseresponse", jsonObjectOf("latencyMs" to jsonNum(clock.now() - started), "status" to JsonPrimitive(status)))
            if (status in 400..499) fail(4004, "license server answered $status")
            else if (status >= 500) fail(4003, "license server answered $status")
        }
    }

    // ------------------------------------------------------------------ public API (§S2.1, §S2.3)

    /** Dispatches a public API call by name (harness player.call); the value is JSON (null for void methods). */
    public suspend fun call(method: String, args: JsonArray): JsonElement {
        if (destroyed && method != "destroy") throw makeError(9010, ErrorExtras(message = "$method() on a destroyed player"))
        val a0 = args.getOrNull(0)
        when (method) {
            "load" -> {
                load(a0 as? JsonObject ?: JsonObject(emptyMap())).await()
                return JsonNull
            }
            "unload" -> {
                val had = source != null
                val d = sm.unload()
                if (had) endContent()
                d.await()
                return JsonNull
            }
            "destroy" -> {
                destroy()
                return JsonNull
            }
            "play" -> {
                sm.play().await()
                return JsonNull
            }
            "pause" -> {
                sm.pause()
                return JsonNull
            }
            "togglePlay" -> {
                // TS: void (the play() it may start is not awaited and its rejection is ignored).
                sm.togglePlay()
                return JsonNull
            }
            "seek" -> {
                val opts = args.getOrNull(1) as? JsonObject ?: JsonObject(emptyMap())
                sm.seek(num(a0), opts["mode"].asString() ?: "accurate", opts["reason"].asString() ?: "api").await()
                return JsonNull
            }
            "seekBy" -> {
                sm.seek(sm.position + num(a0), "accurate", args.getOrNull(1).asString() ?: "api").await()
                return JsonNull
            }
            "getPosition" -> return jsonNum(sm.position)
            "getDuration" -> return jsonNum(sm.getDuration())
            "isLive" -> return JsonPrimitive(sm.isLive())
            "state", "getState" -> return JsonPrimitive(sm.state)
            "id" -> return JsonPrimitive(id)
            "config.get" -> return config
            "config.getLocks" -> return JsonArray(locks.map { JsonPrimitive(it) })
            "config.configure" -> return configure(a0 as? JsonObject ?: JsonObject(emptyMap()))
            "config.refresh" -> return refresh()
            "overlays.show" -> {
                if (a0 !is JsonObject) throw makeError(6004, ErrorExtras(message = "overlays.show needs an overlay command object"))
                try {
                    val oid = scheduler.show(a0, "api")
                    flush()
                    return jsonObjectOf("id" to JsonPrimitive(oid))
                } catch (e: OverlayCommandException) {
                    throw makeError(e.code, ErrorExtras(message = e.message))
                }
            }
            "overlays.hide" -> {
                scheduler.hide(str(a0))
                flush()
                return JsonNull
            }
            "overlays.clear" -> {
                scheduler.clear()
                flush()
                return JsonNull
            }
            "overlays.list" -> return JsonArray(scheduler.list())
            "overlays.setAppScreen" -> {
                appScreen = str(a0)
                return JsonNull
            }
        }
        if (API_PREFIX.containsMatchIn(method) || method in API_METHODS) {
            throw NotSupportedException("$method is part of the API but not implemented by the reference agent")
        }
        throw UnknownMethodException(method, "$method is not a public API method (§S2.1)")
    }

    private fun num(e: JsonElement?): Double = e.asNumber() ?: (e as? JsonPrimitive)?.content?.toDoubleOrNull() ?: Double.NaN

    private fun str(e: JsonElement?): String = when (e) {
        null -> "undefined"
        is JsonPrimitive -> e.content
        else -> e.toString()
    }

    /**
     * load(source): the deferred settles at ready (or rejects with 9009/9010/the fatal error). The new analytics
     * session starts before the state machine replaces the old source, as in the TS player facade, so the 9009
     * that rejects a superseded load() carries the new session (see the G1.2 report, spec decisions).
     */
    public fun load(source: JsonObject): kotlinx.coroutines.Deferred<Unit> {
        if (sm.state == "destroyed") return sm.load(source)
        if (this.source != null) endContent()
        this.source = source
        sessionId = Ids.uuidv7(clock.wallNow())
        sessionStartedAt = Time.isoMs(clock.wallNow())
        sessionSeq = 0
        naturalSize = null
        pendingNaturalSize = null
        return sm.load(source)
    }

    /** Content change (§S7.7 rule 7): content-scope overlays end; a player-scope host restarts at the next first frame. */
    private fun endContent() {
        scheduler.contentChanged()
        source = null
        sessionId = null
        naturalSize = null
        pendingNaturalSize = null
    }

    public suspend fun destroy() {
        if (destroyed) return
        if (source != null) endContent()
        scheduler.clear("content-change")
        flush()
        destroyed = true
        sm.destroy().await()
    }

    /** Harness clean-up after destroy(): releases real-clock timers. */
    public fun release() {
        (clock as? RealClock)?.cancelAll()
    }

    private fun configure(patch: JsonObject): JsonObject {
        val r = cm.configure(ActiveConfig(config, locks, profiles), patch)
        for (i in r.issues) emitIssue(i)
        val firstReject = r.result.rejected.firstOrNull { it.code == 7001 }
        if (firstReject != null) {
            emitEvent("config:error", jsonObjectOf("code" to JsonPrimitive(7001), "reason" to JsonPrimitive(firstReject.reason), "rejected" to r.result.rejectedJson()))
        } else if (r.changed) {
            config = r.config
            patches.add(patch)
            emitEvent("config:updated", jsonObjectOf("applied" to JsonArray(r.result.applied.map { JsonPrimitive(it) }), "deferred" to r.result.deferredJson()))
            if (r.result.applied.any { it.startsWith("/overlays/fingerprint") }) {
                if (scope != "player" || sm.firstFrameShown) scheduler.startLocalSchedule(scope == "player")
            }
        }
        return r.result.toJson()
    }

    /** ConfigApi.refresh(): fetch layer 6 again and re-resolve layers 1–9 (§S4.3); rejected as a whole on failure. */
    private suspend fun refresh(): JsonObject {
        val warnings = mutableListOf<OpenPlayerException>()
        val m5 = Merge.mergeAll(listOf(cm.defaults) + baseExtends + listOf(baseMain), cm.keyed)
        val pre = Prelude(s, clock, host, deviceId, HarnessOptions(), coroutineScope)
        pre.bind(this)
        val remote = pre.fetchRemote(m5, { code, extras -> makeError(code, extras) }, warnings)
        for (w in warnings) emitError(w)
        if (remote.fatal != null) {
            emitError(remote.fatal)
            return jsonObjectOf("updated" to JsonPrimitive(false))
        }
        val resolved = cm.resolve(baseExtends, baseMain, remote.layer, baseConfigOverrides, sessionId)
        val fatal = resolved.issues.firstOrNull { it.severity == "fatal" }
        if (fatal != null) {
            emitError(makeError(7001, ErrorExtras(message = "refresh rejected: ${fatal.message}", severity = "recoverable", reason = fatal.reason ?: "validation")))
            emitEvent("config:error", jsonObjectOf("code" to JsonPrimitive(7001), "reason" to JsonPrimitive(fatal.reason ?: "validation")))
            return jsonObjectOf("updated" to JsonPrimitive(false))
        }
        var cfg = resolved.config
        for (p in patches) cfg = Merge.mergeLayer(cfg, cm.configure(ActiveConfig(cfg, resolved.locks, resolved.profiles), p).config, cm.keyed)
        for (i in resolved.issues) emitIssue(i)
        config = cfg
        locks = resolved.locks
        profiles = resolved.profiles
        emitEvent("config:updated", jsonObjectOf("applied" to JsonArray(listOf(JsonPrimitive("/"))), "deferred" to JsonArray(emptyList())))
        return jsonObjectOf("updated" to JsonPrimitive(remote.layer != null))
    }

    /** §S2.3-style API: suspend functions over the state machine. */
    public suspend fun play() {
        sm.play().await()
    }

    public fun pause() {
        sm.pause()
    }

    public suspend fun seek(position: Double) {
        sm.seek(position).await()
    }

    public val state: String get() = sm.state

    public companion object {
        private val API_PREFIX = Regex("^(config|drm|overlays|commands|timeline|thumbnails|ads|analytics|captions|liveTv|offline|diagnostics|ui)\\.")
        private val API_METHODS = setOf(
            "seekToLive", "setPlaybackRate", "setVolume", "setMuted", "getSeekableRange", "getBufferedRanges", "getLiveLatency", "getProgramDateTime",
            "isPlayingAd", "getPlaybackRate", "getVolume", "isMuted", "getVideoTracks", "getAudioTracks", "getTextTracks", "selectVideoTrack",
            "selectAudioTrack", "selectTextTrack", "setAbrConstraints", "addTextTrack", "setFullscreen", "setPictureInPicture", "setVideoRect",
            "getStats", "on", "once",
        )

        /**
         * create() (§S2.1, F1): resolves configuration layers 1–9 (fetching extends and remote documents), checks
         * guards and starts the overlay host. Throws [OpenPlayerException] (7001 fatal, 7003 with onFailure fail).
         */
        public suspend fun create(params: CreateParams, s: PlayerServices): ReferencePlayer {
            val h = params.harness
            val startWall = h.now?.let { Time.parseIso(it) } ?: System.currentTimeMillis().toDouble()
            val virtual = if (h.clock == "virtual") VirtualClock(startWall) else null
            val clock: Clock = virtual ?: RealClock(s.loop)
            s.http.setClock(clock)
            val rng: RandomSource = h.seed?.let { ReferenceGenerator(it) } ?: CsprngRandom(Ids::randomBytes)
            val host = params.host ?: JsonObject(emptyMap())
            val deviceId = h.deviceId ?: Ids.uuidv7(clock.wallNow())
            val geo = host.section("geo")
            val profiles = LinkedHashMap(s.resources.profiles)
            for (p in h.profiles) profiles[p.id] = p
            val d = s.device
            val platformDefaults = h.platformDefaults ?: s.platformDefaults
            val cm = ConfigManager(
                schema = s.resources.configSchema,
                validator = s.resources.validator,
                loadProfile = { profiles[it] },
                device = DeviceFacts(
                    deviceId = deviceId, platform = d.platform, family = d.family, formFactor = d.formFactor, deviceClass = d.deviceClass,
                    osVersion = d.osVersion, model = d.model, manufacturer = d.manufacturer,
                    country = geo["country"].asString(), region = geo["region"].asString(),
                ),
                platformDefaults = platformDefaults,
            )
            val scope = CoroutineScope(s.loop + SupervisorJob())
            val pre = Prelude(s, clock, host, deviceId, h, scope)
            val main = params.config
            fun createErr(code: Int, extras: ErrorExtras): OpenPlayerException =
                OpenPlayerException(s.resources.catalogue.get(code), extras, ErrorRuntime(ts = Time.isoMs(clock.wallNow()), sessionId = null, supportSuffix = null, position = null))

            // Layer 4: extends documents.
            val exts = mutableListOf<JsonObject>()
            val warnings = mutableListOf<OpenPlayerException>()
            for (refEl in main["extends"].asArray() ?: JsonArray(emptyList())) {
                val ref = refEl.asString() ?: continue
                val r = pre.loadDocument(ref, "config", main)
                if (r.doc != null) exts.add(r.doc)
                else warnings.add(createErr(r.code ?: 7003, ErrorExtras(message = "extends $ref skipped: ${r.message}", severity = if (r.code == 7004) "warning" else "recoverable")))
            }
            // Layer 6: remote configuration (read from layers 1, 2, 4 and 5).
            val m5 = Merge.mergeAll(listOf(cm.defaults, platformDefaults) + exts + listOf(main), cm.keyed)
            val remote = pre.fetchRemote(m5, ::createErr, warnings)
            remote.fatal?.let { throw it }
            val resolved = cm.resolve(exts, main, remote.layer, params.configOverrides, null)
            val fatalIssue = resolved.issues.firstOrNull { it.severity == "fatal" }
            if (fatalIssue != null) throw createErr(7001, ErrorExtras(message = fatalIssue.message, reason = fatalIssue.reason ?: "validation"))

            // Overlay host scope (§S7.6): the reference composition draws in the player view and above the app.
            val hostCfg = resolved.config.section("overlays").section("host")
            val scopeCfg = hostCfg["scope"].asString() ?: "app"
            val scopeAchieved = if (scopeCfg == "system") "app" else scopeCfg
            val runtimeDoc = jsonObjectOf(
                "config" to resolved.config, "platform" to JsonPrimitive(d.platform), "family" to JsonPrimitive(d.family),
                "formFactor" to JsonPrimitive(d.formFactor), "overlayScope" to JsonPrimitive(scopeAchieved),
                "capabilities" to JsonArray(emptyList()), "plugins" to JsonArray(emptyList()),
            )
            val strict = resolved.config.section("compliance")["strict"].isTrue()
            val runtimeFailures = Guards.evaluateProfiles(resolved.profiles, "runtime", runtimeDoc, d.platform).filter { !it.passed }
            if (runtimeFailures.isNotEmpty() && strict) {
                val g = runtimeFailures[0]
                throw createErr(7001, ErrorExtras(message = "runtime guard ${g.profileId}/${g.guardId} failed: ${g.message}", reason = g.guardId))
            }

            val view = h.view ?: HarnessView(1920.0, 1080.0)
            val player = ReferencePlayer(
                s, clock, virtual, rng, cm, resolved.config, resolved.locks, resolved.profiles,
                exts, main, params.configOverrides, host, deviceId, Digest.deviceIdShort(deviceId), pre.tokenProviders,
                Size(view.width, view.height), view.scaling, scopeCfg, scopeAchieved,
            )
            pre.bind(player)
            for (w in warnings) player.emitError(w)
            for (i in resolved.issues) player.emitIssue(i)
            for (g in runtimeFailures) {
                player.raise(7001, ErrorExtras(message = "runtime guard ${g.profileId}/${g.guardId} failed: ${g.message}", severity = "recoverable", reason = g.guardId))
            }
            if (scopeCfg == "system") player.raise(9004, ErrorExtras(message = "overlay host scope system is not available on this platform; using app"))
            // §S7.7 rule 11: the overlay host attaches at create() for scopes app and system.
            if (scopeCfg != "player") player.scheduler.startLocalSchedule(false)
            player.flush()
            return player
        }
    }
}

/** Fetching of extends and remote documents, shared by create() and refresh(). */
internal class Prelude(
    private val s: PlayerServices,
    private val clock: Clock,
    host: JsonObject,
    deviceId: String,
    h: HarnessOptions,
    private val scope: CoroutineScope,
) {
    val tokenProviders: Map<String, TokenProvider>
    private var player: ReferencePlayer? = null
    private val fallbackValues: Map<String, Map<String, Any?>>

    init {
        val tp = LinkedHashMap<String, TokenProvider>()
        for ((name, def) in h.tokenProviders) {
            tp[name] = { _ ->
                val delay = def.delayMs
                if (delay != null && delay > 0) clock.sleep(delay)
                if (def.error != null) throw Exception(def.error)
                def.value ?: ""
            }
        }
        tokenProviders = tp
        val attrs = host.section("attributes")
        val d = s.device
        fun mv(e: JsonElement?): Any? = when {
            e == null || e is JsonNull -> null
            e is JsonArray -> e.map { mv(it) }
            e is JsonObject -> "[object Object]"
            else -> e.asString() ?: e.asBoolean() ?: e.asNumber()
        }
        fallbackValues = mapOf(
            "device" to mapOf(
                "id" to deviceId, "idShort" to Digest.deviceIdShort(deviceId), "platform" to d.platform, "os" to d.os, "osVersion" to d.osVersion,
                "model" to d.model, "manufacturer" to d.manufacturer, "deviceClass" to d.deviceClass, "locale" to d.locale, "timezone" to d.timezone,
            ),
            "host" to attrs.mapValues { mv(it.value) },
            "user" to mapOf(
                "id" to mv(host["userId"]), "profileId" to mv(host["profileId"]), "subscriberId" to mv(host["subscriberId"]),
                "householdId" to mv(host["householdId"]), "groups" to (host["groups"] as? JsonArray)?.let { mv(it) },
            ),
            "player" to mapOf("version" to s.packageVersion, "specVersion" to s.specVersion, "engine" to "scripted"),
            "geo" to host.section("geo").mapValues { mv(it.value) },
        )
    }

    fun bind(p: ReferencePlayer) {
        player = p
    }

    private fun values(config: JsonObject): MacroValues {
        player?.let { return it.macroValues() }
        val app = config.section("app")
        fun sv(e: JsonElement?): Any? = e.asString() ?: e.asNumber() ?: e.asBoolean()
        return fallbackValues + ("app" to mapOf("id" to sv(app["id"]), "name" to sv(app["name"]), "version" to sv(app["version"]), "tenantId" to sv(app["tenantId"])))
    }

    class GetResult(val status: Int? = null, val text: String? = null, val error: MacroException? = null, val network: String? = null)

    private suspend fun get(url: String, config: JsonObject, purpose: String, timeoutMs: Double): GetResult {
        val rt = MacroRuntime(wallNow = { clock.wallNow() })
        val expanded = try {
            Macros.expandRequest(
                RequestTemplate(url),
                RequestExpandOptions(
                    purpose = purpose, values = values(config), tokenProviders = tokenProviders,
                    timeout = { ms, message, block -> raceTimeout(clock, scope, ms, message, block) },
                ),
                rt,
            )
        } catch (e: MacroException) {
            return GetResult(error = e)
        }
        return try {
            val resp = raceTimeout(clock, scope, timeoutMs, "timeout after ${dev.openplayer.core.util.JsNumber.toString(timeoutMs)} ms") {
                s.http.fetch(HttpRequest("GET", expanded.url, expanded.headers, null, purpose))
            }
            GetResult(status = resp.status, text = resp.text())
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: ClockTimeoutException) {
            GetResult(network = e.message)
        } catch (e: Exception) {
            GetResult(network = e.message ?: e.toString())
        }
    }

    class DocResult(val doc: JsonObject? = null, val code: Int? = null, val message: String)

    /** Loads an extends document: https:// through the network service, bundle:// from the bundle reader. */
    suspend fun loadDocument(ref: String, purpose: String, config: JsonObject): DocResult {
        val text: String
        if (ref.startsWith("bundle://")) {
            val rel = ref.removePrefix("bundle://")
            text = s.readBundle(rel) ?: return DocResult(code = 7003, message = "bundle file $rel not found")
        } else {
            val r = get(ref, config, purpose, 3000.0)
            if (r.error != null) return DocResult(code = r.error.code, message = r.error.message ?: "")
            if (r.network != null) return DocResult(code = 7003, message = r.network)
            if (r.status == null || r.status < 200 || r.status > 299) return DocResult(code = 7003, message = "HTTP ${r.status}")
            text = r.text ?: ""
        }
        return try {
            val doc = JsonUtil.parse(text)
            if (doc !is JsonObject) DocResult(code = 7003, message = "not a JSON object") else DocResult(doc = doc, message = "ok")
        } catch (e: Exception) {
            DocResult(code = 7003, message = "invalid JSON: ${e.message}")
        }
    }

    class RemoteResult(val layer: RemoteLayer?, val fatal: OpenPlayerException? = null)

    /**
     * Remote configuration (§S4.3). The reference composition cannot verify signatures (it holds no trusted keys),
     * so every remote document is unsigned: with remote.signature.required (the default) it is rejected with
     * 7002, otherwise it is applied as an unsigned layer (locks apply to it).
     */
    suspend fun fetchRemote(m5: JsonObject, mk: (Int, ErrorExtras) -> OpenPlayerException, warnings: MutableList<OpenPlayerException>): RemoteResult {
        val remote = m5.section("remote")
        val url = remote["url"].asString() ?: return RemoteResult(null)
        val onFailure = remote["onFailure"].asString() ?: "cached-then-bundled"
        val timeoutMs = remote["timeoutMs"].asNumber() ?: 3000.0
        fun failed(code: Int, message: String): RemoteResult {
            if (onFailure == "fail") return RemoteResult(null, mk(7003, ErrorExtras(message = "remote configuration unavailable: $message", severity = "fatal")))
            if (code == 7004 || code == 7009) warnings.add(mk(code, ErrorExtras(message = message, severity = "warning")))
            else warnings.add(mk(code, ErrorExtras(message = message, severity = "recoverable")))
            return RemoteResult(null)
        }
        val r = get(url, m5, "config", timeoutMs)
        if (r.error != null) return failed(r.error.code, "remote configuration request not sent: ${r.error.message}")
        if (r.network != null) return failed(7003, r.network)
        if (r.status == null || r.status < 200 || r.status > 299) return failed(7003, "HTTP ${r.status}")
        val doc = try {
            JsonUtil.parse(r.text ?: "")
        } catch (e: Exception) {
            return failed(7003, "invalid JSON: ${e.message}")
        }
        if (doc !is JsonObject) return failed(7003, "remote document is not a JSON object")
        val sig = remote.section("signature")
        if (sig["required"].asBoolean() != false) {
            warnings.add(mk(7002, ErrorExtras(message = "remote configuration has no verifiable signature (the reference agent holds no trusted keys); cached/bundled configuration kept", severity = "recoverable")))
            return RemoteResult(null)
        }
        return RemoteResult(RemoteLayer(doc, false))
    }
}
