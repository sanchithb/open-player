import Foundation

/// Version comparison for device conditions (§S4.4, Appendix C3; port of util/version.ts): dot-separated decimal
/// components compared numerically from the left, missing components counting as 0. A version is read up to its first
/// character that is neither a digit nor a dot; a version that does not start with a digit cannot be compared, which
/// makes every comparison false.
public enum Versions {
    public static func components(_ version: String) -> [Double]? {
        let t = version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = t.unicodeScalars.first, ("0"..."9").contains(first) else { return nil }
        let lead = String(t.unicodeScalars.prefix { ("0"..."9").contains($0) || $0 == "." })
        return lead.split(separator: ".", omittingEmptySubsequences: false).map { $0.isEmpty ? 0 : Double($0) ?? 0 }
    }

    /// -1, 0 or 1; nil when either version cannot be compared.
    public static func compare(_ a: String, _ b: String) -> Int? {
        guard let x = components(a), let y = components(b) else { return nil }
        for i in 0..<max(x.count, y.count) {
            let d = (i < x.count ? x[i] : 0) - (i < y.count ? y[i] : 0)
            if d != 0 { return d < 0 ? -1 : 1 }
        }
        return 0
    }

    public static let operators = ["lt", "lte", "gt", "gte", "eq"]

    /// Every operator present in `cond` must hold; at least one must be present.
    public static func matches(_ actual: String, _ cond: [String: String]) -> Bool {
        var any = false
        for op in operators {
            guard let ref = cond[op] else { continue }
            any = true
            guard let c = compare(actual, ref) else { return false }
            let ok: Bool
            switch op {
            case "lt": ok = c < 0
            case "lte": ok = c <= 0
            case "gt": ok = c > 0
            case "gte": ok = c >= 0
            default: ok = c == 0
            }
            if !ok { return false }
        }
        return any
    }
}

/// Identifiers (§S1: UUIDv7 for events, sessions, batches) from the platform CSPRNG, never the seeded generator.
public enum Ids {
    /// Platform CSPRNG bytes (SystemRandomNumberGenerator: arc4random, getrandom or BCryptGenRandom).
    public static func randomBytes(_ n: Int) -> [UInt8] {
        var g = SystemRandomNumberGenerator()
        return (0..<n).map { _ in UInt8.random(in: 0...255, using: &g) }
    }

    /// Lower-case UUID version 7 (RFC 9562) from a wall-clock time in ms and CSPRNG bits.
    public static func uuidv7(_ epochMs: Double) -> String {
        uuidv7(epochMs, Ids.randomBytes)
    }

    /// Lower-case UUID version 7 (RFC 9562) from a wall-clock time in ms and the given CSPRNG.
    public static func uuidv7(_ epochMs: Double, _ randomBytes: (Int) -> [UInt8]) -> String {
        var b = [UInt8](repeating: 0, count: 16)
        let rnd = randomBytes(10)
        var t = UInt64(max(0, epochMs.rounded(.down)))
        for i in stride(from: 5, through: 0, by: -1) {
            b[i] = UInt8(t % 256)
            t /= 256
        }
        b[6] = 0x70 | (rnd[0] & 0x0F)
        b[7] = rnd[1]
        b[8] = 0x80 | (rnd[2] & 0x3F)
        for i in 0..<7 { b[9 + i] = rnd[3 + i] }
        return format(b)
    }

    /// Lower-case UUID version 4 from 16 random bytes (§S4.5 ${uuid}).
    public static func uuidv4(_ bytes: [UInt8]) -> String {
        var b = Array(bytes.prefix(16))
        while b.count < 16 { b.append(0) }
        b[6] = (b[6] & 0x0F) | 0x40
        b[8] = (b[8] & 0x3F) | 0x80
        return format(b)
    }

    private static func format(_ b: [UInt8]) -> String {
        let h = Array(Encoding.hex(b))
        return String(h[0..<8]) + "-" + String(h[8..<12]) + "-" + String(h[12..<16]) + "-" + String(h[16..<20]) + "-" + String(h[20...])
    }
}

/// Wall-clock formatting (§S1: ISO-8601 UTC with milliseconds), without Foundation date formatters.
public enum Time {
    /// `new Date(ms).toISOString()`: the time value is truncated to whole milliseconds.
    public static func isoMs(_ epochMs: Double) -> String {
        let ms = Int64(epochMs >= 0 ? epochMs.rounded(.down) : epochMs.rounded(.up))
        var days = ms / 86_400_000
        var rem = ms % 86_400_000
        if rem < 0 {
            rem += 86_400_000
            days -= 1
        }
        let (y, m, d) = civil(fromDays: days)
        let h = rem / 3_600_000
        let mi = (rem / 60_000) % 60
        let s = (rem / 1000) % 60
        let milli = rem % 1000
        let year = y >= 0 && y <= 9999 ? pad(y, 4) : (y < 0 ? "-" + pad(-y, 6) : "+" + pad(y, 6))
        return "\(year)-\(pad(m, 2))-\(pad(d, 2))T\(pad(h, 2)):\(pad(mi, 2)):\(pad(s, 2)).\(pad(milli, 3))Z"
    }

    private static func pad(_ v: Int64, _ n: Int) -> String {
        let s = String(v)
        return s.count >= n ? s : String(repeating: "0", count: n - s.count) + s
    }

    /// Howard Hinnant's civil_from_days.
    static func civil(fromDays z0: Int64) -> (Int64, Int64, Int64) {
        let z = z0 + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365
        let y = yoe + era * 400
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let d = doy - (153 * mp + 2) / 5 + 1
        let m = mp < 10 ? mp + 3 : mp - 9
        return (m <= 2 ? y + 1 : y, m, d)
    }

