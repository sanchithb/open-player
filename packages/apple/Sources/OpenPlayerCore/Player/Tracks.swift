import Foundation

/// TrackManager (§7 module 7; port of packages/js/core/src/player/tracks.ts): public track lists, the selection state and
/// the language preferences of §S4.7 (playback.preferredAudioLanguages, preferredTextLanguages, textTrackDefault).
///
/// Rules (§S2.1 "Source and track rules"):
///  - Language matching: tags compare case-insensitively with "_" read as "-"; a preference matches a track language
///    equal to it or starting with it followed by "-" (en matches en-GB, not eng); ISO 639-2 codes in manifests (eng,
///    fre, ger …) are read as their ISO 639-1 equivalents first.
///  - Audio at load: the first preferred language with a matching track wins; among its tracks the main ones (kind main
///    or absent) come before description/commentary tracks, then the manifest default, then the engine's active track,
///    then manifest order. Without a match (or without preferences): the manifest default, else the engine's active
///    track, else the first track.
///  - Text at load (only when the user has not chosen a track for this source): off → none; forced-only → the
///    forced-narrative track whose language matches the active audio language (either tag a prefix of the other),
///    default first; on → the first preferred language (the UI locale when the list is empty) with a non-forced
///    subtitles/captions track, default first; without one, the forced-only rule.
///  - A user choice (selectAudioTrack/selectTextTrack) holds until the next load(); later `tracks` updates do not
///    override it unless the chosen track disappeared.
///  - Until the user selects a text track (including off), the automatic text choice is made again after every audio
///    switch, so forced subtitles follow the audio language (followAudio).
public enum Languages {
    private static let iso639_2: [String: String] = [
        "eng": "en", "fre": "fr", "fra": "fr", "ger": "de", "deu": "de", "spa": "es", "ita": "it", "por": "pt", "rus": "ru",
        "jpn": "ja", "kor": "ko", "chi": "zh", "zho": "zh", "ara": "ar", "hin": "hi", "ben": "bn", "tam": "ta", "tel": "te",
        "mar": "mr", "kan": "kn", "mal": "ml", "guj": "gu", "pan": "pa", "urd": "ur", "dut": "nl", "nld": "nl", "swe": "sv",
        "nor": "no", "dan": "da", "fin": "fi", "pol": "pl", "tur": "tr", "gre": "el", "ell": "el", "heb": "he", "tha": "th",
        "vie": "vi", "ind": "id", "msa": "ms", "may": "ms", "ces": "cs", "cze": "cs", "hun": "hu", "ron": "ro", "rum": "ro",
        "ukr": "uk",
    ]

    /// Normalised BCP-47 tag (lower case, "-" separators, ISO 639-2 primary subtags mapped to 639-1); nil for und or empty.
    public static func normalise(_ tag: String?) -> String? {
        guard let tag, !tag.isEmpty else { return nil }
        var parts = tag.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "_", with: "-").lowercased()
            .split(separator: "-", omittingEmptySubsequences: true).map(String.init)
        if parts.isEmpty || parts[0] == "und" { return nil }
        parts[0] = iso639_2[parts[0]] ?? parts[0]
        return parts.joined(separator: "-")
    }

    /// True when `pref` equals `lang` or is a prefix of it at a subtag boundary.
    public static func matches(_ pref: String?, _ lang: String?) -> Bool {
        guard let p = normalise(pref), let l = normalise(lang) else { return false }
        return l == p || l.hasPrefix(p + "-")
    }
}

private func isMainAudio(_ t: EngineAudioTrack) -> Bool {
    guard let k = t.kind, !k.isEmpty else { return true }
    return k == "main" || k == "alternate" || k == "dub"
}

private func rankAudio(_ list: [EngineAudioTrack]) -> EngineAudioTrack? {
    if list.isEmpty { return nil }
    let main = list.filter(isMainAudio)
    let pool = main.isEmpty ? list : main
    return pool.first { $0.isDefault == true } ?? pool.first { $0.active == true } ?? pool[0]
}

public enum TrackRules {
    public static func chooseAudio(_ tracks: [EngineAudioTrack], _ preferred: [String]) -> EngineAudioTrack? {
        for p in preferred {
            let m = tracks.filter { Languages.matches(p, $0.language) }
            if !m.isEmpty { return rankAudio(m) }
        }
        if tracks.isEmpty { return nil }
        return tracks.first { $0.isDefault == true } ?? tracks.first { $0.active == true } ?? tracks[0]
    }

