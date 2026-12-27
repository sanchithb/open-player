/// Macro expansion (§S4.5, Appendix C6/C16; port of packages/js/core/src/config/macros.ts and the Kotlin `Macros.kt`).
///
/// Grammar: `${` name `}` or `${` name `|` rest `}`; `$${` produces a literal `${`. The body ends at the first `}`. Names
/// are <namespace>.<key>, token:<provider> or one of the generators random, nonce, uuid. After the first `|`, segments
/// equal to a filter name are filters, applied left to right; the first segment that is not a filter name starts the
/// fallback, which is the rest of the body verbatim. The fallback is used, verbatim and without filters or URL encoding,
/// when the value is missing or empty.
///
/// Exact rules (see the TS module and conformance/README.md "Rules made exact in G0"):
///  - missing value without fallback → 7004; an empty string without fallback is a resolved empty value;
///  - inside a URL the final value is percent-encoded once unless the chain contains `raw` or `urlencode`;
///  - identifier macros in a URL raise 7004 unless the chain contains `sha256`, whether or not a value exists;
///  - subscriber.* and overlay.* resolve only in overlay text, challenge.* only in DRM request templates;
///  - an unterminated `${` or an invalid name is unresolved (7004);
///  - generators always use the platform CSPRNG (never the seeded generator);
///  - token providers are called once per distinct provider per request with ctx.url = the URL expanded with every
///    non-token macro; a provider that fails or takes longer than 5 s raises 7009 (fallback unused);
///  - numbers are written as ECMAScript Number::toString, booleans true/false, lists joined with ",".
public enum Macros {
    public static let filters = ["urlencode", "raw", "sha256", "base64url", "lower", "upper"]

    public static let identifierMacros = ["user.id", "user.profileId", "user.subscriberId", "user.householdId", "device.id", "session.id"]

    public static let generators = ["random", "nonce", "uuid"]

    public enum Part: Sendable {
        case text(String)
        case macro(raw: String, name: String, filters: [String], fallback: String?, valid: Bool)
    }

    private static func isNameChar(_ c: Unicode.Scalar) -> Bool {
        ("A"..."Z").contains(c) || ("a"..."z").contains(c) || ("0"..."9").contains(c) || c == "_"
    }

    /// `^(?:[A-Za-z0-9_]+\.[A-Za-z0-9_]+|token:[A-Za-z0-9_.-]+|random|nonce|uuid)$`
    static func validName(_ name: String) -> Bool {
        if generators.contains(name) { return true }
        if name.hasPrefix("token:") {
            let rest = name.dropFirst(6).unicodeScalars
            return !rest.isEmpty && rest.allSatisfy { isNameChar($0) || $0 == "." || $0 == "-" }
        }
        let parts = name.split(separator: ".", omittingEmptySubsequences: false)
        return parts.count == 2 && parts.allSatisfy { !$0.isEmpty && $0.unicodeScalars.allSatisfy(isNameChar) }
    }

    /// Splits a template into literal text and macros; never throws.
    public static func parse(_ template: String) -> [Part] {
        var parts: [Part] = []
        var text = ""
        let s = Array(template.unicodeScalars)
        var i = 0
        func startsWith(_ p: String, at k: Int) -> Bool {
            let u = Array(p.unicodeScalars)
            guard k + u.count <= s.count else { return false }
            for j in 0..<u.count where s[k + j] != u[j] { return false }
            return true
        }
        while i < s.count {
            if startsWith("$${", at: i) {
                text += "${"
                i += 3
                continue
            }
            if startsWith("${", at: i) {
                var end = -1
                var j = i + 2
                while j < s.count {
                    if s[j] == "}" { end = j; break }
                    j += 1
                }
                if !text.isEmpty { parts.append(.text(text)) }
                text = ""
                if end < 0 {
                    var raw = String.UnicodeScalarView(), body = String.UnicodeScalarView()
                    raw.append(contentsOf: s[i...])
                    body.append(contentsOf: s[(i + 2)...])
                    parts.append(.macro(raw: String(raw), name: String(body), filters: [], fallback: nil, valid: false))
                    i = s.count
                    break
                }
                var raw = String.UnicodeScalarView(), body = String.UnicodeScalarView()
                raw.append(contentsOf: s[i...end])
                body.append(contentsOf: s[(i + 2)..<end])
                parts.append(parseBody(String(raw), String(body)))
                i = end + 1
                continue
            }
            text.unicodeScalars.append(s[i])
            i += 1
        }
        if !text.isEmpty { parts.append(.text(text)) }
        return parts
    }

