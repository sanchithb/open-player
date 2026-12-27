import Foundation

/// What the DrmManager needs from the player.
@MainActor
public protocol DrmManagerHost: AnyObject {
    var clock: Clock { get }
    var chain: [String] { get }
    func randomBytes(_ n: Int) -> [UInt8]
    /// The player's drm section (without Source.drm).
    func baseConfig() -> JSONObject
    /// drm merged with Source.drm (§S4.2 merge rules).
    func mergeSource(_ base: JSONObject, _ perSource: JSONObject) -> JSONObject
    func expand(_ url: String, _ headers: StringMap, _ texts: [String], _ o: DrmExpandOptions) async throws -> DrmExpanded
    func send(_ method: String, _ url: String, _ headers: StringMap, _ body: [UInt8]?, _ purpose: String, _ timeoutMs: Double) async throws -> HttpResponse
    func emit(_ type: String, _ data: JSONObject)
    func analytics(_ name: String, _ data: JSONObject, _ purpose: String)
    func makeError(_ code: Int, _ extras: ErrorExtras) -> OpenPlayerError
    /// A non-fatal error (warning event).
    func raise(_ e: OpenPlayerError)
    /// Fails the current load (fed to the state machine as an engine error).
    func fatal(_ e: OpenPlayerError)
    func log(_ level: String, _ message: String)
    func capsChanged()
    func onFingerprintToken(_ token: String)
    func isLive() -> Bool
    /// Fields of a concurrency heartbeat (§S6.7).
    func heartbeatFacts() -> HeartbeatFacts
    /// onDenied pause: pauses playback as pause() does.
    func pausePlayback()
    /// SHA-256 hex of the host's subscriber ID (§S10.10 rule 2), or nil.
    func subscriberIdHash() -> String?
}

/// DrmManager (§S5 DrmBridge, §S6; port of packages/js/core/src/drm/manager.ts for the reference agents and of the Kotlin
/// `DrmManager.kt`): license URL precedence, the license pipeline with retries, failover, JSON formats and filters,
/// server certificates, HLS AES-128 keys, inline ClearKey keys, key statuses and the output policy, the §S6.3 order and
/// the §S6.7 concurrency heartbeat (started at the first `playing` of a load, stopped at unload, at the end of the media
/// and on fatal errors). Not ported (TypeScript only so far, as in the Kotlin port): platform probes, HDCP queries,
/// prefetchLicense.
@MainActor
public final class DrmManager {
    private final class LoadState {
        let source: JSONObject
        let cfg: JSONObject
        var aborted = false
        var selection: KeySystemSelection?
        var keyStatus: [String: String] = [:]
        var internalErrors: [String: Int] = [:]
        var restrictedRaised = false
        var securityCap: Double?
        var policyCap: Double?

        init(source: JSONObject, cfg: JSONObject) {
            self.source = source
            self.cfg = cfg
        }
    }

    private let h: DrmManagerHost
    private var load: LoadState?
    private var pluginRequestFilters: [DrmRequestFilter] = []
    private var pluginResponseFilters: [DrmResponseFilter] = []
    private var apiRequestFilter: DrmRequestFilter?
    private var apiResponseFilter: DrmResponseFilter?
    private var certificates: [String: (Double, [UInt8])] = [:]
    private var heartbeatDeps: HeartbeatBridge!
    private var heartbeat: ConcurrencyHeartbeat!
    public private(set) var bridge: DrmBridge!

    public init(_ host: DrmManagerHost) {
        self.h = host
        heartbeatDeps = HeartbeatBridge(self, host)
        heartbeat = ConcurrencyHeartbeat(heartbeatDeps)
        bridge = Bridge(self)
    }

    /// Thrown to engines that call the bridge of a player that no longer exists.
    struct ManagerGone: Error, CustomStringConvertible {
        var description: String { "the player was destroyed" }
    }

