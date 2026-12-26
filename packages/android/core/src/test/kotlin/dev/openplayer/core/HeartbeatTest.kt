package dev.openplayer.core

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.EventLoop
import dev.openplayer.core.clock.VirtualClock
import dev.openplayer.core.drm.ConcurrencyHeartbeat
import dev.openplayer.core.drm.HeartbeatDeps
import dev.openplayer.core.drm.HeartbeatFacts
import dev.openplayer.core.drm.HeartbeatTarget
import dev.openplayer.core.platform.CapabilityProbe
import dev.openplayer.core.platform.DeviceInfo
import dev.openplayer.core.platform.DeviceService
import dev.openplayer.core.platform.HttpException
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.platform.JdkCrypto
import dev.openplayer.core.platform.LogSink
import dev.openplayer.core.platform.MemoryStorage
import dev.openplayer.core.platform.PlatformServices
import dev.openplayer.core.player.CreateOptions
import dev.openplayer.core.player.PlayerEnvironment
import dev.openplayer.core.player.PlayerHooks
import dev.openplayer.core.player.Source
import dev.openplayer.core.player.createPlayer
import dev.openplayer.core.player.getPlayerInternals
import dev.openplayer.core.testing.HarnessDisplay
import dev.openplayer.core.testing.MockHttp
import dev.openplayer.core.testing.ScriptedEngine
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.JsNumber
import dev.openplayer.core.util.JsonUtil
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The §S6.7 concurrency heartbeat (port of the heartbeat tests of packages/js/core/test/drm.test.ts and drm-player.test.ts). */
class HeartbeatTest {
    private class Rig(loop: EventLoop, answers: List<Any>, private val settings: JsonObject) : HeartbeatDeps {
        val vclock = VirtualClock(0.0)
        val sent = mutableListOf<Triple<Double, JsonObject, Map<String, String>>>()
        val out = mutableListOf<String>()
        private val queue = answers.toMutableList()
        override val clock: Clock get() = vclock
        override val scope: CoroutineScope = CoroutineScope(loop + SupervisorJob())
        override fun settings(): JsonObject = settings
        override fun facts(): HeartbeatFacts = HeartbeatFacts(sessionId = "s", deviceId = "d", userId = null, contentId = "c", state = "playing", positionSec = 1.0, ts = "t")
        override suspend fun build(urlTemplate: String): HeartbeatTarget = HeartbeatTarget(urlTemplate, "Bearer T")
        override suspend fun send(url: String, headers: Map<String, String>, body: ByteArray, timeoutMs: Double): HttpResponse {
            sent.add(Triple(vclock.now(), JsonUtil.parse(body.toString(Charsets.UTF_8)) as JsonObject, headers))
            val a = if (queue.isEmpty()) Pair(200, jo("{'allow': true, 'ttlSec': 1000}")) else queue.removeAt(0)
            if (a == "network") throw HttpException("network", "offline")
            @Suppress("UNCHECKED_CAST")
            val (status, doc) = a as Pair<Int, JsonObject?>
            return HttpResponse(status, url, emptyMap(), Encoding.utf8((doc ?: JsonObject(emptyMap())).toString()))
        }
        override fun onToken(token: String) {
            out.add("token:$token")
        }
        override fun onDenied(action: String, message: String?) {
            out.add("denied:$action:$message")
        }
        override fun onLost(sinceFirstFailureMs: Double) {
            out.add("lost:${JsNumber.toString(sinceFirstFailureMs)}")
        }
        override fun log(level: String, message: String) = Unit
    }

    private fun onLoop(block: suspend CoroutineScope.(EventLoop) -> Unit) {
        val loop = EventLoop("heartbeat-test")
        runBlocking(loop) { block(loop) }
    }

