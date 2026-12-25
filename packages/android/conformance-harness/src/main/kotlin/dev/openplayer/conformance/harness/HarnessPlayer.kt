package dev.openplayer.conformance.harness

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.PlayerLoop
import dev.openplayer.core.clock.RealClock
import dev.openplayer.core.clock.VirtualClock
import dev.openplayer.core.engine.EngineFactory
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.overlay.Size
import dev.openplayer.core.platform.CapabilityProbe
import dev.openplayer.core.platform.CryptoService
import dev.openplayer.core.platform.DeviceInfo
import dev.openplayer.core.platform.DeviceService
import dev.openplayer.core.platform.DisplayService
import dev.openplayer.core.platform.HttpService
import dev.openplayer.core.platform.LogRecord
import dev.openplayer.core.platform.LogSink
import dev.openplayer.core.platform.MemoryStorage
import dev.openplayer.core.platform.PlatformServices
import dev.openplayer.core.player.CreateOptions
import dev.openplayer.core.player.Player
import dev.openplayer.core.player.PlayerEnvironment
import dev.openplayer.core.player.PlayerHooks
import dev.openplayer.core.player.PlayerInternals
import dev.openplayer.core.player.createPlayer
import dev.openplayer.core.player.getPlayerInternals
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.testing.HarnessDisplay
import dev.openplayer.core.testing.HarnessTokenProvider
import dev.openplayer.core.testing.MockHttp
import dev.openplayer.core.testing.ScriptedEngine
import dev.openplayer.core.testing.harnessTokenProviders
import dev.openplayer.core.testing.testDrmFiltersPlugin
import dev.openplayer.core.util.Ids
import dev.openplayer.core.util.Time
import kotlinx.serialization.json.JsonObject

/** View size and scaling (§S19.2 harness.view). */
public data class HarnessView(val width: Double, val height: Double, val scaling: String = "contain")

/** Harness hooks of player.create (§S19.2): test injection points; production builds never accept them. */
public data class HarnessOptions(
    val seed: Long? = null,
    /** virtual | real. */
    val clock: String = "real",
    val now: String? = null,
    val deviceId: String? = null,
    val view: HarnessView? = null,
    val fixedTextMetrics: Boolean = false,
    /** "scripted", a product engine ID, or null (the agent's default engines). */
    val engine: String? = null,
    val platformDefaults: JsonObject? = null,
    val tokenProviders: Map<String, HarnessTokenProvider> = emptyMap(),
    val profiles: List<ComplianceProfile> = emptyList(),
)

public data class CreateParams(
    val config: JsonObject,
    val configOverrides: JsonObject? = null,
    val host: JsonObject? = null,
    val harness: HarnessOptions = HarnessOptions(),
)

/** A real-media display of a product agent (§S19.3): the view engines attach to, released after the player. */
public interface ProductDisplay : DisplayService {
    /** view.resize on real media: the platform view itself changes size (the display reports it to the player). */
    public suspend fun resizeView(width: Double, height: Double)
}

/** What a platform gives the harness: the agent's identity, its device, its product engines and views. */
public interface AgentPlatform {
    /** reference | product. */
    public val kind: String

    /** Package coordinate reported by agent.hello (selects the capability matrix). */
    public val packageName: String
    public val version: String
    public val model: String
    public val osVersion: String

    /** The device the agent runs on (screen size is filled from the view). */
    public val device: DeviceInfo

    /** Product engine IDs, default first, without "scripted" (empty for reference agents). */
    public val productEngines: List<String>

    /** Capabilities beyond the harness set: realMedia, format:…, engineFormat:…, §S5 engine flags. */
    public val productCapabilities: List<String>
    public val crypto: CryptoService

    /** Product engine factories for a real-media player ([engine] null: the default choice). */
    public fun engines(engine: String?): List<EngineFactory> = emptyList()

    /** The display of a real-media player; null when the platform has none. */
    public suspend fun productDisplay(view: HarnessView): ProductDisplay? = null

    /** The network service of a real-media player: the mock, with the media origins passed to the real network. */
    public fun productHttp(mock: MockHttp): HttpService = mock

    /** bundle:// documents (relative path), or null. */
    public fun bundle(path: String): String? = null

    /** Online state of the device (DeviceService.online), when known. */
    public fun online(): Boolean? = null
}

/**
 * The harness player: the core Player facade ([createPlayer]) on harness services (the mocked network, a virtual or
 * real clock, in-memory storage, a settable display) with the shared [ScriptedEngine] (§S19.2 `engine: "scripted"`),
 * or on the platform's product engines and view for real media (§S19.3). Port of the Node agent's HarnessPlayer:
 * everything a package does lives in the facade; this class keeps only the harness-specific parts.
 */
