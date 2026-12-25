package dev.openplayer.core.player

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.config.ConfigSchema
import dev.openplayer.core.config.ConfigValidator
import dev.openplayer.core.config.SchemaRegistry
import dev.openplayer.core.engine.EngineAdapter
import dev.openplayer.core.errors.ErrorCatalogue
import dev.openplayer.core.errors.ErrorExtras
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.errors.PlatformErrorMapper
import dev.openplayer.core.platform.LogRecord
import dev.openplayer.core.policy.ComplianceProfile
import dev.openplayer.core.state.StateSnapshot
import kotlinx.serialization.json.JsonObject

public const val PACKAGE_VERSION_DEFAULT: String = "0.0.0"
public const val PLAYER_SPEC_VERSION: String = "1.0"

/** Machine-readable contracts the platform package bundles (schemas/). Every member is optional. */
public class PlayerResources(
    /** schemas/errors/catalogue.json; the built-in subset otherwise. */
    public val catalogue: ErrorCatalogue = ErrorCatalogue(),
    /** schemas/errors/platform-mappings.json. */
    public val mappings: PlatformErrorMapper = PlatformErrorMapper(emptyList(), emptyList(), emptyList()),
    /** config.schema.json (+ referenced schemas): layer 1 and x-apply. */
    public val schemas: SchemaRegistry? = null,
    /** Configuration validator (§S4.2); without one, layers are not validated. */
    public val validator: ConfigValidator? = null,
    /** Compliance profiles (schemas/profiles/<id>.json). */
    public val profiles: Map<String, ComplianceProfile> = emptyMap(),
    /** bundle:// documents (relative path → text, null when absent). */
    public val loadBundle: (suspend (String) -> String?)? = null,
    /** Layer 2 (platform defaults of the package). */
    public val platformDefaults: JsonObject? = null,
) {
    /** Layer 1, keyed arrays and x-apply, computed once per resources object. */
    public val configSchema: ConfigSchema by lazy { ConfigSchema(schemas) }
}

/**
 * Test and harness hooks (§S19.2). Production builds never pass [seed]; the conformance agents use these to observe
 * the player from create() on and to make runs reproducible.
 */
public class PlayerHooks(
    /** Every player event, including those emitted during create(). */
    public val onEvent: ((String, JsonObject) -> Unit)? = null,
    /** Analytics records the player produced (P1: overlay proofs, §S7.13): sink, purpose, event. */
    public val onAnalytics: ((String, String, JsonObject) -> Unit)? = null,
    /** Every stored log record. */
    public val onLog: ((LogRecord) -> Unit)? = null,
    /** Seeded reference generator (§S1) instead of the CSPRNG for layout draws. */
    public val seed: Long? = null,
    public val fixedTextMetrics: Boolean = false,
    /** Video scaling mode used by videoContentRect (§S7.8): contain | cover | fill. */
    public val scaling: String = "contain",
    /** Fixed device ID. */
    public val deviceId: String? = null,
    /** Replaces layer 2. */
    public val platformDefaults: JsonObject? = null,
    /** Extra compliance profiles (test profiles). */
    public val profiles: List<ComplianceProfile> = emptyList(),
)

public class PlayerEnvironment(
    public val resources: PlayerResources = PlayerResources(),
    public val hooks: PlayerHooks = PlayerHooks(),
    /** Package semver, reported as ${player.version} and in diagnostics. */
    public val packageVersion: String = PACKAGE_VERSION_DEFAULT,
    /** Package name for diagnostics (e.g. dev.openplayer:openplayer-android). */
    public val packageName: String = "dev.openplayer:core",
)

/** Harness and platform-package access to a player (never part of the public API). */
public interface PlayerInternals {
    public val clock: Clock
    public val generation: Int
    public val logger: Logger
    public fun stateSnapshot(): StateSnapshot

    /** The current analytics session (§S10.6), or null outside a session. */
    public fun sessionId(): String?
    public fun overlayRects(): List<JsonObject>

    /** Waits until queued overlay work and coroutines have run (three rounds of loop settle + scheduler idle). */
    public suspend fun flush()

    /** Cumulative counts of engine events that reached the state machine (accepted) or were discarded (§S3 rule 14). */
    public fun engineEventCounts(): Pair<Int, Int>
    public fun activeEngine(): EngineAdapter?

    /** Display events observed by the platform package (fullscreenchange, pipchange, visibilitychange). */
    public fun emitPlatformEvent(type: String, data: JsonObject)

    /** Raises a non-fatal error (warning or recoverable) as the platform package observed it. */
    public fun raise(code: Int, extras: ErrorExtras = ErrorExtras()): OpenPlayerException

    /**
     * The error that rejects an API call (logged, never emitted, §S13.1). Bindings that receive untyped arguments (the
     * conformance harness) use it for arguments the typed API cannot express, with the reference's message.
     */
    public fun callError(code: Int, message: String): OpenPlayerException
}

/** The internals of a player created by [createPlayer]; null for other implementations. */
public fun getPlayerInternals(p: Player): PlayerInternals? = (p as? PlayerImpl)?.internals
