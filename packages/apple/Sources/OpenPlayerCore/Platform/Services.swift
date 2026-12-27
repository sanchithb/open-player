import Foundation

/// PlatformServices (§7 module 3, V.0 P1 task 2; Swift port of packages/js/core/src/platform/services.ts and the Kotlin
/// `Services.kt`): the only way the core reaches the platform outside the engine and the UI. Each platform package
/// builds one instance per player: an Apple package from URLSession, the keychain and the system clock; the reference
/// conformance agent from a mocked network and a virtual clock.
///
/// Rules:
///  - Interval measurement uses `clock.now()` (monotonic, §S1); wall-clock values come from `clock.wallNow()`.
///  - `crypto.randomBytes` is the platform CSPRNG; the seeded reference generator never replaces it (§S1, §S4.5).
///  - `http.fetch` never throws for HTTP error statuses: it returns the status; it throws ``HttpError`` for network
///    failures, timeouts and aborts.
///  - `device.info()` feeds the §S1 key chain (deviceClass, platform, family, formFactor).
///  - Every member is called on the main actor (§S2.3).
@MainActor
public final class PlatformServices {
    public let http: HttpService
    public let storage: StorageService
    public let crypto: CryptoService
    public let clock: Clock
    public let device: DeviceService
    public let capabilities: CapabilityProbe
    public let log: LogSink
    public let loop: PlayerLoop
    public let display: DisplayService?

    public init(
        http: HttpService, storage: StorageService, crypto: CryptoService, clock: Clock, device: DeviceService,
        capabilities: CapabilityProbe = NoCapabilities(), log: LogSink = NoLogSink(), loop: PlayerLoop = .main, display: DisplayService? = nil
    ) {
        self.http = http
        self.storage = storage
        self.crypto = crypto
        self.clock = clock
        self.device = device
        self.capabilities = capabilities
        self.log = log
        self.loop = loop
        self.display = display
    }
}

// ---------------------------------------------------------------- logging (§S11)

/// Log levels (§S11), lowest first.
public enum LogLevels {
    public static let all = ["trace", "debug", "info", "warn", "error", "fatal"]

    public static func isLevel(_ v: String?) -> Bool { v.map { all.contains($0) } ?? false }

    /// Index of a level; unknown levels count as warn.
    public static func index(_ level: String) -> Int { all.firstIndex(of: level) ?? 3 }
}

/// Log categories (§S11).
public let logCategories = [
    "config", "net", "manifest", "abr", "buffer", "engine", "drm", "overlay", "command", "ads", "analytics", "ui", "a11y", "policy",
    "livetv", "offline", "platform", "plugin",
]

/// One log record (schemas/diagnostics/log-record.schema.json).
public struct LogRecord: Sendable {
    public let ts: String
    public let monoMs: Double
    public let level: String
    public let cat: String
    public let msg: String
    public let data: JSONObject
    public let sessionId: String?
    public let seq: Int
    public let playerId: String?

    public func toJSON() -> JSONObject {
        var m = JSONObject()
        m["ts"] = .string(ts)
        m["mono_ms"] = .num(monoMs)
        m["level"] = .string(level)
        m["cat"] = .string(cat)
        m["msg"] = .string(msg)
        m["data"] = .object(data)
        m["session_id"] = .str(sessionId)
        m["seq"] = .int(seq)
        if let playerId { m["player_id"] = .string(playerId) }
        return m
    }
}

/// Platform console (os.Logger, stderr …); receives records only when logging.console is true.
@MainActor
public protocol LogSink {
    func write(_ record: LogRecord)
}

public struct NoLogSink: LogSink {
    public init() {}
    public func write(_ record: LogRecord) {}
}

// ---------------------------------------------------------------- HTTP

