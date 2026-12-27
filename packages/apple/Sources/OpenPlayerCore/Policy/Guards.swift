/// Guard language interpreter (§S18.0 "Guard language", Appendix C5; port of packages/js/core/src/policy/guards.ts).
///
/// Expressions are JSON: literals; {"ptr": p} reads the target document (missing → undefined, here nil); {"exists": p};
/// arithmetic add, sub, mul, min, max; comparisons eq, ne (deep JSON equality) and lt, lte, gt, gte (numbers only);
/// logic and, or, not; sets in, contains, subset; count. Any operand that is undefined or of the wrong type makes a
/// comparison false, so a guard over a missing or mistyped value fails closed. Exact rules: an operator object has
/// exactly one member; arithmetic yields undefined on a non-number operand (sub is a left fold, at least one operand);
/// and/or/not accept only booleans (a non-boolean makes the result false); a rule passes only when it evaluates to true;
/// an evaluation error fails the guard.
public struct GuardEvaluationError: Error, CustomStringConvertible {
    public let description: String
}

public struct Guard: Sendable {
    public let id: String
    public let target: String
    public let rule: JSON?
    public let whenExpr: JSON?
    public let platforms: [String]?
    public let message: String?

    public static func fromJSON(_ o: JSONObject) -> Guard? {
        guard let id = o["id"]?.stringValue, let target = o["target"]?.stringValue else { return nil }
        return Guard(id: id, target: target, rule: o["rule"], whenExpr: o["when"], platforms: o["platforms"]?.arrayValue?.compactMap(\.stringValue),
                     message: o["message"]?.stringValue)
    }
}

/// A compliance profile as far as the config and policy modules need it (§S18.0).
public struct ComplianceProfile: Sendable {
    public let id: String
    public let version: String?
    public let platforms: [String]?
    public let preset: JSONObject?
    public let locks: [String]
    public let guards: [Guard]
    public let raw: JSONObject?

    public static func fromJSON(_ o: JSONObject) -> ComplianceProfile? {
        guard let id = o["id"]?.stringValue else { return nil }
        return ComplianceProfile(
            id: id, version: o["version"]?.stringValue, platforms: o["platforms"]?.arrayValue?.compactMap(\.stringValue), preset: o["preset"]?.objectValue,
            locks: o["locks"]?.arrayValue?.compactMap(\.stringValue) ?? [],
            guards: o["guards"]?.arrayValue?.compactMap { $0.objectValue.flatMap(Guard.fromJSON) } ?? [], raw: o
        )
    }
}

public struct GuardResult: Sendable {
    public let guardId: String
    public let profileId: String
    public let target: String
    /// false when the guard does not apply (platforms or when).
    public let applies: Bool
    public let passed: Bool
    public let message: String
    public var error: String?
}

public enum Guards {
    private static let operators: Set<String> = [
        "ptr", "exists", "add", "sub", "mul", "min", "max", "eq", "ne", "lt", "lte", "gt", "gte", "and", "or", "not", "in", "contains", "subset", "count",
    ]

    private static func num(_ v: JSON?) -> Double? { v?.numberValue.flatMap { $0.isFinite ? $0 : nil } }

