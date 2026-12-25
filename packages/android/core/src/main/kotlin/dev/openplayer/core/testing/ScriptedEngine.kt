package dev.openplayer.core.testing

import dev.openplayer.core.engine.AbrConstraints
import dev.openplayer.core.engine.DrmBridge
import dev.openplayer.core.engine.EngineAdapter
import dev.openplayer.core.engine.EngineCapabilities
import dev.openplayer.core.engine.EngineEvent
import dev.openplayer.core.engine.EngineEventEmitter
import dev.openplayer.core.engine.EngineFactory
import dev.openplayer.core.engine.EngineLoadRequest
import dev.openplayer.core.engine.EngineLoadResult
import dev.openplayer.core.engine.EngineServices
import dev.openplayer.core.engine.EngineSnapshot
import dev.openplayer.core.engine.EngineStats
import dev.openplayer.core.engine.EngineTextTrack
import dev.openplayer.core.engine.FilterableEngine
import dev.openplayer.core.engine.LicenseMessage
import dev.openplayer.core.engine.RecoverableEngine
import dev.openplayer.core.engine.RequestFilter
import dev.openplayer.core.engine.SideloadedTextTrack
import dev.openplayer.core.engine.SideloadingEngine
import dev.openplayer.core.engine.SourceInfo
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.platform.PlatformServices
import dev.openplayer.core.state.RecoveryStep
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Scripted engine (§S19.2 harness option `engine: "scripted"`; port of packages/js/core/src/testing/scripted-engine.ts):
 * an [EngineAdapter] that records the commands it receives and emits the normalised events the harness injects with
 * `engine.emit`. Shared by the JVM and Android conformance agents.
 *
 * Rules (conformance/README.md "Scripted engine"):
 *  - [inject] tags an event without a numeric `generation` with the generation the caller passes (the player's
 *    current one, PlayerInternals.generation), so stale events are discarded by the player (§S3 rule 14).
 *  - An injected `drm` event of kind `challenge` whose generation is the engine's current load makes the engine call
 *    DrmBridge.exchange() with the challenge bytes; a failure becomes a fatal `error` event carrying the error's code
 *    (§S6.4).
 *  - load() returns at once: the harness drives manifestloaded/tracks itself. Every other command returns at once and
 *    changes nothing but the snapshot values it sets (rate, volume, muted, position after seek).
 */
