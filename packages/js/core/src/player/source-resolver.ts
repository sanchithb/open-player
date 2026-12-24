/**
 * SourceResolver (§7 module 4): format detection (§S2.1 Source.type "auto") and engine choice (§S5,
 * playback.engine resolved with the §S1 key chain).
 *
 * Format detection, in order: the declared Source.type (anything but "auto"); the URL scheme (udp:// →
 * mpegts-udp, rtp:// → rtp, rtsp:// and rtsps:// → rtsp, file:, content:, pkg: → local); the path extension
 * of the URL without query and fragment (.mpd → dash; .m3u8, .m3u → hls; …/.ism/Manifest and .isml/Manifest →
 * mss; .mp4 .m4v .m4a .mp3 .webm .ogg … → progressive); then the Content-Type of a HEAD response, when a probe
 * is available (application/dash+xml → dash; application/vnd.apple.mpegurl, application/x-mpegurl,
 * audio/mpegurl, audio/x-mpegurl → hls; application/vnd.ms-sstr+xml → mss; video/* and audio/* →
 * progressive); anything else is progressive.
 *
 * Engine choice: Source.engine (when not "auto") names the only engine; otherwise playback.engine, resolved with
 * the key chain, is "auto", one engine ID or an ordered list. "auto" (alone or inside a list) expands to the
 * registered engines in descending EngineFactory.canPlay() preference, registration order breaking ties, without
 * repeating engines already listed. Engines that are not registered are skipped (logged); engines whose
 * canPlay() is 0 count as a 2002 failure and the next one is tried.
 */
import type { EngineFactory, MediaFormat, SourceInfo, SourceType } from "../engine/types.js";
import type { PlatformServices } from "../platform/services.js";
import { resolvePerPlatform } from "../platform/key-chain.js";
import { isPlainObject } from "../util/json.js";

export const FORMAT_MIME: Readonly<Partial<Record<MediaFormat, string>>> = {
  dash: "application/dash+xml",
  hls: "application/x-mpegurl",
  mss: "application/vnd.ms-sstr+xml",
};

const PROGRESSIVE_EXT: Readonly<Record<string, string>> = {
  mp4: "video/mp4", m4v: "video/mp4", m4a: "audio/mp4", mp4a: "audio/mp4", mov: "video/quicktime",
  webm: "video/webm", weba: "audio/webm", mkv: "video/x-matroska", ogv: "video/ogg", ogg: "audio/ogg", oga: "audio/ogg",
  opus: "audio/ogg", mp3: "audio/mpeg", aac: "audio/aac", flac: "audio/flac", wav: "audio/wav", ts: "video/mp2t",
};

/** Path of a URL without query and fragment, lower-cased; null when the URL has no scheme. */
function pathOf(url: string): string {
  const noFrag = url.split("#")[0] ?? "";
  return (noFrag.split("?")[0] ?? "").toLowerCase();
}

/** Scheme in lower case ("https"), or "" for relative URLs. */
export function schemeOf(url: string): string {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
  return m ? m[1]!.toLowerCase() : "";
}

/** Format from the URL alone (scheme, then extension); null when undecided. */
export function formatFromUrl(url: string): { format: MediaFormat; mimeType?: string } | null {
  const scheme = schemeOf(url);
  if (scheme === "udp") return { format: "mpegts-udp", mimeType: "video/mp2t" };
  if (scheme === "rtp") return { format: "rtp", mimeType: "video/mp2t" };
  if (scheme === "rtsp" || scheme === "rtsps") return { format: "rtsp" };
  if (scheme === "file" || scheme === "content" || scheme === "pkg") return { format: "local" };
  const path = pathOf(url);
  if (/\.mpd$/.test(path)) return { format: "dash", mimeType: FORMAT_MIME.dash! };
  if (/\.m3u8?$/.test(path)) return { format: "hls", mimeType: FORMAT_MIME.hls! };
  if (/\.isml?\/manifest$/.test(path)) return { format: "mss", mimeType: FORMAT_MIME.mss! };
  const ext = /\.([a-z0-9]+)$/.exec(path)?.[1];
  if (ext && PROGRESSIVE_EXT[ext]) return { format: "progressive", mimeType: PROGRESSIVE_EXT[ext]! };
  if (scheme === "data" || scheme === "blob") return { format: "progressive" };
  return null;
}

