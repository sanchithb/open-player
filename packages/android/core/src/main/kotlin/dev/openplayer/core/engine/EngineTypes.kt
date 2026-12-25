package dev.openplayer.core.engine

import dev.openplayer.core.clock.Clock
import dev.openplayer.core.errors.MapInput
import dev.openplayer.core.errors.MappingRule
import dev.openplayer.core.errors.MappingSource
import dev.openplayer.core.platform.PlatformServices
import dev.openplayer.core.state.RecoveryStep
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine adapter contract (§S5; Kotlin port of packages/js/core/src/engine/types.ts): the normalised commands,
 * events and capability flags every engine implements, the DRM bridge engines call (§S5, §S6), and the
 * request/response filter types (`networkHooks`).
 *
 * Rules (as in the TypeScript contract, Appendix C25):
 *  - Every event an adapter emits carries `generation`, the value of the [EngineLoadRequest] that produced it
 *    (§S3 rule 14). Adapters emit through [EngineEventEmitter] so the tag is never forgotten.
 *  - The §S5 `request` event names its request type `requestType` (the member `type` is the event tag).
 *  - `load()` returns after the manifest was parsed and the tracks were published: the adapter emits
 *    `manifestloaded` and `tracks` before it returns. It fails with an [EngineError]; code 2002 makes the source
 *    resolver try the next engine of the `playback.engine` list.
 *  - Optional members are separate interfaces: [RecoverableEngine] (the §S3 rule-3 ladder; the player emulates it
 *    with seeks otherwise), [FilterableEngine] (request/response filters), [SideloadingEngine] (`addTextTrack`)
 *    and [AbrAlgorithmEngine].
 *
 * Threading (§S2.3): the player calls an adapter on its own thread ([PlatformServices.loop]); an adapter emits
 * its events on that thread too (engines whose callbacks arrive elsewhere hop back with [EngineServices.scope]).
 */

/** Delivery formats of a source (§S2.1 Source.type without "auto"). Formats are plain strings, as on the wire. */
public object MediaFormats {
    public const val DASH: String = "dash"
    public const val HLS: String = "hls"
    public const val MSS: String = "mss"
    public const val PROGRESSIVE: String = "progressive"
    public const val MPEGTS_UDP: String = "mpegts-udp"
    public const val RTP: String = "rtp"
    public const val RTSP: String = "rtsp"
    public const val WHEP: String = "whep"
    public const val LOCAL: String = "local"
    public val ALL: List<String> = listOf(DASH, HLS, MSS, PROGRESSIVE, MPEGTS_UDP, RTP, RTSP, WHEP, LOCAL)
}

/** Every capability flag of the §S5 table; an absent capability falls back as the table says. */
public data class EngineCapabilities(
    val managedStreaming: Boolean = false,
    val customAbr: Boolean = false,
    val networkHooks: Boolean = false,
    val requestTimings: Boolean = false,
    val inbandEvents: Boolean = false,
    val scte35: Boolean = false,
    val nativeInterstitials: Boolean = false,
    val keyStatusEvents: Boolean = false,
    val hdcpQuery: Boolean = false,
    val persistentLicenses: Boolean = false,
    val multicast: Boolean = false,
    val secureSurface: Boolean = false,
    val pip: Boolean = false,
    val trickPlay: Boolean = false,
    val lowLatency: Boolean = false,
    val textRenderingNative: Boolean = false,
    val cea608: Boolean = false,
) {
    /** Names of the flags that are true, in §S5 table order (harness capabilities, runtime guard documents). */
    public fun names(): List<String> = FLAGS.filter { flag(it) }

    public fun flag(name: String): Boolean = when (name) {
        "managedStreaming" -> managedStreaming
        "customAbr" -> customAbr
        "networkHooks" -> networkHooks
        "requestTimings" -> requestTimings
        "inbandEvents" -> inbandEvents
        "scte35" -> scte35
        "nativeInterstitials" -> nativeInterstitials
        "keyStatusEvents" -> keyStatusEvents
        "hdcpQuery" -> hdcpQuery
        "persistentLicenses" -> persistentLicenses
        "multicast" -> multicast
        "secureSurface" -> secureSurface
        "pip" -> pip
        "trickPlay" -> trickPlay
        "lowLatency" -> lowLatency
        "textRenderingNative" -> textRenderingNative
        "cea608" -> cea608
        else -> false
    }

    public companion object {
        /** The flags in §S5 table order. */
        public val FLAGS: List<String> = listOf(
            "managedStreaming", "customAbr", "networkHooks", "requestTimings", "inbandEvents", "scte35", "nativeInterstitials",
            "keyStatusEvents", "hdcpQuery", "persistentLicenses", "multicast", "secureSurface", "pip", "trickPlay", "lowLatency",
            "textRenderingNative", "cea608",
        )

        public val NONE: EngineCapabilities = EngineCapabilities()
    }
}

