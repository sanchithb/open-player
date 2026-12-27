/// Playback states (§S3).
public enum PlayerStates {
    public static let idle = "idle"
    public static let loading = "loading"
    public static let ready = "ready"
    public static let playing = "playing"
    public static let paused = "paused"
    public static let buffering = "buffering"
    public static let seeking = "seeking"
    public static let ended = "ended"
    public static let stopped = "stopped"
    public static let error = "error"
    public static let destroyed = "destroyed"
}

public enum RecoveryStep: String, Sendable, CaseIterable {
    case gapJump = "gap-jump"
    case nudge = "nudge"
    case reloadSegment = "reload-segment"
    case resetPipeline = "reset-pipeline"

    public var wire: String { rawValue }
}

/// Commands the state machine sends to the engine adapter (§S5).
@MainActor
public protocol EngineControl: AnyObject {
    func load(_ source: JSONObject, _ startPosition: Double?, _ generation: Int)
    func play()
    func pause()
    func seek(_ position: Double, _ mode: String)
    func recover(_ step: RecoveryStep, _ attempt: Int)
    func unload()
}

public struct StateMachineSettings: Sendable {
    public var autoplay: Bool
    public var stallWatchdogMs: Double
    public var stallMaxRecoveries: Int
    /// playback.startPosition (overridden by Source.startPosition and by seek() before ready).
    public var startPosition: Double?
}

public struct StateSnapshot: Sendable {
    public let state: String
    public let context: String
    public let isStarting: Bool
    public let position: Double
    public let generation: Int

    public func toJSON() -> JSONObject {
        ["state": .string(state), "context": .string(context), "isStarting": .bool(isStarting), "position": .num(position), "generation": .int(generation)]
    }
}

/// The session in which an API call was made (§S13.1): an error that rejects the call carries it (nil: no session).
public struct CallSession: Sendable {
    public let sessionId: String?
}

/// Playback state machine (§S3, Appendix C4; port of packages/js/core/src/state/state-machine.ts and the Kotlin
/// `StateMachine.kt`): the single writer of `statechange` (rule 8).
///
/// Inputs: the public API calls (load, play, pause, seek, unload, destroy), normalised engine events (§S5) tagged with
/// the generation of the load() that produced them (rule 14), and timers on an injected ``Clock`` (debounce, rule 2;
/// stall watchdog, rule 3). API calls that the TS reference returns as promises return ``Deferred``s here (the
/// transition itself happens synchronously, the deferred settles later).
///
/// Event order for one transition: first the events that describe what ended (`firstframe`, `bufferingend`, `seeked`,
/// `stall:recovered`), then `statechange`, then the events that describe what began (`loadstart`, `loaded`,
/// `buffering`, `playing`, `pause`, `seeking`, `ended`, `unloaded`, `destroyed`, `error`). `play {intent}` is emitted when
/// a play intent is registered. The further exact rules are listed in conformance/README.md "Rules made exact in G0".
@MainActor
public final class PlaybackStateMachine {
    private let clock: Clock
    private let engine: EngineControl
    private let emitFn: @MainActor (String, JSONObject) -> Void
    private let settingsFn: @MainActor () -> StateMachineSettings
    private let makeError: @MainActor (Int, ErrorExtras) -> OpenPlayerError
    private let onFirstFrameCb: (@MainActor (Int) -> Void)?
    private let onSourceEnd: (@MainActor (String, Int) -> Void)?
    private let log: (@MainActor (String, JSONObject) -> Void)?
    private let debounceMs: Double
    private let makeCallError: (@MainActor (Int, ErrorExtras, CallSession) -> OpenPlayerError)?
    private let callSession: (@MainActor () -> String?)?

