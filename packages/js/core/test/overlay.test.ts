import { describe, expect, it } from "vitest";
import { ReferenceGenerator, RecordingRandom } from "../src/random/reference-generator.js";
import { fixedTextBox, intersects, normalise, resolveLength, shrink, videoContentRect } from "../src/overlay/geometry.js";
import { hop, place, type LayoutSpec } from "../src/overlay/layout.js";
import { OverlayScheduler } from "../src/overlay/scheduler.js";
import { VirtualClock } from "../src/clock/virtual-clock.js";
import { sha256Hex } from "../src/util/stable-bucket.js";
import { sha256 } from "./helpers.js";

const VIEW = { width: 1920, height: 1080 };
const SEED42 = [0.6606156826019287, 0.12688004970550537, 0.11170190572738647];

describe("geometry (§S7.8 definitions)", () => {
  it("videoContentRect: contain letterboxes, cover crops to the view, fill and no-size give the view", () => {
    expect(videoContentRect(VIEW, { width: 1920, height: 800 }, "contain")).toEqual({ x: 0, y: 140, w: 1920, h: 800 });
    expect(videoContentRect(VIEW, { width: 1440, height: 1080 }, "contain")).toEqual({ x: 240, y: 0, w: 1440, h: 1080 });
    expect(videoContentRect(VIEW, { width: 1920, height: 800 }, "cover")).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(videoContentRect(VIEW, { width: 1920, height: 800 }, "fill")).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(videoContentRect(VIEW, null, "contain")).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
  });
  it("shrink keeps the centre", () => {
    const g = shrink({ x: 0, y: 0, w: 1920, h: 1080 }, "graphics");
    expect([g.x, g.y, g.w, g.h].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([96, 54, 1728, 972]);
    expect(shrink({ x: 0, y: 140, w: 1920, h: 800 }, "action").x).toBeCloseTo(67.2, 10);
    expect(shrink({ x: 0, y: 0, w: 10, h: 10 }, "full")).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  });
  it("touching edges do not intersect", () => {
    expect(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 })).toBe(false);
    expect(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 9.999, y: 0, w: 5, h: 5 })).toBe(true);
  });
  it("lengths: % of the reference, px scaled by min(W/1920, H/1080), vh/vw", () => {
    expect(resolveLength("3.2%", 1080, VIEW)).toBeCloseTo(34.56, 12);
    expect(resolveLength(12, 0, { width: 1280, height: 720 })).toBe(8);
    expect(resolveLength("12px", 0, { width: 1280, height: 1080 })).toBeCloseTo(8, 12);
    expect(resolveLength("10vh", 0, VIEW)).toBe(108);
    expect(resolveLength("10vw", 0, VIEW)).toBe(192);
  });
  it("fixed text metrics: 0.6 × font per code point, 1.2 × font per line, greedy wrapping", () => {
    const b = fixedTextBox("ABCDEFGHIJKL", 34.56, 4.32, 1382.4);
    expect(b.lines).toEqual(["ABCDEFGHIJKL"]);
    expect(b.w).toBeCloseTo(257.472, 9);
    expect(b.h).toBeCloseTo(50.112, 9);
    const wrapped = fixedTextBox("aaaa bbbb cccc", 10, 0, 6 * 8);
    expect(wrapped.lines).toEqual(["aaaa", "bbbb", "cccc"]);
    expect(wrapped.h).toBe(36);
  });
});

