/// Platform error mapping (§S13.2; port of packages/js/core/src/errors/mapping.ts), evaluated as schemas/errors/README.md
/// "Platform mappings" defines for schemas/errors/platform-mappings.json:
///  1. `common` in array order; the first rule whose conditions all hold gives the code;
///  2. otherwise the `rows` of the source in array order; the first row whose platformCode matches (exact, a prefix
///     ending in "*", or "*" alone for any code of the source) and whose conditions all hold;
///  3. otherwise the source's fallbackCode; 4. a null code means no error is raised.
/// Conditions (all must hold; an unknown input never holds): httpStatus, httpStatusRange {min, max}, requestType, fatal,
/// online, codecSupported, reasonHeader (case-insensitive).
/// Severity: the catalogue severity, escalated to fatal for 1002–1004 when requestType is "manifest".
public struct MappingSource: Sendable, Hashable {
    public let id: String
    public let namespaces: [String]
    public let fallbackCode: Int?
    public init(id: String, namespaces: [String], fallbackCode: Int?) {
        self.id = id
        self.namespaces = namespaces
        self.fallbackCode = fallbackCode
    }
}

public struct MappingConditions: Sendable, Hashable {
    public var httpStatus: [Int]?
    public var httpStatusRange: ClosedRangeD?
    public var requestType: [String]?
    public var fatal: Bool?
    public var online: Bool?
    public var codecSupported: Bool?
    public var reasonHeader: String?

    public init(httpStatus: [Int]? = nil, httpStatusRange: ClosedRangeD? = nil, requestType: [String]? = nil, fatal: Bool? = nil, online: Bool? = nil,
                codecSupported: Bool? = nil, reasonHeader: String? = nil) {
        self.httpStatus = httpStatus
        self.httpStatusRange = httpStatusRange
        self.requestType = requestType
        self.fatal = fatal
        self.online = online
        self.codecSupported = codecSupported
        self.reasonHeader = reasonHeader
    }
}

/// {min, max} of a status range (either may be NaN when missing in the document).
public struct ClosedRangeD: Sendable, Hashable {
    public let min: Double
    public let max: Double
    public init(_ min: Double, _ max: Double) {
        self.min = min
        self.max = max
    }
}

public struct MappingRule: Sendable, Hashable {
    public let id: String
    public var source: String?
    public var platformCode: String?
    public var conditions: MappingConditions?
    public var code: Int?
    public var normative: Bool?

    public init(id: String, source: String? = nil, platformCode: String? = nil, conditions: MappingConditions? = nil, code: Int?, normative: Bool? = nil) {
        self.id = id
        self.source = source
        self.platformCode = platformCode
        self.conditions = conditions
        self.code = code
        self.normative = normative
    }
}

public struct MapContext: Sendable {
    public var requestType: String?
    public var fatal: Bool?
    public var online: Bool?
    public var codecSupported: Bool?
    public var reasonHeader: String?

    public init(requestType: String? = nil, fatal: Bool? = nil, online: Bool? = nil, codecSupported: Bool? = nil, reasonHeader: String? = nil) {
        self.requestType = requestType
        self.fatal = fatal
        self.online = online
        self.codecSupported = codecSupported
        self.reasonHeader = reasonHeader
    }
}

public struct MapInput: Sendable {
    public var source: String
    /// Namespaced code, e.g. avfoundation:-11800.
    public var platformCode: String
    public var httpStatus: Int?
    public var context: MapContext?

    public init(source: String, platformCode: String, httpStatus: Int? = nil, context: MapContext? = nil) {
        self.source = source
        self.platformCode = platformCode
        self.httpStatus = httpStatus
        self.context = context
    }
}

public struct MapOutcome: Sendable {
    /// "common" | "row" | "fallback" | "unknown-source" | "namespace-mismatch".
    public let via: String
    public let rule: MappingRule?
    /// nil when the native error is ignored (code null) or could not be mapped.
    public let code: Int?
    public var error: OpenPlayerError?
}

public final class PlatformErrorMapper: Sendable {
    public let sources: [MappingSource]
    public let common: [MappingRule]
    public let rows: [MappingRule]

    public init(_ sources: [MappingSource], _ common: [MappingRule], _ rows: [MappingRule]) {
        self.sources = sources
        self.common = common
        self.rows = rows
    }

    public func sourceIds() -> [String] { sources.map(\.id) }

