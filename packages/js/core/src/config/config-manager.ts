/**
 * Configuration layering, locks, guards and runtime changes (§S4.2, §S4.4, §S4.6, §S18.0).
 *
 * Layers, lowest precedence first: 1 schema defaults, 2 platform defaults, 3 compliance-profile presets,
 * 4 `extends` documents in order, 5 the main document, 6 remote config, 7 matching `overrides[]` entries in
 * array order, 8 `configOverrides`, 9 runtime configure() patches.
 *
 * Exact resolution algorithm (Appendix-C-level detail the spec leaves implicit; see conformance/README.md):
 *  a. M5 = L1 ⊕ L2 ⊕ L4… ⊕ L5. L6 is taken whole when signed; an unsigned L6 is first stripped of the locked
 *     members (always-locked pointers, M5's security.lockedKeys and the locks of the profiles named so far).
 *  b. Active profiles P = /compliance/profiles of M5 ⊕ L6 ⊕ L7, where L7 is evaluated on M5 ⊕ L6.
 *  c. M6 = L1 ⊕ L2 ⊕ L3(P) ⊕ L4… ⊕ L5 ⊕ L6. Presets are merged in the order of P; their /compliance,
 *     /overrides and /experiments members are ignored (a profile cannot activate profiles or overrides).
 *  d. Experiments are assigned from M6's `experiments`; the overrides of M6 are evaluated in array order and
 *     the `set` of each matching entry is merged: M7.
 *  e. Locks = always-locked ∪ M7's security.lockedKeys ∪ the locks of P. L8 is stripped of locked members
 *     (one 7006 warning per dropped member) and merged: M8, the configuration at create().
 *  f. Validation (injected validator) runs on M5 (failure is fatal 7001: the main document is invalid), on
 *     M5 ⊕ L6 (failure rejects L6, warning 7001), after each override (failure skips that override, warning
 *     7001) and after L8 (failure rejects L8, warning 7001).
 *  g. Guards of target config of every profile in P run on M8: with compliance.strict a failure is fatal
 *     (7001, the player is not created); otherwise each failure is a warning 7001.
 */
import type { JsonObject, Sha256 } from "../types.js";
import { deepClone, deepEqual, escapePointerToken, isPlainObject } from "../util/json.js";
import { ALWAYS_LOCKED, collectLocks, stripLocked, type LockViolation } from "./locks.js";
import { KeyedPaths, mergeAll, mergeLayer } from "./merge.js";
import { assignExperiments, evaluateOverrides, type DeviceFacts, type OverrideEvaluation } from "./overrides.js";
import { applyClassAt, collectKeyedPaths, extractDefaults, SchemaRegistry, SPEC_KEYED_PATHS, type ApplyClass } from "./schema-walk.js";
import { evaluateProfileGuards, type ComplianceProfile, type GuardResult } from "../policy/guards.js";

export const CONFIG_SCHEMA_ID = "https://openplayer.dev/schemas/config/v1.json";

export interface ValidationIssue {
  pointer: string;
  message: string;
}
export type ConfigValidator = (doc: unknown) => { valid: boolean; issues: ValidationIssue[] };

/** A problem found while resolving or changing the configuration; becomes an OpenPlayerError upstream. */
export interface ConfigIssue {
  code: 7001 | 7006;
  severity: "fatal" | "warning";
  message: string;
  /** Layer that caused it: platform-defaults, profile:<id>, extends:<n>, main, remote, override:<id>, configOverrides, configure. */
  layer: string;
  pointer?: string;
  /** Guard id, lock pointer or "validation". */
  reason?: string;
}

