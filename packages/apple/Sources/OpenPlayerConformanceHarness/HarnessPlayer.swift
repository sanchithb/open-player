import Foundation
import OpenPlayerCore

/// View size and scaling (§S19.2 harness.view).
public struct HarnessViewSpec: Sendable {
    public var width: Double
    public var height: Double
    public var scaling: String
    public init(width: Double, height: Double, scaling: String = "contain") {
        self.width = width
        self.height = height
        self.scaling = scaling
    }
}

/// Harness hooks of player.create (§S19.2): test injection points; production builds never accept them.
public struct HarnessHooks {
    public var seed: UInt32?
    /// virtual | real.
    public var clock = "real"
    public var now: String?
    public var deviceId: String?
    public var view: HarnessViewSpec?
    public var fixedTextMetrics = false
    /// "scripted", a product engine ID, or nil (the agent's default engines).
    public var engine: String?
    public var platformDefaults: JSONObject?
    public var tokenProviders: [(String, HarnessTokenProvider)] = []
    public var profiles: [ComplianceProfile] = []
    public init() {}
}

public struct CreateParams {
    public var config: JSONObject
    public var configOverrides: JSONObject?
    public var host: JSONObject?
    public var harness: HarnessHooks
    public init(config: JSONObject, configOverrides: JSONObject? = nil, host: JSONObject? = nil, harness: HarnessHooks = HarnessHooks()) {
        self.config = config
        self.configOverrides = configOverrides
        self.host = host
        self.harness = harness
    }
}

/// A real-media display of a product agent (§S19.3): the view engines attach to, released after the player.
@MainActor
public protocol ProductDisplay: DisplayService {
    /// view.resize on real media: the platform view itself changes size (the display reports it to the player).
    func resizeView(_ width: Double, _ height: Double) async
}

/// What a platform gives the harness: the agent's identity, its device, its product engines and views.
@MainActor
public protocol AgentPlatform: AnyObject {
    /// reference | product.
    var kind: String { get }
    /// Package coordinate reported by agent.hello (selects the capability matrix).
    var packageName: String { get }
    var version: String { get }
    var model: String { get }
    var osVersion: String { get }
    /// The device the agent runs on (screen size is filled from the view).
    var device: DeviceInfo { get }
    /// Product engine IDs, default first, without "scripted" (empty for reference agents).
    var productEngines: [String] { get }
    /// Capabilities beyond the harness set: realMedia, format:…, engineFormat:…, §S5 engine flags.
    var productCapabilities: [String] { get }
    var crypto: CryptoService { get }
    /// Product engine factories for a real-media player (`engine` nil: the default choice).
    func engines(_ engine: String?) -> [EngineFactory]
    /// The display of a real-media player; nil when the platform has none.
    func productDisplay(_ view: HarnessViewSpec) async throws -> ProductDisplay?
    /// The network service of a real-media player: the mock, with the media origins passed to the real network.
    func productHttp(_ mock: MockHttp) -> HttpService
    /// bundle:// documents (relative path), or nil.
    func bundle(_ path: String) -> String?
    /// Online state of the device (DeviceService.online), when known.
    func online() -> Bool?
}

extension AgentPlatform {
    public func engines(_ engine: String?) -> [EngineFactory] { [] }
    public func productDisplay(_ view: HarnessViewSpec) async throws -> ProductDisplay? { nil }
    public func productHttp(_ mock: MockHttp) -> HttpService { mock }
    public func bundle(_ path: String) -> String? { nil }
    public func online() -> Bool? { nil }
}

/// The harness device service: the platform's facts with the view size, an ephemeral device ID per player.
@MainActor
private final class HarnessDeviceService: DeviceService {
    let base: DeviceInfo
    let display: DisplayService?
    let view: HarnessViewSpec
    let clock: Clock
    let crypto: CryptoService
    let platform: AgentPlatform

    init(base: DeviceInfo, display: DisplayService?, view: HarnessViewSpec, clock: Clock, crypto: CryptoService, platform: AgentPlatform) {
        self.base = base
        self.display = display
        self.view = view
        self.clock = clock
        self.crypto = crypto
        self.platform = platform
    }

    func info() -> DeviceInfo {
        let size = display?.viewSize() ?? Size(view.width, view.height)
        var d = base
        d.screenWidth = size.width
        d.screenHeight = size.height
        return d
    }

    func deviceId() async throws -> String {
        let crypto = self.crypto
        return Ids.uuidv7(clock.wallNow()) { n in crypto.randomBytes(n) }
    }

    func online() -> Bool? { platform.online() }
}

/// The harness player: the core Player facade (``createPlayer(_:_:_:_:)``) on harness services (the mocked network, a
/// virtual or real clock, in-memory storage, a settable display) with the shared ``ScriptedEngine`` (§S19.2 `engine:
/// "scripted"`), or on the platform's product engines and view for real media (§S19.3). Port of the Node agent's
/// HarnessPlayer: everything a package does lives in the facade; this class keeps only the harness-specific parts.
@MainActor
public final class HarnessPlayer {
    public let player: Player
    public let internals: PlayerInternals
    /// The scripted engine; nil for real-media players.
    public let scripted: ScriptedEngine?
    private let display: HarnessDisplay?
    private let productDisplay: ProductDisplay?
    public let clock: Clock
    public let virtual: VirtualClock?

