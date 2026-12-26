// lib/cenc.mjs on synthetic fragments (no FFmpeg needed): init and media segments are built here box by box, with
// H.264-like samples (SEI, IDR and non-IDR slices, AUD, filler over 64 KiB, NAL units shorter than a block) and
// AAC-like samples, two tracks per moof, two fragments per segment, sample sizes from trun, tfhd and trex, and a
// sidx. Every encrypted sample is checked with an independent reader and decryptor (test/_cenc-reader.mjs):
// subsample sizes add up to the sample size, senc agrees with saiz/saio, trun offsets and sidx sizes point at the
// right bytes, and decrypting gives the clear bytes back.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SCHEMES, avcSubsamples, defaultConstantIv, encryptInit, encryptSegment } from "../lib/cenc.mjs";
import { buildPssh, describeTracks, parseBoxes, readPssh } from "../lib/mp4.mjs";
import { bodyOf, decryptSample, kids, nalHeadersClear, protectedRanges, readProtectedInit, readSamples } from "./_cenc-reader.mjs";

const KID = "6f70656e706c617965722d6b69643031";
const KEY = "6f70656e706c617965722d6b65793031";
const KEY_BUF = Buffer.from(KEY, "hex");

// ------------------------------------------------------------------------------------------ builders

const u8 = (n) => Buffer.from([n]);
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
};
const box = (type, ...p) => {
  const b = Buffer.concat(p);
  return Buffer.concat([u32(8 + b.length), Buffer.from(type, "latin1"), b]);
};
const full = (type, v, f, ...p) => box(type, u32((v << 24) | f), ...p);

/** Deterministic pseudo-random bytes (xorshift32). */
function bytes(n, seed) {
  const out = Buffer.alloc(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 255;
  }
  return out;
}

/** One length-prefixed NAL unit of `type` with `payload` bytes after the 1-byte header. */
function nal(type, payload, lengthSize, seed) {
  const unit = Buffer.concat([u8(0x60 | type), bytes(payload, seed)]);
  const len = Buffer.alloc(lengthSize);
  len.writeUIntBE(unit.length, 0, lengthSize);
  return Buffer.concat([len, unit]);
}

function avcC(lengthSize) {
  return box("avcC", Buffer.from([1, 0x64, 0, 0x1f, 0xfc | (lengthSize - 1), 0xe1, 0, 4, 0x67, 0x64, 0, 0x1f, 1, 0, 4, 0x68, 0xee, 0x3c, 0x80]));
}

function visualEntry(lengthSize) {
  const f = Buffer.alloc(78);
  f.writeUInt16BE(1, 6); // data_reference_index
  f.writeUInt16BE(1280, 24);
  f.writeUInt16BE(720, 26);
  f.writeUInt32BE(0x00480000, 28);
  f.writeUInt32BE(0x00480000, 32);
  f.writeUInt16BE(1, 40); // frame_count
  f.writeUInt16BE(0x18, 74); // depth
  f.writeInt16BE(-1, 76);
  return box("avc1", f, avcC(lengthSize), box("pasp", u32(1), u32(1)), box("btrt", u32(0), u32(2500000), u32(2500000)));
}

function audioEntry() {
  const f = Buffer.alloc(28);
  f.writeUInt16BE(1, 6);
  f.writeUInt16BE(2, 16); // channelcount
  f.writeUInt16BE(16, 18); // samplesize
  f.writeUInt32BE(48000 * 65536, 24);
  // ES_Descriptor > DecoderConfigDescriptor (AAC, oti 0x40) > DecoderSpecificInfo (AAC-LC 48 kHz stereo), SLConfig
  const esds = full("esds", 0, 0, Buffer.from([3, 25, 0, 1, 0, 4, 17, 0x40, 0x15, 0, 0, 0, 0, 1, 0xf4, 0, 0, 1, 0xf4, 0, 5, 2, 0x11, 0x90, 6, 1, 2]));
  return box("mp4a", f, esds, box("btrt", u32(0), u32(128000), u32(128000)));
}

