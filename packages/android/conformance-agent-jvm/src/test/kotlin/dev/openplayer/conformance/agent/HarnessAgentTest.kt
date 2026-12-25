package dev.openplayer.conformance.agent

import dev.openplayer.conformance.harness.AgentResources
import dev.openplayer.conformance.harness.FileTree
import dev.openplayer.conformance.harness.HarnessAgent
import dev.openplayer.conformance.harness.Rpc
import dev.openplayer.core.clock.EventLoop
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

/**
 * The harness protocol in process (§S19.2): requests go straight to [HarnessAgent.handle] on its event loop, so the
 * frame order (notifications before the response that caused them) and the error codes are checked without the
 * Node runner. The full vector suite runs through conformance/scripts/e2e-jvm.mjs.
 */
class HarnessAgentTest {
    private val repoRoot: File = System.getProperty("openplayer.repoRoot")?.let { File(it) }
        ?: generateSequence(File(".").absoluteFile) { it.parentFile }.first { File(it, "schemas").isDirectory && File(it, "conformance").isDirectory }
    private val resources = AgentResources.load(FileTree(File(repoRoot, "schemas")))

    private class Session(val agent: HarnessAgent, val out: MutableList<JsonObject>) {
        private var nextId = 0

        /** Sends a request and returns (frames sent while handling it, the response). */
        suspend fun rpc(method: String, params: String = "{}"): Pair<List<JsonObject>, JsonObject> {
            val id = ++nextId
            val start = out.size
            agent.handle("""{"jsonrpc":"2.0","id":$id,"method":"$method","params":${params.replace('\'', '"')}}""")
            val frames = out.subList(start, out.size).toList()
            val response = frames.last { it["id"]?.jsonPrimitive?.content == id.toString() }
            return frames.filter { it !== response } to response
        }

        suspend fun result(method: String, params: String = "{}"): JsonObject = rpc(method, params).second["result"]!!.jsonObject

        suspend fun errorCode(method: String, params: String = "{}"): Int = rpc(method, params).second["error"]!!.jsonObject["code"]!!.jsonPrimitive.content.toInt()
    }

    private fun session(block: suspend Session.() -> Unit) {
        val loop = EventLoop("agent-test")
        val out = mutableListOf<JsonObject>()
        val agent = HarnessAgent(resources, { synchronized(out) { out.add(it) } }, loop, JvmPlatform())
        runBlocking(loop) { Session(agent, out).block() }
    }

    private fun JsonObject.str(key: String): String = this[key]!!.jsonPrimitive.content
    private fun events(frames: List<JsonObject>): List<String> = frames.filter { it["method"]?.jsonPrimitive?.content == "event" }.map { it["params"]!!.jsonObject.str("type") }

    @Test
    fun `hello identifies a reference agent for platform android`() = session {
        val hello = result("agent.hello")
        assertEquals(listOf("reference", "dev.openplayer:conformance-agent-jvm", "android", "android", "mobile"), listOf("kind", "package", "platform", "family", "formFactor").map { hello.str(it) })
        val caps = hello["capabilities"]!!.jsonArray.map { it.jsonPrimitive.content }
        assertTrue(caps.containsAll(listOf("scriptedEngine", "virtualClock", "seededRandom", "errorMapping:media3", "errorMapping:harmony")))
    }

    @Test
    fun `protocol error codes`() = session {
        assertEquals(Rpc.METHOD_NOT_FOUND, errorCode("screenshot"))
        assertEquals(Rpc.NO_PLAYER, errorCode("player.call", "{'method': 'play', 'args': []}"))
        assertEquals(Rpc.INVALID_PARAMS, errorCode("player.create", "{'config': 3}"))
        result("player.create", "{'config': {'version': 1}, 'harness': {'clock': 'virtual', 'now': '2026-12-18T10:00:00.000Z'}}")
        assertEquals(Rpc.PLAYER_EXISTS, errorCode("player.create", "{'config': {'version': 1}}"))
        assertEquals(Rpc.UNKNOWN_API_METHOD, errorCode("player.call", "{'method': 'fly', 'args': []}"))
        assertEquals(Rpc.NOT_SUPPORTED, errorCode("player.call", "{'method': 'ui.show', 'args': []}"))
        assertEquals(Rpc.NOT_SUPPORTED, errorCode("player.call", "{'method': 'on', 'args': ['playing']}"))
        assertEquals(Rpc.PLAYER_ERROR, errorCode("player.call", "{'method': 'commands.status', 'args': []}"))
        assertEquals(Rpc.PLAYER_ERROR, errorCode("player.call", "{'method': 'play', 'args': []}"))
        assertEquals(Rpc.CAPABILITY_MISSING, errorCode("errors.map", "{'source': 'nope', 'platformCode': 'x:1'}"))
    }

