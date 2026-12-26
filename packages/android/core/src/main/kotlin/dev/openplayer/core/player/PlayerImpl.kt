package dev.openplayer.core.player

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.raceTimeout
import dev.openplayer.core.config.ActiveConfig
import dev.openplayer.core.config.ConfigIssue
import dev.openplayer.core.config.ConfigManager
import dev.openplayer.core.config.ConfigureResult
import dev.openplayer.core.config.DeviceFacts
import dev.openplayer.core.config.ExpandContext
import dev.openplayer.core.config.ExpandKind
import dev.openplayer.core.config.MacroException
import dev.openplayer.core.config.MacroRuntime
import dev.openplayer.core.config.MacroValues
import dev.openplayer.core.config.Macros
import dev.openplayer.core.config.Merge
import dev.openplayer.core.config.RequestExpandOptions
import dev.openplayer.core.config.RequestTemplate
import dev.openplayer.core.config.TokenProvider
import dev.openplayer.core.drm.DrmManager
import dev.openplayer.core.drm.DrmManagerHost
import dev.openplayer.core.drm.DrmRequest
import dev.openplayer.core.drm.DrmRequestFilter
import dev.openplayer.core.drm.DrmResponse
import dev.openplayer.core.drm.DrmResponseFilter
import dev.openplayer.core.drm.Expanded
import dev.openplayer.core.drm.HeartbeatFacts
import dev.openplayer.core.drm.drmRequestJson
import dev.openplayer.core.drm.drmRequestOf
import dev.openplayer.core.drm.drmResponseJson
import dev.openplayer.core.drm.drmResponseOf
import dev.openplayer.core.engine.AbrConstraints
import dev.openplayer.core.engine.KeyStatus
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.drm.ExpandOptions as DrmExpandOptions
import dev.openplayer.core.engine.BufferSettings
import dev.openplayer.core.engine.EngineAdapter
import dev.openplayer.core.engine.EngineError
import dev.openplayer.core.engine.EngineErrorMapping
import dev.openplayer.core.engine.EngineEvent
import dev.openplayer.core.engine.EngineFactory
import dev.openplayer.core.engine.EngineLoadRequest
import dev.openplayer.core.engine.EngineMappingTable
import dev.openplayer.core.engine.EnginePreferences
import dev.openplayer.core.engine.EngineServices
import dev.openplayer.core.engine.EngineSnapshot
import dev.openplayer.core.engine.EngineStats
import dev.openplayer.core.engine.EngineTextTrack
import dev.openplayer.core.engine.EngineTrackLists
import dev.openplayer.core.engine.EngineVideoTrack
import dev.openplayer.core.engine.EngineAudioTrack
import dev.openplayer.core.engine.FilterableEngine
import dev.openplayer.core.engine.NetRequest
import dev.openplayer.core.engine.RecoverableEngine
import dev.openplayer.core.engine.RequestFilter
import dev.openplayer.core.engine.SideloadedTextTrack
import dev.openplayer.core.engine.SideloadingEngine
import dev.openplayer.core.engine.SourceInfo
import dev.openplayer.core.engine.TimeRange
import dev.openplayer.core.engine.readTrackList
import dev.openplayer.core.errors.ErrorCatalogue
import dev.openplayer.core.errors.ErrorCodes
import dev.openplayer.core.errors.ErrorExtras
import dev.openplayer.core.errors.ErrorRuntime
import dev.openplayer.core.errors.MapInput
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.errors.PlatformErrorMapper
import dev.openplayer.core.overlay.OverlayCommandException
import dev.openplayer.core.overlay.OverlayContext
import dev.openplayer.core.overlay.OverlayScheduler
import dev.openplayer.core.overlay.SchedulerEnvironment
import dev.openplayer.core.overlay.Size
import dev.openplayer.core.platform.DeviceInfo
import dev.openplayer.core.platform.FullscreenDisplay
import dev.openplayer.core.platform.HttpRequest
import dev.openplayer.core.platform.KeyChain
import dev.openplayer.core.platform.LogLevels
import dev.openplayer.core.platform.LogRecord
import dev.openplayer.core.platform.OverlayScopes
import dev.openplayer.core.platform.PictureInPictureDisplay
import dev.openplayer.core.platform.PlatformServices
import dev.openplayer.core.platform.VideoRectDisplay
import dev.openplayer.core.platform.deviceKeyChain
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.policy.Guards
import dev.openplayer.core.random.CsprngRandom
import dev.openplayer.core.random.RandomSource
import dev.openplayer.core.random.ReferenceGenerator
import dev.openplayer.core.state.CallSession
import dev.openplayer.core.state.PlaybackStateMachine
import dev.openplayer.core.state.RecoveryStep
import dev.openplayer.core.state.StateMachineSettings
import dev.openplayer.core.state.StateSnapshot
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.Ids
import dev.openplayer.core.util.JsNumber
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
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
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
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Creates a player (§S2.1 OpenPlayer.create, flow F1). Throws an [OpenPlayerException] (7001, 7003, 7007 …).
 * Call it on the player's thread ([PlatformServices.loop]); the player's coroutines run there.
 */
public suspend fun createPlayer(
    options: CreateOptions,
    services: PlatformServices,
    engines: List<EngineFactory> = emptyList(),
    env: PlayerEnvironment = PlayerEnvironment(),
): Player = PlayerImpl.create(options, services, engines, env)

/**
 * The Player facade (§7 module 1, §S2.1; Kotlin port of packages/js/core/src/player/player.ts): wires the core
 * modules — ConfigManager, the playback state machine, the source resolver, the track manager, engines, the overlay
 * scheduler, the error pipeline and the logger — onto [PlatformServices] and the registered engines.
 *
 * Flows: F1 create and load (§8), §S3 rules 1–14, §S4.2–§S4.6 (configuration), §S5 (engines, fallback to the next
 * engine on 2002), §S13 (errors, auto-retry, support codes), §S11 (logging). The rules made exact by the TS facade
 * (Appendix C25) hold here unchanged: the engine pipeline of a load runs after load() returns; track preferences are
 * applied when the engine publishes its lists, before the state machine sees them; muted-fallback autoplay; auto-retry
 * (§S13.4); playback.muted until setMuted(); playback.loop.
 *
 * Kotlin specifics: every member runs on the player's thread; JavaScript `await` points of the reference that may
 * complete synchronously in Kotlin are kept as `yield()` where the order of observable effects depends on them, so
 * event and request order match the reference.
 */