    /// Howard Hinnant's days_from_civil.
    static func days(fromCivil y0: Int64, _ m: Int64, _ d: Int64) -> Int64 {
        let y = m <= 2 ? y0 - 1 : y0
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }

    private static let isoPattern = try! NSRegularExpression(
        pattern: "^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})(?::(\\d{2})(?:[.,](\\d{1,9}))?)?(Z|z|[+-]\\d{2}:?\\d{2})$")

    /// `Date.parse` for the ISO-8601 forms the harness uses; nil when the text is not a date-time.
    public static func parseIso(_ text: String) -> Double? {
        let ns = text as NSString
        guard let m = isoPattern.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        func g(_ i: Int) -> String? {
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }
        guard let y = Int64(g(1)!), let mo = Int64(g(2)!), let d = Int64(g(3)!), let h = Int64(g(4)!), let mi = Int64(g(5)!) else { return nil }
        let s = Int64(g(6) ?? "0") ?? 0
        guard (1...12).contains(mo), (1...31).contains(d), h <= 24, mi <= 59, s <= 60 else { return nil }
        var ms = Double(days(fromCivil: y, mo, d)) * 86_400_000 + Double(h * 3_600_000 + mi * 60_000 + s * 1000)
        if let frac = g(7) {
            let digits = String(frac.prefix(3)).padding(toLength: 3, withPad: "0", startingAt: 0)
            ms += Double(Int(digits) ?? 0)
        }
        let zone = g(8)!
        if zone != "Z" && zone != "z" {
            let sign: Double = zone.hasPrefix("-") ? -1 : 1
            let digits = zone.dropFirst().replacingOccurrences(of: ":", with: "")
            let oh = Double(digits.prefix(2)) ?? 0
            let om = Double(digits.suffix(2)) ?? 0
            ms -= sign * (oh * 3_600_000 + om * 60_000)
        }
        return ms
    }

    private static let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
    private static let httpDatePattern = try! NSRegularExpression(
        pattern: "^(?:[A-Za-z]{3},\\s*)?(\\d{1,2})\\s+([A-Za-z]{3})\\s+(\\d{4})\\s+(\\d{2}):(\\d{2})(?::(\\d{2}))?\\s+(GMT|UT|UTC|Z|[+-]\\d{4})$")

    /// RFC 1123 HTTP-date (`Sun, 06 Nov 1994 08:49:37 GMT`) as epoch ms; nil when it does not parse.
    public static func parseHttpDate(_ text: String) -> Double? {
        let ns = text as NSString
        guard let m = httpDatePattern.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        func g(_ i: Int) -> String? {
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }
        guard let d = Int64(g(1)!), let mi = months.firstIndex(of: g(2)!.lowercased()), let y = Int64(g(3)!),
              let h = Int64(g(4)!), let min = Int64(g(5)!) else { return nil }
        let s = Int64(g(6) ?? "0") ?? 0
        var ms = Double(days(fromCivil: y, Int64(mi + 1), d)) * 86_400_000 + Double(h * 3_600_000 + min * 60_000 + s * 1000)
        let zone = g(7)!
        if zone.hasPrefix("+") || zone.hasPrefix("-") {
            let sign: Double = zone.hasPrefix("-") ? -1 : 1
            let oh = Double(zone.dropFirst().prefix(2)) ?? 0
            let om = Double(zone.suffix(2)) ?? 0
            ms -= sign * (oh * 3_600_000 + om * 60_000)
        }
        return ms
    }
}

/// A regular expression with ECMAScript-like search semantics over UTF-16 (NSRegularExpression, ICU), compiled once.
/// Patterns from configurations and vectors use the portable subset of §S4.4 (C26).
public final class JSRegex: @unchecked Sendable {
    public let pattern: String
    private let re: NSRegularExpression

    public init(_ pattern: String, caseInsensitive: Bool = false) throws {
        self.pattern = pattern
        self.re = try NSRegularExpression(pattern: pattern, options: caseInsensitive ? [.caseInsensitive] : [])
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var cache: [String: JSRegex?] = [:]

    /// A cached compiled pattern; nil when it does not compile.
    public static func cached(_ pattern: String) -> JSRegex? {
        lock.lock()
        defer { lock.unlock() }
        if let hit = cache[pattern] { return hit }
        let r = try? JSRegex(pattern)
        cache[pattern] = r
        return r
    }

    /// `RegExp.prototype.test` (search semantics).
    public func test(_ text: String) -> Bool {
        re.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) != nil
    }

    /// Capture groups of the first match (index 0 = the whole match; nil for groups that did not take part).
    public func firstMatch(_ text: String) -> [String?]? {
        let ns = text as NSString
        guard let m = re.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (0..<m.numberOfRanges).map { i in
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }
    }

    /// Every match's capture groups.
    public func allMatches(_ text: String) -> [[String?]] {
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { m in
            (0..<m.numberOfRanges).map { i in
                let r = m.range(at: i)
                return r.location == NSNotFound ? nil : ns.substring(with: r)
            }
        }
    }

    /// Replaces every match with the result of `transform` (given the capture groups).
    public func replace(_ text: String, _ transform: ([String?]) -> String) -> String {
        let ns = text as NSString
        var out = ""
        var last = 0
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            let groups: [String?] = (0..<m.numberOfRanges).map { i in
                let r = m.range(at: i)
                return r.location == NSNotFound ? nil : ns.substring(with: r)
            }
            out += transform(groups)
            last = m.range.location + m.range.length
        }
        out += ns.substring(from: last)
        return out
    }
}