public class ScriptedEngine(
    override val id: String = "scripted",
    override val capabilities: EngineCapabilities = EngineCapabilities.NONE,
) : EngineAdapter, RecoverableEngine, FilterableEngine, SideloadingEngine {
    public data class Command(val cmd: String, val args: List<JsonElement>, val generation: Int, val mono: Double)

    public val commands: MutableList<Command> = mutableListOf()
    private val emitter = EngineEventEmitter()
    private var services: EngineServices? = null
    private var bridge: DrmBridge? = null
    private var loaded = false
    private var snap = EngineSnapshot.EMPTY

    private fun record(cmd: String, args: List<JsonElement> = emptyList()) {
        val c = Command(cmd, args, emitter.generation, services?.clock?.now() ?: 0.0)
        commands.add(c)
        services?.log("debug", "scripted engine ← $cmd", JsonObject(linkedMapOf("args" to JsonArray(args), "generation" to JsonPrimitive(c.generation))))
    }

    /** Commands received, as `name(args)` strings (tests). */
    public val log: List<String> get() = commands.map { c -> "${c.cmd}(${c.args.joinToString(",") { it.toString() }})" }

    override suspend fun attach(view: Any?, services: EngineServices) {
        this.services = services
    }

    override suspend fun load(req: EngineLoadRequest): EngineLoadResult {
        emitter.begin(req.generation)
        loaded = true
        snap = EngineSnapshot(position = req.startPosition ?: 0.0, rate = req.playbackRate, volume = req.volume, muted = req.muted)
        record("load", listOf(req.source, req.startPosition?.let { jsonNum(it) } ?: JsonNull, JsonPrimitive(req.generation)))
        return EngineLoadResult(format = req.format, isLive = false, durationSec = null)
    }

    override suspend fun play() {
        record("play")
        snap = snap.copy(paused = false)
    }

    override fun pause() {
        record("pause")
        snap = snap.copy(paused = true)
    }

    override suspend fun seek(t: Double, mode: String) {
        record("seek", listOf(jsonNum(t), JsonPrimitive(mode)))
    }

    override suspend fun recover(step: RecoveryStep, attempt: Int) {
        record("recover", listOf(JsonPrimitive(step.wire), JsonPrimitive(attempt)))
    }

    override fun setPlaybackRate(r: Double) {
        record("setPlaybackRate", listOf(jsonNum(r)))
        snap = snap.copy(rate = r)
    }

    override fun setVolume(v: Double) {
        record("setVolume", listOf(jsonNum(v)))
        snap = snap.copy(volume = v)
    }

    override fun setMuted(m: Boolean) {
        record("setMuted", listOf(JsonPrimitive(m)))
        snap = snap.copy(muted = m)
    }

    override fun selectVideo(id: String) {
        record("selectVideo", listOf(JsonPrimitive(id)))
    }

    override fun selectAudio(id: String) {
        record("selectAudio", listOf(JsonPrimitive(id)))
    }

    override fun selectText(id: String?) {
        record("selectText", listOf(id?.let { JsonPrimitive(it) } ?: JsonNull))
    }

    override fun setAbrConstraints(c: AbrConstraints) {
        record("setAbrConstraints", listOf(c.toJson()))
    }

    override fun setRequestFilter(f: RequestFilter?) {
        record("setRequestFilter")
    }

    override fun setDrmBridge(b: DrmBridge) {
        bridge = b
    }

    override suspend fun addTextTrack(t: SideloadedTextTrack): EngineTextTrack {
        record("addTextTrack", listOf(t.toJson()))
        return EngineTextTrack(id = "sideloaded-${commands.size}", language = t.language, label = t.label, kind = t.kind ?: "subtitles", forced = t.forced, sideloaded = true)
    }

    override fun snapshot(): EngineSnapshot = snap

    override fun stats(): EngineStats = EngineStats.EMPTY

    override suspend fun unload() {
        loaded = false
        record("unload")
    }

    override suspend fun destroy() {
        loaded = false
        record("destroy")
        emitter.clear()
    }

    override fun on(fn: (EngineEvent) -> Unit): () -> Unit = emitter.on(fn)

    /** engine.emit: injects events in order; an event without a numeric generation gets [generation]. */
    public fun inject(events: List<JsonObject>, generation: Int) {
        for (raw in events) {
            val ev = if (raw["generation"].asNumber() == null) EngineEvent(JsonObject(LinkedHashMap(raw).apply { put("generation", JsonPrimitive(generation)) })) else EngineEvent(raw)
            val type = ev.type
            if (type == "timeupdate" || type == "seeked") ev.number("position")?.let { snap = snap.copy(position = it) }
            emitter.emit(ev)
            if (type == "drm" && ev.string("kind") == "challenge" && loaded && ev.generation == emitter.generation.toDouble()) exchange(ev)
        }
    }

    private fun exchange(ev: EngineEvent) {
        val gen = emitter.generation
        val b = bridge ?: return
        val scope = services?.scope ?: return
        val message = try {
            ev.string("challengeBase64")?.let { Encoding.base64Decode(it) } ?: ByteArray(0)
        } catch (_: Exception) {
            ByteArray(0)
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                b.exchange(LicenseMessage(kind = "license", keySystem = ev["keySystem"].asString() ?: "", message = message, sessionId = ev["sessionId"].asString()))
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                // A rejection reaches its handler after the current call stack (the rest of the engine.emit batch).
                yield()
                if (!loaded || gen != emitter.generation) return@launch
                val code = (e as? OpenPlayerException)?.code ?: 4003
                // 9009: the load was superseded (dropped); the error carries the pipeline's code and httpStatus.
                if (code == 9009) return@launch
                emitter.emit(EngineEvent.error(code, fatal = true, message = e.message ?: e.toString(), httpStatus = (e as? OpenPlayerException)?.httpStatus, generation = gen))
            }
        }
    }

    /** Factory registering this instance (the same instance for every load, so the harness can drive it). */
    public fun factory(): EngineFactory {
        val engine = this
        return object : EngineFactory {
            override val id: String get() = engine.id
            override val capabilities: EngineCapabilities get() = engine.capabilities
            override suspend fun canPlay(info: SourceInfo, platform: PlatformServices): Double = 1.0
            override fun create(): EngineAdapter = engine
        }
    }
}