internal class PlayerImpl private constructor(
    private val services: PlatformServices,
    env: PlayerEnvironment,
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
    private val scopeCfg: String,
    private val scopeAchieved: String,
    private val engineFactories: List<EngineFactory>,
    private val plugins: List<Plugin>,
    private val docs: ConfigDocuments,
    private val rt: MacroRuntime,
    val scope: CoroutineScope,
) : Player {
    private val hooks: PlayerHooks = env.hooks
    private val res: PlayerResources = env.resources
    private val catalogue: ErrorCatalogue = res.catalogue
    private val mapper: PlatformErrorMapper = res.mappings
    private val packageVersion: String = env.packageVersion
    private val packageName: String = env.packageName
    val clock: Clock = services.clock
    private var cfg: JsonObject = resolvedConfig
    private var locks: List<String> = resolvedLocks
    private var profiles: List<ComplianceProfile> = resolvedProfiles
    private val patches = mutableListOf<JsonObject>()
    private val device: DeviceInfo = services.device.info()
    private val chain: List<String> = deviceKeyChain(device)
    private var view: Size = services.display?.viewSize() ?: Size(1920.0, 1080.0)
    private val scaling: String = hooks.scaling
    private var naturalSize: Size? = null
    private var pendingNaturalSize: Size? = null
    private var source: JsonObject? = null
    private var lastSource: JsonObject? = null
    private var sessionId: String? = null
    private var sessionStartedAt: String? = null
    private var sessionSeq = 0
    private var playerSeq = 0
    private var appScreen = "player"
    private var destroyed = false
    private val adapters = LinkedHashMap<String, Deferred<EngineAdapter>>()
    private val adapterSubs = mutableListOf<() -> Unit>()
    private var active: EngineAdapter? = null
    private var activeFormat: String? = null
    private var loadGen = -1
    private val mapperCache = HashMap<EngineMappingTable, PlatformErrorMapper>()
    private var accepted = 0
    private var discarded = 0
    private var rate = 1.0
    private var volume = 1.0
    private var muted: Boolean
    private var mutedByApi = false
    private var apiAbr = AbrConstraints()
    private var mutedFallbackGen = -1
    private var tracksPublished = false
    private var stateBeforeError: String? = null
    private var retryAttempts = 0
    private var retryTimer: Int? = null
    private var refreshTimer: Int? = null
    private var stats = Stats()
    private val lastErrors = ArrayDeque<JsonObject>()
    private val unsubDisplay = mutableListOf<() -> Unit>()
    private val listeners = CopyOnWriteArrayList<PlayerListener>()
    private val tracks = TrackManager()

    private class Stats(
        var startupMs: Double? = null,
        var rebufferCount: Int = 0,
        var rebufferMs: Double = 0.0,
        var bandwidthKbps: Double? = null,
        var bytes: Double = 0.0,
        var latencySec: Double? = null,
    )

    override val id: String = Ids.uuidv7(clock.wallNow(), services.crypto::randomBytes)
    private val playerSuffix = Digest.supportSuffix(id)

    private val eventFlow = MutableSharedFlow<PlayerEvent>(extraBufferCapacity = 1024, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    override val events: SharedFlow<PlayerEvent> = eventFlow

    val logger: Logger = Logger(
        clock = clock,
        sink = services.log,
        onRecord = { r -> hooks.onLog?.invoke(r) },
        playerId = { id },
        sessionId = { sessionId },
    )

    private val sm: PlaybackStateMachine
    private val scheduler: OverlayScheduler
    private val drmManager: DrmManager
    /** ${wm.token}: the latest fingerprint token of a JSON licence (§S6.11). */
    private var wmToken: String? = null
    private val engineServices: EngineServices

    override val config: ConfigApi
    override val overlays: OverlayApi
    override val diagnostics: DiagnosticsApi
    override val drm: DrmApi
    override val commands: CommandApi
    override val timeline: TimelineApi
    override val thumbnails: ThumbnailApi
    override val ads: AdsApi
    override val analytics: AnalyticsApi
    override val captions: CaptionsApi
    override val liveTv: LiveTvApi
    override val offline: OfflineApi
    override val ui: UiApi? = null
    val internals: PlayerInternals

    init {
        muted = section("playback")["muted"].isTrue()
        logger.configure(section("logging"))
        val self = this
        sm = PlaybackStateMachine(
            clock = clock,
            engine = object : dev.openplayer.core.state.EngineControl {
                override fun load(source: JsonObject, startPosition: Double?, generation: Int) = engineLoad(source, startPosition, generation)
                override fun play() = enginePlay()
                override fun pause() = enginePause()
                override fun seek(position: Double, mode: String) = engineSeek(position, mode)
                override fun recover(step: RecoveryStep, attempt: Int) = engineRecover(step, attempt)
                override fun unload() = engineUnload()
            },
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
            onFirstFrameCb = { onFirstFrame() },
            log = { msg, data -> logger.log("debug", "engine", msg, data) },
            makeCallError = { code, extras, call -> makeError(code, extras, call) },
            callSession = { sessionId },
        )
        scheduler = OverlayScheduler(object : SchedulerEnvironment {
            override val clock: Clock get() = self.clock
            override val rng: RandomSource get() = self.rng
            override val scope: CoroutineScope get() = self.scope
            override fun view(): Size = self.view
            override fun videoNaturalSize(): Size? = self.naturalSize
            override fun scaling(): String = self.scaling
            override fun overlaysConfig(): JsonObject = section("overlays")
            override suspend fun resolveText(template: String, overlayId: String, instance: Int): String {
                val values = macroValues().toMutableMap()
                values["overlay"] = mapOf("id" to overlayId, "instance" to instance.toDouble())
                return Macros.expand(template, ExpandContext(ExpandKind.TEXT, values, overlayText = true), rt)
            }
            override fun sha256Hex(text: String): String = Digest.sha256Hex(text)
            override fun emit(type: String, data: JsonObject) = self.emit(type, data)
            override fun proof(data: JsonObject) = analyticsRecord("overlay_displayed", data, "compliance")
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
        // The DRM manager (§S6; port of packages/js/core/src/drm/manager.ts, WEB-2 mirror).
        drmManager = DrmManager(object : DrmManagerHost {
            override val clock: Clock get() = self.clock
            override val chain: List<String> get() = self.chain
            override fun randomBytes(n: Int): ByteArray = services.crypto.randomBytes(n)
            override fun baseConfig(): JsonObject = section("drm")
            override fun mergeSource(base: JsonObject, perSource: JsonObject): JsonObject = Merge.mergeLayer(base, perSource, cm.keyed)
            override suspend fun expand(url: String, headers: Map<String, String>, texts: List<String>, o: DrmExpandOptions): Expanded {
                val values = macroValues().toMutableMap()
                o.contentId?.let { values["content"] = (values["content"] ?: emptyMap()) + ("id" to it) }
                o.challenge?.let { values["challenge"] = mapOf("base64" to Encoding.base64(it), "base64url" to Encoding.base64url(it), "hex" to Encoding.hex(it)) }
                val contentId = o.contentId ?: source?.get("contentId").asString()
                val ex = Macros.expandRequest(
                    RequestTemplate(url, headers, null, texts),
                    RequestExpandOptions(
                        purpose = o.purpose, values = values, contentId = contentId, keySystem = o.keySystem, drmTemplate = o.purpose == "license",
                        tokenProviders = tokenProviders, refresh = o.refresh,
                        timeout = { ms, message, block -> raceTimeout(self.clock, self.scope, ms, message, block) },
                    ),
                    rt,
                )
                return Expanded(ex.url, ex.headers, ex.texts)
            }
            override suspend fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?, purpose: String, timeoutMs: Double): HttpResponse =
                raceTimeout(self.clock, self.scope, timeoutMs, "timeout after ${JsNumber.toString(timeoutMs)} ms") { services.http.fetch(HttpRequest(url = url, method = method, headers = headers, body = body, purpose = purpose)) }
            override fun emit(type: String, data: JsonObject) {
                if (!destroyed) self.emit(type, data)
            }
            override fun analytics(name: String, data: JsonObject, purpose: String) = analyticsRecord(name, data, purpose)
            override fun makeError(code: Int, extras: ErrorExtras): OpenPlayerException = self.makeError(code, extras)
            override fun raise(e: OpenPlayerException) = emitError(e)
            override fun fatal(e: OpenPlayerException) {
                if (loadGen >= 0 && !superseded(loadGen)) feedEngineError(loadGen, EngineError(e.code, e.message ?: "", httpStatus = e.httpStatus, fatal = e.severity == "fatal"))
            }
            override fun log(level: String, message: String) {
                logger.log(level, "drm", message, null)
            }
            override fun capsChanged() = pushAbrConstraints()
            override fun onFingerprintToken(token: String) {
                wmToken = token
            }
            override fun isLive(): Boolean = sm.isLive()
            override val scope: CoroutineScope get() = self.scope
            override fun heartbeatFacts(): HeartbeatFacts = self.heartbeatFacts()
            override fun pausePlayback() {
                try {
                    sm.pause()
                } catch (_: OpenPlayerException) {
                    // destroyed
                }
            }
            override fun subscriberIdHash(): String? = host["subscriberId"].asString()?.let { Digest.sha256Hex(it) }
        })
        engineServices = object : EngineServices {
            override val platform: PlatformServices get() = services
            override val clock: Clock get() = self.clock
            override val scope: CoroutineScope get() = self.scope
            override fun log(level: String, message: String, data: JsonObject?) {
                logger.log(level, "engine", message, data)
            }
            override fun mapError(input: MapInput, table: EngineMappingTable?): EngineErrorMapping? = mapPlatformError(input, table)
            override fun config(): JsonObject = cfg
        }
        val stubs = UnsupportedApis { message -> callError(9002, message) }
        drm = drmApi()
        commands = stubs.commands
        timeline = stubs.timeline
        thumbnails = stubs.thumbnails
        ads = stubs.ads
        analytics = stubs.analytics
        captions = stubs.captions
        liveTv = stubs.liveTv
        offline = stubs.offline

        config = object : ConfigApi {
            override fun get(): JsonObject {
                assertAlive("config.get")
                return cfg
            }
            override fun configure(patch: JsonObject): ConfigureResult {
                assertAlive("config.configure")
                return self.configure(patch)
            }
            override suspend fun refresh(): RefreshResult {
                if (destroyed) throw callError(9010, "config.refresh() on a destroyed player")
                return RefreshResult(self.refresh())
            }
            override fun getLocks(): List<String> {
                assertAlive("config.getLocks")
                return locks.toList()
            }
        }

        overlays = object : OverlayApi {
            override suspend fun show(cmd: JsonObject): OverlayHandle {
                assertAlive("overlays.show")
                val oid = try {
                    scheduler.show(cmd, "api")
                } catch (e: OverlayCommandException) {
                    throw callError(e.code, e.message ?: "invalid overlay command")
                }
                scheduler.idle()
                return OverlayHandle(oid)
            }
            override suspend fun update(id: String, patch: JsonObject) {
                throw callError(9002, "overlays.update() is not available yet: ${SubApiPhases.OVERLAYS_UPDATE}")
            }
            override suspend fun hide(id: String) {
                assertAlive("overlays.hide")
                scheduler.hide(id)
                scheduler.idle()
            }
            override suspend fun clear(filter: JsonObject?) {
                assertAlive("overlays.clear")
                scheduler.clear()
                scheduler.idle()
            }
            override fun list(): List<JsonObject> {
                assertAlive("overlays.list")
                return scheduler.list()
            }
            override fun setAppScreen(name: String) {
                assertAlive("overlays.setAppScreen")
                appScreen = name
            }
        }

        diagnostics = object : DiagnosticsApi {
            override fun setLogLevel(level: String) {
                assertAlive("diagnostics.setLogLevel")
                if (!LogLevels.isLevel(level)) throw callError(9010, "unknown log level $level")
                logger.setLevel(level)
            }
            override fun getLogs(n: Double?): List<LogRecord> {
                assertAlive("diagnostics.getLogs")
                return logger.records(n)
            }
            override suspend fun uploadLogs(ticket: String?, since: String?, level: String?): String = self.uploadLogs(ticket, since, level)
            override fun setStatsOverlay(on: Boolean) {
                assertAlive("diagnostics.setStatsOverlay")
                throw callError(9002, "diagnostics.setStatsOverlay() is not available yet: ${SubApiPhases.STATS_OVERLAY}")
            }
        }

        services.display?.let { d -> unsubDisplay.add(d.onViewResize { size -> onViewResize(size) }) }

        internals = object : PlayerInternals {
            override val clock: Clock get() = self.clock
            override val generation: Int get() = sm.generation
            override val logger: Logger get() = self.logger
            override fun stateSnapshot(): StateSnapshot = sm.snapshot()
            override fun sessionId(): String? = self.sessionId
            override fun overlayRects(): List<JsonObject> = scheduler.rects()
            override suspend fun flush() = self.flush()
            override fun engineEventCounts(): Pair<Int, Int> = accepted to discarded
            override fun activeEngine(): EngineAdapter? = active
            override fun emitPlatformEvent(type: String, data: JsonObject) {
                if (!destroyed) emit(type, data)
            }
            override fun raise(code: Int, extras: ErrorExtras): OpenPlayerException = self.raise(code, extras)
            override fun callError(code: Int, message: String): OpenPlayerException = self.callError(code, message)
        }
    }

    // ------------------------------------------------------------------ helpers

    fun section(name: String): JsonObject = cfg.section(name)

    private fun drmConfig(): JsonObject {
        val base = section("drm")
        val per = source?.get("drm") as? JsonObject
        return if (per != null) Merge.mergeLayer(base, per, cm.keyed) else base
    }

    private fun runtime(callSession: CallSession? = null): ErrorRuntime {
        val rt = ErrorRuntime(
            ts = Time.isoMs(clock.wallNow()),
            sessionId = sessionId,
            supportSuffix = sessionId?.let { Digest.supportSuffix(it) } ?: playerSuffix,
            position = if (source != null) sm.position else null,
        )
        // An error that rejects an API call carries the session in which the call was made (§S13.1).
        return if (callSession == null) rt else rt.copy(sessionId = callSession.sessionId, supportSuffix = callSession.sessionId?.let { Digest.supportSuffix(it) } ?: playerSuffix)
    }

    fun makeError(code: Int, extras: ErrorExtras = ErrorExtras(), callSession: CallSession? = null): OpenPlayerException {
        var x = extras
        if (x.attempts == null) x = x.copy(attempts = retryAttempts)
        x.url?.let { x = x.copy(url = logger.redactUrl(it)) }
        return OpenPlayerException(catalogue.get(code), x, runtime(callSession))
    }

    /** An error that rejects an API call: logged, never emitted as an event (§S13.1). */
    fun callError(code: Int, message: String): OpenPlayerException {
        val e = makeError(code, ErrorExtras(message = message))
        logger.log("warn", "platform", "API call rejected: $code ${e.name}: $message", mapOf("code" to code))
        return e
    }

    private fun assertAlive(method: String) {
        if (destroyed) throw callError(9010, "$method() on a destroyed player")
    }

    private fun recordError(data: JsonObject) {
        val sev = data["severity"].asString() ?: data["severity"]?.toString() ?: "undefined"
        val level = when (sev) {
            "fatal" -> "fatal"
            "recoverable" -> "error"
            else -> "warn"
        }
        val code = data["code"].asNumber() ?: Double.NaN
        logger.log(
            level, categoryLog(code), "${jsString(data["code"])} ${jsString(data["name"])}: ${jsString(data["message"])}",
            linkedMapOf("code" to (data["code"] ?: JsonNull), "platformCode" to (data["platformCode"] ?: JsonNull), "severity" to sev),
        )
        lastErrors.addLast(data)
        if (lastErrors.size > 20) lastErrors.removeFirst()
    }

    /** Emits an error object as `error` (fatal) or `warning` (§S13.1) and logs it (§S11). */
    fun emitError(e: OpenPlayerException) {
        val data = e.toJson()
        recordError(data)
        emit(if (e.severity == "fatal") "error" else "warning", data)
    }

    /** Raises a non-fatal error (warning event). */
    fun raise(code: Int, extras: ErrorExtras = ErrorExtras()): OpenPlayerException {
        val e = makeError(code, extras)
        emitError(e)
        return e
    }

    private fun emitIssue(i: ConfigIssue) {
        emitError(makeError(i.code, ErrorExtras(message = i.message, severity = if (i.code == 7001) "recoverable" else "warning", reason = i.reason)))
    }

    private fun emit(type: String, data: JsonObject) {
        hooks.onEvent?.invoke(type, data)
        if (listeners.isNotEmpty()) {
            val ev = PlayerEvent(type, data)
            for (l in listeners) {
                try {
                    l.onEvent(ev)
                } catch (e: Exception) {
                    logger.log("error", "plugin", "listener for $type threw", mapOf("error" to (e.message ?: e.toString())))
                }
            }
        }
        eventFlow.tryEmit(PlayerEvent(type, data))
    }

    private fun onStateMachineEvent(type: String, data: JsonObject) {
        when (type) {
            "error", "warning" -> recordError(data)
            "firstframe" -> data["startupMs"].asNumber()?.let { stats.startupMs = it }
            "bufferingend" -> if (data["cause"].asString() == "rebuffer") {
                stats.rebufferCount++
                stats.rebufferMs += data["durationMs"].asNumber() ?: 0.0
            }
            "loaded" -> tracksPublished = true
            "statechange" -> {
                val to = data["to"].asString()
                if (to == "error") stateBeforeError = data["from"].asString()
                // §S6.7: the heartbeat runs from the first `playing` of a load (and again after `ended` or a denial pause).
                if (to == "playing") drmManager.onPlaybackStarted()
                if (to == "error" || to == "ended" || to == "stopped") drmManager.onPlaybackStopped()
            }
        }
        emit(type, data)
        if (type == "error") maybeAutoRetry(data)
    }

    /** Fields of a concurrency heartbeat (§S6.7). */
    private fun heartbeatFacts(): HeartbeatFacts {
        val st = sm.state
        val state = if (st == "playing" || st == "paused" || st == "buffering" || st == "seeking") st else "paused"
        val ident = section("identity")
        val mode = ident["hash"].asString() ?: "client"
        val uid = host["userId"].asString()?.takeIf { it.isNotEmpty() }
        val salt = ident["salt"].asString()?.takeIf { it.isNotEmpty() }
        val userId = if (uid == null) null else if (mode == "client") Digest.sha256Hex(if (salt != null) "$salt:$uid" else uid) else uid
        return HeartbeatFacts(
            sessionId = sessionId,
            deviceId = deviceId,
            userId = userId,
            contentId = source?.get("contentId").asString()?.takeIf { it.isNotEmpty() },
            state = state,
            positionSec = if (sm.firstFrameShown) sm.position else null,
            ts = Time.isoMs(clock.wallNow()),
        )
    }

    private fun onFirstFrame() {
        pendingNaturalSize?.let { naturalSize = it }
        if (scopeAchieved == "player") scheduler.startLocalSchedule(true)
        else if (naturalSize != null) scheduler.relayout()
    }

    private fun onViewResize(size: Size) {
        if (destroyed) return
        view = size
        emit("resize", jsonObjectOf("width" to jsonNum(size.width), "height" to jsonNum(size.height)))
        scheduler.relayout()
    }

    private suspend fun flush() {
        repeat(3) {
            services.loop.settle()
            scheduler.idle()
        }
    }

    fun macroValues(): MacroValues {
        val app = section("app")
        val src = source ?: EMPTY
        val attrs = host.section("attributes")
        val live = src["isLive"].isTrue() || sm.isLive()
        val dur = sm.getDuration()
        return mapOf(
            "device" to deviceValues(device, deviceId, idShort, view),
            "app" to appValues(app),
            "user" to userValues(host),
            "host" to attrs.mapValues { mv(it.value) },
            "session" to mapOf("id" to sessionId, "startedAt" to sessionStartedAt),
            "content" to if (source != null) mapOf(
                "id" to mv(src["contentId"]),
                "channelId" to mv(src["channelId"]),
                "type" to if (live) (if (src["channelId"].asString() != null) "linear" else "live") else "vod",
                "title" to mv(src["title"]),
                "durationSec" to if (dur.isFinite()) dur else null,
            ) else emptyMap(),
            "player" to mapOf("version" to packageVersion, "specVersion" to PLAYER_SPEC_VERSION, "engine" to active?.id),
            "geo" to host.section("geo").mapValues { mv(it.value) },
            "subscriber" to mapOf("id" to mv(host["subscriberId"]), "vc" to mv(attrs["vc"])),
        )
    }

    /** Builds and sends one request from templates (§S4.5). */
    suspend fun request(tpl: TemplatedRequest, opts: TemplatedRequestOptions): TemplatedResponse {
        val values = macroValues().toMutableMap()
        opts.challenge?.let { values["challenge"] = mapOf("base64" to Encoding.base64(it), "base64url" to Encoding.base64url(it), "hex" to Encoding.hex(it)) }
        val expanded = try {
            Macros.expandRequest(
                RequestTemplate(tpl.url, tpl.headers, tpl.body),
                RequestExpandOptions(
                    purpose = opts.purpose, values = values, contentId = opts.contentId, keySystem = opts.keySystem, drmTemplate = opts.drmTemplate,
                    tokenProviders = tokenProviders,
                    timeout = { ms, message, block -> raceTimeout(clock, scope, ms, message, block) },
                ),
                rt,
            )
        } catch (e: MacroException) {
            // The reference awaits the (rejected) expansion: the outcome is known after the work queued so far.
            yield()
            return TemplatedResponse(error = makeError(e.code, ErrorExtras(message = "${opts.purpose} request not sent: ${e.message}", severity = if (opts.needed) "fatal" else "warning")))
        }
        // The reference awaits the expansion: the request goes out after the work queued so far (the rest of an
        // engine-event batch, for license requests).
        yield()
        return try {
            val body = tpl.bodyBytes ?: expanded.body?.let { Encoding.utf8(it) }
            val req = HttpRequest(url = expanded.url, method = tpl.method, headers = expanded.headers, body = body, purpose = opts.purpose)
            val timeoutMs = opts.timeoutMs
            val response = if (timeoutMs != null && timeoutMs > 0) raceTimeout(clock, scope, timeoutMs, "timeout after ${JsNumber.toString(timeoutMs)} ms") { services.http.fetch(req) }
            else services.http.fetch(req)
            TemplatedResponse(response = response)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            TemplatedResponse(networkError = e.message ?: e.toString())
        }
    }

    /** Analytics record (§S10.2 envelope). P1 produces overlay proofs only; P4 adds sinks and the full catalogue. */
    private fun analyticsRecord(name: String, data: JsonObject, purpose: String) {
        val sinks = section("analytics")["sinks"].asArray() ?: JsonArray(emptyList())
        val sink = sinks.firstOrNull {
            it is JsonObject && ((it["purpose"]?.takeIf { p -> p !is JsonNull }?.let { p -> p.asString() ?: p.toString() }) ?: "analytics") == purpose && it["id"].asString() != null
        } as JsonObject?
        val inSession = sessionId != null && source != null
        val src = source ?: EMPTY
        val seq = if (inSession) ++sessionSeq else ++playerSeq
        val live = src["isLive"].isTrue() || sm.isLive()
        val dur = sm.getDuration()
        val ns = naturalSize
        val display = services.display
        val event = jsonObjectOf(
            "event_id" to JsonPrimitive(Ids.uuidv7(clock.wallNow(), services.crypto::randomBytes)),
            "event" to JsonPrimitive(name),
            "seq" to JsonPrimitive(seq),
            "ts" to JsonPrimitive(Time.isoMs(clock.wallNow())),
            "mono_ms" to jsonNum(Math.floor(clock.now())),
            "clock_offset_ms" to JsonNull,
            "session_id" to (if (inSession) JsonPrimitive(sessionId) else JsonNull),
            "player_id" to JsonPrimitive(id),
            "content" to if (inSession) jsonObjectOf(
                "id" to (src["contentId"].asString()?.let { JsonPrimitive(it) } ?: JsonNull),
                "type" to JsonPrimitive(if (live) (if (src["channelId"].asString() != null) "linear" else "live") else "vod"),
                "channel_id" to (src["channelId"].asString()?.let { JsonPrimitive(it) } ?: JsonNull),
                "duration_s" to (if (dur.isFinite()) jsonNum(dur) else JsonNull),
                "rating" to JsonNull,
            ) else JsonNull,
            "playback" to if (inSession) jsonObjectOf(
                "position_s" to jsonNum(sm.position), "state" to JsonPrimitive(sm.state), "context" to JsonPrimitive("content"),
                "engine" to (active?.id?.let { JsonPrimitive(it) } ?: JsonNull),
                "bitrate_kbps" to (tracks.currentVariant()?.bitrateKbps?.let { jsonNum(it) } ?: JsonNull),
                "width" to (ns?.let { jsonNum(it.width) } ?: JsonNull), "height" to (ns?.let { jsonNum(it.height) } ?: JsonNull),
                "fps" to JsonNull, "video_codec" to JsonNull, "audio_codec" to JsonNull,
                "audio_lang" to (tracks.audioLanguage()?.let { JsonPrimitive(it) } ?: JsonNull), "text_lang" to JsonNull,
                "rate" to jsonNum(rate), "volume" to jsonNum(volume), "muted" to JsonPrimitive(muted),
                "fullscreen" to JsonPrimitive((display as? FullscreenDisplay)?.isFullscreen() ?: false),
                "pip" to JsonPrimitive((display as? PictureInPictureDisplay)?.isPictureInPicture() ?: false),
                "casting" to JsonPrimitive(false),
                "live_latency_s" to (stats.latencySec?.let { jsonNum(it) } ?: JsonNull), "buffer_s" to JsonNull,
                "bandwidth_kbps" to (stats.bandwidthKbps?.let { jsonNum(it) } ?: JsonNull), "cdn" to JsonNull,
            ) else JsonNull,
            "data" to data,
        )
        val sinkId = sink?.get("id").asString() ?: "capture"
        logger.log("debug", "analytics", "analytics event $name", linkedMapOf("sink" to sinkId, "purpose" to purpose))
        hooks.onAnalytics?.invoke(sinkId, purpose, event)
    }

    private fun mapPlatformError(input: MapInput, table: EngineMappingTable?): EngineErrorMapping? {
        val m = if (table == null) mapper else mapperCache.getOrPut(table) {
            PlatformErrorMapper(mapper.sources + table.sources, mapper.common, mapper.rows + table.rows)
        }
        val r = m.resolve(input)
        if (r.via == "unknown-source" || r.via == "namespace-mismatch") return null
        val code = r.code ?: return EngineErrorMapping(null, "warning", r.via, r.rule?.id)
        var severity = catalogue.get(code).severity
        if (code in 1002..1004 && input.context?.requestType == "manifest") severity = "fatal"
        return EngineErrorMapping(code, severity, r.via, r.rule?.id)
    }

    // ------------------------------------------------------------------ plugins and remote refresh

    private suspend fun setupPlugins() {
        val entries = (cfg["plugins"].asArray() ?: JsonArray(emptyList())).filterIsInstance<JsonObject>()
        for (p in plugins) {
            val mine = entries.filter { it["name"].asString() == p.name }
            val list = mine.ifEmpty { listOf(jsonObjectOf("id" to JsonPrimitive(p.name), "options" to EMPTY)) }
            for (e in list) {
                try {
                    p.setup(object : PluginContext {
                        override val player: Player get() = this@PlayerImpl
                        override val options: JsonObject = e["options"] as? JsonObject ?: EMPTY
                        override val id: String = e["id"].asString() ?: p.name
                        override fun log(level: String, message: String, data: JsonObject?) {
                            logger.log(level, "plugin", "${p.name}: $message", data)
                        }
                        override fun addDrmRequestFilter(fn: DrmRequestFilter) = drmManager.addPluginFilters(fn, null)
                        override fun addDrmResponseFilter(fn: DrmResponseFilter) = drmManager.addPluginFilters(null, fn)
                    })
                } catch (err: kotlinx.coroutines.CancellationException) {
                    throw err
                } catch (err: Exception) {
                    raise(7008, ErrorExtras(message = "plugin ${p.name} failed in setup: ${err.message ?: err.toString()}", reason = p.name))
                }
            }
        }
    }

    private fun scheduleRemoteRefresh() {
        refreshTimer?.let { clock.clearTimer(it) }
        refreshTimer = null
        val remote = section("remote")
        val url = remote["url"].asString()
        if (url.isNullOrEmpty()) return
        val sec = remote["refreshIntervalSec"].asNumber()?.takeIf { it > 0 } ?: 900.0
        val b = services.crypto.randomBytes(2)
        val u = (((b[0].toInt() and 0xFF) shl 8) or (b[1].toInt() and 0xFF)) / 65536.0
        val delay = Math.round(sec * 1000 * (0.9 + 0.2 * u)).toDouble()
        refreshTimer = clock.setTimer(delay) {
            refreshTimer = null
            if (destroyed) return@setTimer
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    refresh()
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // refresh failures are reported as events
                } finally {
                    scheduleRemoteRefresh()
                }
            }
        }
    }

    // ------------------------------------------------------------------ configuration API (§S2.1 ConfigApi)

    private fun configure(patch: JsonObject): ConfigureResult {
        val r = cm.configure(ActiveConfig(cfg, locks, profiles), patch)
        for (i in r.issues) emitIssue(i)
        val firstReject = r.result.rejected.firstOrNull { it.code == 7001 }
        if (firstReject != null) {
            emit("config:error", jsonObjectOf("code" to JsonPrimitive(7001), "reason" to JsonPrimitive(firstReject.reason), "rejected" to r.result.rejectedJson()))
        } else if (r.changed) {
            cfg = r.config
            patches.add(patch)
            emit("config:updated", jsonObjectOf("applied" to JsonArray(r.result.applied.map { JsonPrimitive(it) }), "deferred" to r.result.deferredJson()))
            applyHot(r.result.applied)
        }
        return r.result
    }

    private fun applyHot(applied: List<String>) {
        logger.configure(section("logging"))
        if (applied.any { it == "/" || it.startsWith("/streaming/abr") }) pushAbrConstraints()
        if (applied.any { it == "/" || it.startsWith("/overlays/fingerprint") }) {
            if (scopeAchieved != "player" || sm.firstFrameShown) scheduler.startLocalSchedule(scopeAchieved == "player")
        }
    }

    /** ConfigApi.refresh(): fetch layer 6 again and re-resolve layers 1–9 (§S4.3); rejected as a whole on failure. */
    private suspend fun refresh(): Boolean {
        val warnings = mutableListOf<OpenPlayerException>()
        val m5 = Merge.mergeAll(listOf(cm.defaults, hooks.platformDefaults ?: res.platformDefaults ?: EMPTY) + baseExtends + listOf(baseMain), cm.keyed)
        val remote = docs.fetchRemote(m5, { code, extras -> makeError(code, extras) }, warnings)
        for (w in warnings) emitError(w)
        val fatal = remote.fatal
        if (fatal != null) {
            emitError(makeError(fatal.code, ErrorExtras(message = fatal.message, severity = "recoverable")))
            return false
        }
        val resolved = cm.resolve(baseExtends, baseMain, remote.layer, baseConfigOverrides, sessionId)
        val fatalIssue = resolved.issues.firstOrNull { it.severity == "fatal" }
        if (fatalIssue != null) {
            emitError(makeError(7001, ErrorExtras(message = "refresh rejected: ${fatalIssue.message}", severity = "recoverable", reason = fatalIssue.reason ?: "validation")))
            emit("config:error", jsonObjectOf("code" to JsonPrimitive(7001), "reason" to JsonPrimitive(fatalIssue.reason ?: "validation")))
            return false
        }
        var config = resolved.config
        for (p in patches) config = Merge.mergeLayer(config, cm.configure(ActiveConfig(config, resolved.locks, resolved.profiles), p).config, cm.keyed)
        for (i in resolved.issues) emitIssue(i)
        cfg = config
        locks = resolved.locks
        profiles = resolved.profiles
        emit("config:updated", jsonObjectOf("applied" to JsonArray(listOf(JsonPrimitive("/"))), "deferred" to JsonArray(emptyList())))
        applyHot(listOf("/"))
        return remote.layer != null
    }

    // ------------------------------------------------------------------ engine pipeline (§S5)

    private fun superseded(gen: Int): Boolean = destroyed || loadGen != gen || sm.generation != gen

    private fun engineLoad(source: JsonObject, startPosition: Double?, gen: Int) {
        loadGen = gen
        active = null
        activeFormat = null
        drmManager.beginLoad(source)
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                runEngineLoad(source, startPosition, gen)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                logger.log("error", "engine", "engine pipeline failed", mapOf("error" to (e.message ?: e.toString())))
                if (!superseded(gen)) feedEngineError(gen, EngineError(3003, "engine pipeline failed: ${e.message ?: e.toString()}"))
            }
        }
    }

    private suspend fun runEngineLoad(src: JsonObject, startPosition: Double?, gen: Int) {
        val url = src["url"].asString() ?: ""
        val detected = SourceResolver.detectFormat(url, src["type"].asString()) { u -> probeContentType(u) }
        yield()
        if (superseded(gen)) return
        val drmMember = src["drm"] as? JsonObject
        val info = SourceInfo(url = url, format = detected.format, mimeType = detected.mimeType, protected = drmMember != null && drmMember.isNotEmpty(), isLive = src["isLive"].asBoolean())
        val choice = SourceResolver.engineChoice(src, section("playback"), chain)
        val order = SourceResolver.orderEngines(choice, engineFactories, info, services)
        yield()
        if (superseded(gen)) return
        for (id in order.unknown) logger.log("warn", "engine", "engine $id named by playback.engine is not registered", mapOf("engine" to id))
        val tried = order.rejected.toMutableList()
        for (f in order.candidates) {
            if (superseded(gen)) return
            val adapter = try {
                ensureAdapter(f).await()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                logger.log("error", "engine", "engine ${f.id} failed to attach", mapOf("error" to (e.message ?: e.toString())))
                tried.add(f.id)
                continue
            }
            yield()
            if (superseded(gen)) return
            active = adapter
            activeFormat = detected.format
            try {
                configureAdapter(adapter)
                val req = buildLoadRequest(gen, src, startPosition, detected, adapter)
                yield()
                if (superseded(gen)) return
                logger.log("info", "engine", "loading with ${f.id}", linkedMapOf("engine" to f.id, "format" to detected.format, "via" to detected.via, "generation" to gen))
                val result = adapter.load(req)
                yield()
                if (superseded(gen)) return
                logger.log("debug", "engine", "engine ${f.id} loaded", linkedMapOf("format" to result.format, "isLive" to result.isLive, "durationSec" to result.durationSec))
                return
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                yield()
                if (superseded(gen)) return
                val ee = toEngineError(e)
                if (ee.code == 2002) {
                    tried.add(f.id)
                    logger.log("warn", "engine", "engine ${f.id} cannot play this source (2002); trying the next engine", linkedMapOf("engine" to f.id, "message" to ee.message))
                    active = null
                    try {
                        adapter.unload()
                    } catch (x: kotlinx.coroutines.CancellationException) {
                        throw x
                    } catch (_: Exception) {
                    }
                    continue
                }
                feedEngineError(gen, ee)
                return
            }
        }
        if (superseded(gen)) return
        feedEngineError(gen, EngineError(2002, "no engine can play ${detected.format} from ${logger.redactUrl(url)}${if (tried.isNotEmpty()) " (tried ${tried.joinToString(", ")})" else ""}"))
    }

    private fun ensureAdapter(f: EngineFactory): Deferred<EngineAdapter> {
        adapters[f.id]?.let { return it }
        val d = scope.async(start = CoroutineStart.UNDISPATCHED) {
            val a = f.create()
            adapterSubs.add(a.on { ev -> onEngineEvent(a, ev) })
            a.attach(services.display?.mediaView(), engineServices)
            a.setDrmBridge(drmManager.bridge)
            a
        }
        adapters[f.id] = d
        d.invokeOnCompletion { e -> if (e != null && adapters[f.id] === d) adapters.remove(f.id) }
        return d
    }

    private fun configureAdapter(a: EngineAdapter) {
        a.setDrmBridge(drmManager.bridge)
        if (a.capabilities.networkHooks && a is FilterableEngine) a.setRequestFilter(makeRequestFilter())
        a.setAbrConstraints(effectiveAbr())
    }

    /** Headers (streaming.requestHeaders then Source.headers) and URL tokens added to manifest and segment requests. */
    private fun makeRequestFilter(): RequestFilter = RequestFilter { r: NetRequest ->
        if (r.type != "manifest" && r.type != "init" && r.type != "segment") return@RequestFilter r
        val tpl = headerTemplates()
        val query = section("streaming").section("urlTokens")["query"] as? JsonObject ?: EMPTY
        if (tpl.isEmpty() && query.isEmpty()) return@RequestFilter r
        try {
            val values = macroValues()
            fun opts() = RequestExpandOptions(
                purpose = r.type, values = values, tokenProviders = tokenProviders,
                timeout = { ms, message, block -> raceTimeout(clock, scope, ms, message, block) },
            )
            val ex = Macros.expandRequest(RequestTemplate("https://openplayer.invalid/", tpl), opts(), rt)
            var url = r.url
            for ((k, v) in query) {
                val s = v.asString() ?: continue
                val value = Macros.expandRequest(RequestTemplate("https://openplayer.invalid/", mapOf("v" to s)), opts(), rt).headers["v"] ?: ""
                url = setQueryParam(url, k, value)
            }
            r.copy(url = url, headers = LinkedHashMap(r.headers).apply { putAll(ex.headers) })
        } catch (e: MacroException) {
            raise(e.code, ErrorExtras(message = "${r.type} request headers not added: ${e.message}", severity = "warning"))
            r
        }
    }

    private fun headerTemplates(): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        val st = section("streaming")
        for (src in listOf(st["requestHeaders"], source?.get("headers"))) {
            if (src !is JsonObject) continue
            for ((k, v) in src) {
                val s = v.asString() ?: continue
                out.keys.filter { it.equals(k, ignoreCase = true) }.forEach { out.remove(it) }
                out[k] = s
            }
        }
        return out
    }

    private suspend fun buildLoadRequest(gen: Int, src: JsonObject, startPosition: Double?, detected: SourceResolver.Detected, a: EngineAdapter): EngineLoadRequest {
        val pb = section("playback")
        val st = section("streaming")
        val abr = st.section("abr")
        val buffer = st.section("buffer")
        var headers: Map<String, String> = emptyMap()
        val hooksOn = a.capabilities.networkHooks && a is FilterableEngine
        val tpl = headerTemplates()
        if (!hooksOn && tpl.isNotEmpty()) {
            try {
                headers = Macros.expandRequest(
                    RequestTemplate("https://openplayer.invalid/", tpl),
                    RequestExpandOptions(purpose = "manifest", values = macroValues(), tokenProviders = tokenProviders, timeout = { ms, message, block -> raceTimeout(clock, scope, ms, message, block) }),
                    rt,
                ).headers
            } catch (e: MacroException) {
                raise(e.code, ErrorExtras(message = "request headers not added: ${e.message}", severity = "warning"))
            }
        }
        val maxMem = buffer["maxMemoryMB"]
        val mem = if (maxMem is JsonObject) KeyChain.resolveMap(maxMem, chain).asNumber() else maxMem.asNumber()
        val textTracks = (src["textTracks"].asArray() ?: JsonArray(emptyList())).mapNotNull { SideloadedTextTrack.fromJson(it) }
        if (!mutedByApi) muted = pb["muted"].isTrue()
        val prefs = trackPreferences()
        val drmCfg = drmConfig()
        return EngineLoadRequest(
            generation = gen,
            url = src["url"].asString() ?: "",
            format = detected.format,
            mimeType = detected.mimeType,
            startPosition = startPosition,
            source = src,
            headers = headers,
            preferences = EnginePreferences(prefs.audioLanguages, prefs.textLanguages, prefs.textTrackDefault),
            abr = effectiveAbr(),
            abrAlgorithm = abr["algorithm"].asString() ?: "dynamic",
            startBitrateKbps = abr["startBitrateKbps"].asNumber(),
            buffer = BufferSettings(buffer["forwardGoalSec"].asNumber(), buffer["rebufferGoalSec"].asNumber(), buffer["backwardSec"].asNumber(), mem),
            retry = st.section("retry"),
            lowLatency = st.section("lowLatency"),
            drm = if (drmCfg.isNotEmpty()) drmCfg else null,
            textTracks = textTracks,
            muted = muted,
            volume = volume,
            playbackRate = rate,
        )
    }

    private suspend fun probeContentType(url: String): String? {
        val t = section("streaming").section("retry").section("timeoutMs")
        val timeoutMs = t["manifest"].asNumber() ?: 10000.0
        return try {
            val r = raceTimeout(clock, scope, timeoutMs, "timeout") {
                services.http.fetch(HttpRequest(url = url, method = "HEAD", headers = emptyMap(), purpose = "manifest"))
            }
            r.headers["content-type"]
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    private fun enginePlay() {
        val a = active ?: return
        val gen = loadGen
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                a.play()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                // A rejection is handled after the current call stack, as a promise rejection is.
                yield()
                onPlayRejected(a, gen, e)
            }
        }
    }

    private fun enginePause() {
        active?.pause()
    }

    private fun engineSeek(t: Double, mode: String) {
        val a = active ?: return
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                a.seek(t, mode)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                logger.log("warn", "engine", "engine seek failed", linkedMapOf("error" to (e.message ?: e.toString()), "position" to t))
            }
        }
    }

    private fun engineRecover(step: RecoveryStep, attempt: Int) {
        val a = active ?: return
        logger.log("warn", "buffer", "stall recovery ${step.wire} (attempt $attempt)", linkedMapOf("step" to step.wire, "attempt" to attempt, "position" to sm.position))
        if (a is RecoverableEngine) {
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    a.recover(step, attempt)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    logger.log("warn", "engine", "engine recovery failed", linkedMapOf("step" to step.wire, "error" to (e.message ?: e.toString())))
                }
            }
            return
        }
        // Emulation with seeks (§S3 rule 3) for engines without recover().
        val pos = sm.position
        var target = pos + 0.1
        if (step == RecoveryStep.GAP_JUMP) {
            val next = a.snapshot().buffered.firstOrNull { it.start > pos && it.start - pos <= 1 }
            target = if (next != null) next.start + 0.01 else pos + 0.1
        } else if (step == RecoveryStep.RELOAD_SEGMENT || step == RecoveryStep.RESET_PIPELINE) {
            target = pos
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                a.seek(target, "accurate")
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
            }
        }
        if (step == RecoveryStep.RESET_PIPELINE) {
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    a.play()
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun engineUnload() {
        loadGen = -1
        drmManager.endLoad()
        val a = active
        active = null
        if (a != null) {
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    a.unload()
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    logger.log("warn", "engine", "engine unload failed", mapOf("error" to (e.message ?: e.toString())))
                }
            }
        }
    }

    private fun onPlayRejected(a: EngineAdapter, gen: Int, e: Exception) {
        if (superseded(gen) || a !== active) return
        val ee = when (e) {
            is EngineError -> e
            is PlayRefusedException -> EngineError(9005, "play() refused by the autoplay policy (${e.reason})", fatal = false)
            else -> EngineError(3003, "play() failed: ${e.message ?: e.toString()}", fatal = false)
        }
        onEngineEvent(a, EngineEvent.error(ee.code, ee.fatal && ee.code != 9005, ee.message, ee.platformCode, generation = gen))
    }

    /** Feeds an engine-level failure into the state machine as a fatal engine `error` event of generation [gen]. */
    private fun feedEngineError(gen: Int, e: EngineError) {
        val ev = EngineEvent.error(e.code, e.fatal, e.message, e.platformCode, e.httpStatus, e.url, generation = gen)
        // The reference's feed carries code, fatal, message, generation, platformCode, httpStatus and url (no requestType).
        if (sm.handleEngineEvent(ev.json)) accepted++ else discarded++
    }

    private fun trackPreferences(): TrackPreferences {
        val pb = section("playback")
        fun strs(v: JsonElement?): List<String> = v.asArray()?.mapNotNull { it.asString() } ?: emptyList()
        val ttd = pb["textTrackDefault"].asString().let { if (it == "off" || it == "on") it else "forced-only" }
        return TrackPreferences(strs(pb["preferredAudioLanguages"]), strs(pb["preferredTextLanguages"]), ttd, device.locale)
    }

    private class Before(val audio: String?, val text: String?, val published: Boolean)

    /** Normalised engine events (§S5) of the active adapter (§S3 rule 14). */
    private fun onEngineEvent(a: EngineAdapter, ev: EngineEvent) {
        if (destroyed || a !== active || ev.generation != loadGen.toDouble()) {
            discarded++
            logger.log("debug", "engine", "engine event discarded", linkedMapOf("type" to ev["type"], "generation" to ev["generation"], "current" to loadGen))
            return
        }
        val gen = loadGen
        // The selection before this event: a `tracks` update below may change it (audiotrackchange/texttrackchange only
        // for changes after `loaded`: the selection made before it is part of `loaded`).
        val before = Before(tracks.selectedAudioId, tracks.selectedTextId, tracksPublished)
        when (ev.type) {
            "error" -> if (ev.number("code") == 9005.0 && autoplayMuteRetry(a, gen, ev.string("message"))) {
                accepted++
                return
            }
            "tracks" -> {
                val actions = tracks.update(
                    EngineTrackLists(
                        video = readTrackList(ev["video"]) { EngineVideoTrack.fromJson(it) },
                        audio = readTrackList(ev["audio"]) { EngineAudioTrack.fromJson(it) },
                        text = readTrackList(ev["text"]) { EngineTextTrack.fromJson(it) },
                    ),
                    trackPreferences(),
                )
                actions.audio?.let { a.selectAudio(it) }
                if (actions.textSet) a.selectText(actions.text)
            }
            "variantchange" -> {
                val to = ev["to"] as? JsonObject
                val w = to?.get("width").asNumber()
                val h = to?.get("height").asNumber()
                if (w != null && h != null) pendingNaturalSize = Size(w, h)
            }
            "ended" -> {
                val pb = section("playback")
                if (pb["loop"].isTrue() && !sm.isLive() && (sm.state == "playing" || sm.state == "buffering")) {
                    accepted++
                    scope.launch(start = CoroutineStart.UNDISPATCHED) {
                        try {
                            a.seek(0.0, "accurate")
                            a.play()
                        } catch (e: kotlinx.coroutines.CancellationException) {
                            throw e
                        } catch (_: Exception) {
                        }
                    }
                    return
                }
            }
        }
        if (!sm.handleEngineEvent(ev.json)) {
            discarded++
            return
        }
        accepted++
        afterEngineEvent(ev, before)
    }

    private fun tracksPayload(): JsonObject = jsonObjectOf(
        "video" to JsonArray(tracks.video().map { it.toJson() }),
        "audio" to JsonArray(tracks.audio().map { it.toJson() }),
        "text" to JsonArray(tracks.text().map { it.toJson() }),
    )

    private fun afterEngineEvent(ev: EngineEvent, before: Before) {
        when (ev.type) {
            "tracks" -> if (tracksPublished && sm.state != "loading") {
                emit("tracks", tracksPayload())
                if (before.published && before.audio != tracks.selectedAudioId) {
                    emit("audiotrackchange", jsonObjectOf("from" to orNull(tracks.audioTrack(before.audio)?.toJson()), "to" to orNull(tracks.audioTrack(tracks.selectedAudioId)?.toJson())))
                }
                if (before.published && before.text != tracks.selectedTextId) {
                    emit("texttrackchange", jsonObjectOf("from" to orNull(tracks.textTrack(before.text)?.toJson()), "to" to orNull(tracks.textTrack(tracks.selectedTextId)?.toJson())))
                }
            }
            "variantchange" -> {
                val to = EngineVideoTrack.fromJson(ev["to"]) ?: return
                val prev = tracks.setVariant(to)
                emit(
                    "videoqualitychange",
                    jsonObjectOf(
                        "from" to (prev?.let { TrackRules.toVideoTrack(it, it.id).toJson() } ?: JsonNull),
                        "to" to TrackRules.toVideoTrack(to, to.id).toJson(),
                        "reason" to ev["reason"],
                    ),
                )
                val pending = pendingNaturalSize
                if (sm.firstFrameShown && pending != null) {
                    val ns = naturalSize
                    val changed = ns == null || ns.width != pending.width || ns.height != pending.height
                    naturalSize = pending
                    if (changed) scheduler.relayout()
                }
            }
            "ratechange" -> {
                val r = ev.number("rate")
                if (r != null && r != rate) {
                    rate = r
                    emit("ratechange", jsonObjectOf("rate" to jsonNum(r)))
                }
            }
            "volumechange" -> {
                val v = ev.number("volume") ?: volume
                val m = ev.boolean("muted") ?: muted
                if (v != volume || m != muted) {
                    volume = v
                    muted = m
                    emit("volumechange", jsonObjectOf("volume" to jsonNum(v), "muted" to JsonPrimitive(m)))
                }
            }
            "cues" -> emit("cue", jsonObjectOf("trackId" to ev["trackId"], "cues" to (ev["cues"] ?: JsonNull)))
            "metadata" -> emit("metadata", JsonObject(ev.json.filterKeys { it != "type" && it != "generation" }))
            "latency" -> {
                stats.latencySec = ev.number("latencySec")
                emit("livelatency", jsonObjectOf("sec" to ev["latencySec"]))
            }
            "bandwidth" -> stats.bandwidthKbps = ev.number("estimateKbps")
            "request" -> {
                ev.number("bytes")?.let { stats.bytes += it }
                logger.log(
                    "trace", "net", "${jsString(ev["requestType"])} ${jsString(ev["status"])} ${jsString(ev["url"])}",
                    linkedMapOf("type" to ev["requestType"], "status" to ev["status"], "durationMs" to (ev["durationMs"] ?: JsonNull), "bytes" to (ev["bytes"] ?: JsonNull)),
                )
            }
            "drm" -> {
                val kid = ev.string("kid")
                val status = ev.string("status")
                if (ev.string("kind") == "keystatus" && kid != null && status != null) drmManager.onKeyStatuses(listOf(KeyStatus(kid, status, ev.string("keySystem"), ev.string("sessionId"))))
            }
        }
    }

    /** playback.autoplay "muted-fallback" (§S13.3 9005): true when the refusal was handled by muting. */
    private fun autoplayMuteRetry(a: EngineAdapter, gen: Int, message: String?): Boolean {
        val pb = section("playback")
        if (pb["autoplay"].asString() != "muted-fallback" || muted || mutedFallbackGen == gen) return false
        mutedFallbackGen = gen
        raise(9005, ErrorExtras(message = "${message ?: "autoplay refused"}; retrying muted (playback.autoplay muted-fallback)", severity = "recoverable"))
        muted = true
        a.setMuted(true)
        emit("volumechange", jsonObjectOf("volume" to jsonNum(volume), "muted" to JsonPrimitive(true)))
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                a.play()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                yield()
                onPlayRejected(a, gen, e)
            }
        }
        return true
    }

    private fun maybeAutoRetry(err: JsonObject) {
        val code = err["code"].asNumber()?.toInt() ?: 0
        val last = lastSource
        if (code !in ErrorCodes.AUTO_RETRY_CODES || destroyed || last == null) return
        val ar = section("playback").section("autoRetry")
        val max = ar["maxAttempts"].asNumber() ?: 2.0
        if (retryAttempts >= max) return
        val delays = ar["delayMs"].asArray()?.mapNotNull { it.asNumber() }?.takeIf { (ar["delayMs"] as JsonArray).isNotEmpty() } ?: listOf(2000.0, 8000.0)
        val delay = delays.getOrNull(minOf(retryAttempts, delays.size - 1)) ?: 2000.0
        val src = LinkedHashMap(last)
        if (sm.isLive()) src.remove("startPosition") else src["startPosition"] = jsonNum(sm.position)
        val retrySource = JsonObject(src)
        val resume = stateBeforeError == "playing" || stateBeforeError == "buffering"
        retryTimer?.let { clock.clearTimer(it) }
        logger.log("info", "platform", "auto-retry ${retryAttempts + 1}/${JsNumber.toString(max)} in ${JsNumber.toString(delay)} ms", linkedMapOf("code" to code, "delayMs" to delay))
        retryTimer = clock.setTimer(delay) {
            retryTimer = null
            if (destroyed || sm.state != "error") return@setTimer
            retryAttempts++
            loadInternal(retrySource, true)
            if (resume) sm.play("auto")
        }
    }

    private fun cancelRetry() {
        retryTimer?.let { clock.clearTimer(it) }
        retryTimer = null
    }

    // ------------------------------------------------------------------ public API (§S2.1)

    override val state: String get() = sm.state

    override fun addListener(listener: PlayerListener): Unsubscribe {
        assertAlive("on")
        listeners.add(listener)
        return Unsubscribe { listeners.remove(listener) }
    }

    override suspend fun load(source: Source) {
        if (destroyed) throw callError(9010, "load() on a destroyed player")
        cancelRetry()
        retryAttempts = 0
        loadInternal(source.json, false).await()
    }

    private fun loadInternal(src: JsonObject, retry: Boolean): Deferred<Unit> {
        val kept = if (retry && sessionId != null) sessionId to sessionStartedAt else null
        if (source != null) endContent()
        source = src
        lastSource = src
        if (kept != null) {
            // An automatic retry continues the analytics session of the failed attempt (§S13.4).
            sessionId = kept.first
            sessionStartedAt = kept.second
        } else {
            sessionId = Ids.uuidv7(clock.wallNow(), services.crypto::randomBytes)
            sessionStartedAt = Time.isoMs(clock.wallNow())
            sessionSeq = 0
        }
        naturalSize = null
        pendingNaturalSize = null
        tracks.reset()
        tracksPublished = false
        mutedFallbackGen = -1
        stats = Stats()
        logger.log(
            "info", "platform", if (retry) "auto-retry load" else "load",
            linkedMapOf("url" to src["url"].asString(), "type" to (src["type"].asString() ?: "auto"), "contentId" to src["contentId"].asString()),
        )
        return sm.load(src)
    }

    override suspend fun unload() {
        if (destroyed) throw callError(9010, "unload() on a destroyed player")
        cancelRetry()
        val had = source != null
        val d = sm.unload()
        if (had) endContent()
        d.await()
    }

    /** Content change (§S7.7 rule 7): content-scope overlays end; a player-scope host restarts at the next first frame. */
    private fun endContent() {
        scheduler.contentChanged()
        source = null
        sessionId = null
        naturalSize = null
        pendingNaturalSize = null
    }

    override suspend fun destroy() {
        if (destroyed) return
        cancelRetry()
        refreshTimer?.let { clock.clearTimer(it) }
        refreshTimer = null
        if (source != null) endContent()
        scheduler.clear("content-change")
        scheduler.idle()
        destroyed = true
        sm.destroy().await()
        for (u in adapterSubs.toList()) u()
        adapterSubs.clear()
        for (d in adapters.values.toList()) {
            try {
                d.await().destroy()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                // destroy failures are ignored
            }
        }
        adapters.clear()
        active = null
        for (pl in plugins) {
            try {
                pl.teardown()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                // teardown failures are ignored
            }
        }
        for (u in unsubDisplay.toList()) u()
        unsubDisplay.clear()
        services.display?.release()
        logger.log("info", "platform", "player destroyed")
    }

    override suspend fun play() {
        if (destroyed) throw callError(9010, "play() on a destroyed player")
        sm.play().await()
    }

    override fun pause() {
        assertAlive("pause")
        sm.pause()
    }

    override fun togglePlay() {
        assertAlive("togglePlay")
        sm.togglePlay()
    }

    override suspend fun seek(position: Double, mode: String, reason: String) {
        if (destroyed) throw callError(9010, "seek() on a destroyed player")
        if (!position.isFinite()) throw callError(9010, "seek() needs a finite position, got ${JsNumber.toString(position)}")
        sm.seek(position, mode, reason).await()
    }

    override suspend fun seekBy(deltaSec: Double, reason: String) {
        if (destroyed) throw callError(9010, "seekBy() on a destroyed player")
        seek(sm.position + deltaSec, "accurate", reason)
    }

    override suspend fun seekToLive() {
        if (destroyed) throw callError(9010, "seekToLive() on a destroyed player")
        if (!sm.isLive()) throw callError(9010, "seekToLive() needs a live source")
        val range = active?.snapshot()?.seekable
        seek(range?.end ?: sm.position, "accurate", "live-edge")
    }

    override fun setPlaybackRate(rate: Double) {
        assertAlive("setPlaybackRate")
        if (!rate.isFinite() || rate <= 0) throw callError(9010, "invalid playback rate ${JsNumber.toString(rate)}")
        if (rate == this.rate) return
        this.rate = rate
        active?.setPlaybackRate(rate)
        emit("ratechange", jsonObjectOf("rate" to jsonNum(rate)))
    }

    override fun setVolume(v: Double) {
        assertAlive("setVolume")
        if (v.isNaN()) throw callError(9010, "invalid volume ${JsNumber.toString(v)}")
        val vol = minOf(1.0, maxOf(0.0, v))
        if (vol == volume) return
        volume = vol
        active?.setVolume(vol)
        emit("volumechange", jsonObjectOf("volume" to jsonNum(vol), "muted" to JsonPrimitive(muted)))
    }

    override fun setMuted(m: Boolean) {
        assertAlive("setMuted")
        mutedByApi = true
        if (m == muted) return
        muted = m
        active?.setMuted(m)
        emit("volumechange", jsonObjectOf("volume" to jsonNum(volume), "muted" to JsonPrimitive(m)))
    }

    override fun getPosition(): Double {
        assertAlive("getPosition")
        return sm.position
    }

    override fun getDuration(): Double {
        assertAlive("getDuration")
        return sm.getDuration()
    }

    override fun getSeekableRange(): TimeRange? {
        assertAlive("getSeekableRange")
        return active?.snapshot()?.seekable
    }

    override fun getBufferedRanges(): List<TimeRange> {
        assertAlive("getBufferedRanges")
        return active?.snapshot()?.buffered ?: emptyList()
    }

    override fun getLiveLatency(): Double? {
        assertAlive("getLiveLatency")
        val a = active
        if (!sm.isLive() || a == null) return null
        return a.snapshot().latencySec ?: stats.latencySec
    }

    override fun getProgramDateTime(): String? {
        assertAlive("getProgramDateTime")
        return active?.snapshot()?.programDateTime
    }

    override fun isLive(): Boolean {
        assertAlive("isLive")
        return sm.isLive()
    }

    override fun isPlayingAd(): Boolean {
        assertAlive("isPlayingAd")
        return false
    }

    override fun getPlaybackRate(): Double {
        assertAlive("getPlaybackRate")
        return rate
    }

    override fun getVolume(): Double {
        assertAlive("getVolume")
        return volume
    }

    override fun isMuted(): Boolean {
        assertAlive("isMuted")
        return muted
    }

    override fun getVideoTracks(): List<VideoTrack> {
        assertAlive("getVideoTracks")
        return tracks.video()
    }

    override fun getAudioTracks(): List<AudioTrack> {
        assertAlive("getAudioTracks")
        return tracks.audio()
    }

    override fun getTextTracks(): List<TextTrack> {
        assertAlive("getTextTracks")
        return tracks.text()
    }

    private fun assertSource(method: String) {
        assertAlive(method)
        val s = sm.state
        if (s == "idle" || s == "stopped" || s == "error") throw callError(9010, "$method() in state $s")
    }

    override fun selectVideoTrack(id: String) {
        assertSource("selectVideoTrack")
        if (id != "auto" && tracks.engineVideo.none { it.id == id }) throw callError(9010, "unknown video track $id")
        tracks.fixedVideo = if (id == "auto") null else id
        active?.selectVideo(id)
    }

    override fun selectAudioTrack(id: String) {
        assertSource("selectAudioTrack")
        val from = tracks.audioTrack(tracks.selectedAudioId)
        if (!tracks.selectAudioByUser(id)) throw callError(9010, "unknown audio track $id")
        active?.selectAudio(id)
        if (from?.id != id) emit("audiotrackchange", jsonObjectOf("from" to orNull(from?.toJson()), "to" to orNull(tracks.audioTrack(id)?.toJson())))
        // Automatic text selection follows the audio language until the user picks a text track (§S2.1 track rules, §S15.1).
        val textFrom = tracks.textTrack(tracks.selectedTextId)
        val follow = tracks.followAudio(trackPreferences())
        if (follow.textSet) {
            active?.selectText(follow.text)
            emit("texttrackchange", jsonObjectOf("from" to orNull(textFrom?.toJson()), "to" to orNull(tracks.textTrack(follow.text)?.toJson())))
        }
    }

    override fun selectTextTrack(id: String?) {
        assertSource("selectTextTrack")
        val from = tracks.textTrack(tracks.selectedTextId)
        if (!tracks.selectTextByUser(id)) throw callError(9010, "unknown text track ${id ?: "null"}")
        active?.selectText(id)
        if (from?.id != id) emit("texttrackchange", jsonObjectOf("from" to orNull(from?.toJson()), "to" to orNull(tracks.textTrack(id)?.toJson())))
    }

    /** §S2.1 DrmApi (P2): the DRM manager's state and filters; offline licences 9002 (§S6.8). Filters see JSON views. */
    private fun drmApi(): DrmApi = object : DrmApi {
        override fun getKeySystem(): String? {
            assertAlive("drm.getKeySystem")
            return drmManager.keySystem()
        }
        override fun getSecurityLevel(): String? {
            assertAlive("drm.getSecurityLevel")
            return drmManager.securityLevel()
        }
        override suspend fun getHdcpLevel(): String? {
            assertAlive("drm.getHdcpLevel")
            return null
        }
        override suspend fun prefetchLicense(source: Source) {
            assertAlive("drm.prefetchLicense")
            throw callError(9002, "drm.prefetchLicense() is not available in the Kotlin port yet (ANDROID-2)")
        }
        override fun setRequestFilter(fn: (suspend (JsonObject) -> JsonObject)?) {
            assertAlive("drm.setRequestFilter")
            drmManager.setRequestFilter(fn?.let { f -> { r: DrmRequest -> drmRequestOf(f(drmRequestJson(r)), r) } })
        }
        override fun setResponseFilter(fn: (suspend (JsonObject) -> JsonObject)?) {
            assertAlive("drm.setResponseFilter")
            drmManager.setResponseFilter(fn?.let { f -> { r: DrmResponse -> drmResponseOf(f(drmResponseJson(r)), r) } })
        }
        override suspend fun listOfflineLicenses(): List<JsonObject> = throw callError(9002, "drm.listOfflineLicenses(): offline licenses are not available on this platform (§S6.8)")
        override suspend fun removeOfflineLicense(id: String): Unit = throw callError(9002, "drm.removeOfflineLicense(): offline licenses are not available on this platform (§S6.8)")
    }

    /** Configuration caps (streaming.abr, data saver) intersected with setAbrConstraints() (§S5.1 rule 4). */
    private fun effectiveAbr(): AbrConstraints {
        val abr = section("streaming").section("abr")
        fun num(v: JsonElement?): Double? = v.asNumber()?.takeIf { it.isFinite() }
        fun minOf2(a: Double?, b: Double?): Double? = if (a == null) b else if (b == null) a else minOf(a, b)
        fun maxOf2(a: Double?, b: Double?): Double? = if (a == null) b else if (b == null) a else maxOf(a, b)
        var maxHeight = minOf2(num(abr["maxHeight"]), apiAbr.maxHeight)
        maxHeight = minOf2(maxHeight, drmManager.maxHeightCap())
        val ds = abr["dataSaver"].asString()
        val conn = services.device.connection()
        if (ds == "always" || (ds == "cellular" && conn?.type == "cellular") || (ds == "cellular" && conn?.saveData == true)) maxHeight = minOf2(maxHeight, 480.0)
        return AbrConstraints(
            minBitrateKbps = maxOf2(num(abr["minBitrateKbps"]), apiAbr.minBitrateKbps),
            maxBitrateKbps = minOf2(num(abr["maxBitrateKbps"]), apiAbr.maxBitrateKbps),
            minHeight = apiAbr.minHeight,
            maxHeight = maxHeight,
            maxWidth = apiAbr.maxWidth,
            maxFrameRate = apiAbr.maxFrameRate,
        )
    }

    private fun pushAbrConstraints() {
        active?.setAbrConstraints(effectiveAbr())
    }

    override fun setAbrConstraints(c: AbrConstraints) {
        assertAlive("setAbrConstraints")
        fun n(v: Double?): Double? = v?.takeIf { it.isFinite() && it > 0 }
        apiAbr = AbrConstraints(n(c.minBitrateKbps), n(c.maxBitrateKbps), n(c.minHeight), n(c.maxHeight), n(c.maxWidth), n(c.maxFrameRate))
        pushAbrConstraints()
    }

    override suspend fun addTextTrack(t: SideloadedTextTrack): TextTrack {
        if (destroyed) throw callError(9010, "addTextTrack() on a destroyed player")
        val s = sm.state
        if (s == "idle" || s == "stopped" || s == "error" || s == "loading") throw callError(9010, "addTextTrack() in state $s")
        val a = active
        if (a == null || a !is SideloadingEngine) throw callError(9002, "the ${a?.id ?: "current"} engine cannot add text tracks")
        val et: EngineTextTrack = try {
            a.addTextTrack(t)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            val ee = toEngineError(e, 3008)
            val err = makeError(ee.code, ErrorExtras(message = ee.message, severity = "warning", platformCode = ee.platformCode))
            emitError(err)
            throw err
        }
        tracks.addText(et)
        emit("tracks", tracksPayload())
        return tracks.textTrack(et.id) ?: TextTrack(et.id, et.language, et.label, et.kind ?: "subtitles", et.forced == true, sideloaded = true, active = false)
    }

    override suspend fun setFullscreen(on: Boolean) {
        if (destroyed) throw callError(9010, "setFullscreen() on a destroyed player")
        val d = services.display as? FullscreenDisplay ?: throw callError(9002, "fullscreen is not available on this platform")
        d.setFullscreen(on)
    }

    override suspend fun setPictureInPicture(on: Boolean) {
        if (destroyed) throw callError(9010, "setPictureInPicture() on a destroyed player")
        val d = services.display as? PictureInPictureDisplay ?: throw callError(9002, "picture-in-picture is not available on this platform")
        d.setPictureInPicture(on)
    }

    override fun setVideoRect(x: Double, y: Double, w: Double, h: Double) {
        assertAlive("setVideoRect")
        val d = services.display as? VideoRectDisplay ?: throw callError(9002, "setVideoRect() needs a hardware-plane engine")
        d.setVideoRect(x, y, w, h)
    }

    override fun getStats(): PlaybackStats {
        assertAlive("getStats")
        val a = active
        val es = a?.stats() ?: EngineStats.EMPTY
        val snap = a?.snapshot() ?: EngineSnapshot.EMPTY
        val variant = es.variant ?: tracks.currentVariant()
        val dur = sm.getDuration()
        val pos = sm.position
        var bufferSec = es.bufferSec
        if (bufferSec == null && a != null) {
            val r = snap.buffered.firstOrNull { it.start <= pos + 0.01 && it.end >= pos }
            bufferSec = if (r != null) maxOf(0.0, r.end - pos) else 0.0
        }
        return PlaybackStats(
            engine = a?.id,
            format = activeFormat,
            state = sm.state,
            sessionId = sessionId,
            position = pos,
            durationSec = if (dur.isFinite()) dur else null,
            bufferSec = bufferSec,
            bandwidthKbps = es.bandwidthKbps ?: stats.bandwidthKbps,
            variant = variant?.let { TrackRules.toVideoTrack(it, it.id) },
            decodedFrames = es.decodedFrames,
            droppedFrames = es.droppedFrames,
            bytesDownloaded = es.bytesDownloaded ?: (if (stats.bytes > 0) stats.bytes else null),
            liveLatencySec = if (sm.isLive()) (es.latencySec ?: stats.latencySec) else null,
            startupMs = stats.startupMs,
            rebufferCount = stats.rebufferCount,
            rebufferMs = stats.rebufferMs,
            playbackRate = rate,
            volume = volume,
            muted = muted,
            retryAttempts = retryAttempts,
        )
    }

    // ------------------------------------------------------------------ diagnostics (§S11)

    private suspend fun uploadLogs(ticket: String?, since: String?, levelOpt: String?): String {
        if (destroyed) throw callError(9010, "diagnostics.uploadLogs() on a destroyed player")
        val remote = section("logging").section("remote")
        val url = remote["url"].asString()
        if (url.isNullOrEmpty()) throw callError(9002, "diagnostics.uploadLogs() needs logging.remote.url (§S11)")
        val level = if (levelOpt != null && LogLevels.isLevel(levelOpt)) levelOpt else "trace"
        val records = logger.records().filter { (since == null || it.ts >= since) && LogLevels.index(it.level) >= LogLevels.index(level) }
        val app = section("app")
        val bundle = jsonObjectOf(
            "schema" to JsonPrimitive("openplayer.diagnostics/1.0"),
            "bundle_id" to JsonPrimitive(Ids.uuidv7(clock.wallNow(), services.crypto::randomBytes)),
            "created_at" to JsonPrimitive(Time.isoMs(clock.wallNow())),
            "trigger" to JsonPrimitive("api"),
            "ticket" to (ticket?.takeIf { it.isNotEmpty() }?.let { JsonPrimitive(it) } ?: JsonNull),
            "command_id" to JsonNull,
            "range" to jsonObjectOf("since" to (since?.let { JsonPrimitive(it) } ?: JsonNull), "until" to JsonNull, "level" to JsonPrimitive(level)),
            "context" to jsonObjectOf(
                "player_id" to JsonPrimitive(id),
                "device" to jsonObjectOf(
                    "platform" to JsonPrimitive(device.platform), "family" to JsonPrimitive(device.family), "form_factor" to JsonPrimitive(device.formFactor),
                    "os" to JsonPrimitive(device.os), "os_version" to orNull(device.osVersion?.let { JsonPrimitive(it) }), "model" to orNull(device.model?.let { JsonPrimitive(it) }),
                ),
                "app" to jsonObjectOf("id" to (app["id"] ?: JsonNull), "version" to (app["version"] ?: JsonNull)),
                "package" to jsonObjectOf("name" to JsonPrimitive(packageName), "version" to JsonPrimitive(packageVersion), "spec_version" to JsonPrimitive(PLAYER_SPEC_VERSION)),
            ),
            "snapshot" to jsonObjectOf(
                "versions" to jsonObjectOf("package" to JsonPrimitive(packageVersion), "spec" to JsonPrimitive(PLAYER_SPEC_VERSION), "engine" to orNull(active?.id?.let { JsonPrimitive(it) })),
                "config_hash" to JsonPrimitive(Digest.sha256Hex(cfg.toString())),
                "compliance_profiles" to JsonArray(profiles.map { JsonPrimitive(it.id) }),
                "capabilities" to jsonObjectOf("engines" to JsonArray(engineFactories.map { JsonPrimitive(it.id) })),
                "stats" to getStats().toJson(),
                "errors" to JsonArray(lastErrors.toList().takeLast(20)),
            ),
            "logs" to JsonArray(records.map { it.toJson() }),
            "dead_letters" to JsonArray(emptyList()),
        )
        val headers = LinkedHashMap<String, String>()
        headers["Content-Type"] = "application/json"
        (remote["headers"] as? JsonObject)?.forEach { (k, v) -> headers[k] = v.asString() ?: v.toString() }
        val r = request(TemplatedRequest("POST", url, headers, bodyBytes = Encoding.utf8(bundle.toString())), TemplatedRequestOptions(purpose = "logs", needed = false, timeoutMs = 15000.0))
        r.error?.let { throw it }
        val response = r.response ?: throw callError(1002, "diagnostics upload failed: ${r.networkError ?: "no response"}")
        if (response.status < 200 || response.status > 299) throw makeError(1002, ErrorExtras(message = "diagnostics upload answered ${response.status}", httpStatus = response.status))
        try {
            val body = JsonUtil.parse(response.text()) as? JsonObject
            body?.get("ticketId").asString()?.let { return it }
        } catch (_: Exception) {
            // fall through
        }
        throw callError(1002, "diagnostics upload response has no ticketId")
    }

    companion object {
        private val EMPTY = JsonObject(emptyMap())

        suspend fun create(options: CreateOptions, services: PlatformServices, engines: List<EngineFactory>, env: PlayerEnvironment): PlayerImpl {
            val hooks = env.hooks
            val res = env.resources
            val clock = services.clock
            val catalogue = res.catalogue
            fun createErr(code: Int, extras: ErrorExtras): OpenPlayerException =
                OpenPlayerException(catalogue.get(code), extras, ErrorRuntime(ts = Time.isoMs(clock.wallNow()), sessionId = null, supportSuffix = null, position = null))
            val rng: RandomSource = hooks.seed?.let { ReferenceGenerator(it) } ?: CsprngRandom { n -> services.crypto.randomBytes(n) }
            val host = options.host ?: EMPTY
            val device = services.device.info()
            val deviceId = hooks.deviceId ?: services.device.deviceId()
            val geo = host.section("geo")
            val profileMap = LinkedHashMap<String, ComplianceProfile>()
            for (p in hooks.profiles) profileMap[p.id] = p
            val platformDefaults = hooks.platformDefaults ?: res.platformDefaults ?: EMPTY
            val cm = ConfigManager(
                schema = res.configSchema,
                validator = res.validator,
                loadProfile = { id -> profileMap[id] ?: res.profiles[id] },
                device = DeviceFacts(
                    deviceId = deviceId, platform = device.platform, family = device.family, formFactor = device.formFactor, deviceClass = device.deviceClass,
                    osVersion = device.osVersion, model = device.model, manufacturer = device.manufacturer,
                    country = geo["country"].asString(), region = geo["region"].asString(),
                ),
                platformDefaults = platformDefaults,
            )
            val tokenProviders: Map<String, TokenProvider> = LinkedHashMap(options.tokenProviders)
            val rt = MacroRuntime(randomBytes = { n -> services.crypto.randomBytes(n) }, wallNow = { clock.wallNow() }, localDate = localDateFn(device.timezone))
            val idShort = Digest.deviceIdShort(deviceId)
            val scope = CoroutineScope(services.loop + SupervisorJob())
            var player: PlayerImpl? = null
            val preValues = { config: JsonObject ->
                player?.macroValues() ?: mapOf(
                    "device" to deviceValues(device, deviceId, idShort, null),
                    "app" to appValues(config.section("app")),
                    "user" to userValues(host),
                    "host" to host.section("attributes").mapValues { mv(it.value) },
                    "player" to mapOf("version" to env.packageVersion, "specVersion" to PLAYER_SPEC_VERSION, "engine" to null),
                    "geo" to host.section("geo").mapValues { mv(it.value) },
                )
            }
            val docs = ConfigDocuments(
                http = services.http, clock = clock, crypto = services.crypto, storage = services.storage, scope = scope,
                macroValues = preValues, macroRuntime = rt, tokenProviders = tokenProviders, loadBundle = res.loadBundle,
                log = { level, message, data -> player?.logger?.log(level, "config", message, data) },
            )

            // Layer 5: the main document (an object, or a URL / bundle:// reference).
            var main: JsonObject = EMPTY
            val configUrl = options.configUrl
            if (configUrl != null) {
                val r = docs.loadDocument(configUrl, "config", EMPTY)
                main = r.doc ?: throw createErr(if (r.code == 7004 || r.code == 7009) r.code else 7003, ErrorExtras(message = "main configuration $configUrl not loaded: ${r.message}", severity = "fatal"))
            } else if (options.config != null) {
                main = options.config
            }

            // Layer 4: extends documents.
            val exts = mutableListOf<JsonObject>()
            val warnings = mutableListOf<OpenPlayerException>()
            for (refEl in main["extends"].asArray() ?: JsonArray(emptyList())) {
                val ref = refEl.asString() ?: continue
                val r = docs.loadDocument(ref, "config", main)
                if (r.doc != null) exts.add(r.doc)
                else warnings.add(createErr(r.code ?: 7003, ErrorExtras(message = "extends $ref skipped: ${r.message}", severity = if (r.code == 7004) "warning" else "recoverable")))
            }
            // Layer 6: remote configuration (read from layers 1, 2, 4 and 5).
            val m5 = Merge.mergeAll(listOf(cm.defaults, platformDefaults) + exts + listOf(main), cm.keyed)
            val remote = docs.fetchRemote(m5, ::createErr, warnings)
            remote.fatal?.let { throw it }
            val configOverrides = options.configOverrides
            val resolved = cm.resolve(exts, main, remote.layer, configOverrides, null)
            val fatalIssue = resolved.issues.firstOrNull { it.severity == "fatal" }
            if (fatalIssue != null) throw createErr(7001, ErrorExtras(message = fatalIssue.message, reason = fatalIssue.reason ?: "validation", severity = "fatal"))

            // Plugins and engines (§S2.1, §S5): configuration entries must name registered plugins (7007).
            val plugins = options.plugins
            val names = plugins.map { it.name }.toSet()
            for (entry in resolved.config["plugins"].asArray() ?: JsonArray(emptyList())) {
                if (entry !is JsonObject) continue
                val name = entry["name"].asString() ?: continue
                if (name !in names) {
                    throw createErr(7007, ErrorExtras(message = "configuration plugin ${jsString(entry["id"])} names $name, which is not registered", severity = "fatal", reason = name))
                }
            }
            val allEngines = mutableListOf<EngineFactory>()
            for (f in engines + plugins.flatMap { it.engines }) if (allEngines.none { it.id == f.id }) allEngines.add(f)

            // Overlay host scope (§S7.6): the widest scope the platform offers up to the requested one.
            val hostCfg = resolved.config.section("overlays").section("host")
            val scopeCfg = hostCfg["scope"].asString() ?: "app"
            val offered = services.display?.overlayScopes ?: listOf("player", "app")
            val order = OverlayScopes.ORDER
            var scopeAchieved = scopeCfg
            if (scopeCfg !in offered) {
                val lower = order.subList(0, maxOf(0, order.indexOf(scopeCfg))).reversed().firstOrNull { it in offered }
                scopeAchieved = lower ?: "player"
            }
            val capabilityFlags = allEngines.flatMap { it.capabilities.names() }.distinct()
            val runtimeDoc = jsonObjectOf(
                "config" to resolved.config, "platform" to JsonPrimitive(device.platform), "family" to JsonPrimitive(device.family),
                "formFactor" to JsonPrimitive(device.formFactor), "overlayScope" to JsonPrimitive(scopeAchieved),
                "capabilities" to JsonArray(capabilityFlags.map { JsonPrimitive(it) }), "plugins" to JsonArray(plugins.map { JsonPrimitive(it.name) }),
            )
            val strict = resolved.config.section("compliance")["strict"].isTrue()
            val runtimeFailures = Guards.evaluateProfiles(resolved.profiles, "runtime", runtimeDoc, device.platform).filter { !it.passed }
            if (runtimeFailures.isNotEmpty() && strict) {
                val g = runtimeFailures[0]
                throw createErr(7001, ErrorExtras(message = "runtime guard ${g.profileId}/${g.guardId} failed: ${g.message}", reason = g.guardId, severity = "fatal"))
            }

            val p = PlayerImpl(
                services, env, rng, cm, resolved.config, resolved.locks, resolved.profiles, exts, main, configOverrides, host, deviceId, idShort,
                tokenProviders, scopeCfg, scopeAchieved, allEngines, plugins, docs, rt, scope,
            )
            player = p
            for (w in warnings) p.emitError(w)
            for (i in resolved.issues) p.emitIssue(i)
            for (g in runtimeFailures) p.raise(7001, ErrorExtras(message = "runtime guard ${g.profileId}/${g.guardId} failed: ${g.message}", severity = "recoverable", reason = g.guardId))
            if (scopeAchieved != scopeCfg) p.raise(9004, ErrorExtras(message = "overlay host scope $scopeCfg is not available on this platform; using $scopeAchieved"))
            // §S7.7 rule 11: the overlay host attaches at create() for scopes app and system.
            if (scopeAchieved != "player") p.scheduler.startLocalSchedule(false)
            p.setupPlugins()
            p.scheduleRemoteRefresh()
            p.logger.log(
                "info", "platform", "player created",
                linkedMapOf("package" to p.packageName, "version" to p.packageVersion, "engines" to allEngines.map { it.id }, "platform" to device.platform, "keyChain" to p.chain),
            )
            p.scheduler.idle()
            return p
        }
    }
}

