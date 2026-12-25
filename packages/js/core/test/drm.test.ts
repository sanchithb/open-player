import { describe, expect, it } from "vitest";
import { CertificateCache, CERTIFICATE_TTL_MS } from "../src/drm/certificates.js";
import {
  atDotPath, clearKeyLicense, clearKeyLicenseKids, clearKeyRequestKids, fillTemplate, parsePssh, retryAfterMs, templateStrings, unpackPlayReady, unwrapLicense,
  urlHost, LicenseFormatError,
} from "../src/drm/formats.js";
import { ConcurrencyHeartbeat } from "../src/drm/heartbeat.js";
import { candidatesFor, configuredSystems, nameOfKeySystemString, securityLevelOf, stringsOf } from "../src/drm/keysystems.js";
import { dashSignals, hlsSignals } from "../src/drm/manifest-signals.js";
import { cachedProbe, clearProbeCache, drmPlan, probeSchemes, selectKeySystem, selectionOrder } from "../src/drm/selection.js";
import { VirtualClock } from "../src/clock/virtual-clock.js";
import type { DrmPlatform, DrmProbeRequest } from "../src/platform/services.js";
import { MemoryStorage } from "../src/platform/services.js";
import { base64, base64url, fromHex, toHex, utf8Encode } from "../src/util/encoding.js";

const enc = (s: string): Uint8Array => utf8Encode(s);
const utf16 = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    out[i * 2] = s.charCodeAt(i) & 0xff;
    out[i * 2 + 1] = s.charCodeAt(i) >> 8;
  }
  return out;
};

describe("key systems (§S6.1, §S6.3 candidates)", () => {
  it("Widevine candidates are every (video, audio) pair, video-major; a missing list contributes one empty string", () => {
    const c = candidatesFor("widevine", { robustness: { video: ["HW_SECURE_ALL", "SW_SECURE_DECODE"], audio: ["SW_SECURE_CRYPTO"] } });
    expect(c.map((x) => `${x.videoRobustness}/${x.audioRobustness}`)).toEqual(["HW_SECURE_ALL/SW_SECURE_CRYPTO", "SW_SECURE_DECODE/SW_SECURE_CRYPTO"]);
    expect(candidatesFor("widevine", {})).toEqual([{ keySystemString: "com.widevine.alpha", videoRobustness: "", audioRobustness: "" }]);
    const pairs = candidatesFor("widevine", { robustness: { video: ["A1", "A2"] as unknown as string[], audio: ["B1", "B2"] as unknown as string[] } });
    expect(pairs.map((x) => x.videoRobustness + x.audioRobustness)).toEqual(["A1B1", "A1B2", "A2B1", "A2B2"]);
  });

  it("PlayReady levels select the key-system string on the web; 150 is dropped under a compliance profile", () => {
    expect(candidatesFor("playready", {}).map((x) => x.keySystemString)).toEqual(["com.microsoft.playready.recommendation.3000", "com.microsoft.playready.recommendation"]);
    expect(candidatesFor("playready", { robustness: ["2000", "150"] }).map((x) => [x.keySystemString, x.videoRobustness])).toEqual([
      ["com.microsoft.playready.recommendation", ""],
      ["com.microsoft.playready.recommendation", "150"],
    ]);
    expect(candidatesFor("playready", { robustness: ["150"] }, { complianceActive: true })).toEqual([]);
  });

  it("keySystemsMapping applies to candidate strings and resolves names back", () => {
    const mapping = { "com.microsoft.playready.recommendation": "com.microsoft.playready" };
    expect(candidatesFor("playready", { robustness: ["2000"] }, { mapping })[0]!.keySystemString).toBe("com.microsoft.playready");
    expect(nameOfKeySystemString("com.microsoft.playready", mapping)).toBe("playready");
    expect(nameOfKeySystemString("org.w3.clearkey")).toBe("clearkey");
    expect(nameOfKeySystemString("com.example.unknown")).toBeNull();
    expect(stringsOf("clearkey")).toContain("org.w3.clearkey");
  });

  it("security levels are reported uniformly", () => {
    expect(securityLevelOf("widevine", "com.widevine.alpha", "HW_SECURE_ALL")).toBe("hardware");
    expect(securityLevelOf("widevine", "com.widevine.alpha", "HW_SECURE_CRYPTO")).toBe("hardware-crypto");
    expect(securityLevelOf("widevine", "com.widevine.alpha", "SW_SECURE_DECODE")).toBe("software");
    expect(securityLevelOf("widevine", "com.widevine.alpha", "")).toBe("unknown");
    expect(securityLevelOf("playready", "com.microsoft.playready.recommendation.3000", "")).toBe("hardware");
    expect(securityLevelOf("playready", "com.microsoft.playready.recommendation", "")).toBe("software");
    expect(securityLevelOf("fairplay", "com.apple.fps", "")).toBe("hardware");
    expect(securityLevelOf("clearkey", "org.w3.clearkey", "")).toBe("software");
    expect(securityLevelOf("wiseplay", "com.huawei.wiseplay", "", { securityLevel: "hw-crypto" })).toBe("hardware");
  });

  it("set C is the object members of drm.keySystems without hls-aes-128", () => {
    expect(configuredSystems({ keySystems: { widevine: {}, clearkey: { licenseUrl: "x" }, "hls-aes-128": {}, bad: null } })).toEqual(["widevine", "clearkey"]);
  });
});

