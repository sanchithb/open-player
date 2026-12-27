/// A normalised engine event (§S5 table): `type`, the `generation` of the load that produced it (§S3 rule 14) and the
/// members of its type.
///
/// Events are JSON-backed values, like the TypeScript union they port and the Kotlin `EngineEvent`: the player feeds
/// ``json`` to the state machine unchanged, and `metadata` events reach the application as the event without `type`
/// and `generation` (§S2.2), whatever members the engine put in. Engines build events with the typed factories; the
/// scripted engine passes the harness's events through. Typed accessors read members with the reference's `typeof`
/// checks (a member of the wrong type reads as absent).
public struct EngineEvent: Sendable, CustomStringConvertible {
    public let json: JSONObject

    public init(_ json: JSONObject) { self.json = json }

    public var type: String { json["type"]?.stringValue ?? "" }

    /// The generation tag; nil when absent or not a number.
    public var generation: Double? { json["generation"]?.numberValue }

    public subscript(key: String) -> JSON? { json[key] }

    public func number(_ key: String) -> Double? { json[key]?.numberValue }

    public func string(_ key: String) -> String? { json[key]?.stringValue }

    public func boolean(_ key: String) -> Bool? { json[key]?.boolValue }

    /// The same event tagged with `generation` (replacing any tag).
    public func withGeneration(_ generation: Int) -> EngineEvent {
        var j = json
        j["generation"] = .int(generation)
        return EngineEvent(j)
    }

    public var description: String { "EngineEvent(\(JSON.object(json)))" }

    private static func build(_ type: String, _ generation: Int?, _ members: [(String, JSON?)]) -> EngineEvent {
        var m = JSONObject()
        m["type"] = .string(type)
        for (k, v) in members { if let v { m[k] = v } }
        if let generation { m["generation"] = .int(generation) }
        return EngineEvent(m)
    }

    private static func num(_ v: Double?) -> JSON? { v.map { JSON.num($0) } }
    private static func str(_ v: String?) -> JSON? { v.map { JSON.string($0) } }
    private static func bool(_ v: Bool?) -> JSON? { v.map { JSON.bool($0) } }

    /// `manifestloaded {url, format, isLive, durationSec, variants, audio, text, protection, timing}`.
    public static func manifestLoaded(
        isLive: Bool, durationSec: Double?, url: String? = nil, format: String? = nil, variants: [EngineVideoTrack]? = nil,
        audio: [EngineAudioTrack]? = nil, text: [EngineTextTrack]? = nil, protection: [JSONObject]? = nil, requestMs: Double? = nil,
        parseMs: Double? = nil, generation: Int? = nil
    ) -> EngineEvent {
        var timing: JSON?
        if requestMs != nil || parseMs != nil {
            var t = JSONObject()
            if let requestMs { t["requestMs"] = .num(requestMs) }
            if let parseMs { t["parseMs"] = .num(parseMs) }
            timing = .object(t)
        }
        return build("manifestloaded", generation, [
            ("url", str(url)), ("format", str(format)), ("isLive", .bool(isLive)),
            ("durationSec", durationSec.flatMap { $0.isFinite ? JSON.num($0) : nil } ?? .null),
            ("variants", variants.map { .array($0.map { .object($0.toJSON()) }) }),
            ("audio", audio.map { .array($0.map { .object($0.toJSON()) }) }),
            ("text", text.map { .array($0.map { .object($0.toJSON()) }) }),
            ("protection", protection.map { .array($0.map { .object($0) }) }),
            ("timing", timing),
        ])
    }

    /// `tracks {video, audio, text}`: lists that are nil are absent (kept by the player).
    public static func tracks(video: [EngineVideoTrack]?, audio: [EngineAudioTrack]?, text: [EngineTextTrack]?, generation: Int? = nil) -> EngineEvent {
        build("tracks", generation, [
            ("video", video.map { .array($0.map { .object($0.toJSON()) }) }),
            ("audio", audio.map { .array($0.map { .object($0.toJSON()) }) }),
            ("text", text.map { .array($0.map { .object($0.toJSON()) }) }),
        ])
    }

    /// `variantchange {from, to, reason: abr | manual | constraint | drm | startup}`.
    public static func variantChange(from: EngineVideoTrack?, to: EngineVideoTrack, reason: String, generation: Int? = nil) -> EngineEvent {
        build("variantchange", generation, [("from", from.map { .object($0.toJSON()) } ?? .null), ("to", .object(to.toJSON())), ("reason", .string(reason))])
    }

    public static func firstFrame(monoTs: Double? = nil, generation: Int? = nil) -> EngineEvent { build("firstframe", generation, [("monoTs", num(monoTs))]) }
    public static func playing(generation: Int? = nil) -> EngineEvent { build("playing", generation, []) }
    public static func paused(generation: Int? = nil) -> EngineEvent { build("paused", generation, []) }
    public static func waiting(generation: Int? = nil) -> EngineEvent { build("waiting", generation, []) }
    public static func ended(generation: Int? = nil) -> EngineEvent { build("ended", generation, []) }
    public static func rateChange(_ rate: Double?, generation: Int? = nil) -> EngineEvent { build("ratechange", generation, [("rate", num(rate))]) }

    public static func volumeChange(volume: Double?, muted: Bool?, generation: Int? = nil) -> EngineEvent {
        build("volumechange", generation, [("volume", num(volume)), ("muted", bool(muted))])
    }

    public static func seeking(to: Double, generation: Int? = nil) -> EngineEvent { build("seeking", generation, [("to", .num(to))]) }
    public static func seeked(position: Double, generation: Int? = nil) -> EngineEvent { build("seeked", generation, [("position", .num(position))]) }
    public static func timeUpdate(position: Double, generation: Int? = nil) -> EngineEvent { build("timeupdate", generation, [("position", .num(position))]) }

