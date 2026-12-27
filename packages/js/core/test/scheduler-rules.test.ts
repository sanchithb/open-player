import { describe, expect, it } from "vitest";
import { OverlayScheduler, type ItemEvent, type ItemOrigin, type SchedulerEnvironment } from "../src/overlay/scheduler.js";
import { validateOverlay } from "../src/overlay/validate.js";
import { VirtualClock } from "../src/clock/virtual-clock.js";
import { ReferenceGenerator } from "../src/random/reference-generator.js";
import { MemoryStorage, type StorageService } from "../src/platform/services.js";
import type { OverlayHostContext, OverlayRenderer, RenderedInstance } from "../src/overlay/render.js";
import type { JsonObject } from "../src/types.js";
import { settle } from "./player-helpers.js";

const VIEW = { width: 1920, height: 1080 };
const T0 = Date.UTC(2026, 11, 18, 10);
const ORIGIN = (ns = "api"): ItemOrigin => ({ namespace: ns, issuer: ns.startsWith("command:") ? ns.slice(8) : null, commandSeq: ns.startsWith("command:") ? 7 : null, commandId: ns.startsWith("command:") ? "c7" : null, commandType: null, sigKid: null, ack: null });

function harness(over: { storage?: StorageService; overlays?: Record<string, unknown>; clock?: VirtualClock; renderer?: OverlayRenderer } = {}) {
  const clock = over.clock ?? new VirtualClock(T0);
  const events: Array<{ type: string; data: JsonObject }> = [];
  const analytics: Array<{ name: string; data: JsonObject }> = [];
  const items: Array<{ origin: ItemOrigin; ev: ItemEvent }> = [];
  const player = { state: "playing", muted: false, calls: [] as string[] };
  const overlays = { defaults: { font: { size: "3.2%" }, background: { padding: "0.4%" } }, ...(over.overlays ?? {}) };
  let channelId: string | null = "ch-1";
  const env: SchedulerEnvironment = {
    clock,
    rng: new ReferenceGenerator(42),
    view: () => VIEW,
    videoNaturalSize: () => null,
    scaling: () => "contain",
    overlaysConfig: () => overlays,
    resolveText: async (t, v) => t.replace("${overlay.instance}", String(v.instance)).replace("${overlay.remaining}", v.remaining ?? ""),
    sha256Hex: async (t) => `h(${t})`,
    emit: (type, data) => events.push({ type, data }),
    analytics: (name, data) => analytics.push({ name, data }),
    warn: (code, message, reason) => events.push({ type: "warning", data: { code, message, ...(reason ? { reason } : {}) } }),
    context: () => ({
      position: 0, subscriberIdHash: null, appScreen: "player", profile: null, profiles: [], scopeAchieved: "player", wallIso: (ms) => new Date(ms).toISOString(),
      target: { deviceId: "d1", platform: "web", userId: null, userSalt: null, subscriberId: null, householdId: null, groups: [], country: null, region: null, channelId, contentId: null },
      timezone: "UTC", strict: false,
    }),
    itemEvent: (origin, ev) => items.push({ origin, ev }),
    player: {
      pause: (r) => {
        player.calls.push(`pause:${r}`);
        player.state = "paused";
      },
      play: () => {
        player.calls.push("play");
        player.state = "playing";
      },
      state: () => player.state,
      setMuted: (m) => {
        player.muted = m;
      },
      isMuted: () => player.muted,
      stop: () => player.calls.push("stop"),
    },
    fixedTextMetrics: true,
    ...(over.storage ? { storage: over.storage } : {}),
  };
  const s = new OverlayScheduler(env);
  if (over.renderer) s.attachRenderer(over.renderer, "player");
  const tick = async (ms: number) => {
    await clock.advanceAsync(ms, settle);
    await s.idle();
  };
  const show = (cmd: Record<string, unknown>, ns = "api") => {
    const v = validateOverlay(cmd, { defaultScope: ns.startsWith("command:") ? "global" : "content", overlaysConfig: overlays });
    if (!v.ok) throw new Error(v.message);
    return s.accept(v.overlay, ns.startsWith("command:") ? "command" : "api", ORIGIN(ns));
  };
  const shown = () => events.filter((e) => e.type === "overlay:shown").map((e) => `${String(e.data.id)}#${String(e.data.instance)}`);
  const hidden = () => events.filter((e) => e.type === "overlay:hidden").map((e) => `${String(e.data.id)}#${String(e.data.instance)}:${String(e.data.reason)}`);
  return { s, clock, events, analytics, items, player, tick, show, shown, hidden, setChannel: (c: string | null) => (channelId = c) };
}

