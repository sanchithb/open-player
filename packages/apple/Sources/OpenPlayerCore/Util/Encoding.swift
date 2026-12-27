import Foundation

/// Byte and text encodings used by the spec (port of packages/js/core/src/util/encoding.ts and the Kotlin `Encoding`).
public enum Encoding {
    /// UTF-8 of a string (Swift strings hold no lone surrogates, so this equals WHATWG TextEncoder's output).
    public static func utf8(_ text: String) -> [UInt8] { Array(text.utf8) }

    /// Text of UTF-8 bytes; malformed sequences become U+FFFD (as TextDecoder does).
    public static func text(_ bytes: [UInt8]) -> String { String(decoding: bytes, as: UTF8.self) }

    /// Number of Unicode code points (fixed text metrics count code points, §S19.2).
    public static func codePointLength(_ text: String) -> Int { text.unicodeScalars.count }

    /// The code points of a string as strings (JavaScript `[...s]`).
    public static func codePoints(_ text: String) -> [String] { text.unicodeScalars.map { String($0) } }

    private static let hexDigits: [Character] = Array("0123456789abcdef")

    /// Lower-case hexadecimal (§S4.5 |sha256).
    public static func hex(_ bytes: [UInt8]) -> String {
        var s = ""
        s.reserveCapacity(bytes.count * 2)
        for b in bytes {
            s.append(hexDigits[Int(b >> 4)])
            s.append(hexDigits[Int(b & 15)])
        }
        return s
    }

    public struct InvalidEncoding: Error, CustomStringConvertible {
        public let description: String
    }

    public static func fromHex(_ hex: String) throws -> [UInt8] {
        let u = Array(hex.utf8)
        guard u.count % 2 == 0 else { throw InvalidEncoding(description: "invalid hex") }
        func v(_ c: UInt8) throws -> UInt8 {
            switch c {
            case 0x30...0x39: return c - 0x30
            case 0x41...0x46: return c - 0x41 + 10
            case 0x61...0x66: return c - 0x61 + 10
            default: throw InvalidEncoding(description: "invalid hex")
            }
        }
        var out: [UInt8] = []
        out.reserveCapacity(u.count / 2)
        var i = 0
        while i < u.count {
            out.append(try v(u[i]) << 4 | v(u[i + 1]))
            i += 2
        }
        return out
    }

    private static let b32: [Character] = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")

    /// RFC 4648 §6 base32, upper case, without padding (device.idShort, §S4.5; support codes, §S13.1).
    public static func base32(_ bytes: [UInt8]) -> String {
        var s = ""
        var buffer = 0
        var bits = 0
        for b in bytes {
            buffer = (buffer << 8) | Int(b)
            bits += 8
            while bits >= 5 {
                s.append(b32[(buffer >> (bits - 5)) & 31])
                bits -= 5
            }
            buffer &= (1 << bits) - 1
        }
        if bits > 0 { s.append(b32[(buffer << (5 - bits)) & 31]) }
        return s
    }

    private static let b64: [Character] = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")

    /// RFC 4648 §4 base64 with padding.
    public static func base64(_ bytes: [UInt8]) -> String {
        var s = ""
        var i = 0
        while i < bytes.count {
            let b0 = Int(bytes[i])
            let b1 = i + 1 < bytes.count ? Int(bytes[i + 1]) : 0
            let b2 = i + 2 < bytes.count ? Int(bytes[i + 2]) : 0
            let n = (b0 << 16) | (b1 << 8) | b2
            s.append(b64[(n >> 18) & 63])
            s.append(b64[(n >> 12) & 63])
            s.append(i + 1 < bytes.count ? b64[(n >> 6) & 63] : "=")
            s.append(i + 2 < bytes.count ? b64[n & 63] : "=")
            i += 3
        }
        return s
    }

    /// RFC 4648 §5 base64url without padding (§S4.5 |base64url).
    public static func base64url(_ bytes: [UInt8]) -> String {
        var s = base64(bytes).replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        while s.hasSuffix("=") { s.removeLast() }
        return s
    }

    /// Decodes base64 or base64url, with or without padding.
    public static func base64Decode(_ text: String) throws -> [UInt8] {
        var clean = Array(text.utf8).map { c -> UInt8 in
            if c == UInt8(ascii: "-") { return UInt8(ascii: "+") }
            if c == UInt8(ascii: "_") { return UInt8(ascii: "/") }
            return c
        }
        while clean.last == UInt8(ascii: "=") { clean.removeLast() }
        var out: [UInt8] = []
        var buffer = 0
        var bits = 0
        for c in clean {
            let v: Int
            switch c {
            case 0x41...0x5A: v = Int(c) - 0x41
            case 0x61...0x7A: v = Int(c) - 0x61 + 26
            case 0x30...0x39: v = Int(c) - 0x30 + 52
            case UInt8(ascii: "+"): v = 62
            case UInt8(ascii: "/"): v = 63
            default: throw InvalidEncoding(description: "invalid base64")
            }
            buffer = (buffer << 6) | v
            bits += 6
            if bits >= 8 {
                out.append(UInt8((buffer >> (bits - 8)) & 0xFF))
                bits -= 8
            }
            buffer &= (1 << bits) - 1
        }
        return out
    }

    private static let upperHex: [Character] = Array("0123456789ABCDEF")