/** §S4.6 classes used when no schema is available (prefix match, longest wins; anything else next-load). */
export const SPEC_APPLY_FALLBACK: ReadonlyArray<[string, ApplyClass]> = [
  ["/overlays", "hot"], ["/commands/allowedTypes", "hot"], ["/analytics", "hot"], ["/logging", "hot"], ["/ui", "hot"],
  ["/accessibility/captions/style", "hot"], ["/streaming/abr", "hot"], ["/parental/maxAllowedRating", "hot"],
  ["/drm", "next-load"], ["/streaming/buffer", "next-load"], ["/playback/engine", "next-load"], ["/ads", "next-load"], ["/liveTv", "next-load"],
  ["/identity", "restart"], ["/security/trustedKeys", "restart"], ["/remote/url", "restart"],
];

export interface ConfigManagerOptions {
  /** Schema documents (config.schema.json plus the documents it references). Optional. */
  schemas?: SchemaRegistry | null;
  validator?: ConfigValidator | null;
  sha256: Sha256;
  /** Loads a compliance profile by id (schemas/profiles/<id>.json); undefined when unknown. */
  loadProfile: (id: string) => ComplianceProfile | undefined;
  device: DeviceFacts;
  /** Layer 2. */
  platformDefaults?: Record<string, unknown> | null;
}

export interface ResolveInput {
  extends?: ReadonlyArray<Record<string, unknown>>;
  main: Record<string, unknown>;
  remote?: { doc: Record<string, unknown>; signed: boolean } | null;
  configOverrides?: Record<string, unknown> | null;
  sessionId?: string | null;
}

export interface ResolvedConfig {
  ok: boolean;
  /** M8 when ok; the best-effort merge otherwise. */
  config: Record<string, unknown>;
  issues: ConfigIssue[];
  profiles: ComplianceProfile[];
  locks: string[];
  overrides: OverrideEvaluation[];
  experiments: Record<string, string>;
  guards: GuardResult[];
  /** The layers in precedence order, as merged (for diagnostics and config dumps). */
  layers: Array<{ name: string; doc: Record<string, unknown> }>;
}

export interface ConfigureResult {
  /** Pointers whose new value is in effect now (x-apply hot). */
  applied: string[];
  /** Pointers stored now that take effect on the next load() or the next create(). */
  deferred: Array<{ pointer: string; apply: "next-load" | "restart" }>;
  /** Pointers not applied: 7006 for locked keys, 7001 when the whole patch was rejected. */
  rejected: Array<{ pointer: string; code: 7001 | 7006; reason: string }>;
}

const PRESET_IGNORED = ["compliance", "overrides", "experiments"];

/** Leaf pointers of a patch: objects recurse, every other value (null and arrays included) is a leaf. */
/**
 * Puts the arrays of a ConfigureResult in the order §S1 prescribes for lists built from JSON member names: JCS
 * member-name order (RFC 8785 §3.2.3, UTF-16 code units) of `pointer`. JSON member order carries no meaning.
 */
function ordered(r: ConfigureResult): ConfigureResult {
  const byPointer = <T extends { pointer: string }>(a: T, b: T): number => (a.pointer < b.pointer ? -1 : a.pointer > b.pointer ? 1 : 0);
  r.applied.sort();
  r.deferred.sort(byPointer);
  r.rejected.sort(byPointer);
  return r;
}

export function patchLeaves(patch: Record<string, unknown>, base = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const p = `${base}/${escapePointerToken(k)}`;
    if (isPlainObject(v) && Object.keys(v).length > 0) out.push(...patchLeaves(v, p));
    else if (!isPlainObject(v)) out.push(p);
  }
  return out;
}

export class ConfigManager {
  readonly keyed: KeyedPaths;
  readonly defaults: Record<string, unknown>;
  private readonly schemaAvailable: boolean;

  constructor(private readonly opts: ConfigManagerOptions) {
    const reg = opts.schemas;
    this.schemaAvailable = !!reg && reg.has(CONFIG_SCHEMA_ID);
    this.keyed = new KeyedPaths(this.schemaAvailable ? [...collectKeyedPaths(reg!, CONFIG_SCHEMA_ID), ...SPEC_KEYED_PATHS] : SPEC_KEYED_PATHS);
    this.defaults = this.schemaAvailable ? extractDefaults(reg!, CONFIG_SCHEMA_ID) : {};
  }