function trak(id, handler, entry, timescale) {
  const tkhd = full("tkhd", 0, 3, u32(0), u32(0), u32(id), Buffer.alloc(60), u32(0), u32(0), Buffer.alloc(8));
  const mdhd = full("mdhd", 0, 0, u32(0), u32(0), u32(timescale), u32(0), u16(0x55c4), u16(0));
  const hdlr = full("hdlr", 0, 0, u32(0), Buffer.from(handler, "latin1"), Buffer.alloc(12), Buffer.from("test\0", "latin1"));
  const mhd = handler === "vide" ? full("vmhd", 0, 1, Buffer.alloc(8)) : full("smhd", 0, 0, Buffer.alloc(4));
  const dinf = box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1)));
  const stbl = box("stbl", full("stsd", 0, 0, u32(1), entry), full("stts", 0, 0, u32(0)), full("stsc", 0, 0, u32(0)), full("stsz", 0, 0, u32(0), u32(0)), full("stco", 0, 0, u32(0)));
  return box("trak", tkhd, box("mdia", mdhd, hdlr, box("minf", mhd, dinf, stbl)));
}

/** ftyp + moov (video track 1, audio track 2 with trex default_sample_size 64) + udta. */
function buildInit(lengthSize) {
  const mvhd = full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(0), u32(0x00010000), u16(0x0100), Buffer.alloc(10), Buffer.alloc(36), Buffer.alloc(24), u32(3));
  const trex = (id, size) => full("trex", 0, 0, u32(id), u32(1), u32(0), u32(size), u32(0));
  return Buffer.concat([
    box("ftyp", Buffer.from("iso5", "latin1"), u32(512), Buffer.from("iso5cmfciso6mp41", "latin1")),
    box("moov", mvhd, trak(1, "vide", visualEntry(lengthSize), 30000), trak(2, "soun", audioEntry(), 48000), box("mvex", trex(1, 0), trex(2, 64)), box("udta", box("free", Buffer.from("kept")))),
  ]);
}

/** Video samples: SEI, IDR, P slices, AUD, filler; payload lengths around block boundaries. */
function videoSamples(lengthSize, fragment) {
  const max = lengthSize === 1 ? 250 : lengthSize === 2 ? 60000 : 70000;
  const s = (parts) => Buffer.concat(parts.map(([type, payload], i) => nal(type, Math.min(payload, max), lengthSize, fragment * 1000 + i * 31 + payload)));
  return [
    s([[9, 1], [6, 20], [7, 12], [8, 3], [5, 200], [12, 70000]]), // AUD, SEI, SPS, PPS, IDR, filler (split clear run)
    s([[6, 5], [1, 16]]), // payload exactly one block
    s([[1, 15]]), // payload shorter than a block: all clear
    s([[1, 17], [1, 33], [6, 2], [1, 0]]), // several slices, an SEI between them, a header-only slice
    s([[1, 1000], [12, 3000]]),
  ];
}
const audioSamples = (sizes, seed) => sizes.map((n, i) => bytes(n, seed + i));

/** trun with optional data offset, first-sample flags and per-sample sizes. */
function trun({ dataOffset = null, sizes, withSizes = true, firstFlags = false }) {
  const flags = (dataOffset !== null ? 0x1 : 0) | (firstFlags ? 0x4 : 0) | (withSizes ? 0x200 : 0);
  return full("trun", 0, flags, u32(sizes.length), ...(dataOffset !== null ? [u32(dataOffset)] : []), ...(firstFlags ? [u32(0x02000000)] : []), ...(withSizes ? sizes.map(u32) : []));
}

/**
 * moof + mdat with two trafs (video then audio). layout picks how sizes are given: 1 = per-sample sizes in trun for
 * video and tfhd default_sample_size for audio; 2 = video in two truns (the second without data_offset) and audio
 * sizes from trex.
 */
function fragment(seq, layout, video, audio, decodeTime) {
  const build = (vOff, aOff) => {
    const vTfhd = full("tfhd", 0, 0x20000 | 0x8, u32(1), u32(1000));
    const vTfdt = full("tfdt", 1, 0, u64(decodeTime * 1000));
    const vSizes = video.map((x) => x.length);
    const vRuns = layout === 1 ? [trun({ dataOffset: vOff, sizes: vSizes, firstFlags: true })] : [trun({ dataOffset: vOff, sizes: vSizes.slice(0, 2) }), trun({ sizes: vSizes.slice(2) })];
    const aTfhd = layout === 1 ? full("tfhd", 0, 0x20000 | 0x10, u32(2), u32(audio[0].length)) : full("tfhd", 0, 0x20000, u32(2));
    const aTfdt = full("tfdt", 0, 0, u32(decodeTime * 48000));
    const aRun = trun({ dataOffset: aOff, sizes: audio.map((x) => x.length), withSizes: false });
    return box("moof", full("mfhd", 0, 0, u32(seq)), box("traf", vTfhd, vTfdt, ...vRuns), box("traf", aTfhd, aTfdt, aRun));
  };
  const vBytes = Buffer.concat(video);
  const size = build(0, 0).length;
  const moof = build(size + 8, size + 8 + vBytes.length);
  return Buffer.concat([moof, box("mdat", vBytes, ...audio)]);
}