// ---------------------------------------------------------------- tracks, ranges, ABR

/** Seconds on the presentation timeline. */
public data class TimeRange(val start: Double, val end: Double) {
    public fun toJson(): JsonObject = JsonObject(linkedMapOf("start" to jsonNum(start), "end" to jsonNum(end)))
}

private fun MutableMap<String, JsonElement>.opt(key: String, v: String?) {
    if (v != null) this[key] = JsonPrimitive(v)
}

private fun MutableMap<String, JsonElement>.opt(key: String, v: Double?) {
    if (v != null) this[key] = jsonNum(v)
}

private fun MutableMap<String, JsonElement>.opt(key: String, v: Boolean?) {
    if (v != null) this[key] = JsonPrimitive(v)
}

private fun MutableMap<String, JsonElement>.opt(key: String, v: List<String>?) {
    if (v != null) this[key] = JsonArray(v.map { JsonPrimitive(it) })
}

private fun JsonObject.strings(key: String): List<String>? = this[key].asArray()?.mapNotNull { it.asString() }

/** Video variant as an engine reports it (manifestloaded variants, tracks video, variantchange from/to). */
public data class EngineVideoTrack(
    val id: String,
    val width: Double? = null,
    val height: Double? = null,
    val bitrateKbps: Double? = null,
    /** RFC 6381 codecs string. */
    val codecs: String? = null,
    val frameRate: Double? = null,
    /** sdr, pq (HDR10, Dolby Vision PQ) or hlg. */
    val hdr: String? = null,
    val label: String? = null,
    /** True for the variant being rendered (when the engine knows it). */
    val active: Boolean? = null,
) {
    public fun toJson(): JsonObject {
        val m = LinkedHashMap<String, JsonElement>()
        m["id"] = JsonPrimitive(id)
        m.opt("width", width)
        m.opt("height", height)
        m.opt("bitrateKbps", bitrateKbps)
        m.opt("codecs", codecs)
        m.opt("frameRate", frameRate)
        m.opt("hdr", hdr)
        m.opt("label", label)
        m.opt("active", active)
        return JsonObject(m)
    }

    public companion object {
        /** Reads a track the way the TypeScript reference does (`typeof` checks); null when `id` is not a string. */
        public fun fromJson(e: JsonElement?): EngineVideoTrack? {
            val o = e as? JsonObject ?: return null
            return EngineVideoTrack(
                id = o["id"].asString() ?: return null,
                width = o["width"].asNumber(), height = o["height"].asNumber(), bitrateKbps = o["bitrateKbps"].asNumber(),
                codecs = o["codecs"].asString(), frameRate = o["frameRate"].asNumber(), hdr = o["hdr"].asString(),
                label = o["label"].asString(), active = o["active"].asBoolean(),
            )
        }
    }
}