describe("key-system selection (§S6.3)", () => {
  const chain = ["mid", "web-chrome", "chrome", "web", "desktop", "default"];
  const WV = { systemId: "urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" };
  const PR = { systemId: "9a04f079-9840-4286-ab92-e65be0885f95" };
  const CK = { systemId: "e2719d58-a985-b3c9-781a-b030af78d30e" };
  const GEN = { systemId: "urn:mpeg:dash:mp4protection:2011", scheme: "cenc" };

  it("orders (P ∩ M ∩ C) in P order, then (M ∩ C) \\ P in manifest order", () => {
    const drm = { preferred: { default: ["clearkey"], chrome: ["playready", "widevine"] }, keySystems: { widevine: {}, playready: {}, clearkey: {} } };
    expect(selectionOrder([CK, WV, PR], drm, chain).order).toEqual(["playready", "widevine", "clearkey"]);
    expect(selectionOrder([CK, WV], { ...drm, keySystems: { clearkey: {}, widevine: {} } }, chain).order).toEqual(["widevine", "clearkey"]);
    expect(selectionOrder([WV], { keySystems: { clearkey: {} }, preferred: { default: ["clearkey"] } }, chain).order).toEqual([]);
  });

  it("generic cenc without per-system signalling means every configured system; hls-aes-128 never takes part", () => {
    const drm = { preferred: { default: ["widevine", "clearkey"] }, keySystems: { clearkey: {}, widevine: {} } };
    const o = selectionOrder([GEN], drm, chain);
    expect(o.generic).toBe(true);
    expect(o.order).toEqual(["widevine", "clearkey"]);
    expect(selectionOrder([{ keyFormat: "identity", scheme: "aes-128" }], { keySystems: { "hls-aes-128": {} } }, chain).order).toEqual([]);
  });

  it("probes candidates in order (cbcs before cenc), caches per tuple, and returns the first supported", async () => {
    const calls: DrmProbeRequest[] = [];
    const platform: DrmPlatform = {
      id: "test",
      probe: async (r) => {
        calls.push(r);
        return { supported: r.keySystemString === "com.widevine.alpha" && r.videoRobustness === "SW_SECURE_DECODE" && r.encryptionScheme === "cenc", access: "ACCESS" };
      },
    };
    const drm = { preferred: { default: ["widevine"] }, keySystems: { widevine: { robustness: { video: ["HW_SECURE_ALL", "SW_SECURE_DECODE"] } } } };
    const sel = await selectKeySystem([WV], drm, { chain, platform, media: { videoTypes: ['video/mp4; codecs="avc1.64001f"'], audioTypes: [], schemes: ["cenc", "cbcs"] } });
    expect(sel).toMatchObject({ keySystem: "widevine", cdmId: "com.widevine.alpha", robustness: { video: "SW_SECURE_DECODE", audio: "" }, encryptionScheme: "cenc", securityLevel: "software", access: "ACCESS" });
    expect(calls.map((c) => `${c.videoRobustness}:${c.encryptionScheme}`)).toEqual(["HW_SECURE_ALL:cbcs", "HW_SECURE_ALL:cenc", "SW_SECURE_DECODE:cbcs", "SW_SECURE_DECODE:cenc"]);
    await selectKeySystem([WV], drm, { chain, platform, media: { videoTypes: ['video/mp4; codecs="avc1.64001f"'], audioTypes: [], schemes: ["cenc", "cbcs"] } });
    expect(calls.length).toBe(4);
    clearProbeCache(platform);
    await cachedProbe(platform, calls[0]!);
    expect(calls.length).toBe(5);
  });

  it("rejects when nothing is supported and resolves null for clear content; without a platform every candidate is supported", async () => {
    const platform: DrmPlatform = { id: "none", probe: async () => ({ supported: false }) };
    const drm = { preferred: { default: ["widevine"] }, keySystems: { widevine: {} } };
    await expect(selectKeySystem([WV], drm, { chain, platform })).rejects.toMatchObject({ reason: "no-supported-key-system" });
    await expect(selectKeySystem([], drm, { chain, platform })).resolves.toBeNull();
    await expect(selectKeySystem([WV], drm, { chain, platform: null })).resolves.toMatchObject({ keySystem: "widevine" });
  });

  it("scheme order and the platform table", () => {
    expect(probeSchemes([{ scheme: "cenc" }, { scheme: "cbcs" }], undefined, null)).toEqual(["cbcs", "cenc"]);
    expect(probeSchemes([], undefined, null)).toEqual([null]);
    expect(probeSchemes([{ scheme: "cbcs" }], undefined, ["cenc"])).toEqual([]);
  });

  it("the engine plan lists configured systems (P first) with candidates and the excluded strings", () => {
    const plan = drmPlan({ preferred: { default: ["playready", "clearkey"] }, keySystems: { clearkey: { licenseUrl: "https://l" }, widevine: {} } }, chain);
    expect(plan.systems.map((s) => [s.keySystem, s.preferred, s.licenseUrl])).toEqual([["clearkey", true, true], ["widevine", false, false]]);
    expect(plan.excluded).toContain("com.microsoft.playready.recommendation");
    expect(plan.excluded).toContain("com.apple.fps");
    expect(plan.excluded).not.toContain("org.w3.clearkey");
    const inline = drmPlan({ keySystems: { clearkey: { keys: { AAAAAAAAAAAAAAAAAAAAAA: "AAAAAAAAAAAAAAAAAAAAAA" } } } }, chain);
    expect(inline.systems[0]!.licenseUrl).toBe(true);
  });
});

