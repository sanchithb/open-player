// Media server: static files (MIME, CORS, ranges, no caching), templating, faults and the request log.
// Runs against a temporary root, so it needs neither FFmpeg nor generated streams.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { MIME_TYPES, parseFaultSpec, parseRange } from "../server.mjs";
import { withServer } from "./_helpers.mjs";

const pattern = (n) => Buffer.from(Array.from({ length: n }, (_, i) => i % 251));
let root;
let server;
let origin;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "op-test-streams-"));
  const demo = path.join(root, "demo");
  await mkdir(demo, { recursive: true });
  await mkdir(path.join(root, ".work"), { recursive: true });
  await writeFile(path.join(root, ".work", "secret.txt"), "hidden");
  await writeFile(path.join(demo, ".stamp.json"), "{}");
  await writeFile(path.join(demo, "manifest.mpd"), '<MPD><dashif:Laurl>{{server}}/license/clearkey</dashif:Laurl></MPD>\n');
  await writeFile(path.join(demo, "master.m3u8"), "#EXTM3U\n#EXT-X-SESSION-DATA:DATA-ID=\"x\",VALUE=\"{{server}}\"\n");
  await writeFile(path.join(demo, "seg.m4s"), pattern(1000));
  await writeFile(path.join(demo, "big.mp4"), pattern(65536));
  for (const ext of [".ts", ".vtt", ".jpg", ".json", ".m4a", ".key", ".unknownext"]) await writeFile(path.join(demo, `file${ext}`), "x");
  await writeFile(path.join(root, "manifest.json"), JSON.stringify({ streams: [{ id: "demo", format: "dash", entry: "manifest.mpd" }] }));
  server = await import("../server.mjs").then((m) => m.startServer({ port: 0, root }));
  origin = server.origin;
});

after(async () => {
  await server?.close();
  await rm(root, { recursive: true, force: true });
});

