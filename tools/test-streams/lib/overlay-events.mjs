// In-band overlay commands for the test streams (plan.md §S7.5): the overlay objects carried by dash-overlay-events
// and hls-overlay-daterange, their signatures (§S7.4 rule 9, §S12.2 signature profile), and the carriages:
// DASH MPD EventStream, emsg version 1 boxes (JSON, CBOR, ID3 TXXX and PRIV in https://aomedia.org/emsg/ID3) and
// HLS EXT-X-DATERANGE with X-OP-PAYLOAD. node: built-ins only.
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseBoxes } from "./mp4.mjs";
import { REPO_ROOT } from "./util.mjs";

/** DASH EventStream / emsg scheme of overlay commands (§S7.5). */
export const OVERLAY_SCHEME = "https://openplayer.dev/scheme/overlay/v1";
/** emsg scheme of ID3 timed metadata (AOM "Carriage of ID3 Timed Metadata in CMAF"). */
export const ID3_EMSG_SCHEME = "https://aomedia.org/emsg/ID3";
/** ID3 TXXX description and PRIV owner of overlay commands (§S7.5). */
export const OVERLAY_ID3_OWNER = "dev.openplayer.overlay";
/** HLS EXT-X-DATERANGE CLASS of overlay commands (§S7.5). */
export const OVERLAY_DATERANGE_CLASS = "dev.openplayer.overlay";
/** Test signing key of purpose overlay (conformance/fixtures/keys, TEST ONLY). */
export const OVERLAY_SIGNING_KID = "test-ovl-2026";
export const OVERLAY_SIGNING_KEY_FILE = path.join(REPO_ROOT, "conformance", "fixtures", "keys", `${OVERLAY_SIGNING_KID}.private.jwk.json`);
/** EXT-X-PROGRAM-DATE-TIME of the first segment of hls-overlay-daterange (position 0). */
export const HLS_PROGRAM_DATE_TIME = "2026-12-18T10:00:00.000Z";
/** event_duration of ID3 emsg boxes: no duration (AOM id3-emsg). */
export const ID3_NO_DURATION = 0xffffffff;
/** emsg timescale (ticks per second). */
export const EMSG_TIMESCALE = 1000;

// ------------------------------------------------------------------------------------------ JSON canonicalisation

/**
 * JCS (RFC 8785): object members sorted by their names' UTF-16 code units, no insignificant whitespace, numbers as
 * ECMAScript Number::toString writes them and strings as JSON.stringify escapes them (both what JSON.stringify does).
 */
export function jcs(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("JCS: non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${jcs(value[k])}`).join(",")}}`;
  }
  throw new Error(`JCS: unsupported ${typeof value}`);
}

// ------------------------------------------------------------------------------------------ signature

const b64url = (data) => Buffer.from(data).toString("base64url");

/** The private JWK of the overlay test key (read once). */
let signingKey = null;
export function overlaySigningKey(file = OVERLAY_SIGNING_KEY_FILE) {
  if (signingKey && signingKey.file === file) return signingKey;
  const jwk = JSON.parse(readFileSync(file, "utf8"));
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.d !== "string") throw new Error(`${file} is not a private Ed25519 JWK`);
  signingKey = { file, kid: jwk.kid ?? OVERLAY_SIGNING_KID, key: createPrivateKey({ key: jwk, format: "jwk" }) };
  return signingKey;
}

/**
 * Signs an overlay command (§S7.3 `sig`): a JWS compact serialisation with a detached, unencoded payload (RFC 7797):
 * protected header {"alg":"EdDSA","kid":<kid>,"b64":false,"crit":["b64"]}, payload = UTF-8 of JCS(overlay without
 * sig), signing input = ASCII(BASE64URL(header)) || "." || payload, serialisation BASE64URL(header) + ".." +
 * BASE64URL(signature). Returns a copy of the overlay with `sig` as its last member.
 */
