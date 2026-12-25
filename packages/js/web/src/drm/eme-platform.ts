/**
 * EME bridge of @openplayer/web (WEB-2, §S6.3, §S6.5): the DrmPlatform the core's DrmManager probes through.
 *
 *  - probe: `navigator.requestMediaKeySystemAccess(keySystem, [config])` with one MediaKeySystemConfiguration per
 *    candidate: the content types of the playable variants (a baseline H.264 type when the content gives none, since
 *    EME rejects a configuration without capabilities), the candidate's robustness, `encryptionScheme` when the
 *    content names one (browsers that do not know the member ignore it), the init data types, the session type and
 *    persistentState. Without standard EME, Safari's legacy `WebKitMediaKeys.isTypeSupported` answers for
 *    com.apple.fps.1_0 (FairPlay) and org.w3.clearkey.
 *  - hdcpStatus: `MediaKeys.getStatusForPolicy({minHdcpVersion})` on MediaKeys created once per key-system string
 *    (Chromium 73+, Firefox 128+); null where the method is missing or throws.
 *
 * The platform is one object per window, so its probe cache (core, per platform object) lives as long as the page.
 */
import type { DrmPlatform, DrmProbeRequest, DrmProbeResult } from "@openplayer/core";

const BASELINE_VIDEO = 'video/mp4; codecs="avc1.42E01E"';

type Nav = Navigator & { requestMediaKeySystemAccess?: Navigator["requestMediaKeySystemAccess"] };
type LegacyKeys = { isTypeSupported(keySystem: string, type?: string): boolean };

/** The MediaKeySystemConfiguration of one probe. */
export function emeConfiguration(req: DrmProbeRequest): MediaKeySystemConfiguration {
  const cap = (contentType: string, robustness: string): MediaKeySystemMediaCapability => {
    const c: MediaKeySystemMediaCapability & { encryptionScheme?: string } = { contentType, robustness };
    if (req.encryptionScheme) c.encryptionScheme = req.encryptionScheme;
    return c;
  };
  const video = req.videoTypes.length || req.audioTypes.length ? req.videoTypes : [BASELINE_VIDEO];
  const cfg: MediaKeySystemConfiguration = {
    label: `openplayer:${req.keySystemString}`,
    videoCapabilities: video.map((t) => cap(t, req.videoRobustness)),
    audioCapabilities: req.audioTypes.map((t) => cap(t, req.audioRobustness)),
    distinctiveIdentifier: "optional",
    persistentState: req.persistentState,
    sessionTypes: [req.sessionType],
  };
  if (req.initDataTypes.length) cfg.initDataTypes = [...req.initDataTypes];
  return cfg;
}

export class EmePlatform implements DrmPlatform {
  readonly id = "web-eme";
  private readonly keys = new Map<string, Promise<MediaKeys | null>>();

  constructor(private readonly win: (Window & typeof globalThis) | undefined = typeof window !== "undefined" ? window : undefined) {}

  private nav(): Nav | undefined {
    return this.win?.navigator as Nav | undefined;
  }

  private legacy(): LegacyKeys | null {
    const k = (this.win as unknown as { WebKitMediaKeys?: LegacyKeys } | undefined)?.WebKitMediaKeys;
    return k && typeof k.isTypeSupported === "function" ? k : null;
  }

  async probe(req: DrmProbeRequest): Promise<DrmProbeResult> {
    const nav = this.nav();
    if (nav && typeof nav.requestMediaKeySystemAccess === "function") {
      try {
        const access = await nav.requestMediaKeySystemAccess(req.keySystemString, [emeConfiguration(req)]);
        return { supported: true, access };
      } catch (e) {
        return { supported: false, reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
      }
    }
    const legacy = this.legacy();
    if (legacy) {
      const type = req.videoTypes[0]?.split(";")[0] ?? "video/mp4";
      try {
        if (legacy.isTypeSupported(req.keySystemString, type)) return { supported: true, access: { legacy: true, keySystem: req.keySystemString } };
      } catch {
        // unsupported
      }
      return { supported: false, reason: "WebKitMediaKeys.isTypeSupported answered false" };
    }
    return { supported: false, reason: "EME is not available (no requestMediaKeySystemAccess)" };
  }

  private mediaKeys(keySystemString: string): Promise<MediaKeys | null> {
    let p = this.keys.get(keySystemString);
    if (!p) {
      p = (async () => {
        const r = await this.probe({ keySystemString, videoTypes: [], audioTypes: [], videoRobustness: "", audioRobustness: "", encryptionScheme: null, initDataTypes: [], sessionType: "temporary", persistentState: "optional" });
        const access = r.access as MediaKeySystemAccess | undefined;
        if (!r.supported || !access || typeof access.createMediaKeys !== "function") return null;
        return access.createMediaKeys();
      })().catch(() => null);
      this.keys.set(keySystemString, p);
    }
    return p;
  }

  async hdcpStatus(keySystemString: string, minHdcpVersion: string): Promise<string | null> {
    const mk = (await this.mediaKeys(keySystemString)) as (MediaKeys & { getStatusForPolicy?: (p: { minHdcpVersion: string }) => Promise<string> }) | null;
    if (!mk || typeof mk.getStatusForPolicy !== "function") return null;
    try {
      return await mk.getStatusForPolicy({ minHdcpVersion });
    } catch {
      return null;
    }
  }

  schemes(): readonly string[] | null {
    return null;
  }
}

let shared: EmePlatform | null = null;

/** The page's EME platform (one per window), or undefined outside a browser. */
export function webDrmPlatform(): EmePlatform | undefined {
  if (typeof window === "undefined") return undefined;
  shared ??= new EmePlatform(window);
  return shared;
}

/** Key systems for the capability report (§S2.1 isSupported): string → robustness levels the probe accepted. */
export async function probeKeySystems(platform: DrmPlatform, timeoutMs = 3000): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  const within = <T>(p: Promise<T>, d: T): Promise<T> => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(d), timeoutMs))]);
  const base = { videoTypes: [], audioTypes: [], audioRobustness: "", encryptionScheme: null, initDataTypes: [], sessionType: "temporary" as const, persistentState: "optional" as const };
  const tries: Array<[string, string[]]> = [
    ["org.w3.clearkey", [""]],
    ["com.widevine.alpha", ["HW_SECURE_ALL", "HW_SECURE_DECODE", "HW_SECURE_CRYPTO", "SW_SECURE_DECODE", "SW_SECURE_CRYPTO"]],
    ["com.microsoft.playready.recommendation.3000", [""]],
    ["com.microsoft.playready.recommendation", [""]],
    ["com.apple.fps", [""]],
  ];
  await Promise.all(
    tries.map(async ([ks, levels]) => {
      const ok: string[] = [];
      for (const level of levels) {
        const r = await within(platform.probe({ ...base, keySystemString: ks, videoRobustness: level }), { supported: false });
        if (r.supported) ok.push(level);
      }
      if (ok.length) out[ks] = ok;
    }),
  );
  return out;
}
