// Generated streams: what manifest.json says is what ffprobe and the ISO-BMFF reader find on disk;
// manifests and playlists have the expected structure; generation is idempotent; streams.json agrees.
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { before, describe, test } from "node:test";
import { CONTENT, LADDER, STREAM_IDS, THUMBNAILS, generate, mpdRepresentations } from "../generate.mjs";
import { describeTracks, parseBoxes, readPssh, topLevelTypes } from "../lib/mp4.mjs";
import { keyForStream, loadKeys } from "../lib/keys.mjs";
import { DEFAULT_STREAMS_DIR, REPO_ROOT, ffprobe, listFiles } from "../lib/util.mjs";
import { decryptSample, nalHeadersClear, readProtectedInit, readSamples } from "./_cenc-reader.mjs";
import { GENERATE_TIMEOUT, SKIP_WITHOUT_FFMPEG, STREAMS_DIR, ensureGenerated, loadValidator, streamDir } from "./_helpers.mjs";

const KEYS = loadKeys();
const SEGMENTS = CONTENT.durationSec / CONTENT.segmentSec;
const near = (actual, expected, tol, what) => assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} not within ${tol} of ${expected}`);
const read = (id, rel) => readFile(path.join(streamDir(id), rel), "utf8");
let manifest;
const facts = (id) => manifest.streams.find((s) => s.id === id);
/** The ClearKey streams: the same media as dash-clear-vod (representations 0–3), encrypted by lib/cenc.mjs. */
const PROTECTED = [
  ["dash-clearkey-cenc", "cenc"],
  ["dash-clearkey-cbcs", "cbcs"],
];
const segName = (rep, n) => `seg-${rep}-${String(n).padStart(5, "0")}.m4s`;

describe("generated streams", { skip: SKIP_WITHOUT_FFMPEG }, () => {
  before(async () => {
    ({ manifest } = await ensureGenerated());
  }, { timeout: GENERATE_TIMEOUT });

  test("manifest.json lists every stream; every file of a stream exists", async () => {
    assert.deepEqual(manifest.streams.map((s) => s.id), STREAM_IDS);
    for (const s of manifest.streams) {
      assert.equal(s.stale, undefined, `${s.id} is stale`);
      assert.equal(s.url, `local:/streams/${s.id}/${s.entry}`);
      const files = await listFiles(streamDir(s.id));
      assert.equal(files.length, s.files, s.id);
      assert.ok(files.includes(s.entry), `${s.id}: ${s.entry}`);
    }
    assert.equal(manifest.content.durationSec, 30);
  });

  for (const id of ["dash-clear-vod", ...PROTECTED.map(([p]) => p)]) {
    test(`${id}: every representation matches manifest.json (ffprobe, init segment, segment count)`, async () => {
      const f = facts(id);
      const mpd = await read(id, "manifest.mpd");
      const reps = mpdRepresentations(mpd).filter((r) => r.set.contentType !== "text");
      assert.equal(reps.length, f.video.length + f.audio.length);
      assert.equal(f.durationSec, CONTENT.durationSec);
      const key = f.protection ? KEYS.findClearKey(f.protection.kids[0]).key : undefined;
      for (const fact of [...f.video, ...f.audio]) {
        const rep = reps.find((r) => r.id === fact.representationId);
        const segs = (await listFiles(streamDir(id))).filter((x) => x.startsWith(`seg-${rep.id}-`));
        assert.equal(segs.length, SEGMENTS, `${id} rep ${rep.id} segments`);
        assert.equal(fact.segments, SEGMENTS);
        const probe = await ffprobe(`concat:${[fact.init, ...segs].join("|")}`, { cwd: streamDir(id), decryptionKey: key });
        const s = probe.streams[0];
        const track = describeTracks(await readFile(path.join(streamDir(id), fact.init)))[0];
        assert.equal(track.codec, fact.codec);
        assert.equal(rep.codecs, fact.codec, "MPD codecs = init segment codec");
        assert.equal(s.codec_name, fact.codecName);
        if (rep.set.contentType === "video") {
          const rung = LADDER.find((r) => r.width === s.width);
          assert.ok(rung, `unexpected width ${s.width}`);
          assert.equal(s.height, fact.height);
          assert.equal(`${rep.width}x${rep.height}`, `${rung.width}x${rung.height}`);
          near(fact.averageBitrate, rung.kbps * 1000, rung.kbps * 100, `${id} ${rung.name} bitrate`);
          near(Number(probe.format.duration), CONTENT.durationSec, 0.05, `${id} ${rung.name} duration`);
        } else {
          assert.equal(Number(s.sample_rate), CONTENT.audioSampleRate);
          assert.equal(s.channels, 2);
          near(fact.averageBitrate, 128000, 12800, `${id} audio bitrate`);
          near(Number(probe.format.duration), CONTENT.durationSec, 0.05, `${id} audio duration`);
        }
      }
    });
  }

  test("dash-clear-vod: languages, roles and WebVTT sidecars (subtitles + forced)", async () => {
    const mpd = await read("dash-clear-vod", "manifest.mpd");
    assert.ok(!mpd.includes("bitstreamSwitching"));
    assert.match(mpd, /<AdaptationSet[^>]*contentType="audio"[^>]*lang="en">\s*<Label>English<\/Label>\s*<Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"\/>/);
    assert.match(mpd, /<AdaptationSet[^>]*contentType="audio"[^>]*lang="hi">\s*<Label>Hindi<\/Label>/);
    const text = mpdRepresentations(mpd).filter((r) => r.set.contentType === "text");
    assert.deepEqual(text.map((r) => `${r.id}:${r.set.lang}`), ["subtitles-en:en", "forced-en:en", "forced-hi:hi"]);
    assert.equal((mpd.match(/value="forced-subtitle"/g) ?? []).length, 2);
    for (const t of facts("dash-clear-vod").text) {
      const vtt = await read("dash-clear-vod", t.file);
      assert.ok(vtt.startsWith("WEBVTT\n"));
      assert.equal((vtt.match(/ --> /g) ?? []).length, t.cues);
    }
  });

  for (const [id, scheme] of PROTECTED) {
    test(`${id}: ${scheme} boxes, pssh and ContentProtection carry the fixture KID`, async () => {
      const f = facts(id);
      const kid = keyForStream(KEYS, id);
      assert.equal(kid?.kind, "clearkey");
      assert.equal(f.protection.scheme, scheme);
      assert.deepEqual(f.protection.kids, [kid.kid]);
      const mpd = await read(id, "manifest.mpd");
      const sets = [...mpd.matchAll(/<AdaptationSet\b[\s\S]*?<\/AdaptationSet>/g)].map((m) => m[0]);
      assert.equal(sets.length, 2);
      for (const set of sets) {
        assert.ok(set.includes(`<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="${scheme}" cenc:default_KID="${kid.kidUuid}"/>`));
        assert.match(set, /schemeIdUri="urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e" value="ClearKey1.0">\s*<dashif:Laurl Lic_type="EME-1.0">\{\{server\}\}\/license\/clearkey<\/dashif:Laurl>/);
        const pssh = /schemeIdUri="urn:uuid:1077efec-c0b2-4d02-ace3-3c1e52e2fb4b">\s*<cenc:pssh>([^<]+)<\/cenc:pssh>/.exec(set)?.[1];
        assert.ok(pssh, "W3C common PSSH");
        assert.deepEqual(readPssh(Buffer.from(pssh, "base64")), [{ systemId: "1077efecc0b24d02ace33c1e52e2fb4b", version: 1, kids: [kid.kid], dataSize: 0 }]);
      }
      assert.match(mpd, /xmlns:cenc="urn:mpeg:cenc:2013"/);
      assert.match(mpd, /xmlns:dashif="https:\/\/dashif.org\/CPS"/);
      for (const fact of [...f.video, ...f.audio]) {
        const init = await readFile(path.join(streamDir(id), fact.init));
        const [track] = describeTracks(init);
        assert.equal(track.scheme, scheme);
        assert.equal(track.sampleEntry, track.handler === "vide" ? "encv" : "enca");
        assert.equal(track.originalFormat, track.handler === "vide" ? "avc1" : "mp4a");
        assert.equal(track.tenc.kid, kid.kid);
        assert.equal(track.tenc.isProtected, 1);
        if (scheme === "cenc") {
          assert.deepEqual([track.tenc.perSampleIvSize, track.tenc.cryptByteBlock, track.tenc.constantIv], [8, undefined, undefined]);
        } else {
          assert.equal(track.tenc.perSampleIvSize, 0);
          assert.match(track.tenc.constantIv, /^[0-9a-f]{32}$/);
          assert.deepEqual([track.tenc.cryptByteBlock, track.tenc.skipByteBlock], track.handler === "vide" ? [1, 9] : [0, 0]);
        }
        assert.deepEqual(readPssh(init).map((p) => p.kids), [[kid.kid]]);
        assert.equal(fact.encryption.kid, kid.kid);
        assert.equal(fact.encryption.scheme, scheme);
      }
    });

    test(`${id}: every sample of every segment has consistent auxiliary information and decrypts to the sample of dash-clear-vod`, async () => {
      const f = facts(id);
      const key = Buffer.from(keyForStream(KEYS, id).key, "hex");
      const ivs = new Set();
      let total = 0;
      for (const fact of [...f.video, ...f.audio]) {
        const rep = fact.representationId;
        const init = await readFile(path.join(streamDir(id), fact.init));
        const clearInit = await readFile(path.join(streamDir("dash-clear-vod"), fact.init));
        const tracks = readProtectedInit(init);
        const [p] = Object.values(tracks);
        const video = p.format === "avc1";
        // The init segment is the clear one with encv/enca + sinf and a pssh: same top-level boxes, larger moov.
        assert.deepEqual(parseBoxes(init).map((b) => b.type), parseBoxes(clearInit).map((b) => b.type));
        for (let n = 1; n <= SEGMENTS; n++) {
          const name = segName(rep, n);
          const enc = await readFile(path.join(streamDir(id), name));
          const clear = await readFile(path.join(streamDir("dash-clear-vod"), name));
          const encBoxes = parseBoxes(enc);
          assert.deepEqual(encBoxes.map((b) => b.type), parseBoxes(clear).map((b) => b.type), `${name}: same top-level boxes`);
          const sidx = encBoxes.find((b) => b.type === "sidx");
          if (sidx) {
            // One reference covering moof + mdat of the encrypted segment.
            const first = encBoxes.find((b) => b.type === "moof");
            const ref = enc.readUInt32BE(sidx.end - 12) & 0x7fffffff;
            assert.equal(ref, enc.length - first.start, `${name}: sidx referenced_size`);
          }
          const es = readSamples(enc, tracks);
          const cs = readSamples(clear, null);
          assert.equal(es.length, cs.length, `${name}: sample count`);
          es.forEach((s, i) => {
            const plain = clear.subarray(cs[i].pos, cs[i].pos + cs[i].size);
            assert.equal(s.size, plain.length, `${name} sample ${i}: size`);
            const mdat = encBoxes.find((b) => b.type === "mdat" && s.pos >= b.start + b.header && s.pos + s.size <= b.end);
            assert.ok(mdat, `${name} sample ${i}: trun points into the mdat`);
            const data = enc.subarray(s.pos, s.pos + s.size);
            if (video) {
              assert.equal(s.subsamples.reduce((a, [c, pr]) => a + c + pr, 0), s.size, `${name} sample ${i}: subsample sizes add up to the sample size`);
              assert.ok(s.subsamples.every(([, pr]) => pr % 16 === 0), `${name} sample ${i}: protected ranges are whole blocks`);
              assert.ok(nalHeadersClear(plain, s, p.lengthSize), `${name} sample ${i}: NAL lengths and headers are clear`);
            } else {
              assert.equal(s.subsamples, null, `${name} sample ${i}: audio is encrypted whole`);
            }
            if (scheme === "cenc") ivs.add(s.iv.toString("hex"));
            assert.ok(decryptSample(p, s, data, key).equals(plain), `${name} sample ${i}: decrypts to the clear sample`);
          });
          total += es.length;
        }
      }
      assert.ok(total > 3000, `${total} samples`);
      if (scheme === "cenc") assert.equal(ivs.size, total, "every IV is unique across representations (one key for all)");
    });
  }

  test("hls-clear-vod: master with audio and subtitle groups; every media playlist matches manifest.json", async () => {
    const f = facts("hls-clear-vod");
    const master = await read("hls-clear-vod", "master.m3u8");
    const inf = master.split("\n").filter((l) => l.startsWith("#EXT-X-STREAM-INF:"));
    assert.equal(inf.length, 3);
    for (const [i, rung] of LADDER.entries()) {
      assert.ok(inf[i].includes(`RESOLUTION=${rung.width}x${rung.height}`) && inf[i].includes(`CODECS="${f.video[i].codec},mp4a.40.2"`), inf[i]);
      assert.ok(inf[i].includes('AUDIO="aac"') && inf[i].includes('SUBTITLES="subs"'));
      assert.equal(Number(/BANDWIDTH=(\d+)/.exec(inf[i])[1]), f.video[i].bandwidth);
    }
    assert.equal((master.match(/TYPE=AUDIO/g) ?? []).length, 2);
    assert.match(master, /TYPE=AUDIO,GROUP-ID="aac",LANGUAGE="en",NAME="English",DEFAULT=YES/);
    assert.equal((master.match(/TYPE=SUBTITLES/g) ?? []).length, 3);
    assert.equal((master.match(/FORCED=YES/g) ?? []).length, 2);
    for (const fact of [...f.video, ...f.audio]) {
      const dir = path.join(streamDir("hls-clear-vod"), path.dirname(fact.playlist));
      const probe = await ffprobe("index.m3u8", { cwd: dir });
      const s = probe.streams[0];
      assert.equal(s.codec_name, fact.codecName);
      if (s.codec_type === "video") assert.equal(`${s.width}x${s.height}`, `${fact.width}x${fact.height}`);
      const pl = await readFile(path.join(dir, "index.m3u8"), "utf8");
      assert.equal((pl.match(/#EXTINF:/g) ?? []).length, fact.segments);
      assert.equal(fact.segments, SEGMENTS);
      assert.match(pl, /#EXT-X-MAP:URI="init.mp4"/);
      assert.match(pl, /#EXT-X-ENDLIST/);
    }
    for (const t of f.text) {
      const pl = await read("hls-clear-vod", t.playlist);
      assert.equal((pl.match(/#EXTINF:/g) ?? []).length, SEGMENTS);
      const seg = await read("hls-clear-vod", `${t.id}/seg-00002.vtt`);
      assert.match(seg, /^WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:\d+,LOCAL:00:00:00.000\n/);
    }
  });

  test("hls-ts-vod and hls-aes128: two muxed TS renditions; AES-128 segments decrypt to the clear ones", async () => {
    const { createDecipheriv } = await import("node:crypto");
    for (const id of ["hls-ts-vod", "hls-aes128"]) {
      const f = facts(id);
      assert.deepEqual(f.variants.map((v) => `${v.video.width}x${v.video.height}`), ["1280x720", "640x360"]);
      for (const v of f.variants) {
        assert.deepEqual(v.codecs, [v.codecs[0], "mp4a.40.2"]);
        assert.equal(v.segments, SEGMENTS);
        near(v.durationSec, CONTENT.durationSec, 0.05, `${id} duration`);
      }
    }
    const key = Buffer.from(KEYS.findAes128("hls-aes128").key, "hex");
    for (const v of facts("hls-aes128").variants) {
      const pl = await read("hls-aes128", v.playlist);
      assert.match(pl, /#EXT-X-KEY:METHOD=AES-128,URI="\.\.\/\.\.\/\.\.\/keys\/hls-aes128\.key"\n/);
      assert.ok(!/#EXT-X-KEY:[^\n]*IV=/.test(pl), "no IV attribute: IV = media sequence number");
      assert.equal(new URL("../../../keys/hls-aes128.key", `http://h/streams/hls-aes128/${v.playlist}`).pathname, "/keys/hls-aes128.key");
      const dir = path.dirname(v.playlist);
      for (let i = 0; i < SEGMENTS; i++) {
        const name = `${dir}/seg-${String(i).padStart(5, "0")}.ts`;
        const enc = await readFile(path.join(streamDir("hls-aes128"), name));
        assert.notEqual(enc[0], 0x47, `${name} is encrypted`);
        const iv = Buffer.alloc(16);
        iv.writeBigUInt64BE(BigInt(i), 8);
        const d = createDecipheriv("aes-128-cbc", key, iv);
        const clear = Buffer.concat([d.update(enc), d.final()]);
        assert.deepEqual(clear, await readFile(path.join(streamDir("hls-ts-vod"), name)), name);
      }
    }
  });

  test("progressive-mp4: faststart, H.264 720p + AAC, 30 s", async () => {
    const f = facts("progressive-mp4");
    const file = path.join(streamDir("progressive-mp4"), "progressive.mp4");
    const buf = await readFile(file);
    const top = topLevelTypes(buf);
    assert.ok(top.indexOf("moov") < top.indexOf("mdat"), top.join());
    assert.equal(f.faststart, true);
    const probe = await ffprobe(file);
    near(Number(probe.format.duration), CONTENT.durationSec, 0.05, "duration");
    assert.deepEqual(probe.streams.map((s) => s.codec_name), ["h264", "aac"]);
    assert.equal(`${probe.streams[0].width}x${probe.streams[0].height}`, "1280x720");
    assert.deepEqual(describeTracks(buf).map((t) => t.codec), [f.video[0].codec, f.audio[0].codec]);
  });

  test("thumbnails: sprite grid, WebVTT #xywh= cues and a valid JSON sprite map", async () => {
    const f = facts("thumbnails");
    const probe = await ffprobe(path.join(streamDir("thumbnails"), "sprite.jpg"));
    assert.equal(probe.streams[0].width, THUMBNAILS.cols * THUMBNAILS.width);
    assert.equal(probe.streams[0].height, THUMBNAILS.rows * THUMBNAILS.height);
    const vtt = await read("thumbnails", "thumbnails.vtt");
    const cues = [...vtt.matchAll(/(\d\d:\d\d:\d\d\.\d{3}) --> (\d\d:\d\d:\d\d\.\d{3})\n(sprite\.jpg#xywh=(\d+),(\d+),(\d+),(\d+))/g)];
    assert.equal(cues.length, f.tiles);
    assert.equal(cues.length, CONTENT.durationSec / THUMBNAILS.intervalSec);
    cues.forEach((c, j) => {
      assert.equal(Number(c[4]), (j % THUMBNAILS.cols) * THUMBNAILS.width);
      assert.equal(Number(c[5]), Math.floor(j / THUMBNAILS.cols) * THUMBNAILS.height);
    });
    const map = JSON.parse(await read("thumbnails", "thumbnails.json"));
    const v = await loadValidator();
    if (v) {
      const r = v.validate("https://openplayer.dev/schemas/thumbnail-map/v1.json", map);
      assert.ok(r.ok, JSON.stringify(r.errors));
    }
  });

  test("a second run skips everything (idempotent) and leaves the files untouched", async () => {
    const before = (await stat(path.join(streamDir("dash-clear-vod"), "manifest.mpd"))).mtimeMs;
    const lines = [];
    await generate({ outDir: STREAMS_DIR, log: (l) => lines.push(l) });
    assert.deepEqual(lines, STREAM_IDS.map((id) => `${id}: up to date`));
    assert.equal((await stat(path.join(streamDir("dash-clear-vod"), "manifest.mpd"))).mtimeMs, before);
  });

  test("conformance/streams.json lists the generated streams as available, consistent with manifest.json", async () => {
    const catalogue = JSON.parse(await readFile(path.join(REPO_ROOT, "conformance", "streams.json"), "utf8"));
    const v = await loadValidator();
    if (v) {
      const r = v.validate("https://openplayer.dev/schemas/streams-catalogue/v1.json", catalogue);
      assert.ok(r.ok, JSON.stringify(r.errors));
    }
    for (const f of manifest.streams.filter((s) => s.format !== "thumbnails")) {
      const e = catalogue.streams.find((s) => s.id === f.id);
      assert.ok(e, `${f.id} missing from streams.json`);
      assert.equal(e.status, "available");
      assert.equal(e.url, f.url);
      assert.equal(e.format, f.format);
      assert.equal(e.container, f.container);
      assert.equal(e.durationSec, f.durationSec);
      const video = f.variants ? f.variants.map((x) => x.codecs[0]) : f.video.map((x) => x.codec);
      const audio = f.variants ? f.variants.map((x) => x.codecs[1]) : f.audio.map((x) => x.codec);
      assert.deepEqual(e.codecs.video, [...new Set(video)], `${f.id} video codecs`);
      assert.deepEqual(e.codecs.audio, [...new Set(audio)], `${f.id} audio codecs`);
      assert.deepEqual(e.codecs.text, f.text?.length ? ["wvtt"] : [], `${f.id} text`);
      if (f.protection?.system === "clearkey") assert.deepEqual(e.drm, [{ system: "clearkey", scheme: f.protection.scheme, licenseUrl: "local:/license/clearkey" }]);
    }
    assert.ok(DEFAULT_STREAMS_DIR.endsWith(path.join("conformance", "streams", "generated")));
  });
});
