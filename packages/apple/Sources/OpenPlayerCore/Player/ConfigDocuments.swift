import Foundation

/// Loading of configuration documents (§S4.2 layers 4–6, §S4.3; port of packages/js/core/src/player/config-loader.ts): the
/// main document when CreateOptions.configUrl is set, `extends` documents (https:// through the network service,
/// bundle:// through the package's bundle loader) and the remote configuration with its detached JWS signature, ETag
/// cache and failure policy.
///
/// Rules (as in the TS module, Appendix C25):
///  - URLs of these documents are macro templates (§S4.5) expanded with the values known at that point; a macro error
///    (7004, 7009) means the request is not sent.
///  - The signature is read from the X-OpenPlayer-Signature header; when it is absent and remote.signature.required is
///    true, `<url>.jws` is fetched (same expanded URL plus ".jws"). Without `required`, a document without a signature is
///    applied as an unsigned layer (locks apply to it); a signature that is present but does not verify always rejects
///    the document (7002).
///  - The last good document is cached in the storage service under "openplayer.config.remote:" + SHA-256 (hex) of the
///    URL template, with its ETag and whether it was signed; requests send If-None-Match and a 304 reuses the cached
///    copy. onFailure cached-then-bundled uses that copy after a failure, bundled ignores it, fail raises a fatal 7003.
@MainActor
final class ConfigDocuments {
    struct Fetched {
        var status: Int?
        var text: String?
        var body: [UInt8]?
        var headers: StringMap?
        var url: String?
        var error: MacroError?
        var network: String?
    }

    struct LoadedDocument {
        var doc: JSONObject?
        var code: Int?
        var message: String
    }

    struct RemoteResult {
        var layer: RemoteLayer?
        var fatal: OpenPlayerError?
        var fromCache = false
    }

    private let http: HttpService
    private let clock: Clock
    private let crypto: CryptoService
    private let storage: StorageService
    private let macroValues: @MainActor (JSONObject) -> MacroValues
    private let macroRuntime: MacroRuntime
    private let tokenProviders: [String: TokenProvider]
    private let loadBundle: (@MainActor (String) async throws -> String?)?
    private let log: @MainActor (String, String, LogValue?) -> Void

    init(http: HttpService, clock: Clock, crypto: CryptoService, storage: StorageService, macroValues: @escaping @MainActor (JSONObject) -> MacroValues,
         macroRuntime: MacroRuntime, tokenProviders: [String: TokenProvider], loadBundle: (@MainActor (String) async throws -> String?)?,
         log: @escaping @MainActor (String, String, LogValue?) -> Void) {
        self.http = http
        self.clock = clock
        self.crypto = crypto
        self.storage = storage
        self.macroValues = macroValues
        self.macroRuntime = macroRuntime
        self.tokenProviders = tokenProviders
        self.loadBundle = loadBundle
        self.log = log
    }

    /// GET of a templated URL with a timeout on the player clock.
    func get(_ urlTemplate: String, _ config: JSONObject, _ purpose: String, _ timeoutMs: Double, _ headers: StringMap = StringMap()) async throws -> Fetched {
        let clock = self.clock
        let expanded: ExpandedRequest
        do {
            expanded = try await Macros.expandRequest(
                RequestTemplate(url: urlTemplate, headers: headers),
                RequestExpandOptions(purpose: purpose, values: macroValues(config), tokenProviders: tokenProviders,
                                     timeout: { ms, message, block in try await raceTimeout(clock, ms, message, block) }),
                macroRuntime)
        } catch let e as MacroError {
            try await PlayerLoop.main.yield()
            return Fetched(error: e)
        }
        // The reference awaits the expansion: the request goes out after the work queued so far.
        try await PlayerLoop.main.yield()
        let http = self.http
        do {
            let resp = try await raceTimeout(clock, timeoutMs, "\(expanded.url): timeout after \(JsNumber.toString(timeoutMs)) ms") {
                try await http.fetch(HttpRequest(url: expanded.url, method: "GET", headers: expanded.headers, purpose: purpose))
            }
            return Fetched(status: resp.status, text: resp.text(), body: resp.body, headers: resp.headers, url: expanded.url)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return Fetched(url: expanded.url, network: errorMessage(error))
        }
    }

    /// Loads a main or `extends` document: https:// through the network service, bundle:// through the package.
    func loadDocument(_ ref: String, _ purpose: String, _ config: JSONObject) async throws -> LoadedDocument {
        let text: String
        if ref.hasPrefix("bundle://") {
            let path = String(ref.dropFirst("bundle://".count))
            var t: String?
            do {
                t = try await loadBundle?(path)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                t = nil
            }
            guard let t else { return LoadedDocument(code: 7003, message: "bundle document \(path) not found") }
            text = t
        } else {
            let r = try await get(ref, config, purpose, 3000)
            if let e = r.error { return LoadedDocument(code: e.code, message: e.message) }
            if let n = r.network { return LoadedDocument(code: 7003, message: n) }
            guard let s = r.status, s != 0, (200...299).contains(s) else { return LoadedDocument(code: 7003, message: "HTTP \(r.status.map(String.init) ?? "null")") }
            text = r.text ?? ""
        }
        do {
            guard let doc = try JSONParser.parse(text).objectValue else { return LoadedDocument(code: 7003, message: "not a JSON object") }
            return LoadedDocument(doc: doc, message: "ok")
        } catch {
            return LoadedDocument(code: 7003, message: "invalid JSON: \(errorMessage(error))")
        }
    }