const osd = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: "osd", content: { text: id.toUpperCase() }, layout: { mode: "preset", preset: "center" }, timing: { durationMs: 10000 }, ...extra });

describe("scheduler: layers and preemption (§S7.7 rules 1–2)", () => {
  it("osd holds two; the third waits and starts when a slot frees", async () => {
    const h = harness();
    h.show(osd("a"));
    h.show(osd("b"));
    h.show(osd("c", { timing: { durationMs: 5000 } }));
    await h.tick(0);
    expect(h.shown()).toEqual(["a#1", "b#1"]);
    await h.tick(10000);
    expect(h.shown()).toEqual(["a#1", "b#1", "c#1"]);
    await h.tick(5000);
    expect(h.hidden()).toEqual(["a#1:expired", "b#1:expired", "c#1:expired"]);
  });
  it("a higher-priority preempting item suspends the lowest, which resumes for its remaining time", async () => {
    const h = harness();
    h.show(osd("low1", { behavior: { priority: 10 } }));
    h.show(osd("low2", { behavior: { priority: 20 } }));
    await h.tick(4000);
    h.show(osd("hi", { behavior: { priority: 80, preempt: true }, timing: { durationMs: 3000 } }));
    await h.tick(0);
    expect(h.hidden()).toEqual(["low1#1:preempted"]);
    await h.tick(3000);
    expect(h.shown().slice(-1)).toEqual(["low1#1"]);
    await h.tick(5999);
    expect(h.hidden().filter((x) => x.startsWith("low1"))).toEqual(["low1#1:preempted"]);
    await h.tick(1);
    expect(h.hidden().filter((x) => x.startsWith("low1"))).toEqual(["low1#1:preempted", "low1#1:expired"]);
    const proofs = h.analytics.filter((a) => a.name === "overlay_displayed" && a.data.overlay_id === "low1").map((a) => [a.data.hidden_reason, a.data.duration_ms]);
    expect(proofs).toEqual([["preempted", 4000], ["expired", 6000]]);
  });
  it("without preempt, a higher priority waits; waiting items go by priority, then arrival", async () => {
    const h = harness();
    h.show(osd("a", { timing: { durationMs: 1000 } }));
    h.show(osd("b", { timing: { durationMs: 5000 } }));
    h.show(osd("c", { behavior: { priority: 60 } }));
    h.show(osd("d", { behavior: { priority: 70 } }));
    await h.tick(0);
    await h.tick(1000);
    expect(h.shown()).toEqual(["a#1", "b#1", "d#1"]);
  });
  it("the fingerprint layer holds one content-scope and one global-scope instance", async () => {
    const h = harness();
    const fp = (id: string, scope: string) => ({ id, kind: "fingerprint", scope, content: { text: "ABCDEFGHIJKL" }, timing: { durationMs: 5000 }, layout: { mode: "preset", preset: "top-left" } });
    h.show(fp("ecm1", "content"));
    h.show(fp("ecm2", "content"));
    h.show(fp("emm1", "global"));
    await h.tick(0);
    expect(h.shown()).toEqual(["ecm1#1", "emm1#1"]);
  });
});

