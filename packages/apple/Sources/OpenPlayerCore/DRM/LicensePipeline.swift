import Foundation

/// What request filters receive and return (§S6.4 step 4, DrmApi.setRequestFilter).
public struct DrmRequest: Sendable {
    public var type: String
    public var keySystem: String
    public var messageType: String?
    public var url: String
    public var method: String
    public var headers: StringMap
    public var body: [UInt8]?
    public var attempt: Int
}

/// What response filters receive and return.
public struct DrmResponse: Sendable {
    public var type: String
    public var keySystem: String
    public var messageType: String?
    public var url: String
    public var status: Int
    public var headers: StringMap
    public var body: [UInt8]
    public var attempt: Int
}

public typealias DrmRequestFilter = @MainActor (DrmRequest) async throws -> DrmRequest
public typealias DrmResponseFilter = @MainActor (DrmResponse) async throws -> DrmResponse

/// Options of one template expansion (§S4.5).
public struct DrmExpandOptions: Sendable {
    public var purpose: String
    public var keySystem: String?
    public var contentId: String?
    public var challenge: [UInt8]?
    /// The retry after a 401/403: token providers are asked for a fresh token.
    public var refresh = false

    public init(purpose: String, keySystem: String? = nil, contentId: String? = nil, challenge: [UInt8]? = nil, refresh: Bool = false) {
        self.purpose = purpose
        self.keySystem = keySystem
        self.contentId = contentId
        self.challenge = challenge
        self.refresh = refresh
    }
}

public struct DrmExpanded: Sendable {
    public let url: String
    public let headers: StringMap
    public let texts: [String]
}

@MainActor
public protocol PipelineDeps: AnyObject {
    var clock: Clock { get }
    /// Uniform in [0, 1) from the CSPRNG (backoff jitter).
    func random() -> Double
    /// Expands URL, header and text templates with fresh tokens; throws ``MacroError`` (7004/7009).
    func expand(_ url: String, _ headers: StringMap, _ texts: [String], _ o: DrmExpandOptions) async throws -> DrmExpanded
    /// One request: returns for every HTTP status, throws for network failures and timeouts.
    func send(_ method: String, _ url: String, _ headers: StringMap, _ body: [UInt8]?, _ purpose: String, _ timeoutMs: Double) async throws -> HttpResponse
    func requestFilters() -> [DrmRequestFilter]
    func responseFilters() -> [DrmResponseFilter]
    func emit(_ type: String, _ data: JSONObject)
    func log(_ level: String, _ message: String)
}

public struct PipelineCall {
    public var type: String
    public var keySystem: String
    public var messageType: String?
    public var purpose: String
    /// URL templates: the primary one, then the failover URLs.
    public var urls: [String]
    public var method: String
    public var headers: StringMap
    /// A binary body sent unchanged …
    public var bodyBytes: [UInt8]?
    /// … or a JSON template whose string values are macro templates.
    public var bodyJson: JSON?
    public var challenge: [UInt8]?
    public var contentId: String?
    public var maxAttempts: Int
    public var baseDelayMs: Double
    public var timeoutMs: Double
    /// Monotonic time of the CDM message (latencyMs origin).
    public var started: Double
    public var aborted: @MainActor () -> Bool = { false }
}

public struct PipelineResult: Sendable {
    public let status: Int
    public let headers: StringMap
    public let body: [UInt8]
    public let attempts: Int
    public let url: String
    public let latencyMs: Double
}

/// Why the pipeline failed: reason macro | http | network | filter | aborted.
public struct PipelineFailure: Error, CustomStringConvertible {
    public let reason: String
    public let message: String
    public let status: Int?
    public let attempts: Int
    public let latencyMs: Double
    public let url: String?
    public var macroCode: Int?
    public var description: String { message }
}