    /// The DrmBridge engines call (§S5). Engines may outlive the player, so the bridge holds the manager weakly.
    private final class Bridge: DrmBridge {
        weak var m: DrmManager?
        init(_ m: DrmManager) { self.m = m }
        private func manager() throws -> DrmManager {
            guard let m else { throw ManagerGone() }
            return m
        }
        func selectKeySystem(_ signals: [ContentProtectionSignal], _ media: SelectionMedia?) async throws -> KeySystemSelection? { try manager().selectKeySystem(signals) }
        func getServerCertificate(_ keySystem: String) async throws -> [UInt8]? { try await manager().getServerCertificate(keySystem) }
        func exchange(_ msg: LicenseMessage) async throws -> [UInt8] { try await manager().exchange(msg) }
        func onKeyStatuses(_ statuses: [KeyStatus]) { m?.onKeyStatuses(statuses) }
        func fetchKey(_ req: KeyRequest) async throws -> [UInt8] { try await manager().fetchKey(req) }
    }

    /// The heartbeat's view of the manager (owned by the manager; the manager's host outlives it).
    private final class HeartbeatBridge: HeartbeatDeps {
        weak var m: DrmManager?
        let h: DrmManagerHost
        init(_ m: DrmManager, _ h: DrmManagerHost) {
            self.m = m
            self.h = h
        }
        var clock: Clock { h.clock }
        func settings() -> JSONObject { m?.config()["concurrency"]?.objectValue ?? JSONObject() }
        func facts() -> HeartbeatFacts { h.heartbeatFacts() }
        func build(_ urlTemplate: String) async throws -> HeartbeatTarget {
            let e = try await h.expand(urlTemplate, ["Authorization": "Bearer ${token:drm|}"], [], DrmExpandOptions(purpose: "heartbeat", refresh: false))
            let auth = e.headers["Authorization"] ?? ""
            return HeartbeatTarget(url: e.url, authorization: auth.count > "Bearer ".count ? auth : nil)
        }
        func send(_ url: String, _ headers: StringMap, _ body: [UInt8], _ timeoutMs: Double) async throws -> HttpResponse {
            try await h.send("POST", url, headers, body, "heartbeat", timeoutMs)
        }
        func onToken(_ token: String) { h.onFingerprintToken(token) }
        func onDenied(_ action: String, _ message: String?) { m?.onDenied(action, message) }
        func onLost(_ sinceFirstFailureMs: Double) {
            guard let m else { return }
            let e = m.error(4021, ErrorExtras(message: "concurrency heartbeat unreachable for \(Int64(jsRound(sinceFirstFailureMs / 1000))) s (drm.concurrency.offlineGraceSec)", severity: "fatal"))
            h.fatal(e)
        }
        func log(_ level: String, _ message: String) { h.log(level, "heartbeat: \(message)") }
    }

    public func config() -> JSONObject { load?.cfg ?? h.baseConfig() }

    public func beginLoad(_ source: JSONObject) {
        endLoad()
        let per = source["drm"]?.objectValue
        load = LoadState(source: source, cfg: per.map { h.mergeSource(h.baseConfig(), $0) } ?? h.baseConfig())
    }

    public func endLoad() {
        heartbeat.stop()
        guard let l = load else { return }
        l.aborted = true
        load = nil
        if l.securityCap != nil || l.policyCap != nil { h.capsChanged() }
    }

    /// Playback started (a `playing` of the load): starts the concurrency heartbeat when it is not running (§S6.7).
    public func onPlaybackStarted() {
        if let l = load, !l.aborted { heartbeat.start() }
    }

    /// The media ended or a fatal error stopped the load.
    public func onPlaybackStopped() { heartbeat.stop() }

    /// True while the concurrency heartbeat runs.
    public var heartbeatActive: Bool { heartbeat.active }

    public func addPluginFilters(_ req: DrmRequestFilter?, _ resp: DrmResponseFilter?) {
        if let req { pluginRequestFilters.append(req) }
        if let resp { pluginResponseFilters.append(resp) }
    }

    public func setRequestFilter(_ f: DrmRequestFilter?) { apiRequestFilter = f }

    public func setResponseFilter(_ f: DrmResponseFilter?) { apiResponseFilter = f }