describe("formats (§S6.4 steps 3 and 6)", () => {
  it("unpacks a PlayReady key message", () => {
    const challenge = base64(enc("<soap>challenge</soap>"));
    const xml = `<PlayReadyKeyMessage type="LicenseAcquisition"><LicenseAcquisition Version="1"><Challenge encoding="base64encoded">${challenge}</Challenge><HttpHeaders><HttpHeader><name>Content-Type</name><value>text/xml; charset=utf-8</value></HttpHeader><HttpHeader><name>SOAPAction</name><value>"http://schemas.microsoft.com/DRM/2007/03/protocols/AcquireLicense"</value></HttpHeader></HttpHeaders></LicenseAcquisition></PlayReadyKeyMessage>`;
    const r = unpackPlayReady(utf16(xml))!;
    expect(new TextDecoder().decode(r.body)).toBe("<soap>challenge</soap>");
    expect(r.headers).toEqual({ "Content-Type": "text/xml; charset=utf-8", SOAPAction: '"http://schemas.microsoft.com/DRM/2007/03/protocols/AcquireLicense"' });
    expect(unpackPlayReady(enc("<soap/>"))).toBeNull();
  });

  it("ClearKey requests and JWK sets", () => {
    const kid = base64url(fromHex("6f70656e706c617965722d6b69643031"));
    const key = base64url(fromHex("6f70656e706c617965722d6b65793031"));
    expect(clearKeyRequestKids(enc(`{"kids":["${kid}"],"type":"temporary"}`))).toEqual({ kids: [kid], type: "temporary" });
    expect(clearKeyRequestKids(enc("nope"))).toBeNull();
    const lic = clearKeyLicense([kid, "AAAAAAAAAAAAAAAAAAAAAA"], { [kid]: key });
    expect(lic.found).toBe(1);
    expect(JSON.parse(new TextDecoder().decode(lic.license))).toEqual({ keys: [{ kty: "oct", kid, k: key }], type: "temporary" });
    expect(clearKeyLicenseKids(lic.license)).toEqual(["6f70656e706c617965722d6b69643031"]);
  });

  it("reads pssh boxes (v1 key IDs)", () => {
    const boxes = parsePssh(Uint8Array.from(atob("AAAANHBzc2gBAAAAEHfv7MCyTQKs4zweUuL7SwAAAAFvcGVucGxheWVyLWtpZDAxAAAAAA=="), (c) => c.charCodeAt(0)));
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ systemId: "1077efec-c0b2-4d02-ace3-3c1e52e2fb4b", version: 1, kids: ["6f70656e706c617965722d6b69643031"] });
  });

  it("JSON templates: string leaves in walk order", () => {
    const t = { spc: "${challenge.base64}", meta: { id: "${content.id}", n: 3, ok: true, list: ["a", null] } };
    expect(templateStrings(t)).toEqual(["${challenge.base64}", "${content.id}", "a"]);
    expect(fillTemplate(t, ["S", 'x"y', "A"])).toEqual({ spc: "S", meta: { id: 'x"y', n: 3, ok: true, list: ["A", null] } });
  });

  it("unwraps raw and JSON responses with the op.* extensions; malformed responses are LicenseFormatError", () => {
    expect(unwrapLicense(enc("RAW"), {}).license).toEqual(enc("RAW"));
    const body = enc(JSON.stringify({ data: { license: base64(enc("LIC")) }, op: { policy: { maxHeight: 720, renewAfterSec: 60 }, fingerprintToken: "wm1", overlays: [{ id: "o" }] } }));
    const u = unwrapLicense(body, { format: "json", path: "data.license", encoding: "base64" });
    expect(new TextDecoder().decode(u.license)).toBe("LIC");
    expect(u.policy).toEqual({ maxHeight: 720, renewAfterSec: 60 });
    expect(u.fingerprintToken).toBe("wm1");
    expect(u.overlays).toEqual([{ id: "o" }]);
    expect(toHex(unwrapLicense(enc('{"l":"0aff"}'), { format: "json", path: "l", encoding: "hex" }).license)).toBe("0aff");
    expect(new TextDecoder().decode(unwrapLicense(enc('{"l":{"keys":[]}}'), { format: "json", path: "l", encoding: "raw" }).license)).toBe('{"keys":[]}');
    expect(() => unwrapLicense(enc("not json"), { format: "json", path: "l" })).toThrow(LicenseFormatError);
    expect(() => unwrapLicense(enc('{"x":1}'), { format: "json", path: "l" })).toThrow(LicenseFormatError);
    expect(() => unwrapLicense(enc('{"l":"zz"}'), { format: "json", path: "l", encoding: "hex" })).toThrow(LicenseFormatError);
    expect(atDotPath({ a: [{ b: 1 }] }, "a.0.b")).toBe(1);
  });

  it("Retry-After: seconds or HTTP-date, capped at 30 s", () => {
    expect(retryAfterMs({ "retry-after": "2" }, 0)).toBe(2000);
    expect(retryAfterMs({ "Retry-After": "120" }, 0)).toBe(30000);
    const now = Date.UTC(2026, 11, 18, 10, 0, 0);
    expect(retryAfterMs({ "retry-after": new Date(now + 5000).toUTCString() }, now)).toBe(5000);
    expect(retryAfterMs({ "retry-after": "soon" }, now)).toBeNull();
    expect(retryAfterMs({}, now)).toBeNull();
    expect(urlHost("https://user@lic.example.com:8443/x?y")).toBe("lic.example.com:8443");
  });
});

