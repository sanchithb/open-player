/**
 * Pure conversions between Shaka Player 5 objects and the §S5 contract (unit-tested without a browser): tracks,
 * the configuration Shaka receives for a load, ABR restrictions, in-band metadata and statistics. Only type
 * imports from shaka-player: nothing here loads the library.
 */
import type {
  AbrConstraints, EngineAudioTrack, EngineLoadRequest, EngineMetadataEvent, EngineStats, EngineTextTrack, EngineVideoTrack, JsonValue,
} from "@openplayer/core";
import { base64, utf8Encode } from "@openplayer/core";
import type { ShakaAudioTrack, ShakaEmsg, ShakaMetadataFrame, ShakaRegion, ShakaStats, ShakaTextTrack, ShakaTrack } from "./shaka-types.js";

const kbps = (bps: number | null | undefined): number | undefined => (typeof bps === "number" && bps > 0 ? Math.round(bps / 100) / 10 : undefined);

/**
 * ID of the video track a variant renders: its video stream's ID, which stays the same when the audio changes (a
 * variant pairs one video and one audio stream, so variant IDs change with the audio; track IDs are stable for a
 * loaded source, §S2.1). Variants without a video stream ID fall back to `variant-<variant ID>`.
 */
export function videoTrackId(t: Pick<ShakaTrack, "id" | "videoId">): string {
  return typeof t.videoId === "number" ? String(t.videoId) : `variant-${t.id}`;
}

/** A Shaka variant as a video track (id: videoTrackId). */
export function videoTrackOf(t: ShakaTrack): EngineVideoTrack {
  const v: EngineVideoTrack = { id: videoTrackId(t), active: t.active };
  if (typeof t.width === "number") v.width = t.width;
  if (typeof t.height === "number") v.height = t.height;
  const b = kbps(t.videoBandwidth ?? t.bandwidth);
  if (b !== undefined) v.bitrateKbps = b;
  const codecs = t.videoCodec ?? t.codecs;
  if (codecs) v.codecs = codecs;
  if (typeof t.frameRate === "number") v.frameRate = t.frameRate;
  if (t.hdr === "PQ") v.hdr = "pq";
  else if (t.hdr === "HLG") v.hdr = "hlg";
  else if (t.hdr === "SDR") v.hdr = "sdr";
  // A variant's `label` is its audio stream's label; the video track takes its own stream's label, or none.
  if (t.videoLabel) v.label = t.videoLabel;
  return v;
}

/**
 * The video renditions offered for selection: the variants that carry the active variant's audio (same audioId,
 * or same audio language when ids are absent), one per distinct video stream, highest bandwidth first. Audio-only
 * variants are skipped.
 */