    public func keySystem() -> String? { load?.selection?.keySystem }

    public func securityLevel() -> String? { load?.selection?.securityLevel }

    public func maxHeightCap() -> Double? { [load?.securityCap, load?.policyCap].compactMap { $0 }.filter { $0 > 0 }.min() }

    fileprivate func error(_ code: Int, _ extras: ErrorExtras) -> OpenPlayerError {
        let e = h.makeError(code, extras)
        h.emit("drm:error", e.toJSON())
        return e
    }

    private func current() throws -> LoadState {
        guard let l = load, !l.aborted else { throw h.makeError(9009, ErrorExtras(message: "no current load (superseded or unloaded)")) }
        return l
    }

    // ------------------------------------------------------------------ selection (§S6.3, no probe)

    public func selectKeySystem(_ signals: [ContentProtectionSignal]) throws -> KeySystemSelection? {
        let l = try current()
        let mapping = KeySystems.mapping(l.cfg)
        let keySignals = signals.filter { s in !KeySystems.namesOfSignal(s, mapping).contains(KeySystems.hlsAes128) }
        if keySignals.isEmpty { return nil }
        let order = KeySystems.order(keySignals, l.cfg, h.chain)
        guard let ks = order.first else {
            let configured = KeySystems.configured(l.cfg).joined(separator: ", ")
            throw error(4001, ErrorExtras(message: "no supported key system (configured \(configured.isEmpty ? "none" : configured))", severity: "fatal"))
        }
        let cfg = KeySystems.config(l.cfg, ks)
        let (s, v, a) = KeySystems.firstCandidate(ks, cfg, mapping)
        let url = cfg["licenseUrl"]?.stringValue ?? keySignals.first { $0.licenseUrl != nil && $0.keySystem == ks }?.licenseUrl
        let sel = KeySystemSelection(keySystem: ks, cdmId: s, robustnessVideo: v, robustnessAudio: a, securityLevel: KeySystems.securityLevel(ks, s, v, cfg),
                                     licenseUrl: url, sessionType: "temporary", persistentState: "optional")
        record(l, sel)
        return sel
    }

    private func record(_ l: LoadState, _ sel: KeySystemSelection) {
        l.selection = sel
        let video = sel.robustnessVideo ?? ""
        h.emit("drm:keysystem", [
            "id": .string(sel.keySystem), "robustness": video.isEmpty ? .null : .string(video), "keySystemString": .string(sel.cdmId),
            "securityLevel": .string(sel.securityLevel ?? "unknown"), "encryptionScheme": .str(sel.encryptionScheme),
        ])
        h.analytics("drm_keysystem_selected", [
            "key_system": .string(sel.keySystem), "key_system_string": .string(sel.cdmId), "video_robustness": .string(video),
            "audio_robustness": .string(sel.robustnessAudio ?? ""), "security_level": .string(sel.securityLevel ?? "unknown"),
            "encryption_scheme": .string(sel.encryptionScheme ?? "cenc"), "hdcp": .null, "session_type": .string(sel.sessionType ?? "temporary"),
        ], "analytics")
        let byLevel = l.cfg["outputPolicy"]?.objectValue?["maxHeightBySecurity"]?.objectValue
        let level = sel.securityLevel == "hardware-crypto" ? "hardware" : (sel.securityLevel ?? "unknown")
        l.securityCap = byLevel?[level]?.numberValue.flatMap { $0 > 0 ? $0 : nil }
        if l.securityCap != nil { h.capsChanged() }
    }

    // ------------------------------------------------------------------ pipeline plumbing