    private static func parseBody(_ raw: String, _ body: String) -> Part {
        let bar = body.firstIndex(of: "|")
        let name = bar.map { String(body[..<$0]) } ?? body
        var fs: [String] = []
        var fallback: String?
        if let bar {
            var rest = String(body[body.index(after: bar)...])
            while true {
                let next = rest.firstIndex(of: "|")
                let seg = next.map { String(rest[..<$0]) } ?? rest
                if filters.contains(seg) {
                    fs.append(seg)
                    guard let next else { break }
                    rest = String(rest[rest.index(after: next)...])
                    continue
                }
                fallback = rest
                break
            }
        }
        return .macro(raw: raw, name: name, filters: fs, fallback: fallback, valid: validName(name))
    }

    public static func hasMacros(_ template: String) -> Bool {
        parse(template).contains { if case .macro = $0 { return true } else { return false } }
    }

    /// Names of the token providers referenced by a template, in order of first use.
    public static func tokenNames(_ template: String) -> [String] {
        var out: [String] = []
        for p in parse(template) {
            if case .macro(_, let name, _, _, let valid) = p, valid, name.hasPrefix("token:") {
                let n = String(name.dropFirst(6))
                if !out.contains(n) { out.append(n) }
            }
        }
        return out
    }

    /// Identifier macros used in a URL template without |sha256 (§S4.5, §S17.5).
    public static func identifierViolations(_ template: String) -> [String] {
        parse(template).compactMap { p in
            if case .macro(let raw, let name, let fs, _, _) = p, identifierMacros.contains(name), !fs.contains("sha256") { return raw }
            return nil
        }
    }

    static func stringify(_ v: MacroValue?) -> String? {
        switch v {
        case nil, .null?: return nil
        case .string(let s)?: return s
        case .number(let d)?: return d.isFinite ? JsNumber.toString(d) : nil
        case .bool(let b)?: return b ? "true" : "false"
        // `v.map((x) => String(x)).join(",")`: String(null) is "null".
        case .list(let l)?: return l.map { x in
            switch x {
            case .null: return "null"
            case .number(let d): return JsNumber.toString(d)
            case .list(let inner): return inner.map { $0 == .null ? "" : (stringify($0) ?? "") }.joined(separator: ",")
            default: return stringify(x) ?? ""
            }
        }.joined(separator: ",")
        }
    }

    @MainActor
    private static func lookup(_ name: String, _ ctx: ExpandContext, _ rt: MacroRuntime) -> (String?, Bool) {
        switch name {
        case "random":
            let b = rt.randomBytes(4)
            let v = UInt32(b[0]) << 24 | UInt32(b[1]) << 16 | UInt32(b[2]) << 8 | UInt32(b[3])
            return (String(v), true)
        case "nonce": return (Encoding.base64url(rt.randomBytes(16)), true)
        case "uuid": return (Ids.uuidv4(rt.randomBytes(16)), true)
        default: break
        }
        guard let dot = name.firstIndex(of: ".") else { return (nil, true) }
        let ns = String(name[..<dot])
        let key = String(name[name.index(after: dot)...])
        if (ns == "subscriber" || ns == "overlay") && !ctx.overlayText { return (nil, false) }
        if ns == "challenge" && !ctx.drmTemplate { return (nil, false) }
        if ns == "time" {
            let now = rt.wallNow()
            switch key {
            case "now": return (Time.isoMs(now), true)
            case "epochMs": return (String(Int64(now.rounded(.down))), true)
            case "date": return (rt.localDate?(now) ?? String(Time.isoMs(now).prefix(10)), true)
            default: return (nil, true)
            }
        }
        guard let table = ctx.values[ns] else { return (nil, true) }
        guard let entry = table.first(where: { $0.0 == key }) else { return (nil, true) }
        return (stringify(entry.1), true)
    }

    private static func applyFilters(_ value: String, _ fs: [String]) -> String {
        var v = value
        for f in fs {
            switch f {
            case "sha256": v = Digest.sha256Hex(v)
            case "base64url": v = Encoding.base64url(Encoding.utf8(v))
            case "lower": v = v.lowercased()
            case "upper": v = v.uppercased()
            case "urlencode": v = Encoding.encodeUriComponentStrict(v)
            default: break
            }
        }
        return v
    }

