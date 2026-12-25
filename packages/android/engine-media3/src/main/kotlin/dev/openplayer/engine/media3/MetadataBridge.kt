package dev.openplayer.engine.media3

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Metadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.metadata.emsg.EventMessage
import androidx.media3.extractor.metadata.id3.ApicFrame
import androidx.media3.extractor.metadata.id3.BinaryFrame
import androidx.media3.extractor.metadata.id3.CommentFrame
import androidx.media3.extractor.metadata.id3.GeobFrame
import androidx.media3.extractor.metadata.id3.Id3Frame
import androidx.media3.extractor.metadata.id3.PrivFrame
import androidx.media3.extractor.metadata.id3.TextInformationFrame
import androidx.media3.extractor.metadata.id3.UrlLinkFrame
import androidx.media3.extractor.metadata.scte35.PrivateCommand
import androidx.media3.extractor.metadata.scte35.SpliceCommand
import androidx.media3.extractor.metadata.scte35.SpliceInsertCommand
import androidx.media3.extractor.metadata.scte35.SpliceNullCommand
import androidx.media3.extractor.metadata.scte35.SpliceScheduleCommand
import androidx.media3.extractor.metadata.scte35.TimeSignalCommand
import dev.openplayer.core.engine.EngineEvent
import dev.openplayer.core.util.Encoding
import dev.openplayer.core.util.jsonNum
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Media3 timed metadata (MetadataOutput / Player.Listener.onMetadata) → §S5 `metadata` events (ANDROID-1 "Metadata"):
 * `EventMessage` (DASH emsg boxes and MPD EventStreams), `Id3Frame` (HLS/TS/progressive ID3) and SCTE-35 `SpliceCommand`s
 * (MPEG-TS splice_info_section). Other entries (HLS variant info, MP4 metadata) are not timed events and are skipped.
 *
 * Exact rules (proposed for §S5, see the ANDROID-1 report; the TypeScript Shaka adapter uses the same emsg and ID3 forms):
 *  - startTime: the entry's presentation time (Metadata.presentationTimeUs) on the player's timeline, else the playback
 *    position when the entry is delivered; utc when the wall-clock time of position 0 is known.
 *  - emsg / eventstream: scheme schemeIdUri, value, id (decimal), endTime = startTime + durationMs when known, payload =
 *    base64 of messageData. An EventMessage is `eventstream` when the current DASH manifest declares an EventStream with
 *    its schemeIdUri and value (Media3 delivers both as EventMessage), otherwise `emsg`.
 *  - id3: scheme = the frame ID (TXXX, PRIV, TIT2 …), value = description (TXXX, WXXX, COMM, GEOB) or owner (PRIV), payload =
 *    the text (one value) or the list of texts (TextInformationFrame), the URL (W***), the comment text, or base64 of binary
 *    data (PRIV, GEOB, APIC, unknown frames).
 *  - scte35: scheme "urn:scte:scte35:2013:bin" (the binary splice_info_section Media3 decoded), id = splice_event_id when
 *    the command has one, payload = the decoded command as JSON ({command: splice_insert | time_signal | splice_null |
 *    splice_schedule | private, …} with times in seconds).
 */
@OptIn(UnstableApi::class)
public object MetadataBridge {
    public const val SCTE35_SCHEME: String = "urn:scte:scte35:2013:bin"

    /** Converts every timed entry of [metadata]; [isEventStream] tells whether an EventMessage comes from the MPD. */
    public fun events(metadata: Metadata, startTime: Double, utc: (Double) -> String?, isEventStream: (EventMessage) -> Boolean = { false }): List<EngineEvent> {
        val out = mutableListOf<EngineEvent>()
        for (i in 0 until metadata.length()) {
            val ev = when (val e = metadata.get(i)) {
                is EventMessage -> eventMessage(e, startTime, utc(startTime), isEventStream(e))
                is Id3Frame -> id3(e, startTime, utc(startTime))
                is SpliceCommand -> scte35(e, startTime, utc(startTime))
                else -> null
            }
            if (ev != null) out.add(ev)
        }
        return out
    }