  /** True when layer 1 and x-apply come from config.schema.json. */
  get hasSchema(): boolean {
    return this.schemaAvailable;
  }

  applyClass(pointer: string): ApplyClass {
    if (this.schemaAvailable) {
      const c = applyClassAt(this.opts.schemas!, CONFIG_SCHEMA_ID, pointer);
      if (c) return c;
    }
    let best: [string, ApplyClass] | undefined;
    for (const e of SPEC_APPLY_FALLBACK) {
      if ((pointer === e[0] || pointer.startsWith(e[0] + "/")) && (!best || e[0].length > best[0].length)) best = e;
    }
    return best ? best[1] : "next-load";
  }

  private validate(doc: Record<string, unknown>): ValidationIssue[] {
    if (!this.opts.validator) return [];
    const r = this.opts.validator(doc);
    return r.valid ? [] : r.issues.length ? r.issues : [{ pointer: "", message: "invalid" }];
  }

  private profilesFor(ids: unknown, issues: ConfigIssue[]): ComplianceProfile[] {
    const out: ComplianceProfile[] = [];
    if (!Array.isArray(ids)) return out;
    for (const id of ids) {
      if (typeof id !== "string") continue;
      const p = this.opts.loadProfile(id);
      if (!p) {
        issues.push({ code: 7001, severity: "fatal", layer: `profile:${id}`, reason: `unknown-profile:${id}`, message: `compliance profile ${id} is not available` });
        continue;
      }
      out.push(p);
    }
    return out;
  }

  private presetLayer(p: ComplianceProfile): Record<string, unknown> {
    const preset = isPlainObject(p.preset) ? deepClone(p.preset) : {};
    for (const k of PRESET_IGNORED) delete preset[k];
    return preset;
  }

  private async applyOverrides(
    base: Record<string, unknown>,
    sessionId: string | null | undefined,
    issues: ConfigIssue[] | null,
  ): Promise<{ doc: Record<string, unknown>; evaluations: OverrideEvaluation[]; experiments: Record<string, string>; sets: Array<{ id: string; set: Record<string, unknown> }> }> {
    const experiments = await assignExperiments(isPlainObject(base.experiments) ? base.experiments : undefined, { deviceId: this.opts.device.deviceId, sessionId }, this.opts.sha256);
    const app = isPlainObject(base.app) ? base.app : {};
    const evaluations = await evaluateOverrides(base.overrides, this.opts.device, {
      appVersion: typeof app.version === "string" ? app.version : undefined,
      experiments,
      sha256: this.opts.sha256,
    });
    let doc = base;
    const sets: Array<{ id: string; set: Record<string, unknown> }> = [];
    const list = Array.isArray(base.overrides) ? base.overrides : [];
    for (const ev of evaluations) {
      if (!ev.matched) continue;
      const entry = list.find((e) => isPlainObject(e) && e.id === ev.id) as Record<string, unknown> | undefined;
      const set = entry && isPlainObject(entry.set) ? entry.set : {};
      const candidate = mergeLayer(doc, set, this.keyed);
      if (issues) {
        const v = this.validate(candidate);
        if (v.length) {
          issues.push({ code: 7001, severity: "warning", layer: `override:${ev.id}`, reason: "validation", pointer: v[0]!.pointer, message: `override ${ev.id} rejected: ${v[0]!.message}` });
          continue;
        }
      }
      sets.push({ id: ev.id, set });
      doc = candidate;
    }
    return { doc, evaluations, experiments, sets };
  }

