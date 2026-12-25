package dev.openplayer.core.player

import dev.openplayer.core.engine.TimeRange
import dev.openplayer.core.errors.OpenPlayerException
import kotlinx.serialization.json.JsonObject

/**
 * Sub-APIs whose phase has not been reached (§S2.1 table; port of packages/js/core/src/player/unsupported.ts): they
 * exist with their full shape so applications compile against the final API, and every method throws
 * OpenPlayerException 9002 FEATURE_UNSUPPORTED with a message naming the phase that brings it.
 */
public object SubApiPhases {
    public const val DRM: String = "P2 (ANDROID-2)"
    public const val OVERLAYS_UPDATE: String = "P3 (ANDROID-3)"
    public const val COMMANDS: String = "P3 (ANDROID-3)"
    public const val ANALYTICS: String = "P4 (ANDROID-4)"
    public const val STATS_OVERLAY: String = "P4/P5 (ANDROID-4, ANDROID-5)"
    public const val TIMELINE: String = "P5 (ANDROID-5)"
    public const val THUMBNAILS: String = "P5 (ANDROID-5)"
    public const val CAPTIONS: String = "P5 (ANDROID-5)"
    public const val UI: String = "P5 (ANDROID-5)"
    public const val ADS: String = "P6 (ANDROID-6)"
    public const val LIVE_TV: String = "P8 (ANDROID-8)"
    public const val OFFLINE: String = "P8 (ANDROID-8)"
}

/** Builds the not-yet-available sub-APIs; [raise] creates the 9002 error. */
internal class UnsupportedApis(private val raise: (String) -> OpenPlayerException) {
    private fun fail(api: String, method: String, phase: String): Nothing = throw raise("$api.$method() is not available yet: $phase")

    val drm: DrmApi = object : DrmApi {
        private val p = SubApiPhases.DRM
        override fun getKeySystem(): String? = fail("drm", "getKeySystem", p)
        override fun getSecurityLevel(): String? = fail("drm", "getSecurityLevel", p)
        override suspend fun getHdcpLevel(): String? = fail("drm", "getHdcpLevel", p)
        override suspend fun prefetchLicense(source: Source): Unit = fail("drm", "prefetchLicense", p)
        override fun setRequestFilter(fn: (suspend (JsonObject) -> JsonObject)?): Unit = fail("drm", "setRequestFilter", p)
        override fun setResponseFilter(fn: (suspend (JsonObject) -> JsonObject)?): Unit = fail("drm", "setResponseFilter", p)
        override suspend fun listOfflineLicenses(): List<JsonObject> = fail("drm", "listOfflineLicenses", p)
        override suspend fun removeOfflineLicense(id: String): Unit = fail("drm", "removeOfflineLicense", p)
    }

    val commands: CommandApi = object : CommandApi {
        private val p = SubApiPhases.COMMANDS
        override suspend fun connect(): Unit = fail("commands", "connect", p)
        override suspend fun disconnect(): Unit = fail("commands", "disconnect", p)
        override fun status(): JsonObject = fail("commands", "status", p)
        override fun registerHandler(type: String, fn: (JsonObject) -> Unit): Unsubscribe = fail("commands", "registerHandler", p)
        override suspend fun getInbox(): List<JsonObject> = fail("commands", "getInbox", p)
        override suspend fun markRead(id: String): Unit = fail("commands", "markRead", p)
        override suspend fun deleteMessage(id: String): Unit = fail("commands", "deleteMessage", p)
    }

    val timeline: TimelineApi = object : TimelineApi {
        private val p = SubApiPhases.TIMELINE
        override fun addMarker(m: JsonObject): Unit = fail("timeline", "addMarker", p)
        override fun addMarkers(ms: List<JsonObject>): Unit = fail("timeline", "addMarkers", p)
        override fun removeMarker(id: String): Unit = fail("timeline", "removeMarker", p)
        override fun getMarkers(range: TimeRange?): List<JsonObject> = fail("timeline", "getMarkers", p)
        override fun getChapters(): List<JsonObject> = fail("timeline", "getChapters", p)
        override fun setSpoilerFree(on: Boolean): Unit = fail("timeline", "setSpoilerFree", p)
        override fun setHeatmap(bins: List<Double>): Unit = fail("timeline", "setHeatmap", p)
    }

    val thumbnails: ThumbnailApi = object : ThumbnailApi {
        private val p = SubApiPhases.THUMBNAILS
        override suspend fun get(time: Double): JsonObject? = fail("thumbnails", "get", p)
        override suspend fun preload(range: TimeRange): Unit = fail("thumbnails", "preload", p)
    }