/** Audio track as an engine reports it. */
public data class EngineAudioTrack(
    val id: String,
    /** BCP-47 tag. */
    val language: String? = null,
    val label: String? = null,
    /** main, description, commentary, alternate, dub … (DASH Role, HLS CHARACTERISTICS). */
    val kind: String? = null,
    val roles: List<String>? = null,
    val codecs: String? = null,
    val channels: Double? = null,
    /** Manifest default (DASH Role main, HLS DEFAULT=YES). */
    val isDefault: Boolean? = null,
    /** True for the selected track. */
    val active: Boolean? = null,
) {
    public fun toJson(): JsonObject {
        val m = LinkedHashMap<String, JsonElement>()
        m["id"] = JsonPrimitive(id)
        m.opt("language", language)
        m.opt("label", label)
        m.opt("kind", kind)
        m.opt("roles", roles)
        m.opt("codecs", codecs)
        m.opt("channels", channels)
        m.opt("default", isDefault)
        m.opt("active", active)
        return JsonObject(m)
    }

    public companion object {
        public fun fromJson(e: JsonElement?): EngineAudioTrack? {
            val o = e as? JsonObject ?: return null
            return EngineAudioTrack(
                id = o["id"].asString() ?: return null,
                language = o["language"].asString(), label = o["label"].asString(), kind = o["kind"].asString(), roles = o.strings("roles"),
                codecs = o["codecs"].asString(), channels = o["channels"].asNumber(), isDefault = o["default"].asBoolean(), active = o["active"].asBoolean(),
            )
        }
    }
}

/** Text track as an engine reports it. */
public data class EngineTextTrack(
    val id: String,
    val language: String? = null,
    val label: String? = null,
    /** subtitles, captions, descriptions, chapters, metadata, forced. */
    val kind: String? = null,
    val roles: List<String>? = null,
    /** Forced-narrative track (HLS FORCED=YES, DASH Role forced-subtitle). */
    val forced: Boolean? = null,
    val codecs: String? = null,
    val mimeType: String? = null,
    val isDefault: Boolean? = null,
    val active: Boolean? = null,
    /** Added with addTextTrack() or Source.textTracks. */
    val sideloaded: Boolean? = null,
) {
    public fun toJson(): JsonObject {
        val m = LinkedHashMap<String, JsonElement>()
        m["id"] = JsonPrimitive(id)
        m.opt("language", language)
        m.opt("label", label)
        m.opt("kind", kind)
        m.opt("roles", roles)
        m.opt("forced", forced)
        m.opt("codecs", codecs)
        m.opt("mimeType", mimeType)
        m.opt("default", isDefault)
        m.opt("active", active)
        m.opt("sideloaded", sideloaded)
        return JsonObject(m)
    }

    public companion object {
        public fun fromJson(e: JsonElement?): EngineTextTrack? {
            val o = e as? JsonObject ?: return null
            return EngineTextTrack(
                id = o["id"].asString() ?: return null,
                language = o["language"].asString(), label = o["label"].asString(), kind = o["kind"].asString(), roles = o.strings("roles"),
                forced = o["forced"].asBoolean(), codecs = o["codecs"].asString(), mimeType = o["mimeType"].asString(),
                isDefault = o["default"].asBoolean(), active = o["active"].asBoolean(), sideloaded = o["sideloaded"].asBoolean(),
            )
        }
    }
}

/** A track-list update: lists that are null are absent from the update (and kept by the player). */
public data class EngineTrackLists(
    val video: List<EngineVideoTrack>? = null,
    val audio: List<EngineAudioTrack>? = null,
    val text: List<EngineTextTrack>? = null,
)

/**
 * ABR constraints (§S2.1 setAbrConstraints, §S5.1 rule 4). Null means no limit. Caps apply after the algorithm;
 * maxWidth/maxHeight also carry capToViewport and data-saver caps.
 */
public data class AbrConstraints(
    val minBitrateKbps: Double? = null,
    val maxBitrateKbps: Double? = null,
    val minHeight: Double? = null,
    val maxHeight: Double? = null,
    val maxWidth: Double? = null,
    val maxFrameRate: Double? = null,
) {
    /** JSON form; [explicitNulls] writes absent limits as null (the player's effective caps), else omits them. */
    public fun toJson(explicitNulls: Boolean = true): JsonObject {
        val m = LinkedHashMap<String, JsonElement>()
        for ((k, v) in listOf("minBitrateKbps" to minBitrateKbps, "maxBitrateKbps" to maxBitrateKbps, "minHeight" to minHeight, "maxHeight" to maxHeight, "maxWidth" to maxWidth, "maxFrameRate" to maxFrameRate)) {
            if (v != null) m[k] = jsonNum(v) else if (explicitNulls) m[k] = kotlinx.serialization.json.JsonNull
        }
        return JsonObject(m)
    }

    public companion object {
        public val NONE: AbrConstraints = AbrConstraints()
    }
}

