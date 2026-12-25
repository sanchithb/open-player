import { describe, expect, it } from "vitest";
import type { DrmBridge } from "../src/engine/types.js";
import { ErrorCatalogue } from "../src/errors/error.js";
import { base64, base64url, fromHex, utf8Encode } from "../src/util/encoding.js";
import type { JsonObject } from "../src/types.js";
import { MAPPINGS, codeOf, rig, type Rig } from "./player-helpers.js";

const CATALOGUE = ErrorCatalogue.fromDocument({
  errors: [
    { code: 4001, name: "DRM_NO_SUPPORTED_KEY_SYSTEM", category: "drm", severity: "fatal", retryable: false },
    { code: 4002, name: "DRM_CERTIFICATE_FAILED", category: "drm", severity: "fatal", severities: ["fatal", "recoverable"], retryable: true },
    { code: 4003, name: "DRM_LICENSE_NETWORK", category: "drm", severity: "fatal", retryable: true },
    { code: 4004, name: "DRM_LICENSE_REJECTED", category: "drm", severity: "fatal", retryable: false },
    { code: 4005, name: "DRM_LICENSE_INVALID", category: "drm", severity: "fatal", retryable: false },
    { code: 4009, name: "DRM_LICENSE_URL_MISSING", category: "drm", severity: "fatal", retryable: false },
    { code: 4010, name: "DRM_OUTPUT_RESTRICTED", category: "drm", severity: "fatal", severities: ["fatal", "recoverable"], retryable: false },
    { code: 4011, name: "DRM_KEY_EXPIRED", category: "drm", severity: "fatal", retryable: false },
    { code: 4020, name: "DRM_CONCURRENCY_LIMIT", category: "drm", severity: "fatal", severities: ["fatal", "recoverable", "warning"], retryable: false },
    { code: 4021, name: "DRM_HEARTBEAT_LOST", category: "drm", severity: "fatal", retryable: true },
    { code: 7004, name: "CONFIG_MACRO_UNRESOLVED", category: "config", severity: "fatal", retryable: false },
    { code: 7009, name: "TOKEN_PROVIDER_FAILED", category: "security", severity: "fatal", retryable: true },
    { code: 9002, name: "FEATURE_UNSUPPORTED", category: "platform", severity: "warning", retryable: false },
    { code: 9009, name: "OPERATION_ABORTED", category: "platform", severity: "warning", retryable: false },
    { code: 9010, name: "INVALID_STATE", category: "platform", severity: "warning", retryable: false },
  ],
});

const SRC = { url: "https://media.example.com/vod/manifest.mpd", type: "dash" as const, contentId: "bbb" };
const LIC = "https://license.example.com/wv";
const CHALLENGE = "Q0hBTExFTkdFLTE="; // CHALLENGE-1

async function drmRig(drm: Record<string, unknown>, opts: { tokens?: Record<string, (ctx: Record<string, unknown>) => Promise<string>>; plugins?: unknown[]; config?: Record<string, unknown>; create?: Record<string, unknown> } = {}): Promise<Rig> {
  const r = await rig({
    config: { playback: { autoRetry: { maxAttempts: 0 } }, ...(opts.config ?? {}), drm },
    env: { resources: { catalogue: CATALOGUE, mappings: MAPPINGS } },
    create: { ...(opts.tokens ? { tokenProviders: opts.tokens as never } : {}), ...(opts.plugins ? { plugins: opts.plugins as never } : {}), ...(opts.create ?? {}) },
  });
  return r;
}

const bridgeOf = (r: Rig): DrmBridge => (r.engine as unknown as { bridge: DrmBridge }).bridge;
const challenge = (r: Rig, ks = "widevine"): void => r.inject({ type: "drm", kind: "challenge", keySystem: ks, challengeBase64: CHALLENGE });
const sent = (r: Rig, re: RegExp): Array<{ url: string; mono: number; headers: Record<string, string>; body: string | null; status: number | null }> => r.http.captured.filter((c) => re.test(c.url));
const evs = (r: Rig, type: string): JsonObject[] => r.events.filter((e) => e.type === type).map((e) => e.data);
const errors = (r: Rig): number[] => r.events.filter((e) => e.type === "error" || e.type === "warning").map((e) => Number(e.data.code));