/** styp, sidx (one reference per fragment), fragment 1, free, fragment 2. */
function buildSegment(lengthSize) {
  const v1 = videoSamples(lengthSize, 1);
  const v2 = videoSamples(lengthSize, 2);
  const a1 = audioSamples([300, 300, 300], 7); // equal sizes: tfhd default_sample_size
  const a2 = audioSamples([64, 64, 64, 64], 70); // trex default_sample_size
  const f1 = fragment(1, 1, v1, a1, 0);
  const free = box("free", Buffer.from("between fragments"));
  const f2 = fragment(2, 2, v2, a2, 1);
  const refs = [f1.length, free.length + f2.length];
  const sidx = full("sidx", 1, 0, u32(1), u32(1000), u64(0), u64(0), u16(0), u16(refs.length), ...refs.flatMap((r) => [u32(r), u32(1000), u32(0x90000000)]));
  return { data: Buffer.concat([box("styp", Buffer.from("msdh", "latin1"), u32(0), Buffer.from("msdhmsix", "latin1")), sidx, f1, free, f2]), samples: { 1: [...v1, ...v2], 2: [...a1, ...a2] } };
}


// ------------------------------------------------------------------------------------------ tests

describe("avcSubsamples", () => {
  test("VCL NAL units protected in whole blocks after prefix and header; non-VCL clear; long clear runs split", () => {
    const sample = Buffer.concat([nal(6, 9, 4, 1), nal(5, 40, 4, 2), nal(12, 70000, 4, 3), nal(1, 10, 4, 4), nal(1, 32, 4, 5)]);
    // SEI 14 clear; IDR 45: 32 protected, 13 clear; filler 70005 + short slice 15 + slice prefix, header and 0 payload bytes 5 clear (65535 + 4490); slice: 32 protected
    assert.deepEqual(avcSubsamples(sample, 4), [[27, 32], [65535, 0], [4490, 32]]);
    assert.deepEqual(avcSubsamples(Buffer.concat([nal(9, 1, 2, 1), nal(6, 3, 2, 2)]), 2), [[10, 0]]);
    assert.deepEqual(avcSubsamples(Buffer.alloc(0), 4), [[0, 0]]);
    assert.deepEqual(avcSubsamples(nal(1, 16, 1, 9), 1), [[2, 16]]);
  });

  test("malformed samples are rejected", () => {
    assert.throws(() => avcSubsamples(Buffer.from([0, 0, 0, 9, 0x65, 1]), 4), /overruns/);
    assert.throws(() => avcSubsamples(Buffer.from([0, 0]), 4), /truncated NAL length/);
    assert.throws(() => avcSubsamples(Buffer.from([0, 0, 0, 0, 0x65]), 4), /NAL unit of 0 bytes/);
  });
});