    val ads: AdsApi = object : AdsApi {
        private val p = SubApiPhases.ADS
        override fun setEnabled(on: Boolean): Unit = fail("ads", "setEnabled", p)
        override fun scheduleBreak(b: JsonObject): Unit = fail("ads", "scheduleBreak", p)
        override fun getBreaks(): List<JsonObject> = fail("ads", "getBreaks", p)
        override suspend fun skip(): Unit = fail("ads", "skip", p)
        override suspend fun clickThrough(): Unit = fail("ads", "clickThrough", p)
        override suspend fun showPauseAd(): Unit = fail("ads", "showPauseAd", p)
    }

    val analytics: AnalyticsApi = object : AnalyticsApi {
        private val p = SubApiPhases.ANALYTICS
        override fun track(name: String, props: JsonObject?): Unit = fail("analytics", "track", p)
        override fun setUser(id: String?): Unit = fail("analytics", "setUser", p)
        override fun setGroups(groups: List<String>): Unit = fail("analytics", "setGroups", p)
        override fun setConsent(state: JsonObject): Unit = fail("analytics", "setConsent", p)
        override suspend fun flush(): Unit = fail("analytics", "flush", p)
    }

    val captions: CaptionsApi = object : CaptionsApi {
        private val p = SubApiPhases.CAPTIONS
        override fun getStyle(): JsonObject = fail("captions", "getStyle", p)
        override fun setStyle(style: JsonObject): Unit = fail("captions", "setStyle", p)
        override fun resetStyle(): Unit = fail("captions", "resetStyle", p)
        override suspend fun getSystemStyle(): JsonObject? = fail("captions", "getSystemStyle", p)
    }

    val liveTv: LiveTvApi = object : LiveTvApi {
        private val p = SubApiPhases.LIVE_TV
        override fun setChannels(list: List<JsonObject>): Unit = fail("liveTv", "setChannels", p)
        override suspend fun zap(channelId: String): Unit = fail("liveTv", "zap", p)
        override suspend fun getEpg(channelId: String, range: TimeRange): List<JsonObject> = fail("liveTv", "getEpg", p)
        override suspend fun startOver(): Unit = fail("liveTv", "startOver", p)
    }

    val offline: OfflineApi = object : OfflineApi {
        private val p = SubApiPhases.OFFLINE
        override suspend fun download(source: Source, opts: JsonObject?): String = fail("offline", "download", p)
        override suspend fun list(): List<JsonObject> = fail("offline", "list", p)
        override suspend fun pause(id: String): Unit = fail("offline", "pause", p)
        override suspend fun resume(id: String): Unit = fail("offline", "resume", p)
        override suspend fun remove(id: String): Unit = fail("offline", "remove", p)
        override suspend fun renewLicense(id: String): Unit = fail("offline", "renewLicense", p)
    }

    companion object {
        /** Method names of each sub-API (§S2.1 table); the harness maps `<api>.<method>` with them. */
        val METHODS: Map<String, List<String>> = mapOf(
            "config" to listOf("get", "configure", "refresh", "getLocks"),
            "drm" to listOf("getKeySystem", "getSecurityLevel", "getHdcpLevel", "prefetchLicense", "setRequestFilter", "setResponseFilter", "listOfflineLicenses", "removeOfflineLicense"),
            "overlays" to listOf("show", "update", "hide", "clear", "list", "setAppScreen"),
            "commands" to listOf("connect", "disconnect", "status", "registerHandler", "getInbox", "markRead", "deleteMessage"),
            "timeline" to listOf("addMarker", "addMarkers", "removeMarker", "getMarkers", "getChapters", "setSpoilerFree", "setHeatmap"),
            "thumbnails" to listOf("get", "preload"),
            "ads" to listOf("setEnabled", "scheduleBreak", "getBreaks", "skip", "clickThrough", "showPauseAd"),
            "analytics" to listOf("track", "setUser", "setGroups", "setConsent", "flush"),
            "captions" to listOf("getStyle", "setStyle", "resetStyle", "getSystemStyle"),
            "liveTv" to listOf("setChannels", "zap", "getEpg", "startOver"),
            "offline" to listOf("download", "list", "pause", "resume", "remove", "renewLicense"),
            "diagnostics" to listOf("setLogLevel", "getLogs", "uploadLogs", "setStatsOverlay"),
            "ui" to listOf("setTheme", "setControls", "show", "hide", "setLocale", "addSlot"),
        )
    }
}