describe("place() with the reference generator (§S7.8, seed 42)", () => {
  const box = { w: 257.472, h: 50.112 };
  const anchorRect = { x: 0, y: 0, w: 1920, h: 1080 };
  const spec: LayoutSpec = { mode: "random", safeArea: "graphics", anchor: "video" };

  it("random: first attempt with draws 1 and 2 (hand-derived)", () => {
    const rng = new RecordingRandom(new ReferenceGenerator(42));
    const p = place(box, spec, { view: VIEW, anchorRect, avoid: [], rng });
    // R = shrink(view, 0.9) = (96, 54, 1728, 972); x = 96 + 0.6606156826019287·(1728 − 257.472) = 1067.4538585…
    expect(rng.drawn).toEqual(SEED42.slice(0, 2));
    expect(p.rect.x).toBeCloseTo(96 + SEED42[0]! * 1470.528, 9);
    expect(p.rect.y).toBeCloseTo(54 + SEED42[1]! * 921.888, 9);
    expect(p.rect.x).toBeCloseTo(1067.4538585052492, 9);
    expect(p.rect.y).toBeCloseTo(170.96919526290895, 9);
    const n = normalise(p.rect, anchorRect);
    expect(n.x).toBeCloseTo(0.5559655513, 9);
    expect(n.y).toBeCloseTo(0.1583048104, 9);
  });

  it("random: an avoided first draw consumes two draws and retries", () => {
    const rng = new RecordingRandom(new ReferenceGenerator(42));
    const avoid = [{ x: 1000, y: 100, w: 400, h: 200 }];
    const p = place(box, spec, { view: VIEW, anchorRect, avoid, rng });
    expect(rng.drawn.length).toBe(4);
    expect(p.how).toBe("random:attempt 2");
    expect(p.rect.x).toBeCloseTo(96 + SEED42[2]! * 1470.528, 9);
  });

  it("random: 32 failed attempts (64 draws) fall back to the 4×4 grid, then to 6008 when no cell is valid", () => {
    const rng = new RecordingRandom(new ReferenceGenerator(42));
    const avoid = [{ x: 0, y: 0, w: 1920, h: 1000 }];
    const p = place(box, spec, { view: VIEW, anchorRect, avoid, rng });
    expect(rng.drawn.length).toBe(64);
    expect(p.fallback).toBe(true);
    expect(p.how).toBe("gridFallback:no-valid-cell");
  });

  it("grid: valid cells only in the bottom row → one draw picks among 4", () => {
    const rng = new RecordingRandom(new ReferenceGenerator(42));
    const avoid = [{ x: 0, y: 0, w: 1920, h: 700 }];
    const p = place(box, { mode: "grid", grid: { cols: 4, rows: 4 } }, { view: VIEW, anchorRect, avoid, rng });
    // rows start at 54 + k·243; centred boxes: row 2 spans 636.444–686.556 (< 700, invalid), row 3 starts at 879.444
    expect(rng.drawn).toEqual([SEED42[0]]);
    const idx = Math.floor(SEED42[0]! * 4);
    expect(idx).toBe(2);
    expect(p.how).toBe("grid:cell 3/4");
    const cw = 1728 / 4;
    expect(p.rect.x).toBeCloseTo(96 + idx * cw + (cw - box.w) / 2, 9);
    expect(p.rect.y).toBeCloseTo(54 + 3 * 243 + (243 - box.h) / 2, 9);
  });

  it("grid with no valid cell: 6008 fallback at R's top-left, no draw", () => {
    const rng = new RecordingRandom(new ReferenceGenerator(42));
    const p = place(box, { mode: "grid", grid: { cols: 2, rows: 2 } }, { view: VIEW, anchorRect, avoid: [anchorRect], rng });
    expect(p.fallback).toBe(true);
    expect(rng.drawn.length).toBe(0);
    expect(p.rect.x).toBeCloseTo(96, 9);
    expect(p.rect.y).toBeCloseTo(54, 9);
    expect(p.rect.w).toBe(box.w);
  });

  it("grid scales the box down to fit a cell when allowed (≥ 60 %)", () => {
    const rng = new ReferenceGenerator(1);
    const big = { w: 500, h: 50 };
    const p = place(big, { mode: "grid", grid: { cols: 4, rows: 4 } }, { view: VIEW, anchorRect, avoid: [], rng });
    expect(p.scale).toBeCloseTo(432 / 500, 12);
    expect(p.rect.w).toBeCloseTo(432, 9);
  });

  it("preset and fixed with clamp", () => {
    const rng = new ReferenceGenerator(1);
    const br = place(box, { mode: "preset", preset: "bottom-right" }, { view: VIEW, anchorRect, avoid: [], rng });
    expect(br.rect.x).toBeCloseTo(96 + 1728 - box.w, 9);
    expect(br.rect.y).toBeCloseTo(54 + 972 - box.h, 9);
    const fx = place(box, { mode: "fixed", position: { x: "98%", y: "50%" }, align: "start", valign: "middle" }, { view: VIEW, anchorRect, avoid: [], rng });
    expect(fx.rect.x).toBeCloseTo(96 + 1728 - box.w, 9); // clamped from 96 + 0.98·1728
    expect(fx.rect.y).toBeCloseTo(54 + 486 - box.h / 2, 9);
  });

  it("random-hop keeps the centre at least 25 % of R's diagonal away", () => {
    const rng = new RecordingRandom(new ReferenceGenerator(42));
    const ctx = { view: VIEW, anchorRect, avoid: [], rng };
    const first = place(box, { mode: "random-hop" }, ctx);
    const next = hop(box, { mode: "random-hop" }, ctx, first.rect);
    const d = Math.hypot(next.rect.x - first.rect.x, next.rect.y - first.rect.y);
    expect(d).toBeGreaterThanOrEqual(0.25 * Math.hypot(1728, 972));
    expect(rng.drawn.length).toBe(4 + 2 * next.retries);
  });
});

