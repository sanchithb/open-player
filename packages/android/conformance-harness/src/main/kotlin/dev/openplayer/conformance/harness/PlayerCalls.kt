package dev.openplayer.conformance.harness

import dev.openplayer.core.engine.AbrConstraints
import dev.openplayer.core.engine.SideloadedTextTrack
import dev.openplayer.core.engine.TimeRange
import dev.openplayer.core.player.Player
import dev.openplayer.core.player.PlayerInternals
import dev.openplayer.core.player.Source
import dev.openplayer.core.util.JsNumber
import dev.openplayer.core.util.asArray
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.asNumber
import dev.openplayer.core.util.asString
import dev.openplayer.core.util.jsonNum
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** A public API method that this package does not offer (harness -32005). */
public class NotSupportedException(message: String) : Exception(message)

/** Not a public API method (harness -32004). */
public class UnknownMethodException(public val method: String, message: String) : Exception(message)

/**
 * `player.call`: maps a method name of §S2.1 (sub-APIs as `config.get`) and its JSON arguments onto the Kotlin API
 * (§S2.3), and the result back to JSON (undefined → null, non-finite numbers → null), as the Node agent's
 * HarnessPlayer.call does with JavaScript's dynamic dispatch. Arguments of a JSON type the typed API cannot take are
 * converted the way JavaScript would read them where the reference checks types (`=== true`, `String(v)`), or
 * rejected with the reference's own error through [PlayerInternals.callError].
 */
public object PlayerCalls {
    private val SUB_APIS = listOf("config", "drm", "overlays", "commands", "timeline", "thumbnails", "ads", "analytics", "captions", "liveTv", "offline", "diagnostics", "ui")
    private val PLAYER_METHODS = setOf(
        "load", "unload", "destroy", "play", "pause", "togglePlay", "seek", "seekBy", "seekToLive", "setPlaybackRate", "setVolume", "setMuted",
        "getPosition", "getDuration", "getSeekableRange", "getBufferedRanges", "getLiveLatency", "getProgramDateTime", "isLive", "isPlayingAd",
        "getPlaybackRate", "getVolume", "isMuted", "getVideoTracks", "getAudioTracks", "getTextTracks", "selectVideoTrack", "selectAudioTrack",
        "selectTextTrack", "setAbrConstraints", "addTextTrack", "setFullscreen", "setPictureInPicture", "setVideoRect", "getStats",
    )