    /// Percent-encodes a string as a URI component (§S4.5): RFC 3986 unreserved characters (A–Z a–z 0–9 - . _ ~)
    /// are kept, every other UTF-8 byte becomes %XX with upper-case hex (unlike encodeURIComponent, ! ' ( ) * too).
    public static func encodeUriComponentStrict(_ text: String) -> String {
        var s = ""
        for b in text.utf8 {
            let unreserved = (0x41...0x5A).contains(b) || (0x61...0x7A).contains(b) || (0x30...0x39).contains(b) || b == 0x2D || b == 0x2E || b == 0x5F || b == 0x7E
            if unreserved {
                s.unicodeScalars.append(Unicode.Scalar(b))
            } else {
                s.append("%")
                s.append(upperHex[Int(b >> 4)])
                s.append(upperHex[Int(b & 15)])
            }
        }
        return s
    }

    /// decodeURIComponent: %XX sequences decoded as UTF-8, '+' kept.
    public static func decodeUriComponent(_ text: String) -> String {
        if !text.contains("%") { return text }
        let u = Array(text.utf8)
        var out: [UInt8] = []
        var i = 0
        while i < u.count {
            if u[i] == UInt8(ascii: "%"), i + 2 < u.count, let v = try? fromHex(String(decoding: u[(i + 1)...(i + 2)], as: UTF8.self)) {
                out.append(v[0])
                i += 3
            } else {
                out.append(u[i])
                i += 1
            }
        }
        return String(decoding: out, as: UTF8.self)
    }

    /// True when the bytes are valid UTF-8.
    public static func isValidUtf8(_ bytes: [UInt8]) -> Bool {
        var it = bytes.makeIterator()
        var decoder = UTF8()
        while true {
            switch decoder.decode(&it) {
            case .scalarValue: continue
            case .emptyInput: return true
            case .error: return false
            }
        }
    }
}

/// SHA-256 and the stable buckets of §S1 (port of util/stable-bucket.ts).
public enum Digest {
    public static func sha256(_ data: [UInt8]) -> [UInt8] { SHA256Hasher.hash(data) }

    public static func sha256(_ text: String) -> [UInt8] { sha256(Encoding.utf8(text)) }

    /// Lower-case hex SHA-256 of the UTF-8 bytes of `text` (§S4.5 |sha256).
    public static func sha256Hex(_ text: String) -> String { Encoding.hex(sha256(text)) }

    /// The unsigned big-endian 32-bit integer formed by the first four digest bytes.
    public static func bucketWord(_ digest: [UInt8]) -> UInt32 {
        UInt32(digest[0]) << 24 | UInt32(digest[1]) << 16 | UInt32(digest[2]) << 8 | UInt32(digest[3])
    }

    /// b mod 100 for the key: a value in 0..99 (§S1 stable buckets).
    public static func bucketOf(_ key: String) -> Int { Int(bucketWord(sha256(key)) % 100) }

    /// True when the key falls inside a `percent` rollout (0 never, 100 always).
    public static func inBucket(_ key: String, _ percent: Double) -> Bool {
        if percent >= 100 { return true }
        if percent <= 0 { return false }
        return Double(bucketOf(key)) < percent
    }

    /// device.idShort: the first 12 characters of base32(sha256(id)) (§S4.5).
    public static func deviceIdShort(_ deviceId: String) -> String { String(Encoding.base32(sha256(deviceId)).prefix(12)) }

    /// Support-code suffix (§S13.1): first 4 base32 characters of SHA-256 of the lower-case id.
    public static func supportSuffix(_ id: String) -> String { String(Encoding.base32(sha256(id.lowercased())).prefix(4)) }
}

/// FIPS 180-4 SHA-256 in plain Swift (no platform dependency, identical on every OS).
enum SHA256Hasher {
    private static let k: [UInt32] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]

    static func hash(_ message: [UInt8]) -> [UInt8] {
        var h: [UInt32] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
        var data = message
        let bitLength = UInt64(message.count) &* 8
        data.append(0x80)
        while data.count % 64 != 56 { data.append(0) }
        for i in (0..<8).reversed() { data.append(UInt8(truncatingIfNeeded: bitLength >> (UInt64(i) * 8))) }
        var w = [UInt32](repeating: 0, count: 64)
        var chunk = 0
        while chunk < data.count {
            for i in 0..<16 {
                let b = chunk + i * 4
                w[i] = UInt32(data[b]) << 24 | UInt32(data[b + 1]) << 16 | UInt32(data[b + 2]) << 8 | UInt32(data[b + 3])
            }
            for i in 16..<64 {
                let s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3)
                let s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10)
                w[i] = w[i - 16] &+ s0 &+ w[i - 7] &+ s1
            }
            var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7]
            for i in 0..<64 {
                let s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
                let ch = (e & f) ^ (~e & g)
                let t1 = hh &+ s1 &+ ch &+ k[i] &+ w[i]
                let s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
                let maj = (a & b) ^ (a & c) ^ (b & c)
                let t2 = s0 &+ maj
                hh = g
                g = f
                f = e
                e = d &+ t1
                d = c
                c = b
                b = a
                a = t1 &+ t2
            }
            h[0] = h[0] &+ a; h[1] = h[1] &+ b; h[2] = h[2] &+ c; h[3] = h[3] &+ d
            h[4] = h[4] &+ e; h[5] = h[5] &+ f; h[6] = h[6] &+ g; h[7] = h[7] &+ hh
            chunk += 64
        }
        var out: [UInt8] = []
        out.reserveCapacity(32)
        for v in h { out += [UInt8(v >> 24), UInt8(truncatingIfNeeded: v >> 16), UInt8(truncatingIfNeeded: v >> 8), UInt8(truncatingIfNeeded: v)] }
        return out
    }

    private static func rotr(_ x: UInt32, _ n: UInt32) -> UInt32 { (x >> n) | (x << (32 - n)) }
}