/** Thrown by an engine's play() when the platform refuses playback (the web's NotAllowedError); mapped to 9005. */
public class PlayRefusedException(public val reason: String, message: String = reason) : Exception(message)

// ---------------------------------------------------------------- helpers

private fun orNull(e: JsonElement?): JsonElement = e ?: JsonNull

/** `String(v)` of a JSON value as JavaScript writes it (undefined for an absent member). */
internal fun jsString(e: JsonElement?): String = when (e) {
    null -> "undefined"
    is JsonNull -> "null"
    is JsonPrimitive -> if (e.isString) e.content else e.asNumber()?.let { JsNumber.toString(it) } ?: e.content
    is JsonArray -> e.joinToString(",") { if (it is JsonNull) "" else jsString(it) }
    is JsonObject -> "[object Object]"
}

/** A JSON value as a macro value (string, number, boolean, list, null); objects read as "[object Object]". */
internal fun mv(e: JsonElement?): Any? = when (e) {
    null, is JsonNull -> null
    is JsonArray -> e.map { mv(it) }
    is JsonObject -> "[object Object]"
    is JsonPrimitive -> e.asString() ?: e.asBoolean() ?: e.asNumber()
}

private fun toEngineError(e: Throwable, fallbackCode: Int = 3003): EngineError = when (e) {
    is EngineError -> e
    is OpenPlayerException -> EngineError(e.code, e.message ?: e.name, platformCode = e.platformCode, httpStatus = e.httpStatus, fatal = e.severity == "fatal")
    else -> EngineError(fallbackCode, e.message ?: e.toString())
}

