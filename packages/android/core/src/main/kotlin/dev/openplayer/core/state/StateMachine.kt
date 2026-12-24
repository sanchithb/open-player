package dev.openplayer.core.state

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.errors.ErrorExtras
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.jsonObjectOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Playback states (§S3). */
public object PlayerStates {
    public const val IDLE: String = "idle"
    public const val LOADING: String = "loading"
    public const val READY: String = "ready"
    public const val PLAYING: String = "playing"
    public const val PAUSED: String = "paused"
    public const val BUFFERING: String = "buffering"
    public const val SEEKING: String = "seeking"
    public const val ENDED: String = "ended"
    public const val STOPPED: String = "stopped"
    public const val ERROR: String = "error"
    public const val DESTROYED: String = "destroyed"
}

public enum class RecoveryStep(public val wire: String) { GAP_JUMP("gap-jump"), NUDGE("nudge"), RELOAD_SEGMENT("reload-segment"), RESET_PIPELINE("reset-pipeline") }

/** Commands the state machine sends to the engine adapter (§S5). */
public interface EngineControl {
    public fun load(source: JsonObject, startPosition: Double?, generation: Int)
    public fun play()
    public fun pause()
    public fun seek(position: Double, mode: String)
    public fun recover(step: RecoveryStep, attempt: Int)
    public fun unload()
}

public data class StateMachineSettings(
    val autoplay: Boolean,
    val stallWatchdogMs: Double,
    val stallMaxRecoveries: Int,
    /** playback.startPosition (overridden by Source.startPosition and by seek() before ready). */
    val startPosition: Double?,
)

public data class StateSnapshot(val state: String, val context: String, val isStarting: Boolean, val position: Double, val generation: Int) {
    public fun toJson(): JsonObject = jsonObjectOf(
        "state" to JsonPrimitive(state),
        "context" to JsonPrimitive(context),
        "isStarting" to JsonPrimitive(isStarting),
        "position" to jsonNum(position),
        "generation" to JsonPrimitive(generation),
    )
}

/**
 * Playback state machine (§S3, Appendix C4; port of packages/js/core/src/state/state-machine.ts): the single
 * writer of `statechange` (rule 8).
 *
 * Inputs: the public API calls (load, play, pause, seek, unload, destroy), normalised engine events (§S5) tagged
 * with the generation of the load() that produced them (rule 14), and timers on an injected [Clock] (debounce,
 * rule 2; stall watchdog, rule 3). API calls that the TS reference returns as promises return [Deferred]s here
 * (the transition itself happens synchronously, the deferred settles later), so suspend wrappers and the
 * harness can both use them.
 *
 * Event order for one transition: first the events that describe what ended (`firstframe`, `bufferingend`,
 * `seeked`, `stall:recovered`), then `statechange`, then the events that describe what began (`loadstart`,
 * `loaded`, `buffering`, `playing`, `pause`, `seeking`, `ended`, `unloaded`, `destroyed`, `error`).
 * `play {intent}` is emitted when a play intent is registered. The further exact rules (autoplay intent at
 * load(), loading → ready needs manifestloaded and tracks, startup ends at the first frame, leaving buffering
 * needs a position advance, the stall ladder, play() in ended, fatal errors, 9009/9010 never as events) are
 * listed in conformance/README.md "Rules made exact in G0" and in the TS module.
 */
