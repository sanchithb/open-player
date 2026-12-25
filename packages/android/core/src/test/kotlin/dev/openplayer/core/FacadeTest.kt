package dev.openplayer.core

import dev.openplayer.core.clock.EventLoop
import dev.openplayer.core.clock.VirtualClock
import dev.openplayer.core.config.Jws
import dev.openplayer.core.engine.EngineAudioTrack
import dev.openplayer.core.engine.EngineCapabilities
import dev.openplayer.core.engine.EngineFactory
import dev.openplayer.core.engine.EngineTextTrack
import dev.openplayer.core.engine.EngineTrackLists
import dev.openplayer.core.engine.SourceInfo
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.platform.CapabilityProbe
import dev.openplayer.core.platform.DeviceInfo
import dev.openplayer.core.platform.DeviceService
import dev.openplayer.core.platform.JdkCrypto
import dev.openplayer.core.platform.LogSink
import dev.openplayer.core.platform.MemoryStorage
import dev.openplayer.core.platform.PlatformServices
import dev.openplayer.core.player.CreateOptions
import dev.openplayer.core.player.Languages
import dev.openplayer.core.player.Logger
import dev.openplayer.core.player.PlayerEnvironment
import dev.openplayer.core.player.PlayerHooks
import dev.openplayer.core.player.Source
import dev.openplayer.core.player.SourceResolver
import dev.openplayer.core.player.TrackManager
import dev.openplayer.core.player.TrackPreferences
import dev.openplayer.core.player.createPlayer
import dev.openplayer.core.player.getPlayerInternals
import dev.openplayer.core.player.setQueryParam
import dev.openplayer.core.testing.HarnessDisplay
import dev.openplayer.core.testing.MockHttp
import dev.openplayer.core.testing.ScriptedEngine
import dev.openplayer.core.util.Encoding
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/** The Kotlin player facade's own modules (source resolver, tracks, JWS, logger) and one scripted lifecycle. */
class FacadeTest {
    // ------------------------------------------------------------------ source resolver (§S2.1 format detection, §S5 engine order)

    @Test
    fun `format detection order`() = runBlocking {
        assertEquals("dash", SourceResolver.detectFormat("https://x/y/manifest.mpd?t=1#f", null).format)
        assertEquals("hls", SourceResolver.detectFormat("https://x/master.M3U8", "auto").format)
        assertEquals("mss", SourceResolver.detectFormat("https://x/a.isml/Manifest", null).format)
        assertEquals("mpegts-udp", SourceResolver.detectFormat("udp://239.0.0.1:1234", null).format)
        assertEquals("local", SourceResolver.detectFormat("content://media/1", null).format)
        val mp4 = SourceResolver.detectFormat("https://x/movie.mp4", null)
        assertEquals("progressive" to "video/mp4", mp4.format to mp4.mimeType)
        assertEquals("hls", SourceResolver.detectFormat("https://x/live", "hls").format)
        val probed = SourceResolver.detectFormat("https://x/live", null) { "application/dash+xml; charset=utf-8" }
        assertEquals(listOf("dash", "content-type"), listOf(probed.format, probed.via))
        assertEquals("default", SourceResolver.detectFormat("https://x/live", null) { null }.via)
    }

    private fun factory(id: String, pref: Double): EngineFactory = object : EngineFactory {
        override val id: String = id
        override val capabilities: EngineCapabilities = EngineCapabilities.NONE
        override suspend fun canPlay(info: SourceInfo, platform: PlatformServices): Double = pref
        override fun create() = ScriptedEngine(id)
    }

    @Test
    fun `engine order by preference, choice lists and rejections`() = runBlocking {
        val loop = EventLoop("t")
        val services = services(loop, VirtualClock(0.0), MockHttp())
        val fs = listOf(factory("native", 0.0), factory("shaka", 50.0), factory("hlsjs", 50.0), factory("x", 100.0))
        val info = SourceInfo("https://x/a.mpd", "dash")
        val auto = SourceResolver.orderEngines(listOf("auto"), fs, info, services)
        assertEquals(listOf("x", "shaka", "hlsjs"), auto.candidates.map { it.id })
        val list = SourceResolver.orderEngines(listOf("native", "shaka", "nope", "auto"), fs, info, services)
        assertEquals(listOf("shaka", "x", "hlsjs"), list.candidates.map { it.id })
        assertEquals(listOf("nope"), list.unknown)
        assertEquals(listOf("native"), list.rejected)
        val choice = SourceResolver.engineChoice(JsonObject(emptyMap()), jo("{'engine': {'android': ['media3'], 'default': 'auto'}}"), listOf("mid", "android", "mobile", "default"))
        assertEquals(listOf("media3"), choice)
    }

