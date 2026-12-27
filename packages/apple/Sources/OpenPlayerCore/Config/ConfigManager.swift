public struct ValidationIssue: Sendable {
    public let pointer: String
    public let message: String
    public init(pointer: String, message: String) {
        self.pointer = pointer
        self.message = message
    }
}

/// Validates a configuration document (JSON Schema, config.schema.json); injected by the platform layer.
public protocol ConfigValidator: Sendable {
    func validate(_ doc: JSONObject) -> [ValidationIssue]
}

/// A problem found while resolving or changing the configuration; becomes an OpenPlayerError upstream.
public struct ConfigIssue: Sendable {
    public let code: Int
    /// "fatal" | "warning".
    public let severity: String
    public let message: String
    /// platform-defaults, profile:<id>, extends:<n>, main, remote, override:<id>, configOverrides, configure, guards.
    public let layer: String
    public var pointer: String?
    /// Guard id, lock pointer or "validation".
    public var reason: String?

    public init(_ code: Int, _ severity: String, _ message: String, _ layer: String, pointer: String? = nil, reason: String? = nil) {
        self.code = code
        self.severity = severity
        self.message = message
        self.layer = layer
        self.pointer = pointer
        self.reason = reason
    }
}

public struct NamedLayer: Sendable {
    public let name: String
    public let doc: JSONObject
}

public struct RemoteLayer: Sendable {
    public let doc: JSONObject
    public let signed: Bool
    public init(doc: JSONObject, signed: Bool) {
        self.doc = doc
        self.signed = signed
    }
}

public struct ResolvedConfig: Sendable {
    public let ok: Bool
    /// M8 when ok; the best-effort merge otherwise.
    public let config: JSONObject
    public let issues: [ConfigIssue]
    public let profiles: [ComplianceProfile]
    public let locks: [String]
    public let overrides: [OverrideEvaluation]
    public let experiments: [String: String]
    public let guards: [GuardResult]
    /// The layers in precedence order, as merged (diagnostics and config dumps).
    public let layers: [NamedLayer]
}

public struct DeferredPointer: Sendable {
    public let pointer: String
    public let apply: ApplyClass
}

public struct RejectedPointer: Sendable {
    public let pointer: String
    public let code: Int
    public let reason: String
}

/// ConfigureResult of §S2.1: applied (hot), deferred (next-load, restart) and rejected (7006 / 7001).
public struct ConfigureResult: Sendable {
    public let applied: [String]
    public let deferred: [DeferredPointer]
    public let rejected: [RejectedPointer]

    public func toJSON() -> JSONObject {
        ["applied": .strings(applied), "deferred": .array(deferredJSON()), "rejected": .array(rejectedJSON())]
    }

    public func rejectedJSON() -> [JSON] {
        rejected.map { ["pointer": .string($0.pointer), "code": .int($0.code), "reason": .string($0.reason)] }
    }

    public func deferredJSON() -> [JSON] {
        deferred.map { ["pointer": .string($0.pointer), "apply": .string($0.apply.wire)] }
    }
}

public struct ConfigureOutcome: Sendable {
    public let config: JSONObject
    public let result: ConfigureResult
    public let issues: [ConfigIssue]
    public let changed: Bool
}

/// What configure() changes against: the active configuration, its locks and its profiles.
public struct ActiveConfig: Sendable {
    public let config: JSONObject
    public let locks: [String]
    public let profiles: [ComplianceProfile]
}

/// The configuration schema as the config module needs it: the registry, layer 1 (defaults) and the keyed array
/// templates, computed once per registry.
public final class ConfigSchema: @unchecked Sendable {
    public static let configSchemaId = "https://openplayer.dev/schemas/config/v1.json"

    public let registry: SchemaRegistry?
    public let available: Bool
    public private(set) lazy var defaults: JSONObject = available ? SchemaWalk.extractDefaults(registry!, Self.configSchemaId) : JSONObject()
    public private(set) lazy var keyed: KeyedPaths = KeyedPaths(available ? SchemaWalk.collectKeyedPaths(registry!, Self.configSchemaId) + SchemaWalk.specKeyedPaths : SchemaWalk.specKeyedPaths)
    private var applyCache: [String: ApplyClass] = [:]

