package dev.openplayer.core.player

import dev.openplayer.core.engine.EngineAudioTrack
import dev.openplayer.core.engine.EngineTextTrack
import dev.openplayer.core.engine.EngineTrackLists
import dev.openplayer.core.engine.EngineVideoTrack

/**
 * TrackManager (§7 module 7; port of packages/js/core/src/player/tracks.ts): public track lists, the selection
 * state and the language preferences of §S4.7 (playback.preferredAudioLanguages, preferredTextLanguages,
 * textTrackDefault).
 *
 * Rules (§S2.1 "Source and track rules"):
 *  - Language matching: tags compare case-insensitively with "_" read as "-"; a preference matches a track language
 *    equal to it or starting with it followed by "-" (en matches en-GB, not eng); ISO 639-2 codes in manifests
 *    (eng, fre, ger …) are read as their ISO 639-1 equivalents first.
 *  - Audio at load: the first preferred language with a matching track wins; among its tracks the main ones (kind
 *    main or absent) come before description/commentary tracks, then the manifest default, then the engine's
 *    active track, then manifest order. Without a match (or without preferences): the manifest default, else the
 *    engine's active track, else the first track.
 *  - Text at load (only when the user has not chosen a track for this source): off → none; forced-only → the
 *    forced-narrative track whose language matches the active audio language (either tag a prefix of the other),
 *    default first; on → the first preferred language (the UI locale when the list is empty) with a non-forced
 *    subtitles/captions track, default first; without one, the forced-only rule.
 *  - A user choice (selectAudioTrack/selectTextTrack) holds until the next load(); later `tracks` updates do not
 *    override it unless the chosen track disappeared.
 *  - Until the user selects a text track (including off), the automatic text choice is made again after every audio
 *    switch, so forced subtitles follow the audio language (followAudio).
 */
public object Languages {
    private val ISO639_2: Map<String, String> = mapOf(
        "eng" to "en", "fre" to "fr", "fra" to "fr", "ger" to "de", "deu" to "de", "spa" to "es", "ita" to "it", "por" to "pt", "rus" to "ru",
        "jpn" to "ja", "kor" to "ko", "chi" to "zh", "zho" to "zh", "ara" to "ar", "hin" to "hi", "ben" to "bn", "tam" to "ta", "tel" to "te",
        "mar" to "mr", "kan" to "kn", "mal" to "ml", "guj" to "gu", "pan" to "pa", "urd" to "ur", "dut" to "nl", "nld" to "nl", "swe" to "sv",
        "nor" to "no", "dan" to "da", "fin" to "fi", "pol" to "pl", "tur" to "tr", "gre" to "el", "ell" to "el", "heb" to "he", "tha" to "th",
        "vie" to "vi", "ind" to "id", "msa" to "ms", "may" to "ms", "ces" to "cs", "cze" to "cs", "hun" to "hu", "ron" to "ro", "rum" to "ro",
        "ukr" to "uk",
    )

    /** Normalised BCP-47 tag (lower case, "-" separators, ISO 639-2 primary subtags mapped to 639-1); null for und or empty. */
    public fun normalise(tag: String?): String? {
        if (tag.isNullOrEmpty()) return null
        val parts = tag.trim().replace('_', '-').lowercase().split("-").filter { it.isNotEmpty() }.toMutableList()
        if (parts.isEmpty() || parts[0] == "und") return null
        parts[0] = ISO639_2[parts[0]] ?: parts[0]
        return parts.joinToString("-")
    }

    /** True when `pref` equals `lang` or is a prefix of it at a subtag boundary. */
    public fun matches(pref: String?, lang: String?): Boolean {
        val p = normalise(pref) ?: return false
        val l = normalise(lang) ?: return false
        return l == p || l.startsWith("$p-")
    }
}

private fun isMainAudio(t: EngineAudioTrack): Boolean = t.kind.isNullOrEmpty() || t.kind == "main" || t.kind == "alternate" || t.kind == "dub"

private fun rankAudio(list: List<EngineAudioTrack>): EngineAudioTrack? {
    if (list.isEmpty()) return null
    val main = list.filter(::isMainAudio)
    val pool = main.ifEmpty { list }
    return pool.firstOrNull { it.isDefault == true } ?: pool.firstOrNull { it.active == true } ?: pool[0]
}

public object TrackRules {
    public fun chooseAudio(tracks: List<EngineAudioTrack>, preferred: List<String>): EngineAudioTrack? {
        for (p in preferred) {
            val m = tracks.filter { Languages.matches(p, it.language) }
            if (m.isNotEmpty()) return rankAudio(m)
        }
        if (tracks.isEmpty()) return null
        return tracks.firstOrNull { it.isDefault == true } ?: tracks.firstOrNull { it.active == true } ?: tracks[0]
    }