    public static func isForcedText(_ t: EngineTextTrack) -> Bool { t.forced == true || t.kind == "forced" || (t.roles ?? []).contains("forced-subtitle") }

    private static func isSubtitleText(_ t: EngineTextTrack) -> Bool {
        if isForcedText(t) { return false }
        guard let k = t.kind, !k.isEmpty else { return true }
        return k == "subtitles" || k == "captions" || k == "subtitle" || k == "caption"
    }

    /// mode: off | forced-only | on.
    public static func chooseText(_ tracks: [EngineTextTrack], _ mode: String, _ preferred: [String], _ audioLanguage: String?, _ uiLocale: String?) -> EngineTextTrack? {
        if mode == "off" { return nil }
        func forced() -> EngineTextTrack? {
            guard let audioLanguage, !audioLanguage.isEmpty else { return nil }
            let m = tracks.filter { isForcedText($0) && (Languages.matches(audioLanguage, $0.language) || Languages.matches($0.language, audioLanguage)) }
            return m.first { $0.isDefault == true } ?? m.first
        }
        if mode == "on" {
            let hasLocale = uiLocale.map { !$0.isEmpty } ?? false
            let primary = hasLocale ? String((Languages.normalise(uiLocale) ?? "").split(separator: "-", omittingEmptySubsequences: false).first ?? "") : ""
            let prefs = !preferred.isEmpty ? preferred : (hasLocale ? [uiLocale!, primary].filter { !$0.isEmpty } : [])
            for p in prefs {
                let m = tracks.filter { isSubtitleText($0) && Languages.matches(p, $0.language) }
                if !m.isEmpty { return m.first { $0.isDefault == true } ?? m[0] }
            }
        }
        return forced()
    }

    public static func toVideoTrack(_ t: EngineVideoTrack, _ activeId: String?) -> VideoTrack {
        VideoTrack(id: t.id, width: t.width, height: t.height, bitrateKbps: t.bitrateKbps, codecs: t.codecs, frameRate: t.frameRate, hdr: t.hdr, label: t.label,
                   active: activeId != nil ? t.id == activeId : t.active == true)
    }

    public static func toAudioTrack(_ t: EngineAudioTrack, _ selectedId: String?) -> AudioTrack {
        AudioTrack(id: t.id, language: t.language, label: t.label, kind: t.kind ?? "main", roles: t.roles ?? [], codecs: t.codecs, channels: t.channels,
                   active: selectedId != nil ? t.id == selectedId : t.active == true)
    }

    public static func toTextTrack(_ t: EngineTextTrack, _ selectedId: String?) -> TextTrack {
        let forced = isForcedText(t)
        let kind = forced ? ((t.kind != nil && t.kind != "forced") ? t.kind! : "subtitles") : (t.kind ?? "subtitles")
        return TextTrack(id: t.id, language: t.language, label: t.label, kind: kind, forced: forced, sideloaded: t.sideloaded == true,
                         active: selectedId != nil && t.id == selectedId)
    }
}

/// Language and text preferences (§S4.7) plus the UI locale.
public struct TrackPreferences: Sendable {
    public let audioLanguages: [String]
    public let textLanguages: [String]
    /// off | forced-only | on.
    public let textTrackDefault: String
    public let uiLocale: String?
}

/// Selection changes the player must apply to the engine after a track update (`textSet`: `text` holds an action, nil = off).
public struct TrackActions: Sendable {
    public var audio: String?
    public var text: String?
    public var textSet = false
}

public final class TrackManager {
    private var videoList: [EngineVideoTrack] = []
    private var audioList: [EngineAudioTrack] = []
    private var textList: [EngineTextTrack] = []
    private var variantId: String?
    private var audioId: String?
    private var textId: String?
    private var userAudio = false
    private var userText = false
    private var appliedAudio: String?
    /// The text selection last applied to the engine; `appliedTextSet` false = never decided (undefined).
    private var appliedText: String?
    private var appliedTextSet = false

    /// Fixed video variant (selectVideoTrack(id)), or nil for ABR.
    public var fixedVideo: String?

    public init() {}

    public func reset() {
        videoList = []
        audioList = []
        textList = []
        variantId = nil
        audioId = nil
        textId = nil
        userAudio = false
        userText = false
        fixedVideo = nil
        appliedAudio = nil
        appliedText = nil
        appliedTextSet = false
    }

    public var engineVideo: [EngineVideoTrack] { videoList }
    public var engineAudio: [EngineAudioTrack] { audioList }
    public var engineText: [EngineTextTrack] { textList }