    /// Expands one template; throws ``MacroError`` (7004) when a macro cannot be resolved.
    @MainActor
    public static func expand(_ template: String, _ ctx: ExpandContext, _ rt: MacroRuntime) throws -> String {
        var out = ""
        for part in parse(template) {
            guard case .macro(let raw, let name, let fs, let fallback, let valid) = part else {
                if case .text(let t) = part { out += t }
                continue
            }
            if !valid { throw MacroError(code: 7004, reason: "invalid-macro", macro: raw, message: "invalid macro \(raw)") }
            if ctx.kind == .url && identifierMacros.contains(name) && !fs.contains("sha256") {
                throw MacroError(code: 7004, reason: "identifier-in-url", macro: raw, message: "identifier macro \(raw) in a URL must be hashed with |sha256")
            }
            var value: String?
            if name.hasPrefix("token:") {
                if ctx.keepTokens {
                    out += raw
                    continue
                }
                value = ctx.tokens[String(name.dropFirst(6))]
            } else {
                let (v, allowed) = lookup(name, ctx, rt)
                if !allowed { throw MacroError(code: 7004, reason: "namespace-not-allowed", macro: raw, message: "macro \(raw) is not available in this context") }
                value = v
            }
            if value == nil || value!.isEmpty {
                if let fallback {
                    out += fallback
                    continue
                }
                if value == nil { throw MacroError(code: 7004, reason: "unresolved", macro: raw, message: "macro \(raw) is unresolved") }
            }
            var v = applyFilters(value!, fs)
            if ctx.kind == .url && !fs.contains("raw") && !fs.contains("urlencode") { v = Encoding.encodeUriComponentStrict(v) }
            out += v
        }
        return out
    }

    /// Builds a request from templates (§S4.5): URL macros are percent-encoded, header and body macros are inserted
    /// unchanged. Order: (1) identifier check of the URL; (2) every non-token macro of the URL is expanded, token macros
    /// kept, giving ctx.url; (3) each distinct provider is awaited once; (4) URL, headers and body are expanded with the
    /// token values. Any ``MacroError`` means the request must not be sent.
    @MainActor
    public static func expandRequest(_ tpl: RequestTemplate, _ opts: RequestExpandOptions, _ rt: MacroRuntime) async throws -> ExpandedRequest {
        let ids = identifierViolations(tpl.url)
        if let first = ids.first {
            throw MacroError(code: 7004, reason: "identifier-in-url", macro: first, message: "identifier macro \(first) in a URL must be hashed with |sha256")
        }
        var names: [String] = []
        for t in [tpl.url] + tpl.headers.map(\.1) + [tpl.body ?? ""] + tpl.texts { for n in tokenNames(t) where !names.contains(n) { names.append(n) } }
        let ctxUrl = try expand(tpl.url, ExpandContext(kind: .url, values: opts.values, drmTemplate: opts.drmTemplate, keepTokens: true), rt)
        var tokens: [String: String] = [:]
        for n in names {
            guard let provider = opts.tokenProviders[n] else { continue }
            let ctx = TokenContext(purpose: opts.purpose, url: ctxUrl, contentId: opts.contentId, keySystem: opts.keySystem, refresh: opts.refresh)
            do {
                let v: String
                if let timeout = opts.timeout {
                    v = try await timeout(opts.tokenTimeoutMs, "token provider \(n) timed out after \(JsNumber.toString(opts.tokenTimeoutMs)) ms") { try await provider(ctx) }
                } else {
                    v = try await provider(ctx)
                }
                tokens[n] = v
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw MacroError(code: 7009, reason: "token-failed", macro: "${token:\(n)}", message: errorMessage(error))
            }
        }
        var base = ExpandContext(kind: .url, values: opts.values, drmTemplate: opts.drmTemplate, tokens: tokens)
        let url = try expand(tpl.url, base, rt)
        base.kind = .text
        var headers = StringMap()
        for (k, v) in tpl.headers { headers[k] = try expand(v, base, rt) }
        let body = try tpl.body.map { try expand($0, base, rt) }
        let texts = try tpl.texts.map { try expand($0, base, rt) }
        return ExpandedRequest(url: url, headers: headers, body: body, tokensUsed: names.filter { tokens[$0] != nil }, texts: texts)
    }
}

/// The message of an error as the reference shows it (`e.message`).
public func errorMessage(_ e: Error) -> String {
    switch e {
    case let x as OpenPlayerError: return x.message
    case let x as MacroError: return x.message
    case let x as ClockTimeoutError: return x.message
    case let x as HttpError: return x.message
    case let x as EngineError: return x.message
    case let x as CustomStringConvertible: return x.description
    default: return String(describing: e)
    }
}

public struct MacroError: Error, Sendable, CustomStringConvertible {
    public let code: Int
    public let reason: String
    public let macro: String
    public let message: String
    public var description: String { message }
}

