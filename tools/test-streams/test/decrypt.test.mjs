// End to end through the server: the KID and licence URL in the served MPD lead to a key that decrypts the
// ClearKey streams, cenc and cbcs (FFmpeg, an implementation independent of lib/cenc.mjs, decodes exactly the frames
// of the clear stream), and the HLS key URI leads to the AES-128 key that decrypts the segments.
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { ffprobe, listFiles, run } from "../lib/util.mjs";
import { GENERATE_TIMEOUT, SKIP_WITHOUT_FFMPEG, ensureGenerated, streamDir, withServer } from "./_helpers.mjs";

/** framemd5 lines (one per decoded frame) of a representation's init + media segments. */
async function frameHashes(id, rep, decryptionKey) {
  const segs = (await listFiles(streamDir(id))).filter((f) => f.startsWith(`seg-${rep}-`));
  const args = ["-hide_banner", "-nostdin", "-loglevel", "error"];
  if (decryptionKey) args.push("-decryption_key", decryptionKey);
  args.push("-i", `concat:${[`init-${rep}.mp4`, ...segs].join("|")}`, "-map", "0:0", "-f", "framemd5", "-");
  const r = await run("ffmpeg", args, { cwd: streamDir(id), allowFailure: true });
  return r.stdout.split(/\r?\n/).filter((l) => l && !l.startsWith("#"));
}

describe("decryption sanity", { skip: SKIP_WITHOUT_FFMPEG }, () => {
  before(() => ensureGenerated(), { timeout: GENERATE_TIMEOUT });

  for (const [id, scheme] of [["dash-clearkey-cenc", "cenc"], ["dash-clearkey-cbcs", "cbcs"]]) {
    test(`${id}: MPD → licence endpoint → key → FFmpeg decodes the clear frames (every representation)`, async () => {
      await withServer({}, async ({ origin }) => {
        const mpd = await (await fetch(`${origin}/streams/${id}/manifest.mpd`)).text();
        assert.match(mpd, new RegExp(`urn:mpeg:dash:mp4protection:2011" value="${scheme}"`));
        const kidUuid = /cenc:default_KID="([0-9a-f-]{36})"/.exec(mpd)[1];
        const laurl = /<dashif:Laurl[^>]*>([^<]+)<\/dashif:Laurl>/.exec(mpd)[1];
        assert.equal(laurl, `${origin}/license/clearkey`);
        const kid = Buffer.from(kidUuid.replace(/-/g, ""), "hex").toString("base64url");
        const res = await fetch(laurl, { method: "POST", body: JSON.stringify({ kids: [kid], type: "temporary" }) });
        assert.equal(res.status, 200);
        const jwk = (await res.json()).keys.find((k) => k.kid === kid);
        const key = Buffer.from(jwk.k, "base64url").toString("hex");

        for (const rep of ["0", "1", "2", "3"]) {
          // Representations 0–2 = 720p, 480p, 360p video, 3 = English audio; the same mezzanine as dash-clear-vod's 0–3.
          const clear = await frameHashes("dash-clear-vod", rep);
          const decrypted = await frameHashes(id, rep, key);
          assert.ok(clear.length > 100, `rep ${rep}: ${clear.length} frames`);
          assert.deepEqual(decrypted, clear, `rep ${rep}: decrypted frames differ from the clear stream`);
        }
        const wrong = await frameHashes(id, "0", "00000000000000000000000000000000");
        assert.notDeepEqual(wrong, await frameHashes("dash-clear-vod", "0"), "a wrong key must not decode the clear frames");
      });
    });
  }

  test("hls-aes128: playlist key URI → key endpoint → segments decrypt to a valid MPEG-TS", async () => {
    await withServer({}, async ({ origin }) => {
      const masterUrl = `${origin}/fault/match=never/streams/hls-aes128/master.m3u8`; // via a fault prefix: relative URIs keep it
      const master = await (await fetch(masterUrl)).text();
      const variantUrl = new URL(master.split("\n").find((l) => l && !l.startsWith("#")), masterUrl);
      const playlist = await (await fetch(variantUrl)).text();
      const keyUrl = new URL(/#EXT-X-KEY:METHOD=AES-128,URI="([^"]+)"/.exec(playlist)[1], variantUrl);
      assert.equal(keyUrl.pathname, "/fault/match=never/keys/hls-aes128.key");
      const key = Buffer.from(await (await fetch(keyUrl)).arrayBuffer());
      assert.equal(key.length, 16);
      const lines = playlist.split("\n");
      const segUri = lines.filter((l) => l && !l.startsWith("#"))[3];
      const sequence = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(playlist)[1]) + 3;
      const enc = Buffer.from(await (await fetch(new URL(segUri, variantUrl))).arrayBuffer());
      const iv = Buffer.alloc(16);
      iv.writeBigUInt64BE(BigInt(sequence), 8);
      const d = createDecipheriv("aes-128-cbc", key, iv);
      const clear = Buffer.concat([d.update(enc), d.final()]);
      for (let off = 0; off < clear.length; off += 188) assert.equal(clear[off], 0x47, `sync byte at ${off}`);
      const tmp = await mkdtemp(path.join(os.tmpdir(), "op-test-streams-ts-"));
      try {
        await writeFile(path.join(tmp, "seg.ts"), clear);
        const probe = await ffprobe(path.join(tmp, "seg.ts"));
        assert.deepEqual(probe.streams.map((s) => s.codec_name).sort(), ["aac", "h264"]);
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    });
  });
});
