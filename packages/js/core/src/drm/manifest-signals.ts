/**
 * Content-protection signals read from manifest text (§S6.2), for prefetchLicense() and engines without a
 * manifest model of their own. A light reader, not a manifest parser: DASH `ContentProtection` elements (system ID,
 * `cenc:default_KID`, `cenc:pssh`, `dashif:Laurl` / `ms:laurl` / `clearkey:Laurl`) with the codecs and MIME types of
 * the Representations, and HLS `EXT-X-SESSION-KEY` / `EXT-X-KEY` tags (METHOD, KEYFORMAT, URI) with the CODECS of
 * `EXT-X-STREAM-INF`.
 */
import type { ContentProtectionSignal, SelectionMedia } from "../engine/types.js";
import { base64Decode } from "../util/encoding.js";
import { MP4_PROTECTION_SCHEME, normaliseSystemId } from "./keysystems.js";
import { parsePssh } from "./formats.js";

export interface ManifestSignals {
  signals: ContentProtectionSignal[];
  media: SelectionMedia;
}

const attr = (tag: string, name: string): string | undefined => {
  const re = new RegExp(`(?:^|\\s)${name.replace(/[.:]/g, "\\$&")}\\s*=\\s*("([^"]*)"|'([^']*)')`);
  const m = re.exec(tag);
  return m ? (m[2] ?? m[3]) : undefined;
};

const unescapeXml = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Signals of a DASH MPD. */
export function dashSignals(mpd: string): ManifestSignals {
  const signals: ContentProtectionSignal[] = [];
  const videoTypes: string[] = [];
  const audioTypes: string[] = [];
  const schemes: string[] = [];
  const cpRe = /<(?:[A-Za-z0-9_]+:)?ContentProtection\b([^>]*?)(\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?ContentProtection>)/g;
  for (let m = cpRe.exec(mpd); m; m = cpRe.exec(mpd)) {
    const attrs = m[1] ?? "";
    const inner = m[3] ?? "";
    const scheme = (attr(attrs, "schemeIdUri") ?? "").trim();
    const value = attr(attrs, "value");
    const kid = attr(attrs, "cenc:default_KID");
    const s: ContentProtectionSignal = {};
    const kids = kid ? [kid.replace(/-/g, "").toLowerCase()] : [];
    if (scheme.toLowerCase() === MP4_PROTECTION_SCHEME) {
      s.systemId = MP4_PROTECTION_SCHEME;
      if (value) {
        s.scheme = value.toLowerCase();
        if (!schemes.includes(s.scheme)) schemes.push(s.scheme);
      }
    } else if (/^urn:uuid:/i.test(scheme)) {
      s.systemId = normaliseSystemId(scheme);
    } else {
      continue;
    }
    const pssh = /<(?:[A-Za-z0-9_]+:)?pssh[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?pssh>/.exec(inner);
    if (pssh) {
      try {
        const bytes = base64Decode(pssh[1]!.trim());
        s.initDataType = "cenc";
        s.initData = bytes;
        for (const box of parsePssh(bytes)) for (const k of box.kids) if (!kids.includes(k)) kids.push(k);
      } catch {
        // malformed pssh: ignored
      }
    }
    const laurl = /<(?:dashif:Laurl|ms:laurl|clearkey:Laurl|Laurl)\b[^>]*?(?:licenseUrl\s*=\s*"([^"]*)"[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:dashif:Laurl|ms:laurl|clearkey:Laurl|Laurl)>)/i.exec(inner);
    if (laurl) {
      const u = (laurl[1] ?? laurl[2] ?? "").trim();
      if (u) s.licenseUrl = unescapeXml(u);
    }
    if (kids.length) s.kids = kids;
    signals.push(s);
  }
  const repRe = /<(?:[A-Za-z0-9_]+:)?(AdaptationSet|Representation)\b([^>]*)>/g;
  let setMime = "";
  let setCodecs = "";
  for (let m = repRe.exec(mpd); m; m = repRe.exec(mpd)) {
    const a = m[2] ?? "";
    if (m[1] === "AdaptationSet") {
      setMime = attr(a, "mimeType") ?? "";
      setCodecs = attr(a, "codecs") ?? "";
      const ct = attr(a, "contentType");
      if (!setMime && ct) setMime = `${ct}/mp4`;
      continue;
    }
    const mime = attr(a, "mimeType") ?? setMime;
    const codecs = attr(a, "codecs") ?? setCodecs;
    if (!mime || !codecs) continue;
    const t = `${mime}; codecs="${codecs}"`;
    if (mime.startsWith("video/") && !videoTypes.includes(t)) videoTypes.push(t);
    if (mime.startsWith("audio/") && !audioTypes.includes(t)) audioTypes.push(t);
  }
  const media: SelectionMedia = { videoTypes, audioTypes, initDataTypes: ["cenc"] };
  if (schemes.length) media.schemes = schemes;
  return { signals, media };
}

