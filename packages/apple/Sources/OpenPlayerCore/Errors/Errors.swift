import OpenPlayerSchema

/// Error objects and the catalogue (§S13.1, §S13.3, §S13.5; port of packages/js/core/src/errors/error.ts and the Kotlin
/// `Errors.kt`). The full catalogue is schemas/errors/catalogue.json (``ErrorCatalogue/fromDocument(_:)``); a built-in
/// table covers the codes the core raises itself. The JSON form is exactly the closed OpenPlayerErrorObject
/// (schemas/errors/error-object.schema.json; ``OpenPlayerError/errorObject`` gives it as the generated type).
public struct CatalogueEntry: Sendable {
    public let code: Int
    public let name: String
    public let category: String
    /// Primary severity.
    public let severity: String
    public let severities: [String]?
    public let retryable: Bool?
    public let autoRetry: Bool?
    public let userMessageKey: String?

    public init(_ code: Int, _ name: String, _ category: String, _ severity: String, _ severities: [String]? = nil, _ retryable: Bool? = nil,
                autoRetry: Bool? = nil, userMessageKey: String? = nil) {
        self.code = code
        self.name = name
        self.category = category
        self.severity = severity
        self.severities = severities
        self.retryable = retryable
        self.autoRetry = autoRetry
        self.userMessageKey = userMessageKey
    }
}

public enum ErrorCodes {
    /// Codes that playback.autoRetry retries (§S13.4).
    public static let autoRetryCodes = [1001, 1002, 1003, 1007, 2004, 3005, 4003, 4021]

    /// End-user message key of a code (§S13.5).
    public static func userMessageKey(for code: Int) -> String {
        switch code {
        case 1001: return "error.offline"
        case 1002, 1003, 1004, 1007, 2004, 3005, 4003, 4021: return "error.network"
        case 1008: return "error.region"
        case 2002, 2003, 3002, 4001, 9001: return "error.unsupported"
        case 4010: return "error.output"
        case 4020: return "error.concurrency"
        case 4030: return "error.entitlement"
        case 4000...4999: return "error.drm"
        case 7012: return "error.blocked"
        default: return "error.generic"
        }
    }

    /// Category by range (schemas/errors/README.md).
    public static func category(for code: Int) -> String {
        if code < 2000 { return "network" }
        if code < 3000 { return "manifest" }
        if code < 4000 { return "media" }
        if code < 5000 { return "drm" }
        if code < 6000 { return "ads" }
        if code < 6100 { return "overlay" }
        if code < 7000 { return "command" }
        if code <= 7007 { return "config" }
        if code == 7008 { return "platform" }
        if code < 8000 { return "security" }
        if code < 8004 { return "analytics" }
        if code < 9000 { return "storage" }
        return "platform"
    }

    static let categories: Set<String> = ["network", "manifest", "media", "drm", "ads", "overlay", "command", "config", "security", "analytics", "storage", "platform"]
    static let severities: Set<String> = ["fatal", "recoverable", "warning"]

    /// Codes raised by the core modules (§S13.3), used when catalogue.json is not available.
    static let builtin: [CatalogueEntry] = [
        CatalogueEntry(1002, "HTTP_ERROR", "network", "recoverable", ["recoverable", "fatal"], true),
        CatalogueEntry(1003, "REQUEST_TIMEOUT", "network", "recoverable", ["recoverable", "fatal"], true),
        CatalogueEntry(2009, "SOURCE_NOT_FOUND", "manifest", "fatal", nil, false),
        CatalogueEntry(3003, "MEDIA_PIPELINE_ERROR", "media", "recoverable", ["recoverable", "fatal"], true),
        CatalogueEntry(3005, "STALL_UNRECOVERABLE", "media", "fatal", nil, true),
        CatalogueEntry(6004, "OVERLAY_INVALID", "overlay", "warning", nil, false),
        CatalogueEntry(6006, "OVERLAY_FINGERPRINT_TOO_SHORT", "overlay", "warning", nil, false),
        CatalogueEntry(6008, "OVERLAY_LAYOUT_FALLBACK", "overlay", "warning", nil, false),
        CatalogueEntry(7001, "CONFIG_INVALID", "config", "fatal", ["fatal", "recoverable"], false),
        CatalogueEntry(7003, "CONFIG_FETCH_FAILED", "config", "recoverable", ["recoverable", "fatal"], true),
        CatalogueEntry(7004, "CONFIG_MACRO_UNRESOLVED", "config", "warning", ["warning", "fatal"], false),
        CatalogueEntry(7005, "CONFIG_VERSION_UNSUPPORTED", "config", "recoverable", ["recoverable", "fatal"], false),
        CatalogueEntry(7006, "CONFIG_KEY_LOCKED", "config", "warning", nil, false),
        CatalogueEntry(7009, "TOKEN_PROVIDER_FAILED", "security", "fatal", ["fatal", "warning"], true),
        CatalogueEntry(9003, "CAPABILITY_MISSING", "platform", "warning", nil, false),
        CatalogueEntry(9004, "OVERLAY_SCOPE_DOWNGRADED", "platform", "warning", nil, false),
        CatalogueEntry(9005, "AUTOPLAY_BLOCKED", "platform", "recoverable", nil, true),
        CatalogueEntry(9009, "OPERATION_ABORTED", "platform", "warning", nil, false),
        CatalogueEntry(9010, "INVALID_STATE", "platform", "warning", nil, false),
    ]
}

