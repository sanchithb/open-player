import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyClassAt, collectKeyedPaths, extractDefaults, SchemaRegistry } from "../src/config/schema-walk.js";
import { KeyedPaths, mergeAll, mergeLayer } from "../src/config/merge.js";
import { ALWAYS_LOCKED, stripLocked } from "../src/config/locks.js";
import { assignExperiments, evaluateOverride, type DeviceFacts } from "../src/config/overrides.js";
import { ConfigManager, CONFIG_SCHEMA_ID, patchLeaves } from "../src/config/config-manager.js";
import type { ComplianceProfile } from "../src/policy/guards.js";
import { bucketOf } from "../src/util/stable-bucket.js";
import { sha256 } from "./helpers.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/config.schema.json", import.meta.url), "utf8"));
const common = JSON.parse(readFileSync(new URL("../../../../schemas/common.schema.json", import.meta.url), "utf8"));
const reg = new SchemaRegistry([fixture, common]);

const device: DeviceFacts = { deviceId: "dev-1", platform: "web", family: "web", formFactor: "desktop", deviceClass: "mid", osVersion: "10.0", model: "UE55MU8000" };

describe("schema annotations", () => {
  it("extracts layer-1 defaults like a validator that fills defaults (only properties with their own default are created)", () => {
    const d = extractDefaults(reg, CONFIG_SCHEMA_ID);
    expect(d.playback).toEqual({ autoplay: false, muted: false, startPosition: null, engine: { default: "auto" } });
    expect((d.streaming as Record<string, unknown>).stallWatchdogMs).toBe(2000);
    expect(((d.streaming as Record<string, unknown>).buffer as Record<string, unknown>).maxMemoryMB).toEqual({ default: 200, tv: 90 });
    expect(d.analytics).toEqual({ enabled: true, sinks: [] });
    expect(d.app).toBeUndefined(); // no default on the app object itself: not created (Ajv useDefaults semantics)
    expect(d.version).toBeUndefined();
    expect((d.drm as Record<string, unknown>).keySystems).toBeUndefined();
  });
  it("collects keyed array paths", () => {
    expect([...collectKeyedPaths(reg, CONFIG_SCHEMA_ID)].sort()).toEqual(["/analytics/sinks", "/overrides", "/security/trustedKeys"]);
  });
  it("resolves x-apply by inheritance, the nearest annotation winning", () => {
    expect(applyClassAt(reg, CONFIG_SCHEMA_ID, "/playback/autoplay")).toBe("hot");
    expect(applyClassAt(reg, CONFIG_SCHEMA_ID, "/playback/startPosition")).toBe("next-load");
    expect(applyClassAt(reg, CONFIG_SCHEMA_ID, "/analytics/sinks/0/url")).toBe("hot");
    expect(applyClassAt(reg, CONFIG_SCHEMA_ID, "/security/trustedKeys")).toBe("restart");
    expect(applyClassAt(reg, CONFIG_SCHEMA_ID, "/overlays/fingerprint/schedule/intervalSec")).toBe("hot");
    expect(applyClassAt(reg, CONFIG_SCHEMA_ID, "/app/version")).toBe("restart");
    expect(applyClassAt(reg, CONFIG_SCHEMA_ID, "/unknown/member")).toBe("next-load");
  });
});

describe("merge rules (§S4.2)", () => {
  const keyed = new KeyedPaths(["/analytics/sinks", "/overrides"]);
  it("deep-merges objects, replaces scalars, null and plain arrays", () => {
    const m = mergeAll([{ a: { b: 1, c: [1, 2], d: "x" } }, { a: { c: [3], d: null, e: true } }], keyed);
    expect(m).toEqual({ a: { b: 1, c: [3], d: null, e: true } });
  });
  it("merges keyed arrays by id, appends new ids and deletes with $delete", () => {
    const base = { analytics: { sinks: [{ id: "a", url: "u1", headers: { x: "1" } }, { id: "b", url: "u2" }] } };
    const layer = { analytics: { sinks: [{ id: "b", $delete: true }, { id: "a", headers: { y: "2" } }, { id: "c", url: "u3" }, { id: "zz", $delete: true }] } };
    expect(mergeLayer(base, layer, keyed)).toEqual({ analytics: { sinks: [{ id: "a", url: "u1", headers: { x: "1", y: "2" } }, { id: "c", url: "u3" }] } });
  });
  it("never leaves $delete entries in a result and never mutates inputs", () => {
    const base = { overrides: [] as unknown[] };
    const layer = { overrides: [{ id: "x", $delete: true }, { id: "y", $delete: false, set: {} }] };
    const out = mergeLayer(base, layer, keyed);
    expect(out).toEqual({ overrides: [{ id: "y", set: {} }] });
    expect(layer.overrides[0]).toEqual({ id: "x", $delete: true });
  });
});