    public init(_ registry: SchemaRegistry?) {
        self.registry = registry
        self.available = registry?.has(Self.configSchemaId) ?? false
    }

    /// x-apply class of a pointer (§S4.6); the §S4.6 fallback table without a schema.
    public func applyClass(_ pointer: String) -> ApplyClass {
        if let c = applyCache[pointer] { return c }
        var result = ApplyClass.nextLoad
        if available, let a = SchemaWalk.applyClassAt(registry!, Self.configSchemaId, pointer) {
            result = a
        } else {
            var best: (String, ApplyClass)?
            for e in Self.specApplyFallback where (pointer == e.0 || pointer.hasPrefix(e.0 + "/")) && (best == nil || e.0.count > best!.0.count) { best = e }
            if let best { result = best.1 }
        }
        applyCache[pointer] = result
        return result
    }

    /// §S4.6 classes used when no schema is available (prefix match, longest wins; anything else next-load).
    public static let specApplyFallback: [(String, ApplyClass)] = [
        ("/overlays", .hot), ("/commands/allowedTypes", .hot), ("/analytics", .hot), ("/logging", .hot), ("/ui", .hot), ("/accessibility/captions/style", .hot),
        ("/streaming/abr", .hot), ("/parental/maxAllowedRating", .hot), ("/drm", .nextLoad), ("/streaming/buffer", .nextLoad), ("/playback/engine", .nextLoad),
        ("/ads", .nextLoad), ("/liveTv", .nextLoad), ("/identity", .restart), ("/security/trustedKeys", .restart), ("/remote/url", .restart),
    ]
}

/// Configuration layering, locks, guards and runtime changes (§S4.2, §S4.4, §S4.6, §S18.0; port of
/// packages/js/core/src/config/config-manager.ts and the Kotlin `ConfigManager.kt`).
///
/// Layers, lowest precedence first: 1 schema defaults, 2 platform defaults, 3 compliance-profile presets, 4 `extends`
/// documents in order, 5 the main document, 6 remote config, 7 matching `overrides[]` entries in array order,
/// 8 `configOverrides`, 9 runtime configure() patches.
///
/// Resolution algorithm:
///  a. M5 = L1 ⊕ L2 ⊕ L4… ⊕ L5. L6 is taken whole when signed; an unsigned L6 is first stripped of the locked members
///     (always-locked pointers, M5's security.lockedKeys and the locks of the profiles named so far).
///  b. Active profiles P = /compliance/profiles of M5 ⊕ L6 ⊕ L7, where L7 is evaluated on M5 ⊕ L6.
///  c. M6 = L1 ⊕ L2 ⊕ L3(P) ⊕ L4… ⊕ L5 ⊕ L6; presets merge in the order of P without their /compliance, /overrides and
///     /experiments members.
///  d. Experiments are assigned from M6's `experiments`; matching overrides of M6 are merged in order: M7.
///  e. Locks = always-locked ∪ M7's security.lockedKeys ∪ the locks of P. L8 is stripped of locked members (one 7006 per
///     dropped leaf) and merged: M8, the configuration at create().
///  f. Validation (injected) runs on M5 (fatal 7001), M5 ⊕ L6 (rejects L6), after each override (skips it) and after L8
///     (rejects L8).
///  g. Config guards of every profile in P run on M8: fatal 7001 under compliance.strict, else warnings.
public final class ConfigManager: @unchecked Sendable {
    public let schema: ConfigSchema
    private let validator: ConfigValidator?
    private let loadProfile: (String) -> ComplianceProfile?
    private let device: DeviceFacts
    private let platformDefaults: JSONObject?

    public init(schema: ConfigSchema, validator: ConfigValidator?, loadProfile: @escaping (String) -> ComplianceProfile?, device: DeviceFacts, platformDefaults: JSONObject?) {
        self.schema = schema
        self.validator = validator
        self.loadProfile = loadProfile
        self.device = device
        self.platformDefaults = platformDefaults
    }