for (const scheme of Object.keys(SCHEMES)) {
  describe(`encrypt ${scheme}`, () => {
    for (const lengthSize of [4, 2, 1]) {
      test(`init and media segment (NAL length size ${lengthSize}): structure, subsample sizes and decryption`, () => {
        const clearInit = buildInit(lengthSize);
        const pssh = buildPssh([KID]);
        const { data: init, tracks } = encryptInit(clearInit, { scheme, kid: KID, pssh: [pssh] });

        // Init: encv/enca with sinf after the other children; everything else unchanged.
        const p = readProtectedInit(init);
        assert.deepEqual(Object.keys(p), ["1", "2"]);
        assert.deepEqual([p[1].entry, p[2].entry], ["encv", "enca"]);
        assert.deepEqual(p[1].children, ["avcC", "pasp", "btrt", "sinf"]);
        assert.deepEqual(p[2].children, ["esds", "btrt", "sinf"]);
        for (const [id, format] of [[1, "avc1"], [2, "mp4a"]]) {
          assert.equal(p[id].format, format);
          assert.equal(p[id].scheme, scheme);
          assert.equal(p[id].schemeVersion, 0x00010000);
          assert.equal(p[id].isProtected, 1);
          assert.equal(p[id].kid, KID);
          if (scheme === "cenc") {
            assert.deepEqual([p[id].tencVersion, p[id].ivSize, p[id].crypt, p[id].skip, p[id].constantIv], [0, 8, 0, 0, null]);
          } else {
            assert.deepEqual([p[id].tencVersion, p[id].ivSize], [1, 0]);
            assert.deepEqual(p[id].constantIv, defaultConstantIv(KID));
            assert.deepEqual([p[id].crypt, p[id].skip], id === 1 ? [1, 9] : [0, 0]);
          }
        }
        assert.equal(p[1].lengthSize, lengthSize);
        assert.deepEqual(readPssh(init), [{ systemId: "1077efecc0b24d02ace33c1e52e2fb4b", version: 1, kids: [KID], dataSize: 0 }]);
        const described = describeTracks(init);
        assert.deepEqual(described.map((t) => [t.sampleEntry, t.format, t.scheme, t.codec]), [["encv", "avc1", scheme, "avc1.64001f"], ["enca", "mp4a", scheme, "mp4a.40.2"]]);
        const top = parseBoxes(init);
        assert.deepEqual(top.map((b) => b.type), ["ftyp", "moov"]);
        assert.deepEqual(init.subarray(0, top[0].end), clearInit.subarray(0, top[0].end), "ftyp unchanged");
        assert.deepEqual(kids(init, top[1]).map((b) => b.type), ["mvhd", "trak", "trak", "mvex", "udta", "pssh"]);
        assert.ok(init.includes(Buffer.from("kept")), "udta kept");
        assert.deepEqual(tracks.map((t) => [t.trackId, t.handler, t.trex.size]), [[1, "vide", 0], [2, "soun", 64]]);

        // Media segment.
        const { data: clear, samples: clearSamples } = buildSegment(lengthSize);
        const { data: enc, samples: count } = encryptSegment(clear, { tracks, key: KEY, ivSeed: "test" });
        assert.equal(count, clearSamples[1].length + clearSamples[2].length);
        const encTop = parseBoxes(enc);
        const clearTop = parseBoxes(clear);
        assert.deepEqual(encTop.map((b) => b.type), ["styp", "sidx", "moof", "mdat", "free", "moof", "mdat"]);
        for (const i of [0, 4]) assert.deepEqual(enc.subarray(encTop[i].start, encTop[i].end), clear.subarray(clearTop[i].start, clearTop[i].end), `${encTop[i].type} unchanged`);
        for (const i of [3, 6]) assert.equal(encTop[i].size, clearTop[i].size, "mdat size unchanged");
        // sidx: references cover [moof 1, mdat 1] and [free, moof 2, mdat 2] of the new layout.
        const sx = bodyOf(encTop[1]);
        assert.equal(enc.readBigUInt64BE(sx + 20), 0n, "first_offset");
        assert.equal(enc.readUInt32BE(sx + 32) & 0x7fffffff, encTop[3].end - encTop[2].start);
        assert.equal(enc.readUInt32BE(sx + 44) & 0x7fffffff, encTop[6].end - encTop[4].start);
        // Track fragments: original children first, then senc, saiz, saio (none for cbcs audio).
        for (const moof of encTop.filter((b) => b.type === "moof")) {
          const [v, a] = kids(enc, moof).filter((b) => b.type === "traf").map((t) => kids(enc, t).map((b) => b.type));
          assert.deepEqual(v.slice(-3), ["senc", "saiz", "saio"]);
          if (scheme === "cenc") assert.deepEqual(a.slice(-3), ["senc", "saiz", "saio"]);
          else assert.ok(!a.includes("senc") && !a.includes("saiz") && !a.includes("saio"), "cbcs audio: no auxiliary information");
        }

        const found = readSamples(enc, p);
        assert.equal(found.length, count);
        const ivs = new Set();
        for (const id of [1, 2]) {
          const list = found.filter((s) => s.trackId === id);
          assert.equal(list.length, clearSamples[id].length);
          list.forEach((s, i) => {
            const plain = clearSamples[id][i];
            assert.equal(s.size, plain.length, `track ${id} sample ${i} size`);
            const mdat = encTop.find((b) => b.type === "mdat" && s.pos >= b.start + 8 && s.pos + s.size <= b.end);
            assert.ok(mdat, `track ${id} sample ${i} inside an mdat`);
            const data = enc.subarray(s.pos, s.pos + s.size);
            if (id === 1) {
              assert.ok(s.subsamples?.length > 0, "video uses subsamples");
              assert.equal(s.subsamples.reduce((a, [c, pr]) => a + c + pr, 0), s.size, `track 1 sample ${i}: subsamples add up to the sample size`);
              for (const [c, pr] of s.subsamples) assert.ok(c <= 0xffff && pr % 16 === 0, `entry ${c}/${pr}`);
              assert.ok(nalHeadersClear(plain, s, lengthSize), `track 1 sample ${i}: NAL length prefixes, headers and non-VCL NAL units are clear`);
            } else {
              assert.equal(s.subsamples, null, "audio: whole-sample encryption");
            }
            if (scheme === "cenc") {
              assert.equal(s.iv.length, 8);
              ivs.add(s.iv.toString("hex"));
            } else {
              assert.deepEqual(s.iv, defaultConstantIv(KID));
              // Pattern: in each protected range only the first block of every ten (video) or every block (audio) changes.
              for (const [o, n] of protectedRanges(s)) {
                for (let b = 0; b < Math.floor(n / 16); b++) {
                  const same = data.subarray(o + b * 16, o + b * 16 + 16).equals(plain.subarray(o + b * 16, o + b * 16 + 16));
                  assert.equal(same, id === 1 ? b % 10 !== 0 : false, `track ${id} sample ${i} block ${b}`);
                }
                const tail = n % 16;
                assert.deepEqual(data.subarray(o + n - tail, o + n), plain.subarray(o + n - tail, o + n), "a trailing partial block stays clear");
              }
            }
            assert.deepEqual(decryptSample(p[id], s, data, KEY_BUF), plain, `track ${id} sample ${i} decrypts to the clear bytes`);
            if (s.subsamples?.some(([, pr]) => pr > 0) || id === 2) assert.ok(!data.equals(plain) || plain.length < 16, `track ${id} sample ${i} is encrypted`);
          });
        }
        if (scheme === "cenc") assert.equal(ivs.size, count, "every cenc IV is unique");

        // Deterministic: the same input gives the same bytes.
        assert.deepEqual(encryptSegment(clear, { tracks, key: KEY, ivSeed: "test" }).data, enc);
        assert.deepEqual(encryptInit(clearInit, { scheme, kid: KID, pssh: [pssh] }).data, init);
        if (scheme === "cenc") assert.notDeepEqual(encryptSegment(clear, { tracks, key: KEY, ivSeed: "other" }).data, enc, "the seed changes the IVs");
      });
    }
  });
}

