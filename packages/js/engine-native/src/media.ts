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

/**
 * A batch of new metadata cues as §S5 events: Safari exposes every attribute of one EXT-X-DATERANGE tag as its own
 * DataCue (type com.apple.quicktime.HLS, value.key = attribute name, cue.id = the tag ID), so cues of one tag (same id
 * and start) become one daterange event whose payload holds every attribute as a string and whose scheme is the CLASS
 * attribute (else urn:openplayer:hls:daterange). Other cues (ID3) map one to one.
 */
export function metadataFromCues(cues: readonly DataCueLike[]): Array<Omit<EngineMetadataEvent, "generation">> {
  const out: Array<Omit<EngineMetadataEvent, "generation">> = [];
  const groups = new Map<string, { cue: DataCueLike; attrs: Record<string, string> }>();
  for (const c of cues) {
    if (c.type !== "com.apple.quicktime.HLS") {
      out.push(metadataFromCue(c));
      continue;
    }
    const k = `${c.id ?? ""}|${c.startTime}`;
    let g = groups.get(k);
    if (!g) {
      g = { cue: c, attrs: c.id ? { ID: c.id } : {} };
      groups.set(k, g);
      out.push({ type: "metadata", source: "daterange", scheme: "", startTime: c.startTime });
      (out[out.length - 1] as { groupKey?: string }).groupKey = k;
    }
    const key = c.value?.key;
    const data = c.value?.data;
    if (typeof key === "string") g.attrs[key] = typeof data === "string" ? data : String(payloadOf(data ?? null));
  }
  return out.map((e) => {
    const k = (e as { groupKey?: string }).groupKey;
    if (k === undefined) return e;
    const g = groups.get(k)!;
    const ev: Omit<EngineMetadataEvent, "generation"> = { type: "metadata", source: "daterange", scheme: g.attrs.CLASS ?? "urn:openplayer:hls:daterange", startTime: g.cue.startTime, payload: g.attrs };
    if (g.cue.id) ev.id = g.cue.id;
    if (Number.isFinite(g.cue.endTime) && g.cue.endTime > g.cue.startTime) ev.endTime = g.cue.endTime;
    return ev;
  });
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
