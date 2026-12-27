// In-band overlay commands of the test streams (§S7.5): the helpers of lib/overlay-events.mjs (JCS, CBOR, ID3, emsg,
// sidx-safe insertion, signatures) and the generated streams dash-overlay-events and hls-overlay-daterange, checked
// with the independent readers of _overlay-reader.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { before, describe, test } from "node:test";
import { CONTENT } from "../generate.mjs";
import { parseBoxes } from "../lib/mp4.mjs";
import { cborEncode, emsgV1, id3Priv, id3Tag, id3Txxx, insertBeforeFirstMoof, jcs, overlayCommand, signOverlay } from "../lib/overlay-events.mjs";
import { ffprobe, listFiles } from "../lib/util.mjs";
import { GENERATE_TIMEOUT, SKIP_WITHOUT_FFMPEG, ensureGenerated, streamDir } from "./_helpers.mjs";
import { canonical, cborDecode, parseEmsg, parseId3, parsePriv, parseTxxx, verifyOverlaySig } from "./_overlay-reader.mjs";

const SCHEME = "https://openplayer.dev/scheme/overlay/v1";
const ID3_SCHEME = "https://aomedia.org/emsg/ID3";
const OWNER = "dev.openplayer.overlay";
const SEGMENTS = CONTENT.durationSec / CONTENT.segmentSec;

/** The overlay an event carries, without sig (the table of tools/test-streams/README.md). */
const overlay = (id, text, preset) => ({ id, kind: "osd", timing: { durationMs: 3000 }, content: { text }, layout: { mode: "preset", preset }, meta: { issuer: "packager.test" } });

const DASH_EMSG = [
  { id: 102, time: 6500, duration: 3000, scheme: SCHEME, value: "json", encoding: "json", signed: true, overlay: overlay("ib-dash-emsg", "EMSG JSON", "top-right") },
  { id: 103, time: 10500, duration: 3000, scheme: SCHEME, value: "cbor", encoding: "cbor", signed: true, overlay: overlay("ib-dash-cbor", "EMSG CBOR", "bottom-left") },
  { id: 104, time: 14500, duration: 0xffffffff, scheme: ID3_SCHEME, value: "", encoding: "id3-txxx", signed: true, overlay: overlay("ib-id3-txxx", "ID3 TXXX", "bottom-right") },
  { id: 105, time: 18500, duration: 0xffffffff, scheme: ID3_SCHEME, value: "", encoding: "id3-priv", signed: true, overlay: overlay("ib-id3-priv", "ID3 PRIV", "center") },
  { id: 106, time: 22500, duration: 3000, scheme: SCHEME, value: "json", encoding: "json", signed: false, overlay: overlay("ib-dash-unsigned", "UNSIGNED", "top-center") },
  { id: 107, time: 24500, duration: 1000, scheme: "urn:example:other", value: "1", encoding: "text", signed: null, overlay: null },
];
const HLS_RANGES = [
  { id: "101", cls: OWNER, start: "2026-12-18T10:00:02.000Z", t: 2, signed: true, overlay: overlay("ib-hls-dr", "HLS DATERANGE", "top-left") },
  { id: "102", cls: "com.example.other", start: "2026-12-18T10:00:06.000Z", t: 6, signed: true, overlay: overlay("ib-hls-other", "OTHER CLASS", "top-right") },
  { id: "103", cls: OWNER, start: "2026-12-18T10:00:10.000Z", t: 10, signed: false, overlay: overlay("ib-hls-unsigned", "UNSIGNED", "bottom-left") },
];
const segFile = (rep, k) => `seg-${rep}-${String(k + 1).padStart(5, "0")}.m4s`;

/** Checks a carried overlay object: equal to `expected` apart from sig, which verifies (signed) or is absent. */
function checkOverlay(obj, expected, signed, what) {
  const { sig, ...rest } = obj;
  assert.deepEqual(rest, expected, `${what}: overlay members`);
  if (signed) {
    const v = verifyOverlaySig(obj);
    assert.deepEqual(v.header, { alg: "EdDSA", kid: "test-ovl-2026", b64: false, crit: ["b64"] }, `${what}: protected header`);
    assert.ok(v.ok, `${what}: signature verifies over the canonical JSON without sig`);
    assert.equal(verifyOverlaySig({ ...obj, content: { text: `${expected.content.text}!` } }).ok, false, `${what}: a changed overlay fails`);
  } else {
    assert.equal(sig, undefined, `${what}: unsigned`);
  }
}

