/**
 * License message and response formats (§S6.4 steps 3 and 6): PlayReady key messages, ClearKey requests and JWK
 * sets, JSON request templates, JSON response unwrapping, Retry-After, PSSH boxes.
 *
 * Rules made exact here (proposed spec text in the WEB-2 report):
 *  - A JSON request template is walked depth first: every string value is a macro template (values inserted as JSON
 *    strings, never re-parsed); numbers, booleans and null are copied; member names are literal.
 *  - JSON response unwrapping reads the dot path; a string is decoded with `encoding`; an object or array at the path
 *    is its compact JSON text (only with encoding raw); anything else — not JSON, a missing path, a decoding failure —
 *    is 4005 DRM_LICENSE_INVALID.
 *  - Retry-After is delta-seconds or an HTTP-date; the delay honoured is at most 30 s (larger values are capped).
 */
import { TextDecoderLite } from "../config/jws.js";
import { base64Decode, base64url, fromHex, toHex, utf8Encode } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";

const decoder = new TextDecoderLite();

export function utf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

// ---------------------------------------------------------------- PlayReady

/** Decodes UTF-16LE (the EME PlayReady key message). */
export function utf16le(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode(bytes[i]! | (bytes[i + 1]! << 8));
  return s;
}

/**
 * Unpacks an EME PlayReady key message (UTF-16 XML `PlayReadyKeyMessage`, §S6.4 step 3): the base64 `<Challenge>`
 * is the body and the `<HttpHeaders>` are applied. Returns null when the message is not such a document (some
 * engines unpack it themselves).
 */
export function unpackPlayReady(message: Uint8Array): { body: Uint8Array; headers: Record<string, string> } | null {
  if (message.length < 4) return null;
  const text = utf16le(message);
  if (!text.includes("PlayReadyKeyMessage")) return null;
  const challenge = /<Challenge[^>]*>([\s\S]*?)<\/Challenge>/.exec(text);
  if (!challenge) return null;
  let body: Uint8Array;
  try {
    body = base64Decode(challenge[1]!.trim());
  } catch {
    return null;
  }
  const headers: Record<string, string> = {};
  const re = /<HttpHeader>\s*<name>([\s\S]*?)<\/name>\s*<value>([\s\S]*?)<\/value>\s*<\/HttpHeader>/g;
  for (let m = re.exec(text); m; m = re.exec(text)) headers[m[1]!.trim()] = m[2]!.trim();
  return { body, headers };
}

// ---------------------------------------------------------------- ClearKey (W3C)

/** Key IDs (base64url) of a ClearKey license request `{"kids":[…],"type":…}`, or null when it is not one. */
export function clearKeyRequestKids(message: Uint8Array): { kids: string[]; type: string } | null {
  try {
    const doc = JSON.parse(utf8(message)) as unknown;
    if (!isPlainObject(doc) || !Array.isArray(doc.kids)) return null;
    const kids = doc.kids.filter((k): k is string => typeof k === "string").map((k) => base64url(base64Decode(k)));
    return { kids, type: typeof doc.type === "string" ? doc.type : "temporary" };
  } catch {
    return null;
  }
}

/** Builds a ClearKey JWK set for the requested key IDs from known keys (both base64url); missing keys are left out. */
export function clearKeyLicense(kids: readonly string[], keys: Readonly<Record<string, string>>, type = "temporary"): { license: Uint8Array; found: number } {
  const norm: Record<string, string> = {};
  for (const [k, v] of Object.entries(keys)) {
    try {
      norm[base64url(base64Decode(k))] = base64url(base64Decode(v));
    } catch {
      // invalid inline key: ignored
    }
  }
  const out: Array<{ kty: string; kid: string; k: string }> = [];
  for (const kid of kids) if (norm[kid] && !out.some((x) => x.kid === kid)) out.push({ kty: "oct", kid, k: norm[kid]! });
  return { license: utf8Encode(JSON.stringify({ keys: out, type })), found: out.length };
}