async function loadAnd(r: Rig, fn: () => void | Promise<void>): Promise<void> {
  void r.player.load(SRC).catch(() => undefined);
  await r.settle();
  await fn();
  await r.settle();
}

describe("license pipeline through the player (§S6.4)", () => {
  it("retries 503 with backoff (500 ms·2ⁿ ± 20 %) and succeeds; events per attempt", async () => {
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } } });
    r.http.addRoutes([
      { match: { method: "POST", url: LIC }, respond: { status: 503 }, times: 2 },
      { match: { method: "POST", url: LIC }, respond: { status: 200, bodyBase64: "AQID" } },
    ]);
    await loadAnd(r, () => challenge(r));
    expect(sent(r, /license/)).toHaveLength(1);
    await r.advance(399);
    expect(sent(r, /license/)).toHaveLength(1);
    await r.advance(201);
    expect(sent(r, /license/)).toHaveLength(2);
    await r.advance(1200);
    expect(sent(r, /license/)).toHaveLength(3);
    const t = sent(r, /license/).map((c) => c.mono);
    expect(t[1]! - t[0]!).toBeGreaterThanOrEqual(400);
    expect(t[1]! - t[0]!).toBeLessThanOrEqual(600);
    expect(t[2]! - t[1]!).toBeGreaterThanOrEqual(800);
    expect(t[2]! - t[1]!).toBeLessThanOrEqual(1200);
    expect(evs(r, "drm:licenserequest").map((e) => e.attempt)).toEqual([1, 2, 3]);
    expect(evs(r, "drm:licenseresponse").map((e) => e.status)).toEqual([503, 503, 200]);
    expect(errors(r)).toEqual([]);
    expect(r.analytics.filter((a) => a.event === "drm_license_received").map((a) => (a.data as JsonObject).attempts)).toEqual([3]);
  });

  it("honours Retry-After on 429 (capped at 30 s)", async () => {
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } } });
    r.http.addRoutes([
      { match: { url: LIC }, respond: { status: 429, headers: { "Retry-After": "2" } }, times: 1 },
      { match: { url: LIC }, respond: { status: 200, bodyBase64: "AQID" } },
    ]);
    await loadAnd(r, () => challenge(r));
    await r.advance(1999);
    expect(sent(r, /license/)).toHaveLength(1);
    await r.advance(1);
    expect(sent(r, /license/)).toHaveLength(2);
    expect(evs(r, "drm:licenseresponse").map((e) => [e.status, e.latencyMs])).toEqual([[429, 0], [200, 2000]]);
  });

  it("401 refreshes the token provider once (ctx.refresh) and retries once; a second 401 is 4004", async () => {
    const calls: Array<Record<string, unknown>> = [];
    let n = 0;
    const tokens = { drm: async (ctx: Record<string, unknown>) => (calls.push(ctx), `t${++n}`) };
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC, headers: { Authorization: "Bearer ${token:drm}" } } } }, { tokens });
    r.http.addRoutes([
      { match: { url: LIC }, respond: { status: 401 }, times: 1 },
      { match: { url: LIC }, respond: { status: 200, bodyBase64: "AQID" } },
    ]);
    await loadAnd(r, () => challenge(r));
    expect(sent(r, /license/).map((c) => [c.headers.Authorization, c.status])).toEqual([["Bearer t1", 401], ["Bearer t2", 200]]);
    expect(calls.map((c) => c.refresh === true)).toEqual([false, true]);
    expect(errors(r)).toEqual([]);

    const r2 = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } } });
    r2.http.addRoutes([{ match: { url: LIC }, respond: { status: 403 } }]);
    await loadAnd(r2, () => challenge(r2));
    expect(sent(r2, /license/)).toHaveLength(2);
    expect(errors(r2)).toEqual([4004]);
    expect(evs(r2, "drm:error")[0]).toMatchObject({ code: 4004, httpStatus: 403, keySystem: "widevine" });
  });

  it("fails over after maxAttempts on 5xx; 4003 when every URL fails; other 4xx fail at once without failover", async () => {
    const F = "https://backup.example.com/wv";
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } }, retry: { maxAttempts: 2, baseDelayMs: 100 }, failoverLicenseUrls: [F] });
    r.http.addRoutes([
      { match: { url: LIC }, respond: { status: 500 } },
      { match: { url: F }, respond: { status: 200, bodyBase64: "AQID" } },
    ]);
    await loadAnd(r, () => challenge(r));
    await r.advance(200);
    expect(sent(r, /example\.com\/wv/).map((c) => [c.url, c.status])).toEqual([[LIC, 500], [LIC, 500], [F, 200]]);
    expect(errors(r)).toEqual([]);

    const r2 = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } }, retry: { maxAttempts: 2, baseDelayMs: 100 }, failoverLicenseUrls: [F] });
    r2.http.addRoutes([{ match: { url: LIC }, respond: { networkError: true } }, { match: { url: F }, respond: { status: 502 } }]);
    await loadAnd(r2, () => challenge(r2));
    await r2.advance(500);
    expect(sent(r2, /example\.com\/wv/)).toHaveLength(4);
    expect(errors(r2)).toEqual([4003]);
    expect(r2.analytics.find((a) => a.event === "drm_license_failed")?.data).toMatchObject({ code: 4003, attempts: 4, http_status: 502, url_host: "backup.example.com" });

    const r3 = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } }, failoverLicenseUrls: [F] });
    r3.http.addRoutes([{ match: { url: LIC }, respond: { status: 400 } }]);
    await loadAnd(r3, () => challenge(r3));
    expect(sent(r3, /example\.com\/wv/)).toHaveLength(1);
    expect(errors(r3)).toEqual([4004]);
  });

  it("times out an attempt after drm.retry.timeoutMs and retries it", async () => {
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } }, retry: { maxAttempts: 2, baseDelayMs: 0, timeoutMs: 1000 } });
    r.http.addRoutes([
      { match: { url: LIC }, respond: { status: 200, delayMs: 5000 }, times: 1 },
      { match: { url: LIC }, respond: { status: 200, bodyBase64: "AQID" } },
    ]);
    await loadAnd(r, () => challenge(r));
    await r.advance(1000);
    expect(evs(r, "drm:licenseresponse").map((e) => e.status)).toEqual([0, 200]);
    expect(errors(r)).toEqual([]);
  });

  it("URL precedence: Source.drm › drm.keySystems › the content; none → 4009", async () => {
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } } });
    r.http.addRoutes([{ match: { method: "POST" }, respond: { status: 200, bodyBase64: "AQID" } } as never]);
    r.http.addRoutes([{ match: { urlPattern: "." }, respond: { status: 200, bodyBase64: "AQID" } }]);
    void r.player.load({ ...SRC, drm: { keySystems: { widevine: { licenseUrl: "https://per-source.example.com/wv" } } } }).catch(() => undefined);
    await r.settle();
    challenge(r);
    await r.settle();
    expect(sent(r, /wv$/).map((c) => c.url)).toEqual(["https://per-source.example.com/wv"]);

    const b = bridgeOf(r);
    await b.exchange({ kind: "license", keySystem: "clearkey", message: utf8Encode('{"kids":["AAAAAAAAAAAAAAAAAAAAAA"]}'), url: "https://from-manifest.example.com/ck" });
    expect(sent(r, /from-manifest/)).toHaveLength(1);

    const none = await drmRig({ keySystems: { widevine: {} } });
    await loadAnd(none, () => challenge(none));
    expect(errors(none)).toEqual([4009]);
    expect(none.http.captured).toHaveLength(0);
  });

  it("JSON request templates (string leaves are macro templates) and JSON responses with path and encoding", async () => {
    const r = await drmRig({
      keySystems: {
        widevine: {
          licenseUrl: LIC,
          request: { format: "json", template: { challenge: "${challenge.base64}", asset: "${content.id}", nested: { hex: "${challenge.hex}", n: 7 } } },
          response: { format: "json", path: "data.license", encoding: "base64" },
        },
      },
    });
    r.http.addRoutes([{ match: { url: LIC }, respond: { json: { data: { license: base64(utf8Encode("LICENSE-BYTES")) } } } }]);
    await loadAnd(r, () => challenge(r));
    const req = sent(r, /license/)[0]!;
    expect(req.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(req.body!)).toEqual({ challenge: CHALLENGE, asset: "bbb", nested: { hex: "4348414c4c454e47452d31", n: 7 } });
    expect(r.analytics.find((a) => a.event === "drm_license_received")?.data).toMatchObject({ key_system: "widevine", bytes: 13, attempts: 1, renewal: false, url_host: "license.example.com" });

    const bad = await drmRig({ keySystems: { widevine: { licenseUrl: LIC, response: { format: "json", path: "license" } } } });
    bad.http.addRoutes([{ match: { url: LIC }, respond: { json: { other: 1 } } }]);
    await loadAnd(bad, () => challenge(bad));
    expect(errors(bad)).toEqual([4005]);
  });

  it("request filters (plugins, then the API) and response filters (the API, then plugins)", async () => {
    const order: string[] = [];
    const plugin = {
      name: "f",
      setup: (ctx: { drm: { addRequestFilter(fn: unknown): void; addResponseFilter(fn: unknown): void } }) => {
        ctx.drm.addRequestFilter((q: { headers: Record<string, string> }) => (order.push("plugin-req"), { ...q, headers: { ...q.headers, "X-Plugin": "1" } }));
        ctx.drm.addResponseFilter((s: { body: Uint8Array }) => (order.push("plugin-resp"), { ...s, body: utf8Encode(new TextDecoder().decode(s.body) + "+p") }));
      },
    };
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } } }, { plugins: [plugin] });
    r.player.drm.setRequestFilter((q) => (order.push("api-req"), { ...q, url: q.url + "?f=1", headers: { ...q.headers, "X-Api": String(q.attempt) } }));
    r.player.drm.setResponseFilter((s) => (order.push("api-resp"), { ...s, body: utf8Encode(new TextDecoder().decode(s.body) + "+a") }));
    r.http.addRoutes([{ match: { url: `${LIC}?f=1` }, respond: { body: "L" } }]);
    await loadAnd(r, () => challenge(r));
    expect(order).toEqual(["plugin-req", "api-req", "api-resp", "plugin-resp"]);
    expect(sent(r, /license/)[0]!.headers).toMatchObject({ "X-Plugin": "1", "X-Api": "1" });
    expect(r.analytics.find((a) => a.event === "drm_license_received")?.data).toMatchObject({ bytes: 5 });
  });

  it("a token provider failure is 7009 and nothing is sent; inline ClearKey keys answer locally", async () => {
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: `${LIC}?t=\${token:drm}` } } }, { tokens: { drm: async () => Promise.reject(new Error("nope")) } });
    await loadAnd(r, () => challenge(r));
    expect(errors(r)).toEqual([7009]);
    expect(r.http.captured).toHaveLength(0);

    const kid = base64url(fromHex("6f70656e706c617965722d6b69643031"));
    const key = base64url(fromHex("6f70656e706c617965722d6b65793031"));
    const ck = await drmRig({ keySystems: { clearkey: { keys: { [kid]: key } } } });
    void ck.player.load(SRC).catch(() => undefined);
    await ck.settle();
    const lic = await bridgeOf(ck).exchange({ kind: "license", keySystem: "clearkey", message: utf8Encode(`{"kids":["${kid}"],"type":"temporary"}`) });
    expect(JSON.parse(new TextDecoder().decode(lic))).toEqual({ keys: [{ kty: "oct", kid, k: key }], type: "temporary" });
    expect(ck.http.captured).toHaveLength(0);
    expect(await codeOf(bridgeOf(ck).exchange({ kind: "license", keySystem: "clearkey", message: utf8Encode('{"kids":["AAAAAAAAAAAAAAAAAAAAAA"]}') }))).toBe(4004);
  });

  it("a superseded load abandons its retries without an error", async () => {
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } } });
    r.http.addRoutes([{ match: { url: LIC }, respond: { status: 503 } }]);
    await loadAnd(r, () => challenge(r));
    await r.player.unload();
    await r.advance(5000);
    expect(sent(r, /license/)).toHaveLength(1);
    expect(errors(r)).toEqual([]);
  });
});