describe("static files", () => {
  test("MIME types, CORS and no caching", async () => {
    const cases = { "manifest.mpd": "application/dash+xml", "master.m3u8": "application/vnd.apple.mpegurl", "seg.m4s": "video/iso.segment", "big.mp4": "video/mp4", "file.ts": "video/mp2t", "file.vtt": "text/vtt; charset=utf-8", "file.jpg": "image/jpeg", "file.m4a": "audio/mp4", "file.unknownext": "application/octet-stream" };
    for (const [file, type] of Object.entries(cases)) {
      const res = await fetch(`${origin}/streams/demo/${file}`);
      assert.equal(res.status, 200, file);
      assert.equal(res.headers.get("content-type"), type, file);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      const exposed = res.headers.get("access-control-expose-headers").split(",").map((s) => s.trim().toLowerCase());
      assert.ok(exposed.includes("content-length") && exposed.includes("content-range"), exposed.join());
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("accept-ranges"), "bytes");
      await res.arrayBuffer();
    }
    assert.equal(MIME_TYPES[".mpd"], "application/dash+xml");
  });

  test("byte ranges: 206 with Content-Range, suffix and open ranges, 416, multi-range ignored", async () => {
    const full = pattern(1000);
    const get = (range) => fetch(`${origin}/streams/demo/seg.m4s`, { headers: { Range: range } });
    let res = await get("bytes=10-19");
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), "bytes 10-19/1000");
    assert.equal(res.headers.get("content-length"), "10");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), full.subarray(10, 20));
    res = await get("bytes=-100");
    assert.equal(res.headers.get("content-range"), "bytes 900-999/1000");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), full.subarray(900));
    res = await get("bytes=990-");
    assert.equal(res.headers.get("content-range"), "bytes 990-999/1000");
    assert.equal((await res.arrayBuffer()).byteLength, 10);
    res = await get("bytes=995-5000");
    assert.equal(res.headers.get("content-range"), "bytes 995-999/1000");
    await res.arrayBuffer();
    res = await get("bytes=1000-");
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("content-range"), "bytes */1000");
    await res.arrayBuffer();
    res = await get("bytes=0-1,5-6");
    assert.equal(res.status, 200);
    assert.equal((await res.arrayBuffer()).byteLength, 1000);
    assert.deepEqual(parseRange("bytes=0-0", 5), { start: 0, end: 0 });
    assert.equal(parseRange("items=0-1", 5), null);
  });

  test("HEAD has headers and no body", async () => {
    const res = await fetch(`${origin}/streams/demo/big.mp4`, { method: "HEAD" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-length"), "65536");
    assert.equal((await res.arrayBuffer()).byteLength, 0);
  });

  test("no traversal, no dot files, 404 for unknown paths", async () => {
    // node:http does not normalise the path (fetch would resolve the dot segments before sending).
    const raw = (p) =>
      new Promise((resolve, reject) => {
        const req = http.request(`${origin}/`, { path: p }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        });
        req.on("error", reject);
        req.end();
      });
    for (const p of ["/streams/../server.mjs", "/streams/demo/../../manifest.json", "/streams/%2e%2e%2f%2e%2e%2fserver.mjs", "/streams/demo%5c..%5c..%5cserver.mjs", "/streams/.work/secret.txt", "/streams/demo/.stamp.json", "/streams/demo/missing.mpd", "/streams/demo", "/nothing"]) {
      assert.equal(await raw(p), 404, p);
    }
  });

  test("{{server}} in manifests becomes the base URL the client used, fault prefix included", async () => {
    assert.match(await (await fetch(`${origin}/streams/demo/manifest.mpd`)).text(), new RegExp(`<dashif:Laurl>${origin}/license/clearkey</dashif:Laurl>`));
    const viaFault = await (await fetch(`${origin}/fault/delay=1/streams/demo/manifest.mpd`)).text();
    assert.ok(viaFault.includes(`${origin}/fault/delay=1/license/clearkey`), viaFault);
    assert.ok((await (await fetch(`${origin}/streams/demo/master.m3u8`)).text()).includes(`VALUE="${origin}"`));
  });

  test("no-laurl removes the licence URLs of an MPD (and only of MPDs)", async () => {
    const mpd = await (await fetch(`${origin}/fault/no-laurl/streams/demo/manifest.mpd`)).text();
    assert.ok(!/Laurl/.test(mpd), mpd);
    assert.ok(mpd.includes("<MPD>"), mpd);
    assert.ok((await (await fetch(`${origin}/fault/no-laurl/streams/demo/master.m3u8`)).text()).includes("VALUE="));
  });

  test("CORS preflight echoes the requested headers and is never faulted", async () => {
    const res = await fetch(`${origin}/fault/status=500/license/clearkey`, { method: "OPTIONS", headers: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type", Origin: "http://example.test" } });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-headers"), "authorization,content-type");
    assert.match(res.headers.get("access-control-allow-methods"), /POST/);
  });

  test("index lists the generated streams", async () => {
    const body = await (await fetch(`${origin}/`)).json();
    assert.deepEqual(body.streams, [{ id: "demo", format: "dash", path: "/streams/demo/manifest.mpd" }]);
  });
});

describe("faults", () => {
  const url = (spec, file = "seg.m4s") => `${origin}/fault/${spec}/streams/demo/${file}`;

  test("parseFaultSpec accepts every key and rejects unknown keys and bad values", () => {
    assert.deepEqual(parseFaultSpec("status=503;delay=10;truncate=5;stall=20;rate=64;retry-after=2;times=1;reset;token=t;match=.m4s;id=a;no-laurl"), {
      status: 503, delay: 10, truncate: 5, stall: 20, rate: 64, retryAfter: 2, times: 1, reset: true, token: "t", match: ".m4s", id: "a", noLaurl: true,
    });
    for (const bad of ["bogus=1", "status=abc", "status=99", "delay=-1", "rate=0", "match=", "reset=2", "no-laurl=2"]) assert.throws(() => parseFaultSpec(bad), undefined, bad);
  });

  test("an invalid spec is a 400, not a silent pass-through", async () => {
    const res = await fetch(url("stauts=404"));
    assert.equal(res.status, 400);
    assert.match(await res.text(), /unknown fault key "stauts"/);
  });

  test("id=<label> alone labels a URL space and applies no fault; {{server}} keeps the labelled prefix", async () => {
    await withServer({ root }, async ({ origin: o }) => {
      const res = await fetch(`${o}/fault/id=playback.startup.dash-vod.001/streams/demo/seg.m4s`);
      assert.equal(res.status, 200);
      assert.equal(Buffer.from(await res.arrayBuffer()).length, 1000);
      const mpd = await (await fetch(`${o}/fault/id=v1;status=200;match=nothing/streams/demo/manifest.mpd`)).text();
      assert.match(mpd, new RegExp(`${o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/fault/id=v1;status=200;match=nothing/license/clearkey`));
      const log = await (await fetch(`${o}/_log`)).json();
      assert.equal(log[0].fault, "id=playback.startup.dash-vod.001");
      assert.equal(log[0].faultApplied, false);
      assert.equal(log[1].faultApplied, false);
      await (await fetch(`${o}/fault/id=v2;status=503/streams/demo/seg.m4s`)).arrayBuffer();
      assert.equal((await (await fetch(`${o}/_log`)).json())[2].faultApplied, true);
    });
  });

  test("status=404 and status=503 with retry-after", async () => {
    let res = await fetch(url("status=404"));
    assert.equal(res.status, 404);
    await res.arrayBuffer();
    res = await fetch(url("status=503;retry-after=7", "manifest.mpd"));
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "7");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    await res.arrayBuffer();
  });

  test("delay holds the response", async () => {
    const t0 = Date.now();
    const res = await fetch(url("delay=400"));
    await res.arrayBuffer();
    assert.equal(res.status, 200);
    assert.ok(Date.now() - t0 >= 380, `took ${Date.now() - t0} ms`);
  });

  test("truncate sends N bytes of a full Content-Length, then closes the connection", async () => {
    const res = await fetch(url("truncate=300", "big.mp4"));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-length"), "65536");
    await assert.rejects(res.arrayBuffer());
  });

  test("stall pauses mid-body and then completes", async () => {
    const t0 = Date.now();
    const res = await fetch(url("stall=500", "big.mp4"));
    const body = Buffer.from(await res.arrayBuffer());
    assert.ok(Date.now() - t0 >= 480, `took ${Date.now() - t0} ms`);
    assert.deepEqual(body, pattern(65536));
  });

  test("rate throttles the body", async () => {
    const t0 = Date.now();
    const body = Buffer.from(await (await fetch(url("rate=1000", "big.mp4"))).arrayBuffer()); // 64 KiB at 125 kB/s ≈ 0.5 s
    assert.equal(body.length, 65536);
    assert.ok(Date.now() - t0 >= 350, `took ${Date.now() - t0} ms`);
  });

  test("reset drops the connection without a response", async () => {
    await assert.rejects(fetch(url("reset")));
  });

  test("times=N fails the first N matching requests only; match selects requests by path", async () => {
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const res = await fetch(url("status=503;times=2;id=times-test"));
      statuses.push(res.status);
      await res.arrayBuffer();
    }
    assert.deepEqual(statuses, [503, 503, 200]);
    let res = await fetch(url("status=404;match=.m4s", "manifest.mpd"));
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    res = await fetch(url("status=404;match=.m4s", "seg.m4s"));
    assert.equal(res.status, 404);
    await res.arrayBuffer();
  });

  test("token=<t> requires Authorization: Bearer <t>", async () => {
    let res = await fetch(url("token=s3cret"));
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate"), /^Bearer/);
    await res.arrayBuffer();
    res = await fetch(url("token=s3cret"), { headers: { Authorization: "Bearer s3cret" } });
    assert.equal(res.status, 200);
    await res.arrayBuffer();
  });
});

