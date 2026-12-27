/// Harness helpers shared by the conformance agents (§S19.2; port of packages/js/core/src/testing/harness.ts): token
/// providers from `harness.tokenProviders`, a settable display for `view.resize` and the `test-drm-filters` plugin.

/// One `harness.tokenProviders` entry: `{value | error, delayMs}`.
public struct HarnessTokenProvider: Sendable {
    public var value: String?
    public var error: String?
    public var delayMs: Double?
    public init(value: String? = nil, error: String? = nil, delayMs: Double? = nil) {
        self.value = value
        self.error = error
        self.delayMs = delayMs
    }
}

/// The error a harness token provider fails with (its message is the configured `error`).
public struct HarnessTokenError: Error, CustomStringConvertible {
    public let description: String
}

/// harness.tokenProviders → providers that answer on the player clock (after ``HarnessTokenProvider/delayMs``).
@MainActor
public func harnessTokenProviders(_ defs: [(String, HarnessTokenProvider)], clock: @escaping @MainActor () -> Clock) -> [String: TokenProvider] {
    var out: [String: TokenProvider] = [:]
    for (name, def) in defs {
        out[name] = { _ in
            if let d = def.delayMs, d > 0 { try await clock().sleep(d) }
            if let e = def.error { throw HarnessTokenError(description: e) }
            return def.value ?? ""
        }
    }
    return out
}

/// A ``DisplayService`` whose size the harness sets (`view.resize`); it has no media view unless one is given.
@MainActor
public final class HarnessDisplay: DisplayService {
    private var size: Size
    private var listeners: [(Int, @MainActor (Size) -> Void)] = []
    private var nextId = 0
    public let overlayScopes: [String]
    private let view: AnyObject?

    public init(width: Double = 1920, height: Double = 1080, overlayScopes: [String] = ["player", "app"], view: AnyObject? = nil) {
        size = Size(width, height)
        self.overlayScopes = overlayScopes
        self.view = view
    }

    public func mediaView() -> AnyObject? { view }

    public func viewSize() -> Size { size }

    public func onViewResize(_ cb: @escaping @MainActor (Size) -> Void) -> @MainActor () -> Void {
        let id = nextId
        nextId += 1
        listeners.append((id, cb))
        return { [weak self] in self?.listeners.removeAll { $0.0 == id } }
    }

    public func release() {}

    /// view.resize: sets the size and notifies the player (which emits `resize` and relayouts overlays).
    public func resize(_ width: Double, _ height: Double) {
        size = Size(width, height)
        for (_, cb) in listeners { cb(size) }
    }
}

/// Test plugin `test-drm-filters` (harness capability testPlugins; port of packages/js/core/src/testing/harness.ts): agents
/// register it in every player so vectors can observe license-pipeline filters (§S6.4 step 4) through the configuration
/// entry's options: `types` (license, certificate, key; default all), `requestHeaders` (set on each request),
/// `responseBodyBase64` (the response body replaced, status 200), `responseHeaders`. Without options the plugin installs
/// no filter.
public let testDrmFiltersPluginName = "test-drm-filters"

@MainActor
public final class TestDrmFiltersPlugin: Plugin {
    public let name = testDrmFiltersPluginName
    public let version: String? = "1.0.0"

    public init() {}

    public func setup(_ ctx: PluginContext) async throws {
        let o = ctx.options
        func strMap(_ e: JSON?) -> StringMap {
            var m = StringMap()
            for (k, v) in e?.objectValue ?? JSONObject() { if let s = v.stringValue { m[k] = s } }
            return m
        }
        let types = o["types"]?.arrayValue?.compactMap(\.stringValue) ?? ["license", "certificate", "key"]
        let reqHeaders = strMap(o["requestHeaders"])
        let respHeaders = strMap(o["responseHeaders"])
        let body = o["responseBodyBase64"]?.stringValue.flatMap { try? Encoding.base64Decode($0) }
        if !reqHeaders.isEmpty {
            ctx.addDrmRequestFilter { r in
                guard types.contains(r.type) else { return r }
                var out = r
                out.headers = r.headers.merging(reqHeaders)
                return out
            }
        }
        if body != nil || !respHeaders.isEmpty {
            ctx.addDrmResponseFilter { r in
                guard types.contains(r.type) else { return r }
                var out = r
                out.body = body ?? r.body
                out.status = body != nil ? 200 : r.status
                out.headers = r.headers.merging(respHeaders)
                return out
            }
        }
    }
}
