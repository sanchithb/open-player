// Common Encryption (ISO/IEC 23001-7) of clear fragmented MP4 (CMAF), so the protected test streams do not depend
// on the encryption code of the FFmpeg version at hand. Two schemes:
//
//   cenc  AES-128-CTR, 8-byte per-sample IVs (counter block = IV ‖ 64-bit block counter from 0), the protected bytes
//         of a sample form one key stream across its subsamples; tenc version 0.
//   cbcs  AES-128-CBC with a 16-byte constant IV (tenc version 1, Per_Sample_IV_Size 0). Video: pattern 1:9 (one
//         block encrypted, nine clear) over each subsample's protected range, the CBC chain restarting with the
//         constant IV at every subsample. Audio: pattern 0:0, whole-block full-sample encryption (every complete
//         16-byte block from the first byte, a trailing partial block stays clear) with no sample auxiliary
//         information (no senc/saiz/saio), as Shaka Packager writes it.
//
// Video samples (H.264, avc1/avc3) use subsample encryption: in every VCL NAL unit (nal_unit_type 1–5) the length
// prefix (avcC lengthSizeMinusOne + 1 bytes), the NAL header and the first (payload length mod 16) payload bytes
// stay clear and the rest is protected, so every protected range is a whole number of 16-byte blocks; non-VCL NAL
// units (SEI, SPS, PPS, AUD, filler …) stay clear and are merged into the clear part of the next entry. A clear run
// longer than 65535 bytes (BytesOfClearData is 16 bits) is split into {65535, 0} entries. Audio (AAC, mp4a) is
// encrypted whole.
//
// Init segments: each supported sample entry becomes encv/enca with a sinf (frma, schm, schi/tenc) appended after
// its other children; every other box is kept byte for byte; pssh boxes are appended to moov.
// Media segments: every moof/traf is rebuilt with senc (IVs and subsamples), saiz and saio (pointing at the first
// sample entry inside senc, relative to the moof, the base of default-base-is-moof) after its other children; the
// samples are encrypted in place in the mdat; trun data offsets grow by the growth of their moof; sidx referenced
// sizes (and first_offset) grow by the growth of the moofs they cover. Several fragments per segment and several
// track fragments per fragment are handled.
//
// Limits (each reported with an error, never silently): tfhd base-data-offset-present (absolute offsets), track
// fragments that are not the first of their moof without default-base-is-moof, ssix and mfra boxes, sample entries
// other than avc1/avc3/mp4a, input that already carries senc/saiz/saio, a sample whose auxiliary information
// exceeds 255 bytes (saiz sizes are 8 bits). Not a general packager: no key rotation, clear lead or sample groups.
import { createCipheriv, createHash } from "node:crypto";
import { parseBoxes } from "./mp4.mjs";

/** Scheme parameters. pattern [crypt, skip] in 16-byte blocks; null for the non-pattern 'cenc'. */
export const SCHEMES = Object.freeze({
  cenc: Object.freeze({ scheme: "cenc", perSampleIvSize: 8, constantIvSize: 0, videoPattern: null, audioPattern: null }),
  cbcs: Object.freeze({ scheme: "cbcs", perSampleIvSize: 0, constantIvSize: 16, videoPattern: Object.freeze([1, 9]), audioPattern: Object.freeze([0, 0]) }),
});

const VIDEO_ENTRIES = new Set(["avc1", "avc3"]);
const AUDIO_ENTRIES = new Set(["mp4a"]);
const BLOCK = 16;
const MAX_CLEAR = 0xffff;
// tfhd flags
const BASE_DATA_OFFSET = 0x1;
const SAMPLE_DESCRIPTION_INDEX = 0x2;
const DEFAULT_DURATION = 0x8;
const DEFAULT_SIZE = 0x10;
const DEFAULT_FLAGS = 0x20;
const DEFAULT_BASE_IS_MOOF = 0x20000;
// trun flags
const DATA_OFFSET = 0x1;
const FIRST_SAMPLE_FLAGS = 0x4;
const SAMPLE_DURATION = 0x100;
const SAMPLE_SIZE = 0x200;
const SAMPLE_FLAGS = 0x400;
const SAMPLE_CTO = 0x800;
// senc flag
const USE_SUBSAMPLES = 0x2;

