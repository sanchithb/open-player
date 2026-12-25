package dev.openplayer.core.testing

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.sleep
import dev.openplayer.core.platform.HttpException
import dev.openplayer.core.platform.HttpRequest
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.platform.HttpService
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Mocked network service (§S19.2 `net.mock`, `capture.requests`; port of packages/js/core/src/testing/mock-http.ts): an
 * [HttpService] answering from a route table and recording every request. Shared by the conformance agents.
 *
 * Rules (conformance/README.md "Network mock"): routes `{match: {method?, url | urlPattern}, respond: {status, headers,
 * body | json | bodyBase64, delayMs, networkError}, times?}` are tried in order; the first route that matches and has
 * uses left answers; a request no route answers fails with a network error (status null in the capture). Delays run
 * on the player clock, so they are virtual under `clock: virtual`. Response header names are lower case.
 */
public open class MockHttp : HttpService {
    private class Route(val match: JsonObject, val respond: JsonObject, val times: Double?, var used: Int = 0)

    public class Captured(
        public val method: String,
        public val url: String,
        public val headers: Map<String, String>,
        /** UTF-8 body, or null when absent or not valid UTF-8. */
        public val body: String?,
        public val bodyBase64: String?,
        public val purpose: String,
        /** Player clock when the request was sent. */
        public val mono: Double,
        /** HTTP status, or null for a network error. */
        public var status: Int?,
    ) {
        public fun toJson(): JsonObject = JsonObject(
            linkedMapOf(
                "method" to JsonPrimitive(method),
                "url" to JsonPrimitive(url),
                "headers" to JsonObject(headers.mapValues { JsonPrimitive(it.value) }),
                "body" to (body?.let { JsonPrimitive(it) } ?: JsonNull),
                "bodyBase64" to (bodyBase64?.let { JsonPrimitive(it) } ?: JsonNull),
                "purpose" to JsonPrimitive(purpose),
                "mono" to jsonNum(mono),
                "status" to (status?.let { JsonPrimitive(it) } ?: JsonNull),
            ),
        )
    }

    private val routes = mutableListOf<Route>()
    public val captured: MutableList<Captured> = mutableListOf()
    private var clockRef: Clock? = null

    /** The clock of the player being created or running (delays and capture times use it). */
    public fun setClock(clock: Clock) {
        clockRef = clock
    }

    /** Appends routes (`replace` clears the table first); throws IllegalArgumentException for a malformed route. */
    public fun addRoutes(list: List<JsonElement>, replace: Boolean = false) {
        val parsed = list.map { r ->
            val o = r as? JsonObject ?: throw IllegalArgumentException("route needs match and respond")
            val match = o["match"] as? JsonObject ?: throw IllegalArgumentException("route needs match and respond")
            val respond = o["respond"] as? JsonObject ?: throw IllegalArgumentException("route needs match and respond")
            Route(match, respond, o["times"].asNumber())
        }
        if (replace) routes.clear()
        routes.addAll(parsed)
    }

    public fun reset() {
        routes.clear()
        captured.clear()
    }

    private fun find(method: String, url: String): Route? = routes.firstOrNull { r ->
        if (r.times != null && r.used >= r.times) return@firstOrNull false
        val m = r.match["method"].asString()
        if (!m.isNullOrEmpty() && m != method) return@firstOrNull false
        val u = r.match["url"]
        if (u != null) return@firstOrNull u.asString() == url
        val pattern = r.match["urlPattern"].asString() ?: return@firstOrNull false
        runCatching { Regex(pattern).containsMatchIn(url) }.getOrDefault(false)
    }

    /**
     * A request no route answers: the real network for pass-through origins (the media server of real-media runs, so
     * licence and key requests of real-media vectors reach it), or null for a network error. Captured like any other.
     */
    protected open suspend fun passThrough(req: HttpRequest): HttpResponse? = null

    override suspend fun fetch(req: HttpRequest): HttpResponse {
        val bytes = req.body
        val record = Captured(
            method = req.method,
            url = req.url,
            headers = LinkedHashMap(req.headers),
            body = if (bytes != null && Encoding.isValidUtf8(bytes)) bytes.toString(Charsets.UTF_8) else null,
            bodyBase64 = bytes?.let { Encoding.base64(it) },
            purpose = req.purpose,
            mono = clockRef?.now() ?: 0.0,
            status = null,
        )
        captured.add(record)
        val route = find(req.method, req.url)
        if (route == null) {
            val real = passThrough(req) ?: throw HttpException("network", "no mock route for ${req.method} ${req.url}")
            record.status = real.status
            return real
        }
        route.used++
        val r = route.respond
        val delay = r["delayMs"].asNumber() ?: 0.0
        if (delay > 0) (clockRef ?: throw IllegalStateException("network service used before a player clock exists")).sleep(delay)
        else yield() // the reference awaits a resolved delay: the response arrives after the work queued so far
        if (r["networkError"].asBoolean() == true) throw HttpException("network", "mocked network error for ${req.method} ${req.url}")
        val headers = LinkedHashMap<String, String>()
        (r["headers"] as? JsonObject)?.forEach { (k, v) -> headers[k.lowercase()] = v.asString() ?: (v as? JsonPrimitive)?.content ?: v.toString() }
        var body = ByteArray(0)
        when {
            r["body"] != null -> body = Encoding.utf8(r["body"].asString() ?: (r["body"] as? JsonPrimitive)?.content ?: r["body"].toString())
            r["json"] != null -> {
                body = Encoding.utf8(r["json"].toString())
                if ("content-type" !in headers) headers["content-type"] = "application/json"
            }
            r["bodyBase64"] != null -> body = Encoding.base64Decode(r["bodyBase64"].asString() ?: "")
        }
        val status = r["status"].asNumber()?.toInt() ?: 200
        record.status = status
        return HttpResponse(status, req.url, headers, body)
    }
}
