import { describe, expect, it } from "vitest";
import { drmPlan } from "@openplayer/core";
import { CERTIFICATE_PLACEHOLDER, EXCLUDED_KEY_SYSTEM, LICENSE_PLACEHOLDER, contentLicenseUrl, messageKind, routeOf, routeRequest, shakaDrmConfig } from "../src/drm.js";
import { retryPolicyPlugin, type SchemePluginLike } from "../src/retry.js";

const chain = ["mid", "web-chrome", "chrome", "web", "desktop", "default"];

describe("Shaka DRM configuration from the §S6.3 plan", () => {
  it("preferred candidates, robustness lists, placeholders and the exclusion of non-configured systems", () => {
    const plan = drmPlan({
      preferred: { default: ["widevine", "clearkey"] },
      keySystems: {
        clearkey: { licenseUrl: "https://lic.example.com/ck" },
        widevine: { certificateUrl: "https://lic.example.com/cert", robustness: { video: ["HW_SECURE_ALL", "SW_SECURE_DECODE"], audio: ["SW_SECURE_CRYPTO"] } },
      },
      keySystemsMapping: { "com.example.alias": "org.w3.clearkey" },
    }, chain);
    const c = shakaDrmConfig(plan);
    expect(c.preferredKeySystems).toEqual(["com.widevine.alpha", "org.w3.clearkey"]);
    expect(c.servers).toEqual({ "org.w3.clearkey": `${LICENSE_PLACEHOLDER}clearkey` });
    expect((c.advanced as Record<string, unknown>)["com.widevine.alpha"]).toEqual({
      videoRobustness: ["HW_SECURE_ALL", "SW_SECURE_DECODE"], audioRobustness: ["SW_SECURE_CRYPTO"], sessionType: "temporary", persistentStateRequired: false,
      distinctiveIdentifierRequired: false, serverCertificateUri: `${CERTIFICATE_PLACEHOLDER}widevine`,
    });
    const mapping = c.keySystemsMapping as Record<string, string>;
    expect(mapping["com.microsoft.playready"]).toBe(EXCLUDED_KEY_SYSTEM);
    expect(mapping["com.apple.fps"]).toBe(EXCLUDED_KEY_SYSTEM);
    expect(mapping["org.w3.clearkey"]).toBeUndefined();
    expect(mapping["com.example.alias"]).toBe("org.w3.clearkey");
    expect(c.retryParameters).toMatchObject({ maxAttempts: 1, timeout: 0 });
    expect(c.defaultVideoRobustnessForWidevine).toBe("");
  });

  it("PlayReady: Shaka's string is mapped to the strongest configured level", () => {
    const c = shakaDrmConfig(drmPlan({ keySystems: { playready: { licenseUrl: "https://pr", robustness: ["2000"] } } }, chain));
    expect((c.keySystemsMapping as Record<string, string>)["com.microsoft.playready"]).toBe("com.microsoft.playready.recommendation");
    expect(c.servers).toEqual({ "com.microsoft.playready.recommendation": `${LICENSE_PLACEHOLDER}playready` });
  });

  it("helpers: content URLs, message kinds", () => {
    expect(contentLicenseUrl(`${LICENSE_PLACEHOLDER}clearkey`)).toBeUndefined();
    expect(contentLicenseUrl("https://media/license")).toBe("https://media/license");
    expect(messageKind("license-renewal")).toBe("renewal");
    expect(messageKind("license-release")).toBe("release");
    expect(messageKind("individualization-request")).toBe("individualization");
    expect(messageKind(null)).toBe("license");
  });
});

class Op {
  constructor(public promise: Promise<unknown>, public onAbort: () => unknown) {}
  abort(): unknown {
    return this.onAbort();
  }
}

