package dev.openplayer.core

import dev.openplayer.core.config.ExpandContext
import dev.openplayer.core.config.ExpandKind
import dev.openplayer.core.config.MacroException
import dev.openplayer.core.config.MacroRuntime
import dev.openplayer.core.config.MacroValues
import dev.openplayer.core.config.Macros
import dev.openplayer.core.config.RequestExpandOptions
import dev.openplayer.core.config.RequestTemplate
import dev.openplayer.core.config.TokenContext
import dev.openplayer.core.util.Digest
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

/** Macro grammar and request building (§S4.5): mirrors packages/js/core/test/macros.test.ts. */
class MacrosTest {
    private val rt = MacroRuntime(randomBytes = { n -> ByteArray(n) { (it + 1).toByte() } }, wallNow = { 1797588000000.0 })
    private val values: MacroValues = mapOf(
        "device" to mapOf("id" to "dev-1", "platform" to "web", "model" to "Node Stub", "screenWidth" to 1920.0),
        "app" to mapOf("id" to "com.example.tv", "version" to "4.2.0"),
        "user" to mapOf("id" to "user-42", "groups" to listOf("plan:premium", "region:IN-KA")),
        "host" to mapOf("campaign" to "a b/c&d", "empty" to "", "flag" to true),
        "content" to mapOf("id" to "bbb", "durationSec" to 596.48),
    )

    private fun url(t: String) = Macros.expand(t, ExpandContext(ExpandKind.URL, values), rt)
    private fun text(t: String) = Macros.expand(t, ExpandContext(ExpandKind.TEXT, values), rt)
    private fun code(block: () -> Unit): Pair<Int, String> = assertThrows<MacroException> { block() }.let { it.code to it.reason }

    @Test
    fun `parses filters left to right and the first non-filter segment as the fallback`() {
        assertEquals(
            listOf(Macros.Part.Macro("\${user.id|lower|sha256|anon|ymous}", "user.id", listOf("lower", "sha256"), "anon|ymous", true)),
            Macros.parse("\${user.id|lower|sha256|anon|ymous}"),
        )
        assertEquals(
            listOf(Macros.Part.Text("\${x} "), Macros.Part.Macro("\${host.ifa|}", "host.ifa", emptyList(), "", true)),
            Macros.parse("$\${x} \${host.ifa|}"),
        )
    }

    @Test
    fun `encodes in URLs and inserts verbatim elsewhere`() {
        assertEquals("https://x/a%20b%2Fc%26d", url("https://x/\${host.campaign}"))
        assertEquals("a b/c&d", text("\${host.campaign}"))
        assertEquals("https://x/a b/c&d", url("https://x/\${host.campaign|raw}"))
        assertEquals("https://x/a%20b%2Fc%26d", url("https://x/\${host.campaign|urlencode}"))
        assertEquals("a%20b%2Fc%26d", text("\${host.campaign|urlencode}"))
    }

    @Test
    fun `applies filters before URL encoding`() {
        assertEquals("https://x/NODE%20STUB", url("https://x/\${device.model|upper}"))
        assertEquals("Tm9kZSBTdHVi", text("\${device.model|base64url}"))
        assertEquals(Digest.sha256Hex("com.example.tv"), text("\${app.id|sha256}"))
        assertEquals(Digest.sha256Hex("com.example.tv").uppercase(), text("\${app.id|sha256|upper}"))
    }

    @Test
    fun `formats numbers, booleans and groups like ECMAScript`() {
        assertEquals("1920/596.48/true/plan:premium,region:IN-KA", text("\${device.screenWidth}/\${content.durationSec}/\${host.flag}/\${user.groups}"))
    }

    @Test
    fun `uses the fallback verbatim when missing or empty`() {
        assertEquals("https://x/anonymous", url("https://x/\${user.profileId|sha256|anonymous}"))
        assertEquals("https://x/?e=n a", url("https://x/?e=\${host.empty|n a}"))
        assertEquals("[]", text("[\${host.missing|}]"))
        assertEquals("[]", text("[\${host.empty}]"))
    }

