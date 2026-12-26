// Minimal ISO-BMFF reader/writer: enough to read codec strings and protection boxes (tenc, schm, pssh)
// from init segments and to build pssh boxes. Not a general MP4 library (encryption: cenc.mjs).

/** W3C "common" PSSH system ID (Clear Key, https://www.w3.org/TR/eme-initdata-cenc/). */
export const COMMON_PSSH_SYSTEM_ID = "1077efecc0b24d02ace33c1e52e2fb4b";
/** DASH-IF Clear Key system ID (§S6.1). */
export const DASHIF_CLEARKEY_SYSTEM_ID = "e2719d58a985b3c9781ab030af78d30e";

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "mvex", "moof", "traf", "edts", "dinf", "sinf", "schi"]);
// Bytes between a box header and its first child, for boxes that have fields before their children.
const CHILD_OFFSET = { stsd: 8, avc1: 78, avc3: 78, encv: 78, hvc1: 78, hev1: 78, mp4a: 28, enca: 28 };

/** Boxes directly inside buf[start, end): [{type, start, size, header, end}]. */
export function parseBoxes(buf, start = 0, end = buf.length) {
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(off + 8));
      header = 16;
    } else if (size === 0) size = end - off;
    if (size < header || off + size > end) throw new Error(`malformed box ${JSON.stringify(type)} at offset ${off}`);
    boxes.push({ type, start: off, size, header, end: off + size });
    off += size;
  }
  return boxes;
}

/** Depth-first walk over known container boxes; visit(box, ancestors) for every box. */
export function walkBoxes(buf, visit, start = 0, end = buf.length, ancestors = []) {
  for (const box of parseBoxes(buf, start, end)) {
    visit(box, ancestors);
    const skip = CHILD_OFFSET[box.type];
    if (CONTAINERS.has(box.type) || skip !== undefined) {
      walkBoxes(buf, visit, box.start + box.header + (skip ?? 0), box.end, [...ancestors, box]);
    }
  }
}

/** Top-level box types in order (e.g. ["ftyp", "moov", "mdat"] for a faststart file). */
export const topLevelTypes = (buf) => parseBoxes(buf).map((b) => b.type);

/**
 * Describes every track of an init segment or MP4 file: handler, sample entry, original format,
 * protection scheme, tenc defaults and, for AVC, the RFC 6381 codec string.
 */
export function describeTracks(buf) {
  const tracks = [];
  let cur = null;
  walkBoxes(buf, (box, ancestors) => {
    const body = box.start + box.header;
    if (box.type === "trak") {
      cur = { handler: null, sampleEntry: null, originalFormat: null, scheme: null, tenc: null, codec: null, timescale: null };
      tracks.push(cur);
      return;
    }
    if (!cur) return;
    if (box.type === "mdhd") {
      const version = buf.readUInt8(body);
      cur.timescale = buf.readUInt32BE(body + (version === 1 ? 20 : 12));
    } else if (box.type === "hdlr") cur.handler = buf.toString("latin1", body + 8, body + 12);
    else if (ancestors.length && ancestors[ancestors.length - 1].type === "stsd") cur.sampleEntry = box.type;
    else if (box.type === "frma") cur.originalFormat = buf.toString("latin1", body, body + 4);
    else if (box.type === "schm") cur.scheme = buf.toString("latin1", body + 4, body + 8);
    else if (box.type === "tenc") {
      const version = buf.readUInt8(body);
      const pattern = buf.readUInt8(body + 5);
      const isProtected = buf.readUInt8(body + 6);
      const perSampleIvSize = buf.readUInt8(body + 7);
      const constantIvSize = isProtected && perSampleIvSize === 0 ? buf.readUInt8(body + 24) : 0;
      cur.tenc = {
        isProtected,
        perSampleIvSize,
        kid: buf.subarray(body + 8, body + 24).toString("hex"),
        ...(version > 0 ? { cryptByteBlock: pattern >> 4, skipByteBlock: pattern & 15 } : {}),
        ...(constantIvSize ? { constantIv: buf.subarray(body + 25, body + 25 + constantIvSize).toString("hex") } : {}),
      };
    } else if (box.type === "avcC") {
      cur.codec = `avc1.${buf.subarray(body + 1, body + 4).toString("hex")}`;
    } else if (box.type === "esds") {
      cur.codec = esdsCodec(buf, body + 4);
    }
  });
  for (const t of tracks) t.format = t.originalFormat ?? t.sampleEntry;
  return tracks;
}