describe("routes through the scheme plugin", () => {
  it("answers a routed request object from its route (status 200), others from the network", async () => {
    const network: string[] = [];
    const inner: SchemePluginLike = (uri) => {
      network.push(uri);
      return new Op(Promise.resolve({ uri, status: 200 }), () => undefined);
    };
    const plugin = retryPolicyPlugin(inner, Op as never, () => new Error("ABORTED"));
    const routed = { uris: ["https://openplayer.invalid/license/clearkey"] };
    routeRequest(routed, async (uri, type) => new TextEncoder().encode(`${uri}|${type}`));
    expect(routeOf(routed)).toBeTypeOf("function");
    const r = (await plugin("https://openplayer.invalid/license/clearkey", routed, 2, null, null, {}).promise) as { status: number; data: Uint8Array; originalRequest: unknown };
    expect(r.status).toBe(200);
    expect(new TextDecoder().decode(r.data)).toBe("https://openplayer.invalid/license/clearkey|2");
    expect(r.originalRequest).toBe(routed);
    await plugin("https://media/seg.m4s", {}, 1, null, null, {}).promise;
    expect(network).toEqual(["https://media/seg.m4s"]);
  });

  it("propagates the route's rejection and rejects with the aborted error on abort", async () => {
    const plugin = retryPolicyPlugin((() => new Op(Promise.resolve(), () => undefined)) as SchemePluginLike, Op as never, () => new Error("ABORTED"));
    const failing = {};
    routeRequest(failing, async () => Promise.reject(new Error("4004")));
    await expect(plugin("u", failing, 2, null, null, {}).promise).rejects.toThrow("4004");
    const slow = {};
    routeRequest(slow, () => new Promise(() => undefined));
    const op = plugin("u", slow, 2, null, null, {});
    op.abort();
    await expect(op.promise).rejects.toThrow("ABORTED");
  });
});

// ---------------------------------------------------------------- the engine with a scripted Shaka

import { PlatformErrorMapper, VirtualClock, type DrmBridge, type EngineEvent, type EngineLoadRequest, type EngineServices, type PlatformServices } from "@openplayer/core";
import { ShakaEngine } from "../src/shaka-engine.js";
import { SHAKA_MAPPING_TABLE } from "../src/error-map.js";

class FakeNE {
  reqFilters: Array<(type: number, r: unknown, c?: unknown) => unknown> = [];
  registerRequestFilter(f: (type: number, r: unknown) => unknown): void {
    this.reqFilters.push(f);
  }
  unregisterRequestFilter(): void {}
  registerResponseFilter(): void {}
  unregisterResponseFilter(): void {}
}

class FakePlayer extends EventTarget {
  static version = "v5.3.10";
  static isBrowserSupported(): boolean {
    return true;
  }
  static last: FakePlayer | null = null;
  ne = new FakeNE();
  configs: Array<Record<string, unknown>> = [];
  keyStatuses: Record<string, string> = {};
  info: Record<string, unknown> | null = null;
  constructor() {
    super();
    FakePlayer.last = this;
  }
  async attach(): Promise<void> {}
  getNetworkingEngine(): FakeNE {
    return this.ne;
  }
  resetConfiguration(): void {
    this.configs = [];
  }
  configure(c: Record<string, unknown>): void {
    this.configs.push(c);
  }
  async load(): Promise<void> {}
  drmInfo(): Record<string, unknown> | null {
    return this.info;
  }
  getKeyStatuses(): Record<string, string> {
    return this.keyStatuses;
  }
  encrypted = true;
  getManifest(): { variants: Array<{ video: { encrypted: boolean } }> } {
    return { variants: [{ video: { encrypted: this.encrypted } }] };
  }
  isLive(): boolean {
    return false;
  }
  seekRange(): { start: number; end: number } {
    return { start: 0, end: 30 };
  }
  getStats(): Record<string, number> {
    return { manifestTimeSeconds: NaN };
  }
  getVariantTracks(): never[] {
    return [];
  }
  getAudioTracks(): never[] {
    return [];
  }
  getTextTracks(): never[] {
    return [];
  }
  getLoadMode(): number {
    return 2;
  }
  getPresentationStartTimeAsDate(): null {
    return null;
  }
  async unload(): Promise<void> {}
  async destroy(): Promise<void> {}
}