public class PlaybackStateMachine(
    private val clock: Clock,
    private val engine: EngineControl,
    private val emitFn: (String, JsonObject) -> Unit,
    private val settingsFn: () -> StateMachineSettings,
    private val makeError: (Int, ErrorExtras) -> OpenPlayerException,
    /** Called once per generation at the first `firstframe` (or synthesised first frame). */
    private val onFirstFrameCb: ((Int) -> Unit)? = null,
    private val onSourceEnd: ((String, Int) -> Unit)? = null,
    private val log: ((String, JsonObject) -> Unit)? = null,
    /** Rule 2 debounce, 200 ms. */
    private val debounceMs: Double = 200.0,
    /** Builds the error that rejects an API call made in a [CallSession] (§S13.1); without it the current session is used. */
    private val makeCallError: ((Int, ErrorExtras, CallSession) -> OpenPlayerException)? = null,
    /** The session current now; captured when load(), play() and seek() are called. */
    private val callSession: (() -> String?)? = null,
) {
    private var st: String = PlayerStates.IDLE
    private var ctx: String = "content"
    private var starting = false
    private var gen = 0
    private var accepting = false
    private var channelId: String? = null
    private var playIntent = false
    private var playIntentAt = 0.0
    private var engineWaiting = false
    private var pos = 0.0
    private var duration = Double.NaN
    private var live = false
    private var lastAdvanceAt = 0.0
    private var manifest: JsonObject? = null
    private var tracks: JsonObject? = null
    private var startPosition: Double? = null
    private var engineStartPosition: Double? = null
    private var bufferingCause: String? = null
    private var bufferingSince = 0.0
    private var seekStartAt = 0.0
    private var pendingLoad: CompletableDeferred<Unit>? = null
    private var pendingLoadCall: CallSession? = null
    private var pendingPlays = mutableListOf<Pair<CompletableDeferred<Unit>, CallSession?>>()
    private var pendingSeek: CompletableDeferred<Unit>? = null
    private var pendingSeekCall: CallSession? = null
    private var debounceTimer: Int? = null
    private var watchdogTimer: Int? = null
    private var recoveryAttempts = 0
    private var recovering = false
    private var lastStep: RecoveryStep? = null
    private var firstFrameSeen = false

    // ------------------------------------------------------------------ accessors

    public val state: String get() = st
    public val generation: Int get() = gen
    public val position: Double get() = pos
    public val isStarting: Boolean get() = starting
    public val firstFrameShown: Boolean get() = firstFrameSeen

    public fun getDuration(): Double = if (live) Double.POSITIVE_INFINITY else duration

    public fun isLive(): Boolean = live

    public fun snapshot(): StateSnapshot = StateSnapshot(st, ctx, starting, pos, gen)

    // ------------------------------------------------------------------ helpers

    private fun now(): Double = clock.now()

    private fun emit(type: String, data: JsonObject = EMPTY) = emitFn(type, data)

    private fun setState(to: String) {
        if (to == st) return
        val from = st
        st = to
        emit("statechange", jsonObjectOf("from" to JsonPrimitive(from), "to" to JsonPrimitive(to)))
    }

    private fun err(code: Int, message: String, call: CallSession? = null): OpenPlayerException {
        val extras = ErrorExtras(message = message).at(pos)
        val mk = makeCallError
        return if (call != null && mk != null) mk(code, extras, call) else makeError(code, extras)
    }

    private fun capture(): CallSession? = callSession?.let { CallSession(it()) }

    private fun isActive(): Boolean = st != PlayerStates.IDLE && st != PlayerStates.STOPPED && st != PlayerStates.ERROR && st != PlayerStates.DESTROYED

    private fun settings(): StateMachineSettings = settingsFn()

    private fun cancelDebounce() {
        debounceTimer?.let { clock.clearTimer(it) }
        debounceTimer = null
    }

    private fun cancelWatchdog() {
        watchdogTimer?.let { clock.clearTimer(it) }
        watchdogTimer = null
    }

    private fun cancelTimers() {
        cancelDebounce()
        cancelWatchdog()
        recovering = false
    }

    private fun rejectPlays(e: (CallSession?) -> Throwable) {
        val plays = pendingPlays
        pendingPlays = mutableListOf()
        for ((d, call) in plays) d.completeExceptionally(e(call))
    }

    private fun rejectAll(e: (String, CallSession?) -> Throwable) {
        pendingLoad?.let {
            it.completeExceptionally(e("load", pendingLoadCall))
            pendingLoad = null
        }
        rejectPlays { call -> e("play", call) }
        pendingSeek?.let {
            it.completeExceptionally(e("seek", pendingSeekCall))
            pendingSeek = null
        }
    }

    private fun registerIntent(intent: String) {
        playIntent = true
        playIntentAt = now()
        starting = !firstFrameSeen
        emit("play", jsonObjectOf("intent" to JsonPrimitive(intent)))
    }

    private fun clearIntent(rejectPending: Boolean) {
        playIntent = false
        if (rejectPending) rejectPlays { call -> err(9009, "play() superseded by pause()", call) }
    }

    private fun enterBuffering(cause: String) {
        bufferingCause = cause
        bufferingSince = now()
        setState(PlayerStates.BUFFERING)
        emit("buffering", jsonObjectOf("cause" to JsonPrimitive(cause)))
    }

    private fun leaveBuffering() {
        val cause = bufferingCause ?: return
        bufferingCause = null
        emit("bufferingend", jsonObjectOf("durationMs" to jsonNum(now() - bufferingSince), "cause" to JsonPrimitive(cause)))
    }

    private fun enterPlaying() {
        leaveBuffering()
        setState(PlayerStates.PLAYING)
        emit("playing")
        val plays = pendingPlays
        pendingPlays = mutableListOf()
        for ((d, _) in plays) d.complete(Unit)
        lastAdvanceAt = now()
        armWatchdog()
    }

    private fun resetSourceState() {
        cancelTimers()
        playIntent = false
        starting = false
        engineWaiting = false
        pos = 0.0
        duration = Double.NaN
        live = false
        manifest = null
        tracks = null
        startPosition = null
        engineStartPosition = null
        bufferingCause = null
        recoveryAttempts = 0
        lastStep = null
        firstFrameSeen = false
        ctx = "content"
    }

    private fun doUnload(reason: String) {
        val wasError = st == PlayerStates.ERROR
        cancelTimers()
        accepting = false
        val by = when (reason) {
            "destroy" -> "destroy()"
            "zap", "unload" -> "unload()/load()"
            else -> "unload()"
        }
        rejectAll { what, call -> err(9009, "$what superseded by $by", call) }
        if (!wasError) engine.unload()
        val g = gen
        resetSourceState()
        setState(PlayerStates.STOPPED)
        emit("unloaded")
        if (!wasError) onSourceEnd?.invoke(reason, g)
    }

    private fun enterError(error: OpenPlayerException) {
        val g = gen
        cancelTimers()
        accepting = false
        engine.unload()
        rejectAll { _, _ -> error }
        playIntent = false
        starting = false
        bufferingCause = null
        setState(PlayerStates.ERROR)
        emit("error", error.toJson())
        onSourceEnd?.invoke("error", g)
    }

    private fun rejected(e: Throwable): Deferred<Unit> = CompletableDeferred<Unit>().also { it.completeExceptionally(e) }

    private fun resolved(): Deferred<Unit> = CompletableDeferred(Unit)

    // ------------------------------------------------------------------ API (§S2.1, §S3 rules 9–13)

    public fun load(source: JsonObject): Deferred<Unit> {
        if (st == PlayerStates.DESTROYED) return rejected(err(9010, "load() on a destroyed player"))
        val newChannel = source["channelId"].asString()
        if (isActive()) doUnload(if (newChannel != null && channelId != null && newChannel != channelId) "zap" else "unload")
        resetSourceState()
        gen++
        accepting = true
        channelId = newChannel
        val s = settings()
        val sp = source["startPosition"].asNumber() ?: s.startPosition
        startPosition = sp
        engineStartPosition = startPosition
        startPosition?.let { pos = it }
        val d = CompletableDeferred<Unit>()
        pendingLoad = d
        pendingLoadCall = capture()
        setState(PlayerStates.LOADING)
        emit("loadstart", jsonObjectOf("source" to source))
        if (s.autoplay) registerIntent("auto")
        engine.load(source, startPosition, gen)
        return d
    }

    public fun unload(): Deferred<Unit> {
        if (st == PlayerStates.DESTROYED) return rejected(err(9010, "unload() on a destroyed player"))
        if (st == PlayerStates.IDLE || st == PlayerStates.STOPPED) return resolved()
        doUnload("unload")
        return resolved()
    }

    public fun destroy(): Deferred<Unit> {
        if (st == PlayerStates.DESTROYED) return resolved()
        if (st != PlayerStates.IDLE && st != PlayerStates.STOPPED) doUnload("destroy")
        cancelTimers()
        accepting = false
        setState(PlayerStates.DESTROYED)
        emit("destroyed")
        return resolved()
    }

    /** play(); `intent` is reported in the `play` event (§S2.2): api for API calls, auto for automatic restarts. */
    public fun play(intent: String = "api"): Deferred<Unit> {
        when (st) {
            PlayerStates.DESTROYED, PlayerStates.IDLE, PlayerStates.STOPPED, PlayerStates.ERROR -> return rejected(err(9010, "play() in state $st"))
            PlayerStates.PLAYING -> return resolved()
        }
        val d = CompletableDeferred<Unit>()
        pendingPlays.add(d to capture())
        when (st) {
            PlayerStates.LOADING -> if (!playIntent) registerIntent(intent)
            PlayerStates.READY -> {
                if (!playIntent) registerIntent(intent)
                startPlayback()
            }
            PlayerStates.BUFFERING -> Unit
            PlayerStates.PAUSED -> {
                registerIntent(intent)
                engine.play()
                if (starting) enterBuffering("startup")
                else if (engineWaiting) enterBuffering("rebuffer")
                else enterPlaying()
            }
            PlayerStates.SEEKING -> if (!playIntent) registerIntent(intent)
            PlayerStates.ENDED -> {
                registerIntent(intent)
                pos = 0.0
                engineWaiting = true
                engine.seek(0.0, "accurate")
                engine.play()
                enterBuffering("seek")
            }
        }
        return d
    }

    /** pause() is synchronous; it throws 9010 on a destroyed player. */
    public fun pause() {
        when (st) {
            PlayerStates.DESTROYED -> throw err(9010, "pause() on a destroyed player")
            PlayerStates.LOADING, PlayerStates.READY -> {
                if (playIntent) {
                    clearIntent(true)
                    starting = false
                    emit("pause", jsonObjectOf("reason" to JsonPrimitive("api")))
                }
            }
            PlayerStates.PLAYING -> {
                clearIntent(true)
                cancelTimers()
                engine.pause()
                setState(PlayerStates.PAUSED)
                emit("pause", jsonObjectOf("reason" to JsonPrimitive("api")))
            }
            PlayerStates.BUFFERING -> {
                clearIntent(true)
                cancelTimers()
                engine.pause()
                leaveBuffering()
                setState(PlayerStates.PAUSED)
                emit("pause", jsonObjectOf("reason" to JsonPrimitive("api")))
            }
            PlayerStates.SEEKING -> {
                if (playIntent) {
                    clearIntent(true)
                    engine.pause()
                    emit("pause", jsonObjectOf("reason" to JsonPrimitive("api")))
                }
            }
        }
    }

    public fun seek(position: Double, mode: String = "accurate", reason: String = "api"): Deferred<Unit> {
        when (st) {
            PlayerStates.DESTROYED, PlayerStates.IDLE, PlayerStates.STOPPED, PlayerStates.ERROR -> return rejected(err(9010, "seek() in state $st"))
            PlayerStates.LOADING, PlayerStates.READY -> {
                startPosition = position
                pos = position
                return resolved()
            }
        }
        pendingSeek?.let {
            it.completeExceptionally(err(9009, "seek() superseded by a later seek()", pendingSeekCall))
            pendingSeek = null
        }
        if (st == PlayerStates.BUFFERING) leaveBuffering()
        cancelTimers()
        val from = pos
        seekStartAt = now()
        val d = CompletableDeferred<Unit>()
        pendingSeek = d
        pendingSeekCall = capture()
        setState(PlayerStates.SEEKING)
        emit("seeking", jsonObjectOf("from" to jsonNum(from), "to" to jsonNum(position), "method" to JsonPrimitive(reason)))
        engine.seek(position, mode)
        return d
    }

    /** togglePlay(): returns the deferred of the play() it started, or null when it paused. */
    public fun togglePlay(): Deferred<Unit>? {
        val pausing = st == PlayerStates.PLAYING ||
            ((st == PlayerStates.BUFFERING || st == PlayerStates.SEEKING || st == PlayerStates.LOADING || st == PlayerStates.READY) && playIntent)
        if (pausing) {
            pause()
            return null
        }
        return play()
    }

    private fun startPlayback() {
        val sp = startPosition
        if (sp != engineStartPosition && sp != null) {
            engine.seek(sp, "accurate")
            engineStartPosition = sp
        }
        engine.play()
        enterBuffering("startup")
    }

    // ------------------------------------------------------------------ engine events (§S5, rule 14)

    /** Feeds one normalised engine event; false when it was discarded (wrong generation or not accepting). */
    public fun handleEngineEvent(ev: JsonObject): Boolean {
        val g = ev["generation"].asNumber() ?: gen.toDouble()
        if (!accepting || g != gen.toDouble()) {
            log?.invoke(
                "engine event discarded",
                jsonObjectOf("type" to JsonPrimitive(ev["type"].asString() ?: "undefined"), "generation" to jsonNum(g), "current" to JsonPrimitive(gen), "accepting" to JsonPrimitive(accepting)),
            )
            return false
        }
        when (ev["type"].asString()) {
            "manifestloaded" -> {
                manifest = ev
                live = ev["isLive"].asBoolean() == true
                val d = ev["durationSec"]
                duration = if (d == null || d is JsonNull) (if (live) Double.POSITIVE_INFINITY else Double.NaN) else d.asNumber() ?: Double.NaN
                maybeReady()
            }
            "tracks" -> {
                tracks = ev
                maybeReady()
            }
            "firstframe" -> onFirstFrame()
            "timeupdate" -> onTimeUpdate(ev["position"].asNumber() ?: Double.NaN)
            "waiting" -> onWaiting()
            "playing" -> {
                engineWaiting = false
                cancelDebounce()
            }
            "paused" -> onEnginePaused()
            "seeked" -> onSeeked(ev["position"].asNumber() ?: pos)
            "ended" -> onEnded()
            "error" -> onEngineError(ev)
            else -> Unit
        }
        return true
    }

    private fun maybeReady() {
        if (st != PlayerStates.LOADING || manifest == null || tracks == null) return
        setState(PlayerStates.READY)
        val t = tracks!!
        val trackJson = jsonObjectOf(
            "video" to (t["video"] as? JsonArray ?: JsonArray(emptyList())),
            "audio" to (t["audio"] as? JsonArray ?: JsonArray(emptyList())),
            "text" to (t["text"] as? JsonArray ?: JsonArray(emptyList())),
        )
        val dur: JsonElement = if (live) JsonNull else if (duration.isFinite()) jsonNum(duration) else JsonNull
        emit("loaded", jsonObjectOf("durationSec" to dur, "isLive" to JsonPrimitive(live), "tracks" to trackJson))
        pendingLoad?.complete(Unit)
        pendingLoad = null
        if (playIntent && st == PlayerStates.READY) startPlayback()
    }

    private fun onFirstFrame() {
        if (firstFrameSeen) return
        firstFrameSeen = true
        engineWaiting = false
        lastAdvanceAt = now()
        onFirstFrameCb?.invoke(gen)
        if (!starting) return
        starting = false
        emit("firstframe", jsonObjectOf("startupMs" to jsonNum(now() - playIntentAt)))
        if (st == PlayerStates.BUFFERING && playIntent) enterPlaying()
    }

    private fun onTimeUpdate(p: Double) {
        if (!p.isFinite()) return
        val advanced = p > pos
        pos = p
        if (st != PlayerStates.LOADING) emit("timeupdate", jsonObjectOf("position" to jsonNum(p)))
        if (!advanced) return
        lastAdvanceAt = now()
        engineWaiting = false
        cancelDebounce()
        if (st == PlayerStates.PLAYING) {
            armWatchdog()
        } else if (st == PlayerStates.BUFFERING) {
            if (starting) {
                onFirstFrame()
            } else if (recovering) {
                recovering = false
                cancelWatchdog()
                emit("stall:recovered", jsonObjectOf("step" to (lastStep?.let { JsonPrimitive(it.wire) } ?: JsonNull), "attempts" to JsonPrimitive(recoveryAttempts)))
                enterPlaying()
            } else {
                enterPlaying()
            }
        }
    }

    private fun onWaiting() {
        engineWaiting = true
        if (st != PlayerStates.PLAYING) return
        cancelDebounce()
        val elapsed = now() - lastAdvanceAt
        if (elapsed >= debounceMs) {
            enterRebuffer()
            return
        }
        debounceTimer = clock.setTimer(debounceMs - elapsed) {
            debounceTimer = null
            if (st == PlayerStates.PLAYING && engineWaiting && now() - lastAdvanceAt >= debounceMs) enterRebuffer()
        }
    }

    private fun enterRebuffer() {
        cancelTimers()
        enterBuffering("rebuffer")
    }

    private fun armWatchdog() {
        cancelWatchdog()
        val w = settings().stallWatchdogMs
        if (!(w > 0)) return
        watchdogTimer = clock.setTimer(maxOf(0.0, lastAdvanceAt + w - now())) { onWatchdog() }
    }

    private fun onWatchdog() {
        watchdogTimer = null
        if (st != PlayerStates.PLAYING) return
        val w = settings().stallWatchdogMs
        if (engineWaiting || now() - lastAdvanceAt < w) {
            armWatchdog()
            return
        }
        enterBuffering("rebuffer")
        recovering = true
        recoveryAttempts = 0
        nextRecovery()
    }

    private fun nextRecovery() {
        val s = settings()
        if (recoveryAttempts >= s.stallMaxRecoveries) {
            enterError(makeError(3005, ErrorExtras(message = "no progress after $recoveryAttempts recovery steps").at(pos)))
            return
        }
        recoveryAttempts++
        val ladder = RecoveryStep.entries
        val step = ladder[minOf(recoveryAttempts - 1, ladder.size - 1)]
        lastStep = step
        emit("stall:recovery", jsonObjectOf("step" to JsonPrimitive(step.wire), "attempt" to JsonPrimitive(recoveryAttempts)))
        engine.recover(step, recoveryAttempts)
        watchdogTimer = clock.setTimer(s.stallWatchdogMs) {
            watchdogTimer = null
            if (st == PlayerStates.BUFFERING && recovering) nextRecovery()
        }
    }

    private fun onEnginePaused() {
        if (st == PlayerStates.PLAYING || (st == PlayerStates.BUFFERING && playIntent)) {
            clearIntent(true)
            cancelTimers()
            leaveBuffering()
            setState(PlayerStates.PAUSED)
            emit("pause", jsonObjectOf("reason" to JsonPrimitive("system")))
        }
    }

    private fun onSeeked(p: Double) {
        if (p.isFinite()) pos = p
        if (st != PlayerStates.SEEKING) return
        engineWaiting = false
        lastAdvanceAt = now()
        emit("seeked", jsonObjectOf("position" to jsonNum(pos), "latencyMs" to jsonNum(now() - seekStartAt)))
        pendingSeek?.complete(Unit)
        pendingSeek = null
        if (!playIntent) setState(PlayerStates.PAUSED)
        else if (starting) enterBuffering("startup")
        else enterPlaying()
    }

    private fun onEnded() {
        if (st != PlayerStates.PLAYING && st != PlayerStates.BUFFERING && st != PlayerStates.PAUSED) return
        if (live || starting) return
        if (!(duration.isFinite() && pos >= duration - 0.25)) {
            log?.invoke("engine ended ignored: position before duration - 0.25 s", jsonObjectOf("position" to jsonNum(pos), "duration" to jsonNum(duration)))
            return
        }
        val g = gen
        cancelTimers()
        leaveBuffering()
        playIntent = false
        setState(PlayerStates.ENDED)
        emit("ended")
        onSourceEnd?.invoke("ended", g)
    }

    private fun onEngineError(ev: JsonObject) {
        val code = ev["code"].asNumber()?.toInt() ?: 3003
        val fatal = ev["fatal"].asBoolean() == true
        val extras = ErrorExtras(
            platformCode = ev["platformCode"].asString(),
            message = ev["message"].asString(),
            httpStatus = ev["httpStatus"].asNumber()?.toInt(),
            url = ev["url"].asString(),
        ).at(pos)
        var error = makeError(code, extras)
        if (fatal) {
            if (error.severity != "fatal") error = makeError(code, extras.copy(severity = "fatal"))
            if (isActive()) enterError(error)
            return
        }
        if (error.severity == "fatal") error = makeError(code, extras.copy(severity = "recoverable"))
        emit("warning", error.toJson())
        if (code == 9005) {
            // Autoplay blocked (§S13.3): the start attempt failed, the player waits for a user gesture.
            rejectPlays { error }
            playIntent = false
            if (st == PlayerStates.BUFFERING) {
                cancelTimers()
                leaveBuffering()
                setState(PlayerStates.PAUSED)
                emit("pause", jsonObjectOf("reason" to JsonPrimitive("system")))
            }
        }
    }

    private companion object {
        val EMPTY = JsonObject(emptyMap())
    }
}

/** The session in which an API call was made (§S13.1): an error that rejects the call carries it (null: no session). */
public data class CallSession(public val sessionId: String?)