export function signOverlay(overlay, key = overlaySigningKey()) {
  const { sig: _old, ...unsigned } = overlay;
  const header = b64url(JSON.stringify({ alg: "EdDSA", kid: key.kid, b64: false, crit: ["b64"] }));
  const input = Buffer.concat([Buffer.from(`${header}.`, "ascii"), Buffer.from(jcs(unsigned), "utf8")]);
  return { ...unsigned, sig: `${header}..${b64url(sign(null, input, key.key))}` };
}

// ------------------------------------------------------------------------------------------ CBOR (RFC 8949)

function cborHead(major, n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`CBOR: bad length or value ${n}`);
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  }
  if (n < 0x100000000) {
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  }
  const b = Buffer.alloc(9);
  b[0] = (major << 5) | 27;
  b.writeBigUInt64BE(BigInt(n), 1);
  return b;
}

/**
 * CBOR encoding of a JSON value: definite lengths, shortest heads; text strings (major type 3) for strings and map
 * keys; integers as major types 0/1; other numbers as float64; true, false and null as simple values. Map members
 * keep the object's member order.
 */
export function cborEncode(value) {
  if (value === null) return Buffer.from([0xf6]);
  if (value === true) return Buffer.from([0xf5]);
  if (value === false) return Buffer.from([0xf4]);
  if (typeof value === "number") {
    if (Number.isSafeInteger(value)) return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
    if (!Number.isFinite(value)) throw new Error("CBOR: non-finite number");
    const b = Buffer.alloc(9);
    b[0] = 0xfb;
    b.writeDoubleBE(value, 1);
    return b;
  }
  if (typeof value === "string") {
    const s = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, s.length), s]);
  }
  if (Array.isArray(value)) return Buffer.concat([cborHead(4, value.length), ...value.map(cborEncode)]);
  if (typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return Buffer.concat([cborHead(5, entries.length), ...entries.flatMap(([k, v]) => [cborEncode(k), cborEncode(v)])]);
  }
  throw new Error(`CBOR: unsupported ${typeof value}`);
}

// ------------------------------------------------------------------------------------------ ID3v2.4

/** 28-bit syncsafe integer (ID3v2.4 §6.2): four bytes of 7 bits. */
export function syncsafe(n) {
  if (!Number.isInteger(n) || n < 0 || n >= 1 << 28) throw new Error(`syncsafe: ${n} out of range`);
  return Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
}

/** One ID3v2.4 frame: frame ID, syncsafe size of the data, flags 0, data. */
export function id3Frame(id, data) {
  if (!/^[A-Z0-9]{4}$/.test(id)) throw new Error(`bad ID3 frame id ${id}`);
  return Buffer.concat([Buffer.from(id, "latin1"), syncsafe(data.length), Buffer.from([0, 0]), data]);
}

/** TXXX (user-defined text): encoding 0x03 (UTF-8), description, 0x00, value. */
export const id3Txxx = (description, value) => id3Frame("TXXX", Buffer.concat([Buffer.from([0x03]), Buffer.from(description, "utf8"), Buffer.from([0]), Buffer.from(value, "utf8")]));

/** PRIV (private frame): owner identifier (ISO-8859-1), 0x00, binary data. */
export const id3Priv = (owner, data) => id3Frame("PRIV", Buffer.concat([Buffer.from(owner, "latin1"), Buffer.from([0]), Buffer.from(data)]));

/** An ID3v2.4 tag: "ID3", version 4.0, flags 0 (no unsynchronisation, extended header or footer), syncsafe size, frames. */
export function id3Tag(frames) {
  const body = Buffer.concat(frames);
  return Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([4, 0, 0]), syncsafe(body.length), body]);
}

// ------------------------------------------------------------------------------------------ emsg (ISO/IEC 23009-1 §5.10.3.3)

/**
 * A DASHEventMessageBox of version 1: FullBox('emsg', 1, 0) { timescale, presentation_time (64-bit, on the media
 * presentation timeline), event_duration, id, scheme_id_uri, value, message_data }.
 */
