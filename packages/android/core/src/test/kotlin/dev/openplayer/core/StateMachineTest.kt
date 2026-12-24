package dev.openplayer.core

import dev.openplayer.core.clock.VirtualClock
import dev.openplayer.core.errors.ErrorCatalogue
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.errors.errorFactory
import dev.openplayer.core.state.EngineControl
import dev.openplayer.core.state.PlaybackStateMachine
import dev.openplayer.core.state.RecoveryStep
import dev.openplayer.core.state.StateMachineSettings
import dev.openplayer.core.util.JsNumber
import dev.openplayer.core.util.jsonEquals
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertDoesNotThrow
import org.junit.jupiter.api.assertThrows

/** Playback state machine (§S3): mirrors packages/js/core/test/state-machine.test.ts. */
@OptIn(ExperimentalCoroutinesApi::class)
class StateMachineTest {
    private class Setup(over: (StateMachineSettings) -> StateMachineSettings = { it }) {
        val clock = VirtualClock(1797588000000.0)
        val events = mutableListOf<Pair<String, JsonObject>>()
        val engine = mutableListOf<String>()
        val settings = over(StateMachineSettings(autoplay = false, stallWatchdogMs = 2000.0, stallMaxRecoveries = 3, startPosition = null))
        val factory = errorFactory(ErrorCatalogue())
        val sm = PlaybackStateMachine(
            clock = clock,
            engine = object : EngineControl {
                override fun load(source: JsonObject, startPosition: Double?, generation: Int) { engine.add("load($generation,${startPosition?.let { JsNumber.toString(it) }})") }
                override fun play() { engine.add("play") }
                override fun pause() { engine.add("pause") }
                override fun seek(position: Double, mode: String) { engine.add("seek(${JsNumber.toString(position)})") }
                override fun recover(step: RecoveryStep, attempt: Int) { engine.add("recover(${step.wire},$attempt)") }
                override fun unload() { engine.add("unload") }
            },
            emitFn = { type, data -> events.add(type to data) },
            settingsFn = { settings },
            makeError = { code, extras -> factory.make(code, extras) },
        )

        fun emit(type: String, data: String = "{}", generation: Int = sm.generation): Boolean {
            val m = LinkedHashMap(jo(data))
            m["type"] = JsonPrimitive(type)
            m["generation"] = JsonPrimitive(generation)
            return sm.handleEngineEvent(JsonObject(m))
        }

        fun ready() {
            emit("manifestloaded", "{'durationSec': 600, 'isLive': false}")
            emit("tracks", "{'video': [{'id': 'v1', 'width': 1920, 'height': 1080}], 'audio': [], 'text': []}")
        }

        fun types() = events.map { it.first }
        fun states() = events.filter { it.first == "statechange" }.map { (it.second["to"] as JsonPrimitive).content }
        fun data(type: String) = events.first { it.first == type }.second
    }

    /** "resolved", the rejection code, or "pending". */
    private fun code(d: Deferred<Unit>): Any = when {
        !d.isCompleted -> "pending"
        d.getCompletionExceptionOrNull() == null -> "resolved"
        else -> (d.getCompletionExceptionOrNull() as OpenPlayerException).code
    }

    private val src = jo("{'url': 'https://x/a.mpd'}")

    @Test
    fun `autoplay off - load resolves at ready and the player stays in ready`() {
        val t = Setup()
        val load = t.sm.load(src)
        assertEquals("loading", t.sm.state)
        t.ready()
        assertEquals("resolved", code(load))
        assertEquals("ready", t.sm.state)
        assertEquals(listOf("statechange", "loadstart", "statechange", "loaded"), t.types())
        assertEquals(listOf("load(1,null)"), t.engine)
    }

    @Test
    fun `autoplay on - intent at load, buffering(startup) at ready, playing at first frame`() {
        val t = Setup { it.copy(autoplay = true) }
        t.sm.load(src)
        assertTrue(jsonEquals(jo("{'state': 'loading', 'context': 'content', 'isStarting': true, 'position': 0, 'generation': 1}"), t.sm.snapshot().toJson()))
        t.clock.advance(300.0)
        t.ready()
        assertEquals("buffering", t.sm.state)
        t.clock.advance(200.0)
        t.emit("firstframe")
        assertEquals("playing", t.sm.state)
        assertEquals(listOf("statechange", "loadstart", "play", "statechange", "loaded", "statechange", "buffering", "firstframe", "bufferingend", "statechange", "playing"), t.types())
        assertTrue(jsonEquals(jo("{'startupMs': 500}"), t.data("firstframe")))
        assertTrue(jsonEquals(jo("{'cause': 'startup'}"), t.data("buffering")))
    }

