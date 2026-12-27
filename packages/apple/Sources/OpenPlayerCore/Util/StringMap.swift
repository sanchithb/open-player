/// An insertion-ordered map of strings (Kotlin's `LinkedHashMap<String, String>`): setting an existing key replaces
/// its value in place, a new key is appended. Used for HTTP headers, whose order is observable in captures.
public struct StringMap: Sendable, Equatable, Sequence, ExpressibleByDictionaryLiteral {
    public private(set) var keys: [String] = []
    private var storage: [String: String] = [:]

    public init() {}

    public init(dictionaryLiteral elements: (String, String)...) {
        for (k, v) in elements { self[k] = v }
    }

    public init<S: Sequence>(_ pairs: S) where S.Element == (String, String) {
        for (k, v) in pairs { self[k] = v }
    }

    public var count: Int { keys.count }
    public var isEmpty: Bool { keys.isEmpty }

    public subscript(key: String) -> String? {
        get { storage[key] }
        set {
            if let newValue {
                if storage.updateValue(newValue, forKey: key) == nil { keys.append(key) }
            } else if storage.removeValue(forKey: key) != nil {
                keys.removeAll { $0 == key }
            }
        }
    }

    public func contains(_ key: String) -> Bool { storage[key] != nil }

    /// A copy with every member of `other` set over this one (Kotlin `this + other`).
    public func merging(_ other: StringMap) -> StringMap {
        var out = self
        for (k, v) in other { out[k] = v }
        return out
    }

    public func mapValues(_ transform: (String) -> String) -> StringMap {
        var out = StringMap()
        for (k, v) in self { out[k] = transform(v) }
        return out
    }

    public var json: JSONObject {
        var o = JSONObject()
        for (k, v) in self { o[k] = .string(v) }
        return o
    }

    public func makeIterator() -> AnyIterator<(String, String)> {
        var i = 0
        let keys = self.keys
        let storage = self.storage
        return AnyIterator {
            guard i < keys.count else { return nil }
            let k = keys[i]
            i += 1
            return (k, storage[k]!)
        }
    }

    public static func == (a: StringMap, b: StringMap) -> Bool { a.storage == b.storage }
}