export function emsgV1({ timescale = EMSG_TIMESCALE, presentationTime, eventDuration, id, schemeIdUri, value, messageData }) {
  const scheme = Buffer.from(`${schemeIdUri}\0`, "utf8");
  const val = Buffer.from(`${value}\0`, "utf8");
  const data = Buffer.from(messageData);
  const size = 8 + 4 + 4 + 8 + 4 + 4 + scheme.length + val.length + data.length;
  const b = Buffer.alloc(size);
  let o = 0;
  b.writeUInt32BE(size, o);
  b.write("emsg", o + 4, "latin1");
  b.writeUInt32BE(0x01000000, o + 8); // version 1, flags 0
  o = 12;
  b.writeUInt32BE(timescale, o);
  b.writeBigUInt64BE(BigInt(presentationTime), o + 4);
  b.writeUInt32BE(eventDuration >>> 0, o + 12);
  b.writeUInt32BE(id >>> 0, o + 16);
  o += 20;
  scheme.copy(b, o);
  o += scheme.length;
  val.copy(b, o);
  o += val.length;
  data.copy(b, o);
  return b;
}

/** Reads one emsg box (version 0 or 1) from buf[box.start, box.end). */
export function readEmsg(buf, box) {
  let o = box.start + box.header;
  const version = buf.readUInt8(o);
  o += 4;
  const cstr = () => {
    const end = buf.indexOf(0, o);
    if (end < 0 || end >= box.end) throw new Error("emsg: unterminated string");
    const s = buf.toString("utf8", o, end);
    o = end + 1;
    return s;
  };
  const out = { version };
  if (version === 0) {
    out.schemeIdUri = cstr();
    out.value = cstr();
    out.timescale = buf.readUInt32BE(o);
    out.presentationTimeDelta = buf.readUInt32BE(o + 4);
    out.eventDuration = buf.readUInt32BE(o + 8);
    out.id = buf.readUInt32BE(o + 12);
    o += 16;
  } else {
    out.timescale = buf.readUInt32BE(o);
    out.presentationTime = Number(buf.readBigUInt64BE(o + 4));
    out.eventDuration = buf.readUInt32BE(o + 12);
    out.id = buf.readUInt32BE(o + 16);
    o += 20;
    out.schemeIdUri = cstr();
    out.value = cstr();
  }
  out.messageData = buf.subarray(o, box.end);
  return out;
}

/**
 * Inserts boxes into a media segment immediately before its first `moof`. When a `sidx` precedes that point, its
 * index stays correct: boxes inserted where the indexed material starts (anchor + first_offset, the case of FFmpeg's
 * single-reference sidx with first_offset 0) extend the first reference's referenced_size; boxes inserted before the
 * indexed material raise first_offset; boxes inside it extend the reference that contains the point.
 * Returns {data, at, sidx: null | {reference, referencedSize}}.
 */
export function insertBeforeFirstMoof(segment, boxes) {
  const top = parseBoxes(segment);
  const moof = top.find((b) => b.type === "moof");
  if (!moof) throw new Error("segment has no moof");
  const inserted = Buffer.concat(boxes);
  const data = Buffer.concat([segment.subarray(0, moof.start), inserted, segment.subarray(moof.start)]);
  const sidx = top.find((b) => b.type === "sidx" && b.end <= moof.start);
  let fixed = null;
  if (sidx) {
    let o = sidx.start + sidx.header;
    const version = data.readUInt8(o);
    o += 4 + 4 + 4; // version+flags, reference_ID, timescale
    const firstOffsetAt = version === 0 ? o + 4 : o + 8;
    const firstOffset = version === 0 ? data.readUInt32BE(firstOffsetAt) : Number(data.readBigUInt64BE(firstOffsetAt));
    o = firstOffsetAt + (version === 0 ? 4 : 8) + 2; // first_offset, reserved
    const count = data.readUInt16BE(o);
    o += 2;
    const rel = moof.start - sidx.end; // insertion point relative to the anchor (first byte after the sidx)
    if (rel < firstOffset) {
      if (version === 0) data.writeUInt32BE(firstOffset + inserted.length, firstOffsetAt);
      else data.writeBigUInt64BE(BigInt(firstOffset + inserted.length), firstOffsetAt);
      fixed = { reference: null, firstOffset: firstOffset + inserted.length };
    } else {
      let start = firstOffset;
      for (let i = 0; i < count; i++, o += 12) {
        const word = data.readUInt32BE(o);
        const size = word & 0x7fffffff;
        if (rel >= start && rel <= start + size) {
          const next = size + inserted.length;
          if (next > 0x7fffffff) throw new Error("sidx referenced_size overflow");
          data.writeUInt32BE(((word & 0x80000000) | next) >>> 0, o);
          fixed = { reference: i, referencedSize: next };
          break;
        }
        start += size;
      }
      if (!fixed) throw new Error("insertion point is outside every sidx reference");
    }
  }
  return { data, at: moof.start, sidx: fixed };
}