/** A pluggable ABR algorithm (capability customAbr, §S5.1). */
public interface AbrAlgorithm {
    public val id: String
    public val options: JsonObject? get() = null
}

// ---------------------------------------------------------------- network hooks

/** Request types of §S5 `request` events and filters. */
public object NetRequestTypes {
    public const val MANIFEST: String = "manifest"
    public const val INIT: String = "init"
    public const val SEGMENT: String = "segment"
    public const val LICENSE: String = "license"
    public const val CERTIFICATE: String = "certificate"
    public const val KEY: String = "key"
    public const val THUMBNAIL: String = "thumbnail"
    public const val OTHER: String = "other"
}

/** What a segment request holds. */
public data class SegmentInfo(val mediaType: String? = null, val startTime: Double? = null, val endTime: Double? = null, val trackId: String? = null)

/** A request an engine is about to send (§S5 RequestFilter input). */
public data class NetRequest(
    val type: String,
    val url: String,
    val method: String = "GET",
    val headers: Map<String, String> = emptyMap(),
    val body: ByteArray? = null,
    val segment: SegmentInfo? = null,
)

/** A response an engine received (§S5 ResponseFilter input). */
public data class NetResponse(
    val type: String,
    /** Final URL after redirects. */
    val url: String,
    val originalUrl: String? = null,
    val status: Int,
    val headers: Map<String, String> = emptyMap(),
    val body: ByteArray = ByteArray(0),
    val fromCache: Boolean? = null,
)

public fun interface RequestFilter {
    public suspend fun filter(r: NetRequest): NetRequest
}

public fun interface ResponseFilter {
    public suspend fun filter(r: NetResponse): NetResponse
}

// ---------------------------------------------------------------- DRM bridge (§S5, §S6)

/** Security level reported uniformly across key systems (§S6.3): hardware | hardware-crypto | software | unknown. */
public object SecurityLevels {
    public const val HARDWARE: String = "hardware"
    public const val HARDWARE_CRYPTO: String = "hardware-crypto"
    public const val SOFTWARE: String = "software"
    public const val UNKNOWN: String = "unknown"
}

/** One content-protection signal found in the manifest or the media (§S6.2). */
public data class ContentProtectionSignal(
    /** DASH-IF system ID (UUID, lower case, with or without the urn:uuid: prefix). */
    val systemId: String? = null,
    /** Key system name when the engine already knows it. */
    val keySystem: String? = null,
    /** Platform key-system string when the engine knows it (e.g. com.widevine.alpha). */
    val keySystemString: String? = null,
    /** HLS KEYFORMAT (§S6.2). */
    val keyFormat: String? = null,
    /** cenc, cbcs, cbcs-1-9 (ISO-BMFF), aes-128 / sample-aes (HLS). */
    val scheme: String? = null,
    val initDataType: String? = null,
    val initData: ByteArray? = null,
    /** Key IDs, lower-case hex without dashes. */
    val kids: List<String>? = null,
    /** License URL signalled by the manifest. */
    val licenseUrl: String? = null,
)

/** Media the selection probes with (§S6.3 "codecs of those variants"): full content types with codecs. */
public data class SelectionMedia(
    /** e.g. video/mp4; codecs="avc1.64001f" */
    val videoTypes: List<String> = emptyList(),
    val audioTypes: List<String> = emptyList(),
    /** Encryption schemes of the playable variants (cenc, cbcs, cbcs-1-9). */
    val schemes: List<String> = emptyList(),
    val initDataTypes: List<String> = emptyList(),
)

/** Result of key-system selection (§S6.3). */
public data class KeySystemSelection(
    val keySystem: String,
    /** Platform key-system string, e.g. com.widevine.alpha. */
    val cdmId: String,
    val robustnessVideo: String? = null,
    val robustnessAudio: String? = null,
    val encryptionScheme: String? = null,
    /** [SecurityLevels]. */
    val securityLevel: String? = null,
    val licenseUrl: String? = null,
    /** temporary | persistent-license. */
    val sessionType: String? = null,
    /** optional | required. */
    val persistentState: String? = null,
)