    // ------------------------------------------------------------------ tracks (§S2.1 track rules)

    @Test
    fun `language matching reads ISO 639-2 and subtag prefixes`() {
        assertTrue(Languages.matches("en", "en-GB"))
        assertTrue(Languages.matches("en", "eng"))
        assertFalse(Languages.matches("en", "enm"))
        assertTrue(Languages.matches("pt_BR", "pt-br"))
        assertNull(Languages.normalise("und"))
    }

    @Test
    fun `preferences pick audio and forced subtitles that follow the audio`() {
        val tm = TrackManager()
        val audio = listOf(EngineAudioTrack("a-en", "en", kind = "main", isDefault = true, active = true), EngineAudioTrack("a-hi", "hi", kind = "dub"))
        val text = listOf(EngineTextTrack("t-en", "en", kind = "subtitles"), EngineTextTrack("f-en", "en", forced = true), EngineTextTrack("f-hi", "hi", forced = true))
        val prefs = TrackPreferences(listOf("hi"), emptyList(), "forced-only", "en-US")
        val actions = tm.update(EngineTrackLists(emptyList(), audio, text), prefs)
        assertEquals("a-hi", actions.audio)
        assertEquals("f-hi", actions.text)
        assertTrue(tm.selectAudioByUser("a-en"))
        assertEquals("f-en", tm.followAudio(prefs).text)
        assertTrue(tm.selectTextByUser(null))
        assertFalse(tm.followAudio(prefs).textSet)
    }

    // ------------------------------------------------------------------ JWS (§S4.3)

    private fun b64u(b: ByteArray): String = Encoding.base64url(b)

    private fun fixed32(v: BigInteger): ByteArray {
        val b = v.toByteArray()
        return when {
            b.size == 32 -> b
            b.size > 32 -> b.copyOfRange(b.size - 32, b.size)
            else -> ByteArray(32 - b.size) + b
        }
    }

    /** DER ECDSA signature → R‖S. */
    private fun rawSignature(der: ByteArray): ByteArray {
        var i = 2
        if (der[1].toInt() and 0x80 != 0) i += der[1].toInt() and 0x7f
        val rLen = der[i + 1].toInt()
        val r = BigInteger(der.copyOfRange(i + 2, i + 2 + rLen))
        i += 2 + rLen
        val sLen = der[i + 1].toInt()
        val s = BigInteger(der.copyOfRange(i + 2, i + 2 + sLen))
        return fixed32(r) + fixed32(s)
    }

