public let packageVersionDefault = "0.0.0"
public let playerSpecVersion = "1.0"

/// Machine-readable contracts the platform package bundles (schemas/). Every member is optional.
public final class PlayerResources: @unchecked Sendable {
    /// schemas/errors/catalogue.json; the built-in subset otherwise.
    public let catalogue: ErrorCatalogue
    /// schemas/errors/platform-mappings.json.
    public let mappings: PlatformErrorMapper
    /// config.schema.json (+ referenced schemas): layer 1 and x-apply.
    public let schemas: SchemaRegistry?
    /// Configuration validator (§S4.2); without one, layers are not validated.
    public let validator: ConfigValidator?
    /// Compliance profiles (schemas/profiles/<id>.json).
    public let profiles: [String: ComplianceProfile]
    /// bundle:// documents (relative path → text, nil when absent).
    public let loadBundle: (@MainActor (String) async throws -> String?)?
    /// Layer 2 (platform defaults of the package).
    public let platformDefaults: JSONObject?
    /// Layer 1, keyed arrays and x-apply, computed once per resources object.
    public let configSchema: ConfigSchema

    public init(catalogue: ErrorCatalogue = ErrorCatalogue(), mappings: PlatformErrorMapper = PlatformErrorMapper([], [], []), schemas: SchemaRegistry? = nil,
                validator: ConfigValidator? = nil, profiles: [String: ComplianceProfile] = [:], loadBundle: (@MainActor (String) async throws -> String?)? = nil,
                platformDefaults: JSONObject? = nil) {
        self.catalogue = catalogue
        self.mappings = mappings
        self.schemas = schemas
        self.validator = validator
        self.profiles = profiles
        self.loadBundle = loadBundle
        self.platformDefaults = platformDefaults
        self.configSchema = ConfigSchema(schemas)
    }
}

/// Test and harness hooks (§S19.2). Production builds never pass `seed`; the conformance agents use these to observe the
/// player from create() on and to make runs reproducible.
public struct PlayerHooks {
    /// Every player event, including those emitted during create().
    public var onEvent: (@MainActor (String, JSONObject) -> Void)?
    /// Analytics records the player produced (P1: overlay proofs, §S7.13): sink, purpose, event.
    public var onAnalytics: (@MainActor (String, String, JSONObject) -> Void)?
    /// Every stored log record.
    public var onLog: (@MainActor (LogRecord) -> Void)?
    /// Seeded reference generator (§S1) instead of the CSPRNG for layout draws.
    public var seed: UInt32?
    public var fixedTextMetrics = false
    /// Video scaling mode used by videoContentRect (§S7.8): contain | cover | fill.
    public var scaling = "contain"
    /// Fixed device ID.
    public var deviceId: String?
    /// Replaces layer 2.
    public var platformDefaults: JSONObject?
    /// Extra compliance profiles (test profiles).
    public var profiles: [ComplianceProfile] = []

    public init(onEvent: (@MainActor (String, JSONObject) -> Void)? = nil, onAnalytics: (@MainActor (String, String, JSONObject) -> Void)? = nil,
                onLog: (@MainActor (LogRecord) -> Void)? = nil, seed: UInt32? = nil, fixedTextMetrics: Bool = false, scaling: String = "contain",
                deviceId: String? = nil, platformDefaults: JSONObject? = nil, profiles: [ComplianceProfile] = []) {
        self.onEvent = onEvent
        self.onAnalytics = onAnalytics
        self.onLog = onLog
        self.seed = seed
        self.fixedTextMetrics = fixedTextMetrics
        self.scaling = scaling
        self.deviceId = deviceId
        self.platformDefaults = platformDefaults
        self.profiles = profiles
    }
}

public struct PlayerEnvironment {
    public var resources: PlayerResources
    public var hooks: PlayerHooks
    /// Package semver, reported as ${player.version} and in diagnostics.
    public var packageVersion: String
    /// Package name for diagnostics (e.g. OpenPlayerKit).
    public var packageName: String

    public init(resources: PlayerResources = PlayerResources(), hooks: PlayerHooks = PlayerHooks(), packageVersion: String = packageVersionDefault,
                packageName: String = "OpenPlayerCore") {
        self.resources = resources
        self.hooks = hooks
        self.packageVersion = packageVersion
        self.packageName = packageName
    }
}

/// Harness and platform-package access to a player (never part of the public API).
@MainActor
public protocol PlayerInternals: AnyObject {
    var clock: Clock { get }
    var generation: Int { get }
    var logger: Logger { get }
    func stateSnapshot() -> StateSnapshot
    /// The current analytics session (§S10.6), or nil outside a session.
    func sessionId() -> String?
    func overlayRects() -> [JSONObject]
    /// Waits until queued overlay work and tasks have run (three rounds of loop settle + scheduler idle).
    func flush() async
    /// Cumulative counts of engine events that reached the state machine (accepted) or were discarded (§S3 rule 14).
    func engineEventCounts() -> (Int, Int)
    func activeEngine() -> EngineAdapter?
    /// Display events observed by the platform package (fullscreenchange, pipchange, visibilitychange).
    func emitPlatformEvent(_ type: String, _ data: JSONObject)
    /// Raises a non-fatal error (warning or recoverable) as the platform package observed it.
    @discardableResult
    func raise(_ code: Int, _ extras: ErrorExtras) -> OpenPlayerError
    /// The error that rejects an API call (logged, never emitted, §S13.1). Bindings that receive untyped arguments (the
    /// conformance harness) use it for arguments the typed API cannot express, with the reference's message.
    func callError(_ code: Int, _ message: String) -> OpenPlayerError
}

/// The internals of a player created by ``createPlayer(_:_:_:_:)``; nil for other implementations.
@MainActor
public func getPlayerInternals(_ p: Player) -> PlayerInternals? { (p as? PlayerImpl)?.internals }
