/**
 * Key-system selection (§S6.3, normative):
 *
 *   M ← systems signalled by the content (system IDs, KEYFORMATs, key-system strings); generic cenc/cbcs without
 *       per-system signalling ⇒ every configured system
 *   C ← systems configured in drm.keySystems ∪ Source.drm (members with an object value; hls-aes-128 excluded)
 *   P ← drm.preferred resolved with the device key chain
 *   order ← (P ∩ M ∩ C) in P order, then ((M ∩ C) \ P) in manifest order
 *   for ks in order, for cand in candidates(ks), for scheme in schemes (cbcs before cenc): probe → first success
 *
 * Probe results are cached once per process per (key-system string, video types, audio types, video robustness,
 * audio robustness, scheme, session type, persistent state) and per platform implementation. A probe that throws
 * counts as unsupported.
 */
import type { ContentProtectionSignal, DrmPlan, DrmPlanSystem, KeySystemSelection, SelectionMedia } from "../engine/types.js";
import type { DrmPlatform, DrmProbeRequest, DrmProbeResult } from "../platform/services.js";
import { resolvePerPlatform } from "../platform/key-chain.js";
import { isPlainObject } from "../util/json.js";
import {
  HLS_KEY_FORMATS, MP4_PROTECTION_SCHEME, NOT_KEY_SYSTEMS, SYSTEM_IDS, candidatesFor, configuredSystems, keySystemConfig, mappingOf,
  nameOfKeySystemString, normaliseSystemId, securityLevelOf, stringsOf, systemIdsOf,
} from "./keysystems.js";

/** The resolved drm.preferred list (set P) for a key chain. */
export function preferredList(drm: Record<string, unknown>, chain: readonly string[]): string[] {
  const p = isPlainObject(drm.preferred) ? resolvePerPlatform(drm.preferred as Record<string, unknown>, chain) : drm.preferred;
  return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
}

/** Stable names one signal names (empty for generic signals). */
export function namesOfSignal(s: ContentProtectionSignal, mapping: Readonly<Record<string, string>> = {}): string[] {
  if (typeof s.keySystem === "string" && s.keySystem.length > 0) return [s.keySystem];
  if (typeof s.keySystemString === "string") {
    const n = nameOfKeySystemString(s.keySystemString, mapping);
    if (n) return [n];
  }
  if (typeof s.keyFormat === "string") {
    const n = HLS_KEY_FORMATS[s.keyFormat] ?? HLS_KEY_FORMATS[s.keyFormat.toLowerCase()];
    if (n) return [n];
  }
  if (typeof s.systemId === "string") {
    const id = normaliseSystemId(s.systemId);
    if (id === MP4_PROTECTION_SCHEME) return [];
    return [...(SYSTEM_IDS[id] ?? [])];
  }
  return [];
}

export interface SelectionOrder {
  /** Systems to try, in order. */
  order: string[];
  /** Signalled systems (M) in manifest order. */
  signalled: string[];
  configured: string[];
  preferred: string[];
  /** True when the content names no system (generic cenc/cbcs): M = C. */
  generic: boolean;
}

/** The §S6.3 order. `signals` empty means the content is not protected (order empty, generic false). */
export function selectionOrder(signals: readonly ContentProtectionSignal[], drm: Record<string, unknown>, chain: readonly string[]): SelectionOrder {
  const mapping = mappingOf(drm);
  const configured = configuredSystems(drm);
  const preferred = preferredList(drm, chain);
  const signalled: string[] = [];
  for (const s of signals) for (const n of namesOfSignal(s, mapping)) if (!signalled.includes(n) && !NOT_KEY_SYSTEMS.includes(n)) signalled.push(n);
  const keySignals = signals.filter((s) => namesOfSignal(s, mapping).every((n) => !NOT_KEY_SYSTEMS.includes(n)));
  const generic = signalled.length === 0 && keySignals.length > 0;
  const m = generic ? configured : signalled;
  const inM = (k: string): boolean => m.includes(k);
  const order: string[] = [];
  for (const k of preferred) if (inM(k) && configured.includes(k) && !order.includes(k)) order.push(k);
  for (const k of m) if (configured.includes(k) && !order.includes(k)) order.push(k);
  return { order, signalled, configured, preferred, generic };
}

