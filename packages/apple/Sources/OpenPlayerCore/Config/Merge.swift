/// Layer merge rules (§S4.2; port of packages/js/core/src/config/merge.ts and the Kotlin `Merge.kt`):
///  - objects deep-merge;
///  - scalars (null included) and arrays replace;
///  - arrays documented as keyed (x-keyed) merge by element `id`: an element whose id exists in the lower layer is
///    deep-merged into it (keeping its position), a new id is appended in layer order, and `{ "id": "x", "$delete": true }`
///    removes the entry (a no-op when absent). `$delete` members never appear in a merged result; elements without a
///    string id are appended.
/// Inputs are values, so nothing is ever mutated.
public struct KeyedPaths: Sendable {
    private let templates: [[String]]

    public init<S: Sequence>(_ templates: S) where S.Element == String {
        self.templates = templates.map { $0.isEmpty ? [] : $0.dropFirst().split(separator: "/", omittingEmptySubsequences: false).map(String.init) }
    }

    public func matches(_ path: [String]) -> Bool {
        templates.contains { t in t.count == path.count && t.indices.allSatisfy { t[$0] == "*" || t[$0] == path[$0] } }
    }
}

public enum Merge {
    private static func mergeValue(_ base: JSON?, _ over: JSON?, _ path: [String], _ keyed: KeyedPaths) -> JSON? {
        guard let over else { return base }
        switch over {
        case .object(let o):
            var out = base?.objectValue ?? JSONObject()
            for (k, v) in o {
                if let merged = mergeValue(out[k], v, path + [k], keyed) { out[k] = merged }
            }
            return .object(out)
        case .array(let a):
            if keyed.matches(path) { return .array(mergeKeyed(base?.arrayValue ?? [], a, path, keyed)) }
            return over
        default:
            return over
        }
    }

    private static func idOf(_ e: JSON?) -> String? { e?.objectValue?["id"]?.stringValue }

    private static func mergeKeyed(_ base: [JSON], _ over: [JSON], _ path: [String], _ keyed: KeyedPaths) -> [JSON] {
        var out = base
        let elementPath = path + ["*"]
        for el in over {
            guard let o = el.objectValue, let id = idOf(el) else {
                if let v = mergeValue(nil, el, elementPath, keyed) { out.append(v) }
                continue
            }
            let idx = out.firstIndex { $0.isObject && idOf($0) == id }
            if o["$delete"]?.boolValue == true {
                if let idx { out.remove(at: idx) }
                continue
            }
            let rest = JSON.object(o.removing(["$delete"]))
            if let idx {
                out[idx] = mergeValue(out[idx], rest, elementPath, keyed)!
            } else {
                out.append(mergeValue(nil, rest, elementPath, keyed)!)
            }
        }
        return out
    }

    /// Merges `layer` over `base` and returns a new document.
    public static func mergeLayer(_ base: JSONObject, _ layer: JSONObject, _ keyed: KeyedPaths) -> JSONObject {
        mergeValue(.object(base), .object(layer), [], keyed)?.objectValue ?? base
    }

    /// Merges the layers left to right (lowest precedence first).
    public static func mergeAll(_ layers: [JSONObject?], _ keyed: KeyedPaths) -> JSONObject {
        var out = JSONObject()
        for l in layers { if let l { out = mergeLayer(out, l, keyed) } }
        return out
    }

    /// Normalises one layer on its own (drops $delete entries of keyed arrays).
    public static func normaliseLayer(_ layer: JSONObject, _ keyed: KeyedPaths) -> JSONObject { mergeLayer(JSONObject(), layer, keyed) }
}

/// Locks (§S4.2; port of packages/js/core/src/config/locks.ts): JSON Pointers in security.lockedKeys, plus the keys
/// locked by active compliance profiles, cannot be changed by layers 8–9 or an unsigned remote layer (6).
/// /compliance/profiles, /compliance/strict and /security/lockedKeys are always locked. Attempts are ignored with
/// warning 7006 CONFIG_KEY_LOCKED.
///
/// Filtering rule: the layer is walked member by member. A member whose pointer equals or lies below a lock is
/// dropped. A member whose pointer lies above a lock is recursed into when its value is an object; any other value
/// would replace the locked subtree and is dropped. Violations are reported per leaf: a dropped object reports every
/// leaf below it (an empty object reports nothing), any other dropped value its own pointer.
public enum Locks {
    public static let alwaysLocked = ["/compliance/profiles", "/compliance/strict", "/security/lockedKeys"]

    public struct Violation: Sendable {
        public let pointer: String
        public let lock: String
    }

    public struct Stripped: Sendable {
        public let layer: JSONObject
        public let violations: [Violation]
    }

    public static func strip(_ layer: JSONObject, _ locks: [String]) -> Stripped {
        var violations: [Violation] = []
        func walk(_ obj: JSONObject, _ base: String) -> JSONObject {
            var out = JSONObject()
            for (k, v) in obj {
                let p = base + "/" + Pointer.escape(k)
                if let covering = locks.first(where: { Pointer.covers($0, p) }) {
                    let leaves = v.objectValue.map { leafPointers($0, p) } ?? [p]
                    for leaf in leaves { violations.append(Violation(pointer: leaf, lock: covering)) }
                    continue
                }
                if let below = locks.first(where: { Pointer.covers(p, $0) }) {
                    if let vo = v.objectValue {
                        let sub = walk(vo, p)
                        if !sub.isEmpty || vo.isEmpty { out[k] = .object(sub) }
                    } else {
                        violations.append(Violation(pointer: p, lock: below))
                    }
                    continue
                }
                out[k] = v
            }
            return out
        }
        let out = walk(layer, "")
        // §S1: lists built from JSON member names are in JCS member-name order (UTF-16 code units); the sort is stable.
        let sorted = violations.enumerated().sorted { a, b in
            if a.element.pointer == b.element.pointer { return a.offset < b.offset }
            return jcsLess(a.element.pointer, b.element.pointer)
        }.map(\.element)
        return Stripped(layer: out, violations: sorted)
    }

    private static func leafPointers(_ obj: JSONObject, _ base: String) -> [String] {
        var out: [String] = []
        for (k, v) in obj {
            let p = base + "/" + Pointer.escape(k)
            if let vo = v.objectValue { out += leafPointers(vo, p) } else { out.append(p) }
        }
        return out
    }

    /// Union of lock pointers, de-duplicated, in a stable order.
    public static func collect(_ lists: [JSON]?...) -> [String] {
        var out: [String] = []
        for list in lists {
            guard let list else { continue }
            for p in list {
                guard let s = p.stringValue else { continue }
                if !out.contains(s) { out.append(s) }
            }
        }
        return out
    }

    public static func collectStrings(_ lists: [String]...) -> [String] {
        var out: [String] = []
        for list in lists { for s in list where !out.contains(s) { out.append(s) } }
        return out
    }
}