class ShakaError {
  data: unknown[];
  constructor(public severity: number, public category: number, public code: number, ...data: unknown[]) {
    this.data = data;
  }
}

const ns = {
  Player: FakePlayer,
  polyfill: { installAll: () => undefined },
  net: { NetworkingEngine: { registerScheme: () => undefined, PluginPriority: { APPLICATION: 3 } }, HttpFetchPlugin: { isSupported: () => true, parse: () => new Op(Promise.resolve(), () => undefined) } },
  util: { AbortableOperation: Op, Error: ShakaError },
};

class FakeVideoEl extends EventTarget {
  currentTime = 0;
  duration = 30;
  muted = false;
  volume = 1;
  playbackRate = 1;
  paused = true;
  ended = false;
  videoWidth = 0;
  videoHeight = 0;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  canPlayType(): string {
    return "maybe";
  }
}

const engineServices = (): EngineServices => ({
  platform: { device: { online: () => true } } as unknown as PlatformServices,
  clock: new VirtualClock(0),
  log: () => undefined,
  mapError: (input, table) => {
    const m = PlatformErrorMapper.fromDocument({ sources: table?.sources ?? [], common: [], rows: table?.rows ?? [] });
    const r = m.resolve(input);
    return r.via === "unknown-source" ? null : { code: r.code, severity: "fatal", via: r.via, rule: r.rule?.id ?? null };
  },
  config: () => ({}),
});

const loadReq = (): EngineLoadRequest => ({
  generation: 1, url: "https://m/a.mpd", format: "dash", startPosition: null, source: {}, headers: {},
  preferences: { audioLanguages: [], textLanguages: [], textTrackDefault: "off" }, abr: {}, abrAlgorithm: "dynamic", startBitrateKbps: "auto",
  buffer: {}, retry: {}, lowLatency: {}, drm: null, textTracks: [], muted: true, volume: 1, playbackRate: 1,
});