    public var keyed: KeyedPaths { schema.keyed }
    public var defaults: JSONObject { schema.defaults }

    public func applyClass(_ pointer: String) -> ApplyClass { schema.applyClass(pointer) }

    private func validate(_ doc: JSONObject) -> [ValidationIssue] { validator?.validate(doc) ?? [] }

    private func profilesFor(_ ids: JSON?, _ issues: inout [ConfigIssue], record: Bool) -> [ComplianceProfile] {
        var out: [ComplianceProfile] = []
        guard let list = ids?.arrayValue else { return out }
        for idEl in list {
            guard let id = idEl.stringValue else { continue }
            guard let p = loadProfile(id) else {
                if record { issues.append(ConfigIssue(7001, "fatal", "compliance profile \(id) is not available", "profile:\(id)", reason: "unknown-profile:\(id)")) }
                continue
            }
            out.append(p)
        }
        return out
    }

    private static let presetIgnored: Set<String> = ["compliance", "overrides", "experiments"]

    private func presetLayer(_ p: ComplianceProfile) -> JSONObject { p.preset?.removing(Self.presetIgnored) ?? JSONObject() }

    private struct OverrideOutcome {
        let doc: JSONObject
        let evaluations: [OverrideEvaluation]
        let experiments: [String: String]
        let sets: [(String, JSONObject)]
    }

    private func applyOverrides(_ base: JSONObject, _ sessionId: String?, _ issues: inout [ConfigIssue], record: Bool) -> OverrideOutcome {
        let experiments = Overrides.assignExperiments(base["experiments"]?.objectValue, device.deviceId, sessionId)
        let app = base.section("app")
        let evaluations = Overrides.evaluateAll(base["overrides"], device, app["version"]?.stringValue, experiments)
        var doc = base
        var sets: [(String, JSONObject)] = []
        let list = base["overrides"]?.arrayValue ?? []
        for ev in evaluations where ev.matched {
            let entry = list.first { $0.objectValue?["id"]?.stringValue == ev.id }?.objectValue
            let set = entry?["set"]?.objectValue ?? JSONObject()
            let candidate = Merge.mergeLayer(doc, set, keyed)
            if record {
                let v = validate(candidate)
                if let first = v.first {
                    issues.append(ConfigIssue(7001, "warning", "override \(ev.id) rejected: \(first.message)", "override:\(ev.id)", pointer: first.pointer, reason: "validation"))
                    continue
                }
            }
            sets.append((ev.id, set))
            doc = candidate
        }
        return OverrideOutcome(doc: doc, evaluations: evaluations, experiments: experiments, sets: sets)
    }

    private func namedProfiles(_ doc: JSONObject) -> JSON? { doc["compliance"]?.objectValue?["profiles"] }

    private func lockedKeysOf(_ doc: JSONObject) -> [JSON] { doc["security"]?.objectValue?["lockedKeys"]?.arrayValue ?? [] }

    private func profileLocks(_ ps: [ComplianceProfile]) -> [String] {
        var out: [String] = []
        for p in ps { for s in p.locks where !out.contains(s) { out.append(s) } }
        return out
    }

