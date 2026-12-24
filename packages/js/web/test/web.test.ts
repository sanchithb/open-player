import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { ConfigManager, HttpError, deviceKeyChain, sha256SyncHex, type DeviceInfo } from "@openplayer/core";
import { deviceClassFor, parseUserAgent } from "../src/platform/device.js";
import { createWebCrypto } from "../src/platform/crypto.js";
import { createFetchHttp } from "../src/platform/http.js";
import { WebStorage } from "../src/platform/storage.js";
import { emeCode, exceptionName, mapWebError, mediaErrorCode, mseCode } from "../src/errors/web-errors.js";
import { bundledResources } from "../src/resources.js";
import { OpenPlayer, mergePlugins, registerPlugin } from "../src/open-player.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const UA = {
  chromeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  edgeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.86",
  firefoxMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0",
  safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1",
  ipadDesktopUa: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  samsung: "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
  opera: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0",
  androidChrome: "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A.240205.004) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  tizenTv: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36",
};

const chainOf = (ua: string, hints = {}, mem?: number, cores?: number): string[] => {
  const f = parseUserAgent(ua, hints);
  const info: DeviceInfo = { platform: "web", family: "web", formFactor: f.formFactor, deviceClass: deviceClassFor(f.formFactor, mem, cores), os: f.os, locale: "en", timezone: "UTC", screenWidth: 1, screenHeight: 1, devicePixelRatio: 1, ...(f.browser ? { browser: f.browser } : {}) };
  return deviceKeyChain(info);
};

describe("device facts and the §S1 key chain", () => {
  it("detects the six browser keys, OS and form factor", () => {
    expect(parseUserAgent(UA.chromeWin)).toMatchObject({ browser: "chrome", browserVersion: "131", os: "windows", osVersion: "10", formFactor: "desktop" });
    expect(parseUserAgent(UA.edgeWin)).toMatchObject({ browser: "edge", os: "windows" });
    expect(parseUserAgent(UA.firefoxMac)).toMatchObject({ browser: "firefox", os: "macos", osVersion: "14.7" });
    expect(parseUserAgent(UA.safariMac)).toMatchObject({ browser: "safari", browserVersion: "18", os: "macos", osVersion: "10.15.7", formFactor: "desktop" });
    expect(parseUserAgent(UA.iphone)).toMatchObject({ browser: "safari", os: "ios", osVersion: "17.1", formFactor: "mobile", model: "iPhone" });
    expect(parseUserAgent(UA.ipadDesktopUa, { maxTouchPoints: 5 })).toMatchObject({ os: "ipados", formFactor: "mobile", model: "iPad" });
    expect(parseUserAgent(UA.samsung)).toMatchObject({ browser: "samsung-internet", os: "android", osVersion: "14", formFactor: "mobile", model: "SM-S918B" });
    expect(parseUserAgent(UA.opera)).toMatchObject({ browser: "opera" });
    expect(parseUserAgent(UA.androidChrome)).toMatchObject({ browser: "chrome", model: "Pixel 8", formFactor: "mobile" });
    expect(parseUserAgent(UA.tizenTv)).toMatchObject({ formFactor: "tv" });
  });

  it("builds the key chain of §S1 (Edge on Windows → mid, web-edge, edge, web, desktop, default)", () => {
    expect(chainOf(UA.edgeWin, {}, 8, 4)).toEqual(["mid", "web-edge", "edge", "web", "desktop", "default"]);
    expect(chainOf(UA.iphone, {}, undefined, 6)).toEqual(["mid", "web-safari", "safari", "web", "mobile", "default"]);
    expect(chainOf(UA.chromeWin, {}, 16, 16)).toEqual(["high", "web-chrome", "chrome", "web", "desktop", "default"]);
  });

  it("derives the device class from memory and cores", () => {
    expect(deviceClassFor("tv", 2, 4)).toBe("low");
    expect(deviceClassFor("tv", 4, 4)).toBe("mid");
    expect(deviceClassFor("mobile", 2, 8)).toBe("low");
    expect(deviceClassFor("mobile", 8, 8)).toBe("high");
    expect(deviceClassFor("desktop", undefined, undefined)).toBe("mid");
    expect(deviceClassFor("desktop", 8, 12)).toBe("high");
  });
});

describe("web error mapping (§S13.2, web-mediaerror and web-mse-eme)", () => {
  it("builds platform codes as the sources' codeFormat says", () => {
    expect(mediaErrorCode({ code: 3 })).toBe("mediaerror:3");
    const quota = Object.assign(new Error("full"), { name: "QuotaExceededError" });
    expect(mseCode("appendBuffer", quota)).toBe("mse:appendBuffer/QuotaExceededError");
    expect(emeCode("generateRequest", new TypeError("x"))).toBe("eme:generateRequest/TypeError");
    expect(exceptionName({})).toBe("Object");
  });

  it("maps with the bundled table", () => {
    const code = (platformCode: string, extra: Record<string, unknown> = {}) => mapWebError({ source: platformCode.startsWith("mediaerror") ? "web-mediaerror" : "web-mse-eme", platformCode, ...extra }).error?.code ?? null;
    expect(code("mediaerror:1")).toBeNull();
    expect(code("mediaerror:2")).toBe(1002);
    expect(code("mediaerror:3")).toBe(3001);
    expect(code("mediaerror:4", { context: { codecSupported: false } })).toBe(3002);
    expect(code("mediaerror:4")).toBe(2002);
    expect(code("mediaerror:2", { httpStatus: 451 })).toBe(1008);
    expect(code("mse:appendBuffer/QuotaExceededError")).toBe(3009);
    expect(code("mse:addSourceBuffer/NotSupportedError")).toBe(3003);
    expect(code("eme:requestMediaKeySystemAccess/NotSupportedError")).toBe(4001);
    expect(code("eme:setServerCertificate/TypeError")).toBe(4002);
    expect(code("eme:generateRequest/InvalidStateError")).toBe(4006);
    expect(code("mediaerror:99")).toBe(3003);
  });
});

