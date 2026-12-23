import { describe, expect, it } from "vitest";
import { evaluateExpression, evaluateGuard, GuardEvaluationError } from "../src/policy/guards.js";
import { VirtualClock } from "../src/clock/virtual-clock.js";

describe("guard language (§S18.0)", () => {
  const doc = { overlays: { fingerprint: { enabled: true, schedule: { intervalSec: 540, jitterSec: 60 } } }, list: ["a", "b"], n: null };
  const ev = (e: unknown) => evaluateExpression(e, doc);
  it("reads pointers and does arithmetic", () => {
    expect(ev({ add: [{ ptr: "/overlays/fingerprint/schedule/intervalSec" }, { ptr: "/overlays/fingerprint/schedule/jitterSec" }] })).toBe(600);
    expect(ev({ sub: [10, 3, 2] })).toBe(5);
    expect(ev({ mul: [2, 3] })).toBe(6);
    expect(ev({ min: [3, 1, 2] })).toBe(1);
    expect(ev({ max: [3, 1, 2] })).toBe(3);
    expect(ev({ add: [1, { ptr: "/missing" }] })).toBeUndefined();
  });
  it("§S18.1 boundary: 540 + 60 ≤ 600 passes, 600 + 1 fails", () => {
    expect(ev({ lte: [{ add: [{ ptr: "/overlays/fingerprint/schedule/intervalSec" }, { ptr: "/overlays/fingerprint/schedule/jitterSec" }] }, 600] })).toBe(true);
    expect(evaluateExpression({ lte: [{ add: [601, 0] }, 600] }, {})).toBe(false);
  });
  it("comparisons fail closed on undefined or wrong types", () => {
    expect(ev({ eq: [{ ptr: "/missing" }, null] })).toBe(false);
    expect(ev({ ne: [{ ptr: "/missing" }, 1] })).toBe(false);
    expect(ev({ eq: [{ ptr: "/n" }, null] })).toBe(true);
    expect(ev({ lt: ["1", 2] })).toBe(false);
    expect(ev({ gte: [{ ptr: "/missing" }, 0] })).toBe(false);
  });
  it("logic, sets and count", () => {
    expect(ev({ and: [true, { eq: [{ ptr: "/overlays/fingerprint/enabled" }, true] }] })).toBe(true);
    expect(ev({ or: [false, "x"] })).toBe(false);
    expect(ev({ not: { eq: [1, 2] } })).toBe(true);
    expect(ev({ not: 3 })).toBe(false);
    expect(ev({ in: ["b", { ptr: "/list" }] })).toBe(true);
    expect(ev({ contains: [{ ptr: "/list" }, "c"] })).toBe(false);
    expect(ev({ subset: [["a"], { ptr: "/list" }] })).toBe(true);
    expect(ev({ count: [{ ptr: "/list" }] })).toBe(2);
    expect(ev({ exists: "/n" })).toBe(true);
    expect(ev({ exists: "/zz" })).toBe(false);
  });
  it("unknown operators are evaluation errors that fail the guard", () => {
    expect(() => ev({ regex: ["a", "b"] })).toThrow(GuardEvaluationError);
    const r = evaluateGuard({ id: "g", target: "config", rule: { foo: 1 } }, "p", doc, "web");
    expect(r).toMatchObject({ applies: true, passed: false });
  });
  it("platforms and when restrict where a guard applies", () => {
    const g = { id: "g", target: "overlay" as const, platforms: ["rdk"], rule: false, when: { in: [{ ptr: "/command/kind" }, ["ticker"]] } };
    expect(evaluateGuard(g, "p", { command: { kind: "ticker" } }, "web")).toMatchObject({ applies: false, passed: true });
    expect(evaluateGuard(g, "p", { command: { kind: "osd" } }, "rdk")).toMatchObject({ applies: false, passed: true });
    expect(evaluateGuard(g, "p", { command: { kind: "ticker" } }, "rdk")).toMatchObject({ applies: true, passed: false });
  });
});

describe("virtual clock (§S19.2)", () => {
  it("fires timers in time order, ties in scheduling order, including timers added during the span", () => {
    const c = new VirtualClock(Date.UTC(2026, 11, 18));
    const log: string[] = [];
    c.setTimer(() => log.push(`b@${c.now()}`), 20);
    c.setTimer(() => {
      log.push(`a@${c.now()}`);
      c.setTimer(() => log.push(`c@${c.now()}`), 5);
    }, 10);
    c.setTimer(() => log.push(`b2@${c.now()}`), 20);
    const h = c.setTimer(() => log.push("never"), 15);
    c.clearTimer(h);
    c.advance(30);
    expect(log).toEqual(["a@10", "c@15", "b@20", "b2@20"]);
    expect(c.now()).toBe(30);
    expect(c.wallNow()).toBe(Date.UTC(2026, 11, 18) + 30);
  });
  it("does not fire timers beyond the span", () => {
    const c = new VirtualClock(0);
    let fired = false;
    c.setTimer(() => (fired = true), 100);
    c.advance(99);
    expect(fired).toBe(false);
    c.advance(1);
    expect(fired).toBe(true);
  });
  it("advanceAsync settles between timers", async () => {
    const c = new VirtualClock(0);
    const log: string[] = [];
    c.setTimer(() => void Promise.resolve().then(() => log.push("async-1")), 10);
    c.setTimer(() => log.push("sync-2"), 10);
    await c.advanceAsync(10, () => new Promise((r) => setImmediate(r)));
    expect(log).toEqual(["async-1", "sync-2"]);
  });
});
