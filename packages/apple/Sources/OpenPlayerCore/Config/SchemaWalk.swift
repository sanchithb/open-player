/// Reads the annotations of the configuration schema (schemas/config.schema.json) that drive the config module: `default`
/// values (layer 1, §S4.2), `x-keyed` arrays (merged by id, §S4.2) and `x-apply` classes (§S4.6). Port of
/// packages/js/core/src/config/schema-walk.ts; the schema documents are supplied by the caller.
public final class SchemaRegistry: @unchecked Sendable {
    private var docs: [String: JSONObject] = [:]
    private var order: [String] = []

    public init(_ documents: [JSON] = []) {
        for d in documents { try? add(d) }
    }

    public struct MissingId: Error {}

    public func add(_ doc: JSON) throws {
        guard let o = doc.objectValue, let id = o["$id"]?.stringValue else { throw MissingId() }
        if docs[id] == nil { order.append(id) }
        docs[id] = o
    }

    public func has(_ id: String) -> Bool { docs[id] != nil }

    public func get(_ id: String) -> JSONObject? { docs[id] }

    public var ids: [String] { order }

    /// Resolves `ref` relative to the document `baseId`: the target node and the id of its document.
    public func resolve(_ ref: String, _ baseId: String) -> (JSON, String)? {
        let hash = ref.firstIndex(of: "#")
        let uri = hash.map { String(ref[..<$0]) } ?? ref
        let fragment = hash.map { String(ref[ref.index(after: $0)...]) } ?? ""
        let docId = uri.isEmpty ? baseId : uri
        guard let doc = docs[docId] else { return nil }
        var cur: JSON? = .object(doc)
        for t in Pointer.tokens(Encoding.decodeUriComponent(fragment)) {
            guard case .object(let o)? = cur else { return nil }
            cur = o[t]
        }
        guard let node = cur else { return nil }
        return (node, docId)
    }
}

public enum ApplyClass: String, Sendable {
    case hot = "hot"
    case nextLoad = "next-load"
    case restart = "restart"

    public var wire: String { rawValue }
}

public enum SchemaWalk {
    /// One schema location: a node plus the id of the document it belongs to (needed for relative refs).
    private struct Located {
        let node: JSONObject
        let docId: String
    }

    private static func expand(_ reg: SchemaRegistry, _ node: JSON?, _ docId: String, _ depth: Int = 0) -> [Located] {
        guard let n = node?.objectValue, depth <= 32 else { return [] }
        var out = [Located(node: n, docId: docId)]
        if let ref = n["$ref"]?.stringValue, let r = reg.resolve(ref, docId) { out += expand(reg, r.0, r.1, depth + 1) }
        if let allOf = n["allOf"]?.arrayValue { for m in allOf { out += expand(reg, m, docId, depth + 1) } }
        return out
    }

    private static func withBranches(_ reg: SchemaRegistry, _ locs: [Located], _ depth: Int = 0) -> [Located] {
        if depth > 4 { return locs }
        var out = locs
        for l in locs {
            for key in ["oneOf", "anyOf"] {
                guard let list = l.node[key]?.arrayValue else { continue }
                for b in list { out += withBranches(reg, expand(reg, b, l.docId), depth + 1) }
            }
        }
        return out
    }

