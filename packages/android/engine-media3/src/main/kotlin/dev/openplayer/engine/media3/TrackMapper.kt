package dev.openplayer.engine.media3

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import dev.openplayer.core.engine.AbrConstraints
import dev.openplayer.core.engine.EngineAudioTrack
import dev.openplayer.core.engine.EngineTextTrack
import dev.openplayer.core.engine.EngineTrackLists
import dev.openplayer.core.engine.EngineVideoTrack

/**
 * Media3 [Tracks] ↔ the engine track lists of §S5, track selection and ABR caps (§S2.1 track rules, §S5.1 rule 4).
 *
 * Exact rules (proposed for the Android track, see the ANDROID-1 report):
 *  - Video tracks are the video formats (variants) of every video group; an ID names the video stream: the format's
 *    `id` (DASH Representation@id, HLS variant) when it is unique, else "<group id>/<track index>". IDs are stable for a
 *    loaded source (Media3 keeps the period's groups for the life of the source).
 *  - The active video track is the variant being played: the one of the last downstream video format ([lists]
 *    `playingVideoId`); before the first one, the selected track when the group's selection holds exactly one (a fixed
 *    selection). Media3 reports every track of an adaptive selection as selected, so none of them is active then.
 *  - Audio and text tracks are groups (adaptation sets / renditions): ID = TrackGroup.id; one entry per group whatever its
 *    bitrate ladder; language, label, codecs and channels of its first format; kind from the role flags (main, description,
 *    commentary, alternate, dub; text: captions for CAPTION/DESCRIBES_MUSIC_AND_SOUND, else subtitles); forced from
 *    SELECTION_FLAG_FORCED or the forced-subtitle role; default from SELECTION_FLAG_DEFAULT; active = selected.
 *  - Selecting an audio/text track overrides its type with the whole group; text null disables the text type; video "auto"
 *    clears the video override, a video ID overrides its group with that one format (audio selection is kept).
 *  - ABR caps: maxBitrateKbps/minBitrateKbps → max/minVideoBitrate (bps), maxWidth/maxHeight → maxVideoSize, minHeight →
 *    minVideoSize(0, h), maxFrameRate → maxVideoFrameRate. Absent caps clear the limit.
 *  - streaming.abr.capToViewport (§S5.1 rule 4): true → the viewport is the view size × device pixel ratio in physical
 *    pixels (Media3 keeps every rung up to the smallest one that fills it: the next rung up is allowed); false → no
 *    viewport constraint. With an unknown view size, Media3's default (the physical display size) stays.
 */
@OptIn(UnstableApi::class)
public object TrackMapper {
    private fun groupId(g: Tracks.Group, index: Int): String = g.mediaTrackGroup.id.ifEmpty { "group-$index" }

    /** Video track ID of a format in its group (see the object rules). */
    public fun videoTrackId(format: Format, group: String, trackIndex: Int, unique: Set<String>): String {
        val id = format.id
        return if (!id.isNullOrEmpty() && id in unique) id else "$group/$trackIndex"
    }

    public fun hdrOf(f: Format): String? {
        val transfer = f.colorInfo?.colorTransfer ?: return null
        return when (transfer) {
            C.COLOR_TRANSFER_ST2084 -> "pq"
            C.COLOR_TRANSFER_HLG -> "hlg"
            C.COLOR_TRANSFER_SDR, C.COLOR_TRANSFER_GAMMA_2_2, C.COLOR_TRANSFER_LINEAR -> "sdr"
            else -> null
        }
    }

    private fun positive(v: Int): Double? = if (v == Format.NO_VALUE || v <= 0) null else v.toDouble()
    private fun positive(v: Float): Double? = if (v == Format.NO_VALUE.toFloat() || v <= 0f) null else v.toDouble()

    public fun videoTrack(f: Format, id: String, active: Boolean): EngineVideoTrack = EngineVideoTrack(
        id = id,
        width = positive(f.width),
        height = positive(f.height),
        bitrateKbps = (if (f.bitrate != Format.NO_VALUE) f.bitrate else f.peakBitrate).takeIf { it != Format.NO_VALUE && it > 0 }?.let { it / 1000.0 },
        codecs = f.codecs,
        frameRate = positive(f.frameRate),
        hdr = hdrOf(f),
        label = f.label,
        active = active,
    )

    public fun audioKind(roles: Int): String = when {
        roles and C.ROLE_FLAG_DESCRIBES_VIDEO != 0 -> "description"
        roles and C.ROLE_FLAG_COMMENTARY != 0 -> "commentary"
        roles and C.ROLE_FLAG_DUB != 0 -> "dub"
        roles and C.ROLE_FLAG_ALTERNATE != 0 -> "alternate"
        else -> "main"
    }

