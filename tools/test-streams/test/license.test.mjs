// ClearKey licence endpoint (§S6.4 step 3), HLS AES-128 key endpoint, the key fixture and the local: URL helper.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { isLocalUrl, resolveCatalogueEntry, resolveCatalogueUrl } from "../lib/catalogue.mjs";
import { keyForStream, loadKeys } from "../lib/keys.mjs";
import { startServer } from "../server.mjs";

const KEYS = loadKeys();
const KID = KEYS.clearkey[0];
const b64url = (hex) => Buffer.from(hex, "hex").toString("base64url");
let root;
let srv;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "op-test-streams-lic-"));
  srv = await startServer({ port: 0, root });
});
after(async () => {
  await srv?.close();
  await rm(root, { recursive: true, force: true });
});

const licence = (body, { url = `${srv.origin}/license/clearkey`, headers = {} } = {}) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("key fixture", () => {
  test("published test KID/key: hex, base64url without padding, UUID form", () => {
    assert.equal(KID.kid, "6f70656e706c617965722d6b69643031");
    assert.equal(Buffer.from(KID.kid, "hex").toString("latin1"), "openplayer-kid01");
    assert.equal(Buffer.from(KID.key, "hex").toString("latin1"), "openplayer-key01");
    assert.equal(KID.kidB64, "b3BlbnBsYXllci1raWQwMQ");
    assert.equal(KID.keyB64, "b3BlbnBsYXllci1rZXkwMQ");
    assert.equal(KID.kidUuid, "6f70656e-706c-6179-6572-2d6b69643031");
    assert.equal(keyForStream(KEYS, "dash-clearkey-cenc").kind, "clearkey");
    const cbcs = keyForStream(KEYS, "dash-clearkey-cbcs");
    assert.equal(cbcs.kind, "clearkey");
    assert.equal(Buffer.from(cbcs.kid, "hex").toString("latin1"), "openplayer-kid02");
    assert.equal(Buffer.from(cbcs.key, "hex").toString("latin1"), "openplayer-key02");
    assert.equal(cbcs.kidB64, "b3BlbnBsYXllci1raWQwMg");
    assert.equal(keyForStream(KEYS, "hls-aes128").kind, "aes128");
  });
});

