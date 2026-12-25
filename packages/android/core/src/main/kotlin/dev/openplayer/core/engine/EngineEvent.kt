package dev.openplayer.core.engine

import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * A normalised engine event (§S5 table): `type`, the `generation` of the load that produced it (§S3 rule 14) and
 * the members of its type.
 *
 * Events are JSON-backed values, like the TypeScript union they port: the player feeds [json] to the state
 * machine unchanged, and `metadata` events reach the application as the event without `type` and `generation`
 * (§S2.2), whatever members the engine put in. Engines build events with the typed factories of the companion;
 * the scripted engine passes the harness's events through [fromJson]. Typed accessors read members with the
 * reference's `typeof` checks (a member of the wrong type reads as absent).
 */
public class EngineEvent(public val json: JsonObject) {
    public val type: String get() = json["type"].asString() ?: ""

    /** The generation tag; null when absent or not a number. */
    public val generation: Double? get() = json["generation"].asNumber()

    public operator fun get(key: String): JsonElement? = json[key]

    public fun number(key: String): Double? = json[key].asNumber()

    public fun string(key: String): String? = json[key].asString()

    public fun boolean(key: String): Boolean? = json[key].asBoolean()

    /** The same event tagged with `generation` (replacing any tag). */
    public fun withGeneration(generation: Int): EngineEvent = EngineEvent(JsonObject(LinkedHashMap(json).apply { put("generation", JsonPrimitive(generation)) }))

    override fun toString(): String = "EngineEvent($json)"

    public companion object {
        public fun fromJson(json: JsonObject): EngineEvent = EngineEvent(json)

        private fun build(type: String, generation: Int?, vararg members: Pair<String, JsonElement?>): EngineEvent {
            val m = LinkedHashMap<String, JsonElement>()
            m["type"] = JsonPrimitive(type)
            for ((k, v) in members) if (v != null) m[k] = v
            if (generation != null) m["generation"] = JsonPrimitive(generation)
            return EngineEvent(JsonObject(m))
        }

        private fun num(v: Double?): JsonElement? = v?.let { jsonNum(it) }
        private fun str(v: String?): JsonElement? = v?.let { JsonPrimitive(it) }
        private fun bool(v: Boolean?): JsonElement? = v?.let { JsonPrimitive(it) }

        /** `manifestloaded {url, format, isLive, durationSec, variants, audio, text, protection, timing}`. */
        public fun manifestLoaded(
            isLive: Boolean,
            durationSec: Double?,
            url: String? = null,
            format: String? = null,
            variants: List<EngineVideoTrack>? = null,
            audio: List<EngineAudioTrack>? = null,
            text: List<EngineTextTrack>? = null,
            protection: List<JsonObject>? = null,
            requestMs: Double? = null,
            parseMs: Double? = null,
            generation: Int? = null,
        ): EngineEvent {
            val timing = if (requestMs != null || parseMs != null) {
                JsonObject(LinkedHashMap<String, JsonElement>().apply {
                    if (requestMs != null) put("requestMs", jsonNum(requestMs))
                    if (parseMs != null) put("parseMs", jsonNum(parseMs))
                })
            } else null
            return build(
                "manifestloaded", generation,
                "url" to str(url), "format" to str(format), "isLive" to JsonPrimitive(isLive),
                "durationSec" to (if (durationSec == null || !durationSec.isFinite()) JsonNull else jsonNum(durationSec)),
                "variants" to variants?.let { l -> JsonArray(l.map { it.toJson() }) },
                "audio" to audio?.let { l -> JsonArray(l.map { it.toJson() }) },
                "text" to text?.let { l -> JsonArray(l.map { it.toJson() }) },
                "protection" to protection?.let { JsonArray(it) },
                "timing" to timing,
            )
        }

        /** `tracks {video, audio, text}`: lists that are null are absent (kept by the player). */
        public fun tracks(video: List<EngineVideoTrack>?, audio: List<EngineAudioTrack>?, text: List<EngineTextTrack>?, generation: Int? = null): EngineEvent =
            build(
                "tracks", generation,
                "video" to video?.let { l -> JsonArray(l.map { it.toJson() }) },
                "audio" to audio?.let { l -> JsonArray(l.map { it.toJson() }) },
                "text" to text?.let { l -> JsonArray(l.map { it.toJson() }) },
            )

        /** `variantchange {from, to, reason: abr | manual | constraint | drm | startup}`. */
        public fun variantChange(from: EngineVideoTrack?, to: EngineVideoTrack, reason: String, generation: Int? = null): EngineEvent =
            build("variantchange", generation, "from" to (from?.toJson() ?: JsonNull), "to" to to.toJson(), "reason" to JsonPrimitive(reason))

        public fun firstFrame(monoTs: Double? = null, generation: Int? = null): EngineEvent = build("firstframe", generation, "monoTs" to num(monoTs))

        public fun playing(generation: Int? = null): EngineEvent = build("playing", generation)

        public fun paused(generation: Int? = null): EngineEvent = build("paused", generation)

        public fun waiting(generation: Int? = null): EngineEvent = build("waiting", generation)

        public fun ended(generation: Int? = null): EngineEvent = build("ended", generation)

        public fun rateChange(rate: Double?, generation: Int? = null): EngineEvent = build("ratechange", generation, "rate" to num(rate))

        public fun volumeChange(volume: Double?, muted: Boolean?, generation: Int? = null): EngineEvent =
            build("volumechange", generation, "volume" to num(volume), "muted" to bool(muted))

        public fun seeking(to: Double, generation: Int? = null): EngineEvent = build("seeking", generation, "to" to jsonNum(to))

        public fun seeked(position: Double, generation: Int? = null): EngineEvent = build("seeked", generation, "position" to jsonNum(position))

        public fun timeUpdate(position: Double, generation: Int? = null): EngineEvent = build("timeupdate", generation, "position" to jsonNum(position))

        /** `request {requestType, url, status (0: network error), startTs, ttfbMs, durationMs, bytes, fromCache, cdnHost, cmsd}`. */
        public fun request(
            requestType: String,
            url: String,
            status: Int,
            startTs: Double? = null,
            ttfbMs: Double? = null,
            durationMs: Double? = null,
            bytes: Double? = null,
            fromCache: Boolean? = null,
            cdnHost: String? = null,
            cmsd: JsonObject? = null,
            generation: Int? = null,
        ): EngineEvent = build(
            "request", generation,
            "requestType" to JsonPrimitive(requestType), "url" to JsonPrimitive(url), "status" to JsonPrimitive(status),
            "startTs" to num(startTs), "ttfbMs" to num(ttfbMs), "durationMs" to num(durationMs), "bytes" to num(bytes),
            "fromCache" to bool(fromCache), "cdnHost" to str(cdnHost), "cmsd" to cmsd,
        )

        /** `metadata {source: emsg|eventstream|daterange|id3|scte35|tsprivate|interstitial, scheme, value, id, startTime, endTime, utc, payload}`. */
        public fun metadata(
            source: String,
            scheme: String,
            startTime: Double,
            value: String? = null,
            id: String? = null,
            endTime: Double? = null,
            utc: String? = null,
            payload: JsonElement? = null,
            generation: Int? = null,
        ): EngineEvent = build(
            "metadata", generation,
            "source" to JsonPrimitive(source), "scheme" to JsonPrimitive(scheme), "value" to str(value), "id" to str(id),
            "startTime" to jsonNum(startTime), "endTime" to num(endTime), "utc" to str(utc), "payload" to payload,
        )

        public fun cues(trackId: String, cues: List<JsonObject>, generation: Int? = null): EngineEvent =
            build("cues", generation, "trackId" to JsonPrimitive(trackId), "cues" to JsonArray(cues))

        /** `drm {kind: challenge | keystatus | expiration | error, …}`. */
        public fun drm(
            kind: String,
            keySystem: String? = null,
            challengeBase64: String? = null,
            sessionId: String? = null,
            kid: String? = null,
            status: String? = null,
            expiration: Double? = null,
            generation: Int? = null,
        ): EngineEvent = build(
            "drm", generation,
            "kind" to JsonPrimitive(kind), "keySystem" to str(keySystem), "challengeBase64" to str(challengeBase64),
            "sessionId" to str(sessionId), "kid" to str(kid), "status" to str(status), "expiration" to num(expiration),
        )

        public fun bandwidth(estimateKbps: Double, generation: Int? = null): EngineEvent = build("bandwidth", generation, "estimateKbps" to jsonNum(estimateKbps))

        public fun latency(latencySec: Double, generation: Int? = null): EngineEvent = build("latency", generation, "latencySec" to jsonNum(latencySec))

        /** `error {code (§S13), platformCode, message, fatal, httpStatus, url, requestType}`. */
        public fun error(
            code: Int,
            fatal: Boolean,
            message: String? = null,
            platformCode: String? = null,
            httpStatus: Int? = null,
            url: String? = null,
            requestType: String? = null,
            generation: Int? = null,
        ): EngineEvent = build(
            "error", generation,
            "code" to JsonPrimitive(code), "platformCode" to str(platformCode), "message" to str(message), "fatal" to JsonPrimitive(fatal),
            "httpStatus" to httpStatus?.let { JsonPrimitive(it) }, "url" to str(url), "requestType" to str(requestType),
        )

        /** The `error` event of an [EngineError]. */
        public fun error(e: EngineError, generation: Int? = null): EngineEvent =
            error(e.code, e.fatal, e.message, e.platformCode, e.httpStatus, e.url, e.requestType, generation)
    }
}

