package dev.openplayer.core

import dev.openplayer.core.platform.KeyChain
import dev.openplayer.core.platform.KeyChainDevice
import dev.openplayer.core.util.Digest
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.Jcs
import dev.openplayer.core.util.JsNumber
import dev.openplayer.core.util.Pointer
import dev.openplayer.core.util.Versions
import dev.openplayer.core.util.jsonEquals
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.security.MessageDigest

/** Encodings, JSON helpers, stable buckets, versions and key chains: mirrors packages/js/core/test/util.test.ts. */
class UtilTest {
    @Test
    fun `UTF-8 matches the JDK encoder, lone surrogates become U+FFFD`() {
        for (s in listOf("", "abc", "é", "गोल", "😀")) assertArrayEquals(s.toByteArray(Charsets.UTF_8), Encoding.utf8(s))
        assertArrayEquals(byteArrayOf(0x61, 0xEF.toByte(), 0xBF.toByte(), 0xBD.toByte(), 0x62), Encoding.utf8("a\uD800b"))
        assertEquals(3, Encoding.codePointLength("ABC"))
        assertEquals(2, Encoding.codePointLength("😀x"))
    }

    @Test
    fun `RFC 4648 test vectors - base64, base64url, base32`() {
        val v = listOf(
            Triple("", "", ""), Triple("f", "Zg==", "MY"), Triple("fo", "Zm8=", "MZXQ"), Triple("foo", "Zm9v", "MZXW6"),
            Triple("foob", "Zm9vYg==", "MZXW6YQ"), Triple("fooba", "Zm9vYmE=", "MZXW6YTB"), Triple("foobar", "Zm9vYmFy", "MZXW6YTBOI"),
        )
        for ((plain, b64, b32) in v) {
            assertEquals(b64, Encoding.base64(Encoding.utf8(plain)))
            assertEquals(b64.trimEnd('='), Encoding.base64url(Encoding.utf8(plain)))
            assertEquals(b32, Encoding.base32(Encoding.utf8(plain)))
            assertArrayEquals(Encoding.utf8(plain), Encoding.base64Decode(b64))
        }
        assertEquals("-_8", Encoding.base64url(byteArrayOf(0xFB.toByte(), 0xFF.toByte())))
    }

    @Test
    fun `percent-encodes as a URI component keeping only RFC 3986 unreserved characters`() {
        assertEquals("A-z_0.9~", Encoding.encodeUriComponentStrict("A-z_0.9~"))
        assertEquals("a%20b%2Fc%26d%3De", Encoding.encodeUriComponentStrict("a b/c&d=e"))
        assertEquals("%21%27%28%29%2A", Encoding.encodeUriComponentStrict("!'()*"))
        assertEquals("%C3%A9", Encoding.encodeUriComponentStrict("é"))
    }

    @Test
    fun `JSON Pointer get and set with escaping`() {
        val doc = jo("{'a': {'b/c': [1, {'d~e': 2}]}}")
        assertEquals(listOf("a", "b/c", "1", "d~e"), Pointer.parse("/a/b~1c/1/d~0e"))
        assertEquals(JsonPrimitive(2), Pointer.get(doc, "/a/b~1c/1/d~0e"))
        assertNull(Pointer.get(doc, "/a/x"))
        assertTrue(jsonEquals(j("{'y': 3}"), Pointer.get(Pointer.set(doc, "/x/y", JsonPrimitive(3)), "/x")))
        assertTrue(Pointer.covers("/a", "/a/b"))
        assertFalse(Pointer.covers("/a", "/ab"))
    }

    @Test
    fun `RFC 8785 canonical form sorts members by UTF-16 code units and writes ES numbers`() {
        assertEquals("{\"\\r\":2,\"a\":[true,null,\"x\"],\"b\":1,\"€\":1}", Jcs.canonicalize(j("{'b': 1, 'a': [true, null, 'x'], '\\u20ac': 1, '\\r': 2}")))
        assertEquals("{\"k\":0,\"m\":0.1,\"n\":1e+21}", Jcs.canonicalize(j("{'n': 1e21, 'm': 0.1, 'k': -0}")))
    }