    private final class Deps: PipelineDeps {
        let m: DrmManager
        let l: LoadState?
        let kidCount: Int
        let urlHost: String?
        init(_ m: DrmManager, _ l: LoadState?, _ kidCount: Int, _ urlHost: String?) {
            self.m = m
            self.l = l
            self.kidCount = kidCount
            self.urlHost = urlHost
        }
        var clock: Clock { m.h.clock }
        func random() -> Double {
            let b = m.h.randomBytes(4)
            let v = UInt32(b[0]) << 24 | UInt32(b[1]) << 16 | UInt32(b[2]) << 8 | UInt32(b[3])
            return Double(v) / 4_294_967_296
        }
        func expand(_ url: String, _ headers: StringMap, _ texts: [String], _ o: DrmExpandOptions) async throws -> DrmExpanded {
            try await m.h.expand(url, headers, texts, o)
        }
        func send(_ method: String, _ url: String, _ headers: StringMap, _ body: [UInt8]?, _ purpose: String, _ timeoutMs: Double) async throws -> HttpResponse {
            try await m.h.send(method, url, headers, body, purpose, timeoutMs)
        }
        func requestFilters() -> [DrmRequestFilter] { m.pluginRequestFilters + (m.apiRequestFilter.map { [$0] } ?? []) }
        func responseFilters() -> [DrmResponseFilter] { (m.apiResponseFilter.map { [$0] } ?? []) + m.pluginResponseFilters }
        func emit(_ type: String, _ data: JSONObject) {
            if l?.aborted == true { return }
            m.h.emit(type, data)
            if type == "drm:licenserequest" && data["attempt"]?.numberValue == 1 {
                m.h.analytics("drm_license_requested", [
                    "key_system": data["keySystem"] ?? .null,
                    "message_type": data["messageType"].flatMap { $0.isNull ? nil : $0 } ?? .string("license-request"),
                    "kid_count": .int(kidCount), "url_host": .str(urlHost),
                ], "analytics")
            }
        }
        func log(_ level: String, _ message: String) { m.h.log(level, message) }
    }

    private func retry(_ cfg: JSONObject) -> (Int, Double, Double) {
        let r = cfg["retry"]?.objectValue
        return (max(1, (r?["maxAttempts"]?.numberValue ?? 3).toInt), max(0, r?["baseDelayMs"]?.numberValue ?? 500), max(1, r?["timeoutMs"]?.numberValue ?? 10000))
    }

    private func licenseUrlFor(_ cfg: JSONObject, _ ks: String, _ contentUrl: String?) -> String? {
        if let u = KeySystems.config(cfg, ks)["licenseUrl"]?.stringValue, !u.isEmpty { return u }
        if let c = contentUrl, !c.isEmpty { return c }
        return nil
    }

    private func mapFailure(_ f: PipelineFailure, _ ks: String, _ what: String) -> OpenPlayerError {
        let status = f.status.flatMap { $0 > 0 ? $0 : nil }
        var x = ErrorExtras(message: "\(what) \(f.message)", severity: "fatal", httpStatus: status, keySystem: ks)
        if f.reason == "aborted" { return h.makeError(9009, ErrorExtras(message: "\(what) request abandoned: the load was superseded")) }
        if f.reason == "macro" {
            x.message = "\(what) request not sent: \(f.message)"
            return error(f.macroCode ?? 7004, x)
        }
        if f.reason == "http", let s = status, (400...499).contains(s) { return error(4004, x) }
        return error(4003, x)
    }

    private func strMap(_ e: JSON?) -> StringMap {
        var m = StringMap()
        for (k, v) in e?.objectValue ?? JSONObject() { if let s = v.stringValue { m[k] = s } }
        return m
    }

    // ------------------------------------------------------------------ licences (§S6.4)