describe("manifest signals (§S6.2)", () => {
  it("reads DASH ContentProtection, KIDs, Laurl and codecs", () => {
    const mpd = `<MPD xmlns:cenc="urn:mpeg:cenc:2013" xmlns:dashif="https://dashif.org/CPS"><Period><AdaptationSet contentType="video" mimeType="video/mp4">
      <ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc" cenc:default_KID="6f70656e-706c-6179-6572-2d6b69643031"/>
      <ContentProtection schemeIdUri="urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e" value="ClearKey1.0"><dashif:Laurl Lic_type="EME-1.0">https://l.example.com/license?a=1&amp;b=2</dashif:Laurl></ContentProtection>
      <ContentProtection schemeIdUri="urn:uuid:1077efec-c0b2-4d02-ace3-3c1e52e2fb4b"><cenc:pssh>AAAANHBzc2gBAAAAEHfv7MCyTQKs4zweUuL7SwAAAAFvcGVucGxheWVyLWtpZDAxAAAAAA==</cenc:pssh></ContentProtection>
      <Representation id="0" codecs="avc1.64001f" bandwidth="1"/></AdaptationSet>
      <AdaptationSet contentType="audio"><Representation id="1" mimeType="audio/mp4" codecs="mp4a.40.2"/></AdaptationSet></Period></MPD>`;
    const s = dashSignals(mpd);
    expect(s.signals).toHaveLength(3);
    expect(s.signals[0]).toMatchObject({ systemId: "urn:mpeg:dash:mp4protection:2011", scheme: "cenc", kids: ["6f70656e706c617965722d6b69643031"] });
    expect(s.signals[1]).toMatchObject({ systemId: "e2719d58-a985-b3c9-781a-b030af78d30e", licenseUrl: "https://l.example.com/license?a=1&b=2" });
    expect(s.signals[2]).toMatchObject({ systemId: "1077efec-c0b2-4d02-ace3-3c1e52e2fb4b", initDataType: "cenc", kids: ["6f70656e706c617965722d6b69643031"] });
    expect(s.media).toMatchObject({ videoTypes: ['video/mp4; codecs="avc1.64001f"'], audioTypes: ['audio/mp4; codecs="mp4a.40.2"'], schemes: ["cenc"] });
  });

  it("reads HLS keys and codecs", () => {
    const s = hlsSignals('#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://k1",KEYFORMAT="com.apple.streamingkeydelivery"\n#EXT-X-KEY:METHOD=AES-128,URI="../keys/k.key"\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.64001f,mp4a.40.2"\nv.m3u8\n', "https://m.example.com/a/b/master.m3u8");
    expect(s.signals).toEqual([
      { keyFormat: "com.apple.streamingkeydelivery", scheme: "cbcs", licenseUrl: "skd://k1" },
      { keyFormat: "identity", scheme: "aes-128", licenseUrl: "https://m.example.com/a/keys/k.key" },
    ]);
    expect(s.media).toEqual({ videoTypes: ['video/mp4; codecs="avc1.64001f"'], audioTypes: ['audio/mp4; codecs="mp4a.40.2"'] });
  });
});