    @Test
    fun `ECMAScript Number toString`() {
        val cases = mapOf(
            0.0 to "0", -0.0 to "0", 1920.0 to "1920", 596.48 to "596.48", 0.1 to "0.1", 1e21 to "1e+21", 1e-7 to "1e-7",
            1.5e-7 to "1.5e-7", 0.000001 to "0.000001", 123456789012345680000.0 to "123456789012345680000", 0.5559655513048173 to "0.5559655513048173",
            -2.5 to "-2.5", 5e-324 to "5e-324", 1.7976931348623157e308 to "1.7976931348623157e+308", 2e23 to "2e+23",
        )
        for ((d, s) in cases) assertEquals(s, JsNumber.toString(d), "JsNumber($d)")
    }

    @Test
    fun `deep equality ignores member order and compares numbers numerically`() {
        assertTrue(jsonEquals(j("{'a': 1, 'b': [1, 2]}"), j("{'b': [1, 2], 'a': 1.0}")))
        assertFalse(jsonEquals(j("[1, 2]"), j("[2, 1]")))
        assertFalse(jsonEquals(j("'1'"), j("1")))
    }

    @Test
    fun `stable buckets read the first four digest bytes big-endian`() {
        assertEquals(0x12345678L, Digest.bucketWord(byteArrayOf(0x12, 0x34, 0x56, 0x78, 0xFF.toByte())))
        assertEquals(4294967295L, Digest.bucketWord(byteArrayOf(-1, -1, -1, -1)))
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", Digest.sha256Hex("abc"))
        assertEquals(19, Digest.bucketOf("abc"))
        assertTrue(Digest.inBucket("abc", 20.0))
        assertFalse(Digest.inBucket("abc", 19.0))
        assertFalse(Digest.inBucket("abc", 0.0))
        assertTrue(Digest.inBucket("abc", 100.0))
    }

    @Test
    fun `device idShort is the first 12 base32 characters of sha256(id)`() {
        val id = "conformance-device-0001"
        val expected = Encoding.base32(MessageDigest.getInstance("SHA-256").digest(id.toByteArray())).substring(0, 12)
        assertEquals(expected, Digest.deviceIdShort(id))
        assertTrue(Regex("^[A-Z2-7]{12}$").matches(expected))
    }

    @Test
    fun `versions compare numerically with missing components as 0`() {
        assertEquals(0, Versions.compare("5", "5.0.0"))
        assertEquals(-1, Versions.compare("4.2", "4.10"))
        assertEquals(0, Versions.compare("6.0.1-beta", "6.0.1"))
        assertNull(Versions.compare("v6", "6"))
        assertTrue(Versions.matches("4.2.0", mapOf("gte" to "4.0", "lt" to "5.0")))
        assertFalse(Versions.matches("4.2.0", mapOf("gt" to "4.2.0")))
        assertTrue(Versions.matches("4.2.0", mapOf("eq" to "4.2.0.0")))
        assertFalse(Versions.matches("x", mapOf("lt" to "9")))
    }

    @Test
    fun `key chains reproduce the four S1 examples`() {
        assertEquals(listOf("mid", "web-edge", "edge", "web", "desktop", "default"), KeyChain.of(KeyChainDevice("mid", "edge", "web", "web", "desktop")))
        assertEquals(listOf("low", "tizen", "web", "tv", "default"), KeyChain.of(KeyChainDevice("low", null, "tizen", "web", "tv")))
        assertEquals(listOf("low", "fireos", "android", "tv", "default"), KeyChain.of(KeyChainDevice("low", null, "fireos", "android", "tv")))
        assertEquals(listOf("low", "rdk", "native", "tv", "default"), KeyChain.of(KeyChainDevice("low", null, "rdk", "native", "tv")))
    }

    @Test
    fun `key chains resolve maps by the first key present`() {
        val chain = KeyChain.of(KeyChainDevice("low", null, "tizen", "web", "tv"))
        assertEquals(JsonPrimitive(60), KeyChain.resolvePerPlatform(j("{'default': 200, 'tv': 90, 'low': 60}"), chain))
        assertTrue(jsonEquals(j("['playready']"), KeyChain.resolvePerPlatform(j("{'default': ['widevine'], 'tizen': ['playready']}"), chain)))
        assertEquals(JsonPrimitive(150), KeyChain.resolvePerPlatform(JsonPrimitive(150), chain))
        assertNull(KeyChain.resolvePerPlatform(j("{'ios': 1}"), chain))
    }
}