    /// Takes the engine's lists (manifestloaded or tracks) and returns the selection the player must apply. Lists that
    /// are absent from the update are kept.
    public func update(_ u: EngineTrackLists, _ prefs: TrackPreferences) -> TrackActions {
        if let v = u.video { videoList = v }
        if let a = u.audio { audioList = a }
        if let list = u.text { textList = list + textList.filter { t in t.sideloaded == true && !list.contains { $0.id == t.id } } }
        if let active = videoList.first(where: { $0.active == true }), variantId == nil { variantId = active.id }
        var actionAudio: String?
        // audio: keep a user choice while its track exists, otherwise apply the preferences
        if !(userAudio && audioList.contains { $0.id == audioId }) {
            userAudio = false
            audioId = TrackRules.chooseAudio(audioList, prefs.audioLanguages)?.id
        }
        let engineAudioActive = audioList.first { $0.active == true }?.id
        if let a = audioId, a != (engineAudioActive ?? appliedAudio) { actionAudio = a }
        if let a = actionAudio { appliedAudio = a }
        // text: same rule; text decisions need at least one text track or a previous selection
        if !(userText && (textId == nil || textList.contains { $0.id == textId })) {
            userText = false
            textId = TrackRules.chooseText(textList, prefs.textTrackDefault, prefs.textLanguages, audioLanguage(), prefs.uiLocale)?.id
        }
        let engineTextActive = textList.first { $0.active == true }?.id
        let anyReported = textList.contains { $0.active != nil }
        let reportedSet = anyReported || appliedTextSet
        let reported = anyReported ? engineTextActive : appliedText
        var textAction = false
        // `this.textId !== reported` with reported possibly undefined (never decided): undefined differs from every value.
        if (!reportedSet || textId != reported) && (!textList.isEmpty || appliedTextSet) { textAction = true }
        if textAction {
            appliedText = textId
            appliedTextSet = true
        }
        return TrackActions(audio: actionAudio, text: textAction ? textId : nil, textSet: textAction)
    }

    /// Language of the selected audio track.
    public func audioLanguage() -> String? { audioList.first { $0.id == audioId }?.language }

    /// Records the rendered variant (variantchange.to). Returns the previous one.
    @discardableResult
    public func setVariant(_ t: EngineVideoTrack) -> EngineVideoTrack? {
        let prev = videoList.first { $0.id == variantId }
        variantId = t.id
        if !videoList.contains(where: { $0.id == t.id }) { videoList.append(t) }
        return prev
    }

    public func currentVariant() -> EngineVideoTrack? { videoList.first { $0.id == variantId } }

    public func selectAudioByUser(_ id: String) -> Bool {
        if !audioList.contains(where: { $0.id == id }) { return false }
        audioId = id
        appliedAudio = id
        userAudio = true
        return true
    }

    /// Re-applies the automatic text choice after an audio switch: until the user selects a text track (including off),
    /// the text follows the selected audio language (forced narrative subtitles, §S15.1). Returns the text action the
    /// player must apply, or no action when the choice is unchanged or belongs to the user.
    public func followAudio(_ prefs: TrackPreferences) -> TrackActions {
        if userText { return TrackActions() }
        let next = TrackRules.chooseText(textList, prefs.textTrackDefault, prefs.textLanguages, audioLanguage(), prefs.uiLocale)?.id
        if next == textId { return TrackActions() }
        textId = next
        appliedText = next
        appliedTextSet = true
        return TrackActions(audio: nil, text: next, textSet: true)
    }

    public func selectTextByUser(_ id: String?) -> Bool {
        if let id, !textList.contains(where: { $0.id == id }) { return false }
        textId = id
        appliedText = id
        appliedTextSet = true
        userText = true
        return true
    }

    public func addText(_ t: EngineTextTrack) {
        if !textList.contains(where: { $0.id == t.id }) {
            var c = t
            c.sideloaded = true
            textList.append(c)
        }
    }

    public var selectedAudioId: String? { audioId }
    public var selectedTextId: String? { textId }

    public func video() -> [VideoTrack] { videoList.map { TrackRules.toVideoTrack($0, variantId) } }
    public func audio() -> [AudioTrack] { audioList.map { TrackRules.toAudioTrack($0, audioId) } }
    public func text() -> [TextTrack] { textList.map { TrackRules.toTextTrack($0, textId) } }
    public func audioTrack(_ id: String?) -> AudioTrack? { audioList.first { $0.id == id }.map { TrackRules.toAudioTrack($0, audioId) } }
    public func textTrack(_ id: String?) -> TextTrack? { textList.first { $0.id == id }.map { TrackRules.toTextTrack($0, textId) } }
}
