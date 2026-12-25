package dev.openplayer.core.player

import dev.openplayer.core.config.ConfigureResult
import dev.openplayer.core.config.TokenProvider
import dev.openplayer.core.engine.AbrConstraints
import dev.openplayer.core.engine.EngineFactory
import dev.openplayer.core.engine.SideloadedTextTrack
import dev.openplayer.core.engine.TimeRange
import dev.openplayer.core.platform.LogRecord
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The public API of §S2.1 and the events of §S2.2 in Kotlin (§S2.3 mapping; port of packages/js/core/src/player/api.ts):
 * asynchronous methods are `suspend fun`s, events are a `SharedFlow<PlayerEvent>` plus [Player.addListener], and
 * every failure is an [dev.openplayer.core.errors.OpenPlayerException]. Methods are called on the player's thread
 * (the main thread in an Android app; [dev.openplayer.core.platform.PlatformServices.loop]).
 *
 * Phase availability (methods not yet available throw OpenPlayerException 9002 FEATURE_UNSUPPORTED):
 *   Player (lifecycle, transport, getters, tracks, ABR caps), ConfigApi, DiagnosticsApi (except setStatsOverlay) and
 *   OverlayApi (show, hide, clear, list, setAppScreen) — P1 (ANDROID-1). DrmApi — P2. OverlayApi.update,
 *   CommandApi — P3. AnalyticsApi, DiagnosticsApi.setStatsOverlay — P4. TimelineApi, ThumbnailApi, CaptionsApi,
 *   ui — P5. AdsApi — P6. LiveTvApi, OfflineApi — P8. addTextTrack — P1 where the engine supports it.
 */

/** Removes a listener. */
public fun interface Unsubscribe {
    public fun unsubscribe()
}

/** A player event (§S2.2): its type and JSON payload. */
public data class PlayerEvent(val type: String, val data: JsonObject)

/** Java-friendly event listener (§S2.3 `addListener(PlayerListener)`). */
public fun interface PlayerListener {
    public fun onEvent(event: PlayerEvent)
}

/**
 * §S2.1 Source (schemas/api/source.schema.json). JSON-backed: the player treats a source as the document the
 * application passed (`loadstart {source}` repeats it), and the typed constructor builds that document.
 */
public class Source(public val json: JsonObject) {
    public constructor(
        url: String,
        type: String? = null,
        contentId: String? = null,
        channelId: String? = null,
        title: String? = null,
        isLive: Boolean? = null,
        startPosition: Double? = null,
        drm: JsonObject? = null,
        headers: Map<String, String>? = null,
        engine: String? = null,
        textTracks: List<SideloadedTextTrack>? = null,
        metadata: JsonObject? = null,
    ) : this(
        JsonObject(LinkedHashMap<String, JsonElement>().apply {
            put("url", JsonPrimitive(url))
            type?.let { put("type", JsonPrimitive(it)) }
            contentId?.let { put("contentId", JsonPrimitive(it)) }
            channelId?.let { put("channelId", JsonPrimitive(it)) }
            title?.let { put("title", JsonPrimitive(it)) }
            isLive?.let { put("isLive", JsonPrimitive(it)) }
            startPosition?.let { put("startPosition", jsonNum(it)) }
            drm?.let { put("drm", it) }
            headers?.let { h -> put("headers", JsonObject(h.mapValues { JsonPrimitive(it.value) })) }
            engine?.let { put("engine", JsonPrimitive(it)) }
            textTracks?.let { l -> put("textTracks", JsonArray(l.map { it.toJson() })) }
            metadata?.let { put("metadata", it) }
        }),
    )

    public val url: String? get() = json["url"].asString()
    public val type: String? get() = json["type"].asString()
    public val contentId: String? get() = json["contentId"].asString()
    public val channelId: String? get() = json["channelId"].asString()
    public val isLive: Boolean? get() = json["isLive"].asBoolean()
    public val startPosition: Double? get() = json["startPosition"].asNumber()
    public val engine: String? get() = json["engine"].asString()

    override fun toString(): String = "Source($json)"
}

/** A plugin (§S2.1 registerPlugin, §7 module 20); engine plugins contribute [EngineFactory] entries (§S5). */
public interface Plugin {
    /** What configuration `plugins[].name` refers to; a configuration naming a plugin that is not registered fails with 7007. */
    public val name: String
    public val version: String? get() = null
    public val engines: List<EngineFactory> get() = emptyList()

    /** Called once per player at create(), with the options of the configuration entries that name the plugin. */
    public suspend fun setup(ctx: PluginContext) {}

    /** Called at destroy(). */
    public suspend fun teardown() {}
}

public interface PluginContext {
    public val player: Player

    /** `options` of the configuration entry (plugins[]) naming this plugin; {} when none does. */
    public val options: JsonObject