/// `Math.round` of JavaScript (and Kotlin's `roundToLong` for the values used here): halves round up.
@inline(__always)
func jsRound(_ v: Double) -> Double { (v + 0.5).rounded(.down) }

/// Transport of the license pipeline (§S6.4 steps 4 and 5; port of packages/js/core/src/drm/pipeline.ts): retries of
/// network errors, timeouts, 408, 429 and 5xx with baseDelayMs·2ⁿ × U(0.8, 1.2) or Retry-After (≤ 30 s); one token
/// refresh and retry for 401/403; failover URLs after maxAttempts; filters; drm:licenserequest/licenseresponse.
@MainActor
public enum LicensePipeline {
    public static func run(_ call: PipelineCall, _ d: PipelineDeps) async throws -> PipelineResult {
        let maxAttempts = max(1, call.maxAttempts)
        let isLicense = call.type == "license"
        let texts = call.bodyJson.map { DrmFormats.templateStrings($0) } ?? []
        var total = 0
        var refreshed = false
        var lastStatus: Int?
        var lastUrl: String?
        var lastNet = ""
        func latency() -> Double { max(0, jsRound(d.clock.now() - call.started)) }
        func fail(_ reason: String, _ message: String, _ macroCode: Int? = nil) -> PipelineFailure {
            PipelineFailure(reason: reason, message: message, status: lastStatus, attempts: max(total, 1), latencyMs: latency(), url: lastUrl, macroCode: macroCode)
        }
        func ev(_ extra: [(String, JSON)]) -> JSONObject {
            var m = JSONObject()
            m["keySystem"] = .string(call.keySystem)
            m["messageType"] = .str(call.messageType)
            for (k, v) in extra { m[k] = v }
            return m
        }
        for u in call.urls.indices {
            var onUrl = 0
            var refreshNow = false
            while true {
                if call.aborted() { throw fail("aborted", "superseded") }
                onUrl += 1
                total += 1
                let expanded: DrmExpanded
                do {
                    expanded = try await d.expand(call.urls[u], call.headers, texts,
                                                  DrmExpandOptions(purpose: call.purpose, keySystem: call.keySystem, contentId: call.contentId, challenge: call.challenge, refresh: refreshNow))
                } catch let e as MacroError {
                    throw fail("macro", e.message, e.code)
                }
                let body = call.bodyJson.map { Encoding.utf8(DrmFormats.fillTemplate($0, expanded.texts).stringify()) } ?? call.bodyBytes
                var req = DrmRequest(type: call.type, keySystem: call.keySystem, messageType: call.messageType, url: expanded.url, method: call.method,
                                     headers: expanded.headers, body: body, attempt: total)
                do {
                    for f in d.requestFilters() { req = try await f(req) }
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    throw fail("filter", "request filter failed: \(errorMessage(error))")
                }
                lastUrl = req.url
                if isLicense { d.emit("drm:licenserequest", ev([("attempt", .int(total))])) }
                var status = 0
                var resp: DrmResponse?
                do {
                    let r = try await d.send(req.method, req.url, req.headers, req.body, call.purpose, call.timeoutMs)
                    resp = DrmResponse(type: call.type, keySystem: call.keySystem, messageType: call.messageType, url: r.url.isEmpty ? req.url : r.url,
                                       status: r.status, headers: r.headers, body: r.body, attempt: total)
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    lastNet = errorMessage(error)
                    d.log("warn", "\(call.type) request failed: \(lastNet)")
                }
                if var r = resp {
                    do {
                        for f in d.responseFilters() { r = try await f(r) }
                    } catch is CancellationError {
                        throw CancellationError()
                    } catch {
                        throw fail("filter", "response filter failed: \(errorMessage(error))")
                    }
                    resp = r
                    status = r.status
                }
                lastStatus = status
                if isLicense { d.emit("drm:licenseresponse", ev([("attempt", .int(total)), ("status", .int(status)), ("latencyMs", .num(latency()))])) }
                if call.aborted() { throw fail("aborted", "superseded") }
                if let r = resp, (200...299).contains(status) {
                    return PipelineResult(status: status, headers: r.headers, body: r.body, attempts: total, url: r.url, latencyMs: latency())
                }
                if (status == 401 || status == 403) && !refreshed {
                    refreshed = true
                    refreshNow = true
                    onUrl -= 1
                    d.log("info", "\(call.type) request answered \(status): refreshing the token and retrying once")
                    continue
                }
                refreshNow = false
                if !DrmFormats.isRetryable(status) { throw fail("http", "\(call.type) server answered \(status)") }
                if onUrl < maxAttempts {
                    let ra = resp.flatMap { DrmFormats.retryAfterMs($0.headers, d.clock.wallNow()) }
                    let delay = ra ?? jsRound(call.baseDelayMs * pow(2, Double(onUrl - 1)) * (0.8 + 0.4 * d.random()))
                    d.log("info", "\(call.type) request \(status == 0 ? "failed" : "answered \(status)"); retry in \(Int64(delay)) ms")
                    try await d.clock.sleep(delay)
                    continue
                }
                break
            }
        }
        if let ls = lastStatus, ls != 0 { throw fail("http", "\(call.type) server answered \(ls) after retries and failover") }
        throw fail("network", "\(call.type) request failed after retries and failover: \(lastNet.isEmpty ? "network error" : lastNet)")
    }
}