/** A CDM message the engine needs exchanged with a server (§S6.4). */
public class LicenseMessage(
    /** license | renewal | release | provisioning | individualization. */
    public val kind: String,
    public val keySystem: String,
    /** The CDM's request bytes (challenge). */
    public val message: ByteArray,
    public val sessionId: String? = null,
    /** License URL signalled by the content, used when the configuration has none (§S6.2 precedence). */
    public val url: String? = null,
    /** Key IDs of the session (lower-case hex), when known. */
    public val kids: List<String>? = null,
    /** FairPlay: the skd:// URI of the key (contentIdFrom, §S6.4 step 3). */
    public val contentId: String? = null,
)

/** A key request of HLS METHOD=AES-128 / SAMPLE-AES with KEYFORMAT identity (§S6.1 hls-aes-128). */
public data class KeyRequest(val url: String, val method: String = "GET", val headers: Map<String, String> = emptyMap())

public data class KeyStatus(
    /** Key ID, lower-case hex without dashes. */
    val kid: String,
    /** usable, expired, released, output-restricted, output-downscaled, status-pending, internal-error, usable-in-future. */
    val status: String,
    val keySystem: String? = null,
    val sessionId: String? = null,
)

/**
 * Implemented by the player's DRM manager, called by engines (§S5). Every request of the license pipeline (licences,
 * renewals, releases, server certificates, HLS AES-128 keys) goes through these methods, whatever the engine.
 */
public interface DrmBridge {
    /** §S6.3 selection: null when no protection is signalled; throws 4001 when no configured system is supported. */
    public suspend fun selectKeySystem(signals: List<ContentProtectionSignal>, media: SelectionMedia? = null): KeySystemSelection?

    /** Server certificate of the selected system (§S6.4 step 2): null when none is configured; 4002 on failure. */
    public suspend fun getServerCertificate(keySystem: String): ByteArray?

    /** License / renewal / release / provisioning exchange; throws an OpenPlayerException (4xxx, 7004, 7009). */
    public suspend fun exchange(msg: LicenseMessage): ByteArray
    public fun onKeyStatuses(statuses: List<KeyStatus>)

    /** HLS AES-128 key through the license pipeline as request type `key` (§S6.1); tokens and filters apply. P2. */
    public suspend fun fetchKey(req: KeyRequest): ByteArray = throw UnsupportedOperationException("fetchKey is part of the DRM phase (P2)")
}

// ---------------------------------------------------------------- load, snapshot, stats

/** Language and text preferences the engine applies at load (§S4.7 playback.*). */
public data class EnginePreferences(
    val audioLanguages: List<String> = emptyList(),
    val textLanguages: List<String> = emptyList(),
    /** off | forced-only | on. */
    val textTrackDefault: String = "forced-only",
)

/** A sideloaded text track (§S2.1 SideloadedTextTrack). */
public data class SideloadedTextTrack(
    val url: String,
    val language: String,
    /** subtitles | captions | descriptions | chapters. */
    val kind: String? = null,
    val label: String? = null,
    /** auto | webvtt | ttml | srt | ssa. */
    val format: String? = null,
    val forced: Boolean? = null,
    val offsetSec: Double? = null,
) {
    public fun toJson(): JsonObject {
        val m = LinkedHashMap<String, JsonElement>()
        m["url"] = JsonPrimitive(url)
        m["language"] = JsonPrimitive(language)
        m.opt("kind", kind)
        m.opt("label", label)
        m.opt("format", format)
        m.opt("forced", forced)
        m.opt("offsetSec", offsetSec)
        return JsonObject(m)
    }

    public companion object {
        public fun fromJson(e: JsonElement?): SideloadedTextTrack? {
            val o = e as? JsonObject ?: return null
            return SideloadedTextTrack(
                url = o["url"].asString() ?: return null,
                language = o["language"].asString() ?: return null,
                kind = o["kind"].asString(), label = o["label"].asString(), format = o["format"].asString(),
                forced = o["forced"].asBoolean(), offsetSec = o["offsetSec"].asNumber(),
            )
        }
    }
}

/** streaming.buffer with maxMemoryMB resolved by the key chain. */
public data class BufferSettings(
    val forwardGoalSec: Double? = null,
    val rebufferGoalSec: Double? = null,
    val backwardSec: Double? = null,
    val maxMemoryMB: Double? = null,
)