/** Format from a Content-Type value; null when it says nothing. */
export function formatFromMime(contentType: string | null | undefined): MediaFormat | null {
  if (!contentType) return null;
  const t = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (t === "application/dash+xml") return "dash";
  if (t === "application/vnd.apple.mpegurl" || t === "application/x-mpegurl" || t === "audio/mpegurl" || t === "audio/x-mpegurl") return "hls";
  if (t === "application/vnd.ms-sstr+xml") return "mss";
  if (t.startsWith("video/") || t.startsWith("audio/")) return "progressive";
  return null;
}

export interface DetectOptions {
  /** HEAD probe returning the Content-Type, or null. Omitted: no network probe. */
  probeContentType?: (url: string) => Promise<string | null>;
}

/** Detects the format of a source (see the module rules). */
export async function detectFormat(source: { url: string; type?: SourceType | string }, opts: DetectOptions = {}): Promise<{ format: MediaFormat; mimeType?: string; via: "declared" | "url" | "content-type" | "default" }> {
  const declared = source.type;
  if (typeof declared === "string" && declared !== "auto") {
    const format = declared as MediaFormat;
    const fromUrl = formatFromUrl(source.url);
    const mime = FORMAT_MIME[format] ?? (fromUrl && fromUrl.format === format ? fromUrl.mimeType : undefined);
    return mime ? { format, mimeType: mime, via: "declared" } : { format, via: "declared" };
  }
  const u = formatFromUrl(source.url);
  if (u) return { ...u, via: "url" };
  const scheme = schemeOf(source.url);
  if (opts.probeContentType && (scheme === "http" || scheme === "https")) {
    try {
      const ct = await opts.probeContentType(source.url);
      const f = formatFromMime(ct);
      if (f) {
        const mime = f === "progressive" ? (ct ?? "").split(";")[0]!.trim() : FORMAT_MIME[f];
        return mime ? { format: f, mimeType: mime, via: "content-type" } : { format: f, via: "content-type" };
      }
    } catch {
      // a failed probe leaves the default
    }
  }
  return { format: "progressive", via: "default" };
}

/** Normalises a ConfigEngineChoice ("auto", an ID or a list) to a list. */
export function engineChoiceList(choice: unknown): string[] {
  if (typeof choice === "string" && choice.length > 0) return [choice];
  if (Array.isArray(choice)) return choice.filter((x): x is string => typeof x === "string" && x.length > 0);
  return ["auto"];
}

/** The engine choice for a source: Source.engine, else playback.engine resolved with the key chain. */
export function engineChoice(source: Record<string, unknown>, playback: Record<string, unknown>, chain: readonly string[]): string[] {
  if (typeof source.engine === "string" && source.engine.length > 0 && source.engine !== "auto") return [source.engine];
  const map = playback.engine;
  const resolved = isPlainObject(map) ? resolvePerPlatform(map as Record<string, unknown>, chain) : map;
  return engineChoiceList(resolved ?? "auto");
}

export interface EngineCandidate {
  factory: EngineFactory;
  preference: number;
}

export interface EngineOrder {
  candidates: EngineFactory[];
  /** Engines named by the choice but not registered. */
  unknown: string[];
  /** Engines that declared they cannot play the source (canPlay 0). */
  rejected: string[];
}

/** Orders the registered engines for a source (see the module rules). */
export async function orderEngines(choice: readonly string[], factories: readonly EngineFactory[], info: SourceInfo, platform: PlatformServices): Promise<EngineOrder> {
  const prefs = new Map<string, number>();
  for (const f of factories) {
    let p = 0;
    try {
      p = await f.canPlay(info, platform);
    } catch {
      p = 0;
    }
    prefs.set(f.id, Number.isFinite(p) && p > 0 ? p : 0);
  }
  const byId = new Map(factories.map((f) => [f.id, f] as const));
  const out: EngineFactory[] = [];
  const unknown: string[] = [];
  const rejected: string[] = [];
  const push = (f: EngineFactory): void => {
    if (out.includes(f) || rejected.includes(f.id)) return;
    if ((prefs.get(f.id) ?? 0) <= 0) {
      rejected.push(f.id);
      return;
    }
    out.push(f);
  };
  for (const id of choice) {
    if (id === "auto") {
      const auto = factories.map((f, i) => ({ f, i, p: prefs.get(f.id) ?? 0 })).filter((x) => x.p > 0).sort((a, b) => b.p - a.p || a.i - b.i);
      for (const a of auto) if (!choice.includes(a.f.id)) push(a.f);
      continue;
    }
    const f = byId.get(id);
    if (!f) {
      if (!unknown.includes(id)) unknown.push(id);
      continue;
    }
    push(f);
  }
  return { candidates: out, unknown, rejected };
}
