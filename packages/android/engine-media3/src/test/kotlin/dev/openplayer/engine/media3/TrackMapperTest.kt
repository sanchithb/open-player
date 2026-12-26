package dev.openplayer.engine.media3

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import com.google.common.collect.ImmutableList
import dev.openplayer.core.engine.AbrConstraints
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Media3 Tracks → the §S5 track lists (the shape of conformance/streams dash-clear-vod), selection and ABR caps. */
@OptIn(UnstableApi::class)
@RunWith(RobolectricTestRunner::class)
class TrackMapperTest {
    private fun video(id: String, w: Int, h: Int, bitrate: Int, codecs: String) =
        Format.Builder().setId(id).setSampleMimeType(MimeTypes.VIDEO_H264).setCodecs(codecs).setWidth(w).setHeight(h).setAverageBitrate(bitrate).setPeakBitrate(bitrate).setFrameRate(30f).build()

    private fun group(type: Int, id: String, vararg formats: Format, selected: Int = -1): Tracks.Group {
        val g = TrackGroup(id, *formats)
        return Tracks.Group(g, formats.size > 1, IntArray(formats.size) { C.FORMAT_HANDLED }, BooleanArray(formats.size) { it == selected }).also { require(it.type == type) }
    }

    private val tracks = Tracks(
        ImmutableList.of(
            group(C.TRACK_TYPE_VIDEO, "0", video("0", 1280, 720, 2_512_589, "avc1.64001f"), video("1", 854, 480, 1_204_919, "avc1.4d401f"), video("2", 640, 360, 601_213, "avc1.42c01e"), selected = 2),
            group(
                C.TRACK_TYPE_AUDIO, "1",
                Format.Builder().setId("3").setSampleMimeType(MimeTypes.AUDIO_AAC).setCodecs("mp4a.40.2").setLanguage("en").setLabel("English").setChannelCount(2).setRoleFlags(C.ROLE_FLAG_MAIN).build(),
                selected = 0,
            ),
            group(
                C.TRACK_TYPE_AUDIO, "2",
                Format.Builder().setId("4").setSampleMimeType(MimeTypes.AUDIO_AAC).setCodecs("mp4a.40.2").setLanguage("hi").setLabel("Hindi").setChannelCount(2).setRoleFlags(C.ROLE_FLAG_DUB).build(),
            ),
            group(
                C.TRACK_TYPE_TEXT, "3",
                Format.Builder().setId("subtitles-en").setSampleMimeType(MimeTypes.TEXT_VTT).setLanguage("en").setLabel("English").setRoleFlags(C.ROLE_FLAG_SUBTITLE).build(),
            ),
            group(
                C.TRACK_TYPE_TEXT, "4",
                Format.Builder().setId("forced-en").setSampleMimeType(MimeTypes.TEXT_VTT).setLanguage("en").setLabel("English (forced)").setSelectionFlags(C.SELECTION_FLAG_FORCED).build(),
            ),
        ),
    )

    @Test
    fun `lists name video streams by representation and audio and text tracks by group`() {
        val l = TrackMapper.lists(tracks)
        assertEquals(listOf("0", "1", "2"), l.video!!.map { it.id })
        val v = l.video!![0]
        assertEquals(1280.0, v.width!!, 0.0)
        assertEquals(720.0, v.height!!, 0.0)
        assertEquals(2512.589, v.bitrateKbps!!, 1e-9)
        assertEquals("avc1.64001f", v.codecs)
        assertEquals(30.0, v.frameRate!!, 0.0)
        assertEquals(listOf(false, false, true), l.video!!.map { it.active })
        assertEquals(listOf("1", "2"), l.audio!!.map { it.id })
        assertEquals(listOf("main", "dub"), l.audio!!.map { it.kind })
        assertEquals(listOf("en", "hi"), l.audio!!.map { it.language })
        assertEquals(listOf(true, false), l.audio!!.map { it.active })
        assertEquals(2.0, l.audio!![0].channels!!, 0.0)
        assertEquals(listOf("3", "4"), l.text!!.map { it.id })
        assertEquals(listOf(false, true), l.text!!.map { it.forced })
        assertEquals(listOf("subtitles", "subtitles"), l.text!!.map { it.kind })
        assertTrue("forced-subtitle" in l.text!![1].roles!!)
    }