    public func exchange(_ msg: LicenseMessage) async throws -> [UInt8] {
        let l = try current()
        let cfg = l.cfg
        let ks = msg.keySystem.isEmpty ? (l.selection?.keySystem ?? KeySystems.configured(cfg).first ?? "widevine") : msg.keySystem
        let ksCfg = KeySystems.config(cfg, ks)
        let messageType: String
        switch msg.kind {
        case "renewal": messageType = "license-renewal"
        case "release": messageType = "license-release"
        case "provisioning": messageType = "provisioning"
        case "individualization": messageType = "individualization-request"
        default: messageType = "license-request"
        }
        let started = h.clock.now()
        let kids = msg.kids ?? DrmFormats.clearKeyRequestKids(msg.message)?.0.map(DrmFormats.kidHex) ?? []
        if ks == "clearkey" && msg.kind == "license" {
            let keys = strMap(ksCfg["keys"])
            if !keys.isEmpty, let req = DrmFormats.clearKeyRequestKids(msg.message) {
                let (lic, found) = DrmFormats.clearKeyLicense(req.0, keys, req.1)
                if found == 0 {
                    throw error(4004, ErrorExtras(message: "no inline ClearKey key (drm.keySystems.clearkey.keys) for the requested key IDs", severity: "fatal", keySystem: ks))
                }
                h.analytics("drm_license_received", [
                    "key_system": .string(ks), "message_type": .string(messageType), "latency_ms": 0, "bytes": .int(lic.count), "renewal": false, "attempts": 1,
                    "url_host": .null,
                ], "analytics")
                return lic
            }
        }
        let primary: String?
        switch msg.kind {
        case "renewal":
            if let u = cfg["renewal"]?.objectValue?["url"]?.stringValue, !u.isEmpty { primary = u } else { primary = licenseUrlFor(cfg, ks, msg.url) }
        case "provisioning", "individualization":
            if let u = cfg["provisioningUrl"]?.stringValue, !u.isEmpty {
                primary = u
            } else if let u = msg.url {
                primary = u
            } else {
                throw error(4007, ErrorExtras(message: "no \(msg.kind) URL (drm.provisioningUrl, §S6.4 step 9)", severity: "fatal", keySystem: ks))
            }
        default:
            primary = licenseUrlFor(cfg, ks, msg.url)
        }
        guard let primary else {
            throw error(4009, ErrorExtras(message: "no license URL for \(ks): Source.drm, drm.keySystems.\(ks).licenseUrl and the content give none (§S6.2)", severity: "fatal", keySystem: ks))
        }
        let failover = (msg.kind == "license" || msg.kind == "renewal") ? (cfg["failoverLicenseUrls"]?.arrayValue?.compactMap { $0.stringValue.flatMap { $0.isEmpty ? nil : $0 } } ?? []) : []
        let reqCfg = ksCfg["request"]?.objectValue
        let json = reqCfg?["format"]?.stringValue == "json" && reqCfg?["template"] != nil
        var defaults: StringMap = ["Content-Type": json ? "application/json" : DrmFormats.defaultContentType(ks)]
        var bytes = msg.message
        if !json && ks == "playready", let (b, hd) = DrmFormats.unpackPlayReady(msg.message) {
            bytes = b
            defaults = DrmFormats.mergeHeaders(defaults, hd)
        }
        let headers = DrmFormats.mergeHeaders(defaults, strMap(ksCfg["headers"]))
        let (maxAttempts, baseDelay, timeout) = retry(cfg)
        var contentId: String?
        if ks == "fairplay", let cid = msg.contentId {
            switch ksCfg["contentIdFrom"]?.stringValue ?? "skd-host" {
            case "content.id": contentId = l.source["contentId"]?.stringValue
            case "skd-full": contentId = cid
            default:
                if let m = (try? JSRegex("^skd://([^/?#]*)", caseInsensitive: true))?.firstMatch(cid), let host = m[1] {
                    contentId = host
                } else {
                    contentId = cid.hasPrefix("skd://") ? String(cid.dropFirst(6)) : cid
                }
            }
        }
        let call = PipelineCall(
            type: "license", keySystem: ks, messageType: messageType, purpose: "license", urls: [primary] + failover, method: "POST", headers: headers,
            bodyBytes: json ? nil : bytes, bodyJson: json ? reqCfg!["template"] : nil, challenge: msg.message, contentId: contentId,
            maxAttempts: maxAttempts, baseDelayMs: baseDelay, timeoutMs: timeout, started: started, aborted: { l.aborted }
        )
        let result: PipelineResult
        do {
            result = try await LicensePipeline.run(call, Deps(self, l, kids.count, DrmFormats.urlHost(primary)))
        } catch let f as PipelineFailure {
            let err = mapFailure(f, ks, "license")
            if err.code != 9009 {
                h.analytics("drm_license_failed", [
                    "key_system": .string(ks), "message_type": .string(messageType), "http_status": f.status.flatMap { $0 > 0 ? JSON.int($0) : nil } ?? .null,
                    "code": .int(err.code), "attempts": .int(f.attempts), "latency_ms": .num(f.latencyMs),
                    "url_host": .str(f.url.flatMap(DrmFormats.urlHost) ?? DrmFormats.urlHost(primary)),
                ], "analytics")
            }
            throw err
        }
        let unwrapped: UnwrappedLicense
        do {
            unwrapped = try DrmFormats.unwrapLicense(result.body, ksCfg["response"]?.objectValue ?? JSONObject())
        } catch let e as LicenseFormatError {
            h.analytics("drm_license_failed", [
                "key_system": .string(ks), "message_type": .string(messageType), "http_status": .int(result.status), "code": 4005,
                "attempts": .int(result.attempts), "latency_ms": .num(result.latencyMs), "url_host": .str(DrmFormats.urlHost(result.url)),
            ], "analytics")
            throw error(4005, ErrorExtras(message: "license response rejected: \(e.description)", severity: "fatal", keySystem: ks))
        }
        if let cap = unwrapped.policyMaxHeight, !l.aborted {
            l.policyCap = cap
            h.capsChanged()
        }
        if let t = unwrapped.fingerprintToken { h.onFingerprintToken(t) }
        h.analytics("drm_license_received", [
            "key_system": .string(ks), "message_type": .string(messageType), "latency_ms": .num(max(0, jsRound(h.clock.now() - started))),
            "bytes": .int(unwrapped.license.count), "renewal": .bool(msg.kind == "renewal"), "attempts": .int(result.attempts),
            "url_host": .str(DrmFormats.urlHost(result.url)),
        ], "analytics")
        return unwrapped.license
    }

