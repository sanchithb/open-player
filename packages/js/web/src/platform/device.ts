/**
 * Device facts in browsers (§S1 key chain, §S4.5 device.*): browser key, OS, form factor, device class.
 *
 * Rules made exact here (proposed spec text in the WEB-1 report):
 *  - Browser key, first match wins on the user-agent string: samsung-internet (SamsungBrowser/), opera (OPR/,
 *    Opera/), edge (Edg/, EdgA/, EdgiOS/), firefox (Firefox/, FxiOS/), chrome (Chrome/, CriOS/; Chromium-based
 *    browsers without their own key count as chrome), safari (Version/… Safari/ without Chrome/Chromium/Android).
 *    iOS browsers keep the key their UA names (CriOS → chrome) although they run WebKit.
 *  - OS: Windows, macOS (Mac OS X), iPadOS (iPad, or Macintosh with more than one touch point), iOS (iPhone,
 *    iPod), Android, ChromeOS (CrOS), Linux; versions from the UA with "_" read as ".".
 *  - Form factor: tv when the UA names a TV runtime (SMART-TV, SmartTV, Tizen, Web0S/webOS, HbbTV, BRAVIA, AFT,
 *    CrKey, GoogleTV, Android TV, NetCast, VIDAA, Roku, PlayStation, Xbox); mobile for phones and tablets
 *    (Mobi, Android, iPhone, iPad, iPod, iPadOS detection, UA-CH mobile); desktop otherwise.
 *  - Device class from navigator.deviceMemory (GB) and hardwareConcurrency: tv → mid when memory ≥ 4 and cores ≥ 4,
 *    else low; mobile → low when memory ≤ 2 or cores ≤ 2, high when memory ≥ 6 and cores ≥ 8, else mid; desktop →
 *    low when memory ≤ 2 or cores ≤ 2, high when memory ≥ 8 and cores ≥ 8, else mid. Unknown memory counts as
 *    4 GB (Firefox and Safari do not expose it).
 */
import type { BrowserId, DeviceClass, FormFactor } from "@openplayer/core";

export interface UaFacts {
  browser?: BrowserId;
  browserVersion?: string;
  os: string;
  osVersion?: string;
  formFactor: FormFactor;
  model?: string;
  manufacturer?: string;
}

export interface UaHints {
  /** navigator.maxTouchPoints */
  maxTouchPoints?: number;
  /** navigator.userAgentData.mobile */
  mobile?: boolean;
}

const v = (s: string | undefined): string | undefined => (s ? s.replace(/_/g, ".") : undefined);

export function detectBrowser(ua: string): { browser?: BrowserId; version?: string } {
  const tests: Array<[BrowserId, RegExp]> = [
    ["samsung-internet", /SamsungBrowser\/([\d.]+)/],
    ["opera", /(?:OPR|OPT|Opera)\/([\d.]+)/],
    ["edge", /Edg(?:e|A|iOS)?\/([\d.]+)/],
    ["firefox", /(?:Firefox|FxiOS)\/([\d.]+)/],
    ["chrome", /(?:Chrome|CriOS|Chromium)\/([\d.]+)/],
  ];
  for (const [b, re] of tests) {
    const m = re.exec(ua);
    if (m) return { browser: b, version: m[1]!.split(".")[0]! };
  }
  const safari = /Version\/([\d.]+).*Safari\//.exec(ua);
  if (safari && !/Android/.test(ua)) return { browser: "safari", version: safari[1]!.split(".")[0]! };
  return {};
}

export function parseUserAgent(ua: string, hints: UaHints = {}): UaFacts {
  const { browser, version } = detectBrowser(ua);
  let os = "unknown";
  let osVersion: string | undefined;
  let model: string | undefined;
  let manufacturer: string | undefined;
  let m: RegExpExecArray | null;
  const touchMac = /Macintosh/.test(ua) && (hints.maxTouchPoints ?? 0) > 1;
  if ((m = /Windows NT ([\d.]+)/.exec(ua))) {
    os = "windows";
    osVersion = m[1] === "10.0" ? "10" : m[1];
  } else if (/iPad/.test(ua) || touchMac) {
    os = "ipados";
    osVersion = v(/OS ([\d_]+) like Mac OS X/.exec(ua)?.[1] ?? /Version\/([\d.]+)/.exec(ua)?.[1]);
    model = "iPad";
    manufacturer = "Apple";
  } else if ((m = /(?:iPhone|iPod).*?OS ([\d_]+)/.exec(ua))) {
    os = "ios";
    osVersion = v(m[1]);
    model = /iPod/.test(ua) ? "iPod" : "iPhone";
    manufacturer = "Apple";
  } else if ((m = /Mac OS X ([\d_.]+)/.exec(ua))) {
    os = "macos";
    osVersion = v(m[1]);
    model = "Macintosh";
    manufacturer = "Apple";
  } else if ((m = /Android ([\d.]+)/.exec(ua))) {
    os = "android";
    osVersion = m[1];
    const mm = /Android [\d.]+; (?:[a-zA-Z-]+; )?([^;)]+?)(?: Build\/[^;)]*)?\)/.exec(ua);
    if (mm && mm[1] && !/^K$/.test(mm[1])) model = mm[1].trim();
  } else if (/CrOS/.test(ua)) {
    os = "chromeos";
    osVersion = /CrOS \S+ ([\d.]+)/.exec(ua)?.[1];
  } else if (/Linux/.test(ua)) {
    os = "linux";
  }
  const tv = /SMART-TV|SmartTV|Tizen|Web0S|webOS|HbbTV|BRAVIA|\bAFT|CrKey|GoogleTV|Android TV|AndroidTV|NetCast|VIDAA|Roku|PlayStation|Xbox/i.test(ua);
  const mobile = !tv && (hints.mobile === true || /Mobi|Android|iPhone|iPad|iPod/.test(ua) || touchMac);
  const out: UaFacts = { os, formFactor: tv ? "tv" : mobile ? "mobile" : "desktop" };
  if (browser) out.browser = browser;
  if (version) out.browserVersion = version;
  if (osVersion) out.osVersion = osVersion;
  if (model) out.model = model;
  if (manufacturer) out.manufacturer = manufacturer;
  return out;
}

export function deviceClassFor(formFactor: FormFactor, memoryGb: number | undefined, cores: number | undefined): DeviceClass {
  const mem = typeof memoryGb === "number" && memoryGb > 0 ? memoryGb : 4;
  const cpu = typeof cores === "number" && cores > 0 ? cores : 4;
  if (formFactor === "tv") return mem >= 4 && cpu >= 4 ? "mid" : "low";
  if (mem <= 2 || cpu <= 2) return "low";
  if (formFactor === "mobile") return mem >= 6 && cpu >= 8 ? "high" : "mid";
  return mem >= 8 && cpu >= 8 ? "high" : "mid";
}