    @Test
    fun `raises 7004 for unresolved, invalid and context-restricted macros`() {
        assertEquals(7004 to "unresolved", code { text("\${host.missing}") })
        assertEquals(7004 to "invalid-macro", code { text("\${nope}") })
        assertEquals(7004 to "invalid-macro", code { text("abc\${host.x") })
        assertEquals(7004 to "namespace-not-allowed", code { text("\${subscriber.id}") })
        assertEquals(7004 to "namespace-not-allowed", code { text("\${challenge.base64}") })
    }

    @Test
    fun `forbids identifier macros anywhere in a URL unless hashed`() {
        assertEquals(7004 to "identifier-in-url", code { url("https://x/\${user.id}") })
        assertEquals(7004 to "identifier-in-url", code { url("https://x/?u=\${device.id|raw}") })
        assertEquals(7004 to "identifier-in-url", code { url("https://x/#\${session.id|anon}") })
        assertTrue(Regex("^https://x/[0-9a-f]{64}$").matches(url("https://x/\${user.id|sha256}")))
        assertEquals("user-42", text("\${user.id}"))
        assertEquals(listOf("\${device.id}"), Macros.identifierViolations("https://x/\${device.id}/\${device.idShort}"))
    }

    @Test
    fun `time and generator namespaces`() {
        assertEquals("2026-12-18T10:00:00.000Z|1797588000000|2026-12-18", text("\${time.now}|\${time.epochMs}|\${time.date}"))
        assertEquals(0x01020304L.toString(), text("\${random}"))
        assertEquals("AQIDBAUGBwgJCgsMDQ4PEA", text("\${nonce}"))
        assertEquals("01020304-0506-4708-890a-0b0c0d0e0f10", text("\${uuid}"))
    }

    @Test
    fun `calls each token provider once with the URL expanded except tokens`() = runBlocking {
        val calls = mutableListOf<TokenContext>()
        val r = Macros.expandRequest(
            RequestTemplate("https://cdn.example.com/\${content.id}/m.mpd?t=\${token:cdn}", mapOf("Authorization" to "Bearer \${token:cdn}", "X-C" to "\${host.campaign}")),
            RequestExpandOptions("manifest", values, contentId = "bbb", tokenProviders = mapOf("cdn" to { ctx -> calls.add(ctx); "tok en" })),
            rt,
        )
        assertEquals(listOf(TokenContext("manifest", "https://cdn.example.com/bbb/m.mpd?t=\${token:cdn}", "bbb")), calls)
        assertEquals("https://cdn.example.com/bbb/m.mpd?t=tok%20en", r.url)
        assertEquals(mapOf("Authorization" to "Bearer tok en", "X-C" to "a b/c&d"), r.headers)
    }

    @Test
    fun `raises 7009 when a provider fails and 7004 when a provider is missing`() {
        val failing = assertThrows<MacroException> {
            runBlocking { Macros.expandRequest(RequestTemplate("https://x/?t=\${token:a}"), RequestExpandOptions("p", values, tokenProviders = mapOf("a" to { _ -> throw Exception("denied") })), rt) }
        }
        assertEquals(7009, failing.code)
        val missing = assertThrows<MacroException> { runBlocking { Macros.expandRequest(RequestTemplate("https://x/?t=\${token:a}"), RequestExpandOptions("p", values), rt) } }
        assertEquals(7004 to "unresolved", missing.code to missing.reason)
    }

    @Test
    fun `checks identifiers before calling any provider`() {
        var called = false
        val e = assertThrows<MacroException> {
            runBlocking {
                Macros.expandRequest(RequestTemplate("https://x/\${user.id}?t=\${token:a}"), RequestExpandOptions("p", values, tokenProviders = mapOf("a" to { _ -> called = true; "t" })), rt)
            }
        }
        assertEquals("identifier-in-url", e.reason)
        assertFalse(called)
    }
}
