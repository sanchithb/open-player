/**
 * What this browser can play, as harness capabilities (conformance/README.md "Capability names"):
 *
 *   realMedia                 real engines play the reference streams of the local media server (§S19.3)
 *   format:<f>                the default engine choice (playback.engine "auto") plays delivery format f
 *                             (dash, hls, progressive) of the G1 reference streams: H.264 High/Main/Baseline + AAC-LC
 *   engineFormat:<e>.<f>      engine e plays format f when playback.engine (or Source.engine) names it
 *   <§S5 flags>               the engine flags of the default engine (Shaka)
 *   keySystem:clearkey        EME offers org.w3.clearkey for H.264/AAC in MP4 (requestMediaKeySystemAccess)
 *   encryptionScheme:clearkey.cbcs  the same, for cbcs content, confirmed by getConfiguration()
 *   keySystem:hls-aes-128     HLS AES-128 plays: Shaka over MSE with WebCrypto (crypto.subtle), or native HLS
 *
 * Detection uses the same probes the engines use: MediaSource / ManagedMediaSource isTypeSupported() for Shaka,
 * HTMLMediaElement.canPlayType() for the native engine.
 */
import { capabilityNames, type Plugin } from "@openplayer/core";

const AVC = ["avc1.64001f", "avc1.4d401f", "avc1.42c01e"];
const AAC = "mp4a.40.2";

export interface MediaSupport {
  mse: boolean;
  managedMediaSource: boolean;
  mseAvcAac: boolean;
  nativeHls: boolean;
  nativeMp4: boolean;
}

export function probeMedia(doc: Document = document): MediaSupport {
  const w = globalThis as unknown as Record<string, { isTypeSupported?: (t: string) => boolean } | undefined>;
  const mms = w.ManagedMediaSource;
  const ms = w.MediaSource ?? w.WebKitMediaSource;
  const msImpl = ms ?? mms;
  const mseType = (t: string): boolean => {
    try {
      return !!msImpl && typeof msImpl.isTypeSupported === "function" && msImpl.isTypeSupported(t);
    } catch {
      return false;
    }
  };
  let video: HTMLVideoElement | null = null;
  try {
    video = doc.createElement("video");
  } catch {
    video = null;
  }
  const can = (t: string): boolean => {
    try {
      return !!video && video.canPlayType(t) !== "";
    } catch {
      return false;
    }
  };
  return {
    mse: typeof ms === "function",
    managedMediaSource: typeof mms === "function",
    mseAvcAac: AVC.every((c) => mseType(`video/mp4; codecs="${c}"`)) && mseType(`audio/mp4; codecs="${AAC}"`),
    nativeHls: can("application/vnd.apple.mpegurl") || can("application/x-mpegurl"),
    nativeMp4: can(`video/mp4; codecs="${AVC[0]}, ${AAC}"`),
  };
}

/** Capabilities for agent.hello from the probe and the registered engines (default engine first). */
export function mediaCapabilities(s: MediaSupport, plugins: Plugin[]): string[] {
  const engines = plugins.flatMap((p) => [...(p.engines ?? [])]);
  const ids = engines.map((f) => f.id);
  const out: string[] = [];
  const shaka = ids.includes("shaka") && s.mseAvcAac;
  const nativeHls = ids.includes("native") && s.nativeHls;
  const nativeMp4 = ids.includes("native") && s.nativeMp4;
  if (shaka || nativeHls || nativeMp4) out.push("realMedia");
  if (shaka) out.push("format:dash");
  if (shaka || nativeHls) out.push("format:hls");
  if (nativeMp4 || (ids.includes("shaka") && s.nativeMp4)) out.push("format:progressive");
  if (shaka) out.push("engineFormat:shaka.dash", "engineFormat:shaka.hls");
  if (ids.includes("shaka") && s.nativeMp4) out.push("engineFormat:shaka.progressive");
  if (nativeHls) out.push("engineFormat:native.hls");
  if (nativeMp4) out.push("engineFormat:native.progressive");
  const first = engines[0];
  if (first) out.push(...capabilityNames(first.capabilities));
  return out;
}

/** Key-system capabilities (WEB-2): measured with requestMediaKeySystemAccess (3 s at most) and WebCrypto. */
export async function keySystemCapabilities(s: MediaSupport, plugins: Plugin[], timeoutMs = 3000): Promise<string[]> {
  const out: string[] = [];
  const ids = plugins.flatMap((p) => [...(p.engines ?? [])]).map((f) => f.id);
  const nav = navigator as Navigator & { requestMediaKeySystemAccess?: Navigator["requestMediaKeySystemAccess"] };
  if (typeof nav.requestMediaKeySystemAccess === "function") {
    const probe = nav.requestMediaKeySystemAccess("org.w3.clearkey", [{ initDataTypes: ["cenc"], videoCapabilities: [{ contentType: `video/mp4; codecs="${AVC[2]}"` }], audioCapabilities: [{ contentType: `audio/mp4; codecs="${AAC}"` }] }]).then(() => true, () => false);
    const ok = await Promise.race([probe, new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs))]);
    if (ok) {
      out.push("keySystem:clearkey");
      // The reference streams also exist in cbcs (§S6.2). Browsers that ignore encryptionScheme grant the request
      // anyway, so the scheme counts only when getConfiguration() confirms it on every capability.
      const cbcs = nav
        .requestMediaKeySystemAccess("org.w3.clearkey", [{ initDataTypes: ["cenc"], videoCapabilities: [{ contentType: `video/mp4; codecs="${AVC[2]}"`, encryptionScheme: "cbcs" }], audioCapabilities: [{ contentType: `audio/mp4; codecs="${AAC}"`, encryptionScheme: "cbcs" }] }])
        .then(
          (access) => {
            const c = access.getConfiguration();
            const caps = [...(c.videoCapabilities ?? []), ...(c.audioCapabilities ?? [])] as Array<{ encryptionScheme?: string | null }>;
            return caps.length > 0 && caps.every((x) => x.encryptionScheme === "cbcs");
          },
          () => false,
        );
      if (await Promise.race([cbcs, new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs))])) out.push("encryptionScheme:clearkey.cbcs");
    }
  }
  const subtle = typeof crypto !== "undefined" && typeof crypto.subtle?.decrypt === "function";
  if ((ids.includes("shaka") && s.mseAvcAac && subtle) || (ids.includes("native") && s.nativeHls)) out.push("keySystem:hls-aes-128");
  return out;
}