  /** Resolves layers 1–8 (create()). */
  async resolve(input: ResolveInput): Promise<ResolvedConfig> {
    const issues: ConfigIssue[] = [];
    const keyed = this.keyed;
    const L1 = this.defaults;
    const L2 = this.opts.platformDefaults ?? {};
    const L4 = input.extends ?? [];
    const L5 = input.main;
    const layers: Array<{ name: string; doc: Record<string, unknown> }> = [];

    // a. M5 and the remote layer.
    const M5pre = mergeAll([L1, L2, ...L4, L5], keyed);
    const fatal = (reason: string, message: string, pointer?: string): void => {
      const i: ConfigIssue = { code: 7001, severity: "fatal", layer: "main", reason, message };
      if (pointer !== undefined) i.pointer = pointer;
      issues.push(i);
    };
    const v5 = this.validate(M5pre);
    if (v5.length) fatal("validation", `configuration invalid at ${v5[0]!.pointer || "/"}: ${v5[0]!.message}`, v5[0]!.pointer);

    const namedProfiles = (doc: Record<string, unknown>): unknown => (isPlainObject(doc.compliance) ? doc.compliance.profiles : undefined);
    const lockedKeysOf = (doc: Record<string, unknown>): unknown[] => (isPlainObject(doc.security) && Array.isArray(doc.security.lockedKeys) ? doc.security.lockedKeys : []);
    const profileLocks = (ps: ComplianceProfile[]): string[] => collectLocks(...ps.map((p) => p.locks ?? []));

    let L6: Record<string, unknown> | null = null;
    const remoteViolations: LockViolation[] = [];
    if (input.remote) {
      let doc = input.remote.doc;
      if (!input.remote.signed) {
        const pre = this.profilesFor(namedProfiles(M5pre), []);
        const r = stripLocked(doc, collectLocks(ALWAYS_LOCKED, lockedKeysOf(M5pre), profileLocks(pre)));
        doc = r.layer;
        remoteViolations.push(...r.violations);
      }
      const v6 = this.validate(mergeLayer(M5pre, doc, keyed));
      if (v6.length) {
        issues.push({ code: 7001, severity: "warning", layer: "remote", reason: "validation", pointer: v6[0]!.pointer, message: `remote configuration rejected: ${v6[0]!.message}` });
      } else {
        L6 = doc;
      }
    }
    for (const v of remoteViolations) issues.push({ code: 7006, severity: "warning", layer: "remote", pointer: v.pointer, reason: v.lock, message: `${v.pointer} is locked (${v.lock}); the unsigned remote layer cannot change it` });

    // b. Active profiles.
    const pre6 = L6 ? mergeLayer(M5pre, L6, keyed) : M5pre;
    const pre7 = await this.applyOverrides(pre6, input.sessionId, null);
    const profiles = this.profilesFor(namedProfiles(pre7.doc), issues);

    // c. M6 with the profile presets at layer 3.
    layers.push({ name: "defaults", doc: L1 }, { name: "platform-defaults", doc: L2 });
    for (const p of profiles) layers.push({ name: `profile:${p.id}`, doc: this.presetLayer(p) });
    L4.forEach((d, i) => layers.push({ name: `extends:${i}`, doc: d }));
    layers.push({ name: "main", doc: L5 });
    if (L6) layers.push({ name: "remote", doc: L6 });
    const M6 = mergeAll(layers.map((l) => l.doc), keyed);

    // d. Overrides.
    const o = await this.applyOverrides(M6, input.sessionId, issues);
    for (const s of o.sets) layers.push({ name: `override:${s.id}`, doc: s.set });
    let config = o.doc;

    // e. Locks and configOverrides.
    const locks = collectLocks(ALWAYS_LOCKED, lockedKeysOf(config), profileLocks(profiles));
    if (input.configOverrides && Object.keys(input.configOverrides).length > 0) {
      const r = stripLocked(input.configOverrides, locks);
      for (const v of r.violations) issues.push({ code: 7006, severity: "warning", layer: "configOverrides", pointer: v.pointer, reason: v.lock, message: `${v.pointer} is locked (${v.lock})` });
      const candidate = mergeLayer(config, r.layer, keyed);
      const v8 = this.validate(candidate);
      if (v8.length) {
        issues.push({ code: 7001, severity: "warning", layer: "configOverrides", reason: "validation", pointer: v8[0]!.pointer, message: `configOverrides rejected: ${v8[0]!.message}` });
      } else {
        config = candidate;
        layers.push({ name: "configOverrides", doc: r.layer });
      }
    }

    // g. Guards.
    const strict = isPlainObject(config.compliance) && config.compliance.strict === true;
    const guards = evaluateProfileGuards(profiles, "config", config, this.opts.device.platform);
    for (const g of guards) {
      if (g.passed) continue;
      issues.push({ code: 7001, severity: strict ? "fatal" : "warning", layer: "guards", reason: g.guardId, message: `guard ${g.profileId}/${g.guardId} failed: ${g.message}${g.error ? ` (${g.error})` : ""}` });
    }
    const ok = !issues.some((i) => i.severity === "fatal");
    return { ok, config, issues, profiles, locks, overrides: o.evaluations, experiments: o.experiments, guards, layers };
  }