describe("locks (§S4.2)", () => {
  it("drops members at, below and replacing a lock, and keeps the rest", () => {
    const locks = [...ALWAYS_LOCKED, "/overlays/fingerprint/enabled"];
    const { layer, violations } = stripLocked(
      { overlays: { fingerprint: { enabled: false, minChars: 10 } }, compliance: { strict: false, other: 1 }, security: { lockedKeys: [] } },
      locks,
    );
    expect(layer).toEqual({ overlays: { fingerprint: { minChars: 10 } }, compliance: { other: 1 } });
    expect(violations.map((v) => v.pointer)).toEqual(["/compliance/strict", "/overlays/fingerprint/enabled", "/security/lockedKeys"]); // §S1 JCS order
    const r2 = stripLocked({ overlays: null }, ["/overlays/fingerprint/enabled"]);
    expect(r2.layer).toEqual({});
    expect(r2.violations).toEqual([{ pointer: "/overlays", lock: "/overlays/fingerprint/enabled" }]);
  });
});

describe("overrides (§S4.4)", () => {
  const ctx = { appVersion: "4.2.0", experiments: { "abr-v2": "treatment" }, sha256 };
  it("ANDs fields and ORs list entries", async () => {
    expect((await evaluateOverride({ id: "o", when: { platform: ["tizen", "web"], deviceClass: ["mid"] } }, device, ctx)).matched).toBe(true);
    expect((await evaluateOverride({ id: "o", when: { platform: ["tizen"], deviceClass: ["mid"] } }, device, ctx)).failed).toEqual(["platform"]);
  });
  it("compares versions and tests regex with search semantics", async () => {
    expect((await evaluateOverride({ id: "o", when: { appVersion: { gte: "4.0.0" }, osVersion: { lt: "10.1" } } }, device, ctx)).matched).toBe(true);
    expect((await evaluateOverride({ id: "o", when: { model: { regex: "^UE..MU" } } }, device, ctx)).matched).toBe(true);
    expect((await evaluateOverride({ id: "o", when: { model: { regex: "^QE" } } }, device, ctx)).matched).toBe(false);
  });
  it("fails closed on unknown facts and unknown fields", async () => {
    expect((await evaluateOverride({ id: "o", when: { country: ["IN"] } }, device, ctx)).matched).toBe(false);
    expect((await evaluateOverride({ id: "o", when: { firmware: ["x"] } }, device, ctx)).matched).toBe(false);
  });
  it("percent uses the bucket of deviceId:overrideId", async () => {
    const b = await bucketOf(sha256, "dev-1:roll");
    expect((await evaluateOverride({ id: "roll", when: { percent: b + 1 } }, device, ctx)).matched).toBe(true);
    expect((await evaluateOverride({ id: "roll", when: { percent: b } }, device, ctx)).matched).toBe(false);
  });
  it("experiments: cumulative weights in JCS order (UTF-16 code units) of the variant names, not member order", async () => {
    const b = await bucketOf(sha256, "dev-1:exp");
    const a = await assignExperiments({ exp: { unit: "device", variants: { treatment: 50, control: 50 } } }, { deviceId: "dev-1" }, sha256);
    expect(a.exp).toBe(b < 50 ? "control" : "treatment"); // sorted: control, treatment
    const none = await assignExperiments({ exp: { unit: "session", variants: { control: 100 } } }, { deviceId: "dev-1", sessionId: null }, sha256);
    expect(none).toEqual({});
  });
});