    @Test
    fun `calls in idle reject with 9010 (play, seek) and unload resolves`() {
        val t = Setup()
        assertEquals(9010, code(t.sm.play()))
        assertEquals(9010, code(t.sm.seek(10.0)))
        assertEquals("resolved", code(t.sm.unload()))
        assertDoesNotThrow { t.sm.pause() }
        assertEquals(emptyList<String>(), t.types())
    }

    @Test
    fun `replacing the source rejects the pending load with 9009 and increments the generation`() {
        val t = Setup()
        val first = t.sm.load(src)
        val second = t.sm.load(jo("{'url': 'b'}"))
        assertEquals(9009, code(first))
        assertEquals(2, t.sm.generation)
        assertEquals(listOf("loading", "stopped", "loading"), t.states())
        t.ready()
        assertEquals("resolved", code(second))
    }

    @Test
    fun `late events of an old generation are discarded`() {
        val t = Setup()
        t.sm.load(src)
        t.sm.load(jo("{'url': 'b'}"))
        assertFalse(t.emit("manifestloaded", "{'durationSec': 10}", 1))
        assertFalse(t.emit("tracks", "{}", 1))
        assertEquals("loading", t.sm.state)
        t.ready()
        assertEquals("ready", t.sm.state)
    }

    @Test
    fun `unload rejects pending promises with 9009 and discards later events, destroy twice resolves`() {
        val t = Setup()
        val load = t.sm.load(src)
        val play = t.sm.play()
        t.sm.unload()
        assertEquals(9009, code(load))
        assertEquals(9009, code(play))
        assertEquals("stopped", t.sm.state)
        assertFalse(t.emit("manifestloaded"))
        t.sm.destroy()
        t.sm.destroy()
        assertEquals("destroyed", t.sm.state)
        assertEquals(9010, code(t.sm.load(src)))
        assertEquals(9010, assertThrows<OpenPlayerException> { t.sm.pause() }.code)
    }

    private fun playing(over: (StateMachineSettings) -> StateMachineSettings = { it }): Setup {
        val t = Setup(over)
        t.sm.load(src)
        t.ready()
        val play = t.sm.play()
        t.emit("firstframe")
        assertEquals("resolved", code(play))
        t.events.clear()
        return t
    }

    @Test
    fun `waiting during startup is startup, not rebuffering`() {
        val t = Setup()
        t.sm.load(src)
        t.ready()
        t.sm.play()
        t.emit("waiting")
        t.clock.advance(1000.0)
        assertEquals("buffering", t.sm.state)
        assertEquals(listOf("startup"), t.events.filter { it.first == "buffering" }.map { (it.second["cause"] as JsonPrimitive).content })
    }

    @Test
    fun `debounce - buffering only after waiting with no advance for 200 ms`() {
        val t = playing()
        t.emit("timeupdate", "{'position': 1}")
        t.clock.advance(50.0)
        t.emit("waiting")
        t.clock.advance(149.0)
        assertEquals("playing", t.sm.state)
        t.clock.advance(1.0)
        assertEquals("buffering", t.sm.state)
        assertTrue(jsonEquals(jo("{'cause': 'rebuffer'}"), t.data("buffering")))
        t.clock.advance(300.0)
        t.emit("timeupdate", "{'position': 1.25}")
        assertEquals("playing", t.sm.state)
        assertTrue(jsonEquals(jo("{'durationMs': 300, 'cause': 'rebuffer'}"), t.data("bufferingend")))
    }

    @Test
    fun `a position advance before 200 ms cancels the debounce`() {
        val t = playing()
        t.emit("waiting")
        t.clock.advance(100.0)
        t.emit("timeupdate", "{'position': 0.5}")
        t.clock.advance(500.0)
        assertEquals("playing", t.sm.state)
    }

    @Test
    fun `stall watchdog - buffering at 2000 ms, recovery ladder, recovered on progress`() {
        val t = playing()
        t.clock.advance(1999.0)
        assertEquals("playing", t.sm.state)
        t.clock.advance(1.0)
        assertEquals("buffering", t.sm.state)
        assertEquals("recover(gap-jump,1)", t.engine.last())
        t.clock.advance(2000.0)
        assertEquals("recover(nudge,2)", t.engine.last())
        t.emit("timeupdate", "{'position': 0.1}")
        assertEquals("playing", t.sm.state)
        assertEquals(listOf("statechange", "buffering", "stall:recovery", "stall:recovery", "timeupdate", "stall:recovered", "bufferingend", "statechange", "playing"), t.types())
        assertTrue(jsonEquals(jo("{'step': 'nudge', 'attempts': 2}"), t.data("stall:recovered")))
    }