    public fun eventMessage(e: EventMessage, startTime: Double, utc: String?, fromManifest: Boolean): EngineEvent {
        val end = if (e.durationMs != C.TIME_UNSET && e.durationMs > 0) startTime + e.durationMs / 1000.0 else null
        return EngineEvent.metadata(
            source = if (fromManifest) "eventstream" else "emsg",
            scheme = e.schemeIdUri,
            value = e.value,
            id = e.id.toString(),
            startTime = startTime,
            endTime = end,
            utc = utc,
            payload = JsonPrimitive(Encoding.base64(e.messageData)),
        )
    }

    public fun id3(f: Id3Frame, startTime: Double, utc: String?): EngineEvent {
        var value: String? = null
        val payload: JsonElement = when (f) {
            is TextInformationFrame -> {
                value = f.description
                if (f.values.size == 1) JsonPrimitive(f.values[0]) else JsonArray(f.values.map { JsonPrimitive(it) })
            }
            is UrlLinkFrame -> {
                value = f.description
                JsonPrimitive(f.url)
            }
            is CommentFrame -> {
                value = f.description
                JsonPrimitive(f.text)
            }
            is PrivFrame -> {
                value = f.owner
                JsonPrimitive(Encoding.base64(f.privateData))
            }
            is GeobFrame -> {
                value = f.description
                JsonPrimitive(Encoding.base64(f.data))
            }
            is ApicFrame -> {
                value = f.description
                JsonPrimitive(Encoding.base64(f.pictureData))
            }
            is BinaryFrame -> JsonPrimitive(Encoding.base64(f.data))
            else -> JsonNull
        }
        return EngineEvent.metadata(source = "id3", scheme = f.id, value = value, startTime = startTime, utc = utc, payload = payload)
    }

    private fun us(v: Long): JsonElement = if (v == C.TIME_UNSET) JsonNull else jsonNum(v / 1_000_000.0)

    public fun scte35(c: SpliceCommand, startTime: Double, utc: String?): EngineEvent {
        val m = LinkedHashMap<String, JsonElement>()
        var id: String? = null
        when (c) {
            is SpliceInsertCommand -> {
                id = c.spliceEventId.toString()
                m["command"] = JsonPrimitive("splice_insert")
                m["spliceEventId"] = JsonPrimitive(c.spliceEventId)
                m["cancel"] = JsonPrimitive(c.spliceEventCancelIndicator)
                m["outOfNetwork"] = JsonPrimitive(c.outOfNetworkIndicator)
                m["programSplice"] = JsonPrimitive(c.programSpliceFlag)
                m["spliceImmediate"] = JsonPrimitive(c.spliceImmediateFlag)
                m["ptsTime"] = us(c.programSplicePlaybackPositionUs)
                m["breakDuration"] = us(c.breakDurationUs)
                m["autoReturn"] = JsonPrimitive(c.autoReturn)
                m["uniqueProgramId"] = JsonPrimitive(c.uniqueProgramId)
                m["availNum"] = JsonPrimitive(c.availNum)
                m["availsExpected"] = JsonPrimitive(c.availsExpected)
            }
            is TimeSignalCommand -> {
                m["command"] = JsonPrimitive("time_signal")
                m["ptsTime"] = us(c.playbackPositionUs)
            }
            is SpliceNullCommand -> m["command"] = JsonPrimitive("splice_null")
            is SpliceScheduleCommand -> {
                m["command"] = JsonPrimitive("splice_schedule")
                m["events"] = JsonArray(
                    c.events.map { e ->
                        JsonObject(
                            linkedMapOf(
                                "spliceEventId" to JsonPrimitive(e.spliceEventId), "cancel" to JsonPrimitive(e.spliceEventCancelIndicator),
                                "outOfNetwork" to JsonPrimitive(e.outOfNetworkIndicator), "utcSpliceTime" to JsonPrimitive(e.utcSpliceTime),
                                "breakDuration" to us(e.breakDurationUs), "autoReturn" to JsonPrimitive(e.autoReturn),
                            ),
                        )
                    },
                )
            }
            is PrivateCommand -> {
                m["command"] = JsonPrimitive("private")
                m["identifier"] = JsonPrimitive(c.identifier)
                m["commandBytes"] = JsonPrimitive(Encoding.base64(c.commandBytes))
            }
            else -> m["command"] = JsonPrimitive(c.javaClass.simpleName)
        }
        return EngineEvent.metadata(source = "scte35", scheme = SCTE35_SCHEME, id = id, startTime = startTime, utc = utc, payload = JsonObject(m))
    }
}