describe("overlay-event helpers (lib/overlay-events.mjs)", () => {
  test("jcs: RFC 8785 member order, no whitespace, ECMAScript numbers", () => {
    assert.equal(jcs({ b: 1, a: [true, null, "x"], c: { z: 1.5, y: -0 } }), '{"a":[true,null,"x"],"b":1,"c":{"y":0,"z":1.5}}');
    assert.equal(jcs({ "\u00e9": 1, e: 2, E: 3 }), '{"E":3,"e":2,"\u00e9":1}');
    assert.equal(jcs({ n: 1e21, m: 1e-7, s: "a\"b\n" }), '{"m":1e-7,"n":1e+21,"s":"a\\"b\\n"}');
    assert.equal(jcs(overlayCommand({ overlayId: "x", text: "T", preset: "center" })), '{"content":{"text":"T"},"id":"x","kind":"osd","layout":{"mode":"preset","preset":"center"},"meta":{"issuer":"packager.test"},"timing":{"durationMs":3000}}');
  });

  test("cborEncode: shortest heads, definite lengths, round trip through an independent decoder", () => {
    const hex = (v) => cborEncode(v).toString("hex");
    assert.equal(hex(23), "17");
    assert.equal(hex(24), "1818");
    assert.equal(hex(255), "18ff");
    assert.equal(hex(256), "190100");
    assert.equal(hex(65535), "19ffff");
    assert.equal(hex(65536), "1a00010000");
    assert.equal(hex(2 ** 32), "1b0000000100000000");
    assert.equal(hex(-1), "20");
    assert.equal(hex(-25), "3818");
    assert.equal(hex(1.5), "fb3ff8000000000000");
    assert.equal(hex(true) + hex(false) + hex(null), "f5f4f6");
    assert.equal(hex("hé"), "6368c3a9");
    assert.equal(hex([1, [2]]), "82018102");
    assert.equal(hex({ a: 1 }), "a1616101");
    const v = { id: "x", n: 3000, f: -0.25, list: ["a", { deep: [true, null] }], big: 4294967296, neg: -1000, text: "x".repeat(300) };
    assert.deepEqual(cborDecode(cborEncode(v)), v);
  });

  test("ID3v2.4: TXXX and PRIV frames with syncsafe sizes", () => {
    const tag = id3Tag([id3Txxx(OWNER, '{"a":1}'), id3Priv(OWNER, Buffer.from([0xa1, 0x61, 0x61, 0x01]))]);
    const t = parseId3(tag);
    assert.deepEqual(t.version, [4, 0]);
    assert.equal(t.flags, 0);
    assert.deepEqual(t.frames.map((f) => [f.id, f.flags]), [["TXXX", 0], ["PRIV", 0]]);
    assert.deepEqual(parseTxxx(t.frames[0].data), { encoding: 3, description: OWNER, value: '{"a":1}' });
    const p = parsePriv(t.frames[1].data);
    assert.equal(p.owner, OWNER);
    assert.deepEqual(cborDecode(p.data), { a: 1 });
    // A frame larger than 127 bytes needs more than one syncsafe byte.
    const big = parseId3(id3Tag([id3Txxx(OWNER, "y".repeat(300))]));
    assert.equal(big.frames[0].size, 1 + OWNER.length + 1 + 300);
  });

  test("emsg version 1: every field", () => {
    const box = emsgV1({ presentationTime: 6500, eventDuration: 3000, id: 102, schemeIdUri: SCHEME, value: "json", messageData: Buffer.from("{}") });
    const e = parseEmsg(box, 0, box.length);
    assert.deepEqual({ ...e, messageData: e.messageData.toString() }, { version: 1, flags: 0, timescale: 1000, presentationTime: 6500, eventDuration: 3000, id: 102, schemeIdUri: SCHEME, value: "json", messageData: "{}" });
    const id3 = emsgV1({ presentationTime: 14500, eventDuration: 0xffffffff, id: 104, schemeIdUri: ID3_SCHEME, value: "", messageData: Buffer.alloc(0) });
    assert.equal(parseEmsg(id3, 0, id3.length).eventDuration, 0xffffffff);
  });

  test("insertBeforeFirstMoof: the emsg lands before the moof and sidx keeps indexing the segment", () => {
    const box = (type, body) => {
      const b = Buffer.alloc(8 + body.length);
      b.writeUInt32BE(b.length);
      b.write(type, 4, "latin1");
      body.copy(b, 8);
      return b;
    };
    const sidx = (version, firstOffset, sizes) => {
      const head = Buffer.alloc(version === 0 ? 4 + 4 + 4 + 4 + 4 + 4 : 4 + 4 + 4 + 8 + 8 + 4);
      let o = 0;
      head.writeUInt32BE(version << 24, o);
      head.writeUInt32BE(1, (o += 4));
      head.writeUInt32BE(90000, (o += 4));
      o += 4;
      if (version === 0) {
        head.writeUInt32BE(0, o);
        head.writeUInt32BE(firstOffset, o + 4);
        o += 8;
      } else {
        head.writeBigUInt64BE(0n, o);
        head.writeBigUInt64BE(BigInt(firstOffset), o + 8);
        o += 16;
      }
      head.writeUInt16BE(sizes.length, o + 2);
      const refs = Buffer.alloc(12 * sizes.length);
      sizes.forEach((s, i) => {
        refs.writeUInt32BE(s, 12 * i);
        refs.writeUInt32BE(180000, 12 * i + 4);
        refs.writeUInt32BE(0x80000000, 12 * i + 8);
      });
      return box("sidx", Buffer.concat([head, refs]));
    };
    const moof = box("moof", Buffer.alloc(40));
    const mdat = box("mdat", Buffer.alloc(100, 7));
    const emsg = emsgV1({ presentationTime: 1, eventDuration: 1, id: 1, schemeIdUri: SCHEME, value: "json", messageData: Buffer.from("x") });
    for (const version of [0, 1]) {
      const seg = Buffer.concat([box("styp", Buffer.from("msdhmsix")), sidx(version, 0, [moof.length + mdat.length]), moof, mdat]);
      const { data, sidx: fixed } = insertBeforeFirstMoof(seg, [emsg]);
      const top = parseBoxes(data);
      assert.deepEqual(top.map((b) => b.type), ["styp", "sidx", "emsg", "moof", "mdat"]);
      const s = top.find((b) => b.type === "sidx");
      assert.equal(data.readUInt32BE(s.end - 12) & 0x7fffffff, data.length - s.end, `sidx v${version}: referenced_size covers emsg, moof and mdat`);
      assert.equal(data.readUInt32BE(s.end - 12) >>> 31, 0, "reference_type bit kept (media)");
      assert.deepEqual(fixed, { reference: 0, referencedSize: emsg.length + moof.length + mdat.length });
      assert.ok(data.subarray(top[2].start, top[2].end).equals(emsg));
    }
    // Without a sidx only the order changes.
    const plain = insertBeforeFirstMoof(Buffer.concat([box("styp", Buffer.from("msdhmsix")), moof, mdat]), [emsg, emsg]);
    assert.deepEqual(parseBoxes(plain.data).map((b) => b.type), ["styp", "emsg", "emsg", "moof", "mdat"]);
    assert.equal(plain.sidx, null);
  });

  test("signOverlay: detached unencoded EdDSA JWS over JCS of the overlay without sig", () => {
    const o = overlayCommand({ overlayId: "t-1", text: "T", preset: "top-left" });
    const signed = signOverlay(o);
    assert.deepEqual(Object.keys(signed), [...Object.keys(o), "sig"]);
    checkOverlay(signed, o, true, "signOverlay");
    assert.equal(signOverlay(signed).sig, signed.sig, "re-signing ignores the old sig (Ed25519 is deterministic)");
    assert.equal(canonical(o), jcs(o));
  });
});