    @Test
    fun `sends at start, then after min(intervalSec, ttlSec), keeping tokens`() = onLoop { loop ->
        val t = Rig(loop, listOf(Pair(200, jo("{'allow': true, 'ttlSec': 30, 'fingerprintToken': 'wm'}"))), jo("{'heartbeatUrl': 'https://hb', 'intervalSec': 60}"))
        val hb = ConcurrencyHeartbeat(t)
        hb.start()
        t.vclock.advanceAsync(0.0) { loop.settle() }
        assertEquals(1, t.sent.size)
        assertEquals(jo("{'session_id': 's', 'device_id': 'd', 'user_id': null, 'content_id': 'c', 'state': 'playing', 'position_s': 1, 'ts': 't'}"), t.sent[0].second)
        assertEquals("Bearer T", t.sent[0].third["Authorization"])
        assertEquals("application/json", t.sent[0].third["Content-Type"])
        assertEquals(listOf("token:wm"), t.out)
        t.vclock.advanceAsync(29999.0) { loop.settle() }
        assertEquals(1, t.sent.size)
        t.vclock.advanceAsync(1.0) { loop.settle() }
        assertEquals(2, t.sent.size)
        hb.stop()
    }

    @Test
    fun `allow false applies onDenied, and log keeps the schedule`() = onLoop { loop ->
        val t = Rig(loop, listOf(Pair(200, jo("{'allow': false, 'ttlSec': 10, 'message': 'too many'}"))), jo("{'heartbeatUrl': 'https://hb', 'intervalSec': 60, 'onDenied': 'pause'}"))
        val hb = ConcurrencyHeartbeat(t)
        hb.start()
        t.vclock.advanceAsync(0.0) { loop.settle() }
        assertEquals(listOf("denied:pause:too many"), t.out)
        assertFalse(hb.active)
        val l = Rig(loop, listOf(Pair(200, jo("{'allow': false, 'ttlSec': 10}"))), jo("{'heartbeatUrl': 'https://hb', 'intervalSec': 60, 'onDenied': 'log'}"))
        val lhb = ConcurrencyHeartbeat(l)
        lhb.start()
        l.vclock.advanceAsync(10000.0) { loop.settle() }
        assertEquals(listOf("denied:log:null"), l.out)
        assertEquals(2, l.sent.size)
        assertTrue(lhb.active)
        lhb.stop()
    }

    @Test
    fun `failures continue at intervalSec and expire after offlineGraceSec from the first failure`() = onLoop { loop ->
        val t = Rig(loop, listOf("network", Pair(500, null), "network", "network"), jo("{'heartbeatUrl': 'https://hb', 'intervalSec': 20, 'offlineGraceSec': 50}"))
        val hb = ConcurrencyHeartbeat(t)
        hb.start()
        t.vclock.advanceAsync(0.0) { loop.settle() }
        t.vclock.advanceAsync(20000.0) { loop.settle() }
        t.vclock.advanceAsync(20000.0) { loop.settle() }
        assertEquals(emptyList<String>(), t.out)
        t.vclock.advanceAsync(10000.0) { loop.settle() }
        assertEquals(listOf(0.0, 20000.0, 40000.0, 50000.0), t.sent.map { it.first })
        assertEquals(listOf("lost:50000"), t.out)
        assertFalse(hb.active)
    }

    @Test
    fun `an answer that does not parse is a failure and a success ends the run of failures`() = onLoop { loop ->
        val t = Rig(loop, listOf(Pair(200, jo("{'allowed': true}")), Pair(200, jo("{'allow': true, 'ttlSec': 0.5}")), "network", "network", "network"), jo("{'heartbeatUrl': 'https://hb', 'intervalSec': 20, 'offlineGraceSec': 30}"))
        val hb = ConcurrencyHeartbeat(t)
        hb.start()
        t.vclock.advanceAsync(0.0) { loop.settle() }
        // ttlSec below 1 counts as absent: the next heartbeat follows intervalSec.
        t.vclock.advanceAsync(40000.0) { loop.settle() }
        assertEquals(listOf(0.0, 20000.0, 40000.0), t.sent.map { it.first })
        // The run of failures restarted at 40 s: the grace ends at 70 s, not 30 s.
        t.vclock.advanceAsync(20000.0) { loop.settle() }
        assertEquals(emptyList<String>(), t.out)
        t.vclock.advanceAsync(10000.0) { loop.settle() }
        assertEquals(listOf("lost:30000"), t.out)
    }

    // ------------------------------------------------------------------ through the player (§S6.7, §S10.3)

    private fun services(loop: EventLoop, clock: VirtualClock, http: MockHttp): PlatformServices = PlatformServices(
        http = http,
        storage = MemoryStorage(),
        crypto = JdkCrypto(),
        clock = clock,
        device = object : DeviceService {
            override fun info() = DeviceInfo(platform = "android", family = "android", formFactor = "mobile", deviceClass = "mid", os = "jvm")
            override suspend fun deviceId() = "test-device"
        },
        capabilities = CapabilityProbe.NONE,
        log = LogSink.NONE,
        loop = loop,
        display = HarnessDisplay(),
    )