    @Test
    fun `autoplay-on - notifications precede the response that caused them`() = session {
        result("reset")
        result("events.subscribe", "{'types': ['*']}")
        val config = "{'version': 1, 'playback': {'autoplay': true}}"
        result("player.create", "{'config': $config, 'harness': {'clock': 'virtual', 'now': '2026-12-18T10:00:00.000Z', 'engine': 'scripted', 'deviceId': 'conformance-device-0001'}}")
        val (loadFrames, load) = rpc("player.call", "{'method': 'load', 'args': [{'url': 'https://media.example.com/vod/bbb/manifest.mpd', 'type': 'dash', 'contentId': 'bbb'}], 'await': false, 'callId': 'load1'}")
        assertEquals("pending", load["result"]!!.jsonObject.str("status"))
        assertEquals(listOf("statechange", "loadstart", "play"), events(loadFrames))
        result("clock.advance", "{'ms': 120}")
        val (emitFrames, emit) = rpc("engine.emit", "{'events': [{'type': 'manifestloaded', 'durationSec': 596.48}, {'type': 'tracks', 'video': [], 'audio': [], 'text': []}]}")
        assertEquals("2", emit["result"]!!.jsonObject["accepted"].toString())
        assertEquals(listOf("statechange", "loaded", "statechange", "buffering", "tracks"), events(emitFrames))
        val settled = emitFrames.single { it["method"]?.jsonPrimitive?.content == "call.settled" }["params"]!!.jsonObject
        assertEquals(listOf("load1", "fulfilled"), listOf(settled.str("callId"), settled.str("status")))
        result("clock.advance", "{'ms': 180}")
        val (ffFrames, _) = rpc("engine.emit", "{'events': [{'type': 'firstframe'}]}")
        assertEquals(listOf("firstframe", "bufferingend", "statechange", "playing"), events(ffFrames))
        val firstframe = ffFrames.first { it["method"]?.jsonPrimitive?.content == "event" }["params"]!!.jsonObject["data"]!!.jsonObject
        assertEquals("300", firstframe["startupMs"].toString())
        val state = result("capture.state")
        assertEquals(listOf("playing", "false"), listOf(state.str("state"), state.str("isStarting")))
    }

    @Test
    fun `errors map evaluates the shared table`() = session {
        val r = result("errors.map", "{'source': 'media3', 'platformCode': 'media3:2004', 'httpStatus': 404, 'context': {'requestType': 'manifest'}}")
        assertEquals(listOf("common", "manifest-not-found"), listOf(r.str("via"), r.str("rule")))
        assertEquals(listOf("2009", "fatal"), listOf(r["error"]!!.jsonObject["code"].toString(), r["error"]!!.jsonObject.str("severity")))
    }

    @Test
    fun `seeded random overlay lands where the S1 generator says (overlay-layout-random-seed42-001)`() = session {
        result("events.subscribe", "{'types': ['*']}")
        val config = "{'version': 1, 'overlays': {'defaults': {'font': {'size': '3.2%'}, 'background': {'padding': '0.4%'}, 'safeArea': 'graphics'}}}"
        result("player.create", "{'config': $config, 'harness': {'seed': 42, 'clock': 'virtual', 'now': '2026-12-18T10:00:00.000Z', 'fixedTextMetrics': true, 'view': {'width': 1920, 'height': 1080}}}")
        result("player.call", "{'method': 'overlays.show', 'args': [{'id': 'osd-random', 'kind': 'osd', 'timing': {'start': 'now', 'durationMs': 60000}, 'content': {'text': 'RANDOM-SEED1'}, 'layout': {'anchor': 'video', 'safeArea': 'graphics', 'mode': 'random'}}]}")
        val (frames, _) = rpc("clock.advance", "{'ms': 0}")
        assertEquals(listOf("overlay:shown"), events(frames))
        val rect = (result("overlay.rects")["rects"] as JsonArray).single().jsonObject
        fun num(k: String) = rect[k]!!.jsonPrimitive.content.toDouble()
        assertTrue(Math.abs(num("x") - 0.555966) < 1e-6 && Math.abs(num("y") - 0.158305) < 1e-6, rect.toString())
        assertTrue(Math.abs(num("w") - 0.1341) < 1e-9 && Math.abs(num("h") - 0.0464) < 1e-9, rect.toString())
    }
}
