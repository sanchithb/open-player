import Foundation

/// Creates a player (§S2.1 OpenPlayer.create, flow F1). Throws an ``OpenPlayerError`` (7001, 7003, 7007 …).
@MainActor
public func createPlayer(_ options: CreateOptions, _ services: PlatformServices, _ engines: [EngineFactory] = [], _ env: PlayerEnvironment = PlayerEnvironment()) async throws -> Player {
    try await PlayerImpl.create(options, services, engines, env)
}

/// Thrown by an engine's play() when the platform refuses playback (the web's NotAllowedError); mapped to 9005.
public struct PlayRefusedError: Error, CustomStringConvertible {
    public let reason: String
    public let message: String
    public init(reason: String, message: String? = nil) {
        self.reason = reason
        self.message = message ?? reason
    }
    public var description: String { message }
}

/// The Player facade (§7 module 1, §S2.1; Swift port of packages/js/core/src/player/player.ts and of the Kotlin
/// `PlayerImpl.kt`): wires the core modules — ConfigManager, the playback state machine, the source resolver, the track
/// manager, engines, the overlay scheduler, the DRM manager, the error pipeline and the logger — onto
/// ``PlatformServices`` and the registered engines.
///
/// Flows: F1 create and load (§8), §S3 rules 1–14, §S4.2–§S4.6 (configuration), §S5 (engines, fallback to the next engine
/// on 2002), §S13 (errors, auto-retry, support codes), §S11 (logging). The rules made exact by the TS facade (Appendix
/// C25) hold here unchanged: the engine pipeline of a load runs after load() returns; track preferences are applied when
/// the engine publishes its lists, before the state machine sees them; muted-fallback autoplay; auto-retry (§S13.4);
/// playback.muted until setMuted(); playback.loop.
///
/// Swift specifics (§S2.3): every member runs on the main actor; JavaScript `await` points of the reference that may
/// complete synchronously in Swift are kept as ``PlayerLoop/yield()`` where the order of observable effects depends on
/// them (as in the Kotlin port), so event and request order match the reference.
@MainActor
final class PlayerImpl: Player {
    private let services: PlatformServices
    private let rng: RandomSource
    private let cm: ConfigManager
    private let baseExtends: [JSONObject]
    private let baseMain: JSONObject
    private let baseConfigOverrides: JSONObject?
    private let host: JSONObject
    private let deviceId: String
    private let idShort: String
    private let tokenProviders: [String: TokenProvider]
    private let scopeCfg: String
    private let scopeAchieved: String
    private let engineFactories: [EngineFactory]
    private let plugins: [Plugin]
    private let docs: ConfigDocuments
    private let rt: MacroRuntime
    private let hooks: PlayerHooks
    private let res: PlayerResources
    private let catalogue: ErrorCatalogue
    private let mapper: PlatformErrorMapper
    private let packageVersion: String
    private let packageName: String
    let clock: Clock
    private var cfg: JSONObject
    private var locks: [String]
    private var profiles: [ComplianceProfile]
    private var patches: [JSONObject] = []
    private let device: DeviceInfo
    private let chain: [String]
    private var view: Size
    private let scaling: String
    private var naturalSize: Size?
    private var pendingNaturalSize: Size?
    private var source: JSONObject?
    private var lastSource: JSONObject?
    private var sessionId: String?
    private var sessionStartedAt: String?
    private var sessionSeq = 0
    private var playerSeq = 0
    private var appScreen = "player"
    private var destroyed = false
    private var adapters: [String: Deferred<EngineAdapter>] = [:]
    private var adapterOrder: [String] = []
    private var adapterSubs: [@MainActor () -> Void] = []
    private var active: EngineAdapter?
    private var activeFormat: String?
    private var loadGen = -1
    private var mapperCache: [EngineMappingTable: PlatformErrorMapper] = [:]
    private var accepted = 0
    private var discarded = 0
    private var rate = 1.0
    private var volume = 1.0
    private var muted: Bool
    private var mutedByApi = false
    private var apiAbr = AbrConstraints()
    private var mutedFallbackGen = -1
    private var tracksPublished = false
    private var stateBeforeError: String?
    private var retryAttempts = 0
    private var retryTimer: Int?
    private var refreshTimer: Int?
    private var stats = Stats()
    private var lastErrors: [JSONObject] = []
    private var unsubDisplay: [@MainActor () -> Void] = []
    private var listeners: [(Int, @MainActor (PlayerEvent) -> Void)] = []
    private var nextListenerId = 0
    private var streams: [Int: AsyncStream<PlayerEvent>.Continuation] = [:]
    private let tracks = TrackManager()

    private struct Stats {
        var startupMs: Double?
        var rebufferCount = 0
        var rebufferMs = 0.0
        var bandwidthKbps: Double?
        var bytes = 0.0
        var latencySec: Double?
    }

    let id: String
    private let playerSuffix: String

    private(set) var logger: Logger!
    private var sm: PlaybackStateMachine!
    private var scheduler: OverlayScheduler!
    private var drmManager: DrmManager!
    /// ${wm.token}: the latest fingerprint token of a JSON licence (§S6.11).
    private var wmToken: String?
    private var engineServicesImpl: EngineServicesImpl!
    private var hostsKeepAlive: [AnyObject] = []

    private var configImpl: ConfigApiImpl!
    private var overlaysImpl: OverlayApiImpl!
    private var diagnosticsImpl: DiagnosticsApiImpl!
    private var drmImpl: DrmApiImpl!
    private var stubs: UnsupportedApis!
    var config: ConfigApi { configImpl }
    var overlays: OverlayApi { overlaysImpl }
    var diagnostics: DiagnosticsApi { diagnosticsImpl }
    var drm: DrmApi { drmImpl }
    var commands: CommandApi { stubs }
    var timeline: TimelineApi { stubs }
    var thumbnails: ThumbnailApi { stubs }
    var ads: AdsApi { stubs }
    var analytics: AnalyticsApi { stubs }
    var captions: CaptionsApi { stubs }
    var liveTv: LiveTvApi { stubs }
    var offline: OfflineApi { stubs }
    let ui: UiApi? = nil
    private(set) var internals: PlayerInternals!

    private init(
        services: PlatformServices, env: PlayerEnvironment, rng: RandomSource, cm: ConfigManager, resolvedConfig: JSONObject, resolvedLocks: [String],
        resolvedProfiles: [ComplianceProfile], baseExtends: [JSONObject], baseMain: JSONObject, baseConfigOverrides: JSONObject?, host: JSONObject,
        deviceId: String, idShort: String, tokenProviders: [String: TokenProvider], scopeCfg: String, scopeAchieved: String, engineFactories: [EngineFactory],
        plugins: [Plugin], docs: ConfigDocuments, rt: MacroRuntime
    ) {
        self.services = services
        self.rng = rng
        self.cm = cm
        self.baseExtends = baseExtends
        self.baseMain = baseMain
        self.baseConfigOverrides = baseConfigOverrides
        self.host = host
        self.deviceId = deviceId
        self.idShort = idShort
        self.tokenProviders = tokenProviders
        self.scopeCfg = scopeCfg
        self.scopeAchieved = scopeAchieved
        self.engineFactories = engineFactories
        self.plugins = plugins
        self.docs = docs
        self.rt = rt
        hooks = env.hooks
        res = env.resources
        catalogue = res.catalogue
        mapper = res.mappings
        packageVersion = env.packageVersion
        packageName = env.packageName
        clock = services.clock
        cfg = resolvedConfig
        locks = resolvedLocks
        profiles = resolvedProfiles
        device = services.device.info()
        chain = deviceKeyChain(device)
        view = services.display?.viewSize() ?? Size(1920, 1080)
        scaling = env.hooks.scaling
        id = Ids.uuidv7(services.clock.wallNow()) { n in services.crypto.randomBytes(n) }
        playerSuffix = Digest.supportSuffix(id)
        muted = resolvedConfig.section("playback")["muted"]?.boolValue == true
        setUp()
    }

    /// The parts of the constructor that need `self`.
    private func setUp() {
        logger = Logger(clock: clock, sink: services.log, onRecord: { [weak self] r in self?.hooks.onLog?(r) }, playerId: { [weak self] in self?.id },
                        sessionId: { [weak self] in self?.sessionId })
        logger.configure(section("logging"))
        let control = EngineControlImpl(self)
        hostsKeepAlive.append(control)
        sm = PlaybackStateMachine(
            clock: clock,
            engine: control,
            emit: { [unowned self] type, data in self.onStateMachineEvent(type, data) },
            settings: { [unowned self] in
                let pb = self.section("playback")
                let st = self.section("streaming")
                return StateMachineSettings(
                    autoplay: pb["autoplay"]?.boolValue == true || pb["autoplay"]?.stringValue == "muted-fallback",
                    stallWatchdogMs: st["stallWatchdogMs"]?.numberValue ?? 2000,
                    stallMaxRecoveries: st["stallMaxRecoveries"]?.numberValue?.toInt ?? 3,
                    startPosition: pb["startPosition"]?.numberValue
                )
            },
            makeError: { [unowned self] code, extras in self.makeError(code, extras) },
            onFirstFrame: { [unowned self] _ in self.onFirstFrame() },
            log: { [unowned self] msg, data in self.logger.log("debug", "engine", msg, json: data) },
            makeCallError: { [unowned self] code, extras, call in self.makeError(code, extras, call) },
            callSession: { [unowned self] in self.sessionId }
        )
        scheduler = OverlayScheduler(SchedulerEnvImpl(self))
        drmManager = DrmManager(DrmHostImpl(self))
        hostsKeepAlive.append(drmManager)
        engineServicesImpl = EngineServicesImpl(self)
        stubs = UnsupportedApis { [weak self] message in
            self?.callError(9002, message) ?? OpenPlayerError(CatalogueEntry(9002, "FEATURE_UNSUPPORTED", "platform", "warning", nil, false), ErrorExtras(message: message))
        }
        drmImpl = DrmApiImpl(self)
        configImpl = ConfigApiImpl(self)
        overlaysImpl = OverlayApiImpl(self)
        diagnosticsImpl = DiagnosticsApiImpl(self)
        if let d = services.display { unsubDisplay.append(d.onViewResize { [weak self] size in self?.onViewResize(size) }) }
        internals = InternalsImpl(self)
    }

    // ------------------------------------------------------------------ helpers

    func section(_ name: String) -> JSONObject { cfg.section(name) }

    private func drmConfig() -> JSONObject {
        let base = section("drm")
        guard let per = source?["drm"]?.objectValue else { return base }
        return Merge.mergeLayer(base, per, cm.keyed)
    }

    private func runtime(_ callSession: CallSession? = nil) -> ErrorRuntime {
        var r = ErrorRuntime(ts: Time.isoMs(clock.wallNow()), sessionId: sessionId, supportSuffix: sessionId.map(Digest.supportSuffix) ?? playerSuffix,
                             position: source != nil ? sm.position : nil)
        // An error that rejects an API call carries the session in which the call was made (§S13.1).
        if let callSession {
            r.sessionId = callSession.sessionId
            r.supportSuffix = callSession.sessionId.map(Digest.supportSuffix) ?? playerSuffix
        }
        return r
    }

    func makeError(_ code: Int, _ extras: ErrorExtras = ErrorExtras(), _ callSession: CallSession? = nil) -> OpenPlayerError {
        var x = extras
        if x.attempts == nil { x.attempts = retryAttempts }
        if let u = x.url { x.url = logger.redactUrl(u) }
        return OpenPlayerError(catalogue.get(code), x, runtime(callSession))
    }

    /// An error that rejects an API call: logged, never emitted as an event (§S13.1).
    func callError(_ code: Int, _ message: String) -> OpenPlayerError {
        let e = makeError(code, ErrorExtras(message: message))
        logger.log("warn", "platform", "API call rejected: \(code) \(e.name): \(message)", ["code": .of(code)])
        return e
    }

    fileprivate func assertAlive(_ method: String) throws {
        if destroyed { throw callError(9010, "\(method)() on a destroyed player") }
    }

    private func recordError(_ data: JSONObject) {
        let sev = data["severity"]?.stringValue ?? data["severity"].map { $0.stringify() } ?? "undefined"
        let level: String
        switch sev {
        case "fatal": level = "fatal"
        case "recoverable": level = "error"
        default: level = "warn"
        }
        let code = data["code"]?.numberValue ?? .nan
        logger.log(level, categoryLog(code), "\(jsString(data["code"])) \(jsString(data["name"])): \(jsString(data["message"]))",
                   ["code": .of(data["code"] ?? .null), "platformCode": .of(data["platformCode"] ?? .null), "severity": .string(sev)])
        lastErrors.append(data)
        if lastErrors.count > 20 { lastErrors.removeFirst() }
    }

