import Foundation

/// License message and response formats (§S6.4 steps 3 and 6; port of packages/js/core/src/drm/formats.ts): JSON request
/// templates, JSON response unwrapping, ClearKey requests and JWK sets, PlayReady key messages, Retry-After. The rules made
/// exact are the TypeScript module's (WEB-2).
public struct LicenseFormatError: Error, CustomStringConvertible {
    public let description: String
}

/// Result of unwrapping a licence response.
public struct UnwrappedLicense: Sendable {
    public let license: [UInt8]
    public var policyMaxHeight: Double?
    public var fingerprintToken: String?
    public var overlays: [JSON]?
}

public enum DrmFormats {
    /// Maximum delay honoured for Retry-After (§S6.4 step 5).
    public static let retryAfterMaxMs = 30000.0

    /// Statuses the pipeline retries: network errors (0), 408, 429 and 5xx.
    public static func isRetryable(_ status: Int) -> Bool { status == 0 || status == 408 || status == 429 || (500...599).contains(status) }

    private static func isDigits(_ s: String) -> Bool { !s.isEmpty && s.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 } }

    /// Retry-After (delta-seconds or HTTP-date) in ms, capped at 30 s; nil when absent or invalid.
    public static func retryAfterMs(_ headers: StringMap, _ wallNow: Double) -> Double? {
        guard let v = headers.keys.last(where: { $0.lowercased() == "retry-after" }).flatMap({ headers[$0] })?.trimmingCharacters(in: .whitespaces) else { return nil }
        let ms: Double
        if isDigits(v) {
            ms = (Double(v) ?? 0) * 1000
        } else {
            guard let t = Time.parseHttpDate(v) else { return nil }
            ms = max(0, t - wallNow)
        }
        return min(retryAfterMaxMs, max(0, ms))
    }

    /// String leaves of a JSON template, depth first.
    public static func templateStrings(_ t: JSON) -> [String] {
        var out: [String] = []
        func walk(_ x: JSON) {
            switch x {
            case .string(let s): out.append(s)
            case .array(let a): a.forEach(walk)
            case .object(let o): o.values.forEach(walk)
            default: break
            }
        }
        walk(t)
        return out
    }

    /// The template with its string leaves replaced, in walk order, by `values`.
    public static func fillTemplate(_ t: JSON, _ values: [String]) -> JSON {
        var i = 0
        func walk(_ x: JSON) -> JSON {
            switch x {
            case .string:
                let v = i < values.count ? values[i] : ""
                i += 1
                return .string(v)
            case .array(let a): return .array(a.map(walk))
            case .object(let o): return .object(o.mapValues(walk))
            default: return x
            }
        }
        return walk(t)
    }

    /// Value at a dot path, or nil.
    public static func atDotPath(_ doc: JSON?, _ path: String) -> JSON? {
        var cur = doc
        for seg in path.split(separator: ".", omittingEmptySubsequences: false).map(String.init) {
            if case .array(let a)? = cur, isDigits(seg) {
                guard let i = Int(seg), i < a.count else { return nil }
                cur = a[i]
            } else if case .object(let o)? = cur, let v = o[seg] {
                cur = v
            } else {
                return nil
            }
        }
        return cur
    }

    /// §S6.4 step 6: raw, or JSON with path + encoding and the op.* extensions.
    public static func unwrapLicense(_ body: [UInt8], _ response: JSONObject) throws -> UnwrappedLicense {
        if response["format"]?.stringValue != "json" { return UnwrappedLicense(license: body) }
        guard let doc = try? JSONParser.parse(Encoding.text(body)) else { throw LicenseFormatError(description: "license response is not JSON") }
        let path = response["path"]?.stringValue ?? ""
        let v = path.isEmpty ? nil : atDotPath(doc, path)
        let encoding = response["encoding"]?.stringValue ?? "base64"
        let license: [UInt8]
        if case .string(let s)? = v {
            license = try decode(s, encoding)
        } else if let v, v.arrayValue != nil || v.objectValue != nil, encoding == "raw" {
            license = Encoding.utf8(v.stringify())
        } else {
            throw LicenseFormatError(description: "license response has no \(encoding) string at \(path.isEmpty ? "(no path)" : path)")
        }
        let maxHeight = atDotPath(doc, "op.policy.maxHeight")?.numberValue.flatMap { $0 > 0 ? $0 : nil }
        let token = atDotPath(doc, "op.fingerprintToken")?.stringValue
        let overlays = atDotPath(doc, response["overlaysPath"]?.stringValue ?? "op.overlays")?.arrayValue
        return UnwrappedLicense(license: license, policyMaxHeight: maxHeight, fingerprintToken: token, overlays: overlays)
    }

    private static func decode(_ value: String, _ encoding: String) throws -> [UInt8] {
        switch encoding {
        case "hex":
            guard value.count % 2 == 0, let b = try? Encoding.fromHex(value) else { throw LicenseFormatError(description: "license is not hex") }
            return b
        case "raw": return Encoding.utf8(value)
        default:
            let clean = String(value.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) })
            guard let b = try? Encoding.base64Decode(clean) else { throw LicenseFormatError(description: "license is not \(encoding)") }
            return b
        }
    }

    /// Key IDs (base64url) and type of a ClearKey licence request, or nil.
    public static func clearKeyRequestKids(_ message: [UInt8]) -> ([String], String)? {
        guard let doc = (try? JSONParser.parse(Encoding.text(message)))?.objectValue, let kidsArr = doc["kids"]?.arrayValue else { return nil }
        var kids: [String] = []
        for k in kidsArr {
            guard let s = k.stringValue else { continue }
            guard let bytes = try? Encoding.base64Decode(s) else { return nil }
            kids.append(Encoding.base64url(bytes))
        }
        return (kids, doc["type"]?.stringValue ?? "temporary")
    }

    /// A ClearKey JWK set for the requested key IDs from known keys (base64url); returns the licence and the keys found.
    public static func clearKeyLicense(_ kids: [String], _ keys: StringMap, _ type: String = "temporary") -> ([UInt8], Int) {
        var norm = StringMap()
        for (k, v) in keys {
            guard let kb = try? Encoding.base64Decode(k), let vb = try? Encoding.base64Decode(v) else { continue }
            norm[Encoding.base64url(kb)] = Encoding.base64url(vb)
        }
        var out: [JSONObject] = []
        for kid in kids {
            guard let k = norm[kid] else { continue }
            if out.contains(where: { $0["kid"]?.stringValue == kid }) { continue }
            out.append(["kty": "oct", "kid": .string(kid), "k": .string(k)])
        }
        let doc: JSON = ["keys": .array(out.map { .object($0) }), "type": .string(type)]
        return (Encoding.utf8(doc.stringify()), out.count)
    }

    /// Lower-case hex of a key ID given in hex (with or without dashes) or base64(url).
    public static func kidHex(_ kid: String) -> String {
        let u = kid.utf8
        if (32...36).contains(u.count) && u.allSatisfy({ ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x46) || ($0 >= 0x61 && $0 <= 0x66) || $0 == 0x2D }) {
            return kid.replacingOccurrences(of: "-", with: "").lowercased()
        }
        if let b = try? Encoding.base64Decode(kid) { return Encoding.hex(b) }
        return kid.lowercased()
    }

    private static let challengeRe = try! JSRegex("<Challenge[^>]*>([\\s\\S]*?)</Challenge>")
    private static let headerRe = try! JSRegex("<HttpHeader>\\s*<name>([\\s\\S]*?)</name>\\s*<value>([\\s\\S]*?)</value>\\s*</HttpHeader>")

    /// EME PlayReady key message → (challenge body, HttpHeaders), or nil when it is not one.
    public static func unpackPlayReady(_ message: [UInt8]) -> ([UInt8], StringMap)? {
        if message.count < 4 { return nil }
        var units: [UInt16] = []
        var i = 0
        while i + 1 < message.count {
            units.append(UInt16(message[i]) | UInt16(message[i + 1]) << 8)
            i += 2
        }
        let text = String(decoding: units, as: UTF16.self)
        guard text.contains("PlayReadyKeyMessage"), let ch = challengeRe.firstMatch(text), let inner = ch[1] else { return nil }
        guard let body = try? Encoding.base64Decode(inner.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        var headers = StringMap()
        for m in headerRe.allMatches(text) {
            headers[(m[1] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)] = (m[2] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return (body, headers)
    }

    /// Content-Type default per key system for raw licence bodies (§S6.4 step 3).
    public static func defaultContentType(_ keySystem: String) -> String {
        switch keySystem {
        case "clearkey": return "application/json"
        case "playready": return "text/xml; charset=utf-8"
        default: return "application/octet-stream"
        }
    }

    private static let hostRe = try! JSRegex("^[a-zA-Z][a-zA-Z0-9+.-]*://([^/?#@]*@)?([^/?#]+)")

    /// Host (with port) of a URL, or nil.
    public static func urlHost(_ url: String) -> String? { hostRe.firstMatch(url)?[2]?.lowercased() }

    /// Merges header maps; later maps win, names compared case-insensitively.
    public static func mergeHeaders(_ maps: StringMap...) -> StringMap {
        var out = StringMap()
        for m in maps {
            for (k, v) in m {
                for existing in out.keys where existing.lowercased() == k.lowercased() { out[existing] = nil }
                out[k] = v
            }
        }
        return out
    }
}
