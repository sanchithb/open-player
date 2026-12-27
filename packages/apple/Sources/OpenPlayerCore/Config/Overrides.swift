/// Facts about the device and app that override conditions are evaluated against (§S4.4).
public struct DeviceFacts: Sendable {
    public var deviceId: String
    public var platform: String
    public var family: String
    public var formFactor: String
    public var deviceClass: String?
    public var osVersion: String?
    public var model: String?
    public var manufacturer: String?
    /// ISO 3166-1 alpha-2, from HostContext.geo.country.
    public var country: String?
    /// ISO 3166-2, from HostContext.geo.region.
    public var region: String?

    public init(deviceId: String, platform: String, family: String, formFactor: String, deviceClass: String? = nil, osVersion: String? = nil,
                model: String? = nil, manufacturer: String? = nil, country: String? = nil, region: String? = nil) {
        self.deviceId = deviceId
        self.platform = platform
        self.family = family
        self.formFactor = formFactor
        self.deviceClass = deviceClass
        self.osVersion = osVersion
        self.model = model
        self.manufacturer = manufacturer
        self.country = country
        self.region = region
    }
}

public struct OverrideEvaluation: Sendable {
    public let id: String
    public let matched: Bool
    public let failed: [String]
}

/// Device overrides and experiments (§S4.4, Appendix C3; port of packages/js/core/src/config/overrides.ts).
///
/// Condition fields of `when` are AND-ed; inside one field, list entries are OR-ed. Version fields (osVersion,
/// appVersion) take an object of operators lt/lte/gt/gte/eq that must all hold (a list of such objects is OR-ed).
/// Pattern fields (model, manufacturer) take {regex} (ECMAScript syntax, unanchored search) or a list of exact strings.
/// percent uses the stable bucket of deviceId + ":" + override.id. experiment ("name:variant" or a list) matches the
/// device's experiment assignments. A condition on a fact the device does not know is false, and an unknown condition
/// field never matches.
public enum Overrides {
    /// Experiment assignment (§S4.4, ConfigExperiment): bucket b = sha256(unitId + ":" + name) mod 100, unitId = device ID,
    /// or the session ID when unit is "session". Variants are taken in §S1 member order of their names (JCS order:
    /// UTF-16 code units) with cumulative weights; the first whose cumulative weight exceeds b is assigned. A
    /// session-unit experiment has no assignment while no session exists.
    public static func assignExperiments(_ experiments: JSONObject?, _ deviceId: String, _ sessionId: String?) -> [String: String] {
        var out: [String: String] = [:]
        guard let experiments else { return out }
        for name in experiments.keys.sorted(by: jcsLess) {
            guard let def = experiments[name]?.objectValue, let variants = def["variants"]?.objectValue else { continue }
            let unitId = def["unit"]?.stringValue == "session" ? sessionId : deviceId
            guard let unitId, !unitId.isEmpty else { continue }
            let b = Double(Digest.bucketOf(unitId + ":" + name))
            var acc = 0.0
            for variant in variants.keys.sorted(by: jcsLess) {
                guard let w = variants[variant]?.numberValue else { continue }
                acc += w
                if b < acc {
                    out[name] = variant
                    break
                }
            }
        }
        return out
    }

    private static func asList(_ v: JSON) -> [JSON] { v.arrayValue ?? [v] }

    private static func versionCond(_ c: JSON) -> [String: String]? {
        guard let o = c.objectValue else { return nil }
        var m: [String: String] = [:]
        for op in Versions.operators { if let s = o[op]?.stringValue { m[op] = s } }
        return m
    }

    private static func matchVersion(_ actual: String?, _ cond: JSON) -> Bool {
        guard let actual else { return false }
        return asList(cond).contains { c in versionCond(c).map { Versions.matches(actual, $0) } ?? false }
    }

    private static func matchPattern(_ actual: String?, _ cond: JSON) -> Bool {
        guard let actual else { return false }
        return asList(cond).contains { c in
            if let s = c.stringValue { return s == actual }
            guard let re = c.objectValue?["regex"]?.stringValue else { return false }
            return JSRegex.cached(re)?.test(actual) ?? false
        }
    }

    private static func matchEnum(_ actual: String?, _ cond: JSON) -> Bool {
        guard let actual else { return false }
        return asList(cond).contains { $0.stringValue == actual }
    }

    /// Evaluates one override's `when`; an absent or empty `when` matches every device.
    public static func evaluate(_ id: String, _ whenCond: JSONObject?, _ facts: DeviceFacts, _ appVersion: String?, _ experiments: [String: String]) -> OverrideEvaluation {
        var failed: [String] = []
        for (field, cond) in whenCond ?? JSONObject() {
            let ok: Bool
            switch field {
            case "platform": ok = matchEnum(facts.platform, cond)
            case "family": ok = matchEnum(facts.family, cond)
            case "formFactor": ok = matchEnum(facts.formFactor, cond)
            case "deviceClass": ok = matchEnum(facts.deviceClass, cond)
            case "country": ok = matchEnum(facts.country, cond)
            case "region": ok = matchEnum(facts.region, cond)
            case "osVersion": ok = matchVersion(facts.osVersion, cond)
            case "appVersion": ok = matchVersion(appVersion, cond)
            case "model": ok = matchPattern(facts.model, cond)
            case "manufacturer": ok = matchPattern(facts.manufacturer, cond)
            case "percent": ok = cond.numberValue.map { Digest.inBucket(facts.deviceId + ":" + id, $0) } ?? false
            case "experiment":
                ok = asList(cond).contains { c in
                    guard let s = c.stringValue, let i = s.firstIndex(of: ":"), i != s.startIndex else { return false }
                    return experiments[String(s[..<i])] == String(s[s.index(after: i)...])
                }
            default: ok = false
            }
            if !ok { failed.append(field) }
        }
        return OverrideEvaluation(id: id, matched: failed.isEmpty, failed: failed)
    }

    /// Evaluates every entry of `overrides` (entries with a string id) in array order.
    public static func evaluateAll(_ overrides: JSON?, _ facts: DeviceFacts, _ appVersion: String?, _ experiments: [String: String]) -> [OverrideEvaluation] {
        guard let list = overrides?.arrayValue else { return [] }
        var out: [OverrideEvaluation] = []
        for e in list {
            guard let o = e.objectValue, let id = o["id"]?.stringValue else { continue }
            out.append(evaluate(id, o["when"]?.objectValue, facts, appVersion, experiments))
        }
        return out
    }
}