// ------------------------------------------------------------------------------------------ the overlays of the test streams

/** The overlay command of one in-band event, before signing (§S7.3). */
export function overlayCommand({ overlayId, text, preset }) {
  return {
    id: overlayId,
    kind: "osd",
    timing: { durationMs: 3000 },
    content: { text },
    layout: { mode: "preset", preset },
    meta: { issuer: "packager.test" },
  };
}

/**
 * Events of dash-overlay-events (times in ms on the presentation timeline; segment k covers [2k, 2k + 2) s).
 * carriage: eventstream (MPD Event) or emsg; encoding of the overlay in the message data: json (UTF-8 JSON),
 * cbor, id3-txxx (ID3v2.4 TXXX, value = JSON), id3-priv (ID3v2.4 PRIV, data = CBOR) or text (not an overlay).
 */
export const DASH_OVERLAY_EVENTS = Object.freeze([
  { carriage: "eventstream", id: 101, schemeIdUri: OVERLAY_SCHEME, value: "json", timeMs: 2000, durationMs: 3000, encoding: "json", signed: true, overlayId: "ib-dash-mpd", text: "MPD EVENT", preset: "top-left" },
  { carriage: "emsg", id: 102, schemeIdUri: OVERLAY_SCHEME, value: "json", timeMs: 6500, durationMs: 3000, encoding: "json", signed: true, overlayId: "ib-dash-emsg", text: "EMSG JSON", preset: "top-right" },
  { carriage: "emsg", id: 103, schemeIdUri: OVERLAY_SCHEME, value: "cbor", timeMs: 10500, durationMs: 3000, encoding: "cbor", signed: true, overlayId: "ib-dash-cbor", text: "EMSG CBOR", preset: "bottom-left" },
  { carriage: "emsg", id: 104, schemeIdUri: ID3_EMSG_SCHEME, value: "", timeMs: 14500, durationMs: ID3_NO_DURATION, encoding: "id3-txxx", signed: true, overlayId: "ib-id3-txxx", text: "ID3 TXXX", preset: "bottom-right" },
  { carriage: "emsg", id: 105, schemeIdUri: ID3_EMSG_SCHEME, value: "", timeMs: 18500, durationMs: ID3_NO_DURATION, encoding: "id3-priv", signed: true, overlayId: "ib-id3-priv", text: "ID3 PRIV", preset: "center" },
  { carriage: "emsg", id: 106, schemeIdUri: OVERLAY_SCHEME, value: "json", timeMs: 22500, durationMs: 3000, encoding: "json", signed: false, overlayId: "ib-dash-unsigned", text: "UNSIGNED", preset: "top-center" },
  { carriage: "emsg", id: 107, schemeIdUri: "urn:example:other", value: "1", timeMs: 24500, durationMs: 1000, encoding: "text", signed: null, overlayId: null, data: "not an overlay" },
]);

/** InbandEventStream descriptors of the video AdaptationSet of dash-overlay-events (Shaka dispatches declared schemes only). */
export const DASH_INBAND_EVENT_STREAMS = Object.freeze([
  { schemeIdUri: OVERLAY_SCHEME, value: "json" },
  { schemeIdUri: OVERLAY_SCHEME, value: "cbor" },
  { schemeIdUri: ID3_EMSG_SCHEME, value: "" },
  { schemeIdUri: "urn:example:other", value: "1" },
]);

