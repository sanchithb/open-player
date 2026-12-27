import Foundation
import OpenPlayerSchema

/// Bridges between ``JSON`` and `Codable` values, in particular the types generated from schemas/ (OpenPlayerSchema).
extension JSON {
    /// Encodes a `Codable` value, keeping the member order of its `encode(to:)` (the schema's property order for the
    /// generated types). Optionals that encode nothing are absent, as in JSONEncoder.
    public init<T: Encodable>(encoding value: T) throws {
        let encoder = OrderedJSONEncoder()
        try value.encode(to: encoder)
        self = encoder.root.build() ?? .null
    }

    /// Decodes a `Codable` value from this JSON (through its text, with Foundation's JSONDecoder).
    public func decode<T: Decodable>(_ type: T.Type) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(stringify().utf8))
    }

    /// A generated `JSONValue` (OpenPlayerSchema) as JSON. Object members are sorted in JCS order: `JSONValue` keeps
    /// members in a dictionary, which has no order.
    public init(_ value: JSONValue) {
        switch value {
        case .null: self = .null
        case .bool(let b): self = .bool(b)
        case .integer(let i): self = .number(Double(i))
        case .number(let d): self = .num(d)
        case .string(let s): self = .string(s)
        case .array(let a): self = .array(a.map { JSON($0) })
        case .object(let o):
            var out = JSONObject()
            for k in o.keys.sorted(by: jcsLess) { out[k] = JSON(o[k]!) }
            self = .object(out)
        }
    }

    /// This JSON as a generated `JSONValue`; integral numbers within Int64 become `.integer`.
    public var jsonValue: JSONValue {
        switch self {
        case .null: return .null
        case .bool(let b): return .bool(b)
        case .number(let d):
            if d == d.rounded(.towardZero), abs(d) < 9.2e18 { return .integer(Int64(d)) }
            return .number(d)
        case .string(let s): return .string(s)
        case .array(let a): return .array(a.map(\.jsonValue))
        case .object(let o):
            var out: [String: JSONValue] = [:]
            for (k, v) in o { out[k] = v.jsonValue }
            return .object(out)
        }
    }
}

// ---------------------------------------------------------------- an Encoder that builds ordered JSON

private final class Slot {
    enum Kind { case empty, value(JSON), object, array }
    var kind: Kind = .empty
    var members: [(String, Slot)] = []
    var elements: [Slot] = []

    func build() -> JSON? {
        switch kind {
        case .empty: return nil
        case .value(let v): return v
        case .object:
            var o = JSONObject()
            for (k, s) in members { if let v = s.build() { o[k] = v } }
            return .object(o)
        case .array: return .array(elements.map { $0.build() ?? .null })
        }
    }

    func member(_ key: String) -> Slot {
        if case .object = kind {} else { kind = .object; members = [] }
        if let i = members.firstIndex(where: { $0.0 == key }) { return members[i].1 }
        let s = Slot()
        members.append((key, s))
        return s
    }

    func append() -> Slot {
        if case .array = kind {} else { kind = .array; elements = [] }
        let s = Slot()
        elements.append(s)
        return s
    }
}

private final class OrderedJSONEncoder: Encoder {
    let root: Slot
    var codingPath: [CodingKey]
    var userInfo: [CodingUserInfoKey: Any] = [:]

    init(slot: Slot = Slot(), codingPath: [CodingKey] = []) {
        self.root = slot
        self.codingPath = codingPath
    }

    func container<Key: CodingKey>(keyedBy type: Key.Type) -> KeyedEncodingContainer<Key> {
        if case .object = root.kind {} else { root.kind = .object; root.members = [] }
        return KeyedEncodingContainer(KeyedSlot<Key>(slot: root, codingPath: codingPath))
    }

    func unkeyedContainer() -> UnkeyedEncodingContainer {
        if case .array = root.kind {} else { root.kind = .array; root.elements = [] }
        return UnkeyedSlot(slot: root, codingPath: codingPath)
    }

    func singleValueContainer() -> SingleValueEncodingContainer { SingleSlot(slot: root, codingPath: codingPath) }
}