    public fun isForcedText(t: EngineTextTrack): Boolean = t.forced == true || t.kind == "forced" || (t.roles ?: emptyList()).contains("forced-subtitle")

    private fun isSubtitleText(t: EngineTextTrack): Boolean =
        !isForcedText(t) && (t.kind.isNullOrEmpty() || t.kind == "subtitles" || t.kind == "captions" || t.kind == "subtitle" || t.kind == "caption")

    /** mode: off | forced-only | on. */
    public fun chooseText(tracks: List<EngineTextTrack>, mode: String, preferred: List<String>, audioLanguage: String?, uiLocale: String?): EngineTextTrack? {
        if (mode == "off") return null
        fun forced(): EngineTextTrack? {
            if (audioLanguage.isNullOrEmpty()) return null
            val m = tracks.filter { isForcedText(it) && (Languages.matches(audioLanguage, it.language) || Languages.matches(it.language, audioLanguage)) }
            return m.firstOrNull { it.isDefault == true } ?: m.firstOrNull()
        }
        if (mode == "on") {
            val primary = if (!uiLocale.isNullOrEmpty()) (Languages.normalise(uiLocale) ?: "").split("-")[0] else ""
            val prefs = preferred.ifEmpty { if (!uiLocale.isNullOrEmpty()) listOf(uiLocale, primary).filter { it.isNotEmpty() } else emptyList() }
            for (p in prefs) {
                val m = tracks.filter { isSubtitleText(it) && Languages.matches(p, it.language) }
                if (m.isNotEmpty()) return m.firstOrNull { it.isDefault == true } ?: m[0]
            }
        }
        return forced()
    }

    public fun toVideoTrack(t: EngineVideoTrack, activeId: String?): VideoTrack = VideoTrack(
        id = t.id, width = t.width, height = t.height, bitrateKbps = t.bitrateKbps, codecs = t.codecs, frameRate = t.frameRate,
        hdr = t.hdr, label = t.label, active = if (activeId != null) t.id == activeId else t.active == true,
    )

    public fun toAudioTrack(t: EngineAudioTrack, selectedId: String?): AudioTrack = AudioTrack(
        id = t.id, language = t.language, label = t.label, kind = t.kind ?: "main", roles = t.roles ?: emptyList(), codecs = t.codecs,
        channels = t.channels, active = if (selectedId != null) t.id == selectedId else t.active == true,
    )

    public fun toTextTrack(t: EngineTextTrack, selectedId: String?): TextTrack {
        val forced = isForcedText(t)
        return TextTrack(
            id = t.id, language = t.language, label = t.label,
            kind = if (forced) (if (t.kind != null && t.kind != "forced") t.kind else "subtitles") else (t.kind ?: "subtitles"),
            forced = forced, sideloaded = t.sideloaded == true, active = selectedId != null && t.id == selectedId,
        )
    }
}

/** Language and text preferences (§S4.7) plus the UI locale. */
public data class TrackPreferences(
    val audioLanguages: List<String>,
    val textLanguages: List<String>,
    /** off | forced-only | on. */
    val textTrackDefault: String,
    val uiLocale: String?,
)

/** Selection changes the player must apply to the engine after a track update ([textSet]: text holds an action, null = off). */
public class TrackActions(public val audio: String? = null, public val text: String? = null, public val textSet: Boolean = false)

public class TrackManager {
    private var videoList: MutableList<EngineVideoTrack> = mutableListOf()
    private var audioList: List<EngineAudioTrack> = emptyList()
    private var textList: MutableList<EngineTextTrack> = mutableListOf()
    private var variantId: String? = null
    private var audioId: String? = null
    private var textId: String? = null
    private var userAudio = false
    private var userText = false
    private var appliedAudio: String? = null

    /** The text selection last applied to the engine; [appliedTextSet] false = never decided (undefined). */
    private var appliedText: String? = null
    private var appliedTextSet = false

    /** Fixed video variant (selectVideoTrack(id)), or null for ABR. */
    public var fixedVideo: String? = null

    public fun reset() {
        videoList = mutableListOf()
        audioList = emptyList()
        textList = mutableListOf()
        variantId = null
        audioId = null
        textId = null
        userAudio = false
        userText = false
        fixedVideo = null
        appliedAudio = null
        appliedText = null
        appliedTextSet = false
    }

    public val engineVideo: List<EngineVideoTrack> get() = videoList
    public val engineAudio: List<EngineAudioTrack> get() = audioList
    public val engineText: List<EngineTextTrack> get() = textList