/** Schemes to probe (§S6.3): cbcs before cenc; [null] when the content does not say. */
export function probeSchemes(signals: readonly ContentProtectionSignal[], media: SelectionMedia | undefined, allowed: readonly string[] | null): Array<string | null> {
  const found: string[] = [];
  for (const s of [...(media?.schemes ?? []), ...signals.map((x) => x.scheme).filter((x): x is string => typeof x === "string")]) {
    const v = s.toLowerCase();
    if ((v === "cenc" || v === "cbcs" || v === "cbcs-1-9") && !found.includes(v)) found.push(v);
  }
  const rank = (v: string): number => (v === "cbcs" ? 0 : v === "cbcs-1-9" ? 1 : 2);
  let out = found.sort((a, b) => rank(a) - rank(b));
  if (allowed) out = out.filter((s) => allowed.includes(s));
  return out.length ? out : found.length ? [] : [null];
}

const caches = new WeakMap<DrmPlatform, Map<string, Promise<DrmProbeResult>>>();

/** Probe-cache key (§S6.3). */
export function probeKey(r: DrmProbeRequest): string {
  return JSON.stringify([r.keySystemString, [...r.videoTypes].sort(), [...r.audioTypes].sort(), r.videoRobustness, r.audioRobustness, r.encryptionScheme, r.sessionType, r.persistentState]);
}

/** Probes through the per-process cache of the platform. */
export function cachedProbe(platform: DrmPlatform, req: DrmProbeRequest): Promise<DrmProbeResult> {
  let cache = caches.get(platform);
  if (!cache) {
    cache = new Map();
    caches.set(platform, cache);
  }
  const key = probeKey(req);
  let hit = cache.get(key);
  if (!hit) {
    hit = platform.probe(req).catch((e: unknown) => ({ supported: false, reason: e instanceof Error ? e.message : String(e) }));
    cache.set(key, hit);
  }
  return hit;
}

/** Drops the probe cache of a platform (tests; a CDM update). */
export function clearProbeCache(platform: DrmPlatform): void {
  caches.delete(platform);
}

export interface SelectOptions {
  chain: readonly string[];
  platform: DrmPlatform | null;
  media?: SelectionMedia;
  complianceActive?: boolean;
  offline?: boolean;
  log?: (message: string, data: Record<string, unknown>) => void;
}

/**
 * Runs §S6.3. Resolves null when the content is not protected, the selection otherwise; rejects with
 * {reason: "no-supported-key-system"} (the caller raises 4001). Without a platform probe every candidate counts as
 * supported (platforms without a CDM: the scripted engine of the reference agents).
 */