describe("request log", () => {
  test("GET /_log returns {method, url, headers, ts, status}; DELETE /_log clears it and the fault counters", async () => {
    await withServer({ root }, async ({ origin: o }) => {
      await (await fetch(`${o}/streams/demo/seg.m4s`, { headers: { "X-Probe": "1" } })).arrayBuffer();
      await (await fetch(`${o}/fault/status=500;times=1/streams/demo/seg.m4s`)).arrayBuffer();
      const log = await (await fetch(`${o}/_log`)).json();
      assert.equal(log.length, 2);
      assert.equal(log[0].method, "GET");
      assert.equal(log[0].url, "/streams/demo/seg.m4s");
      assert.equal(log[0].headers["x-probe"], "1");
      assert.equal(typeof log[0].ts, "number");
      assert.equal(log[0].status, 200);
      assert.equal(log[1].status, 500);
      assert.equal(log[1].fault, "status=500;times=1");
      assert.equal((await fetch(`${o}/_log`, { method: "DELETE" })).status, 204);
      assert.deepEqual(await (await fetch(`${o}/_log`)).json(), []);
      const again = await fetch(`${o}/fault/status=500;times=1/streams/demo/seg.m4s`); // counter was reset
      assert.equal(again.status, 500);
      await again.arrayBuffer();
    });
  });
});