    private init(player: Player, internals: PlayerInternals, scripted: ScriptedEngine?, display: HarnessDisplay?, productDisplay: ProductDisplay?, clock: Clock,
                 virtual: VirtualClock?) {
        self.player = player
        self.internals = internals
        self.scripted = scripted
        self.display = display
        self.productDisplay = productDisplay
        self.clock = clock
        self.virtual = virtual
    }

    public var id: String { player.id }

    /// Waits until queued overlay work and tasks have run (so their events precede a response).
    public func flush() async { await internals.flush() }

    public func snapshot() -> JSONObject { internals.stateSnapshot().toJSON() }

    public func rects() -> [JSONObject] { internals.overlayRects() }

    public func resize(_ width: Double, _ height: Double) async {
        if let display {
            display.resize(width, height)
        } else {
            await productDisplay?.resizeView(width, height)
        }
    }

    /// engine.emit: events without a generation get the player's current one (§S3 rule 14).
    public func emitEngine(_ events: [JSONObject]) throws -> (Int, Int) {
        guard let engine = scripted else {
            throw RpcError(Rpc.capabilityMissing, "engine.emit needs harness.engine scripted", capabilityData("scriptedEngine"))
        }
        let before = internals.engineEventCounts().0
        engine.inject(events, internals.generation)
        let accepted = internals.engineEventCounts().0 - before
        return (accepted, max(0, events.count - accepted))
    }

    public func destroy() async throws { try await player.destroy() }

    /// Harness clean-up after destroy(): releases real-clock timers.
    public func release() { (clock as? RealClock)?.cancelAll() }

    public static func create(_ params: CreateParams, _ platform: AgentPlatform, _ resources: AgentResources, _ mock: MockHttp,
                              emit: @escaping @MainActor (String, JSONObject) -> Void, log: @escaping @MainActor (LogRecord) -> Void,
                              analytics: @escaping @MainActor (String, String, JSONObject) -> Void) async throws -> HarnessPlayer {
        let h = params.harness
        let startWall = h.now.flatMap(Time.parseIso) ?? (Date().timeIntervalSince1970 * 1000).rounded(.down)
        let virtual = h.clock == "virtual" ? VirtualClock(wallStartMs: startWall) : nil
        let clock: Clock = virtual ?? RealClock()
        mock.setClock(clock)
        let view = h.view ?? HarnessViewSpec(width: 1920, height: 1080)
        let scriptedRun = (h.engine == nil && platform.productEngines.isEmpty) || h.engine == "scripted"
        let harnessDisplay = scriptedRun ? HarnessDisplay(width: view.width, height: view.height, overlayScopes: ["player", "app"]) : nil
        let product = scriptedRun ? nil : try await platform.productDisplay(view)
        let display: DisplayService? = harnessDisplay ?? product
        let crypto = platform.crypto
        let services = PlatformServices(
            http: scriptedRun ? mock : platform.productHttp(mock),
            storage: MemoryStorage(),
            crypto: crypto,
            clock: clock,
            device: HarnessDeviceService(base: platform.device, display: display, view: view, clock: clock, crypto: crypto, platform: platform),
            capabilities: NoCapabilities(),
            log: NoLogSink(),
            loop: .main,
            display: display
        )
        let engine = scriptedRun ? ScriptedEngine() : nil
        let engines = engine.map { [$0.factory()] } ?? platform.engines(h.engine)
        let hooks = PlayerHooks(onEvent: emit, onAnalytics: analytics, onLog: log, seed: h.seed, fixedTextMetrics: h.fixedTextMetrics, scaling: view.scaling,
                                deviceId: h.deviceId, platformDefaults: h.platformDefaults ?? JSONObject(), profiles: h.profiles)
        let options = CreateOptions(config: params.config, configOverrides: params.configOverrides,
                                    tokenProviders: harnessTokenProviders(h.tokenProviders) { clock }, host: params.host, plugins: [TestDrmFiltersPlugin()])
        let player: Player
        do {
            player = try await createPlayer(options, services, engines, PlayerEnvironment(resources: resources.player, hooks: hooks, packageVersion: platform.version,
                                                                                          packageName: platform.packageName))
        } catch {
            product?.release()
            (clock as? RealClock)?.cancelAll()
            throw error
        }
        guard let internals = getPlayerInternals(player) else { throw RpcError(Rpc.internalError, "player has no internals") }
        let hp = HarnessPlayer(player: player, internals: internals, scripted: engine, display: harnessDisplay, productDisplay: product, clock: clock, virtual: virtual)
        await hp.flush()
        return hp
    }
}