/** Key IDs (lower-case hex) of a ClearKey JWK set, or null when it is not one. */
export function clearKeyLicenseKids(license: Uint8Array): string[] | null {
  try {
    const doc = JSON.parse(utf8(license)) as unknown;
    if (!isPlainObject(doc) || !Array.isArray(doc.keys)) return null;
    return doc.keys.filter(isPlainObject).map((k) => (typeof k.kid === "string" ? toHex(base64Decode(k.kid)) : "")).filter((x) => x.length > 0);
  } catch {
    return null;
  }
}

/** base64url key ID → lower-case hex. */
export function kidToHex(kid: string): string {
  try {
    return toHex(base64Decode(kid));
  } catch {
    return kid.toLowerCase().replace(/-/g, "");
  }
}

// ---------------------------------------------------------------- PSSH

/** One `pssh` box (ISO/IEC 23001-7). */
export interface PsshBox {
  systemId: string;
  version: number;
  /** Key IDs (version 1), lower-case hex. */
  kids: string[];
  data: Uint8Array;
}

/** Reads the `pssh` boxes of an init-data buffer (EME initDataType cenc); unknown bytes are skipped. */
export function parsePssh(init: Uint8Array): PsshBox[] {
  const out: PsshBox[] = [];
  let off = 0;
  const u32 = (o: number): number => ((init[o]! << 24) | (init[o + 1]! << 16) | (init[o + 2]! << 8) | init[o + 3]!) >>> 0;
  while (off + 8 <= init.length) {
    const size = u32(off);
    const type = String.fromCharCode(init[off + 4]!, init[off + 5]!, init[off + 6]!, init[off + 7]!);
    if (size < 8 || off + size > init.length) break;
    if (type === "pssh" && size >= 32) {
      const version = init[off + 8]!;
      const sid = toHex(init.subarray(off + 12, off + 28));
      const systemId = `${sid.slice(0, 8)}-${sid.slice(8, 12)}-${sid.slice(12, 16)}-${sid.slice(16, 20)}-${sid.slice(20)}`;
      let p = off + 28;
      const kids: string[] = [];
      if (version > 0 && p + 4 <= off + size) {
        const n = u32(p);
        p += 4;
        for (let i = 0; i < n && p + 16 <= off + size; i++, p += 16) kids.push(toHex(init.subarray(p, p + 16)));
      }
      const dataSize = p + 4 <= off + size ? u32(p) : 0;
      const data = init.subarray(Math.min(p + 4, off + size), Math.min(p + 4 + dataSize, off + size));
      out.push({ systemId, version, kids, data });
    }
    off += size;
  }
  return out;
}

// ---------------------------------------------------------------- JSON templates and responses

/** Collects the string leaves of a JSON template, in walk order. */
export function templateStrings(t: unknown, out: string[] = []): string[] {
  if (typeof t === "string") out.push(t);
  else if (Array.isArray(t)) for (const x of t) templateStrings(x, out);
  else if (isPlainObject(t)) for (const v of Object.values(t)) templateStrings(v, out);
  return out;
}

/** Rebuilds a JSON template with its string leaves replaced, in walk order, by `values`. */
export function fillTemplate(t: unknown, values: readonly string[]): unknown {
  let i = 0;
  const walk = (x: unknown): unknown => {
    if (typeof x === "string") return values[i++] ?? "";
    if (Array.isArray(x)) return x.map(walk);
    if (isPlainObject(x)) {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(x)) o[k] = walk(v);
      return o;
    }
    return x;
  };
  return walk(t);
}

/** Value at a dot path of a JSON document (§S6.4 step 6 `path`), or undefined. */
export function atDotPath(doc: unknown, path: string): unknown {
  let cur: unknown = doc;
  for (const seg of path.split(".")) {
    if (Array.isArray(cur) && /^\d+$/.test(seg)) cur = cur[Number(seg)];
    else if (isPlainObject(cur) && Object.prototype.hasOwnProperty.call(cur, seg)) cur = cur[seg];
    else return undefined;
  }
  return cur;
}

export class LicenseFormatError extends Error {}

/** Decodes a license string with drm.keySystems.<ks>.response.encoding. */
export function decodeLicense(value: string, encoding: string): Uint8Array {
  switch (encoding) {
    case "hex":
      if (!/^([0-9a-fA-F]{2})*$/.test(value)) throw new LicenseFormatError("license is not hex");
      return fromHex(value);
    case "raw":
      return utf8Encode(value);
    case "base64":
    case "base64url":
    default:
      try {
        return base64Decode(value.replace(/\s+/g, ""));
      } catch {
        throw new LicenseFormatError(`license is not ${encoding}`);
      }
  }
}