    @Test
    fun `stall watchdog - fatal 3005 after stallMaxRecoveries`() {
        val t = playing()
        t.clock.advance(7999.0)
        assertEquals("buffering", t.sm.state)
        t.clock.advance(1.0)
        assertEquals("error", t.sm.state)
        assertEquals(listOf("recover(gap-jump,1)", "recover(nudge,2)", "recover(reload-segment,3)"), t.engine.filter { it.startsWith("recover") })
        val e = t.data("error")
        assertEquals(listOf("3005", "STALL_UNRECOVERABLE", "fatal"), listOf(e["code"].toString(), (e["name"] as JsonPrimitive).content, (e["severity"] as JsonPrimitive).content))
    }

    @Test
    fun `pause while buffering goes to paused, play with no data returns to buffering`() {
        val t = playing()
        t.emit("waiting")
        t.clock.advance(200.0)
        assertEquals("buffering", t.sm.state)
        t.clock.advance(100.0)
        t.sm.pause()
        assertEquals("paused", t.sm.state)
        assertTrue(jsonEquals(jo("{'durationMs': 100, 'cause': 'rebuffer'}"), t.data("bufferingend")))
        t.clock.advance(5000.0)
        assertEquals("paused", t.sm.state)
        t.sm.play()
        assertEquals("buffering", t.sm.state)
        t.emit("timeupdate", "{'position': 0.25}")
        assertEquals("playing", t.sm.state)
    }

    @Test
    fun `seek while paused ends in paused with latency`() {
        val t = Setup()
        t.sm.load(src)
        t.ready()
        t.sm.play()
        t.emit("firstframe")
        t.sm.pause()
        val s = t.sm.seek(120.0)
        assertEquals("seeking", t.sm.state)
        t.clock.advance(80.0)
        t.emit("seeked", "{'position': 120}")
        assertEquals("resolved", code(s))
        assertEquals("paused", t.sm.state)
        assertTrue(jsonEquals(jo("{'position': 120, 'latencyMs': 80}"), t.data("seeked")))
        assertTrue(jsonEquals(jo("{'from': 0, 'to': 120, 'method': 'api'}"), t.data("seeking")))
    }

    @Test
    fun `a superseded seek rejects with 9009, seek before ready only records the start position`() {
        val t = Setup()
        t.sm.load(src)
        assertEquals("resolved", code(t.sm.seek(30.0)))
        t.ready()
        t.sm.play()
        assertEquals(listOf("load(1,null)", "seek(30)", "play"), t.engine)
        t.emit("firstframe")
        val a = t.sm.seek(100.0)
        val b = t.sm.seek(200.0)
        assertEquals(9009, code(a))
        t.emit("seeked", "{'position': 200}")
        assertEquals("resolved", code(b))
        assertEquals("playing", t.sm.state)
        assertEquals(3, t.events.count { it.first == "seeking" || it.first == "seeked" })
    }

    @Test
    fun `ended only for VOD at position gte duration - 0,25 s, play in ended restarts from 0`() {
        val t = Setup()
        t.sm.load(src)
        t.ready()
        t.sm.play()
        t.emit("firstframe")
        t.emit("timeupdate", "{'position': 599.5}")
        t.emit("ended")
        assertEquals("playing", t.sm.state)
        t.emit("timeupdate", "{'position': 599.75}")
        t.emit("ended")
        assertEquals("ended", t.sm.state)
        t.sm.play()
        assertEquals("buffering", t.sm.state)
        assertEquals(listOf("seek(0)", "play"), t.engine.takeLast(2))
        t.emit("timeupdate", "{'position': 0.25}")
        assertEquals("playing", t.sm.state)
    }

    @Test
    fun `a fatal engine error rejects pending promises with that error, load from error works`() {
        val t = Setup()
        val load = t.sm.load(src)
        t.emit("error", "{'code': 2009, 'platformCode': 'media3:2004', 'fatal': true}")
        assertEquals(2009, code(load))
        assertEquals("error", t.sm.state)
        assertEquals(9010, code(t.sm.play()))
        val again = t.sm.load(src)
        assertEquals("loading", t.sm.state)
        t.ready()
        assertEquals("resolved", code(again))
    }

    @Test
    fun `recoverable engine errors never change state`() {
        val t = Setup()
        t.sm.load(src)
        t.emit("error", "{'code': 1002, 'fatal': false}")
        assertEquals("loading", t.sm.state)
        val last = t.events.last()
        assertEquals("warning", last.first)
        assertEquals(listOf("1002", "recoverable"), listOf(last.second["code"].toString(), (last.second["severity"] as JsonPrimitive).content))
    }
}