private func encodeValue<T: Encodable>(_ value: T, into slot: Slot, codingPath: [CodingKey]) throws {
    switch value {
    case let v as String: slot.kind = .value(.string(v))
    case let v as Bool: slot.kind = .value(.bool(v))
    case let v as Double: slot.kind = .value(.num(v))
    case let v as Float: slot.kind = .value(.num(Double(v)))
    case let v as Int: slot.kind = .value(.number(Double(v)))
    case let v as Int64: slot.kind = .value(.number(Double(v)))
    case let v as Int32: slot.kind = .value(.number(Double(v)))
    case let v as UInt: slot.kind = .value(.number(Double(v)))
    case let v as UInt64: slot.kind = .value(.number(Double(v)))
    case let v as UInt32: slot.kind = .value(.number(Double(v)))
    case let v as JSON: slot.kind = .value(v)
    default: try value.encode(to: OrderedJSONEncoder(slot: slot, codingPath: codingPath))
    }
}

private struct KeyedSlot<Key: CodingKey>: KeyedEncodingContainerProtocol {
    let slot: Slot
    var codingPath: [CodingKey]

    mutating func encodeNil(forKey key: Key) throws { slot.member(key.stringValue).kind = .value(.null) }
    mutating func encode<T: Encodable>(_ value: T, forKey key: Key) throws {
        try encodeValue(value, into: slot.member(key.stringValue), codingPath: codingPath + [key])
    }
    mutating func nestedContainer<NestedKey: CodingKey>(keyedBy keyType: NestedKey.Type, forKey key: Key) -> KeyedEncodingContainer<NestedKey> {
        let s = slot.member(key.stringValue)
        s.kind = .object
        return KeyedEncodingContainer(KeyedSlot<NestedKey>(slot: s, codingPath: codingPath + [key]))
    }
    mutating func nestedUnkeyedContainer(forKey key: Key) -> UnkeyedEncodingContainer {
        let s = slot.member(key.stringValue)
        s.kind = .array
        return UnkeyedSlot(slot: s, codingPath: codingPath + [key])
    }
    mutating func superEncoder() -> Encoder { OrderedJSONEncoder(slot: slot.member("super"), codingPath: codingPath) }
    mutating func superEncoder(forKey key: Key) -> Encoder { OrderedJSONEncoder(slot: slot.member(key.stringValue), codingPath: codingPath + [key]) }
}

private struct IndexKey: CodingKey {
    var stringValue: String
    var intValue: Int?
    init(_ i: Int) { stringValue = String(i); intValue = i }
    init?(stringValue: String) { self.stringValue = stringValue; intValue = Int(stringValue) }
    init?(intValue: Int) { self.init(intValue) }
}

private struct UnkeyedSlot: UnkeyedEncodingContainer {
    let slot: Slot
    var codingPath: [CodingKey]
    var count: Int { slot.elements.count }

    mutating func encodeNil() throws { slot.append().kind = .value(.null) }
    mutating func encode<T: Encodable>(_ value: T) throws {
        let key = IndexKey(count)
        try encodeValue(value, into: slot.append(), codingPath: codingPath + [key])
    }
    mutating func nestedContainer<NestedKey: CodingKey>(keyedBy keyType: NestedKey.Type) -> KeyedEncodingContainer<NestedKey> {
        let s = slot.append()
        s.kind = .object
        return KeyedEncodingContainer(KeyedSlot<NestedKey>(slot: s, codingPath: codingPath))
    }
    mutating func nestedUnkeyedContainer() -> UnkeyedEncodingContainer {
        let s = slot.append()
        s.kind = .array
        return UnkeyedSlot(slot: s, codingPath: codingPath)
    }
    mutating func superEncoder() -> Encoder { OrderedJSONEncoder(slot: slot.append(), codingPath: codingPath) }
}

private struct SingleSlot: SingleValueEncodingContainer {
    let slot: Slot
    var codingPath: [CodingKey]

    mutating func encodeNil() throws { slot.kind = .value(.null) }
    mutating func encode<T: Encodable>(_ value: T) throws { try encodeValue(value, into: slot, codingPath: codingPath) }
}