    private func holds(_ c: MappingConditions?, _ input: MapInput) -> Bool {
        guard let c else { return true }
        let ctx = input.context ?? MapContext()
        if let s = c.httpStatus, input.httpStatus.map({ s.contains($0) }) != true { return false }
        if let r = c.httpStatusRange {
            guard let st = input.httpStatus else { return false }
            // A missing bound (NaN) never rejects, as in the reference (`status < min || status > max`).
            if Double(st) < r.min || Double(st) > r.max { return false }
        }
        if let rt = c.requestType, ctx.requestType.map({ rt.contains($0) }) != true { return false }
        if let f = c.fatal, ctx.fatal != f { return false }
        if let o = c.online, ctx.online != o { return false }
        if let cs = c.codecSupported, ctx.codecSupported != cs { return false }
        if let rh = c.reasonHeader, ctx.reasonHeader?.lowercased() != rh.lowercased() { return false }
        return true
    }

    private func codeMatches(_ pattern: String?, _ platformCode: String, _ source: MappingSource) -> Bool {
        guard let pattern, pattern != "*" else { return source.namespaces.contains { platformCode.hasPrefix($0 + ":") } }
        if pattern.hasSuffix("*") { return platformCode.hasPrefix(String(pattern.dropLast())) }
        return pattern == platformCode
    }

    /// Evaluates the table (steps 1–4).
    public func resolve(_ input: MapInput) -> MapOutcome {
        guard let source = sources.first(where: { $0.id == input.source }) else { return MapOutcome(via: "unknown-source", rule: nil, code: nil) }
        if !source.namespaces.contains(where: { input.platformCode.hasPrefix($0 + ":") }) { return MapOutcome(via: "namespace-mismatch", rule: nil, code: nil) }
        for r in common where holds(r.conditions, input) { return MapOutcome(via: "common", rule: r, code: r.code) }
        for r in rows where r.source == input.source {
            if codeMatches(r.platformCode, input.platformCode, source) && holds(r.conditions, input) { return MapOutcome(via: "row", rule: r, code: r.code) }
        }
        return MapOutcome(via: "fallback", rule: nil, code: source.fallbackCode)
    }

    /// Maps and builds the error object (§S13.1).
    public func map(_ input: MapInput, _ catalogue: ErrorCatalogue, _ runtime: ErrorRuntime? = nil) -> MapOutcome {
        var r = resolve(input)
        guard let code = r.code else { return r }
        let entry = catalogue.get(code)
        var severity = entry.severity
        if (1002...1004).contains(code) && input.context?.requestType == "manifest" { severity = "fatal" }
        let via = r.rule.map { "\(r.via) rule \($0.id)" } ?? r.via
        let extras = ErrorExtras(message: "\(input.platformCode) mapped by \(via) to \(entry.name)", severity: severity, platformCode: input.platformCode, httpStatus: input.httpStatus)
        r.error = OpenPlayerError(entry, extras, runtime)
        return r
    }

    public static func fromDocument(_ doc: JSON?) -> PlatformErrorMapper {
        guard let o = doc?.objectValue else { return PlatformErrorMapper([], [], []) }
        let sources: [MappingSource] = (o["sources"]?.arrayValue ?? []).compactMap { s in
            guard let so = s.objectValue, let id = so["id"]?.stringValue else { return nil }
            return MappingSource(id: id, namespaces: so["namespaces"]?.arrayValue?.compactMap(\.stringValue) ?? [], fallbackCode: so["fallbackCode"]?.numberValue.map(\.toInt))
        }
        func rule(_ r: JSON) -> MappingRule? {
            guard let ro = r.objectValue, let id = ro["id"]?.stringValue else { return nil }
            let codeEl = ro["code"]
            if !(codeEl?.isNull ?? false) && codeEl?.numberValue == nil { return nil }
            let c = ro["conditions"]?.objectValue
            return MappingRule(
                id: id,
                source: ro["source"]?.stringValue,
                platformCode: ro["platformCode"]?.stringValue,
                conditions: c.map { it in
                    MappingConditions(
                        httpStatus: it["httpStatus"]?.arrayValue?.compactMap { $0.numberValue.map(\.toInt) },
                        httpStatusRange: it["httpStatusRange"]?.objectValue.map { rg in ClosedRangeD(rg["min"]?.numberValue ?? .nan, rg["max"]?.numberValue ?? .nan) },
                        requestType: it["requestType"]?.arrayValue?.compactMap(\.stringValue),
                        fatal: it["fatal"]?.boolValue,
                        online: it["online"]?.boolValue,
                        codecSupported: it["codecSupported"]?.boolValue,
                        reasonHeader: it["reasonHeader"]?.stringValue
                    )
                },
                code: codeEl?.numberValue.map(\.toInt),
                normative: ro["normative"]?.boolValue
            )
        }
        return PlatformErrorMapper(sources, (o["common"]?.arrayValue ?? []).compactMap(rule), (o["rows"]?.arrayValue ?? []).compactMap(rule))
    }
}