// MPEG-4 descriptor header: tag, then a size of 1–4 bytes with 7 bits each.
function descriptor(buf, off) {
  const tag = buf[off];
  let size = 0;
  let i = off + 1;
  for (let n = 0; n < 4; n++) {
    const b = buf[i++];
    size = (size << 7) | (b & 0x7f);
    if (!(b & 0x80)) break;
  }
  return { tag, size, body: i };
}

/** RFC 6381 string of an esds box ("mp4a.40.2" for AAC-LC), or null. */
function esdsCodec(buf, off) {
  let d = descriptor(buf, off);
  if (d.tag !== 0x03) return null;
  off = d.body + 2; // ES_ID
  const flags = buf[off++];
  if (flags & 0x80) off += 2; // dependsOn_ES_ID
  if (flags & 0x40) off += 1 + buf[off]; // URL
  if (flags & 0x20) off += 2; // OCR_ES_ID
  d = descriptor(buf, off);
  if (d.tag !== 0x04) return null;
  const oti = buf[d.body];
  const dsi = descriptor(buf, d.body + 13);
  if (dsi.tag !== 0x05) return `mp4a.${oti.toString(16)}`;
  let aot = buf[dsi.body] >> 3;
  if (aot === 31) aot = 32 + (((buf[dsi.body] & 7) << 3) | (buf[dsi.body + 1] >> 5));
  return `mp4a.${oti.toString(16)}.${aot}`;
}

/** pssh boxes found at the top level or inside moov/moof: [{systemId, version, kids: [hex], dataSize}]. */
export function readPssh(buf) {
  const out = [];
  walkBoxes(buf, (box) => {
    if (box.type !== "pssh") return;
    const body = box.start + box.header;
    const version = buf.readUInt8(body);
    const systemId = buf.subarray(body + 4, body + 20).toString("hex");
    let off = body + 20;
    const kids = [];
    if (version > 0) {
      const n = buf.readUInt32BE(off);
      off += 4;
      for (let i = 0; i < n; i++, off += 16) kids.push(buf.subarray(off, off + 16).toString("hex"));
    }
    out.push({ systemId, version, kids, dataSize: buf.readUInt32BE(off) });
  });
  return out;
}

/** A version 1 pssh box carrying key IDs and no data (the W3C common format by default). */
export function buildPssh(kidsHex, systemIdHex = COMMON_PSSH_SYSTEM_ID) {
  const size = 8 + 4 + 16 + 4 + 16 * kidsHex.length + 4;
  const b = Buffer.alloc(size);
  b.writeUInt32BE(size, 0);
  b.write("pssh", 4, "latin1");
  b.writeUInt32BE(0x01000000, 8); // version 1, flags 0
  Buffer.from(systemIdHex, "hex").copy(b, 12);
  b.writeUInt32BE(kidsHex.length, 28);
  kidsHex.forEach((k, i) => Buffer.from(k, "hex").copy(b, 32 + 16 * i));
  b.writeUInt32BE(0, 32 + 16 * kidsHex.length);
  return b;
}

/** senc boxes of a media segment, in order: [{sampleCount, subsamples}] (subsamples: flag 0x2, UseSubSampleEncryption). */
export function readSenc(buf) {
  const out = [];
  walkBoxes(buf, (box) => {
    if (box.type !== "senc") return;
    const body = box.start + box.header;
    out.push({ sampleCount: buf.readUInt32BE(body + 4), subsamples: Boolean(buf.readUInt32BE(body) & 2) });
  });
  return out;
}
