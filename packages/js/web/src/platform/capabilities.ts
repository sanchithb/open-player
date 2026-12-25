/**
 * Capability probe (§8 F1 step 2, §S2.1 isSupported): MediaSource / ManagedMediaSource type support,
 * MediaCapabilities.decodingInfo, native HLS, EME presence, HDR display and codecs, fullscreen and PiP.
 * Key systems (§S6.3, WEB-2): the EME platform's probe per key-system string and robustness level (3 s per probe).
 */
import { emptyCapabilityReport, type CapabilityProbe, type CapabilityReport } from "@openplayer/core";
import { probeKeySystems, webDrmPlatform } from "../drm/eme-platform.js";

/** MIME types probed for the report (RFC 6381 codecs). */
export const PROBED_TYPES: readonly string[] = [
  'video/mp4; codecs="avc1.42E01E"',
  'video/mp4; codecs="avc1.640028"',
  'video/mp4; codecs="hvc1.1.6.L120.90"',
  'video/mp4; codecs="hvc1.2.4.L153.B0"',
  'video/mp4; codecs="av01.0.08M.08"',
  'video/mp4; codecs="av01.0.09M.10.0.110.09.16.09.0"',
  'video/mp4; codecs="vp09.00.40.08"',
  'video/mp4; codecs="vp09.02.40.10.01.09.16.09.01"',
  'video/webm; codecs="vp9"',
  'video/mp4; codecs="dvh1.05.06"',
  'audio/mp4; codecs="mp4a.40.2"',
  'audio/mp4; codecs="mp4a.40.5"',
  'audio/mp4; codecs="ac-3"',
  'audio/mp4; codecs="ec-3"',
  'audio/mp4; codecs="opus"',
  'audio/webm; codecs="opus"',
  'audio/mp4; codecs="flac"',
];

type MseCtor = { isTypeSupported(type: string): boolean };

function mseCtor(w: Record<string, unknown>): MseCtor | null {
  const c = (w.ManagedMediaSource ?? w.MediaSource ?? w.WebKitMediaSource) as MseCtor | undefined;
  return c && typeof c.isTypeSupported === "function" ? c : null;
}

export function createCapabilityProbe(win: (Window & typeof globalThis) | undefined = typeof window !== "undefined" ? window : undefined): CapabilityProbe {
  let cached: Promise<CapabilityReport> | null = null;
  const w = (win ?? {}) as unknown as Record<string, unknown>;
  const supportsType = (mime: string): boolean => {
    try {
      return mseCtor(w)?.isTypeSupported(mime) ?? false;
    } catch {
      return false;
    }
  };
  const probe = async (): Promise<CapabilityReport> => {
    if (!win || typeof win.document === "undefined") return emptyCapabilityReport();
    const r = emptyCapabilityReport();
    r.managedMediaSource = typeof w.ManagedMediaSource === "function";
    r.mse = mseCtor(w) !== null;
    r.eme = typeof win.navigator?.requestMediaKeySystemAccess === "function";
    const drm = webDrmPlatform();
    if (drm && (r.eme || typeof (w as { WebKitMediaKeys?: unknown }).WebKitMediaKeys === "function")) r.keySystems = await probeKeySystems(drm);
    let video: HTMLVideoElement | null = null;
    try {
      video = win.document.createElement("video");
      r.nativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";
    } catch {
      r.nativeHls = false;
    }
    for (const t of PROBED_TYPES) r.codecs[t] = supportsType(t) || (!!video && !r.mse && video.canPlayType(t) === "probably");
    const hdrDisplay = typeof win.matchMedia === "function" && win.matchMedia("(dynamic-range: high)").matches;
    const tenBit = r.codecs['video/mp4; codecs="hvc1.2.4.L153.B0"'] || r.codecs['video/mp4; codecs="vp09.02.40.10.01.09.16.09.01"'] || r.codecs['video/mp4; codecs="av01.0.09M.10.0.110.09.16.09.0"'];
    r.hdr = { pq: hdrDisplay && !!tenBit, hlg: hdrDisplay && !!tenBit, dolbyVision: hdrDisplay && !!r.codecs['video/mp4; codecs="dvh1.05.06"'] };
    const doc = win.document as Document & { webkitFullscreenEnabled?: boolean };
    r.fullscreen = !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled || (video && "webkitEnterFullscreen" in video));
    r.pictureInPicture = !!((doc as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled || (video && "webkitSetPresentationMode" in video));
    return r;
  };
  const out: CapabilityProbe = {
    probe: () => (cached ??= probe()),
    supportsType,
  };
  const mc = win?.navigator?.mediaCapabilities;
  if (mc && typeof mc.decodingInfo === "function") {
    out.decodingInfo = async (cfg) => {
      const video: VideoConfiguration = { contentType: cfg.contentType, width: cfg.width ?? 1920, height: cfg.height ?? 1080, bitrate: cfg.bitrate ?? 5_000_000, framerate: cfg.framerate ?? 30 };
      const info = await mc.decodingInfo({ type: cfg.type ?? "media-source", video });
      return { supported: info.supported, smooth: info.smooth, powerEfficient: info.powerEfficient };
    };
  }
  return out;
}
