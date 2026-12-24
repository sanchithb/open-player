/**
 * Pure helpers of the native engine (unit-tested without a DOM): track conversion from the media element's
 * track lists, metadata cue conversion (Safari exposes HLS ID3 and EXT-X-DATERANGE as DataCues on metadata text
 * tracks), start-position resolution and the MediaError → platform code rule.
 */
import type { EngineAudioTrack, EngineMetadataEvent, EngineTextTrack, JsonValue, TimeRange } from "@openplayer/core";
import { base64 } from "@openplayer/core";

/** Minimal shapes of the DOM track lists (AudioTrackList / TextTrackList are not in every lib). */
export interface AudioTrackLike {
  id: string;
  kind: string;
  label: string;
  language: string;
  enabled: boolean;
}
export interface TextTrackLike {
  id: string;
  kind: string;
  label: string;
  language: string;
  mode: string;
}
export interface DataCueLike {
  id?: string;
  startTime: number;
  endTime: number;
  type?: string;
  value?: { key?: string; data?: unknown; info?: string } | null;
  data?: ArrayBuffer;
  text?: string;
}

const kindOfAudio = (k: string): string => (k === "main" || k === "" ? "main" : k === "main-desc" || k === "description" ? "description" : k === "commentary" ? "commentary" : k === "translation" ? "dub" : k === "alternative" ? "alternate" : k);

export function audioTracksOf(list: ArrayLike<AudioTrackLike> | null | undefined): EngineAudioTrack[] {
  const out: EngineAudioTrack[] = [];
  if (!list) return out;
  for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    const a: EngineAudioTrack = { id: t.id || `audio-${i}`, kind: kindOfAudio(t.kind), active: t.enabled === true };
    if (t.language) a.language = t.language;
    if (t.label) a.label = t.label;
    if (t.kind === "main") a.default = true;
    out.push(a);
  }
  return out;
}

/** Subtitle, caption, description and forced tracks (metadata and chapters tracks are not offered). */
export function textTracksOf(list: ArrayLike<TextTrackLike> | null | undefined, sideloaded: ReadonlySet<string> = new Set()): EngineTextTrack[] {
  const out: EngineTextTrack[] = [];
  if (!list) return out;
  for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    if (t.kind === "metadata" || t.kind === "chapters") continue;
    const id = t.id || `text-${i}`;
    const x: EngineTextTrack = { id, kind: t.kind === "forced" ? "subtitles" : t.kind, active: t.mode === "showing" };
    if (t.kind === "forced") x.forced = true;
    if (t.language) x.language = t.language;
    if (t.label) x.label = t.label;
    if (sideloaded.has(id)) x.sideloaded = true;
    out.push(x);
  }
  return out;
}

function payloadOf(v: unknown): JsonValue {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof ArrayBuffer) return base64(new Uint8Array(v));
  if (ArrayBuffer.isView(v)) return base64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  try {
    return JSON.parse(JSON.stringify(v)) as JsonValue;
  } catch {
    return String(v);
  }
}

/**
 * A metadata cue as a §S5 `metadata` event: DataCue type org.id3 → source id3 (scheme = ID3 frame key);
 * com.apple.quicktime.HLS → source daterange (scheme = attribute key); anything else → source id3 with the cue type
 * as scheme. Binary payloads are base64.
 */
export function metadataFromCue(cue: DataCueLike): Omit<EngineMetadataEvent, "generation"> {
  const type = cue.type ?? "";
  const source: EngineMetadataEvent["source"] = type === "com.apple.quicktime.HLS" ? "daterange" : "id3";
  const key = cue.value?.key;
  const ev: Omit<EngineMetadataEvent, "generation"> = {
    type: "metadata",
    source,
    scheme: key ?? (type || "unknown"),
    startTime: cue.startTime,
    payload: payloadOf(cue.value?.data ?? cue.data ?? cue.text ?? null),
  };
  if (cue.id) ev.id = cue.id;
  if (typeof cue.value?.info === "string") ev.value = cue.value.info;
  if (Number.isFinite(cue.endTime) && cue.endTime > cue.startTime) ev.endTime = cue.endTime;
  return ev;
}

/** Resolves a start position: negative = back from the end (VOD) or the live edge (live). */
export function resolveStart(start: number | null, durationSec: number, seekable: TimeRange | null): number | null {
  if (start === null || !Number.isFinite(start)) return null;
  const live = !Number.isFinite(durationSec);
  if (start >= 0) return start;
  if (live) return seekable ? Math.max(seekable.start, seekable.end + start) : null;
  return Math.max(0, durationSec + start);
}

/** TimeRanges → TimeRange[]. */
export function rangesOf(r: { length: number; start(i: number): number; end(i: number): number } | null | undefined): TimeRange[] {
  const out: TimeRange[] = [];
  if (!r) return out;
  for (let i = 0; i < r.length; i++) out.push({ start: r.start(i), end: r.end(i) });
  return out;
}