describe("ShakaEngine DRM (scripted Shaka)", () => {
  async function setup(bridgeOver: Partial<DrmBridge> = {}) {
    const calls: string[] = [];
    const messages: unknown[] = [];
    const bridge: DrmBridge = {
      selectKeySystem: async () => null,
      getServerCertificate: async (ks) => (calls.push(`cert:${ks}`), new Uint8Array([9])),
      exchange: async (m) => (messages.push(m), new Uint8Array([1, 2, 3])),
      onKeyStatuses: () => undefined,
      plan: () => drmPlan({ preferred: { default: ["clearkey"] }, keySystems: { clearkey: { licenseUrl: "https://lic/ck", certificateUrl: "https://lic/cert" } } }, chain),
      confirmKeySystem: async (sel) => (calls.push(`confirm:${sel.cdmId}`), { ...sel, keySystem: "clearkey" }),
      fetchKey: async (r) => (calls.push(`key:${r.url}`), new Uint8Array(16)),
      ...bridgeOver,
    };
    const e = new ShakaEngine({ shaka: ns as never });
    const events: EngineEvent[] = [];
    e.on((x) => events.push(x));
    e.setDrmBridge(bridge);
    await e.attach(new FakeVideoEl(), engineServices());
    const p = FakePlayer.last!;
    return { e, p, bridge, calls, messages, events };
  }

  it("configures Shaka's drm section from the plan at load", async () => {
    const { e, p } = await setup();
    await e.load(loadReq());
    const cfg = p.configs[0]!;
    expect(cfg.drm).toMatchObject({ preferredKeySystems: ["org.w3.clearkey"], servers: { "org.w3.clearkey": `${LICENSE_PLACEHOLDER}clearkey` } });
  });

  it("confirms the key system Shaka set up after load only for encrypted content", async () => {
    const clear = await setup();
    FakePlayer.last!.info = { keySystem: "org.w3.clearkey" };
    FakePlayer.last!.encrypted = false;
    await clear.e.load(loadReq());
    expect(clear.calls).toEqual([]);
    const enc = await setup();
    FakePlayer.last!.info = { keySystem: "org.w3.clearkey" };
    await enc.e.load(loadReq());
    expect(enc.calls).toEqual(["confirm:org.w3.clearkey"]);
  });

  it("routes LICENSE, SERVER_CERTIFICATE and KEY requests through the bridge; the selection is confirmed first", async () => {
    const { e, p, calls, messages } = await setup();
    p.info = null;
    await e.load(loadReq());
    const filter = p.ne.reqFilters[0]!;
    const lic = { uris: [`${LICENSE_PLACEHOLDER}clearkey`], method: "POST", headers: {}, body: new TextEncoder().encode('{"kids":["a"]}').buffer, licenseRequestType: "license-request", sessionId: "s1", drmInfo: { keySystem: "org.w3.clearkey", licenseServerUri: `${LICENSE_PLACEHOLDER}clearkey`, videoRobustness: "", audioRobustness: "", keyIds: new Set(["00ff"]) } };
    await filter(2, lic);
    const route = routeOf(lic)!;
    expect(new Uint8Array(await route(lic.uris[0]!, 2))).toEqual(new Uint8Array([1, 2, 3]));
    expect(calls).toEqual(["confirm:org.w3.clearkey"]);
    expect(messages[0]).toMatchObject({ kind: "license", keySystem: "clearkey", sessionId: "s1", kids: ["00ff"] });
    expect((messages[0] as { url?: string }).url).toBeUndefined();
    const cert = { uris: [`${CERTIFICATE_PLACEHOLDER}clearkey`], method: "GET", headers: {} };
    await filter(5, cert);
    expect(new Uint8Array(await routeOf(cert)!(cert.uris[0]!, 5))).toEqual(new Uint8Array([9]));
    const key = { uris: ["https://m/keys/k.key"], method: "GET", headers: {} };
    await filter(6, key);
    await routeOf(key)!(key.uris[0]!, 6);
    expect(calls).toEqual(["confirm:org.w3.clearkey", "cert:clearkey", "key:https://m/keys/k.key"]);
    const seg = { uris: ["https://m/seg.m4s"], method: "GET", headers: {} };
    await filter(1, seg);
    expect(routeOf(seg)).toBeUndefined();
  });

  it("a failed route rejects with a CRITICAL Shaka error and Shaka's error reports the pipeline's code", async () => {
    const failure = Object.assign(new Error("license server answered 403"), { code: 4004, httpStatus: 403 });
    const { e, p, events } = await setup({ exchange: async () => Promise.reject(failure) });
    await e.load(loadReq());
    const lic = { uris: ["https://media/license"], method: "POST", headers: {}, body: null, drmInfo: { keySystem: "org.w3.clearkey", licenseServerUri: "https://media/license" } };
    await p.ne.reqFilters[0]!(2, lic);
    const err = await routeOf(lic)!("https://media/license", 2).catch((x: unknown) => x);
    expect(err).toMatchObject({ severity: 2, code: 1001 });
    p.dispatchEvent(Object.assign(new Event("error"), { detail: new ShakaError(2, 6, 6007, err) }));
    const ev = events.find((x) => x.type === "error") as { code: number; httpStatus?: number; platformCode?: string };
    expect(ev).toMatchObject({ code: 4004, httpStatus: 403, platformCode: "shaka:6007" });
    void SHAKA_MAPPING_TABLE;
  });

  it("reports key statuses as drm events", async () => {
    const { e, p, events } = await setup();
    await e.load(loadReq());
    p.keyStatuses = { "6F70656E706C617965722D6B69643031": "usable" };
    p.dispatchEvent(new Event("keystatuschanged"));
    expect(events.filter((x) => x.type === "drm")).toEqual([{ type: "drm", kind: "keystatus", kid: "6f70656e706c617965722d6b69643031", status: "usable", generation: 1 }]);
  });
});
