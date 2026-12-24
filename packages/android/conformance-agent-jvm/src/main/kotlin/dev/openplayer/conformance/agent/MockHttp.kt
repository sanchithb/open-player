package dev.openplayer.conformance.agent

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.clock.sleep
import dev.openplayer.core.player.HttpRequest
import dev.openplayer.core.player.HttpResponse
import dev.openplayer.core.player.HttpService
import dev.openplayer.core.player.NetworkException
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.jsonObjectOf
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The agent's network service (port of the Node stub's net.ts): every HTTP request of the player goes through it.
 * Requests are answered from the net.mock route table (§S19.2) and recorded for capture.requests. A request no
 * route answers fails with a network error. Delays run on the player's clock, so they are virtual under
 * clock: virtual.
 */
public class MockHttp : HttpService {
    private class Route(val match: JsonObject, val respond: JsonObject, val times: Int?, var used: Int = 0)

    public class Captured(
        public val method: String,
        public val url: String,
        public val headers: Map<String, String>,
        public val body: String?,
        public val bodyBase64: String?,
        public val purpose: String,
        public val mono: Double,
        public var status: Int?,
    ) {
        public fun toJson(): JsonObject = jsonObjectOf(
            "method" to JsonPrimitive(method),
            "url" to JsonPrimitive(url),
            "headers" to JsonObject(headers.mapValues { JsonPrimitive(it.value) }),
            "body" to (body?.let { JsonPrimitive(it) } ?: JsonNull),
            "bodyBase64" to (bodyBase64?.let { JsonPrimitive(it) } ?: JsonNull),
            "purpose" to JsonPrimitive(purpose),
            "mono" to jsonNum(mono),
            "status" to (status?.let { JsonPrimitive(it) } ?: JsonNull),
        )
    }

    private var routes = mutableListOf<Route>()
    public val captured: MutableList<Captured> = mutableListOf()
    private var clockRef: Clock? = null

    override fun setClock(clock: Clock) {
        clockRef = clock
    }

    public fun addRoutes(list: List<JsonElement>, replace: Boolean) {
        if (replace) routes = mutableListOf()
        for (r in list) {
            val o = r as? JsonObject ?: throw IllegalArgumentException("route needs match and respond")
            val match = o["match"] as? JsonObject ?: throw IllegalArgumentException("route needs match and respond")
            val respond = o["respond"] as? JsonObject ?: throw IllegalArgumentException("route needs match and respond")
            routes.add(Route(match, respond, o["times"].asNumber()?.toInt()))
        }
    }

    public fun reset() {
        routes = mutableListOf()
        captured.clear()
    }

    private fun find(req: HttpRequest): Route? = routes.firstOrNull { r ->
        if (r.times != null && r.used >= r.times) return@firstOrNull false
        val method = r.match["method"].asString()
        if (!method.isNullOrEmpty() && method != req.method) return@firstOrNull false
        val url = r.match["url"]
        if (url != null) return@firstOrNull url.asString() == req.url
        val pattern = r.match["urlPattern"].asString()
        if (pattern != null) return@firstOrNull runCatching { Regex(pattern).containsMatchIn(req.url) }.getOrDefault(false)
        false
    }

    override suspend fun fetch(req: HttpRequest): HttpResponse {
        val bytes = req.body
        val valid = bytes != null && Encoding.isValidUtf8(bytes)
        val record = Captured(
            method = req.method,
            url = req.url,
            headers = LinkedHashMap(req.headers),
            body = if (bytes != null && valid) bytes.toString(Charsets.UTF_8) else null,
            bodyBase64 = bytes?.let { Encoding.base64(it) },
            purpose = req.purpose,
            mono = clockRef?.now() ?: 0.0,
            status = null,
        )
        captured.add(record)
        val route = find(req) ?: throw NetworkException("no mock route for ${req.method} ${req.url}")
        route.used++
        val r = route.respond
        val delay = r["delayMs"].asNumber() ?: 0.0
        if (delay > 0) (clockRef ?: throw IllegalStateException("network service used before a player clock exists")).sleep(delay)
        if (r["networkError"].asBoolean() == true) throw NetworkException("mocked network error for ${req.method} ${req.url}")
        val headers = LinkedHashMap<String, String>()
        (r["headers"] as? JsonObject)?.forEach { (k, v) -> headers[k] = v.asString() ?: (v as? JsonPrimitive)?.content ?: v.toString() }
        var body = ByteArray(0)
        when {
            r["body"] != null -> body = Encoding.utf8(r["body"].asString() ?: (r["body"] as? JsonPrimitive)?.content ?: r["body"].toString())
            r["json"] != null -> {
                body = Encoding.utf8(r["json"].toString())
                if (headers.keys.none { it.equals("content-type", ignoreCase = true) }) headers["Content-Type"] = "application/json"
            }
            r["bodyBase64"] != null -> body = Encoding.base64Decode(r["bodyBase64"].asString() ?: "")
        }
        val status = r["status"].asNumber()?.toInt() ?: 200
        record.status = status
        return HttpResponse(status, headers, body)
    }
}