    public fun roleNames(roles: Int): List<String> {
        val out = mutableListOf<String>()
        if (roles and C.ROLE_FLAG_MAIN != 0) out.add("main")
        if (roles and C.ROLE_FLAG_ALTERNATE != 0) out.add("alternate")
        if (roles and C.ROLE_FLAG_SUPPLEMENTARY != 0) out.add("supplementary")
        if (roles and C.ROLE_FLAG_COMMENTARY != 0) out.add("commentary")
        if (roles and C.ROLE_FLAG_DUB != 0) out.add("dub")
        if (roles and C.ROLE_FLAG_EMERGENCY != 0) out.add("emergency")
        if (roles and C.ROLE_FLAG_CAPTION != 0) out.add("caption")
        if (roles and C.ROLE_FLAG_SUBTITLE != 0) out.add("subtitle")
        if (roles and C.ROLE_FLAG_SIGN != 0) out.add("sign")
        if (roles and C.ROLE_FLAG_DESCRIBES_VIDEO != 0) out.add("description")
        if (roles and C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND != 0) out.add("enhanced-audio-intelligibility")
        if (roles and C.ROLE_FLAG_TRICK_PLAY != 0) out.add("trick-play")
        return out
    }

    public fun audioTrack(id: String, f: Format, selected: Boolean): EngineAudioTrack = EngineAudioTrack(
        id = id,
        language = f.language?.takeIf { it != C.LANGUAGE_UNDETERMINED },
        label = f.label,
        kind = audioKind(f.roleFlags),
        roles = roleNames(f.roleFlags),
        codecs = f.codecs,
        channels = positive(f.channelCount),
        isDefault = f.selectionFlags and C.SELECTION_FLAG_DEFAULT != 0,
        active = selected,
    )

    public fun textTrack(id: String, f: Format, selected: Boolean): EngineTextTrack {
        val forced = f.selectionFlags and C.SELECTION_FLAG_FORCED != 0
        val captions = f.roleFlags and (C.ROLE_FLAG_CAPTION or C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND) != 0
        val roles = roleNames(f.roleFlags).toMutableList()
        if (forced && "forced-subtitle" !in roles) roles.add("forced-subtitle")
        return EngineTextTrack(
            id = id,
            language = f.language?.takeIf { it != C.LANGUAGE_UNDETERMINED },
            label = f.label,
            kind = if (captions) "captions" else "subtitles",
            roles = roles,
            forced = forced,
            codecs = f.codecs,
            mimeType = f.sampleMimeType ?: f.containerMimeType,
            isDefault = f.selectionFlags and C.SELECTION_FLAG_DEFAULT != 0,
            active = selected,
        )
    }

    /** The engine lists of the player's current tracks; [playingVideoId] names the variant being played (see the object rules). */
    public fun lists(tracks: Tracks, playingVideoId: String? = null): EngineTrackLists {
        val video = mutableListOf<EngineVideoTrack>()
        val audio = mutableListOf<EngineAudioTrack>()
        val text = mutableListOf<EngineTextTrack>()
        val ids = HashMap<String, Int>()
        for (g in tracks.groups) if (g.type == C.TRACK_TYPE_VIDEO) for (i in 0 until g.length) g.getTrackFormat(i).id?.let { ids[it] = (ids[it] ?: 0) + 1 }
        val unique = ids.filterValues { it == 1 }.keys
        tracks.groups.forEachIndexed { index, g ->
            val gid = groupId(g, index)
            when (g.type) {
                C.TRACK_TYPE_VIDEO -> {
                    val fixed = (0 until g.length).count { g.isTrackSelected(it) } == 1
                    for (i in 0 until g.length) {
                        val f = g.getTrackFormat(i)
                        if (f.roleFlags and C.ROLE_FLAG_TRICK_PLAY != 0) continue
                        val id = videoTrackId(f, gid, i, unique)
                        video.add(videoTrack(f, id, if (playingVideoId != null) id == playingVideoId else fixed && g.isTrackSelected(i)))
                    }
                }
                C.TRACK_TYPE_AUDIO -> if (g.length > 0) audio.add(audioTrack(gid, g.getTrackFormat(0), g.isSelected))
                C.TRACK_TYPE_TEXT -> if (g.length > 0) text.add(textTrack(gid, g.getTrackFormat(0), g.isSelected))
            }
        }
        return EngineTrackLists(video, audio, text)
    }