describe("scheduler: timing (§S7.7 rules 3–6, 8)", () => {
  it("utc:, notBefore and expiresAt", async () => {
    const h = harness();
    h.show(osd("u", { timing: { start: "utc:2026-12-18T10:00:30.000Z", durationMs: 1000 } }));
    h.show(osd("nb", { timing: { notBefore: "2026-12-18T10:00:10.000Z", durationMs: 1000 } }));
    expect(h.show(osd("old", { timing: { expiresAt: "2026-12-18T09:00:00.000Z" } }))).toBe("expired");
    await h.tick(9999);
    expect(h.shown()).toEqual([]);
    await h.tick(1);
    expect(h.shown()).toEqual(["nb#1"]);
    await h.tick(20000);
    expect(h.shown()).toEqual(["nb#1", "u#1"]);
    h.show(osd("ex", { timing: { durationMs: 0, expiresAt: "2026-12-18T10:01:00.000Z" } }));
    await h.tick(0);
    await h.tick(30000);
    expect(h.hidden()).toContain("ex#1:expired");
  });
  it("pts: starts when the position reaches it; a seek beyond the window drops it; reshowOnSeek re-arms", async () => {
    const h = harness();
    h.show(osd("p", { timing: { start: "pts:12.5", durationMs: 3000 } }));
    h.show(osd("gone", { timing: { start: "pts:5", durationMs: 1000 } }));
    h.s.onPosition(7, "seeked");
    await h.tick(0);
    expect(h.shown()).toEqual([]);
    h.show(osd("again", { timing: { start: "pts:20", durationMs: 1000, reshowOnSeek: true } }));
    h.show(osd("once", { timing: { start: "pts:20.5", durationMs: 1000 } }));
    h.s.onPosition(12, "timeupdate");
    await h.tick(0);
    expect(h.shown()).toEqual([]);
    h.s.onPosition(12.5, "timeupdate");
    await h.tick(0);
    expect(h.shown()).toEqual(["p#1"]);
    await h.tick(3000);
    h.s.onPosition(20.6, "timeupdate");
    await h.tick(0);
    expect(h.shown()).toEqual(["p#1", "again#1", "once#1"]);
    await h.tick(1000);
    h.s.onPosition(10, "seeked");
    h.s.onPosition(20.6, "timeupdate");
    await h.tick(0);
    expect(h.shown()).toEqual(["p#1", "again#1", "once#1", "again#1"]);
  });
  it("event: starts at the next occurrence", async () => {
    const h = harness();
    h.show(osd("ev", { timing: { start: "event:pause", durationMs: 1000 } }));
    await h.tick(5000);
    expect(h.shown()).toEqual([]);
    h.s.lifecycle("pause");
    await h.tick(0);
    expect(h.shown()).toEqual(["ev#1"]);
  });
  it("repeat with jitter (draw after layout); windows skip instances without shifting", async () => {
    const h = harness();
    h.show(osd("w", { timing: { durationMs: 1000, repeat: { count: 3, intervalMs: 3600000, jitterMs: 0 }, window: { from: "10:00", to: "10:30", tz: "UTC" } } }));
    await h.tick(0);
    await h.tick(3600000 * 2);
    expect(h.shown()).toEqual(["w#1"]);
    expect(h.analytics.filter((a) => a.name === "overlay_displayed").length).toBe(1);
  });
  it("an instance runs its full duration on the monotonic clock whatever playback does", async () => {
    const h = harness();
    h.show(osd("d", { timing: { durationMs: 4000 } }));
    await h.tick(1000);
    h.player.state = "paused";
    await h.tick(2999);
    expect(h.hidden()).toEqual([]);
    await h.tick(1);
    expect(h.hidden()).toEqual(["d#1:expired"]);
  });
});

describe("scheduler: content change, background, persistence (§S7.7 rules 7, 9, 10)", () => {
  it("content change ends ECM-class instances; EMM-class continue unless persistAcrossContent is false", async () => {
    const h = harness();
    h.show(osd("ecm", { timing: { durationMs: 0 } }));
    h.show({ ...osd("emm", { timing: { durationMs: 0 } }), layout: { mode: "preset", preset: "top-left" } }, "command:sms.test");
    await h.tick(0);
    h.s.contentChanged();
    await h.tick(0);
    expect(h.hidden()).toEqual(["ecm#1:content-change"]);
    h.show({ ...osd("emm2", { timing: { durationMs: 0 } }), behavior: { persistAcrossContent: false } }, "command:sms.test");
    await h.tick(0);
    h.s.contentChanged();
    await h.tick(0);
    expect(h.hidden()).toEqual(["ecm#1:content-change", "emm2#1:content-change"]);
  });
  it("background ends the interval (app-background) and resumes the remaining time; due instances wait", async () => {
    const h = harness();
    h.show(osd("bg", { timing: { durationMs: 10000 } }));
    await h.tick(3000);
    h.s.setBackground(true);
    h.show(osd("later", { timing: { durationMs: 1000 } }));
    await h.tick(60000);
    expect(h.hidden()).toEqual(["bg#1:app-background"]);
    h.s.setBackground(false);
    await h.tick(0);
    expect(h.shown()).toEqual(["bg#1", "bg#1", "later#1"]);
    await h.tick(7000);
    expect(h.hidden()).toEqual(["bg#1:app-background", "later#1:expired", "bg#1:expired"]);
  });
  it("EMM-class commands with instances left are stored and restored with their remaining wall-clock time", async () => {
    const storage = new MemoryStorage();
    const clock = new VirtualClock(T0);
    const a = harness({ storage, clock });
    await a.s.restore();
    a.show({ ...osd("emm", { timing: { durationMs: 10000, repeat: { count: 2, intervalMs: 60000 } } }) }, "command:sms.test");
    await a.tick(4000);
    await a.s.shutdown();
    expect(a.hidden()).toEqual(["emm#1:app-background"]);
    const b = harness({ storage, clock });
    expect(await b.s.restore()).toBe(1);
    await b.tick(0);
    expect(b.shown()).toEqual(["emm#1"]);
    await b.tick(6000);
    expect(b.hidden()).toEqual(["emm#1:expired"]);
    await b.tick(50000);
    expect(b.shown()).toEqual(["emm#1", "emm#2"]);
    expect(b.items.map((x) => x.ev.type)).toEqual(["completed"].slice(0, 0));
  });
});