public final class ErrorCatalogue: Sendable {
    private let byCode: [Int: CatalogueEntry]
    public let complete: Bool

    public init(_ entries: [CatalogueEntry] = [], complete: Bool = false) {
        var m: [Int: CatalogueEntry] = [:]
        for e in ErrorCodes.builtin { m[e.code] = e }
        for e in entries { m[e.code] = e }
        byCode = m
        self.complete = complete
    }

    public func get(_ code: Int) -> CatalogueEntry {
        byCode[code] ?? CatalogueEntry(code, "UNKNOWN_\(code)", ErrorCodes.category(for: code), "warning")
    }

    public func has(_ code: Int) -> Bool { byCode[code] != nil }

    /// Reads schemas/errors/catalogue.json ({ errors: [...] }); unknown members are ignored.
    public static func fromDocument(_ doc: JSON?) -> ErrorCatalogue {
        let list = doc?["errors"]?.arrayValue ?? doc?.arrayValue ?? []
        var entries: [CatalogueEntry] = []
        for r in list {
            guard let o = r.objectValue, let codeD = o["code"]?.numberValue, let name = o["name"]?.stringValue else { continue }
            let code = codeD.toInt
            let severity = o["severity"]?.stringValue.flatMap { ErrorCodes.severities.contains($0) ? $0 : nil } ?? "warning"
            entries.append(CatalogueEntry(
                code, name,
                o["category"]?.stringValue.flatMap { ErrorCodes.categories.contains($0) ? $0 : nil } ?? ErrorCodes.category(for: code),
                severity,
                o["severities"]?.arrayValue?.compactMap { $0.stringValue.flatMap { ErrorCodes.severities.contains($0) ? $0 : nil } },
                o["retryable"]?.boolValue,
                autoRetry: o["autoRetry"]?.boolValue,
                userMessageKey: o["userMessageKey"]?.stringValue
            ))
        }
        return ErrorCatalogue(entries, complete: !entries.isEmpty)
    }
}

/// Runtime facts every error object carries (§S13.1), supplied by the player when an error is raised.
public struct ErrorRuntime: Sendable {
    /// Device wall-clock time as ISO-8601 with milliseconds.
    public var ts: String?
    public var sessionId: String?
    /// First 4 base32 characters of SHA-256(lower-case session ID), or of the player ID without a session.
    public var supportSuffix: String?
    public var position: Double?

    public init(ts: String? = nil, sessionId: String? = nil, supportSuffix: String? = nil, position: Double? = nil) {
        self.ts = ts
        self.sessionId = sessionId
        self.supportSuffix = supportSuffix
        self.position = position
    }
}

/// Optional members of one error occurrence. `position` is taken from the runtime unless `positionGiven` is true
/// (then `position`, possibly nil, is used as is), mirroring `extras.position !== undefined` in TypeScript.
public struct ErrorExtras: Sendable {
    public var message: String?
    public var severity: String?
    public var platformCode: String?
    public var httpStatus: Int?
    public var url: String?
    public var vastCode: Int?
    public var keySystem: String?
    public var retryable: Bool?
    public var attempts: Int?
    public var position: Double?
    public var positionGiven = false
    /// Machine-readable reason (guard id, locked pointer …); kept on the object, not in its JSON form.
    public var reason: String?
    public var cause: OpenPlayerError?
    public var causeMessage: String?

    public init(message: String? = nil, severity: String? = nil, platformCode: String? = nil, httpStatus: Int? = nil, url: String? = nil,
                vastCode: Int? = nil, keySystem: String? = nil, retryable: Bool? = nil, attempts: Int? = nil, reason: String? = nil,
                cause: OpenPlayerError? = nil, causeMessage: String? = nil) {
        self.message = message
        self.severity = severity
        self.platformCode = platformCode
        self.httpStatus = httpStatus
        self.url = url
        self.vastCode = vastCode
        self.keySystem = keySystem
        self.retryable = retryable
        self.attempts = attempts
        self.reason = reason
        self.cause = cause
        self.causeMessage = causeMessage
    }

