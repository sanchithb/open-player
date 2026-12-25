/**
 * Key systems (§S6.1, schemas/drm/keysystems.json): stable names, platform key-system strings, DASH system IDs,
 * HLS KEYFORMATs, the §S6.3 candidates of each system and the uniform security levels.
 *
 * Rules made exact here (proposed spec text in the WEB-2 report):
 *  - A key-system string maps back to its stable name through drm.keySystemsMapping (alias → string) and the
 *    table below; unknown strings have no name.
 *  - PlayReady level 150 is a development level: it is dropped from the candidates whenever a compliance profile is
 *    active, and otherwise probes com.microsoft.playready.recommendation with robustness "150".
 *  - hls-aes-128 is not a key system: it never takes part in selection (set C excludes it) and its keys are fetched
 *    as request type `key` (§S6.1).
 */
import type { DrmPlanCandidate, KeySystemId, SecurityLevel } from "../engine/types.js";
import { isPlainObject } from "../util/json.js";

/** Platform (EME) key-system strings per stable name, the default (first) string first. */
export const KEY_SYSTEM_STRINGS: Readonly<Record<string, readonly string[]>> = {
  widevine: ["com.widevine.alpha"],
  playready: [
    "com.microsoft.playready.recommendation",
    "com.microsoft.playready.recommendation.3000",
    "com.microsoft.playready.recommendation.3000.clearlead",
    "com.microsoft.playready",
    "com.microsoft.playready.hardware",
    "com.microsoft.playready.software",
    "com.chromecast.playready",
    "com.youtube.playready",
  ],
  fairplay: ["com.apple.fps", "com.apple.fps.1_0", "com.apple.fps.2_0", "com.apple.fps.3_0"],
  clearkey: ["org.w3.clearkey", "webkit-org.w3.clearkey"],
  wiseplay: ["com.huawei.wiseplay", "com.wiseplay.drm"],
};

/** DASH-IF system IDs (lower case, no urn:uuid:) → stable names (§S6.1; 3d5e6d35 is ChinaDRM and, pending HARMONY-2, WisePlay). */
export const SYSTEM_IDS: Readonly<Record<string, readonly string[]>> = {
  "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed": ["widevine"],
  "9a04f079-9840-4286-ab92-e65be0885f95": ["playready"],
  "79f0049a-4098-8642-ab92-e65be0885f95": ["playready"],
  "94ce86fb-07ff-4f43-adb8-93d2fa968ca2": ["fairplay"],
  "e2719d58-a985-b3c9-781a-b030af78d30e": ["clearkey"],
  "1077efec-c0b2-4d02-ace3-3c1e52e2fb4b": ["clearkey"],
  "3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c": ["wiseplay", "chinadrm"],
  "644fe7b5-260f-4fad-949a-0762ffb054b4": ["omadrm"],
  "5e629af5-38da-4063-8977-97ffbd9902d4": ["marlin"],
};

/** The DASH generic protection scheme (§S6.2): signals cenc/cbcs without naming a system. */
export const MP4_PROTECTION_SCHEME = "urn:mpeg:dash:mp4protection:2011";

/** HLS KEYFORMAT → stable name (§S6.2). */
export const HLS_KEY_FORMATS: Readonly<Record<string, string>> = {
  "com.apple.streamingkeydelivery": "fairplay",
  "urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed": "widevine",
  "com.microsoft.playready": "playready",
  "urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95": "playready",
  identity: "hls-aes-128",
};

/** Name of the HLS AES-128 protection (§S6.1): not a key system. */
export const HLS_AES_128 = "hls-aes-128";

/** Stable names that are protections without a key system: excluded from selection. */
export const NOT_KEY_SYSTEMS: readonly string[] = [HLS_AES_128];

/** Normalises a system ID: lower case, without the urn:uuid: prefix. */
export function normaliseSystemId(id: string): string {
  return id.trim().toLowerCase().replace(/^urn:uuid:/, "");
}

/** System IDs of a stable name. */
export function systemIdsOf(name: string): string[] {
  return Object.entries(SYSTEM_IDS).filter(([, names]) => names.includes(name)).map(([id]) => id);
}

/** The keySystemsMapping section as a string map. */
export function mappingOf(drm: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(drm.keySystemsMapping)) return out;
  for (const [k, v] of Object.entries(drm.keySystemsMapping)) if (typeof v === "string") out[k] = v;
  return out;
}

/** Applies drm.keySystemsMapping to a key-system string. */
export function mapString(s: string, mapping: Readonly<Record<string, string>>): string {
  return Object.prototype.hasOwnProperty.call(mapping, s) ? mapping[s]! : s;
}

/** Stable name of a key-system string (aliases of drm.keySystemsMapping resolved both ways), or null. */
export function nameOfKeySystemString(s: string, mapping: Readonly<Record<string, string>> = {}): string | null {
  const candidates = [s, ...Object.entries(mapping).filter(([, to]) => to === s).map(([from]) => from)];
  if (Object.prototype.hasOwnProperty.call(mapping, s)) candidates.push(mapping[s]!);
  for (const c of candidates) {
    for (const [name, strings] of Object.entries(KEY_SYSTEM_STRINGS)) if (strings.includes(c)) return name;
  }
  return null;
}

