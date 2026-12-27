/// Scripted engine (§S19.2 harness option `engine: "scripted"`; port of packages/js/core/src/testing/scripted-engine.ts and
/// the Kotlin `ScriptedEngine.kt`): an ``EngineAdapter`` that records the commands it receives and emits the normalised
/// events the harness injects with `engine.emit`. Shared by the conformance agents.
///
/// Rules (conformance/README.md "Scripted engine"):
///  - ``inject(_:_:)`` tags an event without a numeric `generation` with the generation the caller passes (the player's
///    current one, PlayerInternals.generation), so stale events are discarded by the player (§S3 rule 14).
///  - An injected `drm` event of kind `challenge` whose generation is the engine's current load makes the engine call
///    DrmBridge.exchange() with the challenge bytes; a failure becomes a fatal `error` event carrying the error's code
///    (§S6.4).
///  - load() returns at once: the harness drives manifestloaded/tracks itself. Every other command returns at once and
///    changes nothing but the snapshot values it sets (rate, volume, muted, position after seek).
@MainActor
public final class ScriptedEngine: EngineAdapter, RecoverableEngine, FilterableEngine, SideloadingEngine {
    public struct Command {
        public let cmd: String
        public let args: [JSON]
        public let generation: Int
        public let mono: Double
    }

    public let id: String
    public let capabilities: EngineCapabilities
    public private(set) var commands: [Command] = []
    private let emitter = EngineEventEmitter()
    private var services: EngineServices?
    private var bridge: DrmBridge?
    private var loaded = false
    private var snap = EngineSnapshot.empty

    public init(id: String = "scripted", capabilities: EngineCapabilities = .none) {
        self.id = id
        self.capabilities = capabilities
    }

    private func record(_ cmd: String, _ args: [JSON] = []) {
        let c = Command(cmd: cmd, args: args, generation: emitter.generation, mono: services?.clock.now() ?? 0)
        commands.append(c)
        services?.log("debug", "scripted engine ← \(cmd)", ["args": .array(args), "generation": .int(c.generation)])
    }

    /// Commands received, as `name(args)` strings (tests).
    public var log: [String] { commands.map { c in "\(c.cmd)(\(c.args.map { $0.stringify() }.joined(separator: ",")))" } }

    public func attach(_ view: AnyObject?, _ services: EngineServices) async throws { self.services = services }

    public func load(_ req: EngineLoadRequest) async throws -> EngineLoadResult {
        emitter.begin(req.generation)
        loaded = true
        snap = EngineSnapshot(position: req.startPosition ?? 0, rate: req.playbackRate, volume: req.volume, muted: req.muted)
        record("load", [.object(req.source), req.startPosition.map { JSON.num($0) } ?? .null, .int(req.generation)])
        return EngineLoadResult(format: req.format, isLive: false, durationSec: nil)
    }

    public func play() async throws {
        record("play")
        snap.paused = false
    }

    public func pause() {
        record("pause")
        snap.paused = true
    }

    public func seek(_ t: Double, _ mode: String) async throws { record("seek", [.num(t), .string(mode)]) }

    public func recover(_ step: RecoveryStep, _ attempt: Int) async throws { record("recover", [.string(step.wire), .int(attempt)]) }

    public func setPlaybackRate(_ r: Double) {
        record("setPlaybackRate", [.num(r)])
        snap.rate = r
    }

    public func setVolume(_ v: Double) {
        record("setVolume", [.num(v)])
        snap.volume = v
    }

    public func setMuted(_ m: Bool) {
        record("setMuted", [.bool(m)])
        snap.muted = m
    }

    public func selectVideo(_ id: String) { record("selectVideo", [.string(id)]) }
    public func selectAudio(_ id: String) { record("selectAudio", [.string(id)]) }
    public func selectText(_ id: String?) { record("selectText", [.str(id)]) }
    public func setAbrConstraints(_ c: AbrConstraints) { record("setAbrConstraints", [.object(c.toJSON())]) }
    public func setRequestFilter(_ f: RequestFilter?) { record("setRequestFilter") }
    public func setResponseFilter(_ f: ResponseFilter?) {}
    public func setDrmBridge(_ b: DrmBridge) { bridge = b }

    public func addTextTrack(_ t: SideloadedTextTrack) async throws -> EngineTextTrack {
        record("addTextTrack", [.object(t.toJSON())])
        return EngineTextTrack(id: "sideloaded-\(commands.count)", language: t.language, label: t.label, kind: t.kind ?? "subtitles", forced: t.forced, sideloaded: true)
    }

    public func snapshot() -> EngineSnapshot { snap }

    public func stats() -> EngineStats { .empty }

    public func unload() async throws {
        loaded = false
        record("unload")
    }

    public func destroy() async throws {
        loaded = false
        record("destroy")
        emitter.clear()
    }

    public func on(_ fn: @escaping @MainActor (EngineEvent) -> Void) -> @MainActor () -> Void { emitter.on(fn) }

    /// engine.emit: injects events in order; an event without a numeric generation gets `generation`.
    public func inject(_ events: [JSONObject], _ generation: Int) {
        for raw in events {
            var json = raw
            if raw["generation"]?.numberValue == nil { json["generation"] = .int(generation) }
            let ev = EngineEvent(json)
            let type = ev.type
            if type == "timeupdate" || type == "seeked", let p = ev.number("position") { snap.position = p }
            emitter.emit(ev)
            if type == "drm" && ev.string("kind") == "challenge" && loaded && ev.generation == Double(emitter.generation) { exchange(ev) }
        }
    }

    private func exchange(_ ev: EngineEvent) {
        let gen = emitter.generation
        guard let b = bridge, services != nil else { return }
        let message = ev.string("challengeBase64").flatMap { try? Encoding.base64Decode($0) } ?? []
        PlayerLoop.main.launchImmediate { [weak self] in
            do {
                _ = try await b.exchange(LicenseMessage(kind: "license", keySystem: ev.string("keySystem") ?? "", message: message, sessionId: ev.string("sessionId")))
            } catch is CancellationError {
                return
            } catch {
                // A rejection reaches its handler after the current call stack (the rest of the engine.emit batch).
                await PlayerLoop.main.yieldIgnoringCancellation()
                guard let self, self.loaded, gen == self.emitter.generation else { return }
                let opErr = error as? OpenPlayerError
                let code = opErr?.code ?? 4003
                // 9009: the load was superseded (dropped); the error carries the pipeline's code and httpStatus.
                if code == 9009 { return }
                self.emitter.emit(EngineEvent.error(code: code, fatal: true, message: errorMessage(error), httpStatus: opErr?.httpStatus, generation: gen))
            }
        }
    }

    /// Factory registering this instance (the same instance for every load, so the harness can drive it).
    public func factory() -> EngineFactory { ScriptedEngineFactory(self) }
}

@MainActor
private final class ScriptedEngineFactory: EngineFactory {
    let engine: ScriptedEngine
    init(_ engine: ScriptedEngine) { self.engine = engine }
    var id: String { engine.id }
    var capabilities: EngineCapabilities { engine.capabilities }
    func canPlay(_ info: SourceInfo, _ platform: PlatformServices) async throws -> Double { 1 }
    func create() -> EngineAdapter { engine }
}