    private var st = PlayerStates.idle
    private var ctx = "content"
    private var starting = false
    private var gen = 0
    private var accepting = false
    private var channelId: String?
    private var playIntent = false
    private var playIntentAt = 0.0
    private var engineWaiting = false
    private var pos = 0.0
    private var duration = Double.nan
    private var live = false
    private var lastAdvanceAt = 0.0
    private var manifest: JSONObject?
    private var tracks: JSONObject?
    private var startPosition: Double?
    private var engineStartPosition: Double?
    private var bufferingCause: String?
    private var bufferingSince = 0.0
    private var seekStartAt = 0.0
    private var pendingLoad: Deferred<Void>?
    private var pendingLoadCall: CallSession?
    private var pendingPlays: [(Deferred<Void>, CallSession?)] = []
    private var pendingSeek: Deferred<Void>?
    private var pendingSeekCall: CallSession?
    private var debounceTimer: Int?
    private var watchdogTimer: Int?
    private var recoveryAttempts = 0
    private var recovering = false
    private var lastStep: RecoveryStep?
    private var firstFrameSeen = false

    public init(
        clock: Clock,
        engine: EngineControl,
        emit: @escaping @MainActor (String, JSONObject) -> Void,
        settings: @escaping @MainActor () -> StateMachineSettings,
        makeError: @escaping @MainActor (Int, ErrorExtras) -> OpenPlayerError,
        onFirstFrame: (@MainActor (Int) -> Void)? = nil,
        onSourceEnd: (@MainActor (String, Int) -> Void)? = nil,
        log: (@MainActor (String, JSONObject) -> Void)? = nil,
        debounceMs: Double = 200,
        makeCallError: (@MainActor (Int, ErrorExtras, CallSession) -> OpenPlayerError)? = nil,
        callSession: (@MainActor () -> String?)? = nil
    ) {
        self.clock = clock
        self.engine = engine
        self.emitFn = emit
        self.settingsFn = settings
        self.makeError = makeError
        self.onFirstFrameCb = onFirstFrame
        self.onSourceEnd = onSourceEnd
        self.log = log
        self.debounceMs = debounceMs
        self.makeCallError = makeCallError
        self.callSession = callSession
    }

    // ------------------------------------------------------------------ accessors

    public var state: String { st }
    public var generation: Int { gen }
    public var position: Double { pos }
    public var isStarting: Bool { starting }
    public var firstFrameShown: Bool { firstFrameSeen }

    public func getDuration() -> Double { live ? .infinity : duration }

    public func isLive() -> Bool { live }

    public func snapshot() -> StateSnapshot { StateSnapshot(state: st, context: ctx, isStarting: starting, position: pos, generation: gen) }

    // ------------------------------------------------------------------ helpers

    private func now() -> Double { clock.now() }

    private func emit(_ type: String, _ data: JSONObject = JSONObject()) { emitFn(type, data) }

    private func setState(_ to: String) {
        if to == st { return }
        let from = st
        st = to
        emit("statechange", ["from": .string(from), "to": .string(to)])
    }

    private func err(_ code: Int, _ message: String, _ call: CallSession? = nil) -> OpenPlayerError {
        let extras = ErrorExtras(message: message).at(pos)
        if let call, let mk = makeCallError { return mk(code, extras, call) }
        return makeError(code, extras)
    }

    private func capture() -> CallSession? { callSession.map { CallSession(sessionId: $0()) } }

    private func isActive() -> Bool { st != PlayerStates.idle && st != PlayerStates.stopped && st != PlayerStates.error && st != PlayerStates.destroyed }

    private func settings() -> StateMachineSettings { settingsFn() }

    private func cancelDebounce() {
        if let t = debounceTimer { clock.clearTimer(t) }
        debounceTimer = nil
    }

    private func cancelWatchdog() {
        if let t = watchdogTimer { clock.clearTimer(t) }
        watchdogTimer = nil
    }

    private func cancelTimers() {
        cancelDebounce()
        cancelWatchdog()
        recovering = false
    }

    private func rejectPlays(_ e: (CallSession?) -> Error) {
        let plays = pendingPlays
        pendingPlays = []
        for (d, call) in plays { d.fail(e(call)) }
    }

    private func rejectAll(_ e: (String, CallSession?) -> Error) {
        if let d = pendingLoad {
            d.fail(e("load", pendingLoadCall))
            pendingLoad = nil
        }
        rejectPlays { call in e("play", call) }
        if let d = pendingSeek {
            d.fail(e("seek", pendingSeekCall))
            pendingSeek = nil
        }
    }