    /** `id` of that entry, or the plugin name. */
    public val id: String
    public fun log(level: String, message: String, data: JsonObject? = null)

    /**
     * License-pipeline filters of the plugin (§S6.4 step 4): plugin request filters run in registration order before
     * the DrmApi filter; plugin response filters run after it.
     */
    public fun addDrmRequestFilter(fn: dev.openplayer.core.drm.DrmRequestFilter) {}
    public fun addDrmResponseFilter(fn: dev.openplayer.core.drm.DrmResponseFilter) {}
}

/** §S2.1 CreateOptions. */
public class CreateOptions(
    /** The configuration document (layer 5). */
    public val config: JsonObject? = null,
    /** A "https://…" URL or "bundle://path.json" of the main document, used instead of [config] when set. */
    public val configUrl: String? = null,
    public val configOverrides: JsonObject? = null,
    /** Referenced as ${token:<name>} (§S4.5). */
    public val tokenProviders: Map<String, TokenProvider> = emptyMap(),
    /** §S2.1 HostContext (schemas/api/host-context.schema.json). */
    public val host: JsonObject? = null,
    public val plugins: List<Plugin> = emptyList(),
    /** The platform view (a ViewGroup on Android); the platform package turns it into a DisplayService. */
    public val container: Any? = null,
)

// ---------------------------------------------------------------- tracks and stats

private fun opt(v: String?): JsonElement = v?.let { JsonPrimitive(it) } ?: JsonNull
private fun opt(v: Double?): JsonElement = v?.let { jsonNum(it) } ?: JsonNull

/** A video variant (§S2.1 getVideoTracks). */
public data class VideoTrack(
    val id: String,
    val width: Double?,
    val height: Double?,
    val bitrateKbps: Double?,
    val codecs: String?,
    val frameRate: Double?,
    /** sdr | pq | hlg. */
    val hdr: String?,
    val label: String?,
    /** The variant being rendered. */
    val active: Boolean,
) {
    public fun toJson(): JsonObject = JsonObject(
        linkedMapOf(
            "id" to JsonPrimitive(id), "width" to opt(width), "height" to opt(height), "bitrateKbps" to opt(bitrateKbps), "codecs" to opt(codecs),
            "frameRate" to opt(frameRate), "hdr" to opt(hdr), "label" to opt(label), "active" to JsonPrimitive(active),
        ),
    )
}

/** An audio track (§S2.1 getAudioTracks). */
public data class AudioTrack(
    val id: String,
    val language: String?,
    val label: String?,
    /** main, description, commentary, alternate, dub … */
    val kind: String,
    val roles: List<String>,
    val codecs: String?,
    val channels: Double?,
    val active: Boolean,
) {
    public fun toJson(): JsonObject = JsonObject(
        linkedMapOf(
            "id" to JsonPrimitive(id), "language" to opt(language), "label" to opt(label), "kind" to JsonPrimitive(kind),
            "roles" to JsonArray(roles.map { JsonPrimitive(it) }), "codecs" to opt(codecs), "channels" to opt(channels), "active" to JsonPrimitive(active),
        ),
    )
}

/** A text track (§S2.1 getTextTracks). */
public data class TextTrack(
    val id: String,
    val language: String?,
    val label: String?,
    /** subtitles, captions, descriptions, chapters, metadata. */
    val kind: String,
    /** Forced-narrative track. */
    val forced: Boolean,
    val sideloaded: Boolean,
    val active: Boolean,
) {
    public fun toJson(): JsonObject = JsonObject(
        linkedMapOf(
            "id" to JsonPrimitive(id), "language" to opt(language), "label" to opt(label), "kind" to JsonPrimitive(kind),
            "forced" to JsonPrimitive(forced), "sideloaded" to JsonPrimitive(sideloaded), "active" to JsonPrimitive(active),
        ),
    )
}