    /** The group and track indexes of a video track ID, or null. */
    public fun findVideo(tracks: Tracks, id: String): Pair<Tracks.Group, Int>? {
        val ids = HashMap<String, Int>()
        for (g in tracks.groups) if (g.type == C.TRACK_TYPE_VIDEO) for (i in 0 until g.length) g.getTrackFormat(i).id?.let { ids[it] = (ids[it] ?: 0) + 1 }
        val unique = ids.filterValues { it == 1 }.keys
        tracks.groups.forEachIndexed { index, g ->
            if (g.type != C.TRACK_TYPE_VIDEO) return@forEachIndexed
            for (i in 0 until g.length) if (videoTrackId(g.getTrackFormat(i), groupId(g, index), i, unique) == id) return g to i
        }
        return null
    }

    /** The group of an audio or text track ID, or null. */
    public fun findGroup(tracks: Tracks, type: Int, id: String): Tracks.Group? {
        tracks.groups.forEachIndexed { index, g -> if (g.type == type && groupId(g, index) == id) return g }
        return null
    }

    /** The video track ID of a format the player renders (downstream format), or null when no group holds it. */
    public fun videoIdOf(tracks: Tracks, format: Format): String? {
        val ids = HashMap<String, Int>()
        for (g in tracks.groups) if (g.type == C.TRACK_TYPE_VIDEO) for (i in 0 until g.length) g.getTrackFormat(i).id?.let { ids[it] = (ids[it] ?: 0) + 1 }
        val unique = ids.filterValues { it == 1 }.keys
        tracks.groups.forEachIndexed { index, g ->
            if (g.type != C.TRACK_TYPE_VIDEO) return@forEachIndexed
            for (i in 0 until g.length) if (g.getTrackFormat(i) == format || (format.id != null && g.getTrackFormat(i).id == format.id)) return videoTrackId(g.getTrackFormat(i), groupId(g, index), i, unique)
        }
        return null
    }

    public fun selectGroup(p: TrackSelectionParameters, type: Int, group: Tracks.Group): TrackSelectionParameters =
        p.buildUpon().setTrackTypeDisabled(type, false).setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, (0 until group.length).toList())).build()

    public fun selectVideo(p: TrackSelectionParameters, group: Tracks.Group, trackIndex: Int): TrackSelectionParameters =
        p.buildUpon().setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, trackIndex)).build()

    public fun autoVideo(p: TrackSelectionParameters): TrackSelectionParameters = p.buildUpon().clearOverridesOfType(C.TRACK_TYPE_VIDEO).build()

    public fun disableText(p: TrackSelectionParameters): TrackSelectionParameters =
        p.buildUpon().clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()

    /** ABR caps (§S5.1 rule 4) on the video constraints of the parameters. */
    public fun withCaps(p: TrackSelectionParameters, c: AbrConstraints): TrackSelectionParameters {
        fun i(v: Double?, scale: Double = 1.0): Int? = v?.takeIf { it.isFinite() && it > 0 }?.let { minOf(Int.MAX_VALUE.toDouble(), it * scale).toInt() }
        return p.buildUpon()
            .setMaxVideoBitrate(i(c.maxBitrateKbps, 1000.0) ?: Int.MAX_VALUE)
            .setMinVideoBitrate(i(c.minBitrateKbps, 1000.0) ?: 0)
            .setMaxVideoSize(i(c.maxWidth) ?: Int.MAX_VALUE, i(c.maxHeight) ?: Int.MAX_VALUE)
            .setMinVideoSize(0, i(c.minHeight) ?: 0)
            .setMaxVideoFrameRate(i(c.maxFrameRate) ?: Int.MAX_VALUE)
            .build()
    }

    /** capToViewport (see the object rules): [widthPx] × [heightPx] physical pixels, or null when the view size is unknown. */
    public fun withViewport(p: TrackSelectionParameters, capToViewport: Boolean, widthPx: Int?, heightPx: Int?): TrackSelectionParameters = when {
        !capToViewport -> p.buildUpon().clearViewportSizeConstraints().build()
        widthPx != null && heightPx != null && widthPx > 0 && heightPx > 0 -> p.buildUpon().setViewportSize(widthPx, heightPx, false).build()
        else -> p
    }

    /** True when a video format is outside the caps (the next switch is reported with reason `constraint`, C28). */
    public fun violates(f: EngineVideoTrack, c: AbrConstraints): Boolean {
        fun above(v: Double?, cap: Double?): Boolean = v != null && cap != null && v > cap
        fun below(v: Double?, floor: Double?): Boolean = v != null && floor != null && v < floor
        return above(f.bitrateKbps, c.maxBitrateKbps) || below(f.bitrateKbps, c.minBitrateKbps) ||
            above(f.height, c.maxHeight) || below(f.height, c.minHeight) ||
            above(f.width, c.maxWidth) || above(f.frameRate, c.maxFrameRate)
    }
}