describe("ConfigManager", () => {
  const profile: ComplianceProfile = {
    id: "test-profile",
    preset: { overlays: { fingerprint: { enabled: true, schedule: { intervalSec: 600, jitterSec: 0 } } }, compliance: { strict: false } },
    locks: ["/overlays/fingerprint/enabled", "/overlays/fingerprint/schedule"],
    guards: [
      { id: "fp-enabled", target: "config", rule: { eq: [{ ptr: "/overlays/fingerprint/enabled" }, true] } },
      { id: "fp-max-gap", target: "config", rule: { lte: [{ add: [{ ptr: "/overlays/fingerprint/schedule/intervalSec" }, { ptr: "/overlays/fingerprint/schedule/jitterSec" }] }, 600] } },
      { id: "min-chars", target: "config", rule: { gte: [{ ptr: "/overlays/fingerprint/minChars" }, 8] } },
    ],
  };
  const mk = (platformDefaults: Record<string, unknown> = {}) =>
    new ConfigManager({ schemas: reg, sha256, device, platformDefaults, loadProfile: (id) => (id === profile.id ? profile : undefined) });

  it("applies the nine layers in order", async () => {
    const cm = mk({ playback: { muted: true }, streaming: { stallWatchdogMs: 1500 } });
    const r = await cm.resolve({
      extends: [{ streaming: { stallMaxRecoveries: 4 } }],
      main: { version: 1, app: { version: "4.2.0" }, streaming: { stallWatchdogMs: 2500 }, overrides: [{ id: "o1", when: { platform: ["web"] }, set: { streaming: { stallMaxRecoveries: 5 } } }] },
      remote: { doc: { playback: { startPosition: 10 } }, signed: false },
      configOverrides: { playback: { autoplay: true } },
    });
    expect(r.ok).toBe(true);
    const c = r.config as { playback: Record<string, unknown>; streaming: Record<string, unknown> };
    expect(c.playback).toEqual({ autoplay: true, muted: true, startPosition: 10, engine: { default: "auto" } });
    expect(c.streaming.stallWatchdogMs).toBe(2500);
    expect(c.streaming.stallMaxRecoveries).toBe(5);
    expect(r.layers.map((l) => l.name)).toEqual(["defaults", "platform-defaults", "extends:0", "main", "remote", "override:o1", "configOverrides"]);
  });

  it("inserts profile presets at layer 3, locks their keys and evaluates guards", async () => {
    const cm = mk();
    const r = await cm.resolve({
      main: { version: 1, compliance: { profiles: ["test-profile"], strict: true }, overlays: { fingerprint: { minChars: 10 } } },
      configOverrides: { overlays: { fingerprint: { enabled: false } }, compliance: { strict: false } },
    });
    expect(r.ok).toBe(true);
    expect(r.issues.map((i) => [i.code, i.pointer])).toEqual([[7006, "/compliance/strict"], [7006, "/overlays/fingerprint/enabled"]]); // §S1 JCS order
    expect((r.config.overlays as Record<string, Record<string, unknown>>).fingerprint).toEqual({ enabled: true, minChars: 10, schedule: { intervalSec: 600, jitterSec: 0 } });
  });

  it("a guard failure at create is fatal 7001 under strict and a warning otherwise", async () => {
    const strict = await mk().resolve({ main: { version: 1, compliance: { profiles: ["test-profile"], strict: true }, overlays: { fingerprint: { schedule: { intervalSec: 700 } } } } });
    expect(strict.ok).toBe(false);
    expect(strict.issues).toEqual([expect.objectContaining({ code: 7001, severity: "fatal", reason: "fp-max-gap" })]);
    const lax = await mk().resolve({ main: { version: 1, compliance: { profiles: ["test-profile"] }, overlays: { fingerprint: { schedule: { intervalSec: 700 } } } } });
    expect(lax.ok).toBe(true);
    expect(lax.issues).toEqual([expect.objectContaining({ code: 7001, severity: "warning", reason: "fp-max-gap" })]);
  });

  it("configure() classifies leaves by x-apply, rejects locked keys and guard failures", async () => {
    const cm = mk();
    const r = await cm.resolve({ main: { version: 1, compliance: { profiles: ["test-profile"], strict: true } } });
    const active = { config: r.config, locks: r.locks, profiles: r.profiles };
    const c1 = cm.configure(active, { playback: { autoplay: true, startPosition: 5 }, app: { version: "9" }, overlays: { fingerprint: { enabled: false } } });
    expect(c1.result).toEqual({
      applied: ["/playback/autoplay"],
      deferred: [{ pointer: "/app/version", apply: "restart" }, { pointer: "/playback/startPosition", apply: "next-load" }], // §S1 JCS order
      rejected: [{ pointer: "/overlays/fingerprint/enabled", code: 7006, reason: "locked:/overlays/fingerprint/enabled" }],
    });
    const c2 = cm.configure({ ...active, config: c1.config }, { overlays: { fingerprint: { minChars: 4 } } });
    expect(c2.result.rejected).toEqual([{ pointer: "/overlays/fingerprint/minChars", code: 7001, reason: "guard:min-chars" }]);
    expect(c2.config).toBe(c1.config);
  });

  it("patchLeaves lists leaves only", () => {
    expect(patchLeaves({ a: { b: 1, c: { d: null } }, e: [1], f: {} })).toEqual(["/a/b", "/a/c/d", "/e"]);
  });
});