describe("POST /license/clearkey", () => {
  test("returns the JWK set for a known KID (W3C Clear Key format)", async () => {
    const res = await licence({ kids: [KID.kidB64], type: "temporary" });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^application\/json/);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await res.json(), { keys: [{ kty: "oct", kid: KID.kidB64, k: KID.keyB64 }], type: "temporary" });
  });

  test("k decodes to the 16-byte key; padded base64 KIDs and persistent-license are accepted", async () => {
    const body = await (await licence({ kids: [`${KID.kidB64}==`], type: "persistent-license" })).json();
    assert.equal(body.type, "persistent-license");
    assert.equal(Buffer.from(body.keys[0].k, "base64url").toString("hex"), KID.key);
    assert.ok(!body.keys[0].k.includes("="));
  });

  test("unknown KIDs are rejected with 403; a mixed request gets only the known keys", async () => {
    const unknown = b64url("00112233445566778899aabbccddeeff");
    let res = await licence({ kids: [unknown], type: "temporary" });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "unknown-kid", kids: [unknown] });
    res = await licence({ kids: [unknown, KID.kidB64], type: "temporary" });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).keys.map((k) => k.kid), [KID.kidB64]);
  });

  test("malformed requests are 400; other methods 405", async () => {
    for (const body of ["not json", { kids: [] }, { type: "temporary" }, { kids: ["AAAA"] }, { kids: [42] }, { kids: [KID.kidB64], type: "bogus" }]) {
      const res = await licence(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      await res.arrayBuffer();
    }
    const res = await fetch(`${srv.origin}/license/clearkey`);
    assert.equal(res.status, 405);
    await res.arrayBuffer();
  });

  test("?requireToken= demands Authorization: Bearer <token>", async () => {
    const url = `${srv.origin}/license/clearkey?requireToken=abc123`;
    let res = await licence({ kids: [KID.kidB64] }, { url });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("www-authenticate"), 'Bearer realm="openplayer-test-streams"');
    assert.equal((await res.json()).error, "missing-token");
    res = await licence({ kids: [KID.kidB64] }, { url, headers: { Authorization: "Bearer wrong" } });
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate"), /error="invalid_token"/);
    await res.arrayBuffer();
    res = await licence({ kids: [KID.kidB64] }, { url, headers: { Authorization: "Bearer abc123" } });
    assert.equal(res.status, 200);
    await res.arrayBuffer();
  });

  test("the requireToken server option applies to every licence and key request", async () => {
    const guarded = await startServer({ port: 0, root, requireToken: "srv-token" });
    try {
      let res = await licence({ kids: [KID.kidB64] }, { url: `${guarded.origin}/license/clearkey` });
      assert.equal(res.status, 401);
      await res.arrayBuffer();
      res = await licence({ kids: [KID.kidB64] }, { url: `${guarded.origin}/license/clearkey`, headers: { Authorization: "Bearer srv-token" } });
      assert.equal(res.status, 200);
      await res.arrayBuffer();
      res = await fetch(`${guarded.origin}/keys/hls-aes128.key`);
      assert.equal(res.status, 401);
      await res.arrayBuffer();
    } finally {
      await guarded.close();
    }
  });

  test("faults apply to the licence path: 503 once with Retry-After, then the licence", async () => {
    const url = `${srv.origin}/fault/status=503;retry-after=1;times=1;id=lic/license/clearkey`;
    let res = await licence({ kids: [KID.kidB64] }, { url });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "1");
    await res.arrayBuffer();
    res = await licence({ kids: [KID.kidB64] }, { url });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).keys[0].k, KID.keyB64);
  });
});

describe("GET /keys/<name>.key", () => {
  test("serves the 16-byte AES-128 key; unknown names are 404; tokens work as for the licence", async () => {
    let res = await fetch(`${srv.origin}/keys/hls-aes128.key`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/octet-stream");
    const key = Buffer.from(await res.arrayBuffer());
    assert.equal(key.length, 16);
    assert.equal(key.toString("hex"), KEYS.findAes128("hls-aes128").key);
    res = await fetch(`${srv.origin}/keys/nope.key`);
    assert.equal(res.status, 404);
    await res.arrayBuffer();
    res = await fetch(`${srv.origin}/keys/hls-aes128.key?requireToken=k1`);
    assert.equal(res.status, 401);
    await res.arrayBuffer();
    res = await fetch(`${srv.origin}/fault/token=k2;match=.key/keys/hls-aes128.key`, { headers: { Authorization: "Bearer k2" } });
    assert.equal(res.status, 200);
    await res.arrayBuffer();
  });
});

describe("local: catalogue URLs", () => {
  test("resolve by appending the path to the server base URL (fault prefixes kept)", () => {
    assert.equal(resolveCatalogueUrl("local:/streams/a/manifest.mpd", "http://127.0.0.1:8700"), "http://127.0.0.1:8700/streams/a/manifest.mpd");
    assert.equal(resolveCatalogueUrl("local:/license/clearkey", "http://10.0.0.5:8700/fault/status=503;times=1/"), "http://10.0.0.5:8700/fault/status=503;times=1/license/clearkey");
    assert.equal(resolveCatalogueUrl("https://cdn.example/x.mpd", "http://127.0.0.1:8700"), "https://cdn.example/x.mpd");
    assert.equal(resolveCatalogueUrl(null), null);
    assert.equal(isLocalUrl("local://x"), false);
    const e = resolveCatalogueEntry({ url: "local:/streams/a/m.mpd", drm: [{ system: "clearkey", scheme: "cenc", licenseUrl: "local:/license/clearkey" }] }, "http://h:1");
    assert.equal(e.url, "http://h:1/streams/a/m.mpd");
    assert.equal(e.drm[0].licenseUrl, "http://h:1/license/clearkey");
  });
});