/// One HTTP request (§S16: every request of the core goes through the platform network service).
public struct HttpRequest: Sendable {
    public var url: String
    public var method: String
    public var headers: StringMap
    /// Body bytes; nil: no body.
    public var body: [UInt8]?
    /// Fails with ``HttpError`` kind timeout after this many ms (on the player clock); nil: no limit.
    public var timeoutMs: Double?
    /// What the request is for (manifest, segment, license, config, logs …): logged and captured by the harness.
    public var purpose: String
    public var withCredentials: Bool

    public init(url: String, method: String = "GET", headers: StringMap = StringMap(), body: [UInt8]? = nil, timeoutMs: Double? = nil, purpose: String = "other", withCredentials: Bool = false) {
        self.url = url
        self.method = method
        self.headers = headers
        self.body = body
        self.timeoutMs = timeoutMs
        self.purpose = purpose
        self.withCredentials = withCredentials
    }
}

public struct HttpResponse: Sendable {
    public let status: Int
    /// Final URL after redirects.
    public let url: String
    /// Header names in lower case.
    public let headers: StringMap
    public let body: [UInt8]

    public init(status: Int, url: String, headers: StringMap, body: [UInt8]) {
        self.status = status
        self.url = url
        self.headers = headers
        self.body = body
    }

    public func text() -> String { Encoding.text(body) }

    public func header(_ name: String) -> String? { headers[name.lowercased()] }
}

/// network | timeout | aborted.
public struct HttpError: Error, CustomStringConvertible {
    public let kind: String
    public let message: String
    public init(_ kind: String, _ message: String) {
        self.kind = kind
        self.message = message
    }
    public var description: String { message }
}

@MainActor
public protocol HttpService: AnyObject {
    /// Sends a request; throws ``HttpError`` when no response arrives.
    func fetch(_ req: HttpRequest) async throws -> HttpResponse
}

// ---------------------------------------------------------------- storage

/// Key-value storage of strings (JSON documents); persistent where the platform allows.
@MainActor
public protocol StorageService: AnyObject {
    /// False when the platform storage is unavailable and an in-memory fallback is used.
    var persistent: Bool { get }
    func get(_ key: String) async throws -> String?
    func set(_ key: String, _ value: String) async throws
    func remove(_ key: String) async throws
    func keys(_ prefix: String) async throws -> [String]
}

/// An in-memory ``StorageService`` (fallback when the platform storage is unavailable; tests and agents).
@MainActor
public final class MemoryStorage: StorageService {
    private var map: [String: String] = [:]
    public nonisolated init() {}
    public var persistent: Bool { false }
    public func get(_ key: String) async throws -> String? { map[key] }
    public func set(_ key: String, _ value: String) async throws { map[key] = value }
    public func remove(_ key: String) async throws { map[key] = nil }
    public func keys(_ prefix: String) async throws -> [String] { map.keys.filter { $0.hasPrefix(prefix) }.sorted(by: jcsLess) }
}

// ---------------------------------------------------------------- crypto

/// Public key in JWK form (RFC 7517): OKP/Ed25519 or EC/P-256.
public struct PublicJwk: Sendable {
    public var kty: String
    public var crv: String
    public var x: String
    public var y: String?
    public var kid: String?
    public var alg: String?

    public init(kty: String, crv: String, x: String, y: String? = nil, kid: String? = nil, alg: String? = nil) {
        self.kty = kty
        self.crv = crv
        self.x = x
        self.y = y
        self.kid = kid
        self.alg = alg
    }
}

@MainActor
public protocol CryptoService: AnyObject {
    func sha256(_ data: [UInt8]) async -> [UInt8]
    /// Platform CSPRNG.
    func randomBytes(_ n: Int) -> [UInt8]
    /// Verifies a JWS signature (RFC 7515/7518/8037): `EdDSA` over Ed25519, or `ES256` with the raw 64-byte R‖S form.
    /// Returns false for a wrong signature; throws only when the algorithm is unsupported on the platform.
    func verify(_ alg: String, _ key: PublicJwk, _ data: [UInt8], _ signature: [UInt8]) async throws -> Bool
}