    /**
     * Takes the engine's lists (manifestloaded or tracks) and returns the selection the player must apply. Lists
     * that are absent from the update are kept.
     */
    public fun update(u: EngineTrackLists, prefs: TrackPreferences): TrackActions {
        u.video?.let { videoList = it.toMutableList() }
        u.audio?.let { audioList = it.toList() }
        u.text?.let { list -> textList = (list + textList.filter { t -> t.sideloaded == true && list.none { x -> x.id == t.id } }).toMutableList() }
        val active = videoList.firstOrNull { it.active == true }
        if (active != null && variantId == null) variantId = active.id
        var actionAudio: String? = null
        // audio: keep a user choice while its track exists, otherwise apply the preferences
        if (!(userAudio && audioList.any { it.id == audioId })) {
            userAudio = false
            audioId = TrackRules.chooseAudio(audioList, prefs.audioLanguages)?.id
        }
        val engineAudioActive = audioList.firstOrNull { it.active == true }?.id
        if (audioId != null && audioId != (engineAudioActive ?: appliedAudio)) actionAudio = audioId
        if (actionAudio != null) appliedAudio = actionAudio
        // text: same rule; text decisions need at least one text track or a previous selection
        if (!(userText && (textId == null || textList.any { it.id == textId }))) {
            userText = false
            textId = TrackRules.chooseText(textList, prefs.textTrackDefault, prefs.textLanguages, audioLanguage(), prefs.uiLocale)?.id
        }
        val engineTextActive = textList.firstOrNull { it.active == true }?.id
        val reportedSet = textList.any { it.active != null } || appliedTextSet
        val reported = if (textList.any { it.active != null }) engineTextActive else appliedText
        var textAction = false
        // `this.textId !== reported` with reported possibly undefined (never decided): undefined differs from every value.
        if ((!reportedSet || textId != reported) && (textList.isNotEmpty() || appliedTextSet)) textAction = true
        if (textAction) {
            appliedText = textId
            appliedTextSet = true
        }
        return TrackActions(audio = actionAudio, text = if (textAction) textId else null, textSet = textAction)
    }

    /** Language of the selected audio track. */
    public fun audioLanguage(): String? = audioList.firstOrNull { it.id == audioId }?.language

    /** Records the rendered variant (variantchange.to). Returns the previous one. */
    public fun setVariant(t: EngineVideoTrack): EngineVideoTrack? {
        val prev = videoList.firstOrNull { it.id == variantId }
        variantId = t.id
        if (videoList.none { it.id == t.id }) videoList.add(t)
        return prev
    }

    public fun currentVariant(): EngineVideoTrack? = videoList.firstOrNull { it.id == variantId }

    public fun selectAudioByUser(id: String): Boolean {
        if (audioList.none { it.id == id }) return false
        audioId = id
        appliedAudio = id
        userAudio = true
        return true
    }

    /**
     * Re-applies the automatic text choice after an audio switch: until the user selects a text track (including
     * off), the text follows the selected audio language (forced narrative subtitles, §S15.1). Returns the text action
     * the player must apply, or no action when the choice is unchanged or belongs to the user.
     */
    public fun followAudio(prefs: TrackPreferences): TrackActions {
        if (userText) return TrackActions()
        val next = TrackRules.chooseText(textList, prefs.textTrackDefault, prefs.textLanguages, audioLanguage(), prefs.uiLocale)?.id
        if (next == textId) return TrackActions()
        textId = next
        appliedText = next
        appliedTextSet = true
        return TrackActions(text = next, textSet = true)
    }

    public fun selectTextByUser(id: String?): Boolean {
        if (id != null && textList.none { it.id == id }) return false
        textId = id
        appliedText = id
        appliedTextSet = true
        userText = true
        return true
    }

    public fun addText(t: EngineTextTrack) {
        if (textList.none { it.id == t.id }) textList.add(t.copy(sideloaded = true))
    }

    public val selectedAudioId: String? get() = audioId
    public val selectedTextId: String? get() = textId

    public fun video(): List<VideoTrack> = videoList.map { TrackRules.toVideoTrack(it, variantId) }
    public fun audio(): List<AudioTrack> = audioList.map { TrackRules.toAudioTrack(it, audioId) }
    public fun text(): List<TextTrack> = textList.map { TrackRules.toTextTrack(it, textId) }
    public fun audioTrack(id: String?): AudioTrack? = audioList.firstOrNull { it.id == id }?.let { TrackRules.toAudioTrack(it, audioId) }
    public fun textTrack(id: String?): TextTrack? = textList.firstOrNull { it.id == id }?.let { TrackRules.toTextTrack(it, textId) }
}
