import Foundation

/// A JSON value with the semantics the TypeScript reference relies on (port of packages/js/core/src/util/json.ts and
/// the Kotlin `JsonElement` helpers of packages/android/core).
///
/// Conventions used by the whole Swift core:
/// - a Swift `nil` (`JSON?`) means "undefined" (an absent member), while ``JSON/null`` is the JSON value null;
/// - numbers are IEEE doubles, as in ECMAScript, and are written with the ECMAScript spelling (``JsNumber``), so
///   harness messages, macro values and canonical JSON are byte-identical to the reference's;
/// - objects keep their members in insertion order (a duplicate member replaces the value in place), as
///   `JSON.parse` and kotlinx.serialization do. Member order carries no meaning (§S1, C26), but keeping it makes
///   the messages of the three ports identical.
public enum JSON: Sendable, Equatable, CustomStringConvertible {
    case null
    case bool(Bool)
    /// A finite number (non-finite numbers are written as null, as `JSON.stringify` does).
    case number(Double)
    case string(String)
    case array([JSON])
    case object(JSONObject)

    /// A JSON number; non-finite values become null (as `JSON.stringify` writes them).
    public static func num(_ value: Double) -> JSON { value.isFinite ? .number(value) : .null }

    public static func int(_ value: Int) -> JSON { .number(Double(value)) }

    /// A string, or null for nil.
    public static func str(_ value: String?) -> JSON { value.map { .string($0) } ?? .null }

    public static func strings(_ values: [String]) -> JSON { .array(values.map { .string($0) }) }

    public static let emptyObject: JSON = .object(JSONObject())

    // ------------------------------------------------------------ typed reads (JavaScript typeof semantics)

    public var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    public var numberValue: Double? {
        if case .number(let d) = self { return d }
        return nil
    }

    public var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    public var objectValue: JSONObject? {
        if case .object(let o) = self { return o }
        return nil
    }

    public var arrayValue: [JSON]? {
        if case .array(let a) = self { return a }
        return nil
    }

    public var isNull: Bool {
        if case .null = self { return true }
        return false
    }

    public var isObject: Bool { objectValue != nil }

    /// Member of an object, element of an array (decimal index), else nil.
    public subscript(key: String) -> JSON? {
        switch self {
        case .object(let o): return o[key]
        default: return nil
        }
    }

    /// Compact JSON text (`JSON.stringify` without indentation).
    public var description: String { JSONWriter.write(self) }

    /// Compact JSON text (`JSON.stringify` without indentation).
    public func stringify() -> String { JSONWriter.write(self) }

    /// Deep equality with JSON semantics: arrays ordered, member order irrelevant, numbers compared numerically.
    public static func == (a: JSON, b: JSON) -> Bool {
        switch (a, b) {
        case (.null, .null): return true
        case (.bool(let x), .bool(let y)): return x == y
        case (.number(let x), .number(let y)): return x == y
        case (.string(let x), .string(let y)): return x == y
        case (.array(let x), .array(let y)): return x == y
        case (.object(let x), .object(let y)): return x == y
        default: return false
        }
    }
}

/// Deep equality where nil is "undefined": two undefined values are equal, undefined differs from every value.
public func jsonEquals(_ a: JSON?, _ b: JSON?) -> Bool {
    switch (a, b) {
    case (nil, nil): return true
    case (let x?, let y?): return x == y
    default: return false
    }
}

/// An insertion-ordered JSON object.
public struct JSONObject: Sendable, Equatable, Sequence, ExpressibleByDictionaryLiteral {
    public private(set) var keys: [String] = []
    private var storage: [String: JSON] = [:]

    public init() {}

    /// Members in order; nil values (undefined) are dropped, a repeated name replaces the earlier value in place.
    public init(_ members: [(String, JSON?)]) {
        for (k, v) in members { if let v { self[k] = v } }
    }

    /// `[name: value]` literal; nil values (undefined) are dropped (the Kotlin `jsonObjectOf`).
    public init(dictionaryLiteral elements: (String, JSON?)...) {
        for (k, v) in elements { if let v { self[k] = v } }
    }

    public var count: Int { keys.count }
    public var isEmpty: Bool { keys.isEmpty }

