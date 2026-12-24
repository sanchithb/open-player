import { describe, expect, it } from "vitest";
import { match, withReferences } from "../src/matcher.js";
import { evaluate, type Captures } from "../src/expectations.js";
import { junit, summarise, type RunReport } from "../src/report.js";
import { mergeConfig } from "../src/vectors.js";

const ok = (e: unknown, a: unknown) => expect(match(e, a)).toEqual([]);
const bad = (e: unknown, a: unknown) => expect(match(e, a).length).toBeGreaterThan(0);

describe("matcher (ConformanceMatcher)", () => {
  it("wildcard matches any present value, including null", () => {
    ok({ a: "*" }, { a: null });
    bad({ a: "*" }, {});
    ok({ a: { $exact: "*" } }, { a: "*" });
    bad({ a: { $exact: "*" } }, { a: "x" });
  });
  it("approx + tol (§S19.1)", () => {
    ok({ approx: 10000, tol: 250 }, 10250);
    bad({ approx: 10000, tol: 250 }, 10251);
    ok({ approx: 0.5 }, 0.5);
    bad({ approx: 1, tol: 1 }, "1");
  });
  it("objects use subset semantics; arrays are ordered and complete", () => {
    ok({ a: 1 }, { a: 1, b: 2 });
    bad({ a: 1, c: 3 }, { a: 1 });
    ok([1, { x: 1 }], [1, { x: 1, y: 2 }]);
    bad([1, 2], [1, 2, 3]);
    bad([2, 1], [1, 2]);
  });
  it("operators", () => {
    ok({ $regex: "^ab" }, "abc");
    bad({ $regex: "^ab" }, 1);
    ok({ a: { $absent: true } }, { b: 1 });
    bad({ a: { $absent: true } }, { a: null });
    ok({ $type: "integer" }, 3);
    ok({ $type: "number" }, 3);
    bad({ $type: "integer" }, 3.5);
    ok({ $gte: 1, $lt: 2 }, 1.5);
    bad({ $gt: 1 }, 1);
    ok({ $len: 3 }, [1, 2, 3]);
    ok({ $len: { $gte: 2 } }, "ab");
    ok({ $oneOf: [1, "x"] }, "x");
    ok({ $not: 1 }, 2);
    ok({ $contains: { id: "b" } }, [{ id: "a" }, { id: "b" }]);
    ok({ $exact: { a: 1 } }, { a: 1 });
    bad({ $exact: { a: 1 } }, { a: 1, b: 2 });
  });
  it("literal objects whose members look like keywords are compared as objects", () => {
    ok({ type: "http", regex: "^UE" }, { type: "http", regex: "^UE", id: "x" });
  });
  it("reports JSON Pointers of mismatches", () => {
    const m = match({ a: { b: [1, { c: 2 }] } }, { a: { b: [1, { c: 3 }] } });
    expect(m[0]!.path).toBe("/a/b/1/c");
    expect(m[0]!.expected).toBe(2);
    expect(m[0]!.actual).toBe(3);
  });
});

const caps = (over: Partial<Captures> = {}): Captures => ({ events: [], analytics: [], requests: [], state: null, rects: [], results: {}, ...over });
const ev = (type: string, data: Record<string, unknown> = {}, seq = 1) => ({ type, data, seq, mono: 0 });

