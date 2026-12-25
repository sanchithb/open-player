package dev.openplayer.core

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.EventLoop
import dev.openplayer.core.clock.VirtualClock
import dev.openplayer.core.drm.DrmFormats
import dev.openplayer.core.drm.DrmRequestFilter
import dev.openplayer.core.drm.DrmResponseFilter
import dev.openplayer.core.drm.ExpandOptions
import dev.openplayer.core.drm.Expanded
import dev.openplayer.core.drm.KeySystems
import dev.openplayer.core.drm.LicenseFormatException
import dev.openplayer.core.drm.LicensePipeline
import dev.openplayer.core.drm.PipelineCall
import dev.openplayer.core.drm.PipelineDeps
import dev.openplayer.core.drm.PipelineFailure
import dev.openplayer.core.engine.ContentProtectionSignal
import dev.openplayer.core.platform.HttpException
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.util.Encoding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

/** The Kotlin mirror of the WEB-2 license pipeline (packages/js/core/test/drm.test.ts, drm-player.test.ts). */
class DrmTest {
    @Test
    fun `formats - Retry-After, templates, unwrapping, ClearKey`() {
        assertEquals(2000.0, DrmFormats.retryAfterMs(mapOf("retry-after" to "2"), 0.0))
        assertEquals(30000.0, DrmFormats.retryAfterMs(mapOf("Retry-After" to "120"), 0.0))
        assertNull(DrmFormats.retryAfterMs(mapOf("retry-after" to "soon"), 0.0))
        val t = jo("{'spc':'\${challenge.base64}','meta':{'id':'\${content.id}','n':3,'list':['a',null]}}")
        assertEquals(listOf("\${challenge.base64}", "\${content.id}", "a"), DrmFormats.templateStrings(t))
        assertEquals(jo("{'spc':'S','meta':{'id':'X','n':3,'list':['A',null]}}"), DrmFormats.fillTemplate(t, listOf("S", "X", "A")))
        val body = Encoding.utf8("{\"data\":{\"license\":\"${Encoding.base64(Encoding.utf8("LIC"))}\"},\"op\":{\"policy\":{\"maxHeight\":720},\"fingerprintToken\":\"wm\"}}")
        val u = DrmFormats.unwrapLicense(body, jo("{'format':'json','path':'data.license','encoding':'base64'}"))
        assertEquals("LIC", u.license.toString(Charsets.UTF_8))
        assertEquals(720.0, u.policyMaxHeight)
        assertEquals("wm", u.fingerprintToken)
        assertEquals("0aff", Encoding.hex(DrmFormats.unwrapLicense(Encoding.utf8("{\"l\":\"0aff\"}"), jo("{'format':'json','path':'l','encoding':'hex'}")).license))
        assertThrows<LicenseFormatException> { DrmFormats.unwrapLicense(Encoding.utf8("{\"x\":1}"), jo("{'format':'json','path':'l'}")) }
        val kid = Encoding.base64url(Encoding.fromHex("6f70656e706c617965722d6b69643031"))
        val key = Encoding.base64url(Encoding.fromHex("6f70656e706c617965722d6b65793031"))
        assertEquals(Pair(listOf(kid), "temporary"), DrmFormats.clearKeyRequestKids(Encoding.utf8("{\"kids\":[\"$kid\"],\"type\":\"temporary\"}")))
        val (lic, found) = DrmFormats.clearKeyLicense(listOf(kid, "AAAAAAAAAAAAAAAAAAAAAA"), mapOf(kid to key))
        assertEquals(1, found)
        assertEquals("{\"keys\":[{\"kty\":\"oct\",\"kid\":\"$kid\",\"k\":\"$key\"}],\"type\":\"temporary\"}", lic.toString(Charsets.UTF_8))
        assertEquals("00112233445566778899aabbccddeeff", DrmFormats.kidHex("00112233-4455-6677-8899-AABBCCDDEEFF"))
        assertEquals("lic.example.com:8443", DrmFormats.urlHost("https://u@lic.example.com:8443/x"))
    }

    @Test
    fun `key systems - the §S6-3 order and security levels`() {
        val drm = jo("{'preferred':{'default':['clearkey'],'chrome':['playready','widevine']},'keySystems':{'widevine':{},'playready':{},'clearkey':{},'hls-aes-128':{}}}")
        val chain = listOf("mid", "web-chrome", "chrome", "web", "desktop", "default")
        val ck = ContentProtectionSignal(systemId = "e2719d58-a985-b3c9-781a-b030af78d30e")
        val wv = ContentProtectionSignal(systemId = "urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed")
        val pr = ContentProtectionSignal(systemId = "9a04f079-9840-4286-ab92-e65be0885f95")
        assertEquals(listOf("playready", "widevine", "clearkey"), KeySystems.order(listOf(ck, wv, pr), drm, chain))
        assertEquals(listOf("playready", "widevine", "clearkey"), KeySystems.order(listOf(ContentProtectionSignal(systemId = KeySystems.MP4_PROTECTION, scheme = "cenc")), drm, chain))
        assertEquals(listOf("widevine", "playready", "clearkey"), KeySystems.configured(drm))
        assertEquals("software", KeySystems.securityLevel("clearkey", "org.w3.clearkey", ""))
        assertEquals("hardware", KeySystems.securityLevel("playready", "com.microsoft.playready.recommendation.3000", ""))
        assertEquals("playready", KeySystems.nameOfString("com.microsoft.playready", mapOf("com.microsoft.playready" to "com.microsoft.playready.recommendation")))
    }