export interface UnwrappedLicense {
  license: Uint8Array;
  /** JSON responses: op.policy (§S6.4 step 6). */
  policy?: { maxHeight?: number; expiresAt?: string; renewAfterSec?: number };
  /** JSON responses: op.fingerprintToken (§S6.11). */
  fingerprintToken?: string;
  /** JSON responses: overlay commands at response.overlaysPath (§S7.5). */
  overlays?: unknown[];
}

/** §S6.4 step 6: raw, or JSON with path + encoding (and the op.* extensions). Throws LicenseFormatError. */
export function unwrapLicense(body: Uint8Array, response: Record<string, unknown>): UnwrappedLicense {
  if (response.format !== "json") return { license: body };
  let doc: unknown;
  try {
    doc = JSON.parse(utf8(body));
  } catch {
    throw new LicenseFormatError("license response is not JSON");
  }
  const path = typeof response.path === "string" ? response.path : "";
  const v = path ? atDotPath(doc, path) : undefined;
  const encoding = typeof response.encoding === "string" ? response.encoding : "base64";
  let license: Uint8Array;
  if (typeof v === "string") license = decodeLicense(v, encoding);
  else if (v !== undefined && v !== null && typeof v === "object" && encoding === "raw") license = utf8Encode(JSON.stringify(v));
  else throw new LicenseFormatError(`license response has no ${encoding} string at ${path || "(no path)"}`);
  const out: UnwrappedLicense = { license };
  const policy = atDotPath(doc, "op.policy");
  if (isPlainObject(policy)) {
    const p: NonNullable<UnwrappedLicense["policy"]> = {};
    if (typeof policy.maxHeight === "number" && policy.maxHeight > 0) p.maxHeight = policy.maxHeight;
    if (typeof policy.expiresAt === "string") p.expiresAt = policy.expiresAt;
    if (typeof policy.renewAfterSec === "number" && policy.renewAfterSec >= 0) p.renewAfterSec = policy.renewAfterSec;
    out.policy = p;
  }
  const token = atDotPath(doc, "op.fingerprintToken");
  if (typeof token === "string") out.fingerprintToken = token;
  const overlays = atDotPath(doc, typeof response.overlaysPath === "string" ? response.overlaysPath : "op.overlays");
  if (Array.isArray(overlays)) out.overlays = overlays;
  return out;
}

// ---------------------------------------------------------------- transport

/** Maximum delay honoured for Retry-After (§S6.4 step 5). */
export const RETRY_AFTER_MAX_MS = 30000;

/** Retry-After (delta-seconds or HTTP-date) in ms, capped at 30 s; null when absent or invalid. */
export function retryAfterMs(headers: Readonly<Record<string, string>>, wallNow: number): number | null {
  let v: string | undefined;
  for (const [k, x] of Object.entries(headers)) if (k.toLowerCase() === "retry-after") v = x;
  if (v === undefined) return null;
  const t = v.trim();
  let ms: number | null = null;
  if (/^\d+$/.test(t)) ms = Number(t) * 1000;
  else {
    const d = Date.parse(t);
    if (Number.isFinite(d)) ms = Math.max(0, d - wallNow);
  }
  if (ms === null || !Number.isFinite(ms)) return null;
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(0, ms));
}

/** Statuses retried by the license pipeline (§S6.4 step 5): 408, 429 and 5xx (network errors are status 0). */
export function isRetryableLicenseStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** Sets a header, replacing any existing one with the same name in another case. */
export function setHeader(headers: Record<string, string>, name: string, value: string): void {
  for (const k of Object.keys(headers)) if (k.toLowerCase() === name.toLowerCase()) delete headers[k];
  headers[name] = value;
}

/** Host (with port) of a URL, or null. */
export function urlHost(url: string): string | null {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#@]*@)?([^/?#]+)/i.exec(url);
  return m ? m[2]!.toLowerCase() : null;
}
