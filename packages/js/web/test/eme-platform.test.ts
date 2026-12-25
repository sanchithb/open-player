import { describe, expect, it } from "vitest";
import { EmePlatform, emeConfiguration, probeKeySystems } from "../src/drm/eme-platform.js";

const req = (over: Record<string, unknown> = {}) => ({
  keySystemString: "org.w3.clearkey", videoTypes: ['video/mp4; codecs="avc1.64001f"'], audioTypes: ['audio/mp4; codecs="mp4a.40.2"'],
  videoRobustness: "", audioRobustness: "", encryptionScheme: "cenc", initDataTypes: ["cenc"], sessionType: "temporary" as const,
  persistentState: "optional" as const, ...over,
});

function fakeWindow(supported: (ks: string, cfg: MediaKeySystemConfiguration) => boolean, policy?: (v: string) => string): Window & typeof globalThis {
  const calls: Array<[string, MediaKeySystemConfiguration[]]> = [];
  const nav = {
    requestMediaKeySystemAccess: async (ks: string, cfgs: MediaKeySystemConfiguration[]) => {
      calls.push([ks, cfgs]);
      if (!supported(ks, cfgs[0]!)) throw Object.assign(new Error("Unsupported keySystem or supportedConfigurations."), { name: "NotSupportedError" });
      return {
        keySystem: ks,
        getConfiguration: () => cfgs[0]!,
        createMediaKeys: async () => (policy ? { getStatusForPolicy: async (p: { minHdcpVersion: string }) => policy(p.minHdcpVersion) } : {}),
      };
    },
  };
  return { navigator: nav, calls } as unknown as Window & typeof globalThis;
}

describe("EME platform (WEB-2, §S6.3)", () => {
  it("builds one configuration per probe: types, robustness, scheme, session type", () => {
    const c = emeConfiguration(req({ videoRobustness: "SW_SECURE_DECODE", audioRobustness: "SW_SECURE_CRYPTO" }));
    expect(c.videoCapabilities).toEqual([{ contentType: 'video/mp4; codecs="avc1.64001f"', robustness: "SW_SECURE_DECODE", encryptionScheme: "cenc" }]);
    expect(c.audioCapabilities).toEqual([{ contentType: 'audio/mp4; codecs="mp4a.40.2"', robustness: "SW_SECURE_CRYPTO", encryptionScheme: "cenc" }]);
    expect(c).toMatchObject({ initDataTypes: ["cenc"], sessionTypes: ["temporary"], persistentState: "optional", distinctiveIdentifier: "optional" });
    const bare = emeConfiguration(req({ videoTypes: [], audioTypes: [], encryptionScheme: null, initDataTypes: [] }));
    expect(bare.videoCapabilities).toEqual([{ contentType: 'video/mp4; codecs="avc1.42E01E"', robustness: "" }]);
    expect(bare.initDataTypes).toBeUndefined();
  });

  it("probes through requestMediaKeySystemAccess; rejections are unsupported with the reason", async () => {
    const win = fakeWindow((ks) => ks === "org.w3.clearkey");
    const p = new EmePlatform(win);
    expect(await p.probe(req())).toMatchObject({ supported: true });
    expect(await p.probe(req({ keySystemString: "com.widevine.alpha" }))).toEqual({ supported: false, reason: "NotSupportedError: Unsupported keySystem or supportedConfigurations." });
  });

  it("answers HDCP through getStatusForPolicy, null without it", async () => {
    const p = new EmePlatform(fakeWindow(() => true, (v) => (Number(v) <= 1.4 ? "usable" : "output-restricted")));
    expect(await p.hdcpStatus("org.w3.clearkey", "1.4")).toBe("usable");
    expect(await p.hdcpStatus("org.w3.clearkey", "2.2")).toBe("output-restricted");
    const none = new EmePlatform(fakeWindow(() => true));
    expect(await none.hdcpStatus("org.w3.clearkey", "1.0")).toBeNull();
  });

  it("uses legacy WebKitMediaKeys where standard EME is missing", async () => {
    const win = { navigator: {}, WebKitMediaKeys: { isTypeSupported: (ks: string) => ks === "com.apple.fps.1_0" } } as unknown as Window & typeof globalThis;
    const p = new EmePlatform(win);
    expect(await p.probe(req({ keySystemString: "com.apple.fps.1_0" }))).toMatchObject({ supported: true, access: { legacy: true } });
    expect((await p.probe(req())).supported).toBe(false);
  });

  it("reports key systems with the robustness levels accepted", async () => {
    const p = new EmePlatform(fakeWindow((ks, cfg) => ks === "org.w3.clearkey" || (ks === "com.widevine.alpha" && (cfg.videoCapabilities?.[0]?.robustness ?? "").startsWith("SW"))));
    expect(await probeKeySystems(p)).toEqual({ "org.w3.clearkey": [""], "com.widevine.alpha": ["SW_SECURE_DECODE", "SW_SECURE_CRYPTO"] });
  });
});