/** §S2.1 getStats(): engine statistics plus the player's own counters. Unknown values are null. */
public data class PlaybackStats(
    val engine: String?,
    val format: String?,
    val state: String,
    val sessionId: String?,
    val position: Double,
    val durationSec: Double?,
    val bufferSec: Double?,
    val bandwidthKbps: Double?,
    val variant: VideoTrack?,
    val decodedFrames: Double?,
    val droppedFrames: Double?,
    val bytesDownloaded: Double?,
    val liveLatencySec: Double?,
    /** Startup time of the current source (play intent → first frame), null before the first frame. */
    val startupMs: Double?,
    /** Rebuffering events (cause rebuffer) and their total duration in the current source. */
    val rebufferCount: Int,
    val rebufferMs: Double,
    val playbackRate: Double,
    val volume: Double,
    val muted: Boolean,
    /** Auto-retry attempts made for the current content (§S13.4). */
    val retryAttempts: Int,
) {
    public fun toJson(): JsonObject = JsonObject(
        linkedMapOf(
            "engine" to opt(engine), "format" to opt(format), "state" to JsonPrimitive(state), "sessionId" to opt(sessionId),
            "position" to jsonNum(position), "durationSec" to opt(durationSec), "bufferSec" to opt(bufferSec), "bandwidthKbps" to opt(bandwidthKbps),
            "variant" to (variant?.toJson() ?: JsonNull), "decodedFrames" to opt(decodedFrames), "droppedFrames" to opt(droppedFrames),
            "bytesDownloaded" to opt(bytesDownloaded), "liveLatencySec" to opt(liveLatencySec), "startupMs" to opt(startupMs),
            "rebufferCount" to JsonPrimitive(rebufferCount), "rebufferMs" to jsonNum(rebufferMs), "playbackRate" to jsonNum(playbackRate),
            "volume" to jsonNum(volume), "muted" to JsonPrimitive(muted), "retryAttempts" to JsonPrimitive(retryAttempts),
        ),
    )
}

// ---------------------------------------------------------------- sub-APIs (§S2.1 table)

/** Result of [ConfigApi.refresh] (§S2.1: `refresh()` → `{updated}`). */
public data class RefreshResult(public val updated: Boolean)

/** Handle of an overlay shown with [OverlayApi.show] (§S2.1: `show(cmd)` → handle). */
public data class OverlayHandle(public val id: String)

public interface ConfigApi {
    /** The configuration including deferred values. */
    public fun get(): JsonObject
    public fun configure(patch: JsonObject): ConfigureResult

    /** Fetches layer 6 again and re-resolves layers 1–9 (§S4.3); `updated` tells whether a remote layer was applied. */
    public suspend fun refresh(): RefreshResult
    public fun getLocks(): List<String>
}

/** P2: every method throws 9002 in P1. */
public interface DrmApi {
    public fun getKeySystem(): String?
    public fun getSecurityLevel(): String?
    public suspend fun getHdcpLevel(): String?
    public suspend fun prefetchLicense(source: Source)
    public fun setRequestFilter(fn: (suspend (JsonObject) -> JsonObject)?)
    public fun setResponseFilter(fn: (suspend (JsonObject) -> JsonObject)?)
    public suspend fun listOfflineLicenses(): List<JsonObject>
    public suspend fun removeOfflineLicense(id: String)
}

/** show/hide/clear/list/setAppScreen: P1 (core scheduler); update: P3. */
public interface OverlayApi {
    /** Shows an overlay command (§S7); returns its handle. */
    public suspend fun show(cmd: JsonObject): OverlayHandle
    public suspend fun update(id: String, patch: JsonObject)
    public suspend fun hide(id: String)
    public suspend fun clear(filter: JsonObject? = null)
    public fun list(): List<JsonObject>

    /** player, menu, epg, settings, other (recorded in proofs, §S7.13). */
    public fun setAppScreen(name: String)
}

/** P3. */
public interface CommandApi {
    public suspend fun connect()
    public suspend fun disconnect()
    public fun status(): JsonObject
    public fun registerHandler(type: String, fn: (JsonObject) -> Unit): Unsubscribe
    public suspend fun getInbox(): List<JsonObject>
    public suspend fun markRead(id: String)
    public suspend fun deleteMessage(id: String)
}

/** P5. */
public interface TimelineApi {
    public fun addMarker(m: JsonObject)
    public fun addMarkers(ms: List<JsonObject>)
    public fun removeMarker(id: String)
    public fun getMarkers(range: TimeRange? = null): List<JsonObject>
    public fun getChapters(): List<JsonObject>
    public fun setSpoilerFree(on: Boolean)
    public fun setHeatmap(bins: List<Double>)
}

/** P5. */
public interface ThumbnailApi {
    public suspend fun get(time: Double): JsonObject?
    public suspend fun preload(range: TimeRange)
}

/** P6. */
public interface AdsApi {
    public fun setEnabled(on: Boolean)
    public fun scheduleBreak(b: JsonObject)
    public fun getBreaks(): List<JsonObject>
    public suspend fun skip()
    public suspend fun clickThrough()
    public suspend fun showPauseAd()
}

/** P4. */
public interface AnalyticsApi {
    public fun track(name: String, props: JsonObject? = null)
    public fun setUser(id: String?)
    public fun setGroups(groups: List<String>)
    public fun setConsent(state: JsonObject)
    public suspend fun flush()
}

/** P5. */
public interface CaptionsApi {
    public fun getStyle(): JsonObject
    public fun setStyle(style: JsonObject)
    public fun resetStyle()
    public suspend fun getSystemStyle(): JsonObject?
}