    private class Fake(val vclock: VirtualClock, val answers: MutableList<Any>) : PipelineDeps {
        val sent = mutableListOf<Pair<Double, Map<String, String>>>()
        val events = mutableListOf<JsonObject>()
        val refreshes = mutableListOf<Boolean>()
        var reqFilters: List<DrmRequestFilter> = emptyList()
        var respFilters: List<DrmResponseFilter> = emptyList()
        override val clock: Clock get() = vclock
        override fun random(): Double = 0.5
        override suspend fun expand(url: String, headers: Map<String, String>, texts: List<String>, o: ExpandOptions): Expanded {
            refreshes.add(o.refresh)
            return Expanded(url, headers, texts)
        }
        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?, purpose: String, timeoutMs: Double): HttpResponse {
            sent.add(Pair(vclock.now(), headers + ("url" to url)))
            val a = if (answers.isEmpty()) 200 else answers.removeAt(0)
            if (a == "network") throw HttpException("network", "offline")
            val (status, h) = if (a is Pair<*, *>) Pair(a.first as Int, @Suppress("UNCHECKED_CAST") (a.second as Map<String, String>)) else Pair(a as Int, emptyMap())
            return HttpResponse(status, url, h, Encoding.utf8("L"))
        }
        override fun requestFilters(): List<DrmRequestFilter> = reqFilters
        override fun responseFilters(): List<DrmResponseFilter> = respFilters
        override fun emit(type: String, data: JsonObject) {
            events.add(JsonObject(mapOf("type" to kotlinx.serialization.json.JsonPrimitive(type)) + data))
        }
        override fun log(level: String, message: String) = Unit
    }

    private fun call(vararg urls: String, maxAttempts: Int = 3) =
        PipelineCall("license", "widevine", "license-request", "license", urls.toList(), "POST", mapOf("Content-Type" to "application/octet-stream"), bodyBytes = Encoding.utf8("C"), maxAttempts = maxAttempts, baseDelayMs = 500.0, timeoutMs = 10000.0, started = 0.0)

    private fun <T> onLoop(block: suspend CoroutineScope.(EventLoop) -> T): T {
        val loop = EventLoop("drm-test")
        return runBlocking(loop) { block(loop) }
    }

    @Test
    fun `pipeline - 503 backoff, Retry-After, 401 refresh, failover and 4xx`() = onLoop { loop ->
        val c1 = VirtualClock(0.0)
        val f1 = Fake(c1, mutableListOf(503, Pair(429, mapOf("retry-after" to "2")), 200))
        val r1 = async { LicensePipeline.run(call("https://l"), f1) }
        c1.advanceAsync(5000.0) { loop.settle() }
        val res = r1.await()
        assertEquals(3, res.attempts)
        assertEquals(listOf(0.0, 500.0, 2500.0), f1.sent.map { it.first })
        assertEquals(listOf(503, 429, 200), f1.events.filter { it["type"].toString() == "\"drm:licenseresponse\"" }.map { it["status"].toString().toInt() })

        val c2 = VirtualClock(0.0)
        val f2 = Fake(c2, mutableListOf(401, 200))
        val r2 = async { LicensePipeline.run(call("https://l"), f2) }
        c2.advanceAsync(0.0) { loop.settle() }
        assertEquals(2, r2.await().attempts)
        assertEquals(listOf(false, true), f2.refreshes)

        val c3 = VirtualClock(0.0)
        val f3 = Fake(c3, mutableListOf(500, "network", 200))
        val r3 = async { LicensePipeline.run(call("https://a", "https://b", maxAttempts = 2), f3) }
        c3.advanceAsync(2000.0) { loop.settle() }
        assertEquals("https://b", r3.await().url)
        assertEquals(listOf("https://a", "https://a", "https://b"), f3.sent.map { it.second["url"] })

        val c4 = VirtualClock(0.0)
        val f4 = Fake(c4, mutableListOf(400, 200))
        val r4 = async { runCatching { LicensePipeline.run(call("https://a", "https://b"), f4) } }
        c4.advanceAsync(0.0) { loop.settle() }
        val e = r4.await().exceptionOrNull() as PipelineFailure
        assertEquals("http", e.reason)
        assertEquals(400, e.status)
        assertEquals(1, f4.sent.size)
    }

    @Test
    fun `pipeline - filters run in order and see every response`() = onLoop { loop ->
        val c = VirtualClock(0.0)
        val f = Fake(c, mutableListOf(503))
        val order = mutableListOf<String>()
        f.reqFilters = listOf({ r -> order.add("req"); r.copy(headers = r.headers + ("X-F" to "1")) })
        f.respFilters = listOf({ r -> order.add("resp:${r.status}"); r.copy(status = 200, body = Encoding.utf8("FILTERED")) })
        val r = async { LicensePipeline.run(call("https://l"), f) }
        c.advanceAsync(0.0) { loop.settle() }
        val res = r.await()
        assertEquals("FILTERED", res.body.toString(Charsets.UTF_8))
        assertEquals(listOf("req", "resp:503"), order)
        assertTrue(f.sent[0].second["X-F"] == "1")
    }
}