    public func contains(_ key: String) -> Bool { storage[key] != nil }

    /// The member, or nil when absent. Setting nil removes the member; setting a new member appends it.
    public subscript(key: String) -> JSON? {
        get { storage[key] }
        set {
            if let newValue {
                if storage.updateValue(newValue, forKey: key) == nil { keys.append(key) }
            } else if storage.removeValue(forKey: key) != nil {
                keys.removeAll { $0 == key }
            }
        }
    }

    /// The member as an object, or an empty object (the TypeScript `isPlainObject(x) ? x : {}` idiom).
    public func section(_ key: String) -> JSONObject { storage[key]?.objectValue ?? JSONObject() }

    public var values: [JSON] { keys.map { storage[$0]! } }

    /// A copy without the members `drop` names.
    public func removing(_ drop: Set<String>) -> JSONObject {
        var out = JSONObject()
        for k in keys where !drop.contains(k) { out[k] = storage[k] }
        return out
    }

    /// A copy keeping only the members for which `keep` is true.
    public func filter(_ keep: (String, JSON) -> Bool) -> JSONObject {
        var out = JSONObject()
        for k in keys { let v = storage[k]!; if keep(k, v) { out[k] = v } }
        return out
    }

    public func mapValues(_ transform: (JSON) -> JSON) -> JSONObject {
        var out = JSONObject()
        for k in keys { out[k] = transform(storage[k]!) }
        return out
    }