describe("selection, key statuses and output policy through the player (§S6.3, §S6.5)", () => {
  it("records the selection (drm:keysystem, getKeySystem, drm_keysystem_selected) and caps ABR by security level", async () => {
    const r = await drmRig({ preferred: { default: ["clearkey"] }, keySystems: { clearkey: { licenseUrl: LIC } }, outputPolicy: { maxHeightBySecurity: { software: 480 } } });
    void r.player.load(SRC).catch(() => undefined);
    await r.settle();
    const sel = await bridgeOf(r).selectKeySystem([{ systemId: "e2719d58-a985-b3c9-781a-b030af78d30e" }]);
    await r.settle();
    expect(sel).toMatchObject({ keySystem: "clearkey", cdmId: "org.w3.clearkey", securityLevel: "software", licenseUrl: LIC });
    expect(r.player.drm.getKeySystem()).toBe("clearkey");
    expect(r.player.drm.getSecurityLevel()).toBe("software");
    expect(evs(r, "drm:keysystem")).toEqual([{ id: "clearkey", robustness: null, keySystemString: "org.w3.clearkey", securityLevel: "software", encryptionScheme: null }]);
    expect(r.analytics.find((a) => a.event === "drm_keysystem_selected")?.data).toMatchObject({ key_system: "clearkey", security_level: "software", hdcp: null });
    const caps = r.engine.log.filter((l) => l.startsWith("setAbrConstraints"));
    expect(caps[caps.length - 1]).toContain('"maxHeight":480');
    expect(await codeOf(bridgeOf(r).selectKeySystem([{ systemId: "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" }]))).toBe(4001);
    await r.player.unload();
    expect(r.player.drm.getKeySystem()).toBeNull();
  });

  it("confirmKeySystem accepts configured systems only", async () => {
    const r = await drmRig({ keySystems: { clearkey: {} } });
    void r.player.load(SRC).catch(() => undefined);
    await r.settle();
    await expect(bridgeOf(r).confirmKeySystem!({ keySystem: "", cdmId: "org.w3.clearkey" })).resolves.toMatchObject({ keySystem: "clearkey", securityLevel: "software" });
    expect(await codeOf(bridgeOf(r).confirmKeySystem!({ keySystem: "", cdmId: "com.widevine.alpha" }))).toBe(4001);
  });

  it("key statuses: drm:keystatus per change; output-restricted with onOutputRestricted error is fatal 4010", async () => {
    const r = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } }, outputPolicy: { onOutputRestricted: "error" } });
    await loadAnd(r, () => {
      r.inject({ type: "drm", kind: "keystatus", kid: "00112233445566778899aabbccddeeff", status: "usable" });
      r.inject({ type: "drm", kind: "keystatus", kid: "00112233445566778899aabbccddeeff", status: "usable" });
      r.inject({ type: "drm", kind: "keystatus", kid: "00112233445566778899aabbccddeeff", status: "output-restricted" });
    });
    expect(evs(r, "drm:keystatus").map((e) => e.status)).toEqual(["usable", "output-restricted"]);
    expect(errors(r)).toEqual([4010]);
    expect(r.player.state).toBe("error");
    const d = await drmRig({ keySystems: { widevine: { licenseUrl: LIC } } });
    await loadAnd(d, () => r.inject({ type: "drm", kind: "keystatus", kid: "00", status: "usable" }));
    d.inject({ type: "drm", kind: "keystatus", kid: "00112233445566778899aabbccddeeff", status: "output-restricted" });
    await d.settle();
    expect(d.events.filter((e) => e.type === "warning").map((e) => [e.data.code, e.data.severity])).toEqual([[4010, "recoverable"]]);
  });
});

