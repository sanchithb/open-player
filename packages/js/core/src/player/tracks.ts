/**
 * TrackManager (§7 module 7): public track lists, the selection state and the language preferences of §S4.7
 * (playback.preferredAudioLanguages, preferredTextLanguages, textTrackDefault).
 *
 * Rules made exact here (proposed spec text in the WEB-1 report):
 *  - Language matching: tags compare case-insensitively with "_" read as "-"; a preference matches a track
 *    language equal to it or starting with it followed by "-" (en matches en-GB, not eng); ISO 639-2 codes in
 *    manifests (eng, fre, ger …) are read as their ISO 639-1 equivalents first.
 *  - Audio at load: the first preferred language with a matching track wins; among its tracks the main ones
 *    (kind main or absent) come before description/commentary tracks, then the manifest default, then the
 *    engine's active track, then manifest order. Without a match (or without preferences): the manifest
 *    default, else the engine's active track, else the first track.
 *  - Text at load (only when the user has not chosen a track for this source): off → none; forced-only → the
 *    forced-narrative track whose language matches the active audio language (either tag a prefix of the
 *    other), default first; on → the first preferred language (the UI locale when the list is empty) with a
 *    non-forced subtitles/captions track, default first; without one, the forced-only rule.
 *  - A user choice (selectAudioTrack/selectTextTrack) holds until the next load(); later `tracks` updates do
 *    not override it unless the chosen track disappeared.
 *  - Until the user selects a text track (including off), the automatic text choice is made again after every
 *    audio switch, so forced subtitles follow the audio language (followAudio).
 */
import type { EngineAudioTrack, EngineTextTrack, EngineTrackLists, EngineVideoTrack } from "../engine/types.js";
import type { AudioTrack, TextTrack, VideoTrack } from "./api.js";

const ISO639_2: Readonly<Record<string, string>> = {
  eng: "en", fre: "fr", fra: "fr", ger: "de", deu: "de", spa: "es", ita: "it", por: "pt", rus: "ru", jpn: "ja", kor: "ko",
  chi: "zh", zho: "zh", ara: "ar", hin: "hi", ben: "bn", tam: "ta", tel: "te", mar: "mr", kan: "kn", mal: "ml", guj: "gu",
  pan: "pa", urd: "ur", dut: "nl", nld: "nl", swe: "sv", nor: "no", dan: "da", fin: "fi", pol: "pl", tur: "tr", gre: "el",
  ell: "el", heb: "he", tha: "th", vie: "vi", ind: "id", msa: "ms", may: "ms", ces: "cs", cze: "cs", hun: "hu", ron: "ro",
  rum: "ro", ukr: "uk",
};

/** Normalised BCP-47 tag (lower case, "-" separators, ISO 639-2 primary subtags mapped to 639-1). */
export function normaliseLanguage(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const parts = tag.trim().replace(/_/g, "-").toLowerCase().split("-").filter((p) => p.length > 0);
  if (parts.length === 0 || parts[0] === "und") return null;
  parts[0] = ISO639_2[parts[0]!] ?? parts[0]!;
  return parts.join("-");
}

/** True when `pref` equals `lang` or is a prefix of it at a subtag boundary. */
export function languageMatches(pref: string | null | undefined, lang: string | null | undefined): boolean {
  const p = normaliseLanguage(pref);
  const l = normaliseLanguage(lang);
  if (!p || !l) return false;
  return l === p || l.startsWith(p + "-");
}

const isMainAudio = (t: EngineAudioTrack): boolean => !t.kind || t.kind === "main" || t.kind === "alternate" || t.kind === "dub";

function rankAudio(list: EngineAudioTrack[]): EngineAudioTrack | null {
  if (list.length === 0) return null;
  const main = list.filter(isMainAudio);
  const pool = main.length ? main : list;
  return pool.find((t) => t.default) ?? pool.find((t) => t.active) ?? pool[0]!;
}

export function chooseAudio(tracks: readonly EngineAudioTrack[], preferred: readonly string[]): EngineAudioTrack | null {
  for (const p of preferred) {
    const m = tracks.filter((t) => languageMatches(p, t.language));
    if (m.length) return rankAudio(m);
  }
  if (tracks.length === 0) return null;
  return tracks.find((t) => t.default) ?? tracks.find((t) => t.active) ?? tracks[0]!;
}