private fun categoryLog(code: Double): String = when {
    code < 2000 -> "net"
    code < 3000 -> "manifest"
    code < 4000 -> "engine"
    code < 5000 -> "drm"
    code < 6000 -> "ads"
    code < 6100 -> "overlay"
    code < 7000 -> "command"
    code < 8000 -> "config"
    code < 9000 -> "analytics"
    else -> "platform"
}

private fun deviceValues(d: DeviceInfo, id: String, idShort: String, view: Size?): Map<String, Any?> = mapOf(
    "id" to id, "idShort" to idShort, "platform" to d.platform, "os" to d.os, "osVersion" to d.osVersion, "model" to d.model,
    "manufacturer" to d.manufacturer, "deviceClass" to d.deviceClass,
    "screenWidth" to (view?.width ?: d.screenWidth), "screenHeight" to (view?.height ?: d.screenHeight),
    "locale" to d.locale, "timezone" to d.timezone,
)

private fun appValues(app: JsonObject): Map<String, Any?> =
    mapOf("id" to mv(app["id"]), "name" to mv(app["name"]), "version" to mv(app["version"]), "tenantId" to mv(app["tenantId"]))

private fun userValues(host: JsonObject): Map<String, Any?> = mapOf(
    "id" to mv(host["userId"]), "profileId" to mv(host["profileId"]), "subscriberId" to mv(host["subscriberId"]),
    "householdId" to mv(host["householdId"]), "groups" to (host["groups"] as? JsonArray)?.let { mv(it) },
)