describe("scheduler (§S7.7 rules 4, 11, 12; §S7.13)", () => {
  function env(over: Record<string, unknown> = {}) {
    const clock = new VirtualClock(Date.UTC(2026, 11, 18, 10));
    const rng = new RecordingRandom(new ReferenceGenerator(42));
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const proofs: Array<Record<string, unknown>> = [];
    const overlays = {
      defaults: { font: { size: "3.2%" }, background: { padding: "0.4%" }, safeArea: "graphics" },
      fingerprint: { enabled: true, template: "ABCDEFGHIJKL", minChars: 8, schedule: { intervalSec: 60, durationSec: 10, jitterSec: 0, initialDelaySec: 0 }, layout: { mode: "random" } },
      ...over,
    };
    const s = new OverlayScheduler({
      clock, rng,
      view: () => VIEW,
      videoNaturalSize: () => null,
      scaling: () => "contain",
      overlaysConfig: () => overlays,
      resolveText: async (t) => t,
      sha256Hex: (t) => sha256Hex(sha256, t),
      emit: (type, data) => events.push({ type, data }),
      analytics: (name, d) => {
        if (name === "overlay_displayed") proofs.push(d);
      },
      warn: (code, message) => events.push({ type: "warning", data: { code, message } }),
      context: () => ({
        position: 0, subscriberIdHash: null, appScreen: "player", profile: null, profiles: [], scopeAchieved: "player", wallIso: (ms: number) => new Date(ms).toISOString(),
        target: { deviceId: "d", platform: "web", userId: null, userSalt: null, subscriberId: null, householdId: null, groups: [], country: null, region: null, channelId: null, contentId: null },
        timezone: "UTC", strict: false,
      }),
    });
    const tick = async (ms: number) => clock.advanceAsync(ms, () => new Promise((r) => setImmediate(r)));
    return { clock, rng, events, proofs, s, tick };
  }

  it("local schedule: instance 1 at start, jitter drawn after layout, instance 2 at +60 s; proofs at hide", async () => {
    const e = env();
    e.s.startLocalSchedule(true);
    await e.tick(0);
    expect(e.rng.drawn).toEqual(SEED42); // x, y, then the jitter of instance 2
    await e.tick(61000);
    expect(e.events.map((x) => x.type)).toEqual(["overlay:shown", "overlay:hidden", "overlay:shown"]);
    await e.tick(10000);
    expect(e.proofs.map((p) => [p.instance, p.duration_ms, p.shown_at])).toEqual([
      [1, 10000, "2026-12-18T10:00:00.000Z"],
      [2, 10000, "2026-12-18T10:01:00.000Z"],
    ]);
    const r1 = e.proofs[0]!.rect as Record<string, number>;
    expect(r1.x).toBeCloseTo(0.5559655513048173, 12);
    expect(r1.y).toBeCloseTo(0.1583048104286194, 12);
    expect(e.proofs[0]).toMatchObject({ overlay_id: "schedule.fingerprint", scope: "content", source: "schedule", hidden_reason: "expired", kind: "fingerprint" });
  });

  it("jitter: next start = previous + interval + round((2·rand() − 1)·jitter)", async () => {
    const e = env({ fingerprint: { enabled: true, template: "ABCDEFGHIJKL", schedule: { intervalSec: 60, durationSec: 1, jitterSec: 10 }, layout: { mode: "random" } } });
    e.s.startLocalSchedule(false);
    await e.tick(0);
    const j = Math.floor((2 * SEED42[2]! - 1) * 10000 + 0.5);
    expect(j).toBe(-7766);
    await e.tick(60000 + j - 1);
    expect(e.events.filter((x) => x.type === "overlay:shown").length).toBe(1);
    await e.tick(1);
    expect(e.events.filter((x) => x.type === "overlay:shown").length).toBe(2);
  });

  it("too-short fingerprint text is rejected with 6006", async () => {
    const e = env({ fingerprint: { enabled: true, template: "SHORT", minChars: 8, schedule: { intervalSec: 60, durationSec: 10 } } });
    e.s.startLocalSchedule(false);
    await e.tick(0);
    expect(e.events.map((x) => [x.type, x.data.code])).toEqual([["warning", 6006]]);
  });

  it("API overlays: repeat.count instances, rects in layer order", async () => {
    const e = env({ fingerprint: { enabled: false } });
    e.s.show({ id: "osd-1", kind: "osd", content: { text: "Hello" }, layout: { mode: "preset", preset: "top-left" }, timing: { start: "now", durationMs: 1000, repeat: { count: 2, intervalMs: 5000, jitterMs: 0 } } });
    await e.tick(0);
    const rects = e.s.rects();
    expect(rects).toEqual([expect.objectContaining({ id: "osd-1", instance: 1, anchor: "video", layer: "osd" })]);
    expect(rects[0]!.x as number).toBeCloseTo(0.05, 12);
    expect(rects[0]!.y as number).toBeCloseTo(0.05, 12);
    await e.tick(10000);
    expect(e.proofs.map((p) => p.instance)).toEqual([1, 2]);
    expect(e.s.rects()).toEqual([]);
  });
});