export function videoTracksOf(variants: readonly ShakaTrack[]): EngineVideoTrack[] {
  const active = variants.find((v) => v.active);
  const sameAudio = (v: ShakaTrack): boolean => !active || (active.audioId !== null && v.audioId !== null ? v.audioId === active.audioId : v.audioLanguage === active.audioLanguage);
  const seen = new Set<string>();
  const out: EngineVideoTrack[] = [];
  for (const v of [...variants].filter((x) => x.videoId !== null || x.height !== null).filter(sameAudio).sort((a, b) => b.bandwidth - a.bandwidth)) {
    const key = v.videoId !== null ? `id:${v.videoId}` : `${v.width}x${v.height}@${v.bandwidth}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(videoTrackOf(v));
  }
  return out;
}

/** Stable id of a Shaka audio track (Shaka 5 audio tracks have no id): language, roles, label, channels, codecs. */
export function audioTrackId(t: ShakaAudioTrack): string {
  if (typeof t.id === "number") return `audio-${t.id}`;
  return `audio:${t.language}:${[...t.roles].sort().join("+")}:${t.label ?? ""}:${t.channelsCount ?? ""}:${t.codecs ?? ""}`;
}

const audioKind = (t: { roles: string[]; accessibilityPurpose?: unknown }): string => {
  if (t.roles.includes("description") || t.accessibilityPurpose === "visually_impaired") return "description";
  if (t.roles.includes("commentary")) return "commentary";
  if (t.roles.includes("dub")) return "dub";
  if (t.roles.includes("alternate")) return "alternate";
  return "main";
};

export function audioTrackOf(t: ShakaAudioTrack): EngineAudioTrack {
  const a: EngineAudioTrack = { id: audioTrackId(t), kind: audioKind(t), roles: [...t.roles], active: t.active, default: t.primary || t.roles.includes("main") };
  if (t.language && t.language !== "und") a.language = t.language;
  if (t.label) a.label = t.label;
  if (t.codecs) a.codecs = t.codecs;
  if (typeof t.channelsCount === "number") a.channels = t.channelsCount;
  return a;
}

export function textTrackOf(t: ShakaTextTrack): EngineTextTrack {
  const kind = t.kind === "caption" ? "captions" : t.kind === "subtitle" || !t.kind ? "subtitles" : t.kind;
  const x: EngineTextTrack = { id: String(t.id), kind, roles: [...t.roles], forced: t.forced || t.roles.includes("forced-subtitle"), active: t.active, default: t.primary };
  if (t.language && t.language !== "und") x.language = t.language;
  if (t.label) x.label = t.label;
  if (t.codecs) x.codecs = t.codecs;
  if (t.mimeType) x.mimeType = t.mimeType;
  if (t.originalTextId && /^sideloaded|^text-sideload/.test(t.originalTextId)) x.sideloaded = true;
  return x;
}

/** ABR caps as Shaka `abr.restrictions` (caps apply to ABR choices, §S5.1 rule 4). Absent caps are Infinity/0. */
export function restrictionsOf(c: AbrConstraints): { minBandwidth: number; maxBandwidth: number; minHeight: number; maxHeight: number; maxWidth: number; maxFrameRate: number } {
  const pos = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  return {
    minBandwidth: pos(c.minBitrateKbps) !== null ? pos(c.minBitrateKbps)! * 1000 : 0,
    maxBandwidth: pos(c.maxBitrateKbps) !== null ? pos(c.maxBitrateKbps)! * 1000 : Infinity,
    minHeight: pos(c.minHeight) ?? 0,
    maxHeight: pos(c.maxHeight) ?? Infinity,
    maxWidth: pos(c.maxWidth) ?? Infinity,
    maxFrameRate: pos(c.maxFrameRate) ?? Infinity,
  };
}

/**
 * True when Shaka's ABR restrictions allow a variant, with the checks of shaka.util.StreamUtils.meetsRestrictions:
 * width and height (the longer side read as the width), frame rate when known, and the variant's total bandwidth
 * (video and audio). Variants without a video size or frame rate pass those checks.
 */
export function meetsRestrictions(t: { width?: number | null; height?: number | null; frameRate?: number | null; bandwidth?: number | null }, r: ReturnType<typeof restrictionsOf>): boolean {
  const inRange = (x: number, min: number, max: number): boolean => x >= min && x <= max;
  if (typeof t.width === "number" && typeof t.height === "number" && t.width > 0 && t.height > 0) {
    const w = Math.max(t.width, t.height);
    const h = Math.min(t.width, t.height);
    if (!inRange(w, 0, r.maxWidth) || !inRange(h, r.minHeight, r.maxHeight)) return false;
  }
  if (typeof t.frameRate === "number" && t.frameRate > 0 && !inRange(t.frameRate, 0, r.maxFrameRate)) return false;
  if (typeof t.bandwidth === "number" && !inRange(t.bandwidth, r.minBandwidth, r.maxBandwidth)) return false;
  return true;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Fuzz of Shaka's backoff: the delay is multiplied by U(1 − f, 1 + f); streaming.retry asks for U(0.8, 1.2). */
export const RETRY_FUZZ_FACTOR = 0.2;

/**
 * streaming.retry.<manifest|segment> and timeoutMs.<…> as shaka.extern.RetryParameters (§S13.3 1002).
 *
 * The policy: maxAttempts attempts including the first; the delay before retry n (from 0) is
 * min(maxDelayMs, baseDelayMs·2ⁿ) × U(0.8, 1.2); one attempt is bounded by the timeout only. Shaka's backoff is
 * baseDelay·backoffFactorⁿ × U(1 − fuzzFactor, 1 + fuzzFactor) without a ceiling, so: baseDelay = the first delay
 * min(baseDelayMs, maxDelayMs), and backoffFactor 2 while the last delay stays under the ceiling (the sequences are
 * then equal); otherwise the factor that makes the last delay equal min(maxDelayMs, baseDelayMs·2^(maxAttempts−2)),
 * so no delay exceeds maxDelayMs (the delays in between are shorter than the policy's). Shaka's connection and stall
 * timeouts are disabled (0): only `timeout` bounds an attempt. Which failures are retried is decided by the
 * scheme-plugin wrapper of retry.ts (network errors, timeouts, 408, 429 and 5xx).
 */
export function retryParams(policy: unknown, timeoutMs: number | undefined): Record<string, number> | undefined {
  const p = (policy && typeof policy === "object" ? policy : {}) as Record<string, unknown>;
  const out: Record<string, number> = {};
  const max = num(p.maxAttempts);
  const base = num(p.baseDelayMs);
  const cap = num(p.maxDelayMs);
  if (max !== undefined) out.maxAttempts = max;
  if (base !== undefined) {
    const first = cap !== undefined ? Math.min(base, cap) : base;
    out.baseDelay = first;
    let factor = 2;
    if (cap !== undefined && max !== undefined && max >= 3 && first > 0) {
      const last = Math.min(cap, base * 2 ** (max - 2));
      factor = (last / first) ** (1 / (max - 2));
    }
    out.backoffFactor = Math.max(1, factor);
  }
  if (Object.keys(out).length > 0 || timeoutMs !== undefined) out.fuzzFactor = RETRY_FUZZ_FACTOR;
  if (timeoutMs !== undefined) {
    out.timeout = timeoutMs;
    out.connectionTimeout = 0;
    out.stallTimeout = 0;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The Shaka configuration for one load (§S4.7 → shaka.extern.PlayerConfiguration): buffer goals, retry
 * parameters, ABR (enabled, start estimate, caps, restrictToElementSize = capToViewport), low latency, and the
 * language preferences. Shaka makes the initial text choice the way the player's TrackManager does (§S2.1 track
 * rules), because a text stream selected after Shaka's load() but not chosen by it is reported active and never
 * streamed (Shaka 5.3.10, observed in Chromium and Firefox): textTrackDefault "on" → preferredText = the preferred
 * languages, then the forced track of the audio language (accessibility.handleForcedSubtitlesAutomatically);
 * "forced-only" → only the latter; "off" → neither, so no text is downloaded. After load() the adapter turns
 * handleForcedSubtitlesAutomatically off: text changes on audio switches are the player's (TrackManager.followAudio).
 */
export function shakaConfigFor(req: EngineLoadRequest, abrSection: Record<string, unknown> = {}): Record<string, unknown> {
  const streaming: Record<string, unknown> = {};
  if (req.buffer.forwardGoalSec !== undefined) streaming.bufferingGoal = req.buffer.forwardGoalSec;
  if (req.buffer.rebufferGoalSec !== undefined) streaming.rebufferingGoal = req.buffer.rebufferGoalSec;
  if (req.buffer.backwardSec !== undefined) streaming.bufferBehind = req.buffer.backwardSec;
  const timeouts = (req.retry.timeoutMs && typeof req.retry.timeoutMs === "object" ? req.retry.timeoutMs : {}) as Record<string, unknown>;
  const seg = retryParams(req.retry.segment, num(timeouts.segment));
  if (seg) streaming.retryParameters = seg;
  const ll = req.lowLatency.enabled;
  if (ll === true) streaming.lowLatencyMode = true;
  const manifest: Record<string, unknown> = {};
  const man = retryParams(req.retry.manifest, num(timeouts.manifest));
  if (man) manifest.retryParameters = man;
  const abr: Record<string, unknown> = { enabled: true, restrictions: restrictionsOf(req.abr), restrictToElementSize: abrSection.capToViewport !== false };
  if (typeof req.startBitrateKbps === "number") abr.defaultBandwidthEstimate = req.startBitrateKbps * 1000;
  if (typeof abrSection.minSwitchIntervalSec === "number") abr.switchInterval = abrSection.minSwitchIntervalSec;
  const cfg: Record<string, unknown> = {
    streaming,
    manifest,
    abr,
    preferredAudio: req.preferences.audioLanguages.map((language) => ({ language })),
    preferredText: req.preferences.textTrackDefault === "on" ? req.preferences.textLanguages.map((language) => ({ language })) : [],
    accessibility: { handleForcedSubtitlesAutomatically: req.preferences.textTrackDefault !== "off" },
  };
  return cfg;
}

const payloadOf = (v: unknown): JsonValue => {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (v instanceof Uint8Array) return base64(v);
  if (v instanceof ArrayBuffer) return base64(new Uint8Array(v));
  if (ArrayBuffer.isView(v)) return base64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  try {
    return JSON.parse(JSON.stringify(v)) as JsonValue;
  } catch {
    return String(v);
  }
};

/** emsg box → metadata {source: emsg} (§S5); presentation times as Shaka computed them. */
export function metadataFromEmsg(e: ShakaEmsg, utc?: (t: number) => string | undefined): Omit<EngineMetadataEvent, "generation"> {
  const m: Omit<EngineMetadataEvent, "generation"> = { type: "metadata", source: "emsg", scheme: e.schemeIdUri, value: e.value, id: String(e.id), startTime: e.startTime, payload: payloadOf(e.messageData) };
  if (Number.isFinite(e.endTime) && e.endTime > e.startTime) m.endTime = e.endTime;
  const u = utc?.(e.startTime);
  if (u) m.utc = u;
  return m;
}

/** XML text unescaping (the predefined entities and character references), as Shaka's TXml.getTextContents. */
export function xmlUnescape(t: string): string {
  return t.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, (_, e: string) => {
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "amp") return "&";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const cp = e.startsWith("#x") ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
}

/** Message data of a DASH EventStream Event (Shaka TXml node): the messageData attribute, else the text content. */
function eventMessageData(node: unknown): JsonValue {
  if (!node || typeof node !== "object") return null;
  const n = node as { attributes?: Record<string, string>; children?: unknown[] };
  const attrs = n.attributes ?? {};
  if (typeof attrs.messageData === "string") return base64(utf8Encode(attrs.messageData));
  const text = (n.children ?? []).filter((c): c is string => typeof c === "string").join("");
  if (attrs.contentEncoding === "base64") return text.trim();
  return base64(utf8Encode(xmlUnescape(text).trim()));
}

/** HLS DATERANGE scheme (§S5 daterange): CLASS, else urn:openplayer:hls:daterange (Shaka reports the Apple default). */
export const DATERANGE_DEFAULT_SCHEME = "urn:openplayer:hls:daterange";

/**
 * Timeline region (DASH EventStream, HLS EXT-X-DATERANGE) → metadata; `hls` selects the daterange source (§S5):
 * eventstream — payload = base64 of the message data (messageData attribute or the Event's text); daterange — payload =
 * the tag's attributes as strings (ID, CLASS and the attributes Shaka keeps; START-DATE and DURATION rebuilt from the
 * region), scheme = CLASS or urn:openplayer:hls:daterange.
 */
export function metadataFromRegion(r: ShakaRegion, hls: boolean, utc?: (t: number) => string | undefined): Omit<EngineMetadataEvent, "generation"> {
  const u = utc?.(r.startTime);
  let m: Omit<EngineMetadataEvent, "generation">;
  if (hls) {
    const attrs: Record<string, string> = { ID: r.id };
    const scheme = !r.schemeIdUri || r.schemeIdUri === "com.apple.quicktime.HLS" ? DATERANGE_DEFAULT_SCHEME : r.schemeIdUri;
    if (scheme !== DATERANGE_DEFAULT_SCHEME) attrs.CLASS = scheme;
    if (u) attrs["START-DATE"] = u;
    if (Number.isFinite(r.endTime) && r.endTime > r.startTime) attrs.DURATION = String(Math.round((r.endTime - r.startTime) * 1000) / 1000);
    for (const f of r.values ?? []) if (typeof f.key === "string") attrs[f.key] = typeof f.data === "string" ? f.data : String(payloadOf(f.data));
    m = { type: "metadata", source: "daterange", scheme, id: r.id, startTime: r.startTime, payload: attrs };
  } else {
    m = { type: "metadata", source: "eventstream", scheme: r.schemeIdUri, value: r.value, id: r.id, startTime: r.startTime, payload: eventMessageData(r.eventNode) };
  }
  if (Number.isFinite(r.endTime) && r.endTime > r.startTime) m.endTime = r.endTime;
  if (u) m.utc = u;
  return m;
}

/** ID3 timed metadata (Shaka `metadata` event) → metadata {source: id3}. */
export function metadataFromId3(startTime: number, endTime: number | null | undefined, frame: ShakaMetadataFrame, utc?: (t: number) => string | undefined): Omit<EngineMetadataEvent, "generation"> {
  const m: Omit<EngineMetadataEvent, "generation"> = { type: "metadata", source: "id3", scheme: frame.key, startTime, payload: payloadOf(frame.data) };
  if (frame.description) m.value = frame.description;
  if (typeof endTime === "number" && Number.isFinite(endTime) && endTime > startTime) m.endTime = endTime;
  const u = utc?.(startTime);
  if (u) m.utc = u;
  return m;
}

/** shaka.extern.Stats → EngineStats. */
export function statsOf(s: ShakaStats, variant: EngineVideoTrack | null, bufferSec: number | null): EngineStats {
  const n = (v: number): number | null => (Number.isFinite(v) && v >= 0 ? v : null);
  return {
    bandwidthKbps: n(s.estimatedBandwidth) !== null ? Math.round(s.estimatedBandwidth / 100) / 10 : null,
    decodedFrames: n(s.decodedFrames),
    droppedFrames: n(s.droppedFrames),
    corruptedFrames: n(s.corruptedFrames),
    variant,
    bytesDownloaded: n(s.bytesDownloaded),
    decoderName: s.currentCodecs || null,
    bufferSec,
    latencySec: n(s.liveLatency),
    manifestTimeMs: n(s.manifestTimeSeconds) !== null ? Math.round(s.manifestTimeSeconds * 1000) : null,
  };
}