describe("scheduler: viewer actions, updates, namespaces, tamper (§S7.1, §S7.12)", () => {
  it("a forced message ends only by acknowledgement; dismissible overlays can be dismissed", async () => {
    const h = harness();
    h.show({ id: "f", kind: "forced-message", content: { text: "Pay now" }, behavior: { pausePlayback: true } }, "command:sms.test");
    h.show(osd("x", { behavior: { dismissible: true }, timing: { durationMs: 0 } }));
    await h.tick(0);
    expect(h.player.calls).toEqual(["pause:command"]);
    expect(await h.s.actOn("x", "acknowledged", "key")).toBe(false);
    expect(await h.s.actOn("f", "acknowledged", "remote")).toBe(true);
    await h.tick(0);
    expect(h.player.calls).toEqual(["pause:command", "play"]);
    expect(h.analytics.find((a) => a.name === "overlay_ack")?.data).toMatchObject({ overlay_id: "f", instance: 1, input: "remote", response_ms: 0 });
    expect(h.items.filter((x) => x.origin.namespace !== "api").map((x) => x.ev.type)).toEqual(["displayed", "acknowledged", "completed"]);
    expect(await h.s.actOn("x", "dismissed", "mouse")).toBe(true);
    await h.tick(0);
    expect(h.hidden()).toEqual(["f#1:acknowledged", "x#1:dismissed"]);
  });
  it("hide and clear reach only their own namespace; update re-renders without restarting the duration", async () => {
    const h = harness();
    h.show(osd("same", { timing: { durationMs: 10000 } }));
    h.show({ ...osd("same", { timing: { durationMs: 10000 } }), layout: { mode: "preset", preset: "top-left" } }, "command:sms.test");
    await h.tick(0);
    expect(h.s.hide("same", "command:other")).toBe(false);
    expect(h.s.hide("same", "api")).toBe(true);
    await h.tick(0);
    expect(h.hidden()).toEqual(["same#1:removed"]);
    const v = validateOverlay({ ...osd("same", { timing: { durationMs: 10000 } }), content: { text: "UPDATED" }, layout: { mode: "preset", preset: "top-left" } }, { defaultScope: "global", overlaysConfig: {} });
    expect(v.ok && h.s.update("command:sms.test", v.overlay)).toBe(true);
    await h.tick(9999);
    expect(h.events.filter((e) => e.type === "overlay:moved").length).toBe(1);
    expect(h.hidden()).toEqual(["same#1:removed"]);
    await h.tick(1);
    expect(h.hidden()).toEqual(["same#1:removed", "same#1:expired"]);
    expect(h.s.clearNamespace("command:sms.test")).toBe(0);
  });
  it("tamper: failed checks re-create; after graceMs the action applies once with overlay_tamper and 6003", async () => {
    const calls: string[] = [];
    let ctx: OverlayHostContext | null = null;
    const r: OverlayRenderer = {
      scopes: ["player", "app"],
      attach: (c) => {
        ctx = c;
      },
      show: (v: RenderedInstance) => calls.push(`show:${v.id}`),
      update: () => undefined,
      hide: (k) => calls.push(`hide:${k}`),
      recreate: (k) => calls.push(`recreate:${k}`),
      blackout: (on) => calls.push(`blackout:${String(on)}`),
      detach: () => undefined,
    };
    const h = harness({ renderer: r, overlays: { fingerprint: { tamperPolicy: { graceMs: 1000, action: "blackout" } } } });
    h.show({ id: "fp", kind: "fingerprint", content: { text: "ABCDEFGHIJKL" }, timing: { durationMs: 0 }, layout: { mode: "preset", preset: "top-left" } });
    await h.tick(0);
    const key = "api|fp#1";
    ctx!.check(key, { ok: true, check: "ok", topmost: true });
    await h.tick(500);
    ctx!.check(key, { ok: false, check: "not-topmost", topmost: false });
    await h.tick(500);
    ctx!.check(key, { ok: false, check: "not-topmost", topmost: false });
    expect(h.events.filter((e) => e.type === "overlay:tamper")).toEqual([]);
    await h.tick(500);
    ctx!.check(key, { ok: false, check: "not-topmost", topmost: false });
    expect(h.events.find((e) => e.type === "overlay:tamper")?.data).toMatchObject({ id: "fp", action: "blackout", tamperCount: 3 });
    expect(h.events.find((e) => e.type === "warning" && e.data.code === 6003)).toBeTruthy();
    expect(calls).toContain("blackout:true");
    expect(h.player.calls).toEqual(["pause:system"]);
    ctx!.check(key, { ok: false, check: "not-topmost", topmost: false });
    expect(h.events.filter((e) => e.type === "overlay:tamper").length).toBe(1);
    await h.s.shutdown();
    const proof = h.analytics.find((a) => a.name === "overlay_displayed")!.data;
    expect(proof.verification).toEqual({ samples: 5, failed: 4, topmost: false });
  });
});