    private func registerIntent(_ intent: String) {
        playIntent = true
        playIntentAt = now()
        starting = !firstFrameSeen
        emit("play", ["intent": .string(intent)])
    }

    private func clearIntent(_ rejectPending: Bool) {
        playIntent = false
        if rejectPending { rejectPlays { call in err(9009, "play() superseded by pause()", call) } }
    }

    private func enterBuffering(_ cause: String) {
        bufferingCause = cause
        bufferingSince = now()
        setState(PlayerStates.buffering)
        emit("buffering", ["cause": .string(cause)])
    }

    private func leaveBuffering() {
        guard let cause = bufferingCause else { return }
        bufferingCause = nil
        emit("bufferingend", ["durationMs": .num(now() - bufferingSince), "cause": .string(cause)])
    }

    private func enterPlaying() {
        leaveBuffering()
        setState(PlayerStates.playing)
        emit("playing")
        let plays = pendingPlays
        pendingPlays = []
        for (d, _) in plays { d.complete(()) }
        lastAdvanceAt = now()
        armWatchdog()
    }

    private func resetSourceState() {
        cancelTimers()
        playIntent = false
        starting = false
        engineWaiting = false
        pos = 0
        duration = .nan
        live = false
        manifest = nil
        tracks = nil
        startPosition = nil
        engineStartPosition = nil
        bufferingCause = nil
        recoveryAttempts = 0
        lastStep = nil
        firstFrameSeen = false
        ctx = "content"
    }

    private func doUnload(_ reason: String) {
        let wasError = st == PlayerStates.error
        cancelTimers()
        accepting = false
        let by: String
        switch reason {
        case "destroy": by = "destroy()"
        case "zap", "unload": by = "unload()/load()"
        default: by = "unload()"
        }
        rejectAll { what, call in err(9009, "\(what) superseded by \(by)", call) }
        if !wasError { engine.unload() }
        let g = gen
        resetSourceState()
        setState(PlayerStates.stopped)
        emit("unloaded")
        if !wasError { onSourceEnd?(reason, g) }
    }

    private func enterError(_ error: OpenPlayerError) {
        let g = gen
        cancelTimers()
        accepting = false
        engine.unload()
        rejectAll { _, _ in error }
        playIntent = false
        starting = false
        bufferingCause = nil
        setState(PlayerStates.error)
        emit("error", error.toJSON())
        onSourceEnd?("error", g)
    }

    private func rejected(_ e: Error) -> Deferred<Void> { Deferred(error: e) }

    private func resolved() -> Deferred<Void> { Deferred(value: ()) }

    // ------------------------------------------------------------------ API (§S2.1, §S3 rules 9–13)

    public func load(_ source: JSONObject) -> Deferred<Void> {
        if st == PlayerStates.destroyed { return rejected(err(9010, "load() on a destroyed player")) }
        let newChannel = source["channelId"]?.stringValue
        if isActive() { doUnload(newChannel != nil && channelId != nil && newChannel != channelId ? "zap" : "unload") }
        resetSourceState()
        gen += 1
        accepting = true
        channelId = newChannel
        let s = settings()
        let sp = source["startPosition"]?.numberValue ?? s.startPosition
        startPosition = sp
        engineStartPosition = startPosition
        if let p = startPosition { pos = p }
        let d = Deferred<Void>()
        pendingLoad = d
        pendingLoadCall = capture()
        setState(PlayerStates.loading)
        emit("loadstart", ["source": .object(source)])
        if s.autoplay { registerIntent("auto") }
        engine.load(source, startPosition, gen)
        return d
    }

    public func unload() -> Deferred<Void> {
        if st == PlayerStates.destroyed { return rejected(err(9010, "unload() on a destroyed player")) }
        if st == PlayerStates.idle || st == PlayerStates.stopped { return resolved() }
        doUnload("unload")
        return resolved()
    }