    @Test
    fun `the player starts the heartbeat at playing and applies onDenied stop-with-message (fatal 4020, concurrency_denied)`() = onLoop { loop ->
        val hbUrl = "https://hb.example.com/v1/heartbeat"
        val clock = VirtualClock(0.0)
        val http = MockHttp()
        http.setClock(clock)
        http.addRoutes(
            listOf(
                jo("{'match': {'url': '$hbUrl'}, 'respond': {'json': {'allow': true, 'ttlSec': 30}}, 'times': 1}"),
                jo("{'match': {'url': '$hbUrl'}, 'respond': {'json': {'allow': false, 'ttlSec': 30, 'message': 'limit'}}}"),
            ),
        )
        val events = mutableListOf<Pair<String, JsonObject>>()
        val analytics = mutableListOf<JsonObject>()
        val engine = ScriptedEngine()
        val player = createPlayer(
            CreateOptions(
                config = jo(
                    "{'version': 1, 'playback': {'autoplay': true, 'autoRetry': {'maxAttempts': 0}}, 'streaming': {'stallWatchdogMs': 1000000}," +
                        " 'drm': {'concurrency': {'heartbeatUrl': '$hbUrl', 'intervalSec': 60}}}",
                ),
                host = jo("{'userId': 'u1', 'subscriberId': 'S1'}"),
            ),
            services(loop, clock, http),
            listOf(engine.factory()),
            PlayerEnvironment(hooks = PlayerHooks(onEvent = { t, d -> events.add(t to d) }, onAnalytics = { _, _, e -> analytics.add(e) }, deviceId = "device-0001")),
        )
        val internals = getPlayerInternals(player)!!
        async(start = CoroutineStart.UNDISPATCHED) { runCatching { player.load(Source(url = "https://media.example.com/bbb.mpd", contentId = "bbb")) } }
        internals.flush()
        engine.inject(listOf(jo("{'type': 'manifestloaded', 'durationSec': 30}"), JsonObject(mapOf("type" to JsonPrimitive("tracks"), "video" to JsonArray(emptyList())))), internals.generation)
        internals.flush()
        engine.inject(listOf(jo("{'type': 'firstframe'}"), jo("{'type': 'playing'}"), jo("{'type': 'timeupdate', 'position': 1}")), internals.generation)
        clock.advanceAsync(0.0) { internals.flush() }
        val hb = { http.captured.filter { it.url == hbUrl } }
        assertEquals(1, hb().size)
        val body = JsonUtil.parse(hb()[0].body!!) as JsonObject
        assertEquals("device-0001", body["device_id"].asString())
        assertEquals("bbb", body["content_id"].asString())
        assertEquals("playing", body["state"].asString())
        assertEquals(1.0, body["position_s"].asNumber())
        assertTrue(Regex("^[0-9a-f]{64}$").matches(body["user_id"].asString()!!))
        assertEquals("application/json", hb()[0].headers["Content-Type"])
        assertFalse("Authorization" in hb()[0].headers)
        clock.advanceAsync(30000.0) { internals.flush() }
        assertEquals(2, hb().size)
        assertEquals(listOf(4020.0), events.filter { it.first == "error" || it.first == "warning" }.map { it.second["code"].asNumber() })
        assertEquals("fatal", events.first { it.first == "error" }.second["severity"].asString())
        assertEquals("error", player.state)
        val denied = analytics.single { it["event"].asString() == "concurrency_denied" }["data"] as JsonObject
        assertEquals("stop-with-message", denied["action"].asString())
        assertTrue(Regex("^[0-9a-f]{64}$").matches(denied["subscriber_id_hash"].asString()!!))
        // Stopped with the fatal error: no further heartbeat.
        clock.advanceAsync(120000.0) { internals.flush() }
        assertEquals(2, hb().size)
        // drm:error carries the error object before the error event it leads to.
        assertEquals(listOf(4020.0), events.filter { it.first == "drm:error" }.map { it.second["code"].asNumber() })
        assertTrue(events.indexOfFirst { it.first == "drm:error" } < events.indexOfFirst { it.first == "error" })
        player.destroy()
    }
}
