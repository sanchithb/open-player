package dev.openplayer.core.drm

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.platform.HttpResponse
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.JsonUtil
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import dev.openplayer.core.util.jsonObjectOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Fields of a heartbeat request that come from the player (§S6.7). */
public data class HeartbeatFacts(
    val sessionId: String?,
    val deviceId: String,
    val userId: String?,
    val contentId: String?,
    val state: String,
    val positionSec: Double?,
    val ts: String,
)

/** The URL and `Authorization` value of one heartbeat (macros expanded, the `drm` token provider called). */
public data class HeartbeatTarget(val url: String, val authorization: String?)

/** What the heartbeat needs from the DRM manager and the player. */
public interface HeartbeatDeps {
    public val clock: Clock

    /** Runs a heartbeat exchange (the player's scope: its thread). */
    public val scope: CoroutineScope

    /** drm.concurrency (merged with Source.drm), read at every heartbeat. */
    public fun settings(): JsonObject

    public fun facts(): HeartbeatFacts

    /** Expands the URL template (§S4.5) and calls the drm token provider; throws for 7004/7009. */
    public suspend fun build(urlTemplate: String): HeartbeatTarget

    /** One POST; returns for every HTTP status, throws for network failures and timeouts. */
    public suspend fun send(url: String, headers: Map<String, String>, body: ByteArray, timeoutMs: Double): HttpResponse

    public fun onToken(token: String)

    /** allow: false with the action taken (stop-with-message, pause or log) and the server message (null → the localised error.concurrency text). */
    public fun onDenied(action: String, message: String?)

    /** The offline grace expired (4021). */
    public fun onLost(sinceFirstFailureMs: Double)

    public fun log(level: String, message: String)
}

/**
 * Concurrency and entitlement heartbeat (§S6.7, schemas/drm/drm-heartbeat-*.schema.json; port of
 * packages/js/core/src/drm/heartbeat.ts).
 *
 * When drm.concurrency.heartbeatUrl is set, the first heartbeat is sent when playback starts (the first `playing`
 * of a load), then after min(intervalSec, ttlSec of the last answer) while the player is playing, paused, buffering
 * or seeking; it stops at unload, at the end of the media and on fatal errors.
 *
 * Request: POST JSON `{session_id, device_id, user_id, content_id, state, position_s, ts}`, `Authorization: Bearer
 * <token>` from the `drm` token provider when the host registered one (purpose `heartbeat`). user_id follows
 * identity.hash: client → sha256 hex of `salt:id` (or of the id without a salt), server and none → the raw id (config.schema.json identity.hash).
 *
 * Answers: `allow: true` schedules the next heartbeat; a non-null fingerprintToken replaces ${wm.token};
 * `allow: false` applies onDenied — stop-with-message: fatal 4020; pause: the player pauses and 4020 is raised
 * recoverable; log: 4020 is raised as a warning — and emits concurrency_denied (compliance class). A network error,
 * a non-2xx status or an answer that does not parse is a failed heartbeat: heartbeats continue at intervalSec, and
 * when offlineGraceSec has passed since the first failure of a run of failures, fatal 4021 stops playback. A
 * successful heartbeat ends the run.
 */
public class ConcurrencyHeartbeat(private val d: HeartbeatDeps) {
    private var timer: Int? = null
    private var running = false
    private var firstFailure: Double? = null
    private var generation = 0

    public val active: Boolean get() = running

    /** Starts the schedule (first heartbeat now) when a heartbeat URL is configured. */
    public fun start() {
        val s = d.settings()
        val url = s["heartbeatUrl"].asString()
        if (running || url.isNullOrEmpty()) return
        running = true
        firstFailure = null
        val gen = ++generation
        schedule(0.0, gen)
    }

    public fun stop() {
        running = false
        generation++
        timer?.let { d.clock.clearTimer(it) }
        timer = null
    }

    private fun schedule(ms: Double, gen: Int) {
        timer?.let { d.clock.clearTimer(it) }
        timer = d.clock.setTimer(ms) {
            timer = null
            d.scope.launch(start = CoroutineStart.UNDISPATCHED) { beat(gen) }
        }
    }

    private class Answer(val allow: Boolean, val ttlSec: Double, val message: String?, val fingerprintToken: String?)

    private suspend fun beat(gen: Int) {
        if (!running || gen != generation) return
        val s = d.settings()
        val interval = (s["intervalSec"].asNumber()?.takeIf { it > 0 } ?: 60.0) * 1000
        val grace = (s["offlineGraceSec"].asNumber()?.takeIf { it >= 0 } ?: 300.0) * 1000
        val onDenied = s["onDenied"].asString().let { if (it == "pause" || it == "log") it else "stop-with-message" }
        val f = d.facts()
        val body = jsonObjectOf(
            "session_id" to (f.sessionId?.let { JsonPrimitive(it) } ?: JsonNull),
            "device_id" to JsonPrimitive(f.deviceId),
            "user_id" to (f.userId?.let { JsonPrimitive(it) } ?: JsonNull),
            "content_id" to (f.contentId?.let { JsonPrimitive(it) } ?: JsonNull),
            "state" to JsonPrimitive(f.state),
            "position_s" to (f.positionSec?.let { jsonNum(it) } ?: JsonNull),
            "ts" to JsonPrimitive(f.ts),
        )
        var answer: Answer? = null
        try {
            val b = d.build(s["heartbeatUrl"].asString() ?: "")
            if (!running || gen != generation) return
            val headers = LinkedHashMap<String, String>()
            headers["Content-Type"] = "application/json"
            b.authorization?.let { headers["Authorization"] = it }
            val r = d.send(b.url, headers, Encoding.utf8(body.toString()), HEARTBEAT_TIMEOUT_MS)
            if (r.status in 200..299) {
                val doc = JsonUtil.parse(r.text())
                val allow = (doc as? JsonObject)?.get("allow").asBoolean()
                if (doc is JsonObject && allow != null) {
                    answer = Answer(
                        allow = allow,
                        ttlSec = doc["ttlSec"].asNumber()?.takeIf { it >= 1 } ?: (interval / 1000),
                        message = doc["message"].asString(),
                        fingerprintToken = doc["fingerprintToken"].asString(),
                    )
                }
            } else {
                d.log("warn", "heartbeat answered ${r.status}")
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            d.log("warn", "heartbeat failed: ${e.message ?: e.toString()}")
        }
        if (!running || gen != generation) return
        val now = d.clock.now()
        val a = answer
        if (a == null) {
            val first = firstFailure ?: now.also { firstFailure = it }
            val since = now - first
            if (since >= grace) {
                stop()
                d.onLost(since)
                return
            }
            schedule(minOf(interval, grace - since), gen)
            return
        }
        firstFailure = null
        a.fingerprintToken?.let { d.onToken(it) }
        if (!a.allow) {
            if (onDenied != "log") stop()
            d.onDenied(onDenied, a.message)
            if (onDenied == "log") schedule(minOf(interval, a.ttlSec * 1000), gen)
            return
        }
        schedule(minOf(interval, a.ttlSec * 1000), gen)
    }

    public companion object {
        public const val HEARTBEAT_TIMEOUT_MS: Double = 10000.0
    }
}