// ------------------------------------------------------------------------------------------ box writing

const u8 = (n) => Buffer.from([n]);
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};

/** A box with a 32-bit size: type and the concatenated payload buffers. */
export function box(type, ...payload) {
  const body = Buffer.concat(payload);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

/** A full box: version (8 bits) and flags (24 bits) before the payload. */
export function fullBox(type, version, flags, ...payload) {
  return box(type, u32(((version << 24) | flags) >>> 0), ...payload);
}

const raw = (buf, b) => buf.subarray(b.start, b.end);
const body = (b) => b.start + b.header;

/** Rebuilds box b of buf: the prefixLen bytes of fields after its header are kept, each child is replaced by fn(child). */
function rebuild(buf, b, prefixLen, fn) {
  const kids = parseBoxes(buf, body(b) + prefixLen, b.end);
  return box(b.type, buf.subarray(body(b), body(b) + prefixLen), ...kids.map(fn));
}

// ------------------------------------------------------------------------------------------ init segments

/** Size of an AudioSampleEntry's fields before its children (QuickTime sound description versions 0, 1, 2). */
function audioEntryPrefix(buf, entry) {
  const version = buf.readUInt16BE(body(entry) + 8);
  if (version === 0) return 28;
  if (version === 1) return 44;
  if (version === 2) return 64;
  throw new Error(`mp4a sample entry version ${version} is not supported`);
}

/** tenc: version 0 for cenc, 1 (with the pattern) for cbcs; constant IV when Per_Sample_IV_Size is 0. */
export function buildTenc({ kid, perSampleIvSize, pattern, constantIv }) {
  const version = pattern ? 1 : 0;
  const fields = [u8(0), u8(pattern ? (pattern[0] << 4) | pattern[1] : 0), u8(1), u8(perSampleIvSize), Buffer.from(kid, "hex")];
  if (perSampleIvSize === 0) fields.push(u8(constantIv.length), constantIv);
  return fullBox("tenc", version, 0, ...fields);
}

/** sinf for one sample entry: frma (original format), schm (scheme, version 1.0), schi/tenc. */
export function buildSinf(format, tencParams, scheme) {
  return box(
    "sinf",
    box("frma", Buffer.from(format, "latin1")),
    fullBox("schm", 0, 0, Buffer.from(scheme, "latin1"), u32(0x00010000)),
    box("schi", buildTenc(tencParams)),
  );
}

/**
 * Encrypts an init segment (or any moov-first fMP4 header): sample entries become encv/enca with a sinf, the pssh
 * boxes are appended to moov. Returns {data, tracks}; tracks (one per trak) is what encryptSegment() needs.
 *
 *   scheme      "cenc" (default) or "cbcs"
 *   kid         default KID, 32 hex digits
 *   constantIv  cbcs only: 16-byte Buffer or 32 hex digits (default: derived from the KID, deterministic)
 *   pssh        Buffers of complete pssh boxes to append to moov (default none)
 */
export function encryptInit(init, { scheme = "cenc", kid, constantIv, pssh = [] } = {}) {
  const params = SCHEMES[scheme];
  if (!params) throw new Error(`unknown scheme ${scheme} (known: ${Object.keys(SCHEMES).join(", ")})`);
  if (!/^[0-9a-f]{32}$/i.test(kid ?? "")) throw new Error("kid must be 32 hex digits");
  let civ = null;
  if (params.constantIvSize) {
    civ = constantIv === undefined ? defaultConstantIv(kid) : Buffer.isBuffer(constantIv) ? constantIv : Buffer.from(String(constantIv), "hex");
    if (civ.length !== params.constantIvSize) throw new Error(`constant IV must be ${params.constantIvSize} bytes`);
  }
  const top = parseBoxes(init);
  const moov = top.find((b) => b.type === "moov");
  if (!moov) throw new Error("init segment has no moov box");
  const tracks = [];
  const trex = new Map();
  const moovKids = parseBoxes(init, body(moov), moov.end).map((c) => {
    if (c.type === "trak") {
      const { data, track } = protectTrak(init, c, { params, kid: kid.toLowerCase(), constantIv: civ });
      tracks.push(track);
      return data;
    }
    if (c.type === "mvex") {
      for (const t of parseBoxes(init, body(c), c.end).filter((x) => x.type === "trex")) {
        const o = body(t);
        trex.set(init.readUInt32BE(o + 4), {
          sampleDescriptionIndex: init.readUInt32BE(o + 8),
          duration: init.readUInt32BE(o + 12),
          size: init.readUInt32BE(o + 16),
          flags: init.readUInt32BE(o + 20),
        });
      }
    }
    return raw(init, c);
  });
  for (const t of tracks) t.trex = trex.get(t.trackId) ?? { sampleDescriptionIndex: 1, duration: 0, size: 0, flags: 0 };
  if (!tracks.some((t) => t.entries.length)) throw new Error("no track with a supported sample entry (avc1, avc3, mp4a)");
  const newMoov = box("moov", ...moovKids, ...pssh);
  return { data: Buffer.concat(top.map((b) => (b === moov ? newMoov : raw(init, b)))), tracks };
}

/** 16 deterministic bytes from the KID: reproducible output, and no IV to configure. */
export const defaultConstantIv = (kid) => createHash("sha256").update(`openplayer-test-streams cbcs constant IV ${String(kid).toLowerCase()}`).digest().subarray(0, 16);

function protectTrak(buf, trak, ctx) {
  const track = { trackId: null, handler: null, timescale: null, scheme: ctx.params.scheme, kid: ctx.kid, entries: [] };
  const data = rebuild(buf, trak, 0, (c) => {
    if (c.type === "tkhd") track.trackId = buf.readUInt32BE(body(c) + (buf[body(c)] === 1 ? 20 : 12));
    if (c.type !== "mdia") return raw(buf, c);
    return rebuild(buf, c, 0, (m) => {
      if (m.type === "hdlr") track.handler = buf.toString("latin1", body(m) + 8, body(m) + 12);
      if (m.type === "mdhd") track.timescale = buf.readUInt32BE(body(m) + (buf[body(m)] === 1 ? 20 : 12));
      if (m.type !== "minf") return raw(buf, m);
      return rebuild(buf, m, 0, (s) =>
        s.type !== "stbl" ? raw(buf, s) : rebuild(buf, s, 0, (d) => (d.type !== "stsd" ? raw(buf, d) : rebuild(buf, d, 8, (e) => protectEntry(buf, e, track, ctx)))),
      );
    });
  });
  if (track.trackId === null) throw new Error("trak without tkhd");
  return { data, track };
}

function protectEntry(buf, entry, track, { params, kid, constantIv }) {
  const format = entry.type;
  const kind = VIDEO_ENTRIES.has(format) ? "video" : AUDIO_ENTRIES.has(format) ? "audio" : null;
  if (!kind) throw new Error(`sample entry ${JSON.stringify(format)} is not supported (avc1, avc3, mp4a)`);
  const prefixLen = kind === "video" ? 78 : audioEntryPrefix(buf, entry);
  const kids = parseBoxes(buf, body(entry) + prefixLen, entry.end);
  if (kids.some((k) => k.type === "sinf")) throw new Error(`${format} sample entry is already protected`);
  let nalLengthSize = null;
  if (kind === "video") {
    const avcC = kids.find((k) => k.type === "avcC");
    if (!avcC) throw new Error(`${format} sample entry without avcC`);
    nalLengthSize = (buf[body(avcC) + 4] & 3) + 1;
  }
  const pattern = kind === "video" ? params.videoPattern : params.audioPattern;
  const tenc = { kid, perSampleIvSize: params.perSampleIvSize, pattern, constantIv };
  track.entries.push({ format, kind, nalLengthSize, perSampleIvSize: params.perSampleIvSize, pattern, constantIv });
  return box(kind === "video" ? "encv" : "enca", buf.subarray(body(entry), body(entry) + prefixLen), ...kids.map((k) => raw(buf, k)), buildSinf(format, tenc, params.scheme));
}

// ------------------------------------------------------------------------------------------ subsamples and ciphers

/**
 * Subsample entries [[BytesOfClearData, BytesOfProtectedData], …] of one AVC sample (length-prefixed NAL units):
 * VCL NAL units protected after their length prefix, header and (payload mod 16) bytes; everything else clear;
 * clear runs over 65535 bytes split. The sizes add up to the sample size.
 */
export function avcSubsamples(sample, nalLengthSize) {
  const entries = [];
  const push = (clear, prot) => {
    for (; clear > MAX_CLEAR; clear -= MAX_CLEAR) entries.push([MAX_CLEAR, 0]);
    entries.push([clear, prot]);
  };
  let clear = 0;
  let off = 0;
  while (off < sample.length) {
    if (off + nalLengthSize > sample.length) throw new Error(`truncated NAL length field at byte ${off} of a ${sample.length}-byte sample`);
    let len = 0;
    for (let i = 0; i < nalLengthSize; i++) len = len * 256 + sample[off + i];
    const start = off + nalLengthSize;
    if (len < 1 || start + len > sample.length) throw new Error(`NAL unit of ${len} bytes at byte ${off} overruns the ${sample.length}-byte sample (lengthSize ${nalLengthSize})`);
    const type = sample[start] & 0x1f;
    const prot = type >= 1 && type <= 5 ? Math.floor((len - 1) / BLOCK) * BLOCK : 0;
    clear += nalLengthSize + len - prot;
    if (prot > 0) {
      push(clear, prot);
      clear = 0;
    }
    off = start + len;
  }
  if (clear > 0 || entries.length === 0) push(clear, 0);
  return entries;
}

/** [start, length] of every protected range of a sample; the whole sample without subsamples. */
function protectedRanges(size, subsamples) {
  if (!subsamples) return [[0, size]];
  const out = [];
  let off = 0;
  for (const [clear, prot] of subsamples) {
    off += clear;
    if (prot) out.push([off, prot]);
    off += prot;
  }
  if (off !== size) throw new Error(`subsamples cover ${off} bytes of a ${size}-byte sample`);
  return out;
}

/**
 * Encrypts one sample (returns a new Buffer). cenc: AES-CTR with counter block IV ‖ 0, one key stream over the
 * protected ranges in order. cbcs: AES-CBC per protected range, restarting with the IV; pattern [crypt, skip]
 * (0:0 = every complete block); a trailing partial block stays clear.
 */
export function encryptSample(scheme, key, iv, sample, subsamples, pattern) {
  const out = Buffer.from(sample);
  const ranges = protectedRanges(sample.length, subsamples);
  if (scheme === "cenc") {
    const counter = iv.length === 16 ? iv : Buffer.concat([iv, Buffer.alloc(16 - iv.length)]);
    const c = createCipheriv("aes-128-ctr", key, counter);
    for (const [start, len] of ranges) {
      const enc = c.update(sample.subarray(start, start + len));
      if (enc.length !== len) throw new Error("AES-CTR returned a short block");
      enc.copy(out, start);
    }
    return out;
  }
  if (scheme === "cbcs") {
    const [crypt, skip] = pattern && (pattern[0] || pattern[1]) ? pattern : [1, 0];
    for (const [start, len] of ranges) {
      const c = createCipheriv("aes-128-cbc", key, iv).setAutoPadding(false);
      const blocks = Math.floor(len / BLOCK);
      for (let b = 0; b < blocks; b += crypt + skip) {
        const n = Math.min(crypt, blocks - b);
        const p = start + b * BLOCK;
        const enc = c.update(sample.subarray(p, p + n * BLOCK));
        if (enc.length !== n * BLOCK) throw new Error("AES-CBC returned a short block");
        enc.copy(out, p);
      }
    }
    return out;
  }
  throw new Error(`unknown scheme ${scheme}`);
}

/** Deterministic per-sample IV: unique per (seed, track, fragment decode time, sample index). */
function sampleIv(seed, trackId, decodeTime, index, size) {
  return createHash("sha256").update(`${seed}\u0000${trackId}\u0000${decodeTime}\u0000${index}`).digest().subarray(0, size);
}

// ------------------------------------------------------------------------------------------ media segments

function parseTfhd(buf, b) {
  const o = body(b);
  const flags = buf.readUInt32BE(o) & 0xffffff;
  const h = { flags, trackId: buf.readUInt32BE(o + 4), sampleDescriptionIndex: null, defaultSize: null };
  let p = o + 8;
  if (flags & BASE_DATA_OFFSET) p += 8;
  if (flags & SAMPLE_DESCRIPTION_INDEX) (h.sampleDescriptionIndex = buf.readUInt32BE(p)), (p += 4);
  if (flags & DEFAULT_DURATION) p += 4;
  if (flags & DEFAULT_SIZE) (h.defaultSize = buf.readUInt32BE(p)), (p += 4);
  if (flags & DEFAULT_FLAGS) p += 4;
  return h;
}

function parseTrun(buf, b, defaultSize) {
  const o = body(b);
  const flags = buf.readUInt32BE(o) & 0xffffff;
  const count = buf.readUInt32BE(o + 4);
  let p = o + 8;
  let dataOffset = null;
  if (flags & DATA_OFFSET) (dataOffset = buf.readInt32BE(p)), (p += 4);
  if (flags & FIRST_SAMPLE_FLAGS) p += 4;
  const sizes = [];
  for (let i = 0; i < count; i++) {
    if (flags & SAMPLE_DURATION) p += 4;
    if (flags & SAMPLE_SIZE) sizes.push(buf.readUInt32BE(p)), (p += 4);
    else sizes.push(defaultSize);
    if (flags & SAMPLE_FLAGS) p += 4;
    if (flags & SAMPLE_CTO) p += 4;
  }
  if (p > b.end) throw new Error("trun is shorter than its sample count");
  return { box: b, dataOffset, sizes };
}

/**
 * Encrypts one media segment (one or more moof+mdat pairs, optionally with styp, sidx, emsg, prft …) with the
 * tracks returned by encryptInit(). Returns {data, samples} (samples = number of samples encrypted).
 *
 *   key     16-byte key, Buffer or 32 hex digits
 *   ivSeed  string that makes the cenc IVs of this representation unique; give every representation that shares
 *           a key its own seed (IVs are also unique per track_ID, fragment decode time and sample index)
 */
export function encryptSegment(segment, { tracks, key, ivSeed = "" }) {
  const keyBuf = Buffer.isBuffer(key) ? key : Buffer.from(String(key ?? ""), "hex");
  if (keyBuf.length !== 16) throw new Error("key must be 16 bytes");
  const top = parseBoxes(segment);
  for (const t of ["ssix", "mfra"]) if (top.some((b) => b.type === t)) throw new Error(`${t} boxes are not supported`);
  const mdats = top.filter((b) => b.type === "mdat");
  const out = Buffer.from(segment); // samples are encrypted in place here, at their original offsets
  const growth = [];
  const moofs = new Map();
  let samples = 0;
  for (const b of top.filter((x) => x.type === "moof")) {
    const r = encryptFragment(segment, out, b, mdats, { tracks, key: keyBuf, ivSeed });
    moofs.set(b, r.data);
    growth.push({ start: b.start, delta: r.data.length - b.size });
    samples += r.samples;
  }
  const grownIn = (from, to) => growth.filter((g) => g.start >= from && g.start < to).reduce((a, g) => a + g.delta, 0);
  const parts = top.map((b) => moofs.get(b) ?? (b.type === "sidx" ? fixSidx(out, b, grownIn) : raw(out, b)));
  return { data: Buffer.concat(parts), samples };
}

/** A copy of sidx b with first_offset and every referenced_size grown by the growth of the moofs inside them. */
function fixSidx(buf, b, grownIn) {
  const s = Buffer.from(raw(buf, b));
  const o = b.header;
  const version = s[o];
  let p = o + 12; // version/flags, reference_ID, timescale
  let firstOffset;
  if (version === 0) {
    firstOffset = s.readUInt32BE(p + 4);
    p += 8;
  } else {
    firstOffset = Number(s.readBigUInt64BE(p + 8));
    p += 16;
  }
  const firstOffsetPos = p - (version === 0 ? 4 : 8);
  const count = s.readUInt16BE(p + 2);
  p += 4;
  let pos = b.end + firstOffset;
  const newFirst = firstOffset + grownIn(b.end, pos);
  if (version === 0) s.writeUInt32BE(newFirst, firstOffsetPos);
  else s.writeBigUInt64BE(BigInt(newFirst), firstOffsetPos);
  for (let i = 0; i < count; i++, p += 12) {
    const word = s.readUInt32BE(p);
    const size = word & 0x7fffffff;
    const grown = size + grownIn(pos, pos + size);
    if (grown > 0x7fffffff) throw new Error("sidx referenced_size overflows 31 bits");
    s.writeUInt32BE(((word & 0x80000000) | grown) >>> 0, p);
    pos += size;
  }
  return s;
}

function encryptFragment(seg, out, moof, mdats, { tracks, key, ivSeed }) {
  const kids = parseBoxes(seg, body(moof), moof.end);
  const trafs = []; // {kids: [Buffer], trunFixes: [{part, at}], aux: {senc, saiz, saio} | null}
  let samples = 0;
  let trafIndex = 0;
  for (const c of kids) {
    if (c.type !== "traf") continue;
    const tk = parseBoxes(seg, body(c), c.end);
    for (const t of ["senc", "saiz", "saio"]) if (tk.some((x) => x.type === t)) throw new Error(`traf already has ${t}: the input must be clear`);
    const tfhdBox = tk.find((x) => x.type === "tfhd");
    if (!tfhdBox) throw new Error("traf without tfhd");
    const h = parseTfhd(seg, tfhdBox);
    if (h.flags & BASE_DATA_OFFSET) throw new Error("tfhd base-data-offset-present is not supported (expected default-base-is-moof)");
    if (!(h.flags & DEFAULT_BASE_IS_MOOF) && trafIndex > 0) throw new Error("a second traf without default-base-is-moof is not supported");
    trafIndex++;
    const track = tracks.find((t) => t.trackId === h.trackId);
    if (!track) throw new Error(`no track ${h.trackId} in the init segment`);
    const sdi = h.sampleDescriptionIndex ?? track.trex.sampleDescriptionIndex;
    const entry = track.entries[sdi - 1];
    if (!entry) throw new Error(`track ${h.trackId}: sample description ${sdi} is not encrypted`);
    const tfdt = tk.find((x) => x.type === "tfdt");
    const decodeTime = tfdt ? (seg[body(tfdt)] === 1 ? seg.readBigUInt64BE(body(tfdt) + 4) : BigInt(seg.readUInt32BE(body(tfdt) + 4))) : null;
    if (entry.perSampleIvSize && decodeTime === null) throw new Error(`track ${h.trackId}: traf without tfdt (needed for unique IVs)`);

    // Sample positions (base = the moof's first byte: default-base-is-moof, or the first traf without base flags).
    const truns = tk.filter((x) => x.type === "trun").map((x) => parseTrun(seg, x, h.defaultSize ?? track.trex.size));
    const list = [];
    let next = null;
    for (const r of truns) {
      if (r.dataOffset === null && next === null) throw new Error("the first trun of a traf has no data_offset");
      let pos = r.dataOffset !== null ? moof.start + r.dataOffset : next;
      for (const size of r.sizes) {
        if (!mdats.some((m) => pos >= m.start + m.header && pos + size <= m.end)) throw new Error(`track ${h.trackId}: sample at ${pos} (+${size}) is not inside an mdat`);
        list.push({ pos, size });
        pos += size;
      }
      next = pos;
    }

    // Encrypt and collect the sample auxiliary information.
    const aux = [];
    list.forEach(({ pos, size }, i) => {
      const sample = seg.subarray(pos, pos + size);
      const subsamples = entry.kind === "video" ? avcSubsamples(sample, entry.nalLengthSize) : null;
      const iv = entry.perSampleIvSize ? sampleIv(ivSeed, h.trackId, decodeTime, i, entry.perSampleIvSize) : entry.constantIv;
      encryptSample(track.scheme, key, iv, sample, subsamples, entry.pattern).copy(out, pos);
      const info = [];
      if (entry.perSampleIvSize) info.push(iv);
      if (subsamples) info.push(u16(subsamples.length), ...subsamples.flatMap(([cl, pr]) => [u16(cl), u32(pr)]));
      const data = Buffer.concat(info);
      if (data.length > 255) throw new Error(`track ${h.trackId} sample ${i}: ${subsamples?.length} subsamples need ${data.length} bytes of auxiliary information (saiz allows 255)`);
      aux.push(data);
    });
    samples += list.length;

    const parts = tk.map((x) => Buffer.from(raw(seg, x)));
    const trunFixes = truns.filter((r) => r.dataOffset !== null).map((r) => ({ part: tk.indexOf(r.box), at: r.box.header + 8, value: r.dataOffset }));
    let auxBoxes = null;
    if (aux.some((a) => a.length > 0)) {
      const sizes = aux.map((a) => a.length);
      const same = sizes.every((s) => s === sizes[0]);
      const senc = fullBox("senc", 0, entry.kind === "video" ? USE_SUBSAMPLES : 0, u32(aux.length), ...aux);
      const saiz = fullBox("saiz", 0, 0, u8(same ? sizes[0] : 0), u32(sizes.length), ...(same ? [] : [Buffer.from(sizes)]));
      const saio = fullBox("saio", 0, 0, u32(1), u32(0)); // offset patched below
      auxBoxes = { senc, saiz, saio };
    }
    trafs.push({ header: c.header, parts, trunFixes, auxBoxes });
  }

  // Layout: moof = header, children in order (trafs rebuilt: their children, then senc, saiz, saio).
  const newKids = [];
  let ti = 0;
  for (const c of kids) {
    if (c.type !== "traf") {
      newKids.push({ data: raw(seg, c) });
      continue;
    }
    const t = trafs[ti++];
    const tail = t.auxBoxes ? [t.auxBoxes.senc, t.auxBoxes.saiz, t.auxBoxes.saio] : [];
    newKids.push({ traf: t, data: box("traf", ...t.parts, ...tail) });
  }
  const size = 8 + newKids.reduce((a, k) => a + k.data.length, 0);
  const delta = size - moof.size;
  const data = Buffer.alloc(size);
  data.writeUInt32BE(size);
  data.write("moof", 4, "latin1");
  let off = 8;
  for (const k of newKids) {
    k.data.copy(data, off);
    if (k.traf) {
      // Positions of the traf's children inside data.
      let p = off + 8;
      const starts = k.traf.parts.map((part) => {
        const s = p;
        p += part.length;
        return s;
      });
      for (const f of k.traf.trunFixes) {
        const v = f.value + delta;
        if (v > 0x7fffffff) throw new Error("trun data_offset overflows");
        data.writeInt32BE(v, starts[f.part] + f.at);
      }
      if (k.traf.auxBoxes) {
        const sencAt = p; // senc follows the original children
        const saioAt = sencAt + k.traf.auxBoxes.senc.length + k.traf.auxBoxes.saiz.length;
        data.writeUInt32BE(sencAt + 16, saioAt + 16); // first sample entry: after header, version/flags, sample_count
      }
    }
    off += k.data.length;
  }
  return { data, samples };
}