describe("limits are errors", () => {
  test("unsupported input is rejected with a reason", () => {
    const init = buildInit(4);
    assert.throws(() => encryptInit(init, { scheme: "cens", kid: KID }), /unknown scheme/);
    assert.throws(() => encryptInit(init, { kid: "00" }), /kid must be 32 hex digits/);
    const { data: enc, tracks } = encryptInit(init, { kid: KID });
    assert.throws(() => encryptInit(enc, { kid: KID }), /sample entry "encv" is not supported/);
    assert.throws(() => encryptInit(Buffer.concat([init.subarray(0, 32)]), { kid: KID }), /no moov/);
    const hvc = Buffer.from(init);
    hvc.write("hvc1", hvc.indexOf("avc1"), "latin1");
    assert.throws(() => encryptInit(hvc, { kid: KID }), /sample entry "hvc1" is not supported/);
    const { data: seg } = buildSegment(4);
    assert.throws(() => encryptSegment(seg, { tracks, key: "00" }), /key must be 16 bytes/);
    const once = encryptSegment(seg, { tracks, key: KEY, ivSeed: "x" }).data;
    assert.throws(() => encryptSegment(once, { tracks, key: KEY, ivSeed: "x" }), /already has senc/);
    // tfhd with base-data-offset-present.
    const absolute = Buffer.from(seg);
    const tfhdAt = absolute.indexOf("tfhd") + 4;
    absolute.writeUInt32BE(absolute.readUInt32BE(tfhdAt) | 1, tfhdAt);
    assert.throws(() => encryptSegment(absolute, { tracks, key: KEY }), /base-data-offset-present/);
  });
});
