/**
 * Browser PlatformServices (§7 module 3, WEB-1): fetch + AbortController, IndexedDB storage with an in-memory
 * fallback, WebCrypto, performance.now() and timers, navigator-based device facts with the §S1 browser key, the
 * capability probe, console logging and the video host.
 *
 * The device ID (§S16.4, P1 form) is a random UUID stored under "openplayer.deviceId"; without persistent
 * storage it lives for the page. Identity sources and salts (identity.*) are P7 (WEB-7). WEB-3 adds the command-channel
 * streams (WebSocket, streaming fetch), AES-GCM secure storage (§S16.5) and the overlay host.
 */
import {
  RealClock, uuidv4, type Clock, type DeviceInfo, type DeviceService, type DisplayService, type HttpService, type LogRecord, type LogSink,
  type NetworkStreams, type OverlayRenderer, type PlatformServices, type StorageService,
} from "@openplayer/core";
import { webDrmPlatform } from "../drm/eme-platform.js";
import { createCapabilityProbe } from "./capabilities.js";
import { createWebCrypto } from "./crypto.js";
import { deviceClassFor, parseUserAgent } from "./device.js";
import { createFetchHttp } from "./http.js";
import { WebStorage } from "./storage.js";
import { SecureStorage } from "./secure-storage.js";
import { createWebStreams } from "./streams.js";

export const DEVICE_ID_KEY = "openplayer.deviceId";

/** Monotonic clock from performance.now(), wall clock from Date.now(), timers from setTimeout. */
export function createWebClock(): Clock {
  const perf = typeof performance !== "undefined" ? performance : { now: () => Date.now() };
  return new RealClock(() => perf.now(), () => Date.now(), (fn, ms) => setTimeout(fn, ms), (h) => clearTimeout(h as ReturnType<typeof setTimeout>));
}

type Nav = Navigator & { deviceMemory?: number; userAgentData?: { mobile?: boolean }; connection?: { type?: string; effectiveType?: string; saveData?: boolean } };

/** Device facts from navigator, screen and Intl (see platform/device.ts for the rules). */
export function browserDeviceInfo(nav: Nav | undefined = typeof navigator !== "undefined" ? (navigator as Nav) : undefined, scr: Screen | undefined = typeof screen !== "undefined" ? screen : undefined, dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1): DeviceInfo {
  const ua = nav?.userAgent ?? "";
  const facts = parseUserAgent(ua, { maxTouchPoints: nav?.maxTouchPoints ?? 0, ...(typeof nav?.userAgentData?.mobile === "boolean" ? { mobile: nav.userAgentData.mobile } : {}) });
  let timezone = "UTC";
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    timezone = "UTC";
  }
  const info: DeviceInfo = {
    platform: "web",
    family: "web",
    formFactor: facts.formFactor,
    deviceClass: deviceClassFor(facts.formFactor, nav?.deviceMemory, nav?.hardwareConcurrency),
    os: facts.os,
    locale: nav?.language || "en-US",
    timezone,
    screenWidth: scr?.width ?? 1920,
    screenHeight: scr?.height ?? 1080,
    devicePixelRatio: dpr,
    runtime: ua,
  };
  if (facts.browser) info.browser = facts.browser;
  if (facts.browserVersion) info.browserVersion = facts.browserVersion;
  if (facts.osVersion) info.osVersion = facts.osVersion;
  if (facts.model) info.model = facts.model;
  if (facts.manufacturer) info.manufacturer = facts.manufacturer;
  return info;
}

export function createWebDevice(storage: StorageService, randomBytes: (n: number) => Uint8Array, info: DeviceInfo = browserDeviceInfo()): DeviceService {
  let id: Promise<string> | null = null;
  return {
    info: () => info,
    deviceId: () =>
      (id ??= (async () => {
        try {
          const stored = await storage.get(DEVICE_ID_KEY);
          if (stored) return stored;
        } catch {
          // storage unavailable: a page-lifetime ID
        }
        const fresh = uuidv4(randomBytes);
        await storage.set(DEVICE_ID_KEY, fresh).catch(() => undefined);
        return fresh;
      })()),
    connection: () => {
      const c = typeof navigator !== "undefined" ? (navigator as Nav).connection : undefined;
      if (!c) return null;
      const out: { type?: string; effectiveType?: string; saveData?: boolean } = {};
      if (c.type) out.type = c.type;
      if (c.effectiveType) out.effectiveType = c.effectiveType;
      if (typeof c.saveData === "boolean") out.saveData = c.saveData;
      return out;
    },
    online: () => (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean" ? navigator.onLine : null),
  };
}

/** Browser console sink (logging.console, §S11). */
export const consoleSink: LogSink = {
  write(r: LogRecord) {
    if (typeof console === "undefined") return;
    const line = `[OpenPlayer] ${r.level} ${r.cat}: ${r.msg}`;
    const data = Object.keys(r.data).length ? r.data : undefined;
    const fn = r.level === "fatal" || r.level === "error" ? console.error : r.level === "warn" ? console.warn : r.level === "info" ? console.info : console.debug;
    if (data) fn(line, data);
    else fn(line);
  },
};

export interface WebServicesOptions {
  display?: DisplayService;
  clock?: Clock;
  http?: HttpService;
  storage?: StorageService;
  device?: DeviceInfo;
  log?: LogSink;
  /** DRM platform (§S6.3); default: the page's EME platform. null: none. */
  drm?: PlatformServices["drm"] | null;
  /** Command-channel streams (§S12.1); default: WebSocket and streaming fetch. null: none (poll only). */
  streams?: NetworkStreams | null;
  /** Encrypted storage (§S16.5); default: AES-GCM over `storage`. null: none. */
  secureStorage?: StorageService | null;
  /** The overlay host (§S7.6, overlay/dom-host.ts); absent: overlays are scheduled but not drawn. */
  overlayHost?: OverlayRenderer;
}

export function createWebServices(o: WebServicesOptions = {}): PlatformServices {
  const crypto = createWebCrypto();
  const storage = o.storage ?? new WebStorage();
  const drm = o.drm === null ? undefined : (o.drm ?? webDrmPlatform());
  const streams = o.streams === null ? undefined : (o.streams ?? createWebStreams());
  const secureStorage = o.secureStorage === null ? undefined : (o.secureStorage ?? new SecureStorage(storage));
  const services: PlatformServices = {
    http: o.http ?? createFetchHttp(),
    storage,
    crypto,
    clock: o.clock ?? createWebClock(),
    device: createWebDevice(storage, (n) => crypto.randomBytes(n), o.device ?? browserDeviceInfo()),
    capabilities: createCapabilityProbe(),
    log: o.log ?? consoleSink,
    ...(o.display ? { display: o.display } : {}),
    ...(drm ? { drm } : {}),
    ...(streams ? { streams } : {}),
    ...(secureStorage ? { secureStorage } : {}),
    ...(o.overlayHost ? { overlayHost: o.overlayHost } : {}),
  };
  return services;
}
