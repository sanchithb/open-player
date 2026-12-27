/// ECMAScript Number::toString (ECMA-262 §6.1.6.1.20) for doubles, so that numbers written into macro values,
/// canonical JSON (JCS, RFC 8785 §3.2.2.3) and harness messages are spelled exactly as the TypeScript reference
/// writes them ("1920", "596.48", "1e+21", "1.5e-7").
///
/// The digits are those of Swift's `description`, which is the shortest decimal that rounds back to the same double
/// (the closest one when several are equally short), exactly the digits ECMAScript requires; only the layout
/// (plain, fixed or exponent form) is re-done with the ECMAScript rules.
public enum JsNumber {
    public static func toString(_ value: Double) -> String {
        if value.isNaN { return "NaN" }
        if value == 0 { return "0" }
        if value.isInfinite { return value > 0 ? "Infinity" : "-Infinity" }
        if value < 0 { return "-" + toString(-value) }
        // Integers below 2^53 print without a fraction and never need the exponent form below 1e21.
        if value < 9.007199254740992e15, value == value.rounded(.down) { return String(Int64(value)) }
        let (digits, n) = shortestDigits(value)
        let k = digits.count
        if k <= n && n <= 21 { return digits + String(repeating: "0", count: n - k) }
        if 0 < n && n <= 21 {
            let i = digits.index(digits.startIndex, offsetBy: n)
            return String(digits[..<i]) + "." + String(digits[i...])
        }
        if -6 < n && n <= 0 { return "0." + String(repeating: "0", count: -n) + digits }
        let e = n - 1
        let sign = e >= 0 ? "+" : "-"
        if k == 1 { return digits + "e" + sign + String(abs(e)) }
        return String(digits.first!) + "." + String(digits.dropFirst()) + "e" + sign + String(abs(e))
    }

    /// Shortest digit string s (no leading or trailing zeros) and exponent n with value = 0.s × 10^n
    /// (ECMAScript's s × 10^(n − k)), for a finite value > 0.
    static func shortestDigits(_ value: Double) -> (String, Int) {
        // Swift's description: "596.48", "1e+21", "1.5e-07", "5e-324", "100.0", "1.2345678901234568e+20".
        let text = value.description
        var mantissa = Substring(text)
        var exp = 0
        if let e = text.firstIndex(where: { $0 == "e" || $0 == "E" }) {
            mantissa = text[..<e]
            exp = Int(text[text.index(after: e)...]) ?? 0
        }
        var intPart = Substring(mantissa)
        var fracPart: Substring = ""
        if let dot = mantissa.firstIndex(of: ".") {
            intPart = mantissa[..<dot]
            fracPart = mantissa[mantissa.index(after: dot)...]
        }
        var digits = String(intPart) + String(fracPart)
        // value = digits × 10^(exp − len(frac)) → n = len(digits) + exp − len(frac), before trimming.
        var n = digits.count + exp - fracPart.count
        while digits.hasPrefix("0") && digits.count > 1 {
            digits.removeFirst()
            n -= 1
        }
        while digits.hasSuffix("0") && digits.count > 1 { digits.removeLast() }
        return (digits, n)
    }
}

extension Double {
    /// Kotlin's `Double.toInt()`: truncates toward zero, NaN is 0, values beyond the 32-bit range clamp to it.
    public var toInt: Int {
        if isNaN { return 0 }
        if self >= 2_147_483_647 { return 2_147_483_647 }
        if self <= -2_147_483_648 { return -2_147_483_648 }
        return Int(self.rounded(.towardZero))
    }
}