/**
 * Listener set plus the generation of the current load. Adapters call [begin] in load() and emit through
 * [emit], which tags events without a generation with the current one (§S3 rule 14).
 */
public class EngineEventEmitter {
    private val listeners = java.util.concurrent.CopyOnWriteArrayList<(EngineEvent) -> Unit>()

    /** Generation of the current load (0 before the first). */
    @Volatile
    public var generation: Int = 0
        private set

    /** Starts a load: later events carry this generation. */
    public fun begin(generation: Int) {
        this.generation = generation
    }

    public fun on(fn: (EngineEvent) -> Unit): () -> Unit {
        listeners.add(fn)
        return { listeners.remove(fn) }
    }

    /** Emits an event; an event without a numeric `generation` gets the current one. Listener failures are isolated. */
    public fun emit(e: EngineEvent) {
        val ev = if (e.generation == null) e.withGeneration(generation) else e
        for (fn in listeners) {
            try {
                fn(ev)
            } catch (_: Exception) {
                // A failing listener must not break the engine or the other listeners.
            }
        }
    }

    public fun clear() {
        listeners.clear()
    }
}

/** Failure of an adapter method: the OpenPlayer code is already mapped (§S13.2). */
public class EngineError(
    public val code: Int,
    message: String,
    public val platformCode: String? = null,
    public val httpStatus: Int? = null,
    public val url: String? = null,
    public val requestType: String? = null,
    /** Defaults to true: a failed load() or play() ends the attempt. */
    public val fatal: Boolean = true,
    cause: Throwable? = null,
) : Exception(message, cause) {
    override val message: String get() = super.message ?: ""
}
