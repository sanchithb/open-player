// Independent reader and decryptor for Common Encryption, used by the tests to check lib/cenc.mjs output (not a
// test file: node --test runs test/**/*.test.mjs only). It shares only parseBoxes with the library: protection
// parameters, sample positions, senc entries and saiz/saio are read again here, and samples are decrypted with
// node:crypto deciphers.
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { parseBoxes } from "../lib/mp4.mjs";

export const kids = (buf, b, skip = 0) => parseBoxes(buf, b.start + b.header + skip, b.end);
export const find = (list, type) => list.find((b) => b.type === type);
export const bodyOf = (b) => b.start + b.header;
const fullVersion = (buf, b) => buf[bodyOf(b)];

/**
 * Protection parameters per track_ID of an encrypted init segment:
 * {entry, children, format, scheme, schemeVersion, tencVersion, crypt, skip, isProtected, ivSize, kid, constantIv,
 * lengthSize, trexSize}; trexSize is the trex default_sample_size.
 */
export function readProtectedInit(buf) {
  const out = {};
  const moov = find(parseBoxes(buf), "moov");
  const trex = {};
  const mvex = find(kids(buf, moov), "mvex");
  for (const t of mvex ? kids(buf, mvex).filter((b) => b.type === "trex") : []) trex[buf.readUInt32BE(bodyOf(t) + 4)] = buf.readUInt32BE(bodyOf(t) + 16);
  for (const t of kids(buf, moov).filter((b) => b.type === "trak")) {
    const tkhd = find(kids(buf, t), "tkhd");
    const id = buf.readUInt32BE(bodyOf(tkhd) + (fullVersion(buf, tkhd) === 1 ? 20 : 12));
    const stbl = find(kids(buf, find(kids(buf, find(kids(buf, t), "mdia")), "minf")), "stbl");
    const entry = kids(buf, find(kids(buf, stbl), "stsd"), 8)[0];
    const children = kids(buf, entry, entry.type === "encv" ? 78 : 28);
    const sinf = find(children, "sinf");
    assert.ok(sinf, `track ${id}: ${entry.type} has a sinf`);
    const sk = kids(buf, sinf);
    const frma = find(sk, "frma");
    const schm = find(sk, "schm");
    const tenc = find(kids(buf, find(sk, "schi")), "tenc");
    const o = bodyOf(tenc);
    const p = {
      entry: entry.type,
      children: children.map((c) => c.type),
      format: buf.toString("latin1", bodyOf(frma), bodyOf(frma) + 4),
      scheme: buf.toString("latin1", bodyOf(schm) + 4, bodyOf(schm) + 8),
      schemeVersion: buf.readUInt32BE(bodyOf(schm) + 8),
      tencVersion: buf[o],
      crypt: buf[o + 5] >> 4,
      skip: buf[o + 5] & 15,
      isProtected: buf[o + 6],
      ivSize: buf[o + 7],
      kid: buf.subarray(o + 8, o + 24).toString("hex"),
      constantIv: null,
      lengthSize: null,
      trexSize: trex[id] ?? 0,
    };
    if (p.ivSize === 0) p.constantIv = buf.subarray(o + 25, o + 25 + buf[o + 24]);
    assert.equal(o + 24 + (p.ivSize === 0 ? 1 + p.constantIv.length : 0), tenc.end, `track ${id}: tenc has no trailing bytes`);
    const avc = find(children, "avcC");
    if (avc) p.lengthSize = (buf[bodyOf(avc) + 4] & 3) + 1;
    out[id] = p;
  }
  return out;
}

/**
 * Every sample of every traf of a segment: {trackId, moof, pos, size}, plus {iv, subsamples, aux} when init (from
 * readProtectedInit) is given. senc is read entry by entry and checked against the bytes saiz/saio point at
 * (offsets relative to the moof: default-base-is-moof). Clear segments: pass init = null and trex sizes.
 */
