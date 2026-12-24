/**
 * Device overrides and experiments (§S4.4, Appendix C3).
 *
 * Condition fields of `when` are AND-ed; inside one field, list entries are OR-ed. Version fields
 * (osVersion, appVersion) take an object of operators lt/lte/gt/gte/eq that must all hold (a list of such
 * objects is OR-ed). Pattern fields (model, manufacturer) take {regex} (ECMAScript, no flags, tested
 * unanchored with RegExp.prototype.test against the whole string: authors anchor with ^ and $) or a list of
 * exact strings.
 * percent uses the stable bucket of deviceId + ":" + override.id. experiment ("name:variant" or a list)
 * matches the device's experiment assignments. A condition on a fact the device does not know (for example
 * osVersion on a platform that cannot report it) is false, and an unknown condition field never matches.
 */
import type { DeviceClass, FormFactor, PlatformFamily, PlatformId, Sha256 } from "../types.js";
import { isPlainObject } from "../util/json.js";
import { bucketOf, inBucket } from "../util/stable-bucket.js";
import { versionMatches, type VersionOperator } from "../util/version.js";

/** Facts about the device and app that override conditions are evaluated against. */
export interface DeviceFacts {
  deviceId: string;
  platform: PlatformId;
  family: PlatformFamily;
  formFactor: FormFactor;
  deviceClass?: DeviceClass | undefined;
  osVersion?: string | undefined;
  model?: string | undefined;
  manufacturer?: string | undefined;
  /** ISO 3166-1 alpha-2, from HostContext.geo.country. */
  country?: string | undefined;
  /** ISO 3166-2, from HostContext.geo.region. */
  region?: string | undefined;
}

export interface OverrideEntry {
  id: string;
  when?: Record<string, unknown>;
  set?: Record<string, unknown>;
}

export interface OverrideEvaluation {
  id: string;
  matched: boolean;
  /** Condition fields that did not hold (or were unknown). */
  failed: string[];
}

export interface ExperimentDefinition {
  unit?: "device" | "session";
  variants: Record<string, number>;
}

/**
 * Experiment assignment (§S4.4, config.schema.json ConfigExperiment): bucket b = first four bytes of
 * sha256(unitId + ":" + name) mod 100, where unitId is the device ID, or the session ID when unit is
 * "session". Variants are taken in §S1 member order of their names — JCS order, UTF-16 code units, which is what
 * Array.prototype.sort() compares (JSON member order is not preserved by
 * every platform: Swift dictionaries, JavaScript integer-like keys) with cumulative
 * weights; the first variant whose cumulative weight exceeds b is assigned. When
 * the weights sum to less than 100, a bucket at or above the sum gets no assignment. A session-unit
 * experiment has no assignment while no session exists (before the first load()).
 */
export async function assignExperiments(
  experiments: Record<string, unknown> | undefined,
  ids: { deviceId: string; sessionId?: string | null | undefined },
  sha256: Sha256,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!isPlainObject(experiments)) return out;
  for (const name of Object.keys(experiments).sort()) {
    const def = experiments[name];
    if (!isPlainObject(def) || !isPlainObject(def.variants)) continue;
    const unitId = def.unit === "session" ? ids.sessionId : ids.deviceId;
    if (!unitId) continue;
    const b = await bucketOf(sha256, `${unitId}:${name}`);
    let acc = 0;
    for (const variant of Object.keys(def.variants).sort()) {
      const w = def.variants[variant];
      if (typeof w !== "number") continue;
      acc += w;
      if (b < acc) {
        out[name] = variant;
        break;
      }
    }
  }
  return out;
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);

function matchVersion(actual: string | undefined, cond: unknown): boolean {
  if (actual === undefined) return false;
  return asList(cond).some((c) => isPlainObject(c) && versionMatches(actual, c as Partial<Record<VersionOperator, string>>));
}

function matchPattern(actual: string | undefined, cond: unknown): boolean {
  if (actual === undefined) return false;
  return asList(cond).some((c) => {
    if (typeof c === "string") return c === actual;
    if (isPlainObject(c) && typeof c.regex === "string") {
      try {
        return new RegExp(c.regex).test(actual);
      } catch {
        return false;
      }
    }
    return false;
  });
}

function matchEnum(actual: string | undefined, cond: unknown): boolean {
  if (actual === undefined) return false;
  return asList(cond).some((c) => c === actual);
}

/** Evaluates one override's `when`. An absent or empty `when` matches every device. */
export async function evaluateOverride(
  entry: OverrideEntry,
  facts: DeviceFacts,
  ctx: { appVersion?: string | undefined; experiments: Record<string, string>; sha256: Sha256 },
): Promise<OverrideEvaluation> {
  const failed: string[] = [];
  const when = isPlainObject(entry.when) ? entry.when : {};
  for (const [field, cond] of Object.entries(when)) {
    let ok: boolean;
    switch (field) {
      case "platform": ok = matchEnum(facts.platform, cond); break;
      case "family": ok = matchEnum(facts.family, cond); break;
      case "formFactor": ok = matchEnum(facts.formFactor, cond); break;
      case "deviceClass": ok = matchEnum(facts.deviceClass, cond); break;
      case "country": ok = matchEnum(facts.country, cond); break;
      case "region": ok = matchEnum(facts.region, cond); break;
      case "osVersion": ok = matchVersion(facts.osVersion, cond); break;
      case "appVersion": ok = matchVersion(ctx.appVersion, cond); break;
      case "model": ok = matchPattern(facts.model, cond); break;
      case "manufacturer": ok = matchPattern(facts.manufacturer, cond); break;
      case "percent":
        ok = typeof cond === "number" && (await inBucket(ctx.sha256, `${facts.deviceId}:${entry.id}`, cond));
        break;
      case "experiment":
        ok = asList(cond).some((c) => {
          if (typeof c !== "string") return false;
          const i = c.indexOf(":");
          if (i <= 0) return false;
          return ctx.experiments[c.slice(0, i)] === c.slice(i + 1);
        });
        break;
      default:
        ok = false;
    }
    if (!ok) failed.push(field);
  }
  return { id: entry.id, matched: failed.length === 0, failed };
}

/** Evaluates every entry of `overrides` in array order and returns the evaluations. */
export async function evaluateOverrides(
  overrides: unknown,
  facts: DeviceFacts,
  ctx: { appVersion?: string | undefined; experiments: Record<string, string>; sha256: Sha256 },
): Promise<OverrideEvaluation[]> {
  const out: OverrideEvaluation[] = [];
  if (!Array.isArray(overrides)) return out;
  for (const e of overrides) {
    if (!isPlainObject(e) || typeof e.id !== "string") continue;
    out.push(await evaluateOverride(e as unknown as OverrideEntry, facts, ctx));
  }
  return out;
}