describe("server certificates (§S6.4 step 2)", () => {
  it("fetches once, shares concurrent fetches, persists 24 h and refetches after", async () => {
    let now = 1_000_000;
    const storage = new MemoryStorage();
    const cache = new CertificateCache(storage, () => now);
    let fetches = 0;
    const fetch = async (): Promise<Uint8Array> => {
      fetches++;
      return enc(`cert${fetches}`);
    };
    const [a, b] = await Promise.all([cache.get("u", fetch), cache.get("u", fetch)]);
    expect(new TextDecoder().decode(a)).toBe("cert1");
    expect(b).toBe(a);
    expect(fetches).toBe(1);
    const other = new CertificateCache(storage, () => now);
    expect(new TextDecoder().decode((await other.cached("u"))!)).toBe("cert1");
    now += CERTIFICATE_TTL_MS;
    expect(await other.cached("u")).toBeNull();
    expect(new TextDecoder().decode(await cache.get("u", fetch))).toBe("cert2");
  });
});

describe("concurrency heartbeat (§S6.7)", () => {
  const make = (answers: Array<{ status: number; body?: unknown } | "network">, settings: Record<string, unknown>) => {
    const clock = new VirtualClock(0);
    const sent: Array<{ at: number; body: unknown; headers: Record<string, string> }> = [];
    const out: string[] = [];
    const hb = new ConcurrencyHeartbeat({
      clock,
      settings: () => settings,
      facts: () => ({ sessionId: "s", deviceId: "d", userId: null, contentId: "c", state: "playing", positionSec: 1, ts: "t" }),
      build: async (u) => ({ url: u, authorization: "Bearer T" }),
      send: async (r) => {
        sent.push({ at: clock.now(), body: JSON.parse(new TextDecoder().decode(r.body)), headers: r.headers });
        const a = answers.shift() ?? { status: 200, body: { allow: true, ttlSec: 1000 } };
        if (a === "network") throw new Error("offline");
        return { status: a.status, body: enc(JSON.stringify(a.body ?? {})) };
      },
      onToken: (t) => out.push(`token:${t}`),
      onDenied: (a, m) => out.push(`denied:${a}:${m}`),
      onLost: (ms) => out.push(`lost:${ms}`),
      log: () => undefined,
    });
    return { clock, hb, sent, out };
  };
  const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

  it("sends at start, then after min(intervalSec, ttlSec); tokens are kept", async () => {
    const t = make([{ status: 200, body: { allow: true, ttlSec: 30, fingerprintToken: "wm" } }], { heartbeatUrl: "https://hb", intervalSec: 60 });
    t.hb.start();
    await t.clock.advanceAsync(0, settle);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.body).toEqual({ session_id: "s", device_id: "d", user_id: null, content_id: "c", state: "playing", position_s: 1, ts: "t" });
    expect(t.sent[0]!.headers.Authorization).toBe("Bearer T");
    expect(t.out).toEqual(["token:wm"]);
    await t.clock.advanceAsync(29999, settle);
    expect(t.sent).toHaveLength(1);
    await t.clock.advanceAsync(1, settle);
    expect(t.sent).toHaveLength(2);
    t.hb.stop();
  });

  it("allow: false applies onDenied; log keeps the schedule", async () => {
    const t = make([{ status: 200, body: { allow: false, ttlSec: 10, message: "too many" } }], { heartbeatUrl: "https://hb", intervalSec: 60, onDenied: "pause" });
    t.hb.start();
    await t.clock.advanceAsync(0, settle);
    expect(t.out).toEqual(["denied:pause:too many"]);
    expect(t.hb.active).toBe(false);
    const l = make([{ status: 200, body: { allow: false, ttlSec: 10 } }], { heartbeatUrl: "https://hb", intervalSec: 60, onDenied: "log" });
    l.hb.start();
    await l.clock.advanceAsync(10000, settle);
    expect(l.out).toEqual(["denied:log:null"]);
    expect(l.sent).toHaveLength(2);
  });

  it("failures continue at intervalSec and expire after offlineGraceSec from the first failure", async () => {
    const t = make(["network", { status: 500 }, "network", "network"], { heartbeatUrl: "https://hb", intervalSec: 20, offlineGraceSec: 50 });
    t.hb.start();
    await t.clock.advanceAsync(0, settle);
    await t.clock.advanceAsync(20000, settle);
    await t.clock.advanceAsync(20000, settle);
    expect(t.out).toEqual([]);
    await t.clock.advanceAsync(10000, settle);
    expect(t.sent.map((s) => s.at)).toEqual([0, 20000, 40000, 50000]);
    expect(t.out).toEqual(["lost:50000"]);
  });
});