    public func makeIterator() -> AnyIterator<(key: String, value: JSON)> {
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

    /// Member order is irrelevant for equality (§S1).
    public static func == (a: JSONObject, b: JSONObject) -> Bool { a.storage == b.storage }

    public var json: JSON { .object(self) }
}

extension JSON: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral,
    ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral
{
    public init(stringLiteral value: String) { self = .string(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(floatLiteral value: Double) { self = .num(value) }
    public init(arrayLiteral elements: JSON...) { self = .array(elements) }
    public init(dictionaryLiteral elements: (String, JSON?)...) {
        var o = JSONObject()
        for (k, v) in elements { if let v { o[k] = v } }
        self = .object(o)
    }
}

// ---------------------------------------------------------------- parsing (RFC 8259, strict)

public struct JSONParseError: Error, CustomStringConvertible {
    public let message: String
    public let offset: Int
    public var description: String { "\(message) at offset \(offset)" }
}

public enum JSONParser {
    /// Parses a complete JSON text (UTF-8 or a Swift string).
    public static func parse(_ text: String) throws -> JSON { try parse(Array(text.utf8)) }

    public static func parse(_ bytes: [UInt8]) throws -> JSON {
        var p = Cursor(bytes: bytes)
        p.skipWhitespace()
        let v = try p.value(depth: 0)
        p.skipWhitespace()
        if p.i != bytes.count { throw JSONParseError(message: "unexpected data after the JSON value", offset: p.i) }
        return v
    }

    private struct Cursor {
        let bytes: [UInt8]
        var i = 0

        mutating func skipWhitespace() {
            while i < bytes.count, bytes[i] == 0x20 || bytes[i] == 0x0A || bytes[i] == 0x0D || bytes[i] == 0x09 { i += 1 }
        }

        func fail(_ message: String) -> JSONParseError { JSONParseError(message: message, offset: i) }

        mutating func value(depth: Int) throws -> JSON {
            if depth > 512 { throw fail("nesting too deep") }
            guard i < bytes.count else { throw fail("unexpected end of JSON") }
            switch bytes[i] {
            case UInt8(ascii: "{"): return try object(depth: depth)
            case UInt8(ascii: "["): return try array(depth: depth)
            case UInt8(ascii: "\""): return .string(try string())
            case UInt8(ascii: "t"): try literal("true"); return .bool(true)
            case UInt8(ascii: "f"): try literal("false"); return .bool(false)
            case UInt8(ascii: "n"): try literal("null"); return .null
            default: return .number(try number())
            }
        }

        mutating func literal(_ word: String) throws {
            let w = Array(word.utf8)
            guard i + w.count <= bytes.count, Array(bytes[i..<(i + w.count)]) == w else { throw fail("invalid literal") }
            i += w.count
        }

        mutating func object(depth: Int) throws -> JSON {
            i += 1
            var o = JSONObject()
            skipWhitespace()
            if i < bytes.count, bytes[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
            while true {
                skipWhitespace()
                guard i < bytes.count, bytes[i] == UInt8(ascii: "\"") else { throw fail("expected a member name") }
                let k = try string()
                skipWhitespace()
                guard i < bytes.count, bytes[i] == UInt8(ascii: ":") else { throw fail("expected ':'") }
                i += 1
                skipWhitespace()
                o[k] = try value(depth: depth + 1)
                skipWhitespace()
                guard i < bytes.count else { throw fail("unterminated object") }
                if bytes[i] == UInt8(ascii: ",") { i += 1; continue }
                if bytes[i] == UInt8(ascii: "}") { i += 1; return .object(o) }
                throw fail("expected ',' or '}'")
            }
        }

        mutating func array(depth: Int) throws -> JSON {
            i += 1
            var a: [JSON] = []
            skipWhitespace()
            if i < bytes.count, bytes[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
            while true {
                skipWhitespace()
                a.append(try value(depth: depth + 1))
                skipWhitespace()
                guard i < bytes.count else { throw fail("unterminated array") }
                if bytes[i] == UInt8(ascii: ",") { i += 1; continue }
                if bytes[i] == UInt8(ascii: "]") { i += 1; return .array(a) }
                throw fail("expected ',' or ']'")
            }
        }

        mutating func hex4() throws -> UInt16 {
            guard i + 4 <= bytes.count else { throw fail("invalid \\u escape") }
            var v: UInt16 = 0
            for _ in 0..<4 {
                let c = bytes[i]
                let d: UInt16
                switch c {
                case 0x30...0x39: d = UInt16(c - 0x30)
                case 0x41...0x46: d = UInt16(c - 0x41 + 10)
                case 0x61...0x66: d = UInt16(c - 0x61 + 10)
                default: throw fail("invalid \\u escape")
                }
                v = v << 4 | d
                i += 1
            }
            return v
        }

        mutating func string() throws -> String {
            i += 1
            var units: [UInt16] = []
            var raw: [UInt8] = []
            func flushRaw() {
                if !raw.isEmpty {
                    units.append(contentsOf: String(decoding: raw, as: UTF8.self).utf16)
                    raw.removeAll(keepingCapacity: true)
                }
            }
            while true {
                guard i < bytes.count else { throw fail("unterminated string") }
                let c = bytes[i]
                if c == UInt8(ascii: "\"") { i += 1; break }
                if c < 0x20 { throw fail("control character in string") }
                if c != UInt8(ascii: "\\") { raw.append(c); i += 1; continue }
                flushRaw()
                i += 1
                guard i < bytes.count else { throw fail("unterminated escape") }
                let e = bytes[i]
                i += 1
                switch e {
                case UInt8(ascii: "\""): units.append(0x22)
                case UInt8(ascii: "\\"): units.append(0x5C)
                case UInt8(ascii: "/"): units.append(0x2F)
                case UInt8(ascii: "b"): units.append(0x08)
                case UInt8(ascii: "f"): units.append(0x0C)
                case UInt8(ascii: "n"): units.append(0x0A)
                case UInt8(ascii: "r"): units.append(0x0D)
                case UInt8(ascii: "t"): units.append(0x09)
                case UInt8(ascii: "u"): units.append(try hex4())
                default: throw fail("invalid escape")
                }
            }
            flushRaw()
            // Lone surrogates cannot live in a Swift string: they become U+FFFD.
            return String(decoding: units, as: UTF16.self)
        }

        mutating func number() throws -> Double {
            let start = i
            if i < bytes.count, bytes[i] == UInt8(ascii: "-") { i += 1 }
            guard i < bytes.count, bytes[i] >= 0x30, bytes[i] <= 0x39 else { throw fail("invalid value") }
            if bytes[i] == 0x30 { i += 1 } else { while i < bytes.count, bytes[i] >= 0x30, bytes[i] <= 0x39 { i += 1 } }
            if i < bytes.count, bytes[i] == UInt8(ascii: ".") {
                i += 1
                guard i < bytes.count, bytes[i] >= 0x30, bytes[i] <= 0x39 else { throw fail("invalid number") }
                while i < bytes.count, bytes[i] >= 0x30, bytes[i] <= 0x39 { i += 1 }
            }
            if i < bytes.count, bytes[i] == UInt8(ascii: "e") || bytes[i] == UInt8(ascii: "E") {
                i += 1
                if i < bytes.count, bytes[i] == UInt8(ascii: "+") || bytes[i] == UInt8(ascii: "-") { i += 1 }
                guard i < bytes.count, bytes[i] >= 0x30, bytes[i] <= 0x39 else { throw fail("invalid number") }
                while i < bytes.count, bytes[i] >= 0x30, bytes[i] <= 0x39 { i += 1 }
            }
            let text = String(decoding: bytes[start..<i], as: UTF8.self)
            guard let d = Double(text) else { throw fail("invalid number") }
            // JSON.parse yields ±Infinity for overflowing literals; JSON cannot carry them back, so they read as such.
            return d
        }
    }
}

// ---------------------------------------------------------------- writing

public enum JSONWriter {
    public static func write(_ value: JSON) -> String {
        var out = ""
        write(value, into: &out)
        return out
    }

    static func write(_ value: JSON, into out: inout String) {
        switch value {
        case .null: out += "null"
        case .bool(let b): out += b ? "true" : "false"
        case .number(let d): out += d.isFinite ? JsNumber.toString(d) : "null"
        case .string(let s): quote(s, into: &out)
        case .array(let a):
            out += "["
            for (i, x) in a.enumerated() {
                if i > 0 { out += "," }
                write(x, into: &out)
            }
            out += "]"
        case .object(let o):
            out += "{"
            var first = true
            for (k, v) in o {
                if !first { out += "," }
                first = false
                quote(k, into: &out)
                out += ":"
                write(v, into: &out)
            }
            out += "}"
        }
    }

    private static let hexDigits = Array("0123456789abcdef")

    /// `JSON.stringify` string quoting (ES2019 well-formed).
    public static func quote(_ s: String, into out: inout String) {
        out += "\""
        for u in s.unicodeScalars {
            switch u {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if u.value < 0x20 {
                    out += "\\u00"
                    out.append(hexDigits[Int(u.value >> 4)])
                    out.append(hexDigits[Int(u.value & 15)])
                } else {
                    out.unicodeScalars.append(u)
                }
            }
        }
        out += "\""
    }

    public static func quote(_ s: String) -> String {
        var out = ""
        quote(s, into: &out)
        return out
    }
}

// ---------------------------------------------------------------- JSON Pointer (RFC 6901)

public enum Pointer {
    public static func escape(_ token: String) -> String {
        token.replacingOccurrences(of: "~", with: "~0").replacingOccurrences(of: "/", with: "~1")
    }

    public static func unescape(_ token: String) -> String {
        token.replacingOccurrences(of: "~1", with: "/").replacingOccurrences(of: "~0", with: "~")
    }

    /// Splits a JSON Pointer into unescaped reference tokens. "" → [].
    public static func parse(_ pointer: String) throws -> [String] {
        if pointer.isEmpty { return [] }
        guard pointer.hasPrefix("/") else { throw JSONParseError(message: "invalid JSON Pointer: \(pointer)", offset: 0) }
        return pointer.dropFirst().split(separator: "/", omittingEmptySubsequences: false).map { unescape(String($0)) }
    }

    /// Splits a JSON Pointer; an invalid pointer gives [""] (it resolves nowhere).
    public static func tokens(_ pointer: String) -> [String] { (try? parse(pointer)) ?? [""] }

    public static func format(_ tokens: [String]) -> String { tokens.map { "/" + escape($0) }.joined() }

    private static func isIndex(_ t: String) -> Bool {
        guard let f = t.utf8.first else { return false }
        if t == "0" { return true }
        return f != UInt8(ascii: "0") && t.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 }
    }

    /// Value at a pointer, or nil (undefined) when any step is missing.
    public static func get(_ doc: JSON?, _ pointer: String) -> JSON? {
        guard let tokens = try? parse(pointer) else { return nil }
        return get(doc, tokens: tokens)
    }

    public static func get(_ doc: JSON?, tokens: [String]) -> JSON? {
        var cur = doc
        for t in tokens {
            switch cur {
            case .array(let a)?:
                guard isIndex(t), let i = Int(t), i < a.count else { return nil }
                cur = a[i]
            case .object(let o)?:
                guard let v = o[t] else { return nil }
                cur = v
            default: return nil
            }
        }
        return cur
    }

    /// A copy of `doc` with `value` set at `pointer`, creating intermediate objects.
    public static func set(_ doc: JSONObject, _ pointer: String, _ value: JSON) -> JSONObject {
        let tokens = Self.tokens(pointer)
        guard !tokens.isEmpty, case .object(let o) = setIn(.object(doc), tokens, 0, value) else { return doc }
        return o
    }

    private static func setIn(_ cur: JSON?, _ tokens: [String], _ i: Int, _ value: JSON) -> JSON {
        let t = tokens[i]
        let last = i == tokens.count - 1
        if case .array(var list)? = cur, let idx = Int(t) {
            while list.count <= idx { list.append(.null) }
            let child: JSON? = (list[idx].isObject || list[idx].arrayValue != nil) ? list[idx] : nil
            list[idx] = last ? value : setIn(child, tokens, i + 1, value)
            return .array(list)
        }
        var map = cur?.objectValue ?? JSONObject()
        let existing = map[t]
        let child: JSON? = (existing?.isObject == true || existing?.arrayValue != nil) ? existing : nil
        map[t] = last ? value : setIn(child, tokens, i + 1, value)
        return .object(map)
    }

    /// True when `ancestor` equals `pointer` or is a prefix of it at a token boundary.
    public static func covers(_ ancestor: String, _ pointer: String) -> Bool {
        ancestor.isEmpty || pointer == ancestor || pointer.hasPrefix(ancestor + "/")
    }
}

// ---------------------------------------------------------------- JCS (RFC 8785)

/// String order of JCS (RFC 8785 §3.2.3): UTF-16 code units, which is also Kotlin's and JavaScript's natural order.
public func jcsLess(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }

public enum Jcs {
    /// RFC 8785 canonical JSON: members sorted by UTF-16 code units, ES number serialisation, no whitespace.
    public static func canonicalize(_ value: JSON) -> String {
        var out = ""
        write(value, into: &out)
        return out
    }

    private static func write(_ v: JSON, into out: inout String) {
        switch v {
        case .object(let o):
            out += "{"
            var first = true
            for k in o.keys.sorted(by: jcsLess) {
                if !first { out += "," }
                first = false
                JSONWriter.quote(k, into: &out)
                out += ":"
                write(o[k]!, into: &out)
            }
            out += "}"
        case .array(let a):
            out += "["
            for (i, x) in a.enumerated() {
                if i > 0 { out += "," }
                write(x, into: &out)
            }
            out += "]"
        default: JSONWriter.write(v, into: &out)
        }
    }
}

// ---------------------------------------------------------------- JavaScript conversions

/// `String(v)` of a JSON value as JavaScript writes it ("undefined" for an absent member).
public func jsString(_ e: JSON?) -> String {
    switch e {
    case nil: return "undefined"
    case .null?: return "null"
    case .string(let s)?: return s
    case .number(let d)?: return JsNumber.toString(d)
    case .bool(let b)?: return b ? "true" : "false"
    case .array(let a)?: return a.map { $0.isNull ? "" : jsString($0) }.joined(separator: ",")
    case .object?: return "[object Object]"
    }
}

/// `Number(v)` of a JSON value as JavaScript reads it.
public func jsNumber(_ e: JSON?) -> Double {
    switch e {
    case nil: return .nan
    case .null?: return 0
    case .number(let d)?: return d
    case .bool(let b)?: return b ? 1 : 0
    case .string(let s)?:
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return 0 }
        return Double(t) ?? .nan
    default: return .nan
    }
}

/// Kotlin's `(e as? JsonPrimitive)?.content ?: e.toString()`: the text of a primitive (a string without quotes), the
/// JSON text of anything else.
public func primitiveContent(_ e: JSON) -> String {
    switch e {
    case .string(let s): return s
    case .number(let d): return JsNumber.toString(d)
    case .bool(let b): return b ? "true" : "false"
    case .null: return "null"
    default: return e.stringify()
    }
}