describe("bundled contracts", () => {
  it("are in sync with schemas/ (scripts/embed-data.mjs --check)", async () => {
    const mod = (await import(pathToFileURL(path.join(here, "../scripts/embed-data.mjs")).href)) as { buildData(): unknown; renderFiles(d: unknown): Record<string, string> };
    const files = mod.renderFiles(mod.buildData());
    for (const [rel, content] of Object.entries(files)) expect(readFileSync(path.join(here, "..", rel), "utf8"), rel).toBe(content);
  });

  it("give the full catalogue, layer-1 defaults, x-apply classes and the compliance profiles", () => {
    const r = bundledResources();
    expect(r.catalogue.complete).toBe(true);
    expect(r.catalogue.get(9010).name).toBe("INVALID_STATE");
    expect(r.mappings.sourceIds()).toEqual(expect.arrayContaining(["web-mediaerror", "web-mse-eme"]));
    const cm = new ConfigManager({ schemas: r.schemas, sha256: (d) => new Uint8Array(32).fill(d.length), loadProfile: r.profile, device: { deviceId: "d", platform: "web", family: "web", formFactor: "desktop" } });
    expect(cm.hasSchema).toBe(true);
    expect((cm.defaults.playback as Record<string, unknown>).autoplay).toBe(false);
    expect((cm.defaults.streaming as Record<string, unknown>).stallWatchdogMs).toBe(2000);
    expect(cm.applyClass("/logging/level")).toBe("hot");
    expect(cm.applyClass("/playback/engine")).toBe("next-load");
    expect(r.profile("in-trai-sch3")?.id).toBe("in-trai-sch3");
    expect(r.profile("nope")).toBeUndefined();
  });
});

describe("browser services", () => {
  it("WebCrypto: SHA-256 and EdDSA / ES256 verification", async () => {
    const c = createWebCrypto(globalThis.crypto);
    const data = new TextEncoder().encode("payload");
    expect(Buffer.from(await c.sha256(data)).toString("hex")).toBe(sha256SyncHex("payload"));
    expect(c.randomBytes(70000)).toHaveLength(70000);
    const ed = generateKeyPairSync("ed25519");
    const edJwk = ed.publicKey.export({ format: "jwk" }) as { x: string };
    const edSig = new Uint8Array(sign(null, data, ed.privateKey));
    expect(await c.verify("EdDSA", { kty: "OKP", crv: "Ed25519", x: edJwk.x }, data, edSig)).toBe(true);
    expect(await c.verify("EdDSA", { kty: "OKP", crv: "Ed25519", x: edJwk.x }, new TextEncoder().encode("other"), edSig)).toBe(false);
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const ecJwk = ec.publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const ecSig = new Uint8Array(sign("sha256", data, { key: ec.privateKey, dsaEncoding: "ieee-p1363" }));
    expect(await c.verify("ES256", { kty: "EC", crv: "P-256", x: ecJwk.x, y: ecJwk.y }, data, ecSig)).toBe(true);
  });

  it("fetch service: statuses resolve, headers are lower case, timeouts reject with HttpError timeout", async () => {
    const http = createFetchHttp(async (_url, init) => {
      if (String(_url).includes("slow")) {
        return new Promise<Response>((_, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
      }
      return new Response("nope", { status: 404, headers: { "X-OpenPlayer-Reason": "geo" } });
    });
    const r = await http.fetch({ url: "https://a.example/x" });
    expect(r.status).toBe(404);
    expect(r.headers["x-openplayer-reason"]).toBe("geo");
    expect(r.text()).toBe("nope");
    await expect(http.fetch({ url: "https://a.example/slow", timeoutMs: 20 })).rejects.toMatchObject({ kind: "timeout" });
    const ctrl = new AbortController();
    const p = http.fetch({ url: "https://a.example/slow", signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toBeInstanceOf(HttpError);
  });

  it("storage falls back to memory without IndexedDB", async () => {
    const s = new WebStorage(null);
    await s.set("openplayer.a", "1");
    expect(await s.get("openplayer.a")).toBe("1");
    expect(await s.keys("openplayer.")).toEqual(["openplayer.a"]);
    expect(s.persistent).toBe(false);
  });
});

describe("OpenPlayer namespace (§S2.1)", () => {
  it("exposes version, specVersion and the plugin registry", () => {
    expect(OpenPlayer.version).toBe(JSON.parse(readFileSync(path.join(here, "../package.json"), "utf8")).version);
    expect(OpenPlayer.specVersion).toBe("1.0");
    expect(() => registerPlugin({ name: "Bad Name" })).toThrow();
    registerPlugin({ name: "unit-a" });
    registerPlugin({ name: "unit-a", version: "2" });
    expect(mergePlugins([{ name: "unit-b" }]).filter((p) => p.name.startsWith("unit-")).map((p) => [p.name, p.version ?? null])).toEqual([["unit-a", "2"], ["unit-b", null]]);
  });
});