    /// `request {requestType, url, status (0: network error), startTs, ttfbMs, durationMs, bytes, fromCache, cdnHost, cmsd}`.
    public static func request(
        requestType: String, url: String, status: Int, startTs: Double? = nil, ttfbMs: Double? = nil, durationMs: Double? = nil, bytes: Double? = nil,
        fromCache: Bool? = nil, cdnHost: String? = nil, cmsd: JSONObject? = nil, generation: Int? = nil
    ) -> EngineEvent {
        build("request", generation, [
            ("requestType", .string(requestType)), ("url", .string(url)), ("status", .int(status)), ("startTs", num(startTs)), ("ttfbMs", num(ttfbMs)),
            ("durationMs", num(durationMs)), ("bytes", num(bytes)), ("fromCache", bool(fromCache)), ("cdnHost", str(cdnHost)), ("cmsd", cmsd.map { .object($0) }),
        ])
    }

    /// `metadata {source: emsg|eventstream|daterange|id3|scte35|tsprivate|interstitial, scheme, value, id, startTime, endTime, utc, payload}`.
    public static func metadata(
        source: String, scheme: String, startTime: Double, value: String? = nil, id: String? = nil, endTime: Double? = nil, utc: String? = nil,
        payload: JSON? = nil, generation: Int? = nil
    ) -> EngineEvent {
        build("metadata", generation, [
            ("source", .string(source)), ("scheme", .string(scheme)), ("value", str(value)), ("id", str(id)), ("startTime", .num(startTime)),
            ("endTime", num(endTime)), ("utc", str(utc)), ("payload", payload),
        ])
    }

    public static func cues(trackId: String, cues: [JSONObject], generation: Int? = nil) -> EngineEvent {
        build("cues", generation, [("trackId", .string(trackId)), ("cues", .array(cues.map { .object($0) }))])
    }

    /// `drm {kind: challenge | keystatus | expiration | error, …}`.
    public static func drm(
        kind: String, keySystem: String? = nil, challengeBase64: String? = nil, sessionId: String? = nil, kid: String? = nil, status: String? = nil,
        expiration: Double? = nil, generation: Int? = nil
    ) -> EngineEvent {
        build("drm", generation, [
            ("kind", .string(kind)), ("keySystem", str(keySystem)), ("challengeBase64", str(challengeBase64)), ("sessionId", str(sessionId)),
            ("kid", str(kid)), ("status", str(status)), ("expiration", num(expiration)),
        ])
    }

    public static func bandwidth(estimateKbps: Double, generation: Int? = nil) -> EngineEvent { build("bandwidth", generation, [("estimateKbps", .num(estimateKbps))]) }
    public static func latency(latencySec: Double, generation: Int? = nil) -> EngineEvent { build("latency", generation, [("latencySec", .num(latencySec))]) }

    /// `error {code (§S13), platformCode, message, fatal, httpStatus, url, requestType}`.
    public static func error(
        code: Int, fatal: Bool, message: String? = nil, platformCode: String? = nil, httpStatus: Int? = nil, url: String? = nil,
        requestType: String? = nil, generation: Int? = nil
    ) -> EngineEvent {
        build("error", generation, [
            ("code", .int(code)), ("platformCode", str(platformCode)), ("message", str(message)), ("fatal", .bool(fatal)),
            ("httpStatus", httpStatus.map { .int($0) }), ("url", str(url)), ("requestType", str(requestType)),
        ])
    }

    /// The `error` event of an ``EngineError``.
    public static func error(_ e: EngineError, generation: Int? = nil) -> EngineEvent {
        error(code: e.code, fatal: e.fatal, message: e.message, platformCode: e.platformCode, httpStatus: e.httpStatus, url: e.url,
              requestType: e.requestType, generation: generation)
    }
}

/// Listener set plus the generation of the current load. Adapters call ``begin(_:)`` in load() and emit through
/// ``emit(_:)``, which tags events without a generation with the current one (§S3 rule 14).
@MainActor
public final class EngineEventEmitter {
    private var listeners: [(Int, @MainActor (EngineEvent) -> Void)] = []
    private var nextId = 0

    /// Generation of the current load (0 before the first).
    public private(set) var generation = 0

    public nonisolated init() {}

    /// Starts a load: later events carry this generation.
    public func begin(_ generation: Int) { self.generation = generation }

    public func on(_ fn: @escaping @MainActor (EngineEvent) -> Void) -> @MainActor () -> Void {
        let id = nextId
        nextId += 1
        listeners.append((id, fn))
        return { [weak self] in self?.listeners.removeAll { $0.0 == id } }
    }

    /// Emits an event; an event without a numeric `generation` gets the current one.
    public func emit(_ e: EngineEvent) {
        let ev = e.generation == nil ? e.withGeneration(generation) : e
        for (_, fn) in listeners { fn(ev) }
    }

    public func clear() { listeners.removeAll() }
}

/// Failure of an adapter method: the OpenPlayer code is already mapped (§S13.2).
public struct EngineError: Error, Sendable, CustomStringConvertible {
    public let code: Int
    public let message: String
    public let platformCode: String?
    public let httpStatus: Int?
    public let url: String?
    public let requestType: String?
    /// Defaults to true: a failed load() or play() ends the attempt.
    public let fatal: Bool

    public init(_ code: Int, _ message: String, platformCode: String? = nil, httpStatus: Int? = nil, url: String? = nil, requestType: String? = nil, fatal: Bool = true) {
        self.code = code
        self.message = message
        self.platformCode = platformCode
        self.httpStatus = httpStatus
        self.url = url
        self.requestType = requestType
        self.fatal = fatal
    }

    public var description: String { message }
}