    // ------------------------------------------------------------------ certificates and keys

    public func getServerCertificate(_ keySystem: String) async throws -> [UInt8]? {
        let l = try current()
        guard let tpl = KeySystems.config(l.cfg, keySystem)["certificateUrl"]?.stringValue, !tpl.isEmpty else { return nil }
        let key = keySystem + "|" + tpl
        if let (at, cert) = certificates[key], h.clock.wallNow() - at < 24 * 3600 * 1000 { return cert }
        let (maxAttempts, baseDelay, timeout) = retry(l.cfg)
        do {
            let r = try await LicensePipeline.run(
                PipelineCall(type: "certificate", keySystem: keySystem, messageType: nil, purpose: "certificate", urls: [tpl], method: "GET", headers: StringMap(),
                             maxAttempts: maxAttempts, baseDelayMs: baseDelay, timeoutMs: timeout, started: h.clock.now(), aborted: { l.aborted }),
                Deps(self, l, 0, nil))
            if r.body.isEmpty {
                throw PipelineFailure(reason: "http", message: "certificate response is empty", status: r.status, attempts: r.attempts, latencyMs: r.latencyMs, url: r.url)
            }
            certificates[key] = (h.clock.wallNow(), r.body)
            return r.body
        } catch let f as PipelineFailure {
            if f.reason == "aborted" { throw h.makeError(9009, ErrorExtras(message: "certificate request abandoned: the load was superseded")) }
            let fatal = keySystem == "fairplay"
            let e = error(4002, ErrorExtras(message: "server certificate for \(keySystem) not available: \(f.message)", severity: fatal ? "fatal" : "recoverable",
                                            httpStatus: f.status.flatMap { $0 > 0 ? $0 : nil }, keySystem: keySystem))
            if fatal { throw e }
            h.raise(e)
            return nil
        }
    }