/// A value of a static macro namespace (§S4.5): string, number, boolean, list or null.
public indirect enum MacroValue: Sendable, Equatable {
    case null
    case string(String)
    case number(Double)
    case bool(Bool)
    case list([MacroValue])

    /// A JSON value as a macro value; objects read as "[object Object]".
    public init(_ e: JSON?) {
        switch e {
        case nil, .null?: self = .null
        case .string(let s)?: self = .string(s)
        case .number(let d)?: self = .number(d)
        case .bool(let b)?: self = .bool(b)
        case .array(let a)?: self = .list(a.map { MacroValue($0) })
        case .object?: self = .string("[object Object]")
        }
    }

    public static func str(_ s: String?) -> MacroValue { s.map { .string($0) } ?? .null }
}

/// Values of the static namespaces: namespace → ordered (key, value) pairs.
public typealias MacroValues = [String: [(String, MacroValue)]]

@MainActor
public final class MacroRuntime {
    /// Platform CSPRNG.
    public let randomBytes: @MainActor (Int) -> [UInt8]
    /// Wall-clock epoch milliseconds (virtual under the harness).
    public let wallNow: @MainActor () -> Double
    /// YYYY-MM-DD of an instant in the device time zone; defaults to UTC.
    public let localDate: (@MainActor (Double) -> String)?

    public init(randomBytes: @escaping @MainActor (Int) -> [UInt8] = Ids.randomBytes, wallNow: @escaping @MainActor () -> Double, localDate: (@MainActor (Double) -> String)? = nil) {
        self.randomBytes = randomBytes
        self.wallNow = wallNow
        self.localDate = localDate
    }
}

public enum ExpandKind: Sendable { case url, text }

public struct ExpandContext: Sendable {
    public var kind: ExpandKind
    public var values: MacroValues
    /// Overlay text may use subscriber.* and overlay.*.
    public var overlayText = false
    /// DRM request templates may use challenge.*.
    public var drmTemplate = false
    /// Token values already obtained for this request, by provider name.
    public var tokens: [String: String] = [:]
    /// Leave token macros as written (used to build ctx.url for providers).
    public var keepTokens = false

    public init(kind: ExpandKind, values: MacroValues, overlayText: Bool = false, drmTemplate: Bool = false, tokens: [String: String] = [:], keepTokens: Bool = false) {
        self.kind = kind
        self.values = values
        self.overlayText = overlayText
        self.drmTemplate = drmTemplate
        self.tokens = tokens
        self.keepTokens = keepTokens
    }
}

/// Context handed to a token provider (§S4.5, §S2.1 TokenProvider). `refresh` is true when the player asks again
/// after a 401/403 from a license server (§S6.4 step 5).
public struct TokenContext: Sendable {
    public let purpose: String
    public let url: String
    public let contentId: String?
    public let keySystem: String?
    public let refresh: Bool
}

/// A token provider (§S2.3: `async throws`).
public typealias TokenProvider = @MainActor (TokenContext) async throws -> String

/// `texts`: further text templates expanded with the same tokens (the string values of a JSON body template).
public struct RequestTemplate: Sendable {
    public var url: String
    public var headers: StringMap
    public var body: String?
    public var texts: [String]
    public init(url: String, headers: StringMap = StringMap(), body: String? = nil, texts: [String] = []) {
        self.url = url
        self.headers = headers
        self.body = body
        self.texts = texts
    }
}

public struct ExpandedRequest: Sendable {
    public let url: String
    public let headers: StringMap
    public let body: String?
    public let tokensUsed: [String]
    public let texts: [String]
}

/// Races a provider call against a timer (the 5 s provider timeout).
public typealias TokenTimeout = @MainActor (Double, String, @escaping @MainActor () async throws -> String) async throws -> String

public struct RequestExpandOptions {
    public var purpose: String
    public var values: MacroValues
    public var contentId: String?
    public var keySystem: String?
    public var drmTemplate = false
    public var tokenProviders: [String: TokenProvider] = [:]
    /// Passed to the providers as ctx.refresh (the retry after a 401/403, §S6.4 step 5).
    public var refresh = false
    /// Races a provider call against a timer; nil disables the timeout.
    public var timeout: TokenTimeout?
    public var tokenTimeoutMs = 5000.0

    public init(purpose: String, values: MacroValues, contentId: String? = nil, keySystem: String? = nil, drmTemplate: Bool = false,
                tokenProviders: [String: TokenProvider] = [:], refresh: Bool = false, timeout: TokenTimeout? = nil, tokenTimeoutMs: Double = 5000) {
        self.purpose = purpose
        self.values = values
        self.contentId = contentId
        self.keySystem = keySystem
        self.drmTemplate = drmTemplate
        self.tokenProviders = tokenProviders
        self.refresh = refresh
        self.timeout = timeout
        self.tokenTimeoutMs = tokenTimeoutMs
    }
}
