package dev.openplayer.engine.media3

import dev.openplayer.core.engine.EngineEvent
import dev.openplayer.core.util.Time
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * HLS `EXT-X-DATERANGE` (RFC 8216 §4.3.2.7, draft-pantos-hls-rfc8216bis) → §S5 `metadata {source: daterange}`. Media3
 * keeps the tags of a media playlist in `HlsMediaPlaylist.tags` without interpreting them; the engine reads them after
 * each playlist update (ANDROID-1: "HLS EXT-X-DATERANGE is read from HlsMediaPlaylist.tags … parsed by DateRangeParser").
 *
 * Exact rules (proposed for §S5, see the ANDROID-1 report):
 *  - One event per tag; a tag is emitted once per load (key: ID + START-DATE), when the playlist that carries it is
 *    loaded, ahead of its time, so consumers schedule it on the presentation timeline.
 *  - scheme: the CLASS attribute, else "urn:openplayer:hls:daterange"; id: ID; value: absent.
 *  - startTime: START-DATE minus the wall-clock time of presentation position 0 (the window start of a live stream,
 *    the EXT-X-PROGRAM-DATE-TIME of the first segment of a VOD stream), in seconds; endTime: END-DATE, else START-DATE +
 *    DURATION, else START-DATE + PLANNED-DURATION; utc: START-DATE as ISO-8601 UTC with milliseconds.
 *  - payload: every attribute of the tag as a JSON object of strings (quoted strings without the quotes; enumerated
 *    strings, decimals and hexadecimal sequences such as SCTE35-OUT as written).
 */
public object DateRangeParser {
    public const val TAG: String = "#EXT-X-DATERANGE:"
    public const val DEFAULT_SCHEME: String = "urn:openplayer:hls:daterange"

    public data class DateRange(
        val id: String,
        val cls: String?,
        /** START-DATE in epoch ms. */
        val startDateMs: Double,
        val endDateMs: Double?,
        val durationSec: Double?,
        val plannedDurationSec: Double?,
        val endOnNext: Boolean,
        /** Every attribute, name → value (quoted strings unquoted). */
        val attributes: Map<String, String>,
    ) {
        /** SCTE-35 splice_info_section of SCTE35-CMD/OUT/IN (hexadecimal sequence), when present. */
        val scte35Out: String? get() = attributes["SCTE35-OUT"]
        val scte35In: String? get() = attributes["SCTE35-IN"]
        val scte35Cmd: String? get() = attributes["SCTE35-CMD"]
    }

    /** Parses an attribute list (RFC 8216 §4.2): NAME=VALUE pairs separated by commas; quoted values may contain commas. */
    public fun attributes(list: String): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        var i = 0
        while (i < list.length) {
            while (i < list.length && (list[i] == ',' || list[i] == ' ')) i++
            val eq = list.indexOf('=', i)
            if (eq < 0) break
            val name = list.substring(i, eq).trim()
            var j = eq + 1
            val value: String
            if (j < list.length && list[j] == '"') {
                val close = list.indexOf('"', j + 1)
                if (close < 0) {
                    value = list.substring(j + 1)
                    j = list.length
                } else {
                    value = list.substring(j + 1, close)
                    j = close + 1
                }
            } else {
                val comma = list.indexOf(',', j)
                val end = if (comma < 0) list.length else comma
                value = list.substring(j, end).trim()
                j = end
            }
            if (name.isNotEmpty()) out[name] = value
            i = j
        }
        return out
    }

    /** Parses one tag line; null when it is not a well-formed EXT-X-DATERANGE (ID and START-DATE are required). */
    public fun parse(line: String): DateRange? {
        if (!line.startsWith(TAG)) return null
        val a = attributes(line.substring(TAG.length))
        val id = a["ID"] ?: return null
        val start = a["START-DATE"]?.let { Time.parseIso(it) } ?: return null
        return DateRange(
            id = id,
            cls = a["CLASS"],
            startDateMs = start,
            endDateMs = a["END-DATE"]?.let { Time.parseIso(it) },
            durationSec = a["DURATION"]?.toDoubleOrNull(),
            plannedDurationSec = a["PLANNED-DURATION"]?.toDoubleOrNull(),
            endOnNext = a["END-ON-NEXT"] == "YES",
            attributes = a,
        )
    }

    /** Every EXT-X-DATERANGE of a playlist's tags. */
    public fun parseAll(tags: List<String>): List<DateRange> = tags.mapNotNull { parse(it) }

    /** The §S5 metadata event of a date range; [zeroWallMs] is the wall-clock time of presentation position 0. */
    public fun toEvent(d: DateRange, zeroWallMs: Double): EngineEvent {
        val start = (d.startDateMs - zeroWallMs) / 1000.0
        val endMs = d.endDateMs ?: d.durationSec?.let { d.startDateMs + it * 1000.0 } ?: d.plannedDurationSec?.let { d.startDateMs + it * 1000.0 }
        val end = endMs?.let { (it - zeroWallMs) / 1000.0 }?.takeIf { it > start }
        val payload: JsonElement = JsonObject(d.attributes.mapValues { JsonPrimitive(it.value) })
        return EngineEvent.metadata(
            source = "daterange",
            scheme = d.cls ?: DEFAULT_SCHEME,
            startTime = start,
            id = d.id,
            endTime = end,
            utc = Time.isoMs(d.startDateMs),
            payload = payload,
        )
    }
}