    public func fetchKey(_ req: KeyRequest) async throws -> [UInt8] {
        let l = try current()
        let kcfg = KeySystems.config(l.cfg, KeySystems.hlsAes128)
        let (maxAttempts, baseDelay, timeout) = retry(l.cfg)
        let literal = req.url.replacingOccurrences(of: "${", with: "$${")
        let headers = DrmFormats.mergeHeaders(req.headers.mapValues { $0.replacingOccurrences(of: "${", with: "$${") }, strMap(kcfg["headers"]))
        do {
            return try await LicensePipeline.run(
                PipelineCall(type: "key", keySystem: KeySystems.hlsAes128, messageType: nil, purpose: "key", urls: [literal], method: req.method, headers: headers,
                             maxAttempts: maxAttempts, baseDelayMs: baseDelay, timeoutMs: timeout, started: h.clock.now(), aborted: { l.aborted }),
                Deps(self, l, 0, nil)).body
        } catch let f as PipelineFailure {
            throw mapFailure(f, KeySystems.hlsAes128, "key")
        }
    }

    // ------------------------------------------------------------------ key statuses (§S6.5)

    public func onKeyStatuses(_ statuses: [KeyStatus]) {
        guard let l = load, !l.aborted else { return }
        let ks0 = l.selection?.keySystem ?? statuses.lazy.compactMap(\.keySystem).first ?? KeySystems.configured(l.cfg).first ?? "unknown"
        for s in statuses {
            let kid = DrmFormats.kidHex(s.kid)
            if l.keyStatus[kid] == s.status { continue }
            l.keyStatus[kid] = s.status
            let ks = s.keySystem ?? ks0
            h.emit("drm:keystatus", ["kid": .string(kid), "status": .string(s.status), "keySystem": .string(ks)])
            let kidHash = (try? Encoding.fromHex(kid)).map { Encoding.hex(Digest.sha256($0)) } ?? Digest.sha256Hex(kid)
            h.analytics("drm_key_status", ["key_system": .string(ks), "kid_hash": .string(kidHash), "status": .string(s.status)], "analytics")
            applyStatus(l, kid, s.status, ks)
        }
    }

    private func applyStatus(_ l: LoadState, _ kid: String, _ status: String, _ ks: String) {
        switch status {
        case "output-restricted":
            let policy = l.cfg["outputPolicy"]?.objectValue
            if policy?["onOutputRestricted"]?.stringValue == "error" {
                h.fatal(error(4010, ErrorExtras(message: "key \(kid) is output-restricted (drm.outputPolicy.onOutputRestricted error)", severity: "fatal", keySystem: ks)))
            } else if !l.restrictedRaised {
                l.restrictedRaised = true
                h.raise(error(4010, ErrorExtras(message: "key \(kid) is output-restricted: variants using it are removed (downgrade)", severity: "recoverable", keySystem: ks)))
            }
        case "expired":
            if h.isLive() {
                h.raise(error(4011, ErrorExtras(message: "key \(kid) expired; live content waits for a new licence", severity: "warning", keySystem: ks)))
            } else {
                h.fatal(error(4011, ErrorExtras(message: "key \(kid) expired and is not renewable", severity: "fatal", keySystem: ks)))
            }
        case "internal-error":
            let n = (l.internalErrors[kid] ?? 0) + 1
            l.internalErrors[kid] = n
            if n >= 2 {
                h.fatal(error(4012, ErrorExtras(message: "CDM internal error for key \(kid) after one session recreation", severity: "fatal", keySystem: ks)))
            } else {
                h.log("warn", "CDM internal error for key \(kid): the engine recreates the session once")
            }
        default:
            break
        }
    }

    // ------------------------------------------------------------------ concurrency (§S6.7)

    fileprivate func onDenied(_ action: String, _ message: String?) {
        h.analytics("concurrency_denied", ["action": .string(action), "subscriber_id_hash": .str(h.subscriberIdHash())], "compliance")
        let text = message ?? "error.concurrency"
        switch action {
        case "stop-with-message":
            h.fatal(error(4020, ErrorExtras(message: "concurrency limit: \(text)", severity: "fatal")))
        case "pause":
            h.pausePlayback()
            h.raise(error(4020, ErrorExtras(message: "concurrency limit (paused): \(text)", severity: "recoverable")))
        default:
            h.raise(error(4020, ErrorExtras(message: "concurrency limit (logged): \(text)", severity: "warning")))
        }
    }
}