const hlsAttrs = (line: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out[m[1]!] = m[3] ?? m[2]!;
  return out;
};

/** Signals of an HLS playlist (multivariant or media). Relative key URIs are resolved against `baseUrl`. */
export function hlsSignals(text: string, baseUrl?: string): ManifestSignals {
  const signals: ContentProtectionSignal[] = [];
  const videoTypes: string[] = [];
  const audioTypes: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXT-X-SESSION-KEY:") || line.startsWith("#EXT-X-KEY:")) {
      const a = hlsAttrs(line.slice(line.indexOf(":") + 1));
      const method = (a.METHOD ?? "").toUpperCase();
      if (!method || method === "NONE") continue;
      const s: ContentProtectionSignal = { keyFormat: a.KEYFORMAT ?? "identity", scheme: method === "AES-128" ? "aes-128" : method === "SAMPLE-AES-CTR" ? "cenc" : "cbcs" };
      if (a.URI) {
        let uri = a.URI;
        if (baseUrl) uri = resolveUrl(baseUrl, uri);
        s.licenseUrl = uri;
      }
      signals.push(s);
    } else if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const codecs = (hlsAttrs(line.slice(18)).CODECS ?? "").split(",").map((c) => c.trim()).filter(Boolean);
      for (const c of codecs) {
        const isAudio = /^(mp4a|ac-3|ec-3|opus|flac|alac)/i.test(c);
        const t = `${isAudio ? "audio" : "video"}/mp4; codecs="${c}"`;
        if (isAudio ? !audioTypes.includes(t) : !videoTypes.includes(t)) (isAudio ? audioTypes : videoTypes).push(t);
      }
    }
  }
  return { signals, media: { videoTypes, audioTypes } };
}

/** RFC 3986 reference resolution for http(s)-like URLs (no DOM URL in the core). */
export function resolveUrl(base: string, ref: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return ref;
  const m = /^([a-z][a-z0-9+.-]*:)(\/\/[^/?#]*)?([^?#]*)/i.exec(base);
  if (!m) return ref;
  const scheme = m[1]!;
  const authority = m[2] ?? "";
  if (ref.startsWith("//")) return scheme + ref;
  const [refPath, refRest] = splitRest(ref);
  let path: string;
  if (refPath.startsWith("/")) path = refPath;
  else if (refPath === "") path = m[3] ?? "/";
  else path = (m[3] ?? "/").replace(/[^/]*$/, "") + refPath;
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "..") {
      if (out.length > 1) out.pop();
    } else if (seg !== ".") out.push(seg);
  }
  let joined = out.join("/");
  if (/\/\.{1,2}$/.test(path) && !joined.endsWith("/")) joined += "/";
  return scheme + authority + (joined.startsWith("/") ? joined : `/${joined}`) + refRest;
}

function splitRest(ref: string): [string, string] {
  const i = ref.search(/[?#]/);
  return i < 0 ? [ref, ""] : [ref.slice(0, i), ref.slice(i)];
}

/** Signals of a manifest by format. */
export function manifestSignals(text: string, format: "dash" | "hls" | string, baseUrl?: string): ManifestSignals {
  if (format === "dash") return dashSignals(text);
  if (format === "hls") return hlsSignals(text, baseUrl);
  return { signals: [], media: {} };
}
