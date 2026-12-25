package dev.openplayer.engine.media3

import androidx.annotation.OptIn
import androidx.media3.common.Metadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.metadata.emsg.EventMessage
import androidx.media3.extractor.metadata.id3.PrivFrame
import androidx.media3.extractor.metadata.id3.TextInformationFrame
import androidx.media3.extractor.metadata.scte35.SpliceNullCommand
import dev.openplayer.core.util.Time
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** In-band metadata → §S5 `metadata` events: HLS EXT-X-DATERANGE, emsg/EventStream, ID3 and SCTE-35. */
@OptIn(UnstableApi::class)
@RunWith(RobolectricTestRunner::class)
class MetadataTest {
    @Test
    fun `daterange attributes keep quoted commas and hexadecimal SCTE-35`() {
        val line = "#EXT-X-DATERANGE:ID=\"ad-1\",CLASS=\"com.example.ad\",START-DATE=\"2026-12-18T10:00:10.000Z\",DURATION=15.5," +
            "X-COMMENT=\"a, b\",SCTE35-OUT=0xFC302000000000000000FFF00F05000000017FEFFE00A4CB80C0000000000000"
        val d = DateRangeParser.parse(line)!!
        assertEquals("ad-1", d.id)
        assertEquals("com.example.ad", d.cls)
        assertEquals(15.5, d.durationSec!!, 0.0)
        assertEquals("a, b", d.attributes["X-COMMENT"])
        assertEquals("0xFC302000000000000000FFF00F05000000017FEFFE00A4CB80C0000000000000", d.scte35Out)
        val zero = Time.parseIso("2026-12-18T10:00:00.000Z")!!
        val ev = DateRangeParser.toEvent(d, zero)
        assertEquals("metadata", ev.type)
        assertEquals("daterange", ev.string("source"))
        assertEquals("com.example.ad", ev.string("scheme"))
        assertEquals("ad-1", ev.string("id"))
        assertEquals(10.0, ev.number("startTime")!!, 1e-9)
        assertEquals(25.5, ev.number("endTime")!!, 1e-9)
        assertEquals("2026-12-18T10:00:10.000Z", ev.string("utc"))
    }

    @Test
    fun `daterange without CLASS uses the default scheme and END-DATE wins over DURATION`() {
        val d = DateRangeParser.parse("#EXT-X-DATERANGE:ID=\"x\",START-DATE=\"2026-12-18T10:00:00Z\",END-DATE=\"2026-12-18T10:00:30Z\",DURATION=5")!!
        val ev = DateRangeParser.toEvent(d, Time.parseIso("2026-12-18T09:59:00Z")!!)
        assertEquals(DateRangeParser.DEFAULT_SCHEME, ev.string("scheme"))
        assertEquals(60.0, ev.number("startTime")!!, 1e-9)
        assertEquals(90.0, ev.number("endTime")!!, 1e-9)
        assertNull(DateRangeParser.parse("#EXT-X-DATERANGE:CLASS=\"no-id\""))
        assertNull(DateRangeParser.parse("#EXT-X-PROGRAM-DATE-TIME:2026-12-18T10:00:00Z"))
        assertEquals(1, DateRangeParser.parseAll(listOf("#EXTM3U", "#EXT-X-DATERANGE:ID=\"y\",START-DATE=\"2026-12-18T10:00:00Z\"")).size)
    }

    @Test
    fun `emsg, ID3 and SCTE-35 entries`() {
        val emsg = EventMessage("urn:example:overlay", "1", 2000, 42, "{\"text\":\"hi\"}".toByteArray())
        val txxx = TextInformationFrame("TXXX", "dev.openplayer.overlay", listOf("payload"))
        val priv = PrivFrame("com.apple.streaming.transportStreamTimestamp", byteArrayOf(0, 0, 0, 1))
        val metadata = Metadata(12_000_000L, emsg, txxx, priv, SpliceNullCommand())
        val events = MetadataBridge.events(metadata, 12.0, { t -> Time.isoMs(1_000_000.0 + t * 1000) })
        assertEquals(listOf("emsg", "id3", "id3", "scte35"), events.map { it.string("source") })
        val e = events[0]
        assertEquals("urn:example:overlay", e.string("scheme"))
        assertEquals("1", e.string("value"))
        assertEquals("42", e.string("id"))
        assertEquals(14.0, e.number("endTime")!!, 1e-9)
        assertEquals("eyJ0ZXh0IjoiaGkifQ==", e.string("payload"))
        assertEquals("1970-01-01T00:16:52.000Z", e.string("utc"))
        assertEquals("TXXX", events[1].string("scheme"))
        assertEquals("dev.openplayer.overlay", events[1].string("value"))
        assertEquals("payload", events[1].string("payload"))
        assertEquals("AAAAAQ==", events[2].string("payload"))
        assertEquals(MetadataBridge.SCTE35_SCHEME, events[3].string("scheme"))
        assertEquals("splice_null", (events[3]["payload"] as kotlinx.serialization.json.JsonObject)["command"].toString().trim('"'))
        val fromMpd = MetadataBridge.events(Metadata(emsg), 1.0, { null }) { true }
        assertEquals("eventstream", fromMpd.single().string("source"))
    }
}