    /** Method names of each sub-API (§S2.1 table). */
    private val SUB_METHODS: Map<String, List<String>> = mapOf(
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

    private val EMPTY = JsonObject(emptyMap())

    /** `String(v)` of a JSON argument as JavaScript writes it (undefined for a missing argument). */
    private fun jsString(e: JsonElement?): String = when (e) {
        null -> "undefined"
        is JsonNull -> "null"
        is JsonPrimitive -> if (e.isString) e.content else e.asNumber()?.let { JsNumber.toString(it) } ?: e.content
        is JsonArray -> e.joinToString(",") { if (it is JsonNull) "" else jsString(it) }
        is JsonObject -> "[object Object]"
    }

    /** `Number(v)` of a JSON argument. */
    private fun jsNumber(e: JsonElement?): Double = when (e) {
        null -> Double.NaN
        is JsonNull -> 0.0
        is JsonPrimitive -> e.asNumber() ?: e.asBoolean()?.let { if (it) 1.0 else 0.0 } ?: e.content.trim().let { if (it.isEmpty()) 0.0 else it.toDoubleOrNull() ?: Double.NaN }
        else -> Double.NaN
    }

    private fun obj(e: JsonElement?): JsonObject = e as? JsonObject ?: EMPTY

    private fun range(e: JsonElement?): TimeRange? = (e as? JsonObject)?.let { TimeRange(it["start"].asNumber() ?: Double.NaN, it["end"].asNumber() ?: Double.NaN) }

    private val UNIT: JsonElement = JsonNull

    public suspend fun invoke(player: Player, internals: PlayerInternals, method: String, args: JsonArray): JsonElement {
        val a0 = args.getOrNull(0)
        val a1 = args.getOrNull(1)
        when (method) {
            "state", "getState" -> return JsonPrimitive(player.state)
            "id" -> return JsonPrimitive(player.id)
            "destroy" -> {
                player.destroy()
                return UNIT
            }
        }
        val dot = method.indexOf('.')
        if (dot > 0) {
            val api = method.substring(0, dot)
            val name = method.substring(dot + 1)
            if (api !in SUB_APIS) throw UnknownMethodException(method, "$method is not a public API method (§S2.1)")
            if (api == "ui" && player.ui == null) throw NotSupportedException("ui is not available in this package (player.ui is null)")
            if (name !in (SUB_METHODS[api] ?: emptyList())) throw UnknownMethodException(method, "$method is not a public API method (§S2.1)")
            return subApi(player, internals, api, name, a0, a1)
        }
        if (method == "on" || method == "once") throw NotSupportedException("$method takes a listener function and cannot be called through the harness; use events.subscribe")
        if (method !in PLAYER_METHODS) throw UnknownMethodException(method, "$method is not a public API method (§S2.1)")
        return when (method) {
            "load" -> {
                player.load(Source(obj(a0)))
                UNIT
            }
            "unload" -> {
                player.unload()
                UNIT
            }
            "play" -> {
                player.play()
                UNIT
            }
            "pause" -> {
                player.pause()
                UNIT
            }
            "togglePlay" -> {
                player.togglePlay()
                UNIT
            }
            "seek" -> {
                val opts = obj(a1)
                if (a0.asNumber() == null && player.state != "destroyed") throw internals.callError(9010, "seek() needs a finite position, got ${jsString(a0)}")
                player.seek(a0.asNumber() ?: Double.NaN, opts["mode"].asString() ?: "accurate", opts["reason"].asString() ?: "api")
                UNIT
            }
            "seekBy" -> {
                player.seekBy(jsNumber(a0), a1.asString() ?: "api")
                UNIT
            }
            "seekToLive" -> {
                player.seekToLive()
                UNIT
            }
            "setPlaybackRate" -> {
                if (a0.asNumber() == null && player.state != "destroyed") throw internals.callError(9010, "invalid playback rate ${jsString(a0)}")
                player.setPlaybackRate(a0.asNumber() ?: Double.NaN)
                UNIT
            }
            "setVolume" -> {
                if (a0.asNumber() == null && player.state != "destroyed") throw internals.callError(9010, "invalid volume ${jsString(a0)}")
                player.setVolume(a0.asNumber() ?: Double.NaN)
                UNIT
            }
            "setMuted" -> {
                player.setMuted(a0.asBoolean() == true)
                UNIT
            }
            "getPosition" -> jsonNum(player.getPosition())
            "getDuration" -> jsonNum(player.getDuration())
            "getSeekableRange" -> player.getSeekableRange()?.toJson() ?: JsonNull
            "getBufferedRanges" -> JsonArray(player.getBufferedRanges().map { it.toJson() })
            "getLiveLatency" -> player.getLiveLatency()?.let { jsonNum(it) } ?: JsonNull
            "getProgramDateTime" -> player.getProgramDateTime()?.let { JsonPrimitive(it) } ?: JsonNull
            "isLive" -> JsonPrimitive(player.isLive())
            "isPlayingAd" -> JsonPrimitive(player.isPlayingAd())
            "getPlaybackRate" -> jsonNum(player.getPlaybackRate())
            "getVolume" -> jsonNum(player.getVolume())
            "isMuted" -> JsonPrimitive(player.isMuted())
            "getVideoTracks" -> JsonArray(player.getVideoTracks().map { it.toJson() })
            "getAudioTracks" -> JsonArray(player.getAudioTracks().map { it.toJson() })
            "getTextTracks" -> JsonArray(player.getTextTracks().map { it.toJson() })
            "selectVideoTrack" -> {
                player.selectVideoTrack(a0.asString() ?: jsString(a0))
                UNIT
            }
            "selectAudioTrack" -> {
                player.selectAudioTrack(a0.asString() ?: jsString(a0))
                UNIT
            }
            "selectTextTrack" -> {
                player.selectTextTrack(if (a0 == null || a0 is JsonNull) null else a0.asString() ?: jsString(a0))
                UNIT
            }
            "setAbrConstraints" -> {
                val c = obj(a0)
                player.setAbrConstraints(
                    AbrConstraints(
                        c["minBitrateKbps"].asNumber(), c["maxBitrateKbps"].asNumber(), c["minHeight"].asNumber(), c["maxHeight"].asNumber(),
                        c["maxWidth"].asNumber(), c["maxFrameRate"].asNumber(),
                    ),
                )
                UNIT
            }
            "addTextTrack" -> {
                val t = SideloadedTextTrack.fromJson(a0)
                if (t == null && player.state != "destroyed") throw internals.callError(9010, "addTextTrack() needs {url, language}")
                player.addTextTrack(t ?: SideloadedTextTrack("", "")).toJson()
            }
            "setFullscreen" -> {
                player.setFullscreen(a0.asBoolean() == true)
                UNIT
            }
            "setPictureInPicture" -> {
                player.setPictureInPicture(a0.asBoolean() == true)
                UNIT
            }
            "setVideoRect" -> {
                val r = obj(a0)
                player.setVideoRect(jsNumber(r["x"]), jsNumber(r["y"]), jsNumber(r["w"]), jsNumber(r["h"]))
                UNIT
            }
            "getStats" -> player.getStats().toJson()
            else -> throw UnknownMethodException(method, "$method is not a public API method (§S2.1)")
        }
    }

    private suspend fun subApi(p: Player, internals: PlayerInternals, api: String, name: String, a0: JsonElement?, a1: JsonElement?): JsonElement {
        val s = a0.asString() ?: jsString(a0)
        when (api) {
            "config" -> return when (name) {
                "get" -> p.config.get()
                "getLocks" -> JsonArray(p.config.getLocks().map { JsonPrimitive(it) })
                "configure" -> p.config.configure(obj(a0)).toJson()
                else -> JsonObject(mapOf("updated" to JsonPrimitive(p.config.refresh().updated)))
            }
            "overlays" -> return when (name) {
                "show" -> {
                    if (a0 !is JsonObject && p.state != "destroyed") throw internals.callError(6004, "overlays.show needs an overlay command object")
                    JsonObject(mapOf("id" to JsonPrimitive(p.overlays.show(obj(a0)).id)))
                }
                "update" -> {
                    p.overlays.update(s, obj(a1))
                    UNIT
                }
                "hide" -> {
                    p.overlays.hide(s)
                    UNIT
                }
                "clear" -> {
                    p.overlays.clear(a0 as? JsonObject)
                    UNIT
                }
                "list" -> JsonArray(p.overlays.list())
                else -> {
                    p.overlays.setAppScreen(s)
                    UNIT
                }
            }
            "diagnostics" -> return when (name) {
                "setLogLevel" -> {
                    p.diagnostics.setLogLevel(s)
                    UNIT
                }
                "getLogs" -> JsonArray(p.diagnostics.getLogs(a0.asNumber()).map { it.toJson() })
                "uploadLogs" -> {
                    val o = obj(a0)
                    JsonObject(mapOf("ticketId" to JsonPrimitive(p.diagnostics.uploadLogs(o["ticket"].asString(), o["since"].asString(), o["level"].asString()))))
                }
                else -> {
                    p.diagnostics.setStatsOverlay(a0.asBoolean() == true)
                    UNIT
                }
            }
        }
        // Sub-APIs of later phases: every method throws 9002 (the arguments are never read).
        when (api) {
            "drm" -> when (name) {
                "getKeySystem" -> p.drm.getKeySystem()
                "getSecurityLevel" -> p.drm.getSecurityLevel()
                "getHdcpLevel" -> p.drm.getHdcpLevel()
                "prefetchLicense" -> p.drm.prefetchLicense(Source(obj(a0)))
                "setRequestFilter" -> p.drm.setRequestFilter(null)
                "setResponseFilter" -> p.drm.setResponseFilter(null)
                "listOfflineLicenses" -> p.drm.listOfflineLicenses()
                else -> p.drm.removeOfflineLicense(s)
            }
            "commands" -> when (name) {
                "connect" -> p.commands.connect()
                "disconnect" -> p.commands.disconnect()
                "status" -> p.commands.status()
                "registerHandler" -> p.commands.registerHandler(s) {}
                "getInbox" -> p.commands.getInbox()
                "markRead" -> p.commands.markRead(s)
                else -> p.commands.deleteMessage(s)
            }
            "timeline" -> when (name) {
                "addMarker" -> p.timeline.addMarker(obj(a0))
                "addMarkers" -> p.timeline.addMarkers(a0.asArray()?.filterIsInstance<JsonObject>() ?: emptyList())
                "removeMarker" -> p.timeline.removeMarker(s)
                "getMarkers" -> p.timeline.getMarkers(range(a0))
                "getChapters" -> p.timeline.getChapters()
                "setSpoilerFree" -> p.timeline.setSpoilerFree(a0.asBoolean() == true)
                else -> p.timeline.setHeatmap(a0.asArray()?.mapNotNull { it.asNumber() } ?: emptyList())
            }
            "thumbnails" -> when (name) {
                "get" -> p.thumbnails.get(jsNumber(a0))
                else -> p.thumbnails.preload(range(a0) ?: TimeRange(0.0, 0.0))
            }
            "ads" -> when (name) {
                "setEnabled" -> p.ads.setEnabled(a0.asBoolean() == true)
                "scheduleBreak" -> p.ads.scheduleBreak(obj(a0))
                "getBreaks" -> p.ads.getBreaks()
                "skip" -> p.ads.skip()
                "clickThrough" -> p.ads.clickThrough()
                else -> p.ads.showPauseAd()
            }
            "analytics" -> when (name) {
                "track" -> p.analytics.track(s, a1 as? JsonObject)
                "setUser" -> p.analytics.setUser(a0.asString())
                "setGroups" -> p.analytics.setGroups(a0.asArray()?.mapNotNull { it.asString() } ?: emptyList())
                "setConsent" -> p.analytics.setConsent(obj(a0))
                else -> p.analytics.flush()
            }
            "captions" -> when (name) {
                "getStyle" -> p.captions.getStyle()
                "setStyle" -> p.captions.setStyle(obj(a0))
                "resetStyle" -> p.captions.resetStyle()
                else -> p.captions.getSystemStyle()
            }
            "liveTv" -> when (name) {
                "setChannels" -> p.liveTv.setChannels(a0.asArray()?.filterIsInstance<JsonObject>() ?: emptyList())
                "zap" -> p.liveTv.zap(s)
                "getEpg" -> p.liveTv.getEpg(s, range(a1) ?: TimeRange(0.0, 0.0))
                else -> p.liveTv.startOver()
            }
            "offline" -> when (name) {
                "download" -> p.offline.download(Source(obj(a0)), a1 as? JsonObject)
                "list" -> p.offline.list()
                "pause" -> p.offline.pause(s)
                "resume" -> p.offline.resume(s)
                "remove" -> p.offline.remove(s)
                else -> p.offline.renewLicense(s)
            }
            "ui" -> {
                val ui = p.ui ?: throw NotSupportedException("ui is not available in this package (player.ui is null)")
                when (name) {
                    "setTheme" -> ui.setTheme(obj(a0))
                    "setControls" -> ui.setControls(obj(a0))
                    "show" -> ui.show()
                    "hide" -> ui.hide()
                    "setLocale" -> ui.setLocale(s)
                    else -> ui.addSlot(s, a1 ?: JsonNull)
                }
            }
        }
        // The stubs above throw; a package that implements a later sub-API answers here with null.
        return UNIT
    }
}