// ---------------------------------------------------------------- device

/// Device facts (§S1, §S4.5 device.*); probed once when the services are built.
public struct DeviceInfo: Sendable {
    public var platform: String
    public var family: String
    public var formFactor: String
    /// low | mid | high, when known.
    public var deviceClass: String?
    public var os: String
    public var osVersion: String?
    public var model: String?
    public var manufacturer: String?
    /// BCP-47 UI locale.
    public var locale: String
    /// IANA time zone.
    public var timezone: String
    public var screenWidth: Double
    public var screenHeight: Double
    public var devicePixelRatio: Double
    /// Set only in the six browsers of §S1.
    public var browser: String?
    public var browserVersion: String?
    /// Package runtime (e.g. "ios-26.2", "swift-6.4").
    public var runtime: String?

    public init(
        platform: String, family: String, formFactor: String, deviceClass: String?, os: String, osVersion: String? = nil, model: String? = nil,
        manufacturer: String? = nil, locale: String = "en-US", timezone: String = "UTC", screenWidth: Double = 0, screenHeight: Double = 0,
        devicePixelRatio: Double = 1, browser: String? = nil, browserVersion: String? = nil, runtime: String? = nil
    ) {
        self.platform = platform
        self.family = family
        self.formFactor = formFactor
        self.deviceClass = deviceClass
        self.os = os
        self.osVersion = osVersion
        self.model = model
        self.manufacturer = manufacturer
        self.locale = locale
        self.timezone = timezone
        self.screenWidth = screenWidth
        self.screenHeight = screenHeight
        self.devicePixelRatio = devicePixelRatio
        self.browser = browser
        self.browserVersion = browserVersion
        self.runtime = runtime
    }
}

/// Current network type, when the platform reports it.
public struct Connection: Sendable {
    public var type: String?
    public var effectiveType: String?
    public var saveData: Bool?
    public init(type: String? = nil, effectiveType: String? = nil, saveData: Bool? = nil) {
        self.type = type
        self.effectiveType = effectiveType
        self.saveData = saveData
    }
}

@MainActor
public protocol DeviceService: AnyObject {
    func info() -> DeviceInfo
    /// Stable device ID (§S16.4): read from storage, or generated and stored on first use.
    func deviceId() async throws -> String
    /// Current network type, when the platform reports it.
    func connection() -> Connection?
    /// Online state, when known.
    func online() -> Bool?
}

extension DeviceService {
    public func connection() -> Connection? { nil }
    public func online() -> Bool? { nil }
}

/// The §S1 key chain of a device.
public func deviceKeyChain(_ d: DeviceInfo) -> [String] {
    KeyChain.of(KeyChainDevice(deviceClass: d.deviceClass, browser: d.browser, platform: d.platform, family: d.family, formFactor: d.formFactor))
}

// ---------------------------------------------------------------- capabilities

/// Result of the capability probe (§8 F1 step 2).
public struct CapabilityReport: Sendable {
    public var mse = false
    public var managedMediaSource = false
    public var eme = false
    public var nativeHls = false
    /// MIME type with codecs → supported.
    public var codecs: [String: Bool] = [:]
    /// Key system → supported robustness levels.
    public var keySystems: [String: [String]] = [:]
    public var hdrPq = false
    public var hdrHlg = false
    public var dolbyVision = false
    public var maxVideoHeight: Int?
    public var pictureInPicture = false
    public var fullscreen = false

    public init() {}

    /// Nothing supported (platforms without media, the scripted engine).
    public static let empty = CapabilityReport()
}

@MainActor
public protocol CapabilityProbe {
    func probe() async -> CapabilityReport
    /// Synchronous check of one MIME type (with codecs).
    func supportsType(_ mimeType: String) -> Bool
}

public struct NoCapabilities: CapabilityProbe {
    public init() {}
    public func probe() async -> CapabilityReport { .empty }
    public func supportsType(_ mimeType: String) -> Bool { false }
}