    /// Emits an error object as `error` (fatal) or `warning` (§S13.1) and logs it (§S11).
    func emitError(_ e: OpenPlayerError) {
        let data = e.toJSON()
        recordError(data)
        emit(e.severity == "fatal" ? "error" : "warning", data)
    }

    /// Raises a non-fatal error (warning event).
    @discardableResult
    func raise(_ code: Int, _ extras: ErrorExtras = ErrorExtras()) -> OpenPlayerError {
        let e = makeError(code, extras)
        emitError(e)
        return e
    }

    private func emitIssue(_ i: ConfigIssue) {
        emitError(makeError(i.code, ErrorExtras(message: i.message, severity: i.code == 7001 ? "recoverable" : "warning", reason: i.reason)))
    }

    fileprivate func emit(_ type: String, _ data: JSONObject) {
        hooks.onEvent?(type, data)
        if !listeners.isEmpty || !streams.isEmpty {
            let ev = PlayerEvent(type: type, data: data)
            for (_, l) in listeners { l(ev) }
            for (_, c) in streams { c.yield(ev) }
        }
    }

    private func onStateMachineEvent(_ type: String, _ data: JSONObject) {
        switch type {
        case "error", "warning": recordError(data)
        case "firstframe": if let s = data["startupMs"]?.numberValue { stats.startupMs = s }
        case "bufferingend":
            if data["cause"]?.stringValue == "rebuffer" {
                stats.rebufferCount += 1
                stats.rebufferMs += data["durationMs"]?.numberValue ?? 0
            }
        case "loaded": tracksPublished = true
        case "statechange":
            let to = data["to"]?.stringValue
            if to == "error" { stateBeforeError = data["from"]?.stringValue }
            // §S6.7: the heartbeat runs from the first `playing` of a load (and again after `ended` or a denial pause).
            if to == "playing" { drmManager.onPlaybackStarted() }
            if to == "error" || to == "ended" || to == "stopped" { drmManager.onPlaybackStopped() }
        default: break
        }
        emit(type, data)
        if type == "error" { maybeAutoRetry(data) }
    }