/** EXT-X-DATERANGE tags of the video media playlist of hls-overlay-daterange (seconds after HLS_PROGRAM_DATE_TIME). */
export const HLS_OVERLAY_DATERANGES = Object.freeze([
  { id: "101", class: OVERLAY_DATERANGE_CLASS, startSec: 2, durationSec: 3, signed: true, overlayId: "ib-hls-dr", text: "HLS DATERANGE", preset: "top-left" },
  { id: "102", class: "com.example.other", startSec: 6, durationSec: 3, signed: true, overlayId: "ib-hls-other", text: "OTHER CLASS", preset: "top-right" },
  { id: "103", class: OVERLAY_DATERANGE_CLASS, startSec: 10, durationSec: 3, signed: false, overlayId: "ib-hls-unsigned", text: "UNSIGNED", preset: "bottom-left" },
]);

/** The overlay object an event carries: signed with the test key unless event.signed is false; null for non-overlays. */
export function eventOverlay(e, key) {
  if (!e.overlayId) return null;
  const o = overlayCommand(e);
  return e.signed ? signOverlay(o, key ?? overlaySigningKey()) : o;
}

/** message_data of an emsg event (or the Event element text of an MPD event, as UTF-8). */
export function eventMessageData(e, key) {
  const overlay = eventOverlay(e, key);
  switch (e.encoding) {
    case "json":
      return Buffer.from(JSON.stringify(overlay), "utf8");
    case "cbor":
      return cborEncode(overlay);
    case "id3-txxx":
      return id3Tag([id3Txxx(OVERLAY_ID3_OWNER, JSON.stringify(overlay))]);
    case "id3-priv":
      return id3Tag([id3Priv(OVERLAY_ID3_OWNER, cborEncode(overlay))]);
    case "text":
      return Buffer.from(e.data, "utf8");
    default:
      throw new Error(`unknown event encoding ${e.encoding}`);
  }
}

/** Element text of an MPD Event: the JSON with &, < and > escaped (quotes are valid in element content). */
export const xmlText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** EventStream elements of the MPD Period (MPD events grouped by scheme, value and timescale). */
export function mpdEventStreams(events, key) {
  const groups = new Map();
  for (const e of events.filter((x) => x.carriage === "eventstream")) {
    const k = `${e.schemeIdUri}\n${e.value}`;
    if (!groups.has(k)) groups.set(k, { schemeIdUri: e.schemeIdUri, value: e.value, events: [] });
    groups.get(k).events.push(e);
  }
  return [...groups.values()].map((g) => [
    `<EventStream schemeIdUri="${g.schemeIdUri}" value="${g.value}" timescale="${EMSG_TIMESCALE}">`,
    ...g.events.map((e) => `\t<Event presentationTime="${e.timeMs}" duration="${e.durationMs}" id="${e.id}">${xmlText(eventMessageData(e, key).toString("utf8"))}</Event>`),
    `</EventStream>`,
  ]);
}

/** An EXT-X-DATERANGE line (RFC 8216 §4.3.2.7) whose X-OP-PAYLOAD is base64url (no padding) of the overlay JSON. */
export function dateRangeTag(d, key) {
  const start = new Date(Date.parse(HLS_PROGRAM_DATE_TIME) + d.startSec * 1000).toISOString();
  const payload = Buffer.from(JSON.stringify(eventOverlay(d, key)), "utf8").toString("base64url");
  return `#EXT-X-DATERANGE:ID="${d.id}",CLASS="${d.class}",START-DATE="${start}",DURATION=${d.durationSec.toFixed(3)},X-OP-PAYLOAD="${payload}"`;
}

/** Index k of the segment that contains time t (seconds) for segments of segmentSec seconds. */
export const segmentIndexAt = (tSec, segmentSec) => Math.floor(tSec / segmentSec);