export const isForcedText = (t: EngineTextTrack): boolean => t.forced === true || t.kind === "forced" || (t.roles ?? []).includes("forced-subtitle");
const isSubtitleText = (t: EngineTextTrack): boolean => !isForcedText(t) && (!t.kind || t.kind === "subtitles" || t.kind === "captions" || t.kind === "subtitle" || t.kind === "caption");

export function chooseText(
  tracks: readonly EngineTextTrack[],
  mode: "off" | "forced-only" | "on",
  preferred: readonly string[],
  audioLanguage: string | null,
  uiLocale: string | null,
): EngineTextTrack | null {
  if (mode === "off") return null;
  const forced = (): EngineTextTrack | null => {
    if (!audioLanguage) return null;
    const m = tracks.filter((t) => isForcedText(t) && (languageMatches(audioLanguage, t.language) || languageMatches(t.language, audioLanguage)));
    return m.find((t) => t.default) ?? m[0] ?? null;
  };
  if (mode === "on") {
    const primary = uiLocale ? (normaliseLanguage(uiLocale) ?? "").split("-")[0] ?? "" : "";
    const prefs = preferred.length ? preferred : uiLocale ? [uiLocale, primary].filter((x) => x.length > 0) : [];
    for (const p of prefs) {
      const m = tracks.filter((t) => isSubtitleText(t) && languageMatches(p, t.language));
      if (m.length) return m.find((t) => t.default) ?? m[0]!;
    }
  }
  return forced();
}

export function toVideoTrack(t: EngineVideoTrack, activeId: string | null): VideoTrack {
  return {
    id: t.id,
    width: t.width ?? null,
    height: t.height ?? null,
    bitrateKbps: t.bitrateKbps ?? null,
    codecs: t.codecs ?? null,
    frameRate: t.frameRate ?? null,
    hdr: t.hdr ?? null,
    label: t.label ?? null,
    active: activeId !== null ? t.id === activeId : t.active === true,
  };
}

export function toAudioTrack(t: EngineAudioTrack, selectedId: string | null): AudioTrack {
  return {
    id: t.id,
    language: t.language ?? null,
    label: t.label ?? null,
    kind: t.kind ?? "main",
    roles: [...(t.roles ?? [])],
    codecs: t.codecs ?? null,
    channels: t.channels ?? null,
    active: selectedId !== null ? t.id === selectedId : t.active === true,
  };
}

export function toTextTrack(t: EngineTextTrack, selectedId: string | null): TextTrack {
  return {
    id: t.id,
    language: t.language ?? null,
    label: t.label ?? null,
    kind: isForcedText(t) ? (t.kind && t.kind !== "forced" ? t.kind : "subtitles") : (t.kind ?? "subtitles"),
    forced: isForcedText(t),
    sideloaded: t.sideloaded === true,
    active: selectedId !== null && t.id === selectedId,
  };
}

export interface TrackPreferences {
  audioLanguages: string[];
  textLanguages: string[];
  textTrackDefault: "off" | "forced-only" | "on";
  uiLocale: string | null;
}

/** Selection changes the player must apply to the engine after a track update. */
export interface TrackActions {
  audio?: string;
  /** null = text off. */
  text?: string | null;
}

export class TrackManager {
  private lists: EngineTrackLists = { video: [], audio: [], text: [] };
  private variantId: string | null = null;
  private audioId: string | null = null;
  private textId: string | null = null;
  private textDecided = false;
  private userAudio = false;
  private userText = false;
  /** Fixed video variant (selectVideoTrack(id)), or null for ABR. */
  fixedVideo: string | null = null;

  reset(): void {
    this.lists = { video: [], audio: [], text: [] };
    this.variantId = null;
    this.audioId = null;
    this.textId = null;
    this.textDecided = false;
    this.userAudio = false;
    this.userText = false;
    this.fixedVideo = null;
    this.appliedAudio = null;
    this.appliedText = undefined;
  }

  get engineLists(): EngineTrackLists {
    return this.lists;
  }