/** P8. */
public interface LiveTvApi {
    public fun setChannels(list: List<JsonObject>)

    /** A channel ID, "next" or "prev". */
    public suspend fun zap(channelId: String)
    public suspend fun getEpg(channelId: String, range: TimeRange): List<JsonObject>
    public suspend fun startOver()
}

/** P8. */
public interface OfflineApi {
    public suspend fun download(source: Source, opts: JsonObject? = null): String
    public suspend fun list(): List<JsonObject>
    public suspend fun pause(id: String)
    public suspend fun resume(id: String)
    public suspend fun remove(id: String)
    public suspend fun renewLicense(id: String)
}

/** P1, except setStatsOverlay (P4/P5). */
public interface DiagnosticsApi {
    /** trace | debug | info | warn | error | fatal; anything else throws 9010. */
    public fun setLogLevel(level: String)

    /** The newest [n] stored records (all when null). */
    public fun getLogs(n: Double? = null): List<LogRecord>

    /** POSTs a diagnostics bundle to logging.remote.url; throws 9002 when it is not configured (§S11). Returns the ticket ID. */
    public suspend fun uploadLogs(ticket: String? = null, since: String? = null, level: String? = null): String
    public fun setStatsOverlay(on: Boolean)
}

/** P5; `player.ui` is null until then. */
public interface UiApi {
    public fun setTheme(tokens: JsonObject)
    public fun setControls(layout: JsonObject)
    public fun show()
    public fun hide()
    public fun setLocale(tag: String)
    public fun addSlot(slot: String, component: Any)
}

/** §S2.1 Player. Methods throw OpenPlayerException 9010 on a destroyed player (destroy() excepted). */
public interface Player {
    public val id: String

    /** §S3 state: idle, loading, ready, playing, paused, buffering, seeking, ended, stopped, error, destroyed. */
    public val state: String

    /** Every player event (§S2.2), including those emitted during create() (replayed to late collectors only through the harness hooks). */
    public val events: SharedFlow<PlayerEvent>

    /** Adds a listener called synchronously for every event; failures are logged (category plugin). */
    public fun addListener(listener: PlayerListener): Unsubscribe

    /** Returns at `ready` (§S3 rule 9); throws the fatal error, 9009 when superseded, 9010 on a destroyed player. */
    public suspend fun load(source: Source)
    public suspend fun unload()
    public suspend fun destroy()

    /** Returns when the state next becomes `playing`; throws 9005, 9009 or the fatal error. */
    public suspend fun play()
    public fun pause()
    public fun togglePlay()

    /** mode: accurate | fast; reason: a §S2.1 SeekMethod. */
    public suspend fun seek(position: Double, mode: String = "accurate", reason: String = "api")
    public suspend fun seekBy(deltaSec: Double, reason: String = "api")
    public suspend fun seekToLive()
    public fun setPlaybackRate(rate: Double)
    public fun setVolume(v: Double)
    public fun setMuted(m: Boolean)
    public fun getPosition(): Double

    /** +Infinity for live. */
    public fun getDuration(): Double
    public fun getSeekableRange(): TimeRange?
    public fun getBufferedRanges(): List<TimeRange>
    public fun getLiveLatency(): Double?
    public fun getProgramDateTime(): String?
    public fun isLive(): Boolean
    public fun isPlayingAd(): Boolean
    public fun getPlaybackRate(): Double
    public fun getVolume(): Double
    public fun isMuted(): Boolean
    public fun getVideoTracks(): List<VideoTrack>
    public fun getAudioTracks(): List<AudioTrack>
    public fun getTextTracks(): List<TextTrack>

    /** A video track ID or "auto". */
    public fun selectVideoTrack(id: String)
    public fun selectAudioTrack(id: String)

    /** null = text off. */
    public fun selectTextTrack(id: String?)
    public fun setAbrConstraints(c: AbrConstraints)
    public suspend fun addTextTrack(t: SideloadedTextTrack): TextTrack
    public suspend fun setFullscreen(on: Boolean)
    public suspend fun setPictureInPicture(on: Boolean)

    /** Hardware-plane engines only; 9002 elsewhere. */
    public fun setVideoRect(x: Double, y: Double, w: Double, h: Double)
    public val config: ConfigApi
    public val drm: DrmApi
    public val overlays: OverlayApi
    public val commands: CommandApi
    public val timeline: TimelineApi
    public val thumbnails: ThumbnailApi
    public val ads: AdsApi
    public val analytics: AnalyticsApi
    public val captions: CaptionsApi
    public val liveTv: LiveTvApi
    public val offline: OfflineApi
    public val diagnostics: DiagnosticsApi
    public val ui: UiApi?
    public fun getStats(): PlaybackStats
}