    /// A copy with an explicit position (the TypeScript `{ ...extras, position }`).
    public func at(_ position: Double?) -> ErrorExtras {
        var c = self
        c.position = position
        c.positionGiven = true
        return c
    }
}

/// The OpenPlayerError of §S13.1 (Swift mapping §S2.3: `struct OpenPlayerError: Error`). `name` is the catalogue name
/// (e.g. CONFIG_KEY_LOCKED).
public struct OpenPlayerError: Error, Sendable, CustomStringConvertible {
    public let code: Int
    public let name: String
    public let category: String
    public let severity: String
    public let message: String
    public let platformCode: String?
    public let httpStatus: Int?
    public let url: String?
    public let vastCode: Int?
    public let keySystem: String?
    public let retryable: Bool
    public let attempts: Int
    public let sessionId: String?
    public let position: Double?
    public let ts: String
    public let supportCode: String
    public let userMessageKey: String
    public let reason: String?
    private let causeBox: [OpenPlayerError]
    public let causeMessage: String?

    public var causeError: OpenPlayerError? { causeBox.first }

    public init(_ entry: CatalogueEntry, _ extras: ErrorExtras = ErrorExtras(), _ runtime: ErrorRuntime? = nil) {
        code = entry.code
        name = entry.name
        category = entry.category
        severity = extras.severity ?? entry.severity
        message = (extras.message?.isEmpty == false) ? extras.message! : entry.name
        platformCode = extras.platformCode
        httpStatus = extras.httpStatus
        url = extras.url
        vastCode = extras.vastCode
        keySystem = extras.keySystem
        retryable = extras.retryable ?? entry.retryable ?? ErrorCodes.autoRetryCodes.contains(entry.code)
        attempts = extras.attempts ?? 0
        sessionId = runtime?.sessionId
        position = extras.positionGiven ? extras.position : runtime?.position
        ts = runtime?.ts ?? "1970-01-01T00:00:00.000Z"
        let padded = String(repeating: "0", count: max(0, 4 - String(entry.code).count)) + String(entry.code)
        let suffix = runtime?.supportSuffix.flatMap { $0.isEmpty ? nil : "-" + $0 } ?? ""
        supportCode = "OP-" + padded + suffix
        userMessageKey = entry.userMessageKey ?? ErrorCodes.userMessageKey(for: entry.code)
        reason = extras.reason
        causeBox = extras.cause.map { [$0] } ?? []
        causeMessage = extras.causeMessage
    }

    /// JSON form: exactly the members of OpenPlayerErrorObject.
    public func toJSON() -> JSONObject {
        var o = JSONObject()
        o["code"] = .int(code)
        o["name"] = .string(name)
        o["category"] = .string(category)
        o["severity"] = .string(severity)
        o["message"] = .string(message)
        if let platformCode { o["platformCode"] = .string(platformCode) }
        if let httpStatus { o["httpStatus"] = .int(httpStatus) }
        if let url { o["url"] = .string(url) }
        if let vastCode { o["vastCode"] = .int(vastCode) }
        if let keySystem { o["keySystem"] = .string(keySystem) }
        o["retryable"] = .bool(retryable)
        o["attempts"] = .int(attempts)
        o["sessionId"] = .str(sessionId)
        o["position"] = position.map { JSON.num($0) } ?? .null
        o["ts"] = .string(ts)
        o["supportCode"] = .string(supportCode)
        o["userMessageKey"] = .string(userMessageKey)
        if let c = causeError {
            o["cause"] = .object(c.toJSON())
        } else if let causeMessage {
            o["cause"] = ["message": .string(causeMessage)]
        }
        return o
    }

    /// The error object as the type generated from schemas/errors/error-object.schema.json.
    public var errorObject: OpenPlayerErrorObject? { try? JSON.object(toJSON()).decode(OpenPlayerErrorObject.self) }

    public var description: String { "OpenPlayerError(\(code) \(name): \(message))" }

    /// Support-code suffix of an id (session or player): first 4 base32 characters of sha256(lower-case id).
    public static func supportSuffix(_ id: String) -> String { Digest.supportSuffix(id) }
}

/// Factory bound to a catalogue and to the player's runtime facts.
public func errorFactory(_ catalogue: ErrorCatalogue, _ runtime: @escaping () -> ErrorRuntime? = { nil }) -> (Int, ErrorExtras) -> OpenPlayerError {
    { code, extras in OpenPlayerError(catalogue.get(code), extras, runtime()) }
}