/** Every string of a stable name after mapping (deduplicated). */
export function stringsOf(name: string, mapping: Readonly<Record<string, string>> = {}): string[] {
  const out: string[] = [];
  for (const s of KEY_SYSTEM_STRINGS[name] ?? [name]) {
    for (const v of [s, mapString(s, mapping)]) if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** PlayReady level → web key-system string and robustness (§S6.3 "PlayReady levels on web"). */
export function playReadyCandidate(level: string): { keySystemString: string; robustness: string } {
  if (level === "3000") return { keySystemString: "com.microsoft.playready.recommendation.3000", robustness: "" };
  if (level === "150") return { keySystemString: "com.microsoft.playready.recommendation", robustness: "150" };
  return { keySystemString: "com.microsoft.playready.recommendation", robustness: "" };
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * §S6.3 candidates of one key system, strongest first: Widevine every (video, audio) robustness pair, video-major
 * (a missing list contributes ""); PlayReady one per robustness level; every other system one candidate with empty
 * robustness. Strings go through drm.keySystemsMapping.
 */
export function candidatesFor(name: KeySystemId, ksCfg: Record<string, unknown>, opts: { mapping?: Readonly<Record<string, string>>; complianceActive?: boolean; signalledString?: string } = {}): DrmPlanCandidate[] {
  const mapping = opts.mapping ?? {};
  const m = (s: string): string => mapString(s, mapping);
  if (name === "widevine") {
    const rob = isPlainObject(ksCfg.robustness) ? ksCfg.robustness : {};
    const video = strs(rob.video);
    const audio = strs(rob.audio);
    const out: DrmPlanCandidate[] = [];
    for (const v of video.length ? video : [""]) for (const a of audio.length ? audio : [""]) out.push({ keySystemString: m("com.widevine.alpha"), videoRobustness: v, audioRobustness: a });
    return out;
  }
  if (name === "playready") {
    let levels = Array.isArray(ksCfg.robustness) ? strs(ksCfg.robustness) : ["3000", "2000"];
    if (opts.complianceActive) levels = levels.filter((l) => l !== "150");
    const out: DrmPlanCandidate[] = [];
    for (const l of levels) {
      const c = playReadyCandidate(l);
      const s = m(c.keySystemString);
      if (!out.some((x) => x.keySystemString === s && x.videoRobustness === c.robustness)) out.push({ keySystemString: s, videoRobustness: c.robustness, audioRobustness: c.robustness });
    }
    return out;
  }
  if (name === "opencdm") {
    const s = typeof ksCfg.keySystem === "string" ? ksCfg.keySystem : opts.signalledString;
    return s ? [{ keySystemString: m(s), videoRobustness: "", audioRobustness: "" }] : [];
  }
  const base = KEY_SYSTEM_STRINGS[name]?.[0] ?? name;
  return [{ keySystemString: m(base), videoRobustness: "", audioRobustness: "" }];
}

/** Uniform security level (§S6.3) of a selected candidate. */
export function securityLevelOf(name: KeySystemId, keySystemString: string, videoRobustness: string, ksCfg: Record<string, unknown> = {}): SecurityLevel {
  switch (name) {
    case "widevine":
      if (videoRobustness === "HW_SECURE_ALL" || videoRobustness === "HW_SECURE_DECODE") return "hardware";
      if (videoRobustness === "HW_SECURE_CRYPTO") return "hardware-crypto";
      if (videoRobustness.startsWith("SW_SECURE")) return "software";
      return "unknown";
    case "playready":
      if (/\.3000(\.|$)/.test(keySystemString) || videoRobustness === "3000") return "hardware";
      return "software";
    case "fairplay":
      return "hardware";
    case "clearkey":
      return "software";
    case "wiseplay":
      if (ksCfg.securityLevel === "sw-crypto") return "software";
      if (ksCfg.securityLevel === "hw-crypto" || ksCfg.securityLevel === "enhanced-hw-crypto") return "hardware";
      return "unknown";
    default:
      return "unknown";
  }
}

/** Configured key systems (set C, §S6.3): members of drm.keySystems with an object value, minus non-key-systems. */
export function configuredSystems(drm: Record<string, unknown>): string[] {
  const kss = isPlainObject(drm.keySystems) ? drm.keySystems : {};
  return Object.keys(kss).filter((k) => isPlainObject(kss[k]) && !NOT_KEY_SYSTEMS.includes(k));
}

/** Settings of one key system (drm.keySystems.<name>), {} when absent. */
export function keySystemConfig(drm: Record<string, unknown>, name: string): Record<string, unknown> {
  const kss = isPlainObject(drm.keySystems) ? drm.keySystems : {};
  return isPlainObject(kss[name]) ? (kss[name] as Record<string, unknown>) : {};
}