public class HarnessPlayer private constructor(
    public val player: Player,
    public val internals: PlayerInternals,
    /** The scripted engine; null for real-media players. */
    public val scripted: ScriptedEngine?,
    private val display: HarnessDisplay?,
    private val productDisplay: ProductDisplay?,
    public val clock: Clock,
    public val virtual: VirtualClock?,
) {
    public val id: String get() = player.id

    /** Waits until queued overlay work and coroutines have run (so their events precede a response). */
    public suspend fun flush() {
        internals.flush()
    }

    public fun snapshot(): JsonObject = internals.stateSnapshot().toJson()

    public fun rects(): List<JsonObject> = internals.overlayRects()

    public suspend fun resize(width: Double, height: Double) {
        if (display != null) display.resize(width, height)
        else productDisplay?.resizeView(width, height)
    }

    /** engine.emit: events without a generation get the player's current one (§S3 rule 14). */
    public fun emitEngine(events: List<JsonObject>): Pair<Int, Int> {
        val engine = scripted ?: throw RpcException(Rpc.CAPABILITY_MISSING, "engine.emit needs harness.engine scripted", capabilityData("scriptedEngine"))
        val before = internals.engineEventCounts().first
        engine.inject(events, internals.generation)
        val accepted = internals.engineEventCounts().first - before
        return accepted to maxOf(0, events.size - accepted)
    }

    public suspend fun destroy() {
        player.destroy()
    }

    /** Harness clean-up after destroy(): releases real-clock timers. */
    public fun release() {
        (clock as? RealClock)?.cancelAll()
    }

    public companion object {
        public suspend fun create(
            params: CreateParams,
            platform: AgentPlatform,
            resources: AgentResources,
            mock: MockHttp,
            loop: PlayerLoop,
            emit: (String, JsonObject) -> Unit,
            log: (LogRecord) -> Unit,
            analytics: (String, String, JsonObject) -> Unit,
        ): HarnessPlayer {
            val h = params.harness
            val startWall = h.now?.let { Time.parseIso(it) } ?: System.currentTimeMillis().toDouble()
            val virtual = if (h.clock == "virtual") VirtualClock(startWall) else null
            val clock: Clock = virtual ?: RealClock(loop)
            mock.setClock(clock)
            val view = h.view ?: HarnessView(1920.0, 1080.0)
            val scriptedRun = h.engine == null && platform.productEngines.isEmpty() || h.engine == "scripted"
            val harnessDisplay = if (scriptedRun) HarnessDisplay(view.width, view.height, listOf("player", "app")) else null
            val product = if (scriptedRun) null else platform.productDisplay(view)
            val display: DisplayService? = harnessDisplay ?: product
            val crypto = platform.crypto
            val base = platform.device
            val services = PlatformServices(
                http = if (scriptedRun) mock else platform.productHttp(mock),
                storage = MemoryStorage(),
                crypto = crypto,
                clock = clock,
                device = object : DeviceService {
                    override fun info(): DeviceInfo {
                        val size = display?.viewSize() ?: Size(view.width, view.height)
                        return base.copy(screenWidth = size.width, screenHeight = size.height)
                    }
                    override suspend fun deviceId(): String = Ids.uuidv7(clock.wallNow(), crypto::randomBytes)
                    override fun online(): Boolean? = platform.online()
                },
                capabilities = CapabilityProbe.NONE,
                log = LogSink.NONE,
                loop = loop,
                display = display,
            )
            val engine = if (scriptedRun) ScriptedEngine() else null
            val engines = engine?.let { listOf(it.factory()) } ?: platform.engines(h.engine)
            val hooks = PlayerHooks(
                onEvent = emit,
                onAnalytics = analytics,
                onLog = log,
                seed = h.seed,
                fixedTextMetrics = h.fixedTextMetrics,
                scaling = view.scaling,
                deviceId = h.deviceId,
                platformDefaults = h.platformDefaults ?: JsonObject(emptyMap()),
                profiles = h.profiles,
            )
            val options = CreateOptions(
                config = params.config,
                configOverrides = params.configOverrides,
                host = params.host,
                tokenProviders = harnessTokenProviders(h.tokenProviders) { clock },
                plugins = listOf(testDrmFiltersPlugin()),
            )
            val player = try {
                createPlayer(options, services, engines, PlayerEnvironment(resources.player, hooks, platform.version, platform.packageName))
            } catch (e: OpenPlayerException) {
                product?.release()
                (clock as? RealClock)?.cancelAll()
                throw e
            }
            val internals = getPlayerInternals(player) ?: throw IllegalStateException("player has no internals")
            val hp = HarnessPlayer(player, internals, engine, harnessDisplay, product, clock, virtual)
            hp.flush()
            return hp
        }
    }
}