    public func destroy() -> Deferred<Void> {
        if st == PlayerStates.destroyed { return resolved() }
        if st != PlayerStates.idle && st != PlayerStates.stopped { doUnload("destroy") }
        cancelTimers()
        accepting = false
        setState(PlayerStates.destroyed)
        emit("destroyed")
        return resolved()
    }

    /// play(); `intent` is reported in the `play` event (§S2.2): api for API calls, auto for automatic restarts.
    public func play(_ intent: String = "api") -> Deferred<Void> {
        switch st {
        case PlayerStates.destroyed, PlayerStates.idle, PlayerStates.stopped, PlayerStates.error: return rejected(err(9010, "play() in state \(st)"))
        case PlayerStates.playing: return resolved()
        default: break
        }
        let d = Deferred<Void>()
        pendingPlays.append((d, capture()))
        switch st {
        case PlayerStates.loading:
            if !playIntent { registerIntent(intent) }
        case PlayerStates.ready:
            if !playIntent { registerIntent(intent) }
            startPlayback()
        case PlayerStates.buffering:
            break
        case PlayerStates.paused:
            registerIntent(intent)
            engine.play()
            if starting { enterBuffering("startup") } else if engineWaiting { enterBuffering("rebuffer") } else { enterPlaying() }
        case PlayerStates.seeking:
            if !playIntent { registerIntent(intent) }
        case PlayerStates.ended:
            registerIntent(intent)
            pos = 0
            engineWaiting = true
            engine.seek(0, "accurate")
            engine.play()
            enterBuffering("seek")
        default:
            break
        }
        return d
    }

    /// pause() is synchronous; it throws 9010 on a destroyed player.
    public func pause() throws {
        switch st {
        case PlayerStates.destroyed:
            throw err(9010, "pause() on a destroyed player")
        case PlayerStates.loading, PlayerStates.ready:
            if playIntent {
                clearIntent(true)
                starting = false
                emit("pause", ["reason": "api"])
            }
        case PlayerStates.playing:
            clearIntent(true)
            cancelTimers()
            engine.pause()
            setState(PlayerStates.paused)
            emit("pause", ["reason": "api"])
        case PlayerStates.buffering:
            clearIntent(true)
            cancelTimers()
            engine.pause()
            leaveBuffering()
            setState(PlayerStates.paused)
            emit("pause", ["reason": "api"])
        case PlayerStates.seeking:
            if playIntent {
                clearIntent(true)
                engine.pause()
                emit("pause", ["reason": "api"])
            }
        default:
            break
        }
    }

    public func seek(_ position: Double, _ mode: String = "accurate", _ reason: String = "api") -> Deferred<Void> {
        switch st {
        case PlayerStates.destroyed, PlayerStates.idle, PlayerStates.stopped, PlayerStates.error:
            return rejected(err(9010, "seek() in state \(st)"))
        case PlayerStates.loading, PlayerStates.ready:
            startPosition = position
            pos = position
            return resolved()
        default:
            break
        }
        if let d = pendingSeek {
            d.fail(err(9009, "seek() superseded by a later seek()", pendingSeekCall))
            pendingSeek = nil
        }
        if st == PlayerStates.buffering { leaveBuffering() }
        cancelTimers()
        let from = pos
        seekStartAt = now()
        let d = Deferred<Void>()
        pendingSeek = d
        pendingSeekCall = capture()
        setState(PlayerStates.seeking)
        emit("seeking", ["from": .num(from), "to": .num(position), "method": .string(reason)])
        engine.seek(position, mode)
        return d
    }

    /// togglePlay(): returns the deferred of the play() it started, or nil when it paused.
    @discardableResult
    public func togglePlay() throws -> Deferred<Void>? {
        let pausing = st == PlayerStates.playing ||
            ((st == PlayerStates.buffering || st == PlayerStates.seeking || st == PlayerStates.loading || st == PlayerStates.ready) && playIntent)
        if pausing {
            try pause()
            return nil
        }
        return play()
    }

    private func startPlayback() {
        if let sp = startPosition, sp != engineStartPosition {
            engine.seek(sp, "accurate")
            engineStartPosition = sp
        }
        engine.play()
        enterBuffering("startup")
    }