private fun localDateFn(timeZone: String): ((Double) -> String)? {
    if (timeZone.isEmpty() || timeZone == "UTC") return null
    return try {
        val f = DateTimeFormatter.ofPattern("uuuu-MM-dd").withZone(ZoneId.of(timeZone))
        val fn: (Double) -> String = { ms -> f.format(Instant.ofEpochMilli(Math.floor(ms).toLong())) }
        fn
    } catch (_: Exception) {
        null
    }
}

/** Sets (or replaces) one query parameter of a URL; the value is percent-encoded (§S4.5). */
public fun setQueryParam(url: String, name: String, value: String): String {
    val hashAt = url.indexOf('#')
    val hash = if (hashAt >= 0) url.substring(hashAt) else ""
    val base = if (hashAt >= 0) url.substring(0, hashAt) else url
    val q = base.indexOf('?')
    val path = if (q >= 0) base.substring(0, q) else base
    val params = if (q >= 0) base.substring(q + 1).split("&").filter { it.isNotEmpty() } else emptyList()
    val enc = Encoding.encodeUriComponentStrict(name)
    val kept = params.filter { it.split("=")[0] != enc }.toMutableList()
    kept.add("$enc=${Encoding.encodeUriComponentStrict(value)}")
    return "$path?${kept.joinToString("&")}$hash"
}
