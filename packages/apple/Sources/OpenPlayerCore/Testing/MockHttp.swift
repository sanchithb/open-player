import Foundation

/// Mocked network service (§S19.2 `net.mock`, `capture.requests`; port of packages/js/core/src/testing/mock-http.ts and
/// the Kotlin `MockHttp.kt`): an ``HttpService`` answering from a route table and recording every request. Shared by the
/// conformance agents.
///
/// Rules (conformance/README.md "Network mock"): routes `{match: {method?, url | urlPattern}, respond: {status, headers,
/// body | json | bodyBase64, delayMs, networkError}, times?}` are tried in order; the first route that matches and has
/// uses left answers; a request no route answers fails with a network error (status null in the capture). Delays run on
/// the player clock, so they are virtual under `clock: virtual`. Response header names are lower case.
@MainActor
open class MockHttp: HttpService {
    private final class Route {
        let match: JSONObject
        let respond: JSONObject
        let times: Double?
        var used = 0
        init(match: JSONObject, respond: JSONObject, times: Double?) {
            self.match = match
            self.respond = respond
            self.times = times
        }
    }

    public final class Captured {
        public let method: String
        public let url: String
        public let headers: StringMap
        /// UTF-8 body, or nil when absent or not valid UTF-8.
        public let body: String?
        public let bodyBase64: String?
        public let purpose: String
        /// Player clock when the request was sent.
        public let mono: Double
        /// HTTP status, or nil for a network error.
        public var status: Int?

        init(method: String, url: String, headers: StringMap, body: String?, bodyBase64: String?, purpose: String, mono: Double, status: Int?) {
            self.method = method
            self.url = url
            self.headers = headers
            self.body = body
            self.bodyBase64 = bodyBase64
            self.purpose = purpose
            self.mono = mono
            self.status = status
        }

        public func toJSON() -> JSONObject {
            ["method": .string(method), "url": .string(url), "headers": .object(headers.json), "body": .str(body), "bodyBase64": .str(bodyBase64),
             "purpose": .string(purpose), "mono": .num(mono), "status": status.map { .int($0) } ?? .null]
        }
    }

    public struct InvalidRoute: Error, CustomStringConvertible {
        public let description: String
    }

    private var routes: [Route] = []
    public var captured: [Captured] = []
    private var clockRef: Clock?

    public nonisolated init() {}

    /// The clock of the player being created or running (delays and capture times use it).
    public func setClock(_ clock: Clock) { clockRef = clock }

    /// Appends routes (`replace` clears the table first); throws ``InvalidRoute`` for a malformed route.
    public func addRoutes(_ list: [JSON], replace: Bool = false) throws {
        let parsed = try list.map { r -> Route in
            guard let o = r.objectValue, let match = o["match"]?.objectValue, let respond = o["respond"]?.objectValue else {
                throw InvalidRoute(description: "route needs match and respond")
            }
            return Route(match: match, respond: respond, times: o["times"]?.numberValue)
        }
        if replace { routes.removeAll() }
        routes += parsed
    }

    public func reset() {
        routes.removeAll()
        captured.removeAll()
    }

    private func find(_ method: String, _ url: String) -> Route? {
        routes.first { r in
            if let t = r.times, Double(r.used) >= t { return false }
            if let m = r.match["method"]?.stringValue, !m.isEmpty, m != method { return false }
            if let u = r.match["url"] { return u.stringValue == url }
            guard let pattern = r.match["urlPattern"]?.stringValue else { return false }
            return JSRegex.cached(pattern)?.test(url) ?? false
        }
    }

    /// A request no route answers: the real network for pass-through origins (the media server of real-media runs, so
    /// licence and key requests of real-media vectors reach it), or nil for a network error. Captured like any other.
    open func passThrough(_ req: HttpRequest) async throws -> HttpResponse? { nil }

    public func fetch(_ req: HttpRequest) async throws -> HttpResponse {
        let bytes = req.body
        let record = Captured(
            method: req.method, url: req.url, headers: req.headers,
            body: bytes.flatMap { Encoding.isValidUtf8($0) ? Encoding.text($0) : nil },
            bodyBase64: bytes.map(Encoding.base64),
            purpose: req.purpose, mono: clockRef?.now() ?? 0, status: nil
        )
        captured.append(record)
        guard let route = find(req.method, req.url) else {
            guard let real = try await passThrough(req) else { throw HttpError("network", "no mock route for \(req.method) \(req.url)") }
            record.status = real.status
            return real
        }
        route.used += 1
        let r = route.respond
        let delay = r["delayMs"]?.numberValue ?? 0
        if delay > 0 {
            guard let clock = clockRef else { throw HttpError("network", "network service used before a player clock exists") }
            try await clock.sleep(delay)
        } else {
            // The reference awaits a resolved delay: the response arrives after the work queued so far.
            try await PlayerLoop.main.yield()
        }
        if r["networkError"]?.boolValue == true { throw HttpError("network", "mocked network error for \(req.method) \(req.url)") }
        var headers = StringMap()
        for (k, v) in r["headers"]?.objectValue ?? JSONObject() { headers[k.lowercased()] = primitiveContent(v) }
        var body: [UInt8] = []
        if let b = r["body"] {
            body = Encoding.utf8(primitiveContent(b))
        } else if let j = r["json"] {
            body = Encoding.utf8(j.stringify())
            if !headers.contains("content-type") { headers["content-type"] = "application/json" }
        } else if let b64 = r["bodyBase64"] {
            body = (try? Encoding.base64Decode(b64.stringValue ?? "")) ?? []
        }
        let status = r["status"]?.numberValue?.toInt ?? 200
        record.status = status
        return HttpResponse(status: status, url: req.url, headers: headers, body: body)
    }
}