    // ------------------------------------------------------------------ engine events (§S5, rule 14)

    /// Feeds one normalised engine event; false when it was discarded (wrong generation or not accepting).
    @discardableResult
    public func handleEngineEvent(_ ev: JSONObject) -> Bool {
        let g = ev["generation"]?.numberValue ?? Double(gen)
        if !accepting || g != Double(gen) {
            log?("engine event discarded", [
                "type": .string(ev["type"]?.stringValue ?? "undefined"), "generation": .num(g), "current": .int(gen), "accepting": .bool(accepting),
            ])
            return false
        }
        switch ev["type"]?.stringValue {
        case "manifestloaded":
            manifest = ev
            live = ev["isLive"]?.boolValue == true
            let d = ev["durationSec"]
            if d == nil || d!.isNull {
                duration = live ? .infinity : .nan
            } else {
                duration = d!.numberValue ?? .nan
            }
            maybeReady()
        case "tracks":
            tracks = ev
            maybeReady()
        case "firstframe": onFirstFrame()
        case "timeupdate": onTimeUpdate(ev["position"]?.numberValue ?? .nan)
        case "waiting": onWaiting()
        case "playing":
            engineWaiting = false
            cancelDebounce()
        case "paused": onEnginePaused()
        case "seeked": onSeeked(ev["position"]?.numberValue ?? pos)
        case "ended": onEnded()
        case "error": onEngineError(ev)
        default: break
        }
        return true
    }

    private func maybeReady() {
        guard st == PlayerStates.loading, manifest != nil, let t = tracks else { return }
        setState(PlayerStates.ready)
        let trackJson: JSONObject = [
            "video": t["video"].flatMap { $0.arrayValue != nil ? $0 : nil } ?? .array([]),
            "audio": t["audio"].flatMap { $0.arrayValue != nil ? $0 : nil } ?? .array([]),
            "text": t["text"].flatMap { $0.arrayValue != nil ? $0 : nil } ?? .array([]),
        ]
        let dur: JSON = live ? .null : (duration.isFinite ? .num(duration) : .null)
        emit("loaded", ["durationSec": dur, "isLive": .bool(live), "tracks": .object(trackJson)])
        pendingLoad?.complete(())
        pendingLoad = nil
        if playIntent && st == PlayerStates.ready { startPlayback() }
    }

    private func onFirstFrame() {
        if firstFrameSeen { return }
        firstFrameSeen = true
        engineWaiting = false
        lastAdvanceAt = now()
        onFirstFrameCb?(gen)
        if !starting { return }
        starting = false
        emit("firstframe", ["startupMs": .num(now() - playIntentAt)])
        if st == PlayerStates.buffering && playIntent { enterPlaying() }
    }

    private func onTimeUpdate(_ p: Double) {
        if !p.isFinite { return }
        let advanced = p > pos
        pos = p
        if st != PlayerStates.loading { emit("timeupdate", ["position": .num(p)]) }
        if !advanced { return }
        lastAdvanceAt = now()
        engineWaiting = false
        cancelDebounce()
        if st == PlayerStates.playing {
            armWatchdog()
        } else if st == PlayerStates.buffering {
            if starting {
                onFirstFrame()
            } else if recovering {
                recovering = false
                cancelWatchdog()
                emit("stall:recovered", ["step": lastStep.map { .string($0.wire) } ?? .null, "attempts": .int(recoveryAttempts)])
                enterPlaying()
            } else {
                enterPlaying()
            }
        }
    }

    private func onWaiting() {
        engineWaiting = true
        if st != PlayerStates.playing { return }
        cancelDebounce()
        let elapsed = now() - lastAdvanceAt
        if elapsed >= debounceMs {
            enterRebuffer()
            return
        }
        debounceTimer = clock.setTimer(debounceMs - elapsed) { [weak self] in
            guard let self else { return }
            self.debounceTimer = nil
            if self.st == PlayerStates.playing && self.engineWaiting && self.now() - self.lastAdvanceAt >= self.debounceMs { self.enterRebuffer() }
        }
    }

    private func enterRebuffer() {
        cancelTimers()
        enterBuffering("rebuffer")
    }