    /// Evaluates an expression against a target document; nil is "undefined".
    public static func evaluate(_ expr: JSON?, _ doc: JSON?) throws -> JSON? {
        guard let expr else { throw GuardEvaluationError(description: "unsupported expression") }
        switch expr {
        case .null, .bool, .number, .string: return expr
        case .array(let a): return .array(try a.map { try evaluate($0, doc) ?? .null })
        case .object(let o):
            let keys = o.keys
            guard keys.count == 1, operators.contains(keys[0]) else { throw GuardEvaluationError(description: "unknown operator object {\(keys.joined(separator: ","))}") }
            let op = keys[0]
            let arg = o[op]
            func list() throws -> [JSON?] {
                guard let a = arg?.arrayValue else { throw GuardEvaluationError(description: "operator \(op) needs an array operand") }
                return try a.map { try evaluate($0, doc) }
            }
            func pair(_ v: [JSON?]) throws -> (JSON?, JSON?) {
                guard v.count == 2 else { throw GuardEvaluationError(description: "\(op) needs exactly two operands") }
                return (v[0], v[1])
            }
            switch op {
            case "ptr":
                guard let p = arg?.stringValue else { throw GuardEvaluationError(description: "ptr needs a JSON Pointer string") }
                return Pointer.get(doc, p)
            case "exists":
                guard let p = arg?.stringValue else { throw GuardEvaluationError(description: "exists needs a JSON Pointer string") }
                return .bool(Pointer.get(doc, p) != nil)
            case "add", "sub", "mul", "min", "max":
                let v = try list()
                let nums = v.map(num)
                if v.isEmpty || nums.contains(where: { $0 == nil }) { return nil }
                let n = nums.map { $0! }
                switch op {
                case "add": return .num(n.reduce(0, +))
                case "mul": return .num(n.reduce(1, *))
                case "sub": return .num(n.dropFirst().reduce(n[0], -))
                case "min": return .num(n.min()!)
                default: return .num(n.max()!)
                }
            case "eq", "ne":
                let (a, b) = try pair(list())
                guard let a, let b else { return .bool(false) }
                return .bool(op == "eq" ? a == b : a != b)
            case "lt", "lte", "gt", "gte":
                let (a, b) = try pair(list())
                guard let x = num(a), let y = num(b) else { return .bool(false) }
                switch op {
                case "lt": return .bool(x < y)
                case "lte": return .bool(x <= y)
                case "gt": return .bool(x > y)
                default: return .bool(x >= y)
                }
            case "and", "or":
                guard let a = arg?.arrayValue else { throw GuardEvaluationError(description: "\(op) needs an array operand") }
                for x in a {
                    guard let v = try evaluate(x, doc)?.boolValue else { return .bool(false) }
                    if op == "and" && !v { return .bool(false) }
                    if op == "or" && v { return .bool(true) }
                }
                return .bool(op == "and")
            case "not":
                let operand: JSON? = (arg?.arrayValue?.count == 1) ? arg!.arrayValue![0] : arg
                guard let v = try evaluate(operand, doc)?.boolValue else { return .bool(false) }
                return .bool(!v)
            case "in":
                let (value, arr) = try pair(list())
                guard let value, let a = arr?.arrayValue else { return .bool(false) }
                return .bool(a.contains { $0 == value })
            case "contains":
                let (arr, value) = try pair(list())
                guard let value, let a = arr?.arrayValue else { return .bool(false) }
                return .bool(a.contains { $0 == value })
            case "subset":
                let (a, b) = try pair(list())
                guard let x = a?.arrayValue, let y = b?.arrayValue else { return .bool(false) }
                return .bool(x.allSatisfy { e in y.contains { $0 == e } })
            case "count":
                let v = try list()
                guard v.count == 1 else { throw GuardEvaluationError(description: "count needs exactly one operand") }
                if let a = v[0]?.arrayValue { return .int(a.count) }
                return nil
            default:
                throw GuardEvaluationError(description: "unknown operator \(op)")
            }
        }
    }

    /// Evaluates one guard; a guard that does not apply passes.
    public static func evaluateGuard(_ g: Guard, _ profileId: String, _ doc: JSON?, _ platform: String) -> GuardResult {
        let message = g.message ?? g.id
        if let ps = g.platforms, !ps.isEmpty, !ps.contains(platform) {
            return GuardResult(guardId: g.id, profileId: profileId, target: g.target, applies: false, passed: true, message: message)
        }
        do {
            if let w = g.whenExpr, try evaluate(w, doc)?.boolValue != true {
                return GuardResult(guardId: g.id, profileId: profileId, target: g.target, applies: false, passed: true, message: message)
            }
            return GuardResult(guardId: g.id, profileId: profileId, target: g.target, applies: true, passed: try evaluate(g.rule, doc)?.boolValue == true, message: message)
        } catch {
            return GuardResult(guardId: g.id, profileId: profileId, target: g.target, applies: true, passed: false, message: message, error: errorMessage(error))
        }
    }

    /// Every guard of `target` of every profile, in profile order then guard order.
    public static func evaluateProfiles(_ profiles: [ComplianceProfile], _ target: String, _ doc: JSON?, _ platform: String) -> [GuardResult] {
        var out: [GuardResult] = []
        for p in profiles { for g in p.guards where g.target == target { out.append(evaluateGuard(g, p.id, doc, platform)) } }
        return out
    }
}
