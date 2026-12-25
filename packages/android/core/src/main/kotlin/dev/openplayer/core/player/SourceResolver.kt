package dev.openplayer.core.player

import dev.openplayer.core.engine.EngineFactory
import dev.openplayer.core.engine.MediaFormats
import dev.openplayer.core.engine.SourceInfo
import dev.openplayer.core.platform.KeyChain
import dev.openplayer.core.platform.PlatformServices
import dev.openplayer.core.util.asString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * SourceResolver (§7 module 4; port of packages/js/core/src/player/source-resolver.ts): format detection (§S2.1
 * Source.type "auto") and engine choice (§S5, playback.engine resolved with the §S1 key chain).
 *
 * Format detection, in order: the declared Source.type (anything but "auto"); the URL scheme (udp:// → mpegts-udp,
 * rtp:// → rtp, rtsp:// and rtsps:// → rtsp, file:, content:, pkg: → local); the path extension of the URL without
 * query and fragment (.mpd → dash; .m3u8, .m3u → hls; …/.ism/Manifest and .isml/Manifest → mss; .mp4 .m4v .m4a .mp3
 * .webm .ogg … → progressive); then the Content-Type of a HEAD response, when a probe is available
 * (application/dash+xml → dash; application/vnd.apple.mpegurl, application/x-mpegurl, audio/mpegurl, audio/x-mpegurl
 * → hls; application/vnd.ms-sstr+xml → mss; any video or audio type → progressive); anything else is progressive.
 *
 * Engine choice: Source.engine (when not "auto") names the only engine; otherwise playback.engine, resolved with the
 * key chain, is "auto", one engine ID or an ordered list. "auto" (alone or inside a list) expands to the registered
 * engines in descending [EngineFactory.canPlay] preference, registration order breaking ties, without repeating
 * engines already listed. Engines that are not registered are skipped (logged); engines whose canPlay() is 0 count
 * as a 2002 failure and the next one is tried.
 */
public object SourceResolver {
    public val FORMAT_MIME: Map<String, String> = mapOf(
        MediaFormats.DASH to "application/dash+xml",
        MediaFormats.HLS to "application/x-mpegurl",
        MediaFormats.MSS to "application/vnd.ms-sstr+xml",
    )

    private val PROGRESSIVE_EXT: Map<String, String> = mapOf(
        "mp4" to "video/mp4", "m4v" to "video/mp4", "m4a" to "audio/mp4", "mp4a" to "audio/mp4", "mov" to "video/quicktime",
        "webm" to "video/webm", "weba" to "audio/webm", "mkv" to "video/x-matroska", "ogv" to "video/ogg", "ogg" to "audio/ogg", "oga" to "audio/ogg",
        "opus" to "audio/ogg", "mp3" to "audio/mpeg", "aac" to "audio/aac", "flac" to "audio/flac", "wav" to "audio/wav", "ts" to "video/mp2t",
    )

    public data class Detected(val format: String, val mimeType: String? = null, val via: String)

    private fun pathOf(url: String): String = url.split("#")[0].split("?")[0].lowercase()

    private val SCHEME = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*):")

    /** Scheme in lower case ("https"), or "" for relative URLs. */
    public fun schemeOf(url: String): String = SCHEME.find(url)?.groupValues?.get(1)?.lowercase() ?: ""

    /** Format from the URL alone (scheme, then extension); null when undecided. */
    public fun formatFromUrl(url: String): Pair<String, String?>? {
        val scheme = schemeOf(url)
        if (scheme == "udp") return MediaFormats.MPEGTS_UDP to "video/mp2t"
        if (scheme == "rtp") return MediaFormats.RTP to "video/mp2t"
        if (scheme == "rtsp" || scheme == "rtsps") return MediaFormats.RTSP to null
        if (scheme == "file" || scheme == "content" || scheme == "pkg") return MediaFormats.LOCAL to null
        val path = pathOf(url)
        if (path.endsWith(".mpd")) return MediaFormats.DASH to FORMAT_MIME.getValue(MediaFormats.DASH)
        if (path.endsWith(".m3u8") || path.endsWith(".m3u")) return MediaFormats.HLS to FORMAT_MIME.getValue(MediaFormats.HLS)
        if (Regex("\\.isml?/manifest$").containsMatchIn(path)) return MediaFormats.MSS to FORMAT_MIME.getValue(MediaFormats.MSS)
        val ext = Regex("\\.([a-z0-9]+)$").find(path)?.groupValues?.get(1)
        if (ext != null) PROGRESSIVE_EXT[ext]?.let { return MediaFormats.PROGRESSIVE to it }
        if (scheme == "data" || scheme == "blob") return MediaFormats.PROGRESSIVE to null
        return null
    }

    /** Format from a Content-Type value; null when it says nothing. */
    public fun formatFromMime(contentType: String?): String? {
        if (contentType.isNullOrEmpty()) return null
        val t = contentType.split(";")[0].trim().lowercase()
        return when {
            t == "application/dash+xml" -> MediaFormats.DASH
            t == "application/vnd.apple.mpegurl" || t == "application/x-mpegurl" || t == "audio/mpegurl" || t == "audio/x-mpegurl" -> MediaFormats.HLS
            t == "application/vnd.ms-sstr+xml" -> MediaFormats.MSS
            t.startsWith("video/") || t.startsWith("audio/") -> MediaFormats.PROGRESSIVE
            else -> null
        }
    }

    /** Detects the format of a source; [probeContentType] is the HEAD probe (null: no network probe). */
    public suspend fun detectFormat(url: String, type: String?, probeContentType: (suspend (String) -> String?)? = null): Detected {
        if (type != null && type != "auto") {
            val fromUrl = formatFromUrl(url)
            val mime = FORMAT_MIME[type] ?: (if (fromUrl != null && fromUrl.first == type) fromUrl.second else null)
            return Detected(type, mime, "declared")
        }
        formatFromUrl(url)?.let { return Detected(it.first, it.second, "url") }
        val scheme = schemeOf(url)
        if (probeContentType != null && (scheme == "http" || scheme == "https")) {
            try {
                val ct = probeContentType(url)
                val f = formatFromMime(ct)
                if (f != null) {
                    val mime = if (f == MediaFormats.PROGRESSIVE) (ct ?: "").split(";")[0].trim() else FORMAT_MIME[f]
                    return Detected(f, mime, "content-type")
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                // a failed probe leaves the default
            }
        }
        return Detected(MediaFormats.PROGRESSIVE, null, "default")
    }

    /** Normalises a ConfigEngineChoice ("auto", an ID or a list) to a list. */
    public fun engineChoiceList(choice: JsonElement?): List<String> {
        choice.asString()?.let { if (it.isNotEmpty()) return listOf(it) }
        if (choice is JsonArray) return choice.mapNotNull { it.asString()?.takeIf { s -> s.isNotEmpty() } }
        return listOf("auto")
    }

    /** The engine choice for a source: Source.engine, else playback.engine resolved with the key chain. */
    public fun engineChoice(source: JsonObject, playback: JsonObject, chain: List<String>): List<String> {
        val e = source["engine"].asString()
        if (!e.isNullOrEmpty() && e != "auto") return listOf(e)
        val map = playback["engine"]
        val resolved = if (map is JsonObject) KeyChain.resolveMap(map, chain) else map
        return engineChoiceList(resolved ?: kotlinx.serialization.json.JsonPrimitive("auto"))
    }

    public data class EngineOrder(
        val candidates: List<EngineFactory>,
        /** Engines named by the choice but not registered. */
        val unknown: List<String>,
        /** Engines that declared they cannot play the source (canPlay 0). */
        val rejected: List<String>,
    )

    /** Orders the registered engines for a source (see the object rules). */
    public suspend fun orderEngines(choice: List<String>, factories: List<EngineFactory>, info: SourceInfo, platform: PlatformServices): EngineOrder {
        val prefs = HashMap<String, Double>()
        for (f in factories) {
            val p = try {
                f.canPlay(info, platform)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                0.0
            }
            prefs[f.id] = if (p.isFinite() && p > 0) p else 0.0
        }
        val byId = factories.associateBy { it.id }
        val out = mutableListOf<EngineFactory>()
        val unknown = mutableListOf<String>()
        val rejected = mutableListOf<String>()
        fun push(f: EngineFactory) {
            if (f in out || f.id in rejected) return
            if ((prefs[f.id] ?: 0.0) <= 0) {
                rejected.add(f.id)
                return
            }
            out.add(f)
        }
        for (id in choice) {
            if (id == "auto") {
                val auto = factories.withIndex().map { Triple(it.value, it.index, prefs[it.value.id] ?: 0.0) }.filter { it.third > 0 }
                    .sortedWith(compareByDescending<Triple<EngineFactory, Int, Double>> { it.third }.thenBy { it.second })
                for (a in auto) if (a.first.id !in choice) push(a.first)
                continue
            }
            val f = byId[id]
            if (f == null) {
                if (id !in unknown) unknown.add(id)
                continue
            }
            push(f)
        }
        return EngineOrder(out, unknown, rejected)
    }
}