/** What `load()` gives the engine: the resolved source plus the settings that apply to it (§S5). */
public data class EngineLoadRequest(
    /** §S3 rule 14: attach to every event of this load. */
    val generation: Int,
    val url: String,
    /** Declared or detected format. */
    val format: String,
    /** MIME type when known (Source type, URL extension or Content-Type probe). */
    val mimeType: String? = null,
    /** Seconds; negative = offset back from the end (VOD) or the live edge (live); null = default. */
    val startPosition: Double?,
    /** The Source exactly as passed to load(). */
    val source: JsonObject,
    /**
     * Headers for manifest and segment requests (streaming.requestHeaders then Source.headers), macros expanded at
     * load(). Empty when the player installed a request filter that adds them per request (networkHooks engines).
     */
    val headers: Map<String, String> = emptyMap(),
    val preferences: EnginePreferences = EnginePreferences(),
    /** Effective ABR caps (configuration caps intersected with setAbrConstraints). */
    val abr: AbrConstraints = AbrConstraints.NONE,
    /** streaming.abr.algorithm. */
    val abrAlgorithm: String = "dynamic",
    /** streaming.abr.startBitrateKbps: null = "auto". */
    val startBitrateKbps: Double? = null,
    val buffer: BufferSettings = BufferSettings(),
    /** streaming.retry. */
    val retry: JsonObject = JsonObject(emptyMap()),
    /** streaming.lowLatency. */
    val lowLatency: JsonObject = JsonObject(emptyMap()),
    /** drm section merged with Source.drm (§S6.2), or null when empty. */
    val drm: JsonObject? = null,
    val textTracks: List<SideloadedTextTrack> = emptyList(),
    val muted: Boolean = false,
    val volume: Double = 1.0,
    val playbackRate: Double = 1.0,
)

public data class EngineLoadResult(
    val format: String,
    val isLive: Boolean,
    /** null for live or unknown. */
    val durationSec: Double?,
    val tracks: EngineTrackLists? = null,
)

/** Point-in-time view of the engine (§S5 snapshot). */
public data class EngineSnapshot(
    val position: Double = 0.0,
    /** null when unknown; +Infinity for live. */
    val durationSec: Double? = null,
    val buffered: List<TimeRange> = emptyList(),
    val seekable: TimeRange? = null,
    val rate: Double = 1.0,
    val volume: Double = 1.0,
    val muted: Boolean = false,
    /** Live latency in seconds, null for VOD. */
    val latencySec: Double? = null,
    /** ISO-8601 program date time of the current position, when the stream carries one. */
    val programDateTime: String? = null,
    val paused: Boolean = true,
    val ended: Boolean = false,
    /** Natural size of the rendered video, when known. */
    val videoWidth: Double? = null,
    val videoHeight: Double? = null,
) {
    public companion object {
        public val EMPTY: EngineSnapshot = EngineSnapshot()
    }
}

/** Engine statistics (§S5 stats). Unknown values are null. */
public data class EngineStats(
    val bandwidthKbps: Double? = null,
    val decodedFrames: Double? = null,
    val droppedFrames: Double? = null,
    val corruptedFrames: Double? = null,
    val variant: EngineVideoTrack? = null,
    val bytesDownloaded: Double? = null,
    val decoderName: String? = null,
    val bufferSec: Double? = null,
    val latencySec: Double? = null,
    /** Manifest request + parse time of the current load. */
    val manifestTimeMs: Double? = null,
) {
    public companion object {
        public val EMPTY: EngineStats = EngineStats()
    }
}

// ---------------------------------------------------------------- the adapter (§S5)

/** Engine-supplied rows of the platform mapping (schemas/errors/platform-mappings.json row format). */
public data class EngineMappingTable(val sources: List<MappingSource>, val rows: List<MappingRule>)

public data class EngineErrorMapping(
    /** OpenPlayer code, or null when the native error is ignored. */
    val code: Int?,
    /** Catalogue severity (escalated to fatal for 1002–1004 on manifests). */
    val severity: String,
    val via: String,
    val rule: String?,
)

