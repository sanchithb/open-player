package dev.openplayer.core

import dev.openplayer.core.errors.ErrorCatalogue
import dev.openplayer.core.errors.ErrorExtras
import dev.openplayer.core.errors.ErrorRuntime
import dev.openplayer.core.errors.MapContext
import dev.openplayer.core.errors.MapInput
import dev.openplayer.core.errors.OpenPlayerException
import dev.openplayer.core.errors.PlatformErrorMapper
import dev.openplayer.core.errors.errorFactory
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.jsonEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Error objects (§S13.1) and platform mappings (§S13.2): mirrors packages/js/core/test/errors.test.ts. */
class ErrorsTest {
    @Test
    fun `builds the closed JSON form with a support code`() {
        val sid = "0193d6a0-0000-7000-8000-000000000001"
        val suffix = Digest.supportSuffix(sid)
        val make = errorFactory(ErrorCatalogue()) { ErrorRuntime("2026-12-18T10:00:00.000Z", sid, suffix, 12.5) }
        val e = make.make(7006, ErrorExtras(message = "/compliance/profiles is locked", reason = "/compliance/profiles"))
        val expected = j(
            """{'code': 7006, 'name': 'CONFIG_KEY_LOCKED', 'category': 'config', 'severity': 'warning', 'message': '/compliance/profiles is locked',
               'retryable': false, 'attempts': 0, 'sessionId': '$sid', 'position': 12.5, 'ts': '2026-12-18T10:00:00.000Z',
               'supportCode': 'OP-7006-$suffix', 'userMessageKey': 'error.generic'}""",
        )
        assertTrue(jsonEquals(expected, e.toJson()), e.toJson().toString())
        assertEquals(listOf("code", "name", "category", "severity", "message", "retryable", "attempts", "sessionId", "position", "ts", "supportCode", "userMessageKey"), e.toJson().keys.toList())
        assertTrue(Regex("^[A-Z2-7]{4}$").matches(suffix))
        assertTrue(Regex("^OP-7001-[A-Z2-7]{4}$").matches(make.make(7001, ErrorExtras()).supportCode))
        assertEquals("OP-7001", OpenPlayerException(ErrorCatalogue().get(7001)).supportCode)
    }

    private val catalogue = ErrorCatalogue.fromDocument(TestSupport.readJson("schemas/errors/catalogue.json"))
    private val mapper = PlatformErrorMapper.fromDocument(TestSupport.readJson("schemas/errors/platform-mappings.json"))
    private fun map(source: String, code: String, http: Int? = null, ctx: MapContext? = null) = mapper.map(MapInput(source, code, http, ctx), catalogue)

    @Test
    fun `reads every source and the catalogue`() {
        assertTrue(catalogue.complete)
        assertEquals("INVALID_STATE", catalogue.get(9010).name)
        assertTrue(mapper.sourceIds().containsAll(listOf("web-mediaerror", "web-mse-eme", "media3", "avfoundation", "winrt", "gstreamer", "tizen-avplay", "roku", "harmony")))
    }

    @Test
    fun `condition-dependent - media3 2004 on a manifest 404 is 2009, otherwise 1002`() {
        val a = map("media3", "media3:2004", 404, MapContext(requestType = "manifest"))
        assertEquals(listOf("common", 2009, "SOURCE_NOT_FOUND", "fatal"), listOf(a.via, a.code, a.error?.name, a.error?.severity))
        val b = map("media3", "media3:2004", 404, MapContext(requestType = "segment"))
        assertEquals(listOf("row", "media3-bad-http-status", 1002, "recoverable"), listOf(b.via, b.rule?.id, b.code, b.error?.severity))
        val c = map("media3", "media3:2004", 503, MapContext(requestType = "manifest"))
        assertEquals(listOf(1002, "fatal"), listOf(c.code, c.error?.severity))
    }

    @Test
    fun `ignored codes, prefixes and fallbacks`() {
        map("web-mediaerror", "mediaerror:1").let { assertEquals("row", it.via); assertNull(it.code); assertNull(it.error) }
        assertEquals(4006, map("web-mse-eme", "eme:generateRequest/NotSupportedError").code)
        map("media3", "media3:9999").let { assertEquals("fallback", it.via); assertEquals(3003, it.code) }
        map("media3", "gst:stream/decode").let { assertEquals("namespace-mismatch", it.via); assertNull(it.code) }
        assertEquals("unknown-source", map("nope", "x:1").via)
    }

    @Test
    fun `unknown inputs never hold`() {
        assertEquals(1002, map("media3", "media3:2001").code)
        assertEquals(1001, map("media3", "media3:2001", ctx = MapContext(online = false)).code)
        assertEquals(2002, map("web-mediaerror", "mediaerror:4").code)
        assertEquals(3002, map("web-mediaerror", "mediaerror:4", ctx = MapContext(codecSupported = false)).code)
    }
}