describe("overlay-event streams", { skip: SKIP_WITHOUT_FFMPEG }, () => {
  let manifest;
  before(async () => {
    ({ manifest } = await ensureGenerated());
  }, { timeout: GENERATE_TIMEOUT });
  const facts = (id) => manifest.streams.find((s) => s.id === id);

  test("dash-overlay-events: one 360p video and one en audio representation, 30 s, InbandEventStream on the video AdaptationSet", async () => {
    const f = facts("dash-overlay-events");
    assert.deepEqual(f.video.map((v) => `${v.width}x${v.height} ${v.codec}`), ["640x360 avc1.42c01e"]);
    assert.deepEqual(f.audio.map((a) => `${a.language} ${a.codec}`), ["en mp4a.40.2"]);
    assert.deepEqual(f.text, []);
    assert.equal(f.durationSec, CONTENT.durationSec);
    const mpd = await readFile(path.join(streamDir("dash-overlay-events"), "manifest.mpd"), "utf8");
    const sets = [...mpd.matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)];
    assert.equal(sets.length, 2);
    const video = sets.find((m) => m[1].includes('contentType="video"'))[2];
    const audio = sets.find((m) => m[1].includes('contentType="audio"'))[2];
    const inband = [...video.matchAll(/<InbandEventStream schemeIdUri="([^"]*)" value="([^"]*)"\/>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(inband, [[SCHEME, "json"], [SCHEME, "cbor"], [ID3_SCHEME, ""], ["urn:example:other", "1"]]);
    assert.ok(video.indexOf("<InbandEventStream") < video.indexOf("<Representation"), "InbandEventStream precedes Representation");
    assert.ok(!audio.includes("InbandEventStream"));
    for (const rep of ["0", "1"]) {
      const segs = (await listFiles(streamDir("dash-overlay-events"))).filter((x) => x.startsWith(`seg-${rep}-`));
      assert.equal(segs.length, SEGMENTS);
      const probe = await ffprobe(`concat:${[`init-${rep}.mp4`, ...segs].join("|")}`, { cwd: streamDir("dash-overlay-events") });
      assert.ok(Math.abs(Number(probe.format.duration) - CONTENT.durationSec) <= 0.05, `rep ${rep} duration ${probe.format.duration}`);
    }
  });

  test("dash-overlay-events: the MPD EventStream carries event 101, a signed JSON overlay at 2.0 s for 3 s", async () => {
    const mpd = await readFile(path.join(streamDir("dash-overlay-events"), "manifest.mpd"), "utf8");
    const streams = [...mpd.matchAll(/<EventStream schemeIdUri="([^"]*)" value="([^"]*)" timescale="(\d+)">([\s\S]*?)<\/EventStream>/g)];
    assert.equal(streams.length, 1);
    const [, scheme, value, timescale, body] = streams[0];
    assert.deepEqual([scheme, value, timescale], [SCHEME, "json", "1000"]);
    assert.ok(mpd.indexOf("<EventStream") > mpd.indexOf("<Period") && mpd.indexOf("<EventStream") < mpd.indexOf("<AdaptationSet"), "EventStream precedes the AdaptationSets");
    const events = [...body.matchAll(/<Event presentationTime="(\d+)" duration="(\d+)" id="([^"]*)">([^<]*)<\/Event>/g)];
    assert.equal(events.length, 1);
    const [, pt, dur, id, text] = events[0];
    assert.deepEqual([Number(pt), Number(dur), id], [2000, 3000, "101"]);
    const json = text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    checkOverlay(JSON.parse(json), overlay("ib-dash-mpd", "MPD EVENT", "top-left"), true, "MPD event 101");
  });

  test("dash-overlay-events: emsg v1 boxes sit before the first moof of their video segment; sidx covers them; message data decodes", async () => {
    const dir = streamDir("dash-overlay-events");
    const byFile = new Map(DASH_EMSG.map((e) => [segFile("0", Math.floor(e.time / 1000 / CONTENT.segmentSec)), e]));
    assert.equal(byFile.size, DASH_EMSG.length, "one event per segment");
    for (let k = 0; k < SEGMENTS; k++) {
      for (const rep of ["0", "1"]) {
        const name = segFile(rep, k);
        const buf = await readFile(path.join(dir, name));
        const top = parseBoxes(buf);
        const emsgs = top.filter((b) => b.type === "emsg");
        const expected = rep === "0" ? byFile.get(name) : undefined;
        if (!expected) {
          assert.deepEqual(top.map((b) => b.type), ["styp", "sidx", "moof", "mdat"], `${name}: no emsg`);
          continue;
        }
        assert.deepEqual(top.map((b) => b.type), ["styp", "sidx", "emsg", "moof", "mdat"], `${name}: box order`);
        const sidx = top.find((b) => b.type === "sidx");
        assert.equal(buf.readUInt32BE(sidx.end - 12) & 0x7fffffff, buf.length - sidx.end, `${name}: sidx referenced_size = emsg + moof + mdat`);
        const e = parseEmsg(buf, emsgs[0].start, emsgs[0].end);
        assert.deepEqual([e.version, e.flags, e.timescale, e.presentationTime, e.eventDuration, e.id, e.schemeIdUri, e.value], [1, 0, 1000, expected.time, expected.duration, expected.id, expected.scheme, expected.value], `${name}: emsg fields`);
        assert.ok(e.presentationTime >= k * 2000 && e.presentationTime < (k + 1) * 2000, `${name}: the event starts inside its segment`);
        const what = `emsg ${expected.id}`;
        if (expected.encoding === "json") checkOverlay(JSON.parse(e.messageData.toString("utf8")), expected.overlay, expected.signed, what);
        else if (expected.encoding === "cbor") checkOverlay(cborDecode(e.messageData), expected.overlay, expected.signed, what);
        else if (expected.encoding === "id3-txxx") {
          const tag = parseId3(e.messageData);
          assert.deepEqual([tag.version, tag.flags, tag.frames.map((f) => f.id)], [[4, 0], 0, ["TXXX"]], `${what}: one TXXX frame`);
          const t = parseTxxx(tag.frames[0].data);
          assert.deepEqual([t.encoding, t.description], [3, OWNER], `${what}: UTF-8, description`);
          checkOverlay(JSON.parse(t.value), expected.overlay, expected.signed, what);
        } else if (expected.encoding === "id3-priv") {
          const tag = parseId3(e.messageData);
          assert.deepEqual(tag.frames.map((f) => f.id), ["PRIV"], `${what}: one PRIV frame`);
          const p = parsePriv(tag.frames[0].data);
          assert.equal(p.owner, OWNER);
          checkOverlay(cborDecode(p.data), expected.overlay, expected.signed, what);
        } else assert.equal(e.messageData.toString("utf8"), "not an overlay");
      }
    }
  });

  test("dash-overlay-events: CBOR and JSON carriages decode to the same objects", async () => {
    // The same overlay signed twice gives the same sig (Ed25519 is deterministic), so JSON and CBOR of one overlay compare.
    const o = signOverlay(overlay("ib-dash-cbor", "EMSG CBOR", "bottom-left"));
    const dir = streamDir("dash-overlay-events");
    const buf = await readFile(path.join(dir, segFile("0", 5)));
    const box = parseBoxes(buf).find((b) => b.type === "emsg");
    assert.deepEqual(cborDecode(parseEmsg(buf, box.start, box.end).messageData), JSON.parse(JSON.stringify(o)));
  });

  test("dash-overlay-events: manifest.json lists the events", () => {
    const f = facts("dash-overlay-events");
    assert.equal(f.signingKid, "test-ovl-2026");
    assert.deepEqual(
      f.events.map((e) => [e.carriage, e.id, e.scheme, e.value, e.timeSec, e.durationSec, e.overlayId, e.signed, e.segment ?? null]),
      [
        ["eventstream", "101", SCHEME, "json", 2, 3, "ib-dash-mpd", true, null],
        ["emsg", "102", SCHEME, "json", 6.5, 3, "ib-dash-emsg", true, 3],
        ["emsg", "103", SCHEME, "cbor", 10.5, 3, "ib-dash-cbor", true, 5],
        ["emsg", "104", ID3_SCHEME, "", 14.5, null, "ib-id3-txxx", true, 7],
        ["emsg", "105", ID3_SCHEME, "", 18.5, null, "ib-id3-priv", true, 9],
        ["emsg", "106", SCHEME, "json", 22.5, 3, "ib-dash-unsigned", false, 11],
        ["emsg", "107", "urn:example:other", "1", 24.5, 1, null, null, 12],
      ],
    );
  });

  test("hls-overlay-daterange: master, PROGRAM-DATE-TIME and the same DATERANGE tags in every media playlist", async () => {
    const dir = streamDir("hls-overlay-daterange");
    const master = await readFile(path.join(dir, "master.m3u8"), "utf8");
    const inf = master.split("\n").filter((l) => l.startsWith("#EXT-X-STREAM-INF:"));
    assert.equal(inf.length, 1);
    assert.ok(inf[0].includes('CODECS="avc1.42c01e,mp4a.40.2"') && inf[0].includes("RESOLUTION=640x360") && inf[0].includes('AUDIO="aac"') && !inf[0].includes("SUBTITLES"), inf[0]);
    assert.equal((master.match(/TYPE=AUDIO/g) ?? []).length, 1);
    assert.ok(!master.includes("TYPE=SUBTITLES"));
    const video = (await readFile(path.join(dir, "360p", "index.m3u8"), "utf8")).split("\n");
    const audio = (await readFile(path.join(dir, "audio-en", "index.m3u8"), "utf8")).split("\n");
    for (const [name, lines] of [["video", video], ["audio", audio]]) {
      const pdt = lines.filter((l) => l.startsWith("#EXT-X-PROGRAM-DATE-TIME:"));
      assert.deepEqual(pdt, ["#EXT-X-PROGRAM-DATE-TIME:2026-12-18T10:00:00.000Z"], `${name}: one PDT`);
      assert.ok(lines.indexOf(pdt[0]) < lines.findIndex((l) => l.startsWith("#EXTINF:")), `${name}: PDT before the first segment`);
      assert.ok(lines.indexOf(pdt[0]) > lines.findIndex((l) => l.startsWith("#EXT-X-MAP:")), `${name}: PDT after EXT-X-MAP`);
      assert.equal(lines.filter((l) => l.startsWith("#EXTINF:")).length, SEGMENTS);
    }
    const ranges = video.filter((l) => l.startsWith("#EXT-X-DATERANGE:"));
    assert.deepEqual(audio.filter((l) => l.startsWith("#EXT-X-DATERANGE:")), ranges, "the audio playlist carries the same date ranges");
    assert.equal(ranges.length, HLS_RANGES.length);
    for (const [i, exp] of HLS_RANGES.entries()) {
      const line = ranges[i];
      const attrs = Object.fromEntries([...line.slice("#EXT-X-DATERANGE:".length).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map((m) => [m[1], m[2].replace(/^"|"$/g, "")]));
      assert.deepEqual(Object.keys(attrs), ["ID", "CLASS", "START-DATE", "DURATION", "X-OP-PAYLOAD"], line);
      assert.deepEqual([attrs.ID, attrs.CLASS, attrs["START-DATE"], attrs.DURATION], [exp.id, exp.cls, exp.start, "3.000"]);
      assert.match(attrs["X-OP-PAYLOAD"], /^[A-Za-z0-9_-]+$/, "base64url without padding");
      checkOverlay(JSON.parse(Buffer.from(attrs["X-OP-PAYLOAD"], "base64url").toString("utf8")), exp.overlay, exp.signed, `DATERANGE ${exp.id}`);
      // The tag precedes the EXTINF of the segment its START-DATE falls in.
      const at = video.indexOf(line);
      const segmentsBefore = video.slice(0, at).filter((l) => l.startsWith("#EXTINF:")).length;
      assert.equal(segmentsBefore, Math.floor(exp.t / CONTENT.segmentSec), `DATERANGE ${exp.id}: placed before segment ${Math.floor(exp.t / CONTENT.segmentSec)}`);
      assert.ok(video[at + 1].startsWith("#EXTINF:"));
    }
    const f = facts("hls-overlay-daterange");
    assert.equal(f.programDateTime, "2026-12-18T10:00:00.000Z");
    assert.deepEqual(f.events.map((e) => [e.carriage, e.id, e.scheme, e.timeSec, e.durationSec, e.overlayId, e.signed, e.segment]), HLS_RANGES.map((r) => ["daterange", r.id, r.cls, r.t, 3, r.overlay.id, r.signed, Math.floor(r.t / CONTENT.segmentSec)]));
    assert.deepEqual(f.video.map((v) => v.codec), ["avc1.42c01e"]);
    assert.deepEqual(f.text, []);
    const probe = await ffprobe("index.m3u8", { cwd: path.join(dir, "360p") });
    assert.ok(Math.abs(Number(probe.format.duration) - CONTENT.durationSec) <= 0.05, `video duration ${probe.format.duration}`);
  });
});
