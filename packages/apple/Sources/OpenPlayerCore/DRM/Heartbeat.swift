/// Fields of a heartbeat request that come from the player (§S6.7).
public struct HeartbeatFacts: Sendable {
    public let sessionId: String?
    public let deviceId: String
    public let userId: String?
    public let contentId: String?
    public let state: String
    public let positionSec: Double?
    public let ts: String
}

/// The URL and `Authorization` value of one heartbeat (macros expanded, the `drm` token provider called).
public struct HeartbeatTarget: Sendable {
    public let url: String
    public let authorization: String?
}

/// What the heartbeat needs from the DRM manager and the player.
@MainActor
public protocol HeartbeatDeps: AnyObject {
    var clock: Clock { get }
    /// drm.concurrency (merged with Source.drm), read at every heartbeat.
    func settings() -> JSONObject
    func facts() -> HeartbeatFacts
    /// Expands the URL template (§S4.5) and calls the drm token provider; throws for 7004/7009.
    func build(_ urlTemplate: String) async throws -> HeartbeatTarget
    /// One POST; returns for every HTTP status, throws for network failures and timeouts.
    func send(_ url: String, _ headers: StringMap, _ body: [UInt8], _ timeoutMs: Double) async throws -> HttpResponse
    func onToken(_ token: String)
    /// allow: false with the action taken (stop-with-message, pause or log) and the server message.
    func onDenied(_ action: String, _ message: String?)
    /// The offline grace expired (4021).
    func onLost(_ sinceFirstFailureMs: Double)
    func log(_ level: String, _ message: String)
}

/// Concurrency and entitlement heartbeat (§S6.7, schemas/drm/drm-heartbeat-*.schema.json; port of
/// packages/js/core/src/drm/heartbeat.ts).
///
/// When drm.concurrency.heartbeatUrl is set, the first heartbeat is sent when playback starts (the first `playing` of a
/// load), then after min(intervalSec, ttlSec of the last answer) while the player is playing, paused, buffering or
/// seeking; it stops at unload, at the end of the media and on fatal errors.
///
/// Request: POST JSON `{session_id, device_id, user_id, content_id, state, position_s, ts}`, `Authorization: Bearer
/// <token>` from the `drm` token provider when the host registered one (purpose `heartbeat`).
///
/// Answers: `allow: true` schedules the next heartbeat; a non-null fingerprintToken replaces ${wm.token}; `allow: false`
/// applies onDenied. A network error, a non-2xx status or an answer that does not parse is a failed heartbeat:
/// heartbeats continue at intervalSec, and when offlineGraceSec has passed since the first failure of a run of failures,
/// fatal 4021 stops playback. A successful heartbeat ends the run.
@MainActor
public final class ConcurrencyHeartbeat {
    public static let heartbeatTimeoutMs = 10000.0

    private let d: HeartbeatDeps
    private var timer: Int?
    private var running = false
    private var firstFailure: Double?
    private var generation = 0

    public init(_ d: HeartbeatDeps) { self.d = d }

    public var active: Bool { running }

    /// Starts the schedule (first heartbeat now) when a heartbeat URL is configured.
    public func start() {
        let s = d.settings()
        guard !running, let url = s["heartbeatUrl"]?.stringValue, !url.isEmpty else { return }
        running = true
        firstFailure = nil
        generation += 1
        schedule(0, generation)
    }

    public func stop() {
        running = false
        generation += 1
        if let t = timer { d.clock.clearTimer(t) }
        timer = nil
    }

    private func schedule(_ ms: Double, _ gen: Int) {
        if let t = timer { d.clock.clearTimer(t) }
        timer = d.clock.setTimer(ms) { [weak self] in
            guard let self else { return }
            self.timer = nil
            PlayerLoop.main.launchImmediate { [weak self] in await self?.beat(gen) }
        }
    }

    private struct Answer {
        let allow: Bool
        let ttlSec: Double
        let message: String?
        let fingerprintToken: String?
    }

    private func beat(_ gen: Int) async {
        if !running || gen != generation { return }
        let s = d.settings()
        let interval = (s["intervalSec"]?.numberValue.flatMap { $0 > 0 ? $0 : nil } ?? 60) * 1000
        let grace = (s["offlineGraceSec"]?.numberValue.flatMap { $0 >= 0 ? $0 : nil } ?? 300) * 1000
        let denied = s["onDenied"]?.stringValue
        let onDenied = denied == "pause" || denied == "log" ? denied! : "stop-with-message"
        let f = d.facts()
        let body: JSON = [
            "session_id": .str(f.sessionId), "device_id": .string(f.deviceId), "user_id": .str(f.userId), "content_id": .str(f.contentId),
            "state": .string(f.state), "position_s": f.positionSec.map { JSON.num($0) } ?? .null, "ts": .string(f.ts),
        ]
        var answer: Answer?
        do {
            let b = try await d.build(s["heartbeatUrl"]?.stringValue ?? "")
            if !running || gen != generation { return }
            var headers = StringMap()
            headers["Content-Type"] = "application/json"
            if let a = b.authorization { headers["Authorization"] = a }
            let r = try await d.send(b.url, headers, Encoding.utf8(body.stringify()), Self.heartbeatTimeoutMs)
            if (200...299).contains(r.status) {
                let doc = try JSONParser.parse(r.text())
                if let o = doc.objectValue, let allow = o["allow"]?.boolValue {
                    answer = Answer(allow: allow, ttlSec: o["ttlSec"]?.numberValue.flatMap { $0 >= 1 ? $0 : nil } ?? (interval / 1000),
                                    message: o["message"]?.stringValue, fingerprintToken: o["fingerprintToken"]?.stringValue)
                }
            } else {
                d.log("warn", "heartbeat answered \(r.status)")
            }
        } catch is CancellationError {
            return
        } catch {
            d.log("warn", "heartbeat failed: \(errorMessage(error))")
        }
        if !running || gen != generation { return }
        let now = d.clock.now()
        guard let a = answer else {
            let first = firstFailure ?? now
            firstFailure = first
            let since = now - first
            if since >= grace {
                stop()
                d.onLost(since)
                return
            }
            schedule(min(interval, grace - since), gen)
            return
        }
        firstFailure = nil
        if let t = a.fingerprintToken { d.onToken(t) }
        if !a.allow {
            if onDenied != "log" { stop() }
            d.onDenied(onDenied, a.message)
            if onDenied == "log" { schedule(min(interval, a.ttlSec * 1000), gen) }
            return
        }
        schedule(min(interval, a.ttlSec * 1000), gen)
    }
}