    /// Resolves layers 1–8 (create()).
    public func resolve(extends: [JSONObject] = [], main: JSONObject, remote: RemoteLayer? = nil, configOverrides: JSONObject? = nil, sessionId: String? = nil) -> ResolvedConfig {
        var issues: [ConfigIssue] = []
        let l1 = defaults
        let l2 = platformDefaults ?? JSONObject()
        var layers: [NamedLayer] = []

        // a. M5 and the remote layer.
        let m5pre = Merge.mergeAll([l1, l2] + extends + [main], keyed)
        let v5 = validate(m5pre)
        if let first = v5.first {
            issues.append(ConfigIssue(7001, "fatal", "configuration invalid at \(first.pointer.isEmpty ? "/" : first.pointer): \(first.message)", "main", pointer: first.pointer, reason: "validation"))
        }

        var l6: JSONObject?
        var remoteViolations: [Locks.Violation] = []
        if let remote {
            var doc = remote.doc
            if !remote.signed {
                var ignored: [ConfigIssue] = []
                let pre = profilesFor(namedProfiles(m5pre), &ignored, record: false)
                let locks = Locks.collectStrings(Locks.alwaysLocked, Locks.collect(lockedKeysOf(m5pre)), profileLocks(pre))
                let r = Locks.strip(doc, locks)
                doc = r.layer
                remoteViolations += r.violations
            }
            let v6 = validate(Merge.mergeLayer(m5pre, doc, keyed))
            if let first = v6.first {
                issues.append(ConfigIssue(7001, "warning", "remote configuration rejected: \(first.message)", "remote", pointer: first.pointer, reason: "validation"))
            } else {
                l6 = doc
            }
        }
        for v in remoteViolations {
            issues.append(ConfigIssue(7006, "warning", "\(v.pointer) is locked (\(v.lock)); the unsigned remote layer cannot change it", "remote", pointer: v.pointer, reason: v.lock))
        }

        // b. Active profiles.
        let pre6 = l6.map { Merge.mergeLayer(m5pre, $0, keyed) } ?? m5pre
        var ignored: [ConfigIssue] = []
        let pre7 = applyOverrides(pre6, sessionId, &ignored, record: false)
        let profiles = profilesFor(namedProfiles(pre7.doc), &issues, record: true)

        // c. M6 with the profile presets at layer 3.
        layers.append(NamedLayer(name: "defaults", doc: l1))
        layers.append(NamedLayer(name: "platform-defaults", doc: l2))
        for p in profiles { layers.append(NamedLayer(name: "profile:\(p.id)", doc: presetLayer(p))) }
        for (i, d) in extends.enumerated() { layers.append(NamedLayer(name: "extends:\(i)", doc: d)) }
        layers.append(NamedLayer(name: "main", doc: main))
        if let l6 { layers.append(NamedLayer(name: "remote", doc: l6)) }
        let m6 = Merge.mergeAll(layers.map(\.doc), keyed)

        // d. Overrides.
        let o = applyOverrides(m6, sessionId, &issues, record: true)
        for (id, set) in o.sets { layers.append(NamedLayer(name: "override:\(id)", doc: set)) }
        var config = o.doc

        // e. Locks and configOverrides.
        let locks = Locks.collectStrings(Locks.alwaysLocked, Locks.collect(lockedKeysOf(config)), profileLocks(profiles))
        if let configOverrides, !configOverrides.isEmpty {
            let r = Locks.strip(configOverrides, locks)
            for v in r.violations { issues.append(ConfigIssue(7006, "warning", "\(v.pointer) is locked (\(v.lock))", "configOverrides", pointer: v.pointer, reason: v.lock)) }
            let candidate = Merge.mergeLayer(config, r.layer, keyed)
            let v8 = validate(candidate)
            if let first = v8.first {
                issues.append(ConfigIssue(7001, "warning", "configOverrides rejected: \(first.message)", "configOverrides", pointer: first.pointer, reason: "validation"))
            } else {
                config = candidate
                layers.append(NamedLayer(name: "configOverrides", doc: r.layer))
            }
        }

        // g. Guards.
        let strict = config["compliance"]?.objectValue?["strict"]?.boolValue == true
        let guards = Guards.evaluateProfiles(profiles, "config", .object(config), device.platform)
        for g in guards where !g.passed {
            issues.append(ConfigIssue(7001, strict ? "fatal" : "warning", "guard \(g.profileId)/\(g.guardId) failed: \(g.message)\(g.error.map { " (\($0))" } ?? "")", "guards", reason: g.guardId))
        }
        let ok = !issues.contains { $0.severity == "fatal" }
        return ResolvedConfig(ok: ok, config: config, issues: issues, profiles: profiles, locks: locks, overrides: o.evaluations, experiments: o.experiments, guards: guards, layers: layers)
    }