    private static func isIndex(_ t: String) -> Bool {
        if t == "0" { return true }
        guard let f = t.utf8.first, f != UInt8(ascii: "0") else { return false }
        return t.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 }
    }

    private static func patternMatches(_ p: String, _ token: String) -> Bool {
        JSRegex.cached(p)?.test(token) ?? false
    }

    private static func children(_ reg: SchemaRegistry, _ locs: [Located], _ token: String, _ branches: Bool) -> [Located] {
        var out: [Located] = []
        for l in branches ? withBranches(reg, locs) : locs {
            let n = l.node
            let props = n["properties"]?.objectValue
            if token != "*", let props, let p = props[token] {
                out += expand(reg, p, l.docId)
                continue
            }
            if let pp = n["patternProperties"]?.objectValue {
                for (p, s) in pp where token == "*" || patternMatches(p, token) { out += expand(reg, s, l.docId) }
            }
            if let ap = n["additionalProperties"], ap.isObject { out += expand(reg, ap, l.docId) }
            if let items = n["items"], items.isObject, token == "*" || isIndex(token) { out += expand(reg, items, l.docId) }
        }
        return out
    }

    private static func rootLocs(_ reg: SchemaRegistry, _ rootId: String) -> [Located] {
        guard let root = reg.get(rootId) else { return [] }
        return expand(reg, .object(root), rootId)
    }

    /// The layer-1 document from `default` annotations with the semantics of validators that fill defaults (Ajv
    /// useDefaults): starting from {}, a missing property whose own schema (the subschema under `properties`, not a
    /// $ref target) carries `default` receives a copy of it; then the defaults of the properties of every object that
    /// now exists are filled the same way, following $ref and allOf (not oneOf/anyOf). An object property without its
    /// own `default` is not created, even when its members have defaults.
    public static func extractDefaults(_ reg: SchemaRegistry, _ rootId: String) -> JSONObject {
        fill(reg, JSONObject(), rootLocs(reg, rootId), 0)
    }

    private static func fill(_ reg: SchemaRegistry, _ obj: JSONObject, _ locs: [Located], _ depth: Int) -> JSONObject {
        if depth > 24 { return obj }
        var out = obj
        var propNames: [String] = []
        var props: [String: [Located]] = [:]
        for l in locs {
            guard let properties = l.node["properties"]?.objectValue else { continue }
            for (name, sub) in properties {
                if out[name] == nil, let so = sub.objectValue, let d = so["default"] { out[name] = d }
                if props[name] == nil { propNames.append(name) }
                props[name, default: []] += expand(reg, sub, l.docId)
            }
        }
        for name in propNames {
            if let v = out[name]?.objectValue { out[name] = .object(fill(reg, v, props[name]!, depth + 1)) }
        }
        return out
    }

    /// Pointer templates ("*" = any array element or map key) of arrays annotated `x-keyed: true` (§S4.2).
    public static func collectKeyedPaths(_ reg: SchemaRegistry, _ rootId: String) -> [String] {
        var found: [String] = []
        var seen = Set<String>()
        func walk(_ locs: [Located], _ path: [String], _ depth: Int) {
            if depth > 16 || locs.isEmpty { return }
            let sig = path.joined(separator: "\u{0}")
            if !seen.insert(sig).inserted { return }
            let all = withBranches(reg, locs)
            var names: [String] = []
            var wild = false
            for l in all {
                if l.node["x-keyed"]?.boolValue == true {
                    let p = Pointer.format(path)
                    if !found.contains(p) { found.append(p) }
                }
                if let keys = l.node["properties"]?.objectValue?.keys { for k in keys where !names.contains(k) { names.append(k) } }
                if l.node["additionalProperties"]?.isObject == true || l.node["items"]?.isObject == true || l.node["patternProperties"]?.isObject == true { wild = true }
            }
            for k in names { walk(children(reg, locs, k, true), path + [k], depth + 1) }
            if wild { walk(children(reg, locs, "*", true), path + ["*"], depth + 1) }
        }
        walk(rootLocs(reg, rootId), [], 0)
        return found
    }

    /// x-apply class of the value at `pointer` (§S4.6): the nearest x-apply annotation on the path from the root.
    /// Members unknown to the schema inherit from their nearest known ancestor; nil when nothing is annotated.
    public static func applyClassAt(_ reg: SchemaRegistry, _ rootId: String, _ pointer: String) -> ApplyClass? {
        var locs = rootLocs(reg, rootId)
        var found: ApplyClass?
        func pick(_ ls: [Located]) {
            for l in withBranches(reg, ls) {
                if let a = l.node["x-apply"]?.stringValue.flatMap(ApplyClass.init(rawValue:)) {
                    found = a
                    return
                }
            }
        }
        pick(locs)
        for token in Pointer.tokens(pointer) {
            let next = children(reg, locs, token, true)
            if next.isEmpty { break }
            locs = next
            pick(locs)
        }
        return found
    }

    /// Keyed arrays named by the spec (§S4.2); used when no schema is available.
    public static let specKeyedPaths = ["/analytics/sinks", "/overrides", "/plugins", "/ads/schedule/breaks", "/security/trustedKeys"]
}
