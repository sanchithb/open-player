import Foundation

/// Overlay geometry (§S1 lengths, §S7.8 definitions, §S19.2 fixed text metrics; port of
/// packages/js/core/src/overlay/geometry.ts). Coordinates are logical pixels of the view, origin top-left.
public struct Rect: Sendable, Equatable {
    public var x: Double
    public var y: Double
    public var w: Double
    public var h: Double
    public init(_ x: Double, _ y: Double, _ w: Double, _ h: Double) {
        self.x = x
        self.y = y
        self.w = w
        self.h = h
    }
}

public struct Size: Sendable, Equatable {
    public var width: Double
    public var height: Double
    public init(_ width: Double, _ height: Double) {
        self.width = width
        self.height = height
    }
}

public struct BoxSize: Sendable, Equatable {
    public var w: Double
    public var h: Double
    public init(_ w: Double, _ h: Double) {
        self.w = w
        self.h = h
    }
}

/// A §S1 length: a number (reference pixels) or a string "<n>px", "<n>%", "<n>vh", "<n>vw".
public enum Length: Sendable, Equatable {
    case px(Double)
    case text(String)

    public static func of(_ e: JSON?) -> Length? {
        switch e {
        case .string(let s)?: return .text(s)
        case .number(let d)?: return .px(d)
        default: return nil
        }
    }
}

public struct InvalidLength: Error, CustomStringConvertible {
    public let description: String
}

public enum Geometry {
    public static let safeAreaFactor: [String: Double] = ["graphics": 0.9, "action": 0.93, "full": 1.0]

    /// videoContentRect (§S7.8): contain → s = min(W/w, H/h), content w·s × h·s centred in the view; cover →
    /// s = max(W/w, H/h), the centred content intersected with the view; fill → the view. Without a natural size
    /// (before the first frame) it equals the view.
    public static func videoContentRect(_ view: Size, _ natural: Size?, _ mode: String) -> Rect {
        let w = view.width
        let h = view.height
        guard let natural, natural.width > 0, natural.height > 0, mode != "fill" else { return Rect(0, 0, w, h) }
        let s = mode == "contain" ? min(w / natural.width, h / natural.height) : max(w / natural.width, h / natural.height)
        let cw = natural.width * s
        let ch = natural.height * s
        let content = Rect((w - cw) / 2, (h - ch) / 2, cw, ch)
        return mode == "contain" ? content : (intersect(content, Rect(0, 0, w, h)) ?? Rect(0, 0, w, h))
    }

    /// shrink(R, f) keeps the centre (§S7.8).
    public static func shrink(_ r: Rect, _ area: String) -> Rect {
        let f = safeAreaFactor[area] ?? 0.9
        return Rect(r.x + (r.w * (1 - f)) / 2, r.y + (r.h * (1 - f)) / 2, r.w * f, r.h * f)
    }

    /// a.x < b.x + b.w, b.x < a.x + a.w, a.y < b.y + b.h and b.y < a.y + a.h (touching edges do not intersect).
    public static func intersects(_ a: Rect, _ b: Rect) -> Bool { a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h }

    public static func intersectsAny(_ a: Rect, _ list: [Rect]) -> Bool { list.contains { intersects(a, $0) } }

    public static func intersect(_ a: Rect, _ b: Rect) -> Rect? {
        let x = max(a.x, b.x)
        let y = max(a.y, b.y)
        let r = min(a.x + a.w, b.x + b.w)
        let btm = min(a.y + a.h, b.y + b.h)
        if r <= x || btm <= y { return nil }
        return Rect(x, y, r - x, btm - y)
    }

    /// §S1 pixel scale: min(W/1920, H/1080) of the view.
    public static func pxScale(_ view: Size) -> Double { min(view.width / 1920, view.height / 1080) }

    private static let lengthPattern = try! JSRegex("^(0|[1-9][0-9]*)(\\.[0-9]+)?(%|px|vh|vw)$")

    /// Resolves a §S1 length to view pixels: "%" of `percentOf` (the reference box chosen by the property), numbers and
    /// "px" are reference pixels scaled by min(W/1920, H/1080), "vh"/"vw" percentages of the view.
    public static func resolveLength(_ len: Length, _ percentOf: Double, _ view: Size) throws -> Double {
        switch len {
        case .px(let v): return v * pxScale(view)
        case .text(let s):
            guard let m = lengthPattern.firstMatch(s), let num = Double((m[1] ?? "") + (m[2] ?? "")) else { throw InvalidLength(description: "invalid length \(s)") }
            switch m[3] {
            case "%": return (num / 100) * percentOf
            case "px": return num * pxScale(view)
            case "vh": return (num / 100) * view.height
            default: return (num / 100) * view.width
            }
        }
    }

    /// Fixed text metrics (§S19.2): each code point advances 0.6 × font size, a line is 1.2 × font size.
    public static let fixedAdvance = 0.6
    public static let fixedLineHeight = 1.2

    public struct TextBox: Sendable {
        public let lines: [String]
        public let textWidth: Double
        public let textHeight: Double
        public let w: Double
        public let h: Double
    }

    /// Lays out text with the fixed metrics: greedy wrapping at U+0020 so that each line's width ≤ the text width
    /// available (a word longer than a line is broken between code points); the box is the widest line plus 2·padding
    /// by the line count × line height plus 2·padding.
    public static func fixedTextBox(_ text: String, _ fontPx: Double, _ paddingPx: Double, _ maxBoxWidth: Double) -> TextBox {
        let adv = fixedAdvance * fontPx
        let maxText = max(adv, maxBoxWidth - 2 * paddingPx)
        func width(_ s: String) -> Double { Double(Encoding.codePointLength(s)) * adv }
        var lines: [String] = []
        for para in text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init) {
            var line = ""
            for word in para.split(separator: " ", omittingEmptySubsequences: false).map(String.init) {
                let candidate = line.isEmpty ? word : line + " " + word
                if width(candidate) <= maxText + 1e-9 {
                    line = candidate
                    continue
                }
                if !line.isEmpty { lines.append(line) }
                line = ""
                var w = word
                while width(w) > maxText + 1e-9 {
                    let cps = Encoding.codePoints(w)
                    let n = max(1, Int(((maxText + 1e-9) / adv).rounded(.down)))
                    lines.append(cps.prefix(n).joined())
                    w = cps.dropFirst(n).joined()
                }
                line = w
            }
            lines.append(line)
        }
        let textWidth = max(0, lines.map(width).max() ?? 0)
        let textHeight = Double(lines.count) * fixedLineHeight * fontPx
        return TextBox(lines: lines, textWidth: textWidth, textHeight: textHeight, w: textWidth + 2 * paddingPx, h: textHeight + 2 * paddingPx)
    }

    /// Rectangle normalised to an anchor box (§S7.8 "Reported rectangles").
    public static func normalise(_ r: Rect, _ anchor: Rect) -> Rect { Rect((r.x - anchor.x) / anchor.w, (r.y - anchor.y) / anchor.h, r.w / anchor.w, r.h / anchor.h) }

    public static func centre(_ r: Rect) -> (Double, Double) { (r.x + r.w / 2, r.y + r.h / 2) }
}