    @Test
    fun `detached JWS with EdDSA and ES256`() = runBlocking {
        val payload = "{\"version\":1}".toByteArray()
        val crypto = JdkCrypto()
        // EdDSA, unencoded payload (RFC 7797).
        val ed = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val edX = ed.public.encoded.copyOfRange(12, 44)
        val edHeader = b64u("{\"alg\":\"EdDSA\",\"kid\":\"k1\",\"b64\":false,\"crit\":[\"b64\"]}".toByteArray())
        val edSig = Signature.getInstance("Ed25519").apply { initSign(ed.private); update(Jws.signingInput(edHeader, payload, false)) }.sign()
        val keys = listOf(jo("{'kid': 'k1', 'kty': 'OKP', 'crv': 'Ed25519', 'x': '${b64u(edX)}'}"))
        assertTrue(Jws.verifyDetached("$edHeader..${b64u(edSig)}", payload, keys, emptyList(), crypto).ok)
        assertEquals("bad-signature", Jws.verifyDetached("$edHeader..${b64u(edSig)}", "{}".toByteArray(), keys, emptyList(), crypto).reason)
        assertEquals("revoked-kid", Jws.verifyDetached("$edHeader..${b64u(edSig)}", payload, keys, listOf(JsonPrimitive("k1")), crypto).reason)
        // ES256, base64url payload, raw R‖S signature.
        val ec = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val w = (ec.public as ECPublicKey).w
        val esHeader = b64u("{\"alg\":\"ES256\",\"kid\":\"k2\"}".toByteArray())
        val der = Signature.getInstance("SHA256withECDSA").apply { initSign(ec.private); update(Jws.signingInput(esHeader, payload, true)) }.sign()
        val esKeys = listOf(jo("{'id': 'k2', 'crv': 'P-256', 'x': '${b64u(fixed32(w.affineX))}', 'y': '${b64u(fixed32(w.affineY))}'}"))
        assertTrue(Jws.verifyDetached("$esHeader..${b64u(rawSignature(der))}", payload, esKeys, emptyList(), crypto).ok)
        assertEquals("unknown-kid", Jws.verifyDetached("$esHeader..${b64u(rawSignature(der))}", payload, keys, emptyList(), crypto).reason)
        assertEquals("crit", Jws.verifyDetached("${b64u("{\"alg\":\"EdDSA\",\"kid\":\"k1\",\"b64\":false}".toByteArray())}..AA", payload, keys, emptyList(), crypto).reason)
        assertEquals("malformed", Jws.verifyDetached("a.b.c", payload, keys, emptyList(), crypto).reason)
    }

    // ------------------------------------------------------------------ logger (§S11) and URL tokens (§S4.5)

    @Test
    fun `logger redacts names, query parameters and binary values`() {
        val p = Logger.DEFAULT_REDACT
        assertEquals("https://x/a?token=[redacted]&b=1", Logger.redactText("https://x/a?token=abc&b=1", p))
        val v = Logger.redactValue(mapOf("Authorization" to "Bearer x", "challenge" to byteArrayOf(1), "body" to byteArrayOf(1, 2)), p) as JsonObject
        assertEquals("\"[redacted]\"", v["Authorization"].toString())
        assertEquals("2", (v["body"] as JsonObject)["size"].toString())
        assertEquals("https://x/m.mpd?a=1&tok=a%20b#f", setQueryParam("https://x/m.mpd?a=1&tok=old#f", "tok", "a b"))
    }

    // ------------------------------------------------------------------ facade (§S2.1, §S3)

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
    fun `scripted lifecycle through the Kotlin API`() {
        val loop = EventLoop("facade-test")
        runBlocking(loop) {
            val clock = VirtualClock(0.0)
            val events = mutableListOf<String>()
            val engine = ScriptedEngine()
            val player = createPlayer(
                CreateOptions(config = jo("{'version': 1, 'playback': {'preferredAudioLanguages': ['hi']}}")),
                services(loop, clock, MockHttp()),
                listOf(engine.factory()),
                PlayerEnvironment(hooks = PlayerHooks(onEvent = { t, _ -> events.add(t) })),
            )
            val internals = getPlayerInternals(player)!!
            val load = async(start = CoroutineStart.UNDISPATCHED) { player.load(Source(url = "https://media.example.com/a.mpd", contentId = "a")) }
            internals.flush()
            assertEquals("loading", player.state)
            assertEquals("load", engine.commands.last().cmd)
            val audio = JsonArray(listOf(jo("{'id': 'a-en', 'language': 'en', 'active': true}"), jo("{'id': 'a-hi', 'language': 'hi'}")))
            engine.inject(listOf(jo("{'type': 'manifestloaded', 'durationSec': 30}"), JsonObject(mapOf("type" to JsonPrimitive("tracks"), "audio" to audio))), internals.generation)
            internals.flush()
            load.await()
            assertEquals("ready", player.state)
            assertEquals("a-hi", player.getAudioTracks().single { it.active }.id)
            assertEquals("selectAudio", engine.commands.last { it.cmd.startsWith("select") }.cmd)
            assertTrue(events.containsAll(listOf("loadstart", "loaded", "tracks")))
            player.setVolume(0.5)
            assertEquals(0.5, player.getVolume())
            val err = runCatching { player.seek(Double.NaN) }.exceptionOrNull() as OpenPlayerException
            assertEquals(9010, err.code)
            player.destroy()
            assertEquals("destroyed", player.state)
            assertEquals(9010, (runCatching { player.play() }.exceptionOrNull() as OpenPlayerException).code)
        }
    }
}
