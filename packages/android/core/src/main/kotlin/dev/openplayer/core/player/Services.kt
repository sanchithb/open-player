package dev.openplayer.core.player

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.config.ConfigSchema
import dev.openplayer.core.config.ConfigValidator
import dev.openplayer.core.config.SchemaRegistry
import dev.openplayer.core.errors.ErrorCatalogue
import dev.openplayer.core.errors.PlatformErrorMapper
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.state.EngineControl
import kotlinx.serialization.json.JsonObject

/**
 * Services the player composition is built from (the §7 module model): contracts read from schemas/, the
 * platform's network service, the engine adapter, event/log/analytics sinks and the event loop. The JVM
 * conformance agent supplies a mocked network and a scripted engine; an Android package supplies OkHttp/Media3.
 */

/** The machine-readable contracts the core works from (schemas/config, errors, profiles). */
public class CoreResources(
    public val registry: SchemaRegistry?,
    public val validator: ConfigValidator?,
    public val catalogue: ErrorCatalogue,
    public val mapper: PlatformErrorMapper,
    public val profiles: Map<String, ComplianceProfile>,
) {
    /** Layer 1, keyed arrays and x-apply, computed once. */
    public val configSchema: ConfigSchema = ConfigSchema(registry)
}

/** One HTTP request the player makes (§S16: every request goes through the platform network service). */
public class HttpRequest(
    public val method: String,
    public val url: String,
    public val headers: Map<String, String>,
    /** Body bytes (null: no body). */
    public val body: ByteArray?,
    /** Request purpose: config, license, manifest, segment, analytics … */
    public val purpose: String,
)

public class HttpResponse(public val status: Int, public val headers: Map<String, String>, public val body: ByteArray) {
    public fun text(): String = body.toString(Charsets.UTF_8)
}

/** A request that got no HTTP response (DNS, connection, mocked network error). */
public class NetworkException(message: String) : Exception(message)

/** The platform network service. */
public interface HttpService {
    /** The clock of the player being created or running (delays and capture times use it). */
    public fun setClock(clock: Clock)

    /** Sends a request; throws [NetworkException] when no response arrives. */
    public suspend fun fetch(req: HttpRequest): HttpResponse
}

/** Facts the engine adapter gets from the player. */
public class EngineContext(public val clock: () -> Clock, public val generation: () -> Int, public val log: (String, JsonObject) -> Unit)

/** An engine adapter (§S5): receives commands; its normalised events are fed to [ReferencePlayer.handleEngineEvents]. */
public interface EngineAdapter : EngineControl {
    public val id: String
}

public fun interface EngineFactory {
    public fun create(ctx: EngineContext): EngineAdapter
}

/** The device the player runs on (§S1 platform, family, form factor; ${device.*} macros; override facts). */
public data class DeviceInfo(
    val platform: String,
    val family: String,
    val formFactor: String,
    val deviceClass: String?,
    val model: String,
    val manufacturer: String,
    val os: String,
    val osVersion: String,
    val locale: String = "en-US",
    val timezone: String = "UTC",
)

/** A player event as delivered on [ReferencePlayer.events] (§S2.3 Kotlin: SharedFlow<PlayerEvent>). */
public data class PlayerEvent(val type: String, val data: JsonObject)

public class PlayerServices(
    public val resources: CoreResources,
    public val http: HttpService,
    public val engine: EngineFactory,
    /** Synchronous event sink (the harness forwards each event before answering the request that caused it). */
    public val emit: (String, JsonObject) -> Unit,
    /** Log sink (§S11): level, category, message, data. */
    public val log: (String, String, String, JsonObject?) -> Unit,
    /** Analytics records: sink id, purpose, the AnalyticsEvent. */
    public val analytics: (String, String, JsonObject) -> Unit,
    /** Reads a bundle:// document (relative path), or null when absent. */
    public val readBundle: (String) -> String?,
    /** Platform defaults (layer 2) when the harness does not replace them. */
    public val platformDefaults: JsonObject,
    public val device: DeviceInfo,
    /** The player's event loop: dispatcher of its coroutines and source of settle(). */
    public val loop: dev.openplayer.core.clock.EventLoop,
    public val packageVersion: String = "0.0.0",
    public val specVersion: String = "1.0",
)

/** A token provider injected by the harness (§S19.2 harness.tokenProviders). */
public data class HarnessTokenProvider(val value: String? = null, val error: String? = null, val delayMs: Double? = null)

/** View size and scaling (§S19.2 harness.view). */
public data class HarnessView(val width: Double, val height: Double, val scaling: String = "contain")

/** Harness hooks of player.create (§S19.2): test injection points; production builds never accept them. */
public data class HarnessOptions(
    val seed: Long? = null,
    val clock: String = "real",
    val now: String? = null,
    val deviceId: String? = null,
    val view: HarnessView? = null,
    val fixedTextMetrics: Boolean = false,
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

/** A public API method that this composition does not implement (harness -32005). */
public class NotSupportedException(message: String) : Exception(message)

/** Not a public API method (harness -32004). */
public class UnknownMethodException(public val method: String, message: String) : Exception(message)
