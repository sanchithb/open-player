import Foundation

/// A value given to the logger as record data (the Kotlin `Any?`): JSON, primitives, ordered maps, lists, bytes (logged
/// as {size, sha256}) or an error.
public indirect enum LogValue: Sendable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral, ExpressibleByBooleanLiteral,
    ExpressibleByDictionaryLiteral, ExpressibleByArrayLiteral
{
    case null
    case string(String)
    case number(Double)
    case bool(Bool)
    case json(JSON)
    case bytes([UInt8])
    case list([LogValue])
    case map([(String, LogValue)])
    case error(name: String, message: String)

    public init(stringLiteral value: String) { self = .string(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(floatLiteral value: Double) { self = .number(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(dictionaryLiteral elements: (String, LogValue)...) { self = .map(elements) }
    public init(arrayLiteral elements: LogValue...) { self = .list(elements) }

    public static func of(_ s: String?) -> LogValue { s.map { .string($0) } ?? .null }
    public static func of(_ d: Double?) -> LogValue { d.map { .number($0) } ?? .null }
    public static func of(_ i: Int) -> LogValue { .number(Double(i)) }
    public static func of(_ j: JSON?) -> LogValue { j.map { .json($0) } ?? .null }
    public static func of(_ o: JSONObject) -> LogValue { .json(.object(o)) }
    public static func strings(_ l: [String]) -> LogValue { .list(l.map { .string($0) }) }
    public static func of(_ e: Error) -> LogValue { .error(name: String(describing: type(of: e)), message: errorMessage(e)) }
}

/// Logger (§S11; port of packages/js/core/src/player/logger.ts): structured records in a ring buffer, mirrored to the
/// platform console when logging.console is on, with redaction by logging.redact.
///
/// Rules (as in the TS module):
///  - A record is kept when its level is at or above the current threshold (logging.level, or the level set with
///    diagnostics.setLogLevel()); the same threshold applies to the console.
///  - The ring buffer keeps at most logging.ringBufferSize records and at most 512 KiB (UTF-16 length of the JSON form as
///    the size estimate); the oldest records are dropped first.
///  - Redaction: an object member whose name contains one of the logging.redact strings (case-insensitive) is replaced by
///    "[redacted]"; in every string (msg included) the values of URL query parameters and of `name=value` pairs whose
///    name contains one of them are replaced by "[redacted]". Binary values (DRM challenges and licenses) are logged as
///    {size, sha256}.
///  - `seq` is per process: every player shares the counter (schemas/diagnostics/log-record.schema.json).
@MainActor
public final class Logger {
    public static let defaultRedact = ["authorization", "cookie", "token", "hdnts", "spc", "ckc", "challenge", "pin", "x-dt-custom-data", "x-axdrm-message", "customdata"]
    public static let ringBufferMaxBytes = 512 * 1024
    public static let redacted = "[redacted]"
    private static var seq = 0

    /// Next per-process sequence number (§S11 seq).
    public static func nextLogSeq() -> Int {
        seq += 1
        return seq
    }

    private let clock: Clock
    private let sink: LogSink
    private let onRecord: (@MainActor (LogRecord) -> Void)?
    private let playerId: @MainActor () -> String?
    private let sessionId: @MainActor () -> String?
    private var level = "warn"
    private var configuredLevel = "warn"
    private var levelOverridden = false
    private var console = false
    private var capacity = 2000
    private var patterns: [String] = Logger.defaultRedact
    private var buffer: [(LogRecord, Int)] = []
    private var bufferStart = 0
    private var bytes = 0

    public init(clock: Clock, sink: LogSink, onRecord: (@MainActor (LogRecord) -> Void)? = nil, playerId: @escaping @MainActor () -> String? = { nil },
                sessionId: @escaping @MainActor () -> String? = { nil }) {
        self.clock = clock
        self.sink = sink
        self.onRecord = onRecord
        self.playerId = playerId
        self.sessionId = sessionId
    }

    /// Applies the logging section (§S4.6 hot).
    public func configure(_ section: JSONObject) {
        if let l = section["level"]?.stringValue, LogLevels.isLevel(l) { configuredLevel = l }
        if !levelOverridden { level = configuredLevel }
        console = section["console"]?.boolValue == true
        if let n = section["ringBufferSize"]?.numberValue, n > 0 { capacity = n.rounded(.down).toInt }
        if let arr = section["redact"]?.arrayValue { patterns = arr.compactMap(\.stringValue) }
        trim()
    }

    /// diagnostics.setLogLevel(): overrides logging.level until the player is destroyed.
    public func setLevel(_ l: String) {
        level = l
        levelOverridden = true
    }

    public func getLevel() -> String { level }

    public var redactPatterns: [String] { patterns }

    public func enabled(_ level: String) -> Bool { LogLevels.index(level) >= LogLevels.index(self.level) }

    public func redactUrl(_ url: String) -> String { Self.redactText(url, patterns) }

    /// Logs a record; `data` may be JSON, a map, bytes or any value (redacted as described).
    @discardableResult
    public func log(_ level: String, _ cat: String, _ msg: String, _ data: LogValue? = nil) -> LogRecord? {
        if !enabled(level) { return nil }
        let d: JSON = data.map { Self.redactValue($0, patterns) } ?? .object(JSONObject())
        let rec = LogRecord(
            ts: Time.isoMs(clock.wallNow()),
            monoMs: max(0, clock.now().rounded(.down)),
            level: level,
            cat: cat,
            msg: Self.redactText(msg.isEmpty ? "(empty)" : msg, patterns),
            data: d.objectValue ?? ["value": d],
            sessionId: sessionId(),
            seq: Self.nextLogSeq(),
            playerId: playerId().flatMap { $0.isEmpty ? nil : $0 }
        )
        let size = JSON.object(rec.toJSON()).stringify().utf16.count
        buffer.append((rec, size))
        bytes += size
        trim()
        if console { sink.write(rec) }
        onRecord?(rec)
        return rec
    }

    /// Log with JSON object data.
    @discardableResult
    public func log(_ level: String, _ cat: String, _ msg: String, json: JSONObject?) -> LogRecord? {
        log(level, cat, msg, json.map { .json(.object($0)) })
    }

    private var count: Int { buffer.count - bufferStart }

    private func trim() {
        while count > 0 && (count > capacity || bytes > Self.ringBufferMaxBytes) {
            bytes -= buffer[bufferStart].1
            bufferStart += 1
        }
        if bufferStart > 1024 && bufferStart * 2 > buffer.count {
            buffer.removeFirst(bufferStart)
            bufferStart = 0
        }
    }

    /// The newest `n` records (all when nil), oldest first.
    public func records(_ n: Double? = nil) -> [LogRecord] {
        let all = buffer[bufferStart...].map(\.0)
        guard let n, n.isFinite else { return all }
        let k = max(0, n.rounded(.down).toInt)
        return k == 0 ? [] : Array(all.suffix(k))
    }

    private static func matches(_ name: String, _ patterns: [String]) -> Bool {
        let n = name.lowercased()
        return patterns.contains { !$0.isEmpty && n.contains($0.lowercased()) }
    }

    private static let pair = try! JSRegex("([?&;#\\s,]|^)([^=&?#;\\s,\"'<>]+)=([^&?#;\\s,\"'<>]*)")

    /// Redacts the values of `name=value` pairs (URL query parameters, cookies, form bodies) whose name matches.
    public static func redactText(_ text: String, _ patterns: [String]) -> String {
        if patterns.isEmpty || !text.contains("=") { return text }
        return pair.replace(text) { g in
            let pre = g[1] ?? ""
            let name = g[2] ?? ""
            return matches(name, patterns) ? "\(pre)\(name)=\(redacted)" : (g[0] ?? "")
        }
    }

    /// Deep redaction of a log data value.
    public static func redactValue(_ v: LogValue, _ patterns: [String], _ depth: Int = 0) -> JSON {
        if depth > 12 { return "[depth]" }
        switch v {
        case .null: return .null
        case .string(let s): return .string(redactText(s, patterns))
        case .number(let d): return .num(d)
        case .bool(let b): return .bool(b)
        case .bytes(let b): return ["size": .int(b.count), "sha256": .string(Encoding.hex(Digest.sha256(b)))]
        case .list(let l): return .array(l.map { redactValue($0, patterns, depth + 1) })
        case .error(let name, let message): return ["name": .string(name), "message": .string(redactText(message, patterns))]
        case .map(let pairs):
            var out = JSONObject()
            for (k, x) in pairs { out[k] = matches(k, patterns) ? .string(redacted) : redactValue(x, patterns, depth + 1) }
            return .object(out)
        case .json(let j): return redactJSON(j, patterns, depth)
        }
    }

    private static func redactJSON(_ j: JSON, _ patterns: [String], _ depth: Int) -> JSON {
        if depth > 12 { return "[depth]" }
        switch j {
        case .string(let s): return .string(redactText(s, patterns))
        case .array(let a): return .array(a.map { redactJSON($0, patterns, depth + 1) })
        case .object(let o):
            var out = JSONObject()
            for (k, x) in o { out[k] = matches(k, patterns) ? .string(redacted) : redactJSON(x, patterns, depth + 1) }
            return .object(out)
        default: return j
        }
    }
}