describe("expectations", () => {
  const events = [ev("statechange", { from: "idle", to: "loading" }), ev("loadstart"), ev("timeupdate", { position: 1 }), ev("statechange", { from: "loading", to: "ready" }), ev("warning", { code: 7006 })];
  it("events: exact filters to the item types", () => {
    expect(evaluate({ events: { mode: "exact", items: [{ type: "statechange", match: { to: "loading" } }, "statechange"] } }, caps({ events }))).toEqual([]);
    expect(evaluate({ events: { mode: "exact", items: ["statechange"] } }, caps({ events })).length).toBe(1);
  });
  it("events: subsequence and set and absent", () => {
    expect(evaluate({ events: { mode: "subsequence", items: ["loadstart", { type: "statechange", match: { to: "ready" } }] } }, caps({ events }))).toEqual([]);
    expect(evaluate({ events: { mode: "subsequence", items: [{ type: "statechange", match: { to: "ready" } }, "loadstart"] } }, caps({ events })).length).toBe(1);
    expect(evaluate({ events: { mode: "set", items: [{ type: "statechange", match: { to: "ready" } }, { type: "statechange", match: { to: "loading" } }] } }, caps({ events }))).toEqual([]);
    expect(evaluate({ events: { mode: "set", items: ["statechange"] } }, caps({ events })).length).toBe(1);
    expect(evaluate({ events: { mode: "subsequence", items: [], absent: ["timeupdate"] } }, caps({ events })).length).toBe(1);
  });
  it("errors: exact multiset or includes/excludes", () => {
    expect(evaluate({ errors: [7006] }, caps({ events }))).toEqual([]);
    expect(evaluate({ errors: [] }, caps({ events })).length).toBe(1);
    expect(evaluate({ errors: { includes: [7006], excludes: [7001] } }, caps({ events }))).toEqual([]);
  });
  it("results by JSON Pointer, absent", () => {
    const results = { c1: { status: "fulfilled", value: { applied: ["/a"], deferred: [] } } };
    expect(evaluate({ results: [{ pointer: "/c1/value/applied", match: ["/a"] }, { pointer: "/c1/value/rejected", absent: true }] }, caps({ results }))).toEqual([]);
    expect(evaluate({ results: [{ pointer: "/c1/value/applied/1", match: "*" }] }, caps({ results })).length).toBe(1);
  });
  it("requests: url, pattern, case-insensitive headers, absent header, count, absent", () => {
    const requests = [{ method: "GET", url: "https://x/a?b=1", headers: { Authorization: "Bearer t" }, body: null }];
    expect(evaluate({ requests: [{ method: "GET", url: "https://x/a?b=1", headers: { authorization: "Bearer t", "X-Missing": null }, count: 1 }] }, caps({ requests }))).toEqual([]);
    expect(evaluate({ requests: [{ urlPattern: "^https://y/", absent: true }] }, caps({ requests }))).toEqual([]);
    expect(evaluate({ requests: [{ urlPattern: "^https://x/", absent: true }] }, caps({ requests })).length).toBe(1);
    expect(evaluate({ requests: [{ headers: { Authorization: { $regex: "^Bearer " } } }] }, caps({ requests }))).toEqual([]);
  });
  it("rects: plain numbers use tol; exact mode checks count and order", () => {
    const rects = [{ id: "a", instance: 1, x: 0.5, y: 0.1, w: 0.13, h: 0.04, anchor: "video" }];
    expect(evaluate({ rects: { items: [{ id: "a", x: 0.505, y: 0.1 }] } }, caps({ rects }))).toEqual([]);
    expect(evaluate({ rects: { tol: 0.001, items: [{ id: "a", x: 0.505 }] } }, caps({ rects })).length).toBe(1);
    expect(evaluate({ rects: { items: [] } }, caps({ rects })).length).toBe(1);
  });
  it("analytics: data subset, count", () => {
    const analytics = [{ sink: "compliance", purpose: "compliance", event: { event: "overlay_displayed", data: { instance: 1, duration_ms: 10010 } } }];
    expect(evaluate({ analytics: [{ event: "overlay_displayed", data: { instance: 1, duration_ms: { approx: 10000, tol: 250 } }, sink: "compliance" }, { event: "overlay_displayed", count: 1 }] }, caps({ analytics }))).toEqual([]);
    expect(evaluate({ analytics: [{ event: "overlay_displayed", data: { instance: 2 } }] }, caps({ analytics })).length).toBe(1);
  });
});

describe("config $ref merge (§S4.2 rules)", () => {
  it("deep-merges objects, replaces arrays, merges keyed arrays by id with $delete", () => {
    const keyed = [["analytics", "sinks"]];
    const out = mergeConfig({ a: { b: 1, c: [1] }, analytics: { sinks: [{ id: "x", url: "u" }, { id: "y" }] } }, { a: { c: [2] }, analytics: { sinks: [{ id: "y", $delete: true }, { id: "x", k: 1 }] } }, keyed);
    expect(out).toEqual({ a: { b: 1, c: [2] }, analytics: { sinks: [{ id: "x", url: "u", k: 1 }] } });
  });
});

describe("reports", () => {
  it("pass rate excludes not-applicable vectors; JUnit marks skipped, failures and errors", () => {
    const vectors = [
      { id: "a.x.001", file: "vectors/a/a.x.001.json", spec: [], verdict: "passed" as const, durationMs: 5, attempts: 1, failures: [], skipped: [] },
      { id: "a.y.001", file: "vectors/a/a.y.001.json", spec: [], verdict: "not-applicable" as const, reason: "optional", durationMs: 0, attempts: 0, failures: [], skipped: [] },
      { id: "b.z.001", file: "vectors/b/b.z.001.json", spec: [], verdict: "failed" as const, durationMs: 3, attempts: 1, failures: [{ where: "expect", message: "x < y & z" }], skipped: [] },
    ];
    const s = summarise(vectors);
    expect(s).toEqual({ total: 3, passed: 1, failed: 1, "not-applicable": 1, error: 0, passRate: 0.5 });
    const report: RunReport = { runner: { name: "r", version: "0", specVersion: "1.0" }, agent: null, matrix: null, startedAt: "", durationMs: 8, summary: s, problems: [], vectors };
    const xml = junit(report);
    expect(xml).toContain('<testsuite name="a" tests="2" failures="0" errors="0" skipped="1"');
    expect(xml).toContain("<skipped message=\"optional\"/>");
    expect(xml).toContain("x &lt; y &amp; z");
  });
  it("$sameAs compares with a saved result (§S19.1)", () => {
    const saved = { a: { error: { sessionId: "s-1" } }, b: { error: { sessionId: "s-2" } }, list: ["x", "y"] };
    const run = (e: unknown, v: unknown) => withReferences(saved, () => match(e, v));
    expect(run({ $sameAs: "/a/error/sessionId" }, "s-1")).toEqual([]);
    expect(run({ $sameAs: "/a/error/sessionId" }, "s-2")).toHaveLength(1);
    expect(run({ $type: "string", $not: { $sameAs: "/a/error/sessionId" } }, "s-2")).toEqual([]);
    expect(run({ $sameAs: "/list/1" }, "y")).toEqual([]);
    expect(run({ $sameAs: "/missing" }, "s-1")[0]!.reason).toMatch(/not among the saved results/);
    expect(run({ x: { $sameAs: "/a/error/sessionId" } }, {})[0]!.reason).toMatch(/differs/);
    expect(match({ $sameAs: "/a/error/sessionId" }, "s-1")).toHaveLength(1); // outside withReferences nothing resolves
  });
});