// ---------------------------------------------------------------- JSON views for the DrmApi filters

private func headersOf(_ e: JSON?, _ fallback: StringMap) -> StringMap {
    guard let o = e?.objectValue else { return fallback }
    var m = StringMap()
    for (k, v) in o { if let s = v.stringValue { m[k] = s } }
    return m
}

/// A request as the DrmApi filter sees it: {type, keySystem, messageType, url, method, headers, bodyBase64, attempt}.
public func drmRequestJSON(_ r: DrmRequest) -> JSONObject {
    ["type": .string(r.type), "keySystem": .string(r.keySystem), "messageType": .str(r.messageType), "url": .string(r.url), "method": .string(r.method),
     "headers": .object(r.headers.json), "bodyBase64": r.body.map { .string(Encoding.base64($0)) } ?? .null, "attempt": .int(r.attempt)]
}

/// The filter's answer applied to a request (members it leaves out keep their value).
public func drmRequestOf(_ j: JSONObject, _ r: DrmRequest) -> DrmRequest {
    var out = r
    if let u = j["url"], u.objectValue == nil, u.arrayValue == nil { out.url = primitiveContent(u) }
    if let m = j["method"], m.objectValue == nil, m.arrayValue == nil { out.method = primitiveContent(m) }
    out.headers = headersOf(j["headers"], r.headers)
    switch j["bodyBase64"] {
    case nil: break
    case .null?: out.body = nil
    case let b?: out.body = (try? Encoding.base64Decode(primitiveContent(b))) ?? r.body
    }
    return out
}

/// A response as the DrmApi filter sees it: {type, keySystem, messageType, url, status, headers, bodyBase64, attempt}.
public func drmResponseJSON(_ r: DrmResponse) -> JSONObject {
    ["type": .string(r.type), "keySystem": .string(r.keySystem), "messageType": .str(r.messageType), "url": .string(r.url), "status": .int(r.status),
     "headers": .object(r.headers.json), "bodyBase64": .string(Encoding.base64(r.body)), "attempt": .int(r.attempt)]
}

public func drmResponseOf(_ j: JSONObject, _ r: DrmResponse) -> DrmResponse {
    var out = r
    if let s = j["status"], let d = Double(primitiveContent(s)) { out.status = d.toInt }
    out.headers = headersOf(j["headers"], r.headers)
    if let b = j["bodyBase64"]?.stringValue, let bytes = try? Encoding.base64Decode(b) { out.body = bytes }
    return out
}