    /// §S1: lists built from JSON member names are in JCS member-name order (UTF-16 code units) of the pointer.
    private func ordered(_ applied: [String], _ deferred: [DeferredPointer], _ rejected: [RejectedPointer]) -> ConfigureResult {
        func stable<T>(_ list: [T], _ key: (T) -> String) -> [T] {
            list.enumerated().sorted { a, b in
                let ka = key(a.element), kb = key(b.element)
                if ka == kb { return a.offset < b.offset }
                return jcsLess(ka, kb)
            }.map(\.element)
        }
        return ConfigureResult(applied: stable(applied) { $0 }, deferred: stable(deferred) { $0.pointer }, rejected: stable(rejected) { $0.pointer })
    }

    /// Applies a runtime patch (layer 9, §S4.2 and §S4.6). Locked members are dropped (7006 each); the remaining patch is
    /// merged, validated and checked against the config guards of the active profiles. A validation failure, or a guard
    /// failure under compliance.strict, rejects the patch as a whole: the configuration is returned unchanged and every
    /// leaf is reported rejected with 7001. Otherwise each leaf is applied (hot) or deferred (next-load, restart);
    /// non-strict guard failures are warnings.
    public func configure(_ active: ActiveConfig, _ patch: JSONObject) -> ConfigureOutcome {
        var issues: [ConfigIssue] = []
        var applied: [String] = []
        var deferred: [DeferredPointer] = []
        var rejected: [RejectedPointer] = []
        let stripped = Locks.strip(patch, active.locks)
        for v in stripped.violations {
            issues.append(ConfigIssue(7006, "warning", "\(v.pointer) is locked (\(v.lock))", "configure", pointer: v.pointer, reason: v.lock))
            rejected.append(RejectedPointer(pointer: v.pointer, code: 7006, reason: "locked:\(v.lock)"))
        }
        let leaves = Self.patchLeaves(stripped.layer)
        if leaves.isEmpty { return ConfigureOutcome(config: active.config, result: ordered(applied, deferred, rejected), issues: issues, changed: false) }
        let candidate = Merge.mergeLayer(active.config, stripped.layer, keyed)
        func rejectAll(_ reason: String, _ message: String) -> ConfigureOutcome {
            issues.append(ConfigIssue(7001, "warning", message, "configure", reason: reason))
            for p in leaves { rejected.append(RejectedPointer(pointer: p, code: 7001, reason: reason)) }
            return ConfigureOutcome(config: active.config, result: ordered(applied, deferred, rejected), issues: issues, changed: false)
        }
        let v = validate(candidate)
        if let first = v.first { return rejectAll("validation", "configure() rejected: \(first.pointer.isEmpty ? "/" : first.pointer) \(first.message)") }
        let strict = candidate["compliance"]?.objectValue?["strict"]?.boolValue == true
        let failed = Guards.evaluateProfiles(active.profiles, "config", .object(candidate), device.platform).filter { !$0.passed }
        if let g = failed.first, strict { return rejectAll("guard:\(g.guardId)", "configure() rejected by guard \(g.profileId)/\(g.guardId): \(g.message)") }
        for g in failed { issues.append(ConfigIssue(7001, "warning", "guard \(g.profileId)/\(g.guardId) failed: \(g.message)", "configure", reason: "guard:\(g.guardId)")) }
        for p in leaves {
            let c = applyClass(p)
            if c == .hot { applied.append(p) } else { deferred.append(DeferredPointer(pointer: p, apply: c)) }
        }
        return ConfigureOutcome(config: candidate, result: ordered(applied, deferred, rejected), issues: issues, changed: candidate != active.config)
    }

    /// Leaf pointers of a patch: objects recurse, every other value (null and arrays included) is a leaf.
    public static func patchLeaves(_ patch: JSONObject, _ base: String = "") -> [String] {
        var out: [String] = []
        for (k, v) in patch {
            let p = base + "/" + Pointer.escape(k)
            if let vo = v.objectValue {
                if !vo.isEmpty { out += patchLeaves(vo, p) }
            } else {
                out.append(p)
            }
        }
        return out
    }
}