export function readSamples(buf, init, trexSizes = {}) {
  const out = [];
  for (const moof of parseBoxes(buf).filter((b) => b.type === "moof")) {
    for (const traf of kids(buf, moof).filter((b) => b.type === "traf")) {
      const tk = kids(buf, traf);
      const tfhd = find(tk, "tfhd");
      const flags = buf.readUInt32BE(bodyOf(tfhd)) & 0xffffff;
      const id = buf.readUInt32BE(bodyOf(tfhd) + 4);
      const p = init?.[id] ?? null;
      let defSize = p ? p.trexSize : (trexSizes[id] ?? 0);
      let q = bodyOf(tfhd) + 8;
      assert.equal(flags & 1, 0, "no base-data-offset");
      if (flags & 2) q += 4;
      if (flags & 8) q += 4;
      if (flags & 0x10) defSize = buf.readUInt32BE(q);
      const samples = [];
      let next = null;
      for (const r of tk.filter((b) => b.type === "trun")) {
        let o = bodyOf(r);
        const f = buf.readUInt32BE(o) & 0xffffff;
        const n = buf.readUInt32BE(o + 4);
        o += 8;
        let pos = next;
        if (f & 1) (pos = moof.start + buf.readInt32BE(o)), (o += 4);
        if (f & 4) o += 4;
        for (let i = 0; i < n; i++) {
          if (f & 0x100) o += 4;
          const size = f & 0x200 ? buf.readUInt32BE(o) : defSize;
          if (f & 0x200) o += 4;
          if (f & 0x400) o += 4;
          if (f & 0x800) o += 4;
          samples.push({ trackId: id, moof, pos, size });
          pos += size;
        }
        next = pos;
      }
      if (!p) {
        out.push(...samples);
        continue;
      }
      const senc = find(tk, "senc");
      if (!senc) {
        assert.ok(!find(tk, "saiz") && !find(tk, "saio"), "saiz/saio only with senc");
        assert.equal(p.ivSize, 0, "samples without senc need a constant IV");
        for (const s of samples) Object.assign(s, { iv: p.constantIv, subsamples: null, aux: null });
        out.push(...samples);
        continue;
      }
      const sencFlags = buf.readUInt32BE(bodyOf(senc)) & 0xffffff;
      assert.equal(buf.readUInt32BE(bodyOf(senc) + 4), samples.length, "senc sample_count");
      let o = bodyOf(senc) + 8;
      for (const s of samples) {
        const start = o;
        s.iv = p.ivSize ? buf.subarray(o, o + p.ivSize) : p.constantIv;
        o += p.ivSize;
        s.subsamples = null;
        if (sencFlags & 2) {
          const c = buf.readUInt16BE(o);
          o += 2;
          s.subsamples = [];
          for (let j = 0; j < c; j++, o += 6) s.subsamples.push([buf.readUInt16BE(o), buf.readUInt32BE(o + 2)]);
        }
        s.aux = buf.subarray(start, o);
      }
      assert.equal(o, senc.end, "senc has no trailing bytes");
      const saiz = find(tk, "saiz");
      const saio = find(tk, "saio");
      assert.ok(saiz && saio, "saiz and saio next to senc");
      assert.equal(buf.readUInt32BE(bodyOf(saiz)) & 1, 0, "saiz without aux_info_type (implied: the scheme)");
      const def = buf[bodyOf(saiz) + 4];
      assert.equal(buf.readUInt32BE(bodyOf(saiz) + 5), samples.length, "saiz sample_count");
      assert.equal(buf.readUInt32BE(bodyOf(saio) + 4), 1, "one saio offset");
      let a = moof.start + buf.readUInt32BE(bodyOf(saio) + 8);
      samples.forEach((s, i) => {
        const size = def || buf[bodyOf(saiz) + 9 + i];
        assert.deepEqual(buf.subarray(a, a + size), s.aux, `saio/saiz entry ${i} equals senc entry ${i}`);
        a += size;
      });
      out.push(...samples);
    }
  }
  return out;
}

/** The [start, length] protected ranges of a sample (the whole sample without subsamples). */
export function protectedRanges(s) {
  if (!s.subsamples) return [[0, s.size]];
  const out = [];
  let off = 0;
  for (const [c, pr] of s.subsamples) {
    off += c;
    if (pr) out.push([off, pr]);
    off += pr;
  }
  return out;
}

/** Decrypts one sample with key (Buffer): cenc = one AES-CTR stream over the protected ranges; cbcs = AES-CBC per range with the pattern. */
export function decryptSample(p, s, data, key) {
  const out = Buffer.from(data);
  const ranges = protectedRanges(s);
  if (p.scheme === "cenc") {
    const d = createDecipheriv("aes-128-ctr", key, Buffer.concat([s.iv, Buffer.alloc(16 - s.iv.length)]));
    const plain = d.update(Buffer.concat(ranges.map(([o, n]) => data.subarray(o, o + n))));
    let k = 0;
    for (const [o, n] of ranges) plain.copy(out, o, k, (k += n));
    return out;
  }
  assert.equal(p.scheme, "cbcs");
  const crypt = p.crypt || 1;
  const skip = p.crypt || p.skip ? p.skip : 0;
  for (const [o, n] of ranges) {
    const d = createDecipheriv("aes-128-cbc", key, s.iv).setAutoPadding(false);
    const blocks = Math.floor(n / 16);
    for (let b = 0; b < blocks; b += crypt + skip) {
      const m = Math.min(crypt, blocks - b);
      d.update(data.subarray(o + b * 16, o + (b + m) * 16)).copy(out, o + b * 16);
    }
  }
  return out;
}

/** True when every NAL length prefix and header lies in a clear range and non-VCL NAL units are clear. */
export function nalHeadersClear(plain, s, lengthSize) {
  const clear = new Uint8Array(s.size);
  let off = 0;
  for (const [c, pr] of s.subsamples) {
    clear.fill(1, off, off + c);
    off += c + pr;
  }
  for (let q = 0; q < plain.length; ) {
    const len = plain.readUIntBE(q, lengthSize);
    const type = plain[q + lengthSize] & 31;
    const end = type >= 1 && type <= 5 ? q + lengthSize + 1 : q + lengthSize + len;
    for (let b = q; b < end; b++) if (!clear[b]) return false;
    q += lengthSize + len;
  }
  return true;
}