    private func armWatchdog() {
        cancelWatchdog()
        let w = settings().stallWatchdogMs
        if !(w > 0) { return }
        watchdogTimer = clock.setTimer(max(0, lastAdvanceAt + w - now())) { [weak self] in self?.onWatchdog() }
    }

    private func onWatchdog() {
        watchdogTimer = nil
        if st != PlayerStates.playing { return }
        let w = settings().stallWatchdogMs
        if engineWaiting || now() - lastAdvanceAt < w {
            armWatchdog()
            return
        }
        enterBuffering("rebuffer")
        recovering = true
        recoveryAttempts = 0
        nextRecovery()
    }

    private func nextRecovery() {
        let s = settings()
        if recoveryAttempts >= s.stallMaxRecoveries {
            enterError(makeError(3005, ErrorExtras(message: "no progress after \(recoveryAttempts) recovery steps").at(pos)))
            return
        }
        recoveryAttempts += 1
        let ladder = RecoveryStep.allCases
        let step = ladder[min(recoveryAttempts - 1, ladder.count - 1)]
        lastStep = step
        emit("stall:recovery", ["step": .string(step.wire), "attempt": .int(recoveryAttempts)])
        engine.recover(step, recoveryAttempts)
        watchdogTimer = clock.setTimer(s.stallWatchdogMs) { [weak self] in
            guard let self else { return }
            self.watchdogTimer = nil
            if self.st == PlayerStates.buffering && self.recovering { self.nextRecovery() }
        }
    }

    private func onEnginePaused() {
        if st == PlayerStates.playing || (st == PlayerStates.buffering && playIntent) {
            clearIntent(true)
            cancelTimers()
            leaveBuffering()
            setState(PlayerStates.paused)
            emit("pause", ["reason": "system"])
        }
    }

    private func onSeeked(_ p: Double) {
        if p.isFinite { pos = p }
        if st != PlayerStates.seeking { return }
        engineWaiting = false
        lastAdvanceAt = now()
        emit("seeked", ["position": .num(pos), "latencyMs": .num(now() - seekStartAt)])
        pendingSeek?.complete(())
        pendingSeek = nil
        if !playIntent { setState(PlayerStates.paused) } else if starting { enterBuffering("startup") } else { enterPlaying() }
    }

    private func onEnded() {
        if st != PlayerStates.playing && st != PlayerStates.buffering && st != PlayerStates.paused { return }
        if live || starting { return }
        if !(duration.isFinite && pos >= duration - 0.25) {
            log?("engine ended ignored: position before duration - 0.25 s", ["position": .num(pos), "duration": .num(duration)])
            return
        }
        let g = gen
        cancelTimers()
        leaveBuffering()
        playIntent = false
        setState(PlayerStates.ended)
        emit("ended")
        onSourceEnd?("ended", g)
    }

    private func onEngineError(_ ev: JSONObject) {
        let code = ev["code"]?.numberValue.map(\.toInt) ?? 3003
        let fatal = ev["fatal"]?.boolValue == true
        var extras = ErrorExtras(
            message: ev["message"]?.stringValue,
            platformCode: ev["platformCode"]?.stringValue,
            httpStatus: ev["httpStatus"]?.numberValue.map(\.toInt),
            url: ev["url"]?.stringValue
        ).at(pos)
        var error = makeError(code, extras)
        if fatal {
            if error.severity != "fatal" {
                extras.severity = "fatal"
                error = makeError(code, extras)
            }
            if isActive() { enterError(error) }
            return
        }
        if error.severity == "fatal" {
            extras.severity = "recoverable"
            error = makeError(code, extras)
        }
        emit("warning", error.toJSON())
        if code == 9005 {
            // Autoplay blocked (§S13.3): the start attempt failed, the player waits for a user gesture.
            let e = error
            rejectPlays { _ in e }
            playIntent = false
            if st == PlayerStates.buffering {
                cancelTimers()
                leaveBuffering()
                setState(PlayerStates.paused)
                emit("pause", ["reason": "system"])
            }
        }
    }
}