// ---------------------------------------------------------------- display

/// player | app | system (§S7.6).
public enum OverlayScopes {
    public static let order = ["player", "app", "system"]
}

/// The player's view (§S2.1 container) as the platform package attached it.
@MainActor
public protocol DisplayService: AnyObject {
    /// The view engines attach to (an AVPlayerLayer host on Apple platforms); nil under the scripted engine.
    func mediaView() -> AnyObject?
    /// Size of the player view in logical pixels.
    func viewSize() -> Size
    /// Calls `cb` on the main actor when the view size changes; returns the unsubscribe function.
    func onViewResize(_ cb: @escaping @MainActor (Size) -> Void) -> @MainActor () -> Void
    /// Overlay host scopes the platform can draw in (§S7.6), widest last.
    var overlayScopes: [String] { get }
    /// Releases the view (removes what the package added).
    func release()
}

/// Displays that can enter fullscreen.
@MainActor
public protocol FullscreenDisplay: AnyObject {
    func setFullscreen(_ on: Bool) async throws
    func isFullscreen() -> Bool
}

/// Displays with picture-in-picture.
@MainActor
public protocol PictureInPictureDisplay: AnyObject {
    func setPictureInPicture(_ on: Bool) async throws
    func isPictureInPicture() -> Bool
}

/// Hardware-plane displays (§S2.1 setVideoRect).
@MainActor
public protocol VideoRectDisplay: AnyObject {
    func setVideoRect(_ x: Double, _ y: Double, _ w: Double, _ h: Double)
}

// ---------------------------------------------------------------- key chain (§S1)

/// Canonical platform identifiers and families (§S1, schemas/common.schema.json PlatformId).
public enum Platforms {
    public static let platformIds = [
        "web", "tizen", "webos", "vidaa", "titan", "vizio", "whale", "foxxum", "hbbtv", "opapp", "cast", "playstation", "kaios",
        "android", "androidtv", "fireos", "vega",
        "ios", "ipados", "tvos", "macos", "visionos",
        "linux", "rdk", "windows", "xbox",
        "roku", "harmony",
    ]
    public static let families = ["web", "android", "apple", "native", "roku", "harmony"]
    public static let formFactors = ["tv", "mobile", "desktop"]
}

/// The facts a key chain is built from. `browser` is set only inside one of the six named browsers.
public struct KeyChainDevice: Sendable {
    public var deviceClass: String?
    public var browser: String?
    public var platform: String
    public var family: String
    public var formFactor: String
    public init(deviceClass: String? = nil, browser: String? = nil, platform: String, family: String, formFactor: String) {
        self.deviceClass = deviceClass
        self.browser = browser
        self.platform = platform
        self.family = family
        self.formFactor = formFactor
    }
}

/// The per-platform key chain (§S1 "Per-platform maps", Appendix C1; port of packages/js/core/src/platform/key-chain.ts).
public enum KeyChain {
    /// device class, web-<browser> and <browser>, platform, family, form factor, then "default"; duplicates dropped.
    public static func of(_ device: KeyChainDevice) -> [String] {
        var keys: [String] = []
        func add(_ k: String?) {
            if let k, !k.isEmpty, !keys.contains(k) { keys.append(k) }
        }
        add(device.deviceClass)
        if let b = device.browser, !b.isEmpty {
            add("web-" + b)
            add(b)
        }
        add(device.platform)
        add(device.family)
        add(device.formFactor)
        add("default")
        return keys
    }

    /// The entry of the first chain key present in the map, or nil.
    public static func resolveMap(_ map: JSONObject, _ chain: [String]) -> JSON? {
        for k in chain { if let v = map[k] { return v } }
        return nil
    }

    /// A value that is either a plain value or a per-platform map: objects are resolved with the chain.
    public static func resolvePerPlatform(_ value: JSON?, _ chain: [String]) -> JSON? {
        if case .object(let o)? = value { return resolveMap(o, chain) }
        return value
    }
}