  /**
   * Applies a runtime patch (layer 9, §S4.2 and §S4.6) to the active configuration. Locked members are dropped
   * (7006 each); the remaining patch is merged, validated and checked against the config guards of the
   * active profiles. A validation failure, or a guard failure under compliance.strict, rejects the patch as a
   * whole: `config` is returned unchanged and every leaf is reported rejected with 7001. Otherwise each leaf
   * is applied (x-apply hot) or deferred (next-load, restart); non-strict guard failures are warnings.
   */
  configure(
    active: { config: Record<string, unknown>; locks: readonly string[]; profiles: readonly ComplianceProfile[] },
    patch: Record<string, unknown>,
  ): { config: Record<string, unknown>; result: ConfigureResult; issues: ConfigIssue[]; changed: boolean } {
    const issues: ConfigIssue[] = [];
    const result: ConfigureResult = { applied: [], deferred: [], rejected: [] };
    const { layer, violations } = stripLocked(isPlainObject(patch) ? patch : {}, active.locks);
    for (const v of violations) {
      issues.push({ code: 7006, severity: "warning", layer: "configure", pointer: v.pointer, reason: v.lock, message: `${v.pointer} is locked (${v.lock})` });
      result.rejected.push({ pointer: v.pointer, code: 7006, reason: `locked:${v.lock}` });
    }
    const leaves = patchLeaves(layer);
    if (leaves.length === 0) return { config: active.config, result: ordered(result), issues, changed: false };
    const candidate = mergeLayer(active.config, layer, this.keyed);
    const rejectAll = (reason: string, message: string): { config: Record<string, unknown>; result: ConfigureResult; issues: ConfigIssue[]; changed: boolean } => {
      issues.push({ code: 7001, severity: "warning", layer: "configure", reason, message });
      for (const p of leaves) result.rejected.push({ pointer: p, code: 7001, reason });
      return { config: active.config, result: ordered(result), issues, changed: false };
    };
    const v = this.validate(candidate);
    if (v.length) return rejectAll("validation", `configure() rejected: ${v[0]!.pointer || "/"} ${v[0]!.message}`);
    const strict = isPlainObject(candidate.compliance) && candidate.compliance.strict === true;
    const guards = evaluateProfileGuards(active.profiles, "config", candidate, this.opts.device.platform).filter((g) => !g.passed);
    if (guards.length && strict) {
      return rejectAll(`guard:${guards[0]!.guardId}`, `configure() rejected by guard ${guards[0]!.profileId}/${guards[0]!.guardId}: ${guards[0]!.message}`);
    }
    for (const g of guards) issues.push({ code: 7001, severity: "warning", layer: "configure", reason: `guard:${g.guardId}`, message: `guard ${g.profileId}/${g.guardId} failed: ${g.message}` });
    for (const p of leaves) {
      const c = this.applyClass(p);
      if (c === "hot") result.applied.push(p);
      else result.deferred.push({ pointer: p, apply: c });
    }
    return { config: candidate, result: ordered(result), issues, changed: !deepEqual(candidate, active.config) };
  }
}

export type { JsonObject };