describe("prefetchLicense and the heartbeat through the player (§S6.6, §S6.7)", () => {
  it("prefetches a ClearKey licence from the manifest's KIDs and answers the load's request from the pool", async () => {
    const mpd = `<MPD><Period><AdaptationSet contentType="video" mimeType="video/mp4"><ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc" xmlns:cenc="urn:mpeg:cenc:2013" cenc:default_KID="6f70656e-706c-6179-6572-2d6b69643031"/><ContentProtection schemeIdUri="urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e"/><Representation codecs="avc1.64001f"/></AdaptationSet></Period></MPD>`;
    const kid = base64url(fromHex("6f70656e706c617965722d6b69643031"));
    const r = await drmRig({ preferred: { default: ["clearkey"] }, keySystems: { clearkey: { licenseUrl: LIC } }, sessionPool: { reuseAcrossChannels: false } });
    r.http.addRoutes([
      { match: { url: SRC.url }, respond: { body: mpd } },
      { match: { url: LIC }, respond: { json: { keys: [{ kty: "oct", kid, k: "b3BlbnBsYXllci1rZXkwMQ" }], type: "temporary" } } },
    ]);
    await r.player.drm.prefetchLicense(SRC);
    expect(sent(r, /license/)).toHaveLength(1);
    expect(JSON.parse(sent(r, /license/)[0]!.body!)).toEqual({ kids: [kid], type: "temporary" });
    void r.player.load(SRC).catch(() => undefined);
    await r.settle();
    const lic = await bridgeOf(r).exchange({ kind: "license", keySystem: "clearkey", message: utf8Encode(`{"kids":["${kid}"],"type":"temporary"}`) });
    expect(JSON.parse(new TextDecoder().decode(lic)).keys[0].kid).toBe(kid);
    expect(sent(r, /license/)).toHaveLength(1);
    await bridgeOf(r).exchange({ kind: "license", keySystem: "clearkey", message: utf8Encode(`{"kids":["${kid}"],"type":"temporary"}`) });
    expect(sent(r, /license/)).toHaveLength(2);
  });

  it("starts the heartbeat at playing and applies onDenied stop-with-message (fatal 4020, concurrency_denied)", async () => {
    const HB = "https://hb.example.com/v1/heartbeat";
    const r = await drmRig({ concurrency: { heartbeatUrl: HB, intervalSec: 60 } }, { config: { playback: { autoplay: true, autoRetry: { maxAttempts: 0 } }, streaming: { stallWatchdogMs: 1000000 } }, create: { host: { userId: "u1", subscriberId: "S1" } } });
    r.http.addRoutes([
      { match: { url: HB }, respond: { json: { allow: true, ttlSec: 30 } }, times: 1 },
      { match: { url: HB }, respond: { json: { allow: false, ttlSec: 30, message: "limit" } } },
    ]);
    void r.player.load(SRC).catch(() => undefined);
    await r.settle();
    r.ready();
    r.inject({ type: "firstframe" }, { type: "playing" }, { type: "timeupdate", position: 1 });
    await r.advance(0);
    const hb = sent(r, /hb\.example/);
    expect(hb).toHaveLength(1);
    expect(JSON.parse(hb[0]!.body!)).toMatchObject({ device_id: "device-0001", content_id: "bbb", state: "playing", user_id: expect.stringMatching(/^[0-9a-f]{64}$/) });
    await r.advance(30000);
    expect(sent(r, /hb\.example/)).toHaveLength(2);
    expect(errors(r)).toEqual([4020]);
    expect(r.player.state).toBe("error");
    expect(r.analytics.find((a) => a.event === "concurrency_denied")?.data).toMatchObject({ action: "stop-with-message", subscriber_id_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });
});