    @Test
    fun `the active video track is the variant being played, not every track of an adaptive selection`() {
        val ladder = arrayOf(video("0", 1280, 720, 2_512_589, "avc1.64001f"), video("1", 854, 480, 1_204_919, "avc1.4d401f"), video("2", 640, 360, 601_213, "avc1.42c01e"))
        val adaptive = Tracks(ImmutableList.of(Tracks.Group(TrackGroup("0", *ladder), true, IntArray(3) { C.FORMAT_HANDLED }, BooleanArray(3) { true })))
        // Before the first downstream format nothing is known to play.
        assertEquals(listOf(false, false, false), TrackMapper.lists(adaptive).video!!.map { it.active })
        assertEquals(listOf(false, true, false), TrackMapper.lists(adaptive, "1").video!!.map { it.active })
        // A fixed selection (one selected track) names the variant.
        assertEquals(listOf(false, false, true), TrackMapper.lists(tracks).video!!.map { it.active })
    }

    @Test
    fun `capToViewport sets or clears the viewport`() {
        val base = TrackSelectionParameters.DEFAULT
        val capped = TrackMapper.withViewport(base, true, 1680, 945)
        assertEquals(1680, capped.viewportWidth)
        assertEquals(945, capped.viewportHeight)
        assertFalse(capped.viewportOrientationMayChange)
        val off = TrackMapper.withViewport(capped, false, 1680, 945)
        assertEquals(Int.MAX_VALUE, off.viewportWidth)
        assertEquals(Int.MAX_VALUE, off.viewportHeight)
        // Unknown view size: the parameters stay as they are (Media3's default is the physical display).
        assertEquals(capped, TrackMapper.withViewport(capped, true, null, null))
    }

    @Test
    fun `selection overrides and finds tracks by ID`() {
        val base = TrackSelectionParameters.DEFAULT
        val (g, i) = TrackMapper.findVideo(tracks, "1")!!
        assertEquals(1, i)
        val p = TrackMapper.selectVideo(base, g, i)
        assertEquals(1, p.overrides.size)
        assertEquals(0, TrackMapper.autoVideo(p).overrides.size)
        val hi = TrackMapper.findGroup(tracks, C.TRACK_TYPE_AUDIO, "2")!!
        assertEquals("hi", hi.getTrackFormat(0).language)
        val off = TrackMapper.disableText(base)
        assertTrue(C.TRACK_TYPE_TEXT in off.disabledTrackTypes)
        assertFalse(C.TRACK_TYPE_TEXT in TrackMapper.selectGroup(off, C.TRACK_TYPE_TEXT, TrackMapper.findGroup(tracks, C.TRACK_TYPE_TEXT, "3")!!).disabledTrackTypes)
        assertEquals("2", TrackMapper.videoIdOf(tracks, video("2", 640, 360, 601_213, "avc1.42c01e")))
    }

    @Test
    fun `ABR caps become video constraints`() {
        val base = TrackSelectionParameters.DEFAULT
        val p = TrackMapper.withCaps(base, AbrConstraints(maxBitrateKbps = 1500.0, maxHeight = 480.0, minHeight = 240.0, maxFrameRate = 30.0))
        assertEquals(1_500_000, p.maxVideoBitrate)
        assertEquals(480, p.maxVideoHeight)
        assertEquals(Int.MAX_VALUE, p.maxVideoWidth)
        assertEquals(240, p.minVideoHeight)
        assertEquals(30, p.maxVideoFrameRate)
        val cleared = TrackMapper.withCaps(p, AbrConstraints())
        assertEquals(Int.MAX_VALUE, cleared.maxVideoBitrate)
        assertEquals(Int.MAX_VALUE, cleared.maxVideoHeight)
        val l = TrackMapper.lists(tracks)
        assertTrue(TrackMapper.violates(l.video!![0], AbrConstraints(maxHeight = 480.0)))
        assertFalse(TrackMapper.violates(l.video!![2], AbrConstraints(maxHeight = 480.0)))
    }
}