/** Services the player gives an engine at attach(). */
public interface EngineServices {
    public val platform: PlatformServices

    /** The player's clock (virtual under the conformance harness). */
    public val clock: Clock

    /** The player's coroutine scope: its dispatcher is the player's thread ([PlatformServices.loop]). */
    public val scope: CoroutineScope

    /** Writes a log record in category `engine` (redaction applies). */
    public fun log(level: String, message: String, data: JsonObject? = null)

    /**
     * Maps a native error with the §S13.2 table (schemas/errors/platform-mappings.json, common rules first).
     * Engines whose source is not in the shared table pass their own `table` (same row format); its rows are
     * evaluated after the shared common rules. Returns null when the source or namespace is unknown.
     */
    public fun mapError(input: MapInput, table: EngineMappingTable? = null): EngineErrorMapping?

    /** Active configuration (read-only; sections streaming, playback, drm …). */
    public fun config(): JsonObject
}

/** An engine adapter (§S5). Optional members are the interfaces below. */
public interface EngineAdapter {
    public val id: String
    public val capabilities: EngineCapabilities

    /** Attaches to the platform view ([dev.openplayer.core.platform.DisplayService.mediaView]); null under the scripted engine. */
    public suspend fun attach(view: Any?, services: EngineServices)
    public suspend fun load(req: EngineLoadRequest): EngineLoadResult
    public suspend fun play()
    public fun pause()

    /** mode: accurate | fast. */
    public suspend fun seek(t: Double, mode: String)
    public fun setPlaybackRate(r: Double)
    public fun setVolume(v: Double)
    public fun setMuted(m: Boolean)

    /** A video track ID or "auto". */
    public fun selectVideo(id: String)
    public fun selectAudio(id: String)

    /** null = text off. */
    public fun selectText(id: String?)
    public fun setAbrConstraints(c: AbrConstraints)
    public fun setDrmBridge(b: DrmBridge)
    public fun snapshot(): EngineSnapshot
    public fun stats(): EngineStats
    public suspend fun unload()
    public suspend fun destroy()

    /** Subscribes to the engine's normalised events; returns the unsubscribe function. */
    public fun on(fn: (EngineEvent) -> Unit): () -> Unit
}

/** One step of the stall-recovery ladder (§S3 rule 3). Engines without it get the player's seek emulation. */
public interface RecoverableEngine {
    public suspend fun recover(step: RecoveryStep, attempt: Int)
}

/** Request/response filters on manifests and segments (capability networkHooks). */
public interface FilterableEngine {
    public fun setRequestFilter(f: RequestFilter?)
    public fun setResponseFilter(f: ResponseFilter?) {}
}

/** Engines that can add a sideloaded text track to the current load (§S2.1 addTextTrack). */
public interface SideloadingEngine {
    public suspend fun addTextTrack(t: SideloadedTextTrack): EngineTextTrack
}

/** Engines with a pluggable ABR algorithm (capability customAbr). */
public interface AbrAlgorithmEngine {
    public fun setAbrAlgorithm(a: AbrAlgorithm)
}

/** What the source resolver knows about a source when it picks an engine. */
public data class SourceInfo(
    val url: String,
    val format: String,
    val mimeType: String? = null,
    /** True when the source carries DRM settings or the manifest is known to be protected. */
    val protected: Boolean = false,
    val isLive: Boolean? = null,
)

/**
 * An engine registration: how the source resolver asks whether the engine can play a source, and how the player
 * creates its adapter (one adapter per player, created at first use).
 */
public interface EngineFactory {
    public val id: String
    public val capabilities: EngineCapabilities

    /**
     * Preference for a source: 0 = cannot play it. With playback.engine "auto" the engines are tried in descending
     * preference (registration order breaks ties). Conventions: 100 platform-native preferred path, 50
     * general-purpose engine, 10 last resort.
     */
    public suspend fun canPlay(info: SourceInfo, platform: PlatformServices): Double
    public fun create(): EngineAdapter
}

/** Reads a JSON array of tracks with [reader]; null when the member is not an array (absent from the update). */
public fun <T> readTrackList(e: JsonElement?, reader: (JsonElement?) -> T?): List<T>? = (e as? JsonArray)?.mapNotNull(reader)