    private func cacheKey(_ urlTemplate: String) -> String { "openplayer.config.remote:" + Digest.sha256Hex(urlTemplate) }

    private struct Cached {
        let etag: String?
        let doc: JSONObject
        let signed: Bool
    }

    private func readCache(_ key: String) async -> Cached? {
        guard let raw = try? await storage.get(key), !raw.isEmpty, let v = (try? JSONParser.parse(raw))?.objectValue, let doc = v["doc"]?.objectValue else { return nil }
        return Cached(etag: v["etag"]?.stringValue, doc: doc, signed: v["signed"]?.boolValue == true)
    }

    private func writeCache(_ key: String, _ etag: String?, _ doc: JSONObject, _ signed: Bool) async {
        let v: JSON = ["etag": .str(etag), "doc": .object(doc), "signed": .bool(signed), "storedAt": .num(clock.wallNow())]
        do {
            try await storage.set(key, v.stringify())
        } catch {
            log("warn", "remote configuration not cached", ["error": .string(errorMessage(error))])
        }
    }

    /// Remote configuration (§S4.3), read from the configuration merged up to layer 5.
    func fetchRemote(_ m5: JSONObject, _ mk: @MainActor (Int, ErrorExtras) -> OpenPlayerError, _ warnings: inout [OpenPlayerError]) async throws -> RemoteResult {
        let remote = m5.section("remote")
        guard let url = remote["url"]?.stringValue, !url.isEmpty else { return RemoteResult() }
        let onFailure = remote["onFailure"]?.stringValue ?? "cached-then-bundled"
        let timeoutMs = remote["timeoutMs"]?.numberValue ?? 3000
        let required = remote.section("signature")["required"]?.boolValue != false
        let security = m5.section("security")
        let key = cacheKey(url)
        let cached = await readCache(key)
        func failed(_ code: Int, _ message: String, _ warnings: inout [OpenPlayerError]) -> RemoteResult {
            if onFailure == "fail" { return RemoteResult(fatal: mk(7003, ErrorExtras(message: "remote configuration unavailable: \(message)", severity: "fatal"))) }
            warnings.append(mk(code, ErrorExtras(message: message, severity: code == 7004 || code == 7009 ? "warning" : "recoverable")))
            if onFailure == "cached-then-bundled", let cached { return RemoteResult(layer: RemoteLayer(doc: cached.doc, signed: cached.signed), fromCache: true) }
            return RemoteResult()
        }
        let r = try await get(url, m5, "config", timeoutMs, cached?.etag.map { ["If-None-Match": $0] } ?? StringMap())
        if let e = r.error { return failed(e.code, "remote configuration request not sent: \(e.message)", &warnings) }
        if let n = r.network { return failed(7003, n, &warnings) }
        if r.status == 304, let cached { return RemoteResult(layer: RemoteLayer(doc: cached.doc, signed: cached.signed), fromCache: true) }
        guard let status = r.status, status != 0, (200...299).contains(status) else { return failed(7003, "HTTP \(r.status.map(String.init) ?? "null")", &warnings) }
        let parsed: JSON
        do {
            parsed = try JSONParser.parse(r.text ?? "")
        } catch {
            return failed(7003, "invalid JSON: \(errorMessage(error))", &warnings)
        }
        guard let doc = parsed.objectValue else { return failed(7003, "remote document is not a JSON object", &warnings) }
        var sig = r.headers?["x-openplayer-signature"]
        if (sig ?? "").isEmpty && required, let rurl = r.url {
            // The expanded URL plus ".jws" is expanded again as a template, so its macro openers are escaped ("$${" is a
            // literal "${", §S4.5), as in the TypeScript reference.
            let s = try await get((rurl + ".jws").replacingOccurrences(of: "${", with: "$${"), m5, "config", timeoutMs)
            if s.error == nil && s.network == nil, let st = s.status, (200..<300).contains(st) { sig = (s.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        var signed = false
        if let sig, !sig.isEmpty {
            let v = await Jws.verifyDetached(sig, r.body ?? Encoding.utf8(r.text ?? ""), Jws.elements(security, "trustedKeys"), Jws.elements(security, "revokedKids"), crypto)
            if !v.ok {
                warnings.append(mk(7002, ErrorExtras(message: "remote configuration signature rejected (\(v.reason ?? "")\(v.kid.map { ", kid \($0)" } ?? "")); cached/bundled configuration kept", severity: "recoverable")))
                if onFailure == "cached-then-bundled", let cached { return RemoteResult(layer: RemoteLayer(doc: cached.doc, signed: cached.signed), fromCache: true) }
                if onFailure == "fail" { return RemoteResult(fatal: mk(7003, ErrorExtras(message: "remote configuration signature rejected", severity: "fatal"))) }
                return RemoteResult()
            }
            signed = true
        } else if required {
            warnings.append(mk(7002, ErrorExtras(message: "remote configuration has no signature (remote.signature.required); cached/bundled configuration kept", severity: "recoverable")))
            if onFailure == "cached-then-bundled", let cached { return RemoteResult(layer: RemoteLayer(doc: cached.doc, signed: cached.signed), fromCache: true) }
            if onFailure == "fail" { return RemoteResult(fatal: mk(7003, ErrorExtras(message: "remote configuration unsigned", severity: "fatal"))) }
            return RemoteResult()
        }
        await writeCache(key, r.headers?["etag"], doc, signed)
        return RemoteResult(layer: RemoteLayer(doc: doc, signed: signed))
    }
}