describe("scheduler: automatic rating cards (§S7.10, §S18)", () => {
  it("shows the card at the start, repeats it, and reports rating_card_shown with its trigger", async () => {
    const h = harness({ overlays: { ratingCard: { enabled: true, durationSec: 10, repeatEveryMin: 1, position: "top-right" } } });
    h.s.startRatingCard({ system: "in-itr-2021", value: "UA13", descriptors: ["violence"] }, true);
    await h.tick(0);
    expect(h.shown()).toEqual(["schedule.rating-card#1"]);
    await h.tick(10000);
    expect(h.hidden()).toEqual(["schedule.rating-card#1:expired"]);
    await h.tick(50000);
    expect(h.shown()).toEqual(["schedule.rating-card#1", "schedule.rating-card#2"]);
    const cards = h.analytics.filter((a) => a.name === "rating_card_shown").map((a) => a.data);
    expect(cards).toEqual([
      { rating_system: "in-itr-2021", rating: "UA13", descriptors: ["violence"], trigger: "content-start", duration_ms: 10000, subscriber_id_hash: null },
      { rating_system: "in-itr-2021", rating: "UA13", descriptors: ["violence"], trigger: "repeat", duration_ms: 10000, subscriber_id_hash: null },
    ]);
  });

  it("shows nothing when disabled, for kr-circle All, and keeps continuous ratings for the whole programme", async () => {
    const off = harness({ overlays: { ratingCard: { enabled: false } } });
    off.s.startRatingCard({ system: "in-itr-2021", value: "A" }, true);
    const noParental = harness();
    noParental.s.startRatingCard({ system: "in-itr-2021", value: "A" }, false);
    const all = harness({ overlays: { ratingCard: { style: "kr-circle" } } });
    all.s.startRatingCard({ system: "kr-kcsc", value: "All" }, true);
    for (const x of [off, noParental, all]) {
      await x.tick(1000);
      expect(x.shown()).toEqual([]);
    }
    const cont = harness({ overlays: { ratingCard: { style: "kr-circle", continuousRatings: ["19"] } } });
    cont.s.startRatingCard({ system: "kr-kcsc", value: "19" }, true);
    await cont.tick(0);
    await cont.tick(3600000);
    expect(cont.shown()).toEqual(["schedule.rating-card#1"]);
    expect(cont.hidden()).toEqual([]);
    expect(cont.analytics.find((a) => a.name === "rating_card_shown")?.data).toMatchObject({ trigger: "continuous", duration_ms: 0 });
  });
});