    /// Fields of a concurrency heartbeat (§S6.7).
    fileprivate func heartbeatFacts() -> HeartbeatFacts {
        let st = sm.state
        let state = ["playing", "paused", "buffering", "seeking"].contains(st) ? st : "paused"
        let ident = section("identity")
        let mode = ident["hash"]?.stringValue ?? "client"
        let uid = host["userId"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
        let salt = ident["salt"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
        let userId = uid.map { u in mode == "client" ? Digest.sha256Hex(salt.map { "\($0):\(u)" } ?? u) : u }
        return HeartbeatFacts(sessionId: sessionId, deviceId: deviceId, userId: userId, contentId: source?["contentId"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 },
                              state: state, positionSec: sm.firstFrameShown ? sm.position : nil, ts: Time.isoMs(clock.wallNow()))
    }

    private func onFirstFrame() {
        if let p = pendingNaturalSize { naturalSize = p }
        if scopeAchieved == "player" {
            scheduler.startLocalSchedule(true)
        } else if naturalSize != nil {
            scheduler.relayout()
        }
    }

    private func onViewResize(_ size: Size) {
        if destroyed { return }
        view = size
        emit("resize", ["width": .num(size.width), "height": .num(size.height)])
        scheduler.relayout()
    }

    fileprivate func flush() async {
        for _ in 0..<3 {
            await services.loop.settle()
            await scheduler.idle()
        }
    }

    func macroValues() -> MacroValues {
        let app = section("app")
        let src = source ?? JSONObject()
        let attrs = host.section("attributes")
        let live = src["isLive"]?.boolValue == true || sm.isLive()
        let dur = sm.getDuration()
        var v: MacroValues = [:]
        v["device"] = deviceValues(device, deviceId, idShort, view)
        v["app"] = appValues(app)
        v["user"] = userValues(host)
        v["host"] = attrs.map { ($0.key, MacroValue($0.value)) }
        v["session"] = [("id", .str(sessionId)), ("startedAt", .str(sessionStartedAt))]
        v["content"] = source != nil ? [
            ("id", MacroValue(src["contentId"])),
            ("channelId", MacroValue(src["channelId"])),
            ("type", .string(live ? (src["channelId"]?.stringValue != nil ? "linear" : "live") : "vod")),
            ("title", MacroValue(src["title"])),
            ("durationSec", dur.isFinite ? .number(dur) : .null),
        ] : []
        v["player"] = [("version", .string(packageVersion)), ("specVersion", .string(playerSpecVersion)), ("engine", .str(active?.id))]
        v["geo"] = host.section("geo").map { ($0.key, MacroValue($0.value)) }
        v["subscriber"] = [("id", MacroValue(host["subscriberId"])), ("vc", MacroValue(attrs["vc"]))]
        return v
    }

    private func timeoutFn() -> TokenTimeout {
        let clock = self.clock
        return { ms, message, block in try await raceTimeout(clock, ms, message, block) }
    }

    /// Builds and sends one request from templates (§S4.5).
    func request(_ tpl: TemplatedRequest, _ opts: TemplatedRequestOptions) async throws -> TemplatedResponse {
        var values = macroValues()
        if let c = opts.challenge { values["challenge"] = [("base64", .string(Encoding.base64(c))), ("base64url", .string(Encoding.base64url(c))), ("hex", .string(Encoding.hex(c)))] }
        let expanded: ExpandedRequest
        do {
            expanded = try await Macros.expandRequest(
                RequestTemplate(url: tpl.url, headers: tpl.headers, body: tpl.body),
                RequestExpandOptions(purpose: opts.purpose, values: values, contentId: opts.contentId, keySystem: opts.keySystem, drmTemplate: opts.drmTemplate,
                                     tokenProviders: tokenProviders, timeout: timeoutFn()),
                rt)
        } catch let e as MacroError {
            // The reference awaits the (rejected) expansion: the outcome is known after the work queued so far.
            try await services.loop.yield()
            return TemplatedResponse(error: makeError(e.code, ErrorExtras(message: "\(opts.purpose) request not sent: \(e.message)", severity: opts.needed ? "fatal" : "warning")))
        }
        // The reference awaits the expansion: the request goes out after the work queued so far.
        try await services.loop.yield()
        do {
            let body = tpl.bodyBytes ?? expanded.body.map(Encoding.utf8)
            let req = HttpRequest(url: expanded.url, method: tpl.method, headers: expanded.headers, body: body, purpose: opts.purpose)
            let http = services.http
            let response: HttpResponse
            if let t = opts.timeoutMs, t > 0 {
                response = try await raceTimeout(clock, t, "timeout after \(JsNumber.toString(t)) ms") { try await http.fetch(req) }
            } else {
                response = try await http.fetch(req)
            }
            return TemplatedResponse(response: response)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return TemplatedResponse(networkError: errorMessage(error))
        }
    }

    /// Analytics record (§S10.2 envelope). P1 produces overlay proofs and DRM records only; P4 adds sinks and the catalogue.
    fileprivate func analyticsRecord(_ name: String, _ data: JSONObject, _ purpose: String) {
        let sinks = section("analytics")["sinks"]?.arrayValue ?? []
        let sink = sinks.first { s in
            guard let o = s.objectValue else { return false }
            let p = o["purpose"].flatMap { $0.isNull ? nil : primitiveContent($0) } ?? "analytics"
            return p == purpose && o["id"]?.stringValue != nil
        }?.objectValue
        let inSession = sessionId != nil && source != nil
        let src = source ?? JSONObject()
        let seq: Int
        if inSession {
            sessionSeq += 1
            seq = sessionSeq
        } else {
            playerSeq += 1
            seq = playerSeq
        }
        let live = src["isLive"]?.boolValue == true || sm.isLive()
        let dur = sm.getDuration()
        let ns = naturalSize
        let display = services.display
        let crypto = services.crypto
        let event: JSONObject = [
            "event_id": .string(Ids.uuidv7(clock.wallNow()) { n in crypto.randomBytes(n) }),
            "event": .string(name),
            "seq": .int(seq),
            "ts": .string(Time.isoMs(clock.wallNow())),
            "mono_ms": .num(clock.now().rounded(.down)),
            "clock_offset_ms": .null,
            "session_id": inSession ? .string(sessionId!) : .null,
            "player_id": .string(id),
            "content": inSession ? [
                "id": .str(src["contentId"]?.stringValue),
                "type": .string(live ? (src["channelId"]?.stringValue != nil ? "linear" : "live") : "vod"),
                "channel_id": .str(src["channelId"]?.stringValue),
                "duration_s": dur.isFinite ? .num(dur) : .null,
                "rating": .null,
            ] : .null,
            "playback": inSession ? [
                "position_s": .num(sm.position), "state": .string(sm.state), "context": "content",
                "engine": .str(active?.id),
                "bitrate_kbps": tracks.currentVariant()?.bitrateKbps.map { JSON.num($0) } ?? .null,
                "width": ns.map { JSON.num($0.width) } ?? .null, "height": ns.map { JSON.num($0.height) } ?? .null,
                "fps": .null, "video_codec": .null, "audio_codec": .null,
                "audio_lang": .str(tracks.audioLanguage()), "text_lang": .null,
                "rate": .num(rate), "volume": .num(volume), "muted": .bool(muted),
                "fullscreen": .bool((display as? FullscreenDisplay)?.isFullscreen() ?? false),
                "pip": .bool((display as? PictureInPictureDisplay)?.isPictureInPicture() ?? false),
                "casting": false,
                "live_latency_s": stats.latencySec.map { JSON.num($0) } ?? .null, "buffer_s": .null,
                "bandwidth_kbps": stats.bandwidthKbps.map { JSON.num($0) } ?? .null, "cdn": .null,
            ] : .null,
            "data": .object(data),
        ]
        let sinkId = sink?["id"]?.stringValue ?? "capture"
        logger.log("debug", "analytics", "analytics event \(name)", ["sink": .string(sinkId), "purpose": .string(purpose)])
        hooks.onAnalytics?(sinkId, purpose, event)
    }

    fileprivate func mapPlatformError(_ input: MapInput, _ table: EngineMappingTable?) -> EngineErrorMapping? {
        var m = mapper
        if let table {
            if let cached = mapperCache[table] {
                m = cached
            } else {
                m = PlatformErrorMapper(mapper.sources + table.sources, mapper.common, mapper.rows + table.rows)
                mapperCache[table] = m
            }
        }
        let r = m.resolve(input)
        if r.via == "unknown-source" || r.via == "namespace-mismatch" { return nil }
        guard let code = r.code else { return EngineErrorMapping(code: nil, severity: "warning", via: r.via, rule: r.rule?.id) }
        var severity = catalogue.get(code).severity
        if (1002...1004).contains(code) && input.context?.requestType == "manifest" { severity = "fatal" }
        return EngineErrorMapping(code: code, severity: severity, via: r.via, rule: r.rule?.id)
    }

    // ------------------------------------------------------------------ plugins and remote refresh

    private func setupPlugins() async {
        let entries = (cfg["plugins"]?.arrayValue ?? []).compactMap(\.objectValue)
        for p in plugins {
            let mine = entries.filter { $0["name"]?.stringValue == p.name }
            let list: [JSONObject] = mine.isEmpty ? [["id": .string(p.name), "options": .object(JSONObject())]] : mine
            for e in list {
                do {
                    try await p.setup(PluginContextImpl(self, p, e))
                } catch is CancellationError {
                    return
                } catch {
                    raise(7008, ErrorExtras(message: "plugin \(p.name) failed in setup: \(errorMessage(error))", reason: p.name))
                }
            }
        }
    }

    private func scheduleRemoteRefresh() {
        if let t = refreshTimer { clock.clearTimer(t) }
        refreshTimer = nil
        let remote = section("remote")
        guard let url = remote["url"]?.stringValue, !url.isEmpty else { return }
        let sec = remote["refreshIntervalSec"]?.numberValue.flatMap { $0 > 0 ? $0 : nil } ?? 900
        let b = services.crypto.randomBytes(2)
        let u = Double(Int(b[0]) << 8 | Int(b[1])) / 65536
        let delay = jsRound(sec * 1000 * (0.9 + 0.2 * u))
        refreshTimer = clock.setTimer(delay) { [weak self] in
            guard let self else { return }
            self.refreshTimer = nil
            if self.destroyed { return }
            PlayerLoop.main.launchImmediate { [weak self] in
                guard let self else { return }
                _ = try? await self.refresh()
                self.scheduleRemoteRefresh()
            }
        }
    }

    // ------------------------------------------------------------------ configuration API (§S2.1 ConfigApi)

    fileprivate func configure(_ patch: JSONObject) -> ConfigureResult {
        let r = cm.configure(ActiveConfig(config: cfg, locks: locks, profiles: profiles), patch)
        for i in r.issues { emitIssue(i) }
        if let firstReject = r.result.rejected.first(where: { $0.code == 7001 }) {
            emit("config:error", ["code": 7001, "reason": .string(firstReject.reason), "rejected": .array(r.result.rejectedJSON())])
        } else if r.changed {
            cfg = r.config
            patches.append(patch)
            emit("config:updated", ["applied": .strings(r.result.applied), "deferred": .array(r.result.deferredJSON())])
            applyHot(r.result.applied)
        }
        return r.result
    }

    private func applyHot(_ applied: [String]) {
        logger.configure(section("logging"))
        if applied.contains(where: { $0 == "/" || $0.hasPrefix("/streaming/abr") }) { pushAbrConstraints() }
        if applied.contains(where: { $0 == "/" || $0.hasPrefix("/overlays/fingerprint") }) {
            if scopeAchieved != "player" || sm.firstFrameShown { scheduler.startLocalSchedule(scopeAchieved == "player") }
        }
    }

    /// ConfigApi.refresh(): fetch layer 6 again and re-resolve layers 1–9 (§S4.3); rejected as a whole on failure.
    fileprivate func refresh() async throws -> Bool {
        var warnings: [OpenPlayerError] = []
        let m5 = Merge.mergeAll([cm.defaults, hooks.platformDefaults ?? res.platformDefaults ?? JSONObject()] + baseExtends + [baseMain], cm.keyed)
        let remote = try await docs.fetchRemote(m5, { [unowned self] code, extras in self.makeError(code, extras) }, &warnings)
        for w in warnings { emitError(w) }
        if let fatal = remote.fatal {
            emitError(makeError(fatal.code, ErrorExtras(message: fatal.message, severity: "recoverable")))
            return false
        }
        let resolved = cm.resolve(extends: baseExtends, main: baseMain, remote: remote.layer, configOverrides: baseConfigOverrides, sessionId: sessionId)
        if let fatalIssue = resolved.issues.first(where: { $0.severity == "fatal" }) {
            emitError(makeError(7001, ErrorExtras(message: "refresh rejected: \(fatalIssue.message)", severity: "recoverable", reason: fatalIssue.reason ?? "validation")))
            emit("config:error", ["code": 7001, "reason": .string(fatalIssue.reason ?? "validation")])
            return false
        }
        var config = resolved.config
        for p in patches { config = Merge.mergeLayer(config, cm.configure(ActiveConfig(config: config, locks: resolved.locks, profiles: resolved.profiles), p).config, cm.keyed) }
        for i in resolved.issues { emitIssue(i) }
        cfg = config
        locks = resolved.locks
        profiles = resolved.profiles
        emit("config:updated", ["applied": .strings(["/"]), "deferred": .array([])])
        applyHot(["/"])
        return remote.layer != nil
    }

    // ------------------------------------------------------------------ engine pipeline (§S5)

    private func superseded(_ gen: Int) -> Bool { destroyed || loadGen != gen || sm.generation != gen }

    fileprivate func engineLoad(_ source: JSONObject, _ startPosition: Double?, _ gen: Int) {
        loadGen = gen
        active = nil
        activeFormat = nil
        drmManager.beginLoad(source)
        PlayerLoop.main.launchImmediate { [weak self] in
            guard let self else { return }
            do {
                try await self.runEngineLoad(source, startPosition, gen)
            } catch is CancellationError {
                return
            } catch {
                self.logger.log("error", "engine", "engine pipeline failed", ["error": .string(errorMessage(error))])
                if !self.superseded(gen) { self.feedEngineError(gen, EngineError(3003, "engine pipeline failed: \(errorMessage(error))")) }
            }
        }
    }

    private func runEngineLoad(_ src: JSONObject, _ startPosition: Double?, _ gen: Int) async throws {
        let url = src["url"]?.stringValue ?? ""
        let detected = try await SourceResolver.detectFormat(url, src["type"]?.stringValue) { [unowned self] u in try await self.probeContentType(u) }
        try await services.loop.yield()
        if superseded(gen) { return }
        let drmMember = src["drm"]?.objectValue
        let info = SourceInfo(url: url, format: detected.format, mimeType: detected.mimeType, isProtected: drmMember != nil && !drmMember!.isEmpty, isLive: src["isLive"]?.boolValue)
        let choice = SourceResolver.engineChoice(src, section("playback"), chain)
        let order = try await SourceResolver.orderEngines(choice, engineFactories, info, services)
        try await services.loop.yield()
        if superseded(gen) { return }
        for id in order.unknown { logger.log("warn", "engine", "engine \(id) named by playback.engine is not registered", ["engine": .string(id)]) }
        var tried = order.rejected
        for f in order.candidates {
            if superseded(gen) { return }
            let adapter: EngineAdapter
            do {
                adapter = try await ensureAdapter(f).value()
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                logger.log("error", "engine", "engine \(f.id) failed to attach", ["error": .string(errorMessage(error))])
                tried.append(f.id)
                continue
            }
            try await services.loop.yield()
            if superseded(gen) { return }
            active = adapter
            activeFormat = detected.format
            do {
                configureAdapter(adapter)
                let req = try await buildLoadRequest(gen, src, startPosition, detected, adapter)
                try await services.loop.yield()
                if superseded(gen) { return }
                logger.log("info", "engine", "loading with \(f.id)", ["engine": .string(f.id), "format": .string(detected.format), "via": .string(detected.via), "generation": .of(gen)])
                let result = try await adapter.load(req)
                try await services.loop.yield()
                if superseded(gen) { return }
                logger.log("debug", "engine", "engine \(f.id) loaded", ["format": .string(result.format), "isLive": .bool(result.isLive), "durationSec": .of(result.durationSec)])
                return
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                try await services.loop.yield()
                if superseded(gen) { return }
                let ee = toEngineError(error)
                if ee.code == 2002 {
                    tried.append(f.id)
                    logger.log("warn", "engine", "engine \(f.id) cannot play this source (2002); trying the next engine", ["engine": .string(f.id), "message": .string(ee.message)])
                    active = nil
                    do {
                        try await adapter.unload()
                    } catch is CancellationError {
                        throw CancellationError()
                    } catch {}
                    continue
                }
                feedEngineError(gen, ee)
                return
            }
        }
        if superseded(gen) { return }
        feedEngineError(gen, EngineError(2002, "no engine can play \(detected.format) from \(logger.redactUrl(url))\(tried.isEmpty ? "" : " (tried \(tried.joined(separator: ", ")))")"))
    }

    private func ensureAdapter(_ f: EngineFactory) -> Deferred<EngineAdapter> {
        if let d = adapters[f.id] { return d }
        let d = Deferred<EngineAdapter>()
        let fid = f.id
        PlayerLoop.main.launchImmediate { [weak self] in
            guard let self else { return }
            do {
                let a = f.create()
                self.adapterSubs.append(a.on { [weak self, weak a] ev in
                    guard let self, let a else { return }
                    self.onEngineEvent(a, ev)
                })
                try await a.attach(self.services.display?.mediaView(), self.engineServicesImpl)
                a.setDrmBridge(self.drmManager.bridge)
                d.complete(a)
            } catch {
                d.fail(error)
                if self.adapters[fid] === d { self.adapters[fid] = nil }
            }
        }
        if case .failure? = d.outcome { return d }
        adapters[fid] = d
        if !adapterOrder.contains(fid) { adapterOrder.append(fid) }
        return d
    }

    private func configureAdapter(_ a: EngineAdapter) {
        a.setDrmBridge(drmManager.bridge)
        if a.capabilities.networkHooks, let fe = a as? FilterableEngine { fe.setRequestFilter(makeRequestFilter()) }
        a.setAbrConstraints(effectiveAbr())
    }

    /// Headers (streaming.requestHeaders then Source.headers) and URL tokens added to manifest and segment requests.
    private func makeRequestFilter() -> RequestFilter {
        { [weak self] r in
            guard let self else { return r }
            if r.type != "manifest" && r.type != "init" && r.type != "segment" { return r }
            let tpl = self.headerTemplates()
            let query = self.section("streaming").section("urlTokens")["query"]?.objectValue ?? JSONObject()
            if tpl.isEmpty && query.isEmpty { return r }
            do {
                let values = self.macroValues()
                let opts = RequestExpandOptions(purpose: r.type, values: values, tokenProviders: self.tokenProviders, timeout: self.timeoutFn())
                let ex = try await Macros.expandRequest(RequestTemplate(url: "https://openplayer.invalid/", headers: tpl), opts, self.rt)
                var url = r.url
                for (k, v) in query {
                    guard let s = v.stringValue else { continue }
                    let value = try await Macros.expandRequest(RequestTemplate(url: "https://openplayer.invalid/", headers: ["v": s]), opts, self.rt).headers["v"] ?? ""
                    url = setQueryParam(url, k, value)
                }
                var out = r
                out.url = url
                out.headers = r.headers.merging(ex.headers)
                return out
            } catch let e as MacroError {
                self.raise(e.code, ErrorExtras(message: "\(r.type) request headers not added: \(e.message)", severity: "warning"))
                return r
            }
        }
    }

    private func headerTemplates() -> StringMap {
        var out = StringMap()
        let st = section("streaming")
        for src in [st["requestHeaders"], source?["headers"]] {
            guard let o = src?.objectValue else { continue }
            for (k, v) in o {
                guard let s = v.stringValue else { continue }
                for existing in out.keys where existing.lowercased() == k.lowercased() { out[existing] = nil }
                out[k] = s
            }
        }
        return out
    }

    private func buildLoadRequest(_ gen: Int, _ src: JSONObject, _ startPosition: Double?, _ detected: SourceResolver.Detected, _ a: EngineAdapter) async throws -> EngineLoadRequest {
        let pb = section("playback")
        let st = section("streaming")
        let abr = st.section("abr")
        let buffer = st.section("buffer")
        var headers = StringMap()
        let hooksOn = a.capabilities.networkHooks && a is FilterableEngine
        let tpl = headerTemplates()
        if !hooksOn && !tpl.isEmpty {
            do {
                headers = try await Macros.expandRequest(
                    RequestTemplate(url: "https://openplayer.invalid/", headers: tpl),
                    RequestExpandOptions(purpose: "manifest", values: macroValues(), tokenProviders: tokenProviders, timeout: timeoutFn()),
                    rt).headers
            } catch let e as MacroError {
                raise(e.code, ErrorExtras(message: "request headers not added: \(e.message)", severity: "warning"))
            }
        }
        let maxMem = buffer["maxMemoryMB"]
        let mem = (maxMem?.isObject == true ? KeyChain.resolveMap(maxMem!.objectValue!, chain) : maxMem)?.numberValue
        let textTracks = (src["textTracks"]?.arrayValue ?? []).compactMap { SideloadedTextTrack.fromJSON($0) }
        if !mutedByApi { muted = pb["muted"]?.boolValue == true }
        let prefs = trackPreferences()
        let drmCfg = drmConfig()
        return EngineLoadRequest(
            generation: gen, url: src["url"]?.stringValue ?? "", format: detected.format, mimeType: detected.mimeType, startPosition: startPosition, source: src,
            headers: headers, preferences: EnginePreferences(audioLanguages: prefs.audioLanguages, textLanguages: prefs.textLanguages, textTrackDefault: prefs.textTrackDefault),
            abr: effectiveAbr(), abrAlgorithm: abr["algorithm"]?.stringValue ?? "dynamic", startBitrateKbps: abr["startBitrateKbps"]?.numberValue,
            buffer: BufferSettings(forwardGoalSec: buffer["forwardGoalSec"]?.numberValue, rebufferGoalSec: buffer["rebufferGoalSec"]?.numberValue,
                                   backwardSec: buffer["backwardSec"]?.numberValue, maxMemoryMB: mem),
            retry: st.section("retry"), lowLatency: st.section("lowLatency"), drm: drmCfg.isEmpty ? nil : drmCfg, textTracks: textTracks, muted: muted,
            volume: volume, playbackRate: rate
        )
    }

    private func probeContentType(_ url: String) async throws -> String? {
        let t = section("streaming").section("retry").section("timeoutMs")
        let timeoutMs = t["manifest"]?.numberValue ?? 10000
        let http = services.http
        do {
            let r = try await raceTimeout(clock, timeoutMs, "timeout") {
                try await http.fetch(HttpRequest(url: url, method: "HEAD", headers: StringMap(), purpose: "manifest"))
            }
            return r.headers["content-type"]
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return nil
        }
    }

    fileprivate func enginePlay() {
        guard let a = active else { return }
        let gen = loadGen
        PlayerLoop.main.launchImmediate { [weak self] in
            do {
                try await a.play()
            } catch is CancellationError {
                return
            } catch {
                // A rejection is handled after the current call stack, as a promise rejection is.
                await PlayerLoop.main.yieldIgnoringCancellation()
                self?.onPlayRejected(a, gen, error)
            }
        }
    }

    fileprivate func enginePause() { active?.pause() }

    fileprivate func engineSeek(_ t: Double, _ mode: String) {
        guard let a = active else { return }
        PlayerLoop.main.launchImmediate { [weak self] in
            do {
                try await a.seek(t, mode)
            } catch is CancellationError {
                return
            } catch {
                self?.logger.log("warn", "engine", "engine seek failed", ["error": .string(errorMessage(error)), "position": .number(t)])
            }
        }
    }

    fileprivate func engineRecover(_ step: RecoveryStep, _ attempt: Int) {
        guard let a = active else { return }
        logger.log("warn", "buffer", "stall recovery \(step.wire) (attempt \(attempt))", ["step": .string(step.wire), "attempt": .of(attempt), "position": .number(sm.position)])
        if let ra = a as? RecoverableEngine {
            PlayerLoop.main.launchImmediate { [weak self] in
                do {
                    try await ra.recover(step, attempt)
                } catch is CancellationError {
                    return
                } catch {
                    self?.logger.log("warn", "engine", "engine recovery failed", ["step": .string(step.wire), "error": .string(errorMessage(error))])
                }
            }
            return
        }
        // Emulation with seeks (§S3 rule 3) for engines without recover().
        let pos = sm.position
        var target = pos + 0.1
        if step == .gapJump {
            let next = a.snapshot().buffered.first { $0.start > pos && $0.start - pos <= 1 }
            target = next.map { $0.start + 0.01 } ?? pos + 0.1
        } else if step == .reloadSegment || step == .resetPipeline {
            target = pos
        }
        PlayerLoop.main.launchImmediate { _ = try? await a.seek(target, "accurate") }
        if step == .resetPipeline { PlayerLoop.main.launchImmediate { _ = try? await a.play() } }
    }

    fileprivate func engineUnload() {
        loadGen = -1
        drmManager.endLoad()
        let a = active
        active = nil
        if let a {
            PlayerLoop.main.launchImmediate { [weak self] in
                do {
                    try await a.unload()
                } catch is CancellationError {
                    return
                } catch {
                    self?.logger.log("warn", "engine", "engine unload failed", ["error": .string(errorMessage(error))])
                }
            }
        }
    }

    private func onPlayRejected(_ a: EngineAdapter, _ gen: Int, _ e: Error) {
        if superseded(gen) || a !== active { return }
        let ee: EngineError
        switch e {
        case let x as EngineError: ee = x
        case let x as PlayRefusedError: ee = EngineError(9005, "play() refused by the autoplay policy (\(x.reason))", fatal: false)
        default: ee = EngineError(3003, "play() failed: \(errorMessage(e))", fatal: false)
        }
        onEngineEvent(a, EngineEvent.error(code: ee.code, fatal: ee.fatal && ee.code != 9005, message: ee.message, platformCode: ee.platformCode, generation: gen))
    }

    /// Feeds an engine-level failure into the state machine as a fatal engine `error` event of generation `gen`.
    fileprivate func feedEngineError(_ gen: Int, _ e: EngineError) {
        // The reference's feed carries code, fatal, message, generation, platformCode, httpStatus and url (no requestType).
        let ev = EngineEvent.error(code: e.code, fatal: e.fatal, message: e.message, platformCode: e.platformCode, httpStatus: e.httpStatus, url: e.url, generation: gen)
        if sm.handleEngineEvent(ev.json) { accepted += 1 } else { discarded += 1 }
    }

    private func trackPreferences() -> TrackPreferences {
        let pb = section("playback")
        func strs(_ v: JSON?) -> [String] { v?.arrayValue?.compactMap(\.stringValue) ?? [] }
        let t = pb["textTrackDefault"]?.stringValue
        let ttd = t == "off" || t == "on" ? t! : "forced-only"
        return TrackPreferences(audioLanguages: strs(pb["preferredAudioLanguages"]), textLanguages: strs(pb["preferredTextLanguages"]), textTrackDefault: ttd,
                                uiLocale: device.locale)
    }

    private struct Before {
        let audio: String?
        let text: String?
        let published: Bool
    }

    /// Normalised engine events (§S5) of the active adapter (§S3 rule 14).
    private func onEngineEvent(_ a: EngineAdapter, _ ev: EngineEvent) {
        if destroyed || a !== active || ev.generation != Double(loadGen) {
            discarded += 1
            logger.log("debug", "engine", "engine event discarded", ["type": .of(ev["type"]), "generation": .of(ev["generation"]), "current": .of(loadGen)])
            return
        }
        let gen = loadGen
        // The selection before this event: a `tracks` update below may change it (audiotrackchange/texttrackchange only
        // for changes after `loaded`: the selection made before it is part of `loaded`).
        let before = Before(audio: tracks.selectedAudioId, text: tracks.selectedTextId, published: tracksPublished)
        switch ev.type {
        case "error":
            if ev.number("code") == 9005 && autoplayMuteRetry(a, gen, ev.string("message")) {
                accepted += 1
                return
            }
        case "tracks":
            let actions = tracks.update(
                EngineTrackLists(
                    video: readTrackList(ev["video"]) { EngineVideoTrack.fromJSON($0) },
                    audio: readTrackList(ev["audio"]) { EngineAudioTrack.fromJSON($0) },
                    text: readTrackList(ev["text"]) { EngineTextTrack.fromJSON($0) }
                ),
                trackPreferences()
            )
            if let au = actions.audio { a.selectAudio(au) }
            if actions.textSet { a.selectText(actions.text) }
        case "variantchange":
            let to = ev["to"]?.objectValue
            if let w = to?["width"]?.numberValue, let h = to?["height"]?.numberValue { pendingNaturalSize = Size(w, h) }
        case "ended":
            let pb = section("playback")
            if pb["loop"]?.boolValue == true && !sm.isLive() && (sm.state == "playing" || sm.state == "buffering") {
                accepted += 1
                PlayerLoop.main.launchImmediate {
                    do {
                        try await a.seek(0, "accurate")
                        try await a.play()
                    } catch {}
                }
                return
            }
        default:
            break
        }
        if !sm.handleEngineEvent(ev.json) {
            discarded += 1
            return
        }
        accepted += 1
        afterEngineEvent(ev, before)
    }

    private func tracksPayload() -> JSONObject {
        ["video": .array(tracks.video().map { .object($0.toJSON()) }), "audio": .array(tracks.audio().map { .object($0.toJSON()) }),
         "text": .array(tracks.text().map { .object($0.toJSON()) })]
    }

    private func afterEngineEvent(_ ev: EngineEvent, _ before: Before) {
        switch ev.type {
        case "tracks":
            if tracksPublished && sm.state != "loading" {
                emit("tracks", tracksPayload())
                if before.published && before.audio != tracks.selectedAudioId {
                    emit("audiotrackchange", ["from": orNull(tracks.audioTrack(before.audio)?.toJSON()), "to": orNull(tracks.audioTrack(tracks.selectedAudioId)?.toJSON())])
                }
                if before.published && before.text != tracks.selectedTextId {
                    emit("texttrackchange", ["from": orNull(tracks.textTrack(before.text)?.toJSON()), "to": orNull(tracks.textTrack(tracks.selectedTextId)?.toJSON())])
                }
            }
        case "variantchange":
            guard let to = EngineVideoTrack.fromJSON(ev["to"]) else { return }
            let prev = tracks.setVariant(to)
            emit("videoqualitychange", [
                "from": prev.map { .object(TrackRules.toVideoTrack($0, $0.id).toJSON()) } ?? .null,
                "to": .object(TrackRules.toVideoTrack(to, to.id).toJSON()),
                "reason": ev["reason"],
            ])
            if sm.firstFrameShown, let pending = pendingNaturalSize {
                let ns = naturalSize
                let changed = ns == nil || ns!.width != pending.width || ns!.height != pending.height
                naturalSize = pending
                if changed { scheduler.relayout() }
            }
        case "ratechange":
            if let r = ev.number("rate"), r != rate {
                rate = r
                emit("ratechange", ["rate": .num(r)])
            }
        case "volumechange":
            let v = ev.number("volume") ?? volume
            let m = ev.boolean("muted") ?? muted
            if v != volume || m != muted {
                volume = v
                muted = m
                emit("volumechange", ["volume": .num(v), "muted": .bool(m)])
            }
        case "cues": emit("cue", ["trackId": ev["trackId"], "cues": ev["cues"] ?? .null])
        case "metadata": emit("metadata", ev.json.removing(["type", "generation"]))
        case "latency":
            stats.latencySec = ev.number("latencySec")
            emit("livelatency", ["sec": ev["latencySec"]])
        case "bandwidth": stats.bandwidthKbps = ev.number("estimateKbps")
        case "request":
            if let b = ev.number("bytes") { stats.bytes += b }
            logger.log("trace", "net", "\(jsString(ev["requestType"])) \(jsString(ev["status"])) \(jsString(ev["url"]))",
                       ["type": .of(ev["requestType"]), "status": .of(ev["status"]), "durationMs": .of(ev["durationMs"] ?? .null), "bytes": .of(ev["bytes"] ?? .null)])
        case "drm":
            if ev.string("kind") == "keystatus", let kid = ev.string("kid"), let status = ev.string("status") {
                drmManager.onKeyStatuses([KeyStatus(kid: kid, status: status, keySystem: ev.string("keySystem"), sessionId: ev.string("sessionId"))])
            }
        default:
            break
        }
    }

    /// playback.autoplay "muted-fallback" (§S13.3 9005): true when the refusal was handled by muting.
    private func autoplayMuteRetry(_ a: EngineAdapter, _ gen: Int, _ message: String?) -> Bool {
        let pb = section("playback")
        if pb["autoplay"]?.stringValue != "muted-fallback" || muted || mutedFallbackGen == gen { return false }
        mutedFallbackGen = gen
        raise(9005, ErrorExtras(message: "\(message ?? "autoplay refused"); retrying muted (playback.autoplay muted-fallback)", severity: "recoverable"))
        muted = true
        a.setMuted(true)
        emit("volumechange", ["volume": .num(volume), "muted": true])
        PlayerLoop.main.launchImmediate { [weak self] in
            do {
                try await a.play()
            } catch is CancellationError {
                return
            } catch {
                await PlayerLoop.main.yieldIgnoringCancellation()
                self?.onPlayRejected(a, gen, error)
            }
        }
        return true
    }

    private func maybeAutoRetry(_ err: JSONObject) {
        let code = err["code"]?.numberValue?.toInt ?? 0
        guard ErrorCodes.autoRetryCodes.contains(code), !destroyed, let last = lastSource else { return }
        let ar = section("playback").section("autoRetry")
        let maxAttempts = ar["maxAttempts"]?.numberValue ?? 2
        if Double(retryAttempts) >= maxAttempts { return }
        let delayList = ar["delayMs"]?.arrayValue
        let delays: [Double] = (delayList?.isEmpty == false) ? delayList!.compactMap(\.numberValue) : [2000, 8000]
        let delay = delays.isEmpty ? 2000 : delays[min(retryAttempts, delays.count - 1)]
        var src = last
        if sm.isLive() { src["startPosition"] = nil } else { src["startPosition"] = .num(sm.position) }
        let retrySource = src
        let resume = stateBeforeError == "playing" || stateBeforeError == "buffering"
        if let t = retryTimer { clock.clearTimer(t) }
        logger.log("info", "platform", "auto-retry \(retryAttempts + 1)/\(JsNumber.toString(maxAttempts)) in \(JsNumber.toString(delay)) ms", ["code": .of(code), "delayMs": .number(delay)])
        retryTimer = clock.setTimer(delay) { [weak self] in
            guard let self else { return }
            self.retryTimer = nil
            if self.destroyed || self.sm.state != "error" { return }
            self.retryAttempts += 1
            _ = self.loadInternal(retrySource, true)
            if resume { _ = self.sm.play("auto") }
        }
    }

    private func cancelRetry() {
        if let t = retryTimer { clock.clearTimer(t) }
        retryTimer = nil
    }

    // ------------------------------------------------------------------ public API (§S2.1)

    var state: String { sm.state }

    var events: AsyncStream<PlayerEvent> {
        AsyncStream { continuation in
            let key = nextListenerId
            nextListenerId += 1
            streams[key] = continuation
            continuation.onTermination = { [weak self] _ in Task { @MainActor in self?.streams[key] = nil } }
        }
    }

    func addListener(_ listener: @escaping @MainActor (PlayerEvent) -> Void) throws -> Unsubscribe {
        try assertAlive("on")
        let key = nextListenerId
        nextListenerId += 1
        listeners.append((key, listener))
        return Unsubscribe { [weak self] in self?.listeners.removeAll { $0.0 == key } }
    }

    func load(_ source: Source) async throws {
        if destroyed { throw callError(9010, "load() on a destroyed player") }
        cancelRetry()
        retryAttempts = 0
        try await loadInternal(source.json, false).value()
    }

    private func loadInternal(_ src: JSONObject, _ retry: Bool) -> Deferred<Void> {
        let kept: (String?, String?)? = retry && sessionId != nil ? (sessionId, sessionStartedAt) : nil
        if source != nil { endContent() }
        source = src
        lastSource = src
        if let kept {
            // An automatic retry continues the analytics session of the failed attempt (§S13.4).
            sessionId = kept.0
            sessionStartedAt = kept.1
        } else {
            let crypto = services.crypto
            sessionId = Ids.uuidv7(clock.wallNow()) { n in crypto.randomBytes(n) }
            sessionStartedAt = Time.isoMs(clock.wallNow())
            sessionSeq = 0
        }
        naturalSize = nil
        pendingNaturalSize = nil
        tracks.reset()
        tracksPublished = false
        mutedFallbackGen = -1
        stats = Stats()
        logger.log("info", "platform", retry ? "auto-retry load" : "load",
                   ["url": .of(src["url"]?.stringValue), "type": .string(src["type"]?.stringValue ?? "auto"), "contentId": .of(src["contentId"]?.stringValue)])
        return sm.load(src)
    }

    func unload() async throws {
        if destroyed { throw callError(9010, "unload() on a destroyed player") }
        cancelRetry()
        let had = source != nil
        let d = sm.unload()
        if had { endContent() }
        try await d.value()
    }

    /// Content change (§S7.7 rule 7): content-scope overlays end; a player-scope host restarts at the next first frame.
    private func endContent() {
        scheduler.contentChanged()
        source = nil
        sessionId = nil
        naturalSize = nil
        pendingNaturalSize = nil
    }

    func destroy() async throws {
        if destroyed { return }
        cancelRetry()
        if let t = refreshTimer { clock.clearTimer(t) }
        refreshTimer = nil
        if source != nil { endContent() }
        scheduler.clear("content-change")
        await scheduler.idle()
        destroyed = true
        try await sm.destroy().value()
        for u in adapterSubs { u() }
        adapterSubs.removeAll()
        for id in adapterOrder {
            guard let d = adapters[id] else { continue }
            do {
                try await d.value().destroy()
            } catch {
                // destroy failures are ignored
            }
        }
        adapters.removeAll()
        adapterOrder.removeAll()
        active = nil
        for pl in plugins {
            do {
                try await pl.teardown()
            } catch {
                // teardown failures are ignored
            }
        }
        for u in unsubDisplay { u() }
        unsubDisplay.removeAll()
        services.display?.release()
        logger.log("info", "platform", "player destroyed")
        for (_, c) in streams { c.finish() }
        streams.removeAll()
    }

    func play() async throws {
        if destroyed { throw callError(9010, "play() on a destroyed player") }
        try await sm.play().value()
    }

    func pause() throws {
        try assertAlive("pause")
        try sm.pause()
    }

    func togglePlay() throws {
        try assertAlive("togglePlay")
        try sm.togglePlay()
    }

    func seek(_ position: Double, mode: String, reason: String) async throws {
        if destroyed { throw callError(9010, "seek() on a destroyed player") }
        if !position.isFinite { throw callError(9010, "seek() needs a finite position, got \(JsNumber.toString(position))") }
        try await sm.seek(position, mode, reason).value()
    }

    func seekBy(_ deltaSec: Double, reason: String) async throws {
        if destroyed { throw callError(9010, "seekBy() on a destroyed player") }
        try await seek(sm.position + deltaSec, mode: "accurate", reason: reason)
    }

    func seekToLive() async throws {
        if destroyed { throw callError(9010, "seekToLive() on a destroyed player") }
        if !sm.isLive() { throw callError(9010, "seekToLive() needs a live source") }
        let range = active?.snapshot().seekable
        try await seek(range?.end ?? sm.position, mode: "accurate", reason: "live-edge")
    }

    func setPlaybackRate(_ rate: Double) throws {
        try assertAlive("setPlaybackRate")
        if !rate.isFinite || rate <= 0 { throw callError(9010, "invalid playback rate \(JsNumber.toString(rate))") }
        if rate == self.rate { return }
        self.rate = rate
        active?.setPlaybackRate(rate)
        emit("ratechange", ["rate": .num(rate)])
    }

    func setVolume(_ v: Double) throws {
        try assertAlive("setVolume")
        if v.isNaN { throw callError(9010, "invalid volume \(JsNumber.toString(v))") }
        let vol = min(1, max(0, v))
        if vol == volume { return }
        volume = vol
        active?.setVolume(vol)
        emit("volumechange", ["volume": .num(vol), "muted": .bool(muted)])
    }

    func setMuted(_ m: Bool) throws {
        try assertAlive("setMuted")
        mutedByApi = true
        if m == muted { return }
        muted = m
        active?.setMuted(m)
        emit("volumechange", ["volume": .num(volume), "muted": .bool(m)])
    }

    func getPosition() throws -> Double {
        try assertAlive("getPosition")
        return sm.position
    }

    func getDuration() throws -> Double {
        try assertAlive("getDuration")
        return sm.getDuration()
    }

    func getSeekableRange() throws -> TimeRange? {
        try assertAlive("getSeekableRange")
        return active?.snapshot().seekable
    }

    func getBufferedRanges() throws -> [TimeRange] {
        try assertAlive("getBufferedRanges")
        return active?.snapshot().buffered ?? []
    }

    func getLiveLatency() throws -> Double? {
        try assertAlive("getLiveLatency")
        guard sm.isLive(), let a = active else { return nil }
        return a.snapshot().latencySec ?? stats.latencySec
    }

    func getProgramDateTime() throws -> String? {
        try assertAlive("getProgramDateTime")
        return active?.snapshot().programDateTime
    }

    func isLive() throws -> Bool {
        try assertAlive("isLive")
        return sm.isLive()
    }

    func isPlayingAd() throws -> Bool {
        try assertAlive("isPlayingAd")
        return false
    }

    func getPlaybackRate() throws -> Double {
        try assertAlive("getPlaybackRate")
        return rate
    }

    func getVolume() throws -> Double {
        try assertAlive("getVolume")
        return volume
    }

    func isMuted() throws -> Bool {
        try assertAlive("isMuted")
        return muted
    }

    func getVideoTracks() throws -> [VideoTrack] {
        try assertAlive("getVideoTracks")
        return tracks.video()
    }

    func getAudioTracks() throws -> [AudioTrack] {
        try assertAlive("getAudioTracks")
        return tracks.audio()
    }

    func getTextTracks() throws -> [TextTrack] {
        try assertAlive("getTextTracks")
        return tracks.text()
    }

    private func assertSource(_ method: String) throws {
        try assertAlive(method)
        let s = sm.state
        if s == "idle" || s == "stopped" || s == "error" { throw callError(9010, "\(method)() in state \(s)") }
    }

    func selectVideoTrack(_ id: String) throws {
        try assertSource("selectVideoTrack")
        if id != "auto" && !tracks.engineVideo.contains(where: { $0.id == id }) { throw callError(9010, "unknown video track \(id)") }
        tracks.fixedVideo = id == "auto" ? nil : id
        active?.selectVideo(id)
    }

    func selectAudioTrack(_ id: String) throws {
        try assertSource("selectAudioTrack")
        let from = tracks.audioTrack(tracks.selectedAudioId)
        if !tracks.selectAudioByUser(id) { throw callError(9010, "unknown audio track \(id)") }
        active?.selectAudio(id)
        if from?.id != id { emit("audiotrackchange", ["from": orNull(from?.toJSON()), "to": orNull(tracks.audioTrack(id)?.toJSON())]) }
        // Automatic text selection follows the audio language until the user picks a text track (§S2.1 track rules, §S15.1).
        let textFrom = tracks.textTrack(tracks.selectedTextId)
        let follow = tracks.followAudio(trackPreferences())
        if follow.textSet {
            active?.selectText(follow.text)
            emit("texttrackchange", ["from": orNull(textFrom?.toJSON()), "to": orNull(tracks.textTrack(follow.text)?.toJSON())])
        }
    }

    func selectTextTrack(_ id: String?) throws {
        try assertSource("selectTextTrack")
        let from = tracks.textTrack(tracks.selectedTextId)
        if !tracks.selectTextByUser(id) { throw callError(9010, "unknown text track \(id ?? "null")") }
        active?.selectText(id)
        if from?.id != id { emit("texttrackchange", ["from": orNull(from?.toJSON()), "to": orNull(tracks.textTrack(id)?.toJSON())]) }
    }

    /// Configuration caps (streaming.abr, data saver) intersected with setAbrConstraints() (§S5.1 rule 4).
    private func effectiveAbr() -> AbrConstraints {
        let abr = section("streaming").section("abr")
        func num(_ v: JSON?) -> Double? { v?.numberValue.flatMap { $0.isFinite ? $0 : nil } }
        func min2(_ a: Double?, _ b: Double?) -> Double? { a == nil ? b : (b == nil ? a : min(a!, b!)) }
        func max2(_ a: Double?, _ b: Double?) -> Double? { a == nil ? b : (b == nil ? a : max(a!, b!)) }
        var maxHeight = min2(num(abr["maxHeight"]), apiAbr.maxHeight)
        maxHeight = min2(maxHeight, drmManager.maxHeightCap())
        let ds = abr["dataSaver"]?.stringValue
        let conn = services.device.connection()
        if ds == "always" || (ds == "cellular" && conn?.type == "cellular") || (ds == "cellular" && conn?.saveData == true) { maxHeight = min2(maxHeight, 480) }
        return AbrConstraints(minBitrateKbps: max2(num(abr["minBitrateKbps"]), apiAbr.minBitrateKbps), maxBitrateKbps: min2(num(abr["maxBitrateKbps"]), apiAbr.maxBitrateKbps),
                              minHeight: apiAbr.minHeight, maxHeight: maxHeight, maxWidth: apiAbr.maxWidth, maxFrameRate: apiAbr.maxFrameRate)
    }

    fileprivate func pushAbrConstraints() { active?.setAbrConstraints(effectiveAbr()) }

    func setAbrConstraints(_ c: AbrConstraints) throws {
        try assertAlive("setAbrConstraints")
        func n(_ v: Double?) -> Double? { v.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } }
        apiAbr = AbrConstraints(minBitrateKbps: n(c.minBitrateKbps), maxBitrateKbps: n(c.maxBitrateKbps), minHeight: n(c.minHeight), maxHeight: n(c.maxHeight),
                                maxWidth: n(c.maxWidth), maxFrameRate: n(c.maxFrameRate))
        pushAbrConstraints()
    }

    func addTextTrack(_ t: SideloadedTextTrack) async throws -> TextTrack {
        if destroyed { throw callError(9010, "addTextTrack() on a destroyed player") }
        let s = sm.state
        if ["idle", "stopped", "error", "loading"].contains(s) { throw callError(9010, "addTextTrack() in state \(s)") }
        guard let a = active, let se = a as? SideloadingEngine else { throw callError(9002, "the \(active?.id ?? "current") engine cannot add text tracks") }
        let et: EngineTextTrack
        do {
            et = try await se.addTextTrack(t)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            let ee = toEngineError(error, 3008)
            let err = makeError(ee.code, ErrorExtras(message: ee.message, severity: "warning", platformCode: ee.platformCode))
            emitError(err)
            throw err
        }
        _ = a
        tracks.addText(et)
        emit("tracks", tracksPayload())
        return tracks.textTrack(et.id) ?? TextTrack(id: et.id, language: et.language, label: et.label, kind: et.kind ?? "subtitles", forced: et.forced == true, sideloaded: true, active: false)
    }

    func setFullscreen(_ on: Bool) async throws {
        if destroyed { throw callError(9010, "setFullscreen() on a destroyed player") }
        guard let d = services.display as? FullscreenDisplay else { throw callError(9002, "fullscreen is not available on this platform") }
        try await d.setFullscreen(on)
    }

    func setPictureInPicture(_ on: Bool) async throws {
        if destroyed { throw callError(9010, "setPictureInPicture() on a destroyed player") }
        guard let d = services.display as? PictureInPictureDisplay else { throw callError(9002, "picture-in-picture is not available on this platform") }
        try await d.setPictureInPicture(on)
    }

    func setVideoRect(_ x: Double, _ y: Double, _ w: Double, _ h: Double) throws {
        try assertAlive("setVideoRect")
        guard let d = services.display as? VideoRectDisplay else { throw callError(9002, "setVideoRect() needs a hardware-plane engine") }
        d.setVideoRect(x, y, w, h)
    }

    func getStats() throws -> PlaybackStats {
        try assertAlive("getStats")
        let a = active
        let es = a?.stats() ?? .empty
        let snap = a?.snapshot() ?? .empty
        let variant = es.variant ?? tracks.currentVariant()
        let dur = sm.getDuration()
        let pos = sm.position
        var bufferSec = es.bufferSec
        if bufferSec == nil && a != nil {
            let r = snap.buffered.first { $0.start <= pos + 0.01 && $0.end >= pos }
            bufferSec = r.map { max(0, $0.end - pos) } ?? 0
        }
        return PlaybackStats(
            engine: a?.id, format: activeFormat, state: sm.state, sessionId: sessionId, position: pos, durationSec: dur.isFinite ? dur : nil, bufferSec: bufferSec,
            bandwidthKbps: es.bandwidthKbps ?? stats.bandwidthKbps, variant: variant.map { TrackRules.toVideoTrack($0, $0.id) }, decodedFrames: es.decodedFrames,
            droppedFrames: es.droppedFrames, bytesDownloaded: es.bytesDownloaded ?? (stats.bytes > 0 ? stats.bytes : nil),
            liveLatencySec: sm.isLive() ? (es.latencySec ?? stats.latencySec) : nil, startupMs: stats.startupMs, rebufferCount: stats.rebufferCount,
            rebufferMs: stats.rebufferMs, playbackRate: rate, volume: volume, muted: muted, retryAttempts: retryAttempts
        )
    }

    // ------------------------------------------------------------------ diagnostics (§S11)

    fileprivate func uploadLogs(_ ticket: String?, _ since: String?, _ levelOpt: String?) async throws -> String {
        if destroyed { throw callError(9010, "diagnostics.uploadLogs() on a destroyed player") }
        let remote = section("logging").section("remote")
        guard let url = remote["url"]?.stringValue, !url.isEmpty else { throw callError(9002, "diagnostics.uploadLogs() needs logging.remote.url (§S11)") }
        let level = levelOpt.flatMap { LogLevels.isLevel($0) ? $0 : nil } ?? "trace"
        let records = logger.records().filter { (since == nil || !jcsLess($0.ts, since!)) && LogLevels.index($0.level) >= LogLevels.index(level) }
        let app = section("app")
        let crypto = services.crypto
        let bundle: JSON = [
            "schema": "openplayer.diagnostics/1.0",
            "bundle_id": .string(Ids.uuidv7(clock.wallNow()) { n in crypto.randomBytes(n) }),
            "created_at": .string(Time.isoMs(clock.wallNow())),
            "trigger": "api",
            "ticket": ticket.flatMap { $0.isEmpty ? nil : JSON.string($0) } ?? .null,
            "command_id": .null,
            "range": ["since": .str(since), "until": .null, "level": .string(level)],
            "context": [
                "player_id": .string(id),
                "device": ["platform": .string(device.platform), "family": .string(device.family), "form_factor": .string(device.formFactor), "os": .string(device.os),
                           "os_version": .str(device.osVersion), "model": .str(device.model)],
                "app": ["id": app["id"] ?? .null, "version": app["version"] ?? .null],
                "package": ["name": .string(packageName), "version": .string(packageVersion), "spec_version": .string(playerSpecVersion)],
            ],
            "snapshot": [
                "versions": ["package": .string(packageVersion), "spec": .string(playerSpecVersion), "engine": .str(active?.id)],
                "config_hash": .string(Digest.sha256Hex(JSON.object(cfg).stringify())),
                "compliance_profiles": .strings(profiles.map(\.id)),
                "capabilities": ["engines": .strings(engineFactories.map(\.id))],
                "stats": .object(try getStats().toJSON()),
                "errors": .array(lastErrors.suffix(20).map { .object($0) }),
            ],
            "logs": .array(records.map { .object($0.toJSON()) }),
            "dead_letters": .array([]),
        ]
        var headers = StringMap()
        headers["Content-Type"] = "application/json"
        for (k, v) in remote["headers"]?.objectValue ?? JSONObject() { headers[k] = v.stringValue ?? v.stringify() }
        let r = try await request(TemplatedRequest(method: "POST", url: url, headers: headers, bodyBytes: Encoding.utf8(bundle.stringify())),
                                  TemplatedRequestOptions(purpose: "logs", timeoutMs: 15000, needed: false))
        if let e = r.error { throw e }
        guard let response = r.response else { throw callError(1002, "diagnostics upload failed: \(r.networkError ?? "no response")") }
        if response.status < 200 || response.status > 299 { throw makeError(1002, ErrorExtras(message: "diagnostics upload answered \(response.status)", httpStatus: response.status)) }
        if let body = try? JSONParser.parse(response.text()), let t = body["ticketId"]?.stringValue { return t }
        throw callError(1002, "diagnostics upload response has no ticketId")
    }

    // ------------------------------------------------------------------ create (§S2.1, flow F1)

    static func create(_ options: CreateOptions, _ services: PlatformServices, _ engines: [EngineFactory], _ env: PlayerEnvironment) async throws -> PlayerImpl {
        let hooks = env.hooks
        let res = env.resources
        let clock = services.clock
        let catalogue = res.catalogue
        func createErr(_ code: Int, _ extras: ErrorExtras) -> OpenPlayerError {
            OpenPlayerError(catalogue.get(code), extras, ErrorRuntime(ts: Time.isoMs(clock.wallNow()), sessionId: nil, supportSuffix: nil, position: nil))
        }
        let crypto = services.crypto
        let rng: RandomSource = hooks.seed.map { ReferenceGenerator(seed: $0) } ?? CsprngRandom { n in crypto.randomBytes(n) }
        let host = options.host ?? JSONObject()
        let device = services.device.info()
        let deviceId: String
        if let d = hooks.deviceId { deviceId = d } else { deviceId = try await services.device.deviceId() }
        let geo = host.section("geo")
        var profileMap: [String: ComplianceProfile] = [:]
        for p in hooks.profiles { profileMap[p.id] = p }
        let platformDefaults = hooks.platformDefaults ?? res.platformDefaults ?? JSONObject()
        let fixedProfiles = profileMap
        let cm = ConfigManager(
            schema: res.configSchema, validator: res.validator, loadProfile: { id in fixedProfiles[id] ?? res.profiles[id] },
            device: DeviceFacts(deviceId: deviceId, platform: device.platform, family: device.family, formFactor: device.formFactor, deviceClass: device.deviceClass,
                                osVersion: device.osVersion, model: device.model, manufacturer: device.manufacturer, country: geo["country"]?.stringValue,
                                region: geo["region"]?.stringValue),
            platformDefaults: platformDefaults
        )
        let tokenProviders = options.tokenProviders
        let rt = MacroRuntime(randomBytes: { n in crypto.randomBytes(n) }, wallNow: { clock.wallNow() }, localDate: localDateFn(device.timezone))
        let idShort = Digest.deviceIdShort(deviceId)
        let playerRef = WeakPlayerRef()
        let preValues: @MainActor (JSONObject) -> MacroValues = { config in
            if let p = playerRef.player { return p.macroValues() }
            return [
                "device": deviceValues(device, deviceId, idShort, nil),
                "app": appValues(config.section("app")),
                "user": userValues(host),
                "host": host.section("attributes").map { ($0.key, MacroValue($0.value)) },
                "player": [("version", .string(env.packageVersion)), ("specVersion", .string(playerSpecVersion)), ("engine", .null)],
                "geo": host.section("geo").map { ($0.key, MacroValue($0.value)) },
            ]
        }
        let docs = ConfigDocuments(
            http: services.http, clock: clock, crypto: services.crypto, storage: services.storage, macroValues: preValues, macroRuntime: rt,
            tokenProviders: tokenProviders, loadBundle: res.loadBundle,
            log: { level, message, data in playerRef.player?.logger.log(level, "config", message, data) }
        )

        // Layer 5: the main document (an object, or a URL / bundle:// reference).
        var main = JSONObject()
        if let configUrl = options.configUrl {
            let r = try await docs.loadDocument(configUrl, "config", JSONObject())
            guard let d = r.doc else {
                throw createErr(r.code == 7004 || r.code == 7009 ? r.code! : 7003, ErrorExtras(message: "main configuration \(configUrl) not loaded: \(r.message)", severity: "fatal"))
            }
            main = d
        } else if let c = options.config {
            main = c
        }

        // Layer 4: extends documents.
        var exts: [JSONObject] = []
        var warnings: [OpenPlayerError] = []
        for refEl in main["extends"]?.arrayValue ?? [] {
            guard let ref = refEl.stringValue else { continue }
            let r = try await docs.loadDocument(ref, "config", main)
            if let d = r.doc {
                exts.append(d)
            } else {
                warnings.append(createErr(r.code ?? 7003, ErrorExtras(message: "extends \(ref) skipped: \(r.message)", severity: r.code == 7004 ? "warning" : "recoverable")))
            }
        }
        // Layer 6: remote configuration (read from layers 1, 2, 4 and 5).
        let m5 = Merge.mergeAll([cm.defaults, platformDefaults] + exts + [main], cm.keyed)
        let remote = try await docs.fetchRemote(m5, { code, extras in createErr(code, extras) }, &warnings)
        if let f = remote.fatal { throw f }
        let configOverrides = options.configOverrides
        let resolved = cm.resolve(extends: exts, main: main, remote: remote.layer, configOverrides: configOverrides, sessionId: nil)
        if let fatalIssue = resolved.issues.first(where: { $0.severity == "fatal" }) {
            throw createErr(7001, ErrorExtras(message: fatalIssue.message, severity: "fatal", reason: fatalIssue.reason ?? "validation"))
        }

        // Plugins and engines (§S2.1, §S5): configuration entries must name registered plugins (7007).
        let plugins = options.plugins
        let names = Set(plugins.map(\.name))
        for entry in resolved.config["plugins"]?.arrayValue ?? [] {
            guard let eo = entry.objectValue, let name = eo["name"]?.stringValue else { continue }
            if !names.contains(name) {
                throw createErr(7007, ErrorExtras(message: "configuration plugin \(jsString(eo["id"])) names \(name), which is not registered", severity: "fatal", reason: name))
            }
        }
        var allEngines: [EngineFactory] = []
        for f in engines + plugins.flatMap(\.engines) where !allEngines.contains(where: { $0.id == f.id }) { allEngines.append(f) }

        // Overlay host scope (§S7.6): the widest scope the platform offers up to the requested one.
        let hostCfg = resolved.config.section("overlays").section("host")
        let scopeCfg = hostCfg["scope"]?.stringValue ?? "app"
        let offered = services.display?.overlayScopes ?? ["player", "app"]
        let order = OverlayScopes.order
        var scopeAchieved = scopeCfg
        if !offered.contains(scopeCfg) {
            let idx = order.firstIndex(of: scopeCfg) ?? -1
            let lower = order.prefix(max(0, idx)).reversed().first { offered.contains($0) }
            scopeAchieved = lower ?? "player"
        }
        var capabilityFlags: [String] = []
        for f in allEngines { for n in f.capabilities.names() where !capabilityFlags.contains(n) { capabilityFlags.append(n) } }
        let runtimeDoc: JSON = [
            "config": .object(resolved.config), "platform": .string(device.platform), "family": .string(device.family), "formFactor": .string(device.formFactor),
            "overlayScope": .string(scopeAchieved), "capabilities": .strings(capabilityFlags), "plugins": .strings(plugins.map(\.name)),
        ]
        let strict = resolved.config.section("compliance")["strict"]?.boolValue == true
        let runtimeFailures = Guards.evaluateProfiles(resolved.profiles, "runtime", runtimeDoc, device.platform).filter { !$0.passed }
        if let g = runtimeFailures.first, strict {
            throw createErr(7001, ErrorExtras(message: "runtime guard \(g.profileId)/\(g.guardId) failed: \(g.message)", severity: "fatal", reason: g.guardId))
        }

        let p = PlayerImpl(
            services: services, env: env, rng: rng, cm: cm, resolvedConfig: resolved.config, resolvedLocks: resolved.locks, resolvedProfiles: resolved.profiles,
            baseExtends: exts, baseMain: main, baseConfigOverrides: configOverrides, host: host, deviceId: deviceId, idShort: idShort, tokenProviders: tokenProviders,
            scopeCfg: scopeCfg, scopeAchieved: scopeAchieved, engineFactories: allEngines, plugins: plugins, docs: docs, rt: rt
        )
        playerRef.player = p
        for w in warnings { p.emitError(w) }
        for i in resolved.issues { p.emitIssue(i) }
        for g in runtimeFailures {
            p.raise(7001, ErrorExtras(message: "runtime guard \(g.profileId)/\(g.guardId) failed: \(g.message)", severity: "recoverable", reason: g.guardId))
        }
        if scopeAchieved != scopeCfg { p.raise(9004, ErrorExtras(message: "overlay host scope \(scopeCfg) is not available on this platform; using \(scopeAchieved)")) }
        // §S7.7 rule 11: the overlay host attaches at create() for scopes app and system.
        if scopeAchieved != "player" { p.scheduler.startLocalSchedule(false) }
        await p.setupPlugins()
        p.scheduleRemoteRefresh()
        p.logger.log("info", "platform", "player created", [
            "package": .string(p.packageName), "version": .string(p.packageVersion), "engines": .strings(allEngines.map(\.id)), "platform": .string(device.platform),
            "keyChain": .strings(p.chain),
        ])
        await p.scheduler.idle()
        return p
    }

    fileprivate var schedulerRef: OverlayScheduler { scheduler }
    fileprivate var stateMachine: PlaybackStateMachine { sm }
    fileprivate var drmManagerRef: DrmManager { drmManager }
    fileprivate var displayView: Size { view }
    fileprivate var naturalVideoSize: Size? { naturalSize }
    fileprivate var scalingMode: String { scaling }
    fileprivate var rngSource: RandomSource { rng }
    fileprivate var hostContext: JSONObject { host }
    fileprivate var currentAppScreen: String {
        get { appScreen }
        set { appScreen = newValue }
    }
    fileprivate var currentProfiles: [ComplianceProfile] { profiles }
    fileprivate var achievedScope: String { scopeAchieved }
    fileprivate var hasSource: Bool { source != nil }
    fileprivate var macroRuntime: MacroRuntime { rt }
    fileprivate var platformServices: PlatformServices { services }
    fileprivate var keyChain: [String] { chain }
    fileprivate var configManager: ConfigManager { cm }
    fileprivate var currentSource: JSONObject? { source }
    fileprivate var providers: [String: TokenProvider] { tokenProviders }
    fileprivate var isDestroyed: Bool { destroyed }
    fileprivate var currentLoadGen: Int { loadGen }
    fileprivate var activeAdapter: EngineAdapter? { active }
    fileprivate var engineEventCounters: (Int, Int) { (accepted, discarded) }
    fileprivate var activeConfig: JSONObject { cfg }
    fileprivate var currentLocks: [String] { locks }
    fileprivate func setFingerprintToken(_ t: String) { wmToken = t }
    fileprivate func expandTimeout() -> TokenTimeout { timeoutFn() }
}

/// The error of a sub-API object whose player was released (the API objects hold their player weakly).
@MainActor
private func releasedError(_ method: String) -> OpenPlayerError {
    OpenPlayerError(CatalogueEntry(9010, "INVALID_STATE", "platform", "warning", nil, false), ErrorExtras(message: "\(method)() on a released player"))
}

/// A late-bound reference to the player being created (the configuration loader runs before it exists).
@MainActor
private final class WeakPlayerRef {
    weak var player: PlayerImpl?
}

// ---------------------------------------------------------------- the parts of the player other modules call

@MainActor
private final class EngineControlImpl: EngineControl {
    unowned let p: PlayerImpl
    init(_ p: PlayerImpl) { self.p = p }
    func load(_ source: JSONObject, _ startPosition: Double?, _ generation: Int) { p.engineLoad(source, startPosition, generation) }
    func play() { p.enginePlay() }
    func pause() { p.enginePause() }
    func seek(_ position: Double, _ mode: String) { p.engineSeek(position, mode) }
    func recover(_ step: RecoveryStep, _ attempt: Int) { p.engineRecover(step, attempt) }
    func unload() { p.engineUnload() }
}

@MainActor
private final class SchedulerEnvImpl: SchedulerEnvironment {
    unowned let p: PlayerImpl
    init(_ p: PlayerImpl) { self.p = p }
    var clock: Clock { p.clock }
    var rng: RandomSource { p.rngSource }
    func view() -> Size { p.displayView }
    func videoNaturalSize() -> Size? { p.naturalVideoSize }
    func scaling() -> String { p.scalingMode }
    func overlaysConfig() -> JSONObject { p.section("overlays") }
    func resolveText(_ template: String, _ overlayId: String, _ instance: Int) async throws -> String {
        var values = p.macroValues()
        values["overlay"] = [("id", .string(overlayId)), ("instance", .number(Double(instance)))]
        return try Macros.expand(template, ExpandContext(kind: .text, values: values, overlayText: true), p.macroRuntime)
    }
    func sha256Hex(_ text: String) -> String { Digest.sha256Hex(text) }
    func emit(_ type: String, _ data: JSONObject) { p.emit(type, data) }
    func proof(_ data: JSONObject) { p.analyticsRecord("overlay_displayed", data, "compliance") }
    func warn(_ code: Int, _ message: String) { p.raise(code, ErrorExtras(message: message)) }
    func context() -> OverlayContext {
        OverlayContext(
            position: p.hasSource ? p.stateMachine.position : nil,
            subscriberIdHash: p.hostContext["subscriberId"]?.stringValue.map(Digest.sha256Hex),
            appScreen: p.currentAppScreen,
            profile: p.currentProfiles.first?.id,
            scopeAchieved: p.achievedScope,
            wallIso: Time.isoMs
        )
    }
}

@MainActor
private final class DrmHostImpl: DrmManagerHost {
    unowned let p: PlayerImpl
    init(_ p: PlayerImpl) { self.p = p }
    var clock: Clock { p.clock }
    var chain: [String] { p.keyChain }
    func randomBytes(_ n: Int) -> [UInt8] { p.platformServices.crypto.randomBytes(n) }
    func baseConfig() -> JSONObject { p.section("drm") }
    func mergeSource(_ base: JSONObject, _ perSource: JSONObject) -> JSONObject { Merge.mergeLayer(base, perSource, p.configManager.keyed) }
    func expand(_ url: String, _ headers: StringMap, _ texts: [String], _ o: DrmExpandOptions) async throws -> DrmExpanded {
        var values = p.macroValues()
        if let cid = o.contentId {
            var content = values["content"] ?? []
            content.removeAll { $0.0 == "id" }
            content.append(("id", .string(cid)))
            values["content"] = content
        }
        if let c = o.challenge {
            values["challenge"] = [("base64", .string(Encoding.base64(c))), ("base64url", .string(Encoding.base64url(c))), ("hex", .string(Encoding.hex(c)))]
        }
        let contentId = o.contentId ?? p.currentSource?["contentId"]?.stringValue
        let ex = try await Macros.expandRequest(
            RequestTemplate(url: url, headers: headers, body: nil, texts: texts),
            RequestExpandOptions(purpose: o.purpose, values: values, contentId: contentId, keySystem: o.keySystem, drmTemplate: o.purpose == "license",
                                 tokenProviders: p.providers, refresh: o.refresh, timeout: p.expandTimeout()),
            p.macroRuntime)
        return DrmExpanded(url: ex.url, headers: ex.headers, texts: ex.texts)
    }
    func send(_ method: String, _ url: String, _ headers: StringMap, _ body: [UInt8]?, _ purpose: String, _ timeoutMs: Double) async throws -> HttpResponse {
        let http = p.platformServices.http
        return try await raceTimeout(p.clock, timeoutMs, "timeout after \(JsNumber.toString(timeoutMs)) ms") {
            try await http.fetch(HttpRequest(url: url, method: method, headers: headers, body: body, purpose: purpose))
        }
    }
    func emit(_ type: String, _ data: JSONObject) {
        if !p.isDestroyed { p.emit(type, data) }
    }
    func analytics(_ name: String, _ data: JSONObject, _ purpose: String) { p.analyticsRecord(name, data, purpose) }
    func makeError(_ code: Int, _ extras: ErrorExtras) -> OpenPlayerError { p.makeError(code, extras) }
    func raise(_ e: OpenPlayerError) { p.emitError(e) }
    func fatal(_ e: OpenPlayerError) {
        let g = p.currentLoadGen
        if g >= 0 && !(p.isDestroyed || p.currentLoadGen != g || p.stateMachine.generation != g) {
            p.feedEngineError(g, EngineError(e.code, e.message, httpStatus: e.httpStatus, fatal: e.severity == "fatal"))
        }
    }
    func log(_ level: String, _ message: String) { p.logger.log(level, "drm", message) }
    func capsChanged() { p.pushAbrConstraints() }
    func onFingerprintToken(_ token: String) { p.setFingerprintToken(token) }
    func isLive() -> Bool { p.stateMachine.isLive() }
    func heartbeatFacts() -> HeartbeatFacts { p.heartbeatFacts() }
    func pausePlayback() { try? p.stateMachine.pause() }
    func subscriberIdHash() -> String? { p.hostContext["subscriberId"]?.stringValue.map(Digest.sha256Hex) }
}

/// The services engines receive at attach(). Engines may outlive the player, so it holds the player weakly.
@MainActor
private final class EngineServicesImpl: EngineServices {
    weak var p: PlayerImpl?
    let platform: PlatformServices
    let clock: Clock
    init(_ p: PlayerImpl) {
        self.p = p
        platform = p.platformServices
        clock = p.clock
    }
    func log(_ level: String, _ message: String, _ data: JSONObject?) { p?.logger.log(level, "engine", message, json: data) }
    func mapError(_ input: MapInput, _ table: EngineMappingTable?) -> EngineErrorMapping? { p?.mapPlatformError(input, table) }
    func config() -> JSONObject { p?.activeConfig ?? JSONObject() }
}

@MainActor
private final class PluginContextImpl: PluginContext {
    unowned let p: PlayerImpl
    let plugin: Plugin
    let options: JSONObject
    let id: String
    init(_ p: PlayerImpl, _ plugin: Plugin, _ entry: JSONObject) {
        self.p = p
        self.plugin = plugin
        options = entry["options"]?.objectValue ?? JSONObject()
        id = entry["id"]?.stringValue ?? plugin.name
    }
    var player: Player { p }
    func log(_ level: String, _ message: String, _ data: JSONObject?) { p.logger.log(level, "plugin", "\(plugin.name): \(message)", json: data) }
    func addDrmRequestFilter(_ fn: @escaping DrmRequestFilter) { p.drmManagerRef.addPluginFilters(fn, nil) }
    func addDrmResponseFilter(_ fn: @escaping DrmResponseFilter) { p.drmManagerRef.addPluginFilters(nil, fn) }
}

@MainActor
fileprivate final class ConfigApiImpl: ConfigApi {
    weak var weakPlayer: PlayerImpl?
    init(_ p: PlayerImpl) { weakPlayer = p }
    private func player(_ method: String) throws -> PlayerImpl {
        guard let p = weakPlayer else { throw releasedError(method) }
        return p
    }
    func get() throws -> JSONObject {
        let p = try player("config.get")
        try p.assertAlive("config.get")
        return p.activeConfig
    }
    func configure(_ patch: JSONObject) throws -> ConfigureResult {
        let p = try player("config.configure")
        try p.assertAlive("config.configure")
        return p.configure(patch)
    }
    func refresh() async throws -> RefreshResult {
        let p = try player("config.refresh")
        if p.isDestroyed { throw p.callError(9010, "config.refresh() on a destroyed player") }
        return RefreshResult(updated: try await p.refresh())
    }
    func getLocks() throws -> [String] {
        let p = try player("config.getLocks")
        try p.assertAlive("config.getLocks")
        return p.currentLocks
    }
}

@MainActor
fileprivate final class OverlayApiImpl: OverlayApi {
    weak var weakPlayer: PlayerImpl?
    init(_ p: PlayerImpl) { weakPlayer = p }
    private var p: PlayerImpl {
        get throws {
            guard let p = weakPlayer else { throw releasedError("overlays") }
            return p
        }
    }
    func show(_ cmd: JSONObject) async throws -> OverlayHandle {
        let p = try self.p
        try p.assertAlive("overlays.show")
        let oid: String
        do {
            oid = try p.schedulerRef.show(cmd, source: "api")
        } catch let e as OverlayCommandError {
            throw p.callError(e.code, e.message)
        }
        await p.schedulerRef.idle()
        return OverlayHandle(id: oid)
    }
    func update(_ id: String, _ patch: JSONObject) async throws {
        throw try p.callError(9002, "overlays.update() is not available yet: \(SubApiPhases.overlaysUpdate)")
    }
    func hide(_ id: String) async throws {
        let p = try self.p
        try p.assertAlive("overlays.hide")
        p.schedulerRef.hide(id)
        await p.schedulerRef.idle()
    }
    func clear(_ filter: JSONObject?) async throws {
        let p = try self.p
        try p.assertAlive("overlays.clear")
        p.schedulerRef.clear()
        await p.schedulerRef.idle()
    }
    func list() throws -> [JSONObject] {
        let p = try self.p
        try p.assertAlive("overlays.list")
        return p.schedulerRef.list()
    }
    func setAppScreen(_ name: String) throws {
        let p = try self.p
        try p.assertAlive("overlays.setAppScreen")
        p.currentAppScreen = name
    }
}

@MainActor
fileprivate final class DiagnosticsApiImpl: DiagnosticsApi {
    weak var weakPlayer: PlayerImpl?
    init(_ p: PlayerImpl) { weakPlayer = p }
    private var p: PlayerImpl {
        get throws {
            guard let p = weakPlayer else { throw releasedError("diagnostics") }
            return p
        }
    }
    func setLogLevel(_ level: String) throws {
        let p = try self.p
        try p.assertAlive("diagnostics.setLogLevel")
        if !LogLevels.isLevel(level) { throw p.callError(9010, "unknown log level \(level)") }
        p.logger.setLevel(level)
    }
    func getLogs(_ n: Double?) throws -> [LogRecord] {
        let p = try self.p
        try p.assertAlive("diagnostics.getLogs")
        return p.logger.records(n)
    }
    func uploadLogs(ticket: String?, since: String?, level: String?) async throws -> String { try await p.uploadLogs(ticket, since, level) }
    func setStatsOverlay(_ on: Bool) throws {
        let p = try self.p
        try p.assertAlive("diagnostics.setStatsOverlay")
        throw p.callError(9002, "diagnostics.setStatsOverlay() is not available yet: \(SubApiPhases.statsOverlay)")
    }
}

/// §S2.1 DrmApi: the DRM manager's state and filters; offline licences 9002 (§S6.8). Filters see JSON views.
@MainActor
fileprivate final class DrmApiImpl: DrmApi {
    weak var weakPlayer: PlayerImpl?
    init(_ p: PlayerImpl) { weakPlayer = p }
    private var p: PlayerImpl {
        get throws {
            guard let p = weakPlayer else { throw releasedError("drm") }
            return p
        }
    }
    func getKeySystem() throws -> String? {
        let p = try self.p
        try p.assertAlive("drm.getKeySystem")
        return p.drmManagerRef.keySystem()
    }
    func getSecurityLevel() throws -> String? {
        let p = try self.p
        try p.assertAlive("drm.getSecurityLevel")
        return p.drmManagerRef.securityLevel()
    }
    func getHdcpLevel() async throws -> String? {
        let p = try self.p
        try p.assertAlive("drm.getHdcpLevel")
        return nil
    }
    func prefetchLicense(_ source: Source) async throws {
        let p = try self.p
        try p.assertAlive("drm.prefetchLicense")
        throw p.callError(9002, "drm.prefetchLicense() is not available in the Swift port yet (APPLE-2)")
    }
    func setRequestFilter(_ fn: (@MainActor (JSONObject) async throws -> JSONObject)?) throws {
        let p = try self.p
        try p.assertAlive("drm.setRequestFilter")
        if let f = fn {
            p.drmManagerRef.setRequestFilter { (r: DrmRequest) async throws -> DrmRequest in drmRequestOf(try await f(drmRequestJSON(r)), r) }
        } else {
            p.drmManagerRef.setRequestFilter(nil)
        }
    }
    func setResponseFilter(_ fn: (@MainActor (JSONObject) async throws -> JSONObject)?) throws {
        let p = try self.p
        try p.assertAlive("drm.setResponseFilter")
        if let f = fn {
            p.drmManagerRef.setResponseFilter { (r: DrmResponse) async throws -> DrmResponse in drmResponseOf(try await f(drmResponseJSON(r)), r) }
        } else {
            p.drmManagerRef.setResponseFilter(nil)
        }
    }
    func listOfflineLicenses() async throws -> [JSONObject] {
        throw try p.callError(9002, "drm.listOfflineLicenses(): offline licenses are not available on this platform (§S6.8)")
    }
    func removeOfflineLicense(_ id: String) async throws {
        throw try p.callError(9002, "drm.removeOfflineLicense(): offline licenses are not available on this platform (§S6.8)")
    }
}

@MainActor
private final class InternalsImpl: PlayerInternals {
    unowned let p: PlayerImpl
    init(_ p: PlayerImpl) { self.p = p }
    var clock: Clock { p.clock }
    var generation: Int { p.stateMachine.generation }
    var logger: Logger { p.logger }
    func stateSnapshot() -> StateSnapshot { p.stateMachine.snapshot() }
    func sessionId() -> String? { p.internalSessionId }
    func overlayRects() -> [JSONObject] { p.schedulerRef.rects() }
    func flush() async { await p.flush() }
    func engineEventCounts() -> (Int, Int) { p.engineEventCounters }
    func activeEngine() -> EngineAdapter? { p.activeAdapter }
    func emitPlatformEvent(_ type: String, _ data: JSONObject) {
        if !p.isDestroyed { p.emit(type, data) }
    }
    @discardableResult
    func raise(_ code: Int, _ extras: ErrorExtras) -> OpenPlayerError { p.raise(code, extras) }
    func callError(_ code: Int, _ message: String) -> OpenPlayerError { p.callError(code, message) }
}

extension PlayerImpl {
    fileprivate var internalSessionId: String? { sessionId }
}

// ---------------------------------------------------------------- templated requests

/// A request built from templates (§S4.5): text body template, or binary body sent unchanged.
public struct TemplatedRequest: Sendable {
    public var method: String
    public var url: String
    public var headers: StringMap
    public var body: String?
    public var bodyBytes: [UInt8]?
    public init(method: String, url: String, headers: StringMap = StringMap(), body: String? = nil, bodyBytes: [UInt8]? = nil) {
        self.method = method
        self.url = url
        self.headers = headers
        self.body = body
        self.bodyBytes = bodyBytes
    }
}

public struct TemplatedRequestOptions: Sendable {
    public var purpose: String
    public var contentId: String?
    public var keySystem: String?
    public var drmTemplate = false
    public var challenge: [UInt8]?
    public var timeoutMs: Double?
    /// Errors are fatal when the request is needed (license), warnings otherwise (remote config).
    public var needed: Bool
    public init(purpose: String, contentId: String? = nil, keySystem: String? = nil, drmTemplate: Bool = false, challenge: [UInt8]? = nil, timeoutMs: Double? = nil, needed: Bool) {
        self.purpose = purpose
        self.contentId = contentId
        self.keySystem = keySystem
        self.drmTemplate = drmTemplate
        self.challenge = challenge
        self.timeoutMs = timeoutMs
        self.needed = needed
    }
}

/// Outcome of a templated request: a response, the error that stopped it (7004/7009), or a network failure.
public struct TemplatedResponse: Sendable {
    public var response: HttpResponse?
    public var error: OpenPlayerError?
    public var networkError: String?
    public init(response: HttpResponse? = nil, error: OpenPlayerError? = nil, networkError: String? = nil) {
        self.response = response
        self.error = error
        self.networkError = networkError
    }
}

// ---------------------------------------------------------------- helpers

private func orNull(_ o: JSONObject?) -> JSON { o.map { .object($0) } ?? .null }

private func toEngineError(_ e: Error, _ fallbackCode: Int = 3003) -> EngineError {
    switch e {
    case let x as EngineError: return x
    case let x as OpenPlayerError: return EngineError(x.code, x.message, platformCode: x.platformCode, httpStatus: x.httpStatus, fatal: x.severity == "fatal")
    default: return EngineError(fallbackCode, errorMessage(e))
    }
}

private func categoryLog(_ code: Double) -> String {
    if code < 2000 { return "net" }
    if code < 3000 { return "manifest" }
    if code < 4000 { return "engine" }
    if code < 5000 { return "drm" }
    if code < 6000 { return "ads" }
    if code < 6100 { return "overlay" }
    if code < 7000 { return "command" }
    if code < 8000 { return "config" }
    if code < 9000 { return "analytics" }
    return "platform"
}

private func deviceValues(_ d: DeviceInfo, _ id: String, _ idShort: String, _ view: Size?) -> [(String, MacroValue)] {
    [("id", .string(id)), ("idShort", .string(idShort)), ("platform", .string(d.platform)), ("os", .string(d.os)), ("osVersion", .str(d.osVersion)),
     ("model", .str(d.model)), ("manufacturer", .str(d.manufacturer)), ("deviceClass", .str(d.deviceClass)),
     ("screenWidth", .number(view?.width ?? d.screenWidth)), ("screenHeight", .number(view?.height ?? d.screenHeight)),
     ("locale", .string(d.locale)), ("timezone", .string(d.timezone))]
}

private func appValues(_ app: JSONObject) -> [(String, MacroValue)] {
    [("id", MacroValue(app["id"])), ("name", MacroValue(app["name"])), ("version", MacroValue(app["version"])), ("tenantId", MacroValue(app["tenantId"]))]
}

private func userValues(_ host: JSONObject) -> [(String, MacroValue)] {
    [("id", MacroValue(host["userId"])), ("profileId", MacroValue(host["profileId"])), ("subscriberId", MacroValue(host["subscriberId"])),
     ("householdId", MacroValue(host["householdId"])), ("groups", host["groups"]?.arrayValue != nil ? MacroValue(host["groups"]) : .null)]
}

private func localDateFn(_ timeZone: String) -> (@MainActor (Double) -> String)? {
    if timeZone.isEmpty || timeZone == "UTC" { return nil }
    guard let tz = TimeZone(identifier: timeZone) else { return nil }
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = tz
    let calendar = cal
    return { ms in
        let c = calendar.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: ms.rounded(.down) / 1000))
        func pad(_ v: Int?, _ n: Int) -> String {
            let s = String(v ?? 0)
            return s.count >= n ? s : String(repeating: "0", count: n - s.count) + s
        }
        return "\(pad(c.year, 4))-\(pad(c.month, 2))-\(pad(c.day, 2))"
    }
}

/// Sets (or replaces) one query parameter of a URL; the value is percent-encoded (§S4.5).
public func setQueryParam(_ url: String, _ name: String, _ value: String) -> String {
    let hashAt = url.firstIndex(of: "#")
    let hash = hashAt.map { String(url[$0...]) } ?? ""
    let base = hashAt.map { String(url[..<$0]) } ?? url
    let q = base.firstIndex(of: "?")
    let path = q.map { String(base[..<$0]) } ?? base
    let params = q.map { String(base[base.index(after: $0)...]).split(separator: "&", omittingEmptySubsequences: true).map(String.init) } ?? []
    let enc = Encoding.encodeUriComponentStrict(name)
    var kept = params.filter { ($0.split(separator: "=", omittingEmptySubsequences: false).first.map(String.init) ?? "") != enc }
    kept.append("\(enc)=\(Encoding.encodeUriComponentStrict(value))")
    return "\(path)?\(kept.joined(separator: "&"))\(hash)"
}