export async function selectKeySystem(signals: readonly ContentProtectionSignal[], drm: Record<string, unknown>, o: SelectOptions): Promise<KeySystemSelection | null> {
  const keySignals = signals.filter((s) => namesOfSignal(s, mappingOf(drm)).every((n) => !NOT_KEY_SYSTEMS.includes(n)));
  if (keySignals.length === 0) return null;
  const ord = selectionOrder(keySignals, drm, o.chain);
  const mapping = mappingOf(drm);
  const sessionType = o.offline ? "persistent-license" : "temporary";
  const persistentState = o.offline ? "required" : "optional";
  const videoTypes = o.media?.videoTypes ?? [];
  const audioTypes = o.media?.audioTypes ?? [];
  const initDataTypes = o.media?.initDataTypes ?? [...new Set(keySignals.map((s) => s.initDataType).filter((x): x is string => typeof x === "string"))];
  for (const ks of ord.order) {
    const cfg = keySystemConfig(drm, ks);
    const signalledString = keySignals.find((s) => namesOfSignal(s, mapping).includes(ks))?.keySystemString;
    for (const cand of candidatesFor(ks, cfg, { mapping, complianceActive: o.complianceActive === true, ...(signalledString ? { signalledString } : {}) })) {
      const schemes = probeSchemes(keySignals, o.media, o.platform?.schemes?.(cand.keySystemString) ?? null);
      for (const scheme of schemes) {
        const req: DrmProbeRequest = {
          keySystemString: cand.keySystemString, videoTypes, audioTypes, videoRobustness: cand.videoRobustness, audioRobustness: cand.audioRobustness,
          encryptionScheme: scheme, initDataTypes, sessionType, persistentState,
        };
        const r: DrmProbeResult = o.platform ? await cachedProbe(o.platform, req) : { supported: true };
        o.log?.("key-system probe", { keySystem: ks, keySystemString: cand.keySystemString, videoRobustness: cand.videoRobustness, audioRobustness: cand.audioRobustness, scheme, supported: r.supported, ...(r.reason ? { reason: r.reason } : {}) });
        if (!r.supported) continue;
        const sel: KeySystemSelection = {
          keySystem: ks,
          cdmId: cand.keySystemString,
          robustness: { video: cand.videoRobustness, audio: cand.audioRobustness },
          encryptionScheme: scheme,
          securityLevel: securityLevelOf(ks, cand.keySystemString, cand.videoRobustness, cfg),
          sessionType,
          persistentState,
        };
        if (r.access !== undefined) sel.access = r.access;
        return sel;
      }
    }
  }
  throw Object.assign(new Error(`no supported key system: tried ${ord.order.length ? ord.order.join(", ") : "none"} (signalled ${ord.generic ? "generic cenc/cbcs" : ord.signalled.join(", ") || "none"}, configured ${ord.configured.join(", ") || "none"}, preferred ${ord.preferred.join(", ") || "none"})`), { reason: "no-supported-key-system", order: ord });
}

/** The §S6.3 policy as an engine plan (configured systems in selection order with their candidates). */
export function drmPlan(drm: Record<string, unknown>, chain: readonly string[], opts: { complianceActive?: boolean; offline?: boolean } = {}): DrmPlan {
  const mapping = mappingOf(drm);
  const configured = configuredSystems(drm);
  const preferred = preferredList(drm, chain);
  const order: string[] = [];
  for (const k of preferred) if (configured.includes(k) && !order.includes(k)) order.push(k);
  for (const k of configured) if (!order.includes(k)) order.push(k);
  const systems: DrmPlanSystem[] = order.map((ks) => {
    const cfg = keySystemConfig(drm, ks);
    return {
      keySystem: ks,
      systemIds: systemIdsOf(ks),
      keySystemStrings: stringsOf(ks, mapping),
      candidates: candidatesFor(ks, cfg, { mapping, complianceActive: opts.complianceActive === true }),
      preferred: preferred.includes(ks),
      // Inline ClearKey keys answer licence requests locally: the engine must still send them (a URL is "configured").
      licenseUrl: (typeof cfg.licenseUrl === "string" && cfg.licenseUrl.length > 0) || (ks === "clearkey" && isPlainObject(cfg.keys) && Object.keys(cfg.keys).length > 0),
      certificateUrl: typeof cfg.certificateUrl === "string" && cfg.certificateUrl.length > 0,
      sessionType: opts.offline ? "persistent-license" : "temporary",
      persistentState: opts.offline ? "required" : "optional",
    };
  });
  const excluded: string[] = [];
  for (const name of ["widevine", "playready", "fairplay", "clearkey", "wiseplay"]) {
    if (configured.includes(name)) continue;
    for (const s of stringsOf(name, mapping)) if (!excluded.includes(s) && !systems.some((x) => x.keySystemStrings.includes(s))) excluded.push(s);
  }
  return { systems, excluded, mapping };
}