  /**
   * Takes the engine's lists (manifestloaded or tracks) and returns the selection the player must apply. Lists
   * that are absent from the update are kept.
   */
  update(u: Partial<EngineTrackLists>, prefs: TrackPreferences): TrackActions {
    if (Array.isArray(u.video)) this.lists.video = u.video.map((t) => ({ ...t }));
    if (Array.isArray(u.audio)) this.lists.audio = u.audio.map((t) => ({ ...t }));
    if (Array.isArray(u.text)) this.lists.text = [...u.text.map((t) => ({ ...t })), ...this.lists.text.filter((t) => t.sideloaded && !u.text!.some((x) => x.id === t.id))];
    const active = this.lists.video.find((t) => t.active);
    if (active && this.variantId === null) this.variantId = active.id;
    const actions: TrackActions = {};
    // audio: keep a user choice while its track exists, otherwise apply the preferences
    if (!(this.userAudio && this.lists.audio.some((t) => t.id === this.audioId))) {
      this.userAudio = false;
      this.audioId = chooseAudio(this.lists.audio, prefs.audioLanguages)?.id ?? null;
    }
    const engineAudio = this.lists.audio.find((t) => t.active)?.id ?? null;
    if (this.audioId !== null && this.audioId !== (engineAudio ?? this.appliedAudio)) actions.audio = this.audioId;
    if (actions.audio !== undefined) this.appliedAudio = actions.audio;
    // text: same rule; text decisions need at least one text track or a previous selection
    if (!(this.userText && (this.textId === null || this.lists.text.some((t) => t.id === this.textId)))) {
      this.userText = false;
      this.textId = chooseText(this.lists.text, prefs.textTrackDefault, prefs.textLanguages, this.audioLanguage(), prefs.uiLocale)?.id ?? null;
    }
    const engineText = this.lists.text.find((t) => t.active)?.id ?? null;
    const reported = this.lists.text.some((t) => t.active !== undefined) ? engineText : this.appliedText;
    if (this.textId !== reported && (this.lists.text.length > 0 || this.appliedText !== undefined)) actions.text = this.textId;
    if (actions.text !== undefined) this.appliedText = actions.text;
    this.textDecided = true;
    return actions;
  }

  private appliedAudio: string | null = null;
  private appliedText: string | null | undefined = undefined;

  /** Language of the selected audio track. */
  audioLanguage(): string | null {
    const t = this.lists.audio.find((a) => a.id === this.audioId);
    return t?.language ?? null;
  }

  /** Records the rendered variant (variantchange.to). Returns the previous one. */
  setVariant(t: EngineVideoTrack): EngineVideoTrack | null {
    const prev = this.lists.video.find((v) => v.id === this.variantId) ?? null;
    this.variantId = t.id;
    if (!this.lists.video.some((v) => v.id === t.id)) this.lists.video.push({ ...t });
    return prev;
  }

  currentVariant(): EngineVideoTrack | null {
    return this.lists.video.find((v) => v.id === this.variantId) ?? null;
  }

  selectAudioByUser(id: string): boolean {
    if (!this.lists.audio.some((t) => t.id === id)) return false;
    this.audioId = id;
    this.appliedAudio = id;
    this.userAudio = true;
    return true;
  }

  /**
   * Re-applies the automatic text choice after an audio switch: until the user selects a text track (including
   * off), the text follows the selected audio language (forced narrative subtitles, §S15.1). Returns the text
   * action the player must apply, or no action when the choice is unchanged or belongs to the user.
   */
  followAudio(prefs: TrackPreferences): TrackActions {
    if (this.userText) return {};
    const next = chooseText(this.lists.text, prefs.textTrackDefault, prefs.textLanguages, this.audioLanguage(), prefs.uiLocale)?.id ?? null;
    if (next === this.textId) return {};
    this.textId = next;
    this.appliedText = next;
    this.textDecided = true;
    return { text: next };
  }

  selectTextByUser(id: string | null): boolean {
    if (id !== null && !this.lists.text.some((t) => t.id === id)) return false;
    this.textId = id;
    this.appliedText = id;
    this.userText = true;
    this.textDecided = true;
    return true;
  }

  addText(t: EngineTextTrack): void {
    if (!this.lists.text.some((x) => x.id === t.id)) this.lists.text.push({ ...t, sideloaded: true });
  }

  get selectedAudioId(): string | null {
    return this.audioId;
  }
  get selectedTextId(): string | null {
    return this.textId;
  }

  video(): VideoTrack[] {
    return this.lists.video.map((t) => toVideoTrack(t, this.variantId));
  }
  audio(): AudioTrack[] {
    return this.lists.audio.map((t) => toAudioTrack(t, this.audioId));
  }
  text(): TextTrack[] {
    return this.lists.text.map((t) => toTextTrack(t, this.textId));
  }
  audioTrack(id: string | null): AudioTrack | null {
    const t = this.lists.audio.find((a) => a.id === id);
    return t ? toAudioTrack(t, this.audioId) : null;
  }
  textTrack(id: string | null): TextTrack | null {
    const t = this.lists.text.find((a) => a.id === id);
    return t ? toTextTrack(t, this.textId) : null;
  }
}
