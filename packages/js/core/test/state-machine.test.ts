import { describe, expect, it } from "vitest";
import { VirtualClock } from "../src/clock/virtual-clock.js";
import { ErrorCatalogue, errorFactory } from "../src/errors/error.js";
import { PlaybackStateMachine, type StateMachineSettings } from "../src/state/state-machine.js";

function setup(over: Partial<StateMachineSettings> = {}) {
  const clock = new VirtualClock(Date.UTC(2026, 11, 18, 10));
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const engine: string[] = [];
  const settings: StateMachineSettings = { autoplay: false, stallWatchdogMs: 2000, stallMaxRecoveries: 3, startPosition: null, ...over };
  const sm = new PlaybackStateMachine({
    clock,
    settings: () => settings,
    makeError: errorFactory(new ErrorCatalogue()),
    emit: (type, data) => events.push({ type, data }),
    engine: {
      load: (r) => engine.push(`load(${r.generation},${r.startPosition})`),
      play: () => engine.push("play"),
      pause: () => engine.push("pause"),
      seek: (t) => engine.push(`seek(${t})`),
      recover: (step, n) => engine.push(`recover(${step},${n})`),
      unload: () => engine.push("unload"),
    },
  });
  const emit = (type: string, data: Record<string, unknown> = {}, generation = sm.generation) => sm.handleEngineEvent({ type, generation, ...data });
  const ready = () => {
    emit("manifestloaded", { durationSec: 600, isLive: false });
    emit("tracks", { video: [{ id: "v1", width: 1920, height: 1080 }], audio: [], text: [] });
  };
  const types = () => events.map((e) => e.type);
  const states = () => events.filter((e) => e.type === "statechange").map((e) => e.data.to);
  const settle = () => new Promise((r) => setImmediate(r));
  return { clock, sm, events, engine, emit, ready, types, states, settle, settings };
}

const code = (p: Promise<unknown>) => p.then(() => "resolved", (e: { code: number }) => e.code);

describe("lifecycle (§S3 rules 9–14)", () => {
  it("autoplay off: load() resolves at ready and the player stays in ready", async () => {
    const t = setup();
    const load = t.sm.load({ url: "https://x/a.mpd" });
    expect(t.sm.state).toBe("loading");
    t.ready();
    await expect(load).resolves.toBeUndefined();
    expect(t.sm.state).toBe("ready");
    expect(t.types()).toEqual(["statechange", "loadstart", "statechange", "loaded"]);
    expect(t.engine).toEqual(["load(1,null)"]);
  });

  it("autoplay on: intent at load(), buffering(startup) at ready, playing at first frame", async () => {
    const t = setup({ autoplay: true });
    void t.sm.load({ url: "u" });
    expect(t.sm.snapshot()).toEqual({ state: "loading", context: "content", isStarting: true, position: 0, generation: 1 });
    t.clock.advance(300);
    t.ready();
    expect(t.sm.state).toBe("buffering");
    t.clock.advance(200);
    t.emit("firstframe");
    expect(t.sm.state).toBe("playing");
    expect(t.types()).toEqual(["statechange", "loadstart", "play", "statechange", "loaded", "statechange", "buffering", "firstframe", "bufferingend", "statechange", "playing"]);
    expect(t.events.find((e) => e.type === "firstframe")!.data).toEqual({ startupMs: 500 });
    expect(t.events.find((e) => e.type === "buffering")!.data).toEqual({ cause: "startup" });
  });

  it("calls in idle reject with 9010 (play, seek) and unload resolves", async () => {
    const t = setup();
    expect(await code(t.sm.play())).toBe(9010);
    expect(await code(t.sm.seek(10))).toBe(9010);
    expect(await code(t.sm.unload())).toBe("resolved");
    expect(() => t.sm.pause()).not.toThrow();
    expect(t.events).toEqual([]);
  });

  it("replacing the source rejects the pending load with 9009 and increments the generation", async () => {
    const t = setup();
    const first = t.sm.load({ url: "a" });
    const second = t.sm.load({ url: "b" });
    expect(await code(first)).toBe(9009);
    expect(t.sm.generation).toBe(2);
    expect(t.states()).toEqual(["loading", "stopped", "loading"]);
    t.ready();
    expect(await code(second)).toBe("resolved");
  });

  it("late events of an old generation are discarded", async () => {
    const t = setup();
    void t.sm.load({ url: "a" });
    void t.sm.load({ url: "b" }).catch(() => undefined);
    expect(t.emit("manifestloaded", { durationSec: 10 }, 1)).toBe(false);
    expect(t.emit("tracks", {}, 1)).toBe(false);
    expect(t.sm.state).toBe("loading");
    t.ready();
    expect(t.sm.state).toBe("ready");
  });

  it("unload() rejects pending promises with 9009 and discards later events; destroy twice resolves", async () => {
    const t = setup();
    const load = t.sm.load({ url: "a" });
    const play = t.sm.play();
    await t.sm.unload();
    expect(await code(load)).toBe(9009);
    expect(await code(play)).toBe(9009);
    expect(t.sm.state).toBe("stopped");
    expect(t.emit("manifestloaded", {})).toBe(false);
    await t.sm.destroy();
    await t.sm.destroy();
    expect(t.sm.state).toBe("destroyed");
    expect(await code(t.sm.load({ url: "c" }))).toBe(9010);
    expect(() => t.sm.pause()).toThrow(expect.objectContaining({ code: 9010 }));
  });
});

describe("buffering rules (§S3 rules 1–4)", () => {
  async function playing(over: Partial<StateMachineSettings> = {}) {
    const t = setup(over);
    void t.sm.load({ url: "u" });
    t.ready();
    const play = t.sm.play();
    t.emit("firstframe");
    await play;
    t.events.length = 0;
    return t;
  }

  it("waiting during startup is startup, not rebuffering", async () => {
    const t = setup();
    void t.sm.load({ url: "u" });
    t.ready();
    void t.sm.play();
    t.emit("waiting");
    t.clock.advance(1000);
    expect(t.sm.state).toBe("buffering");
    expect(t.events.filter((e) => e.type === "buffering").map((e) => e.data.cause)).toEqual(["startup"]);
  });

  it("debounce: buffering only after waiting with no advance for 200 ms", async () => {
    const t = await playing();
    t.emit("timeupdate", { position: 1 });
    t.clock.advance(50);
    t.emit("waiting");
    t.clock.advance(149);
    expect(t.sm.state).toBe("playing");
    t.clock.advance(1);
    expect(t.sm.state).toBe("buffering");
    expect(t.events.find((e) => e.type === "buffering")!.data).toEqual({ cause: "rebuffer" });
    t.clock.advance(300);
    t.emit("timeupdate", { position: 1.25 });
    expect(t.sm.state).toBe("playing");
    expect(t.events.find((e) => e.type === "bufferingend")!.data).toEqual({ durationMs: 300, cause: "rebuffer" });
  });

  it("a position advance before 200 ms cancels the debounce", async () => {
    const t = await playing();
    t.emit("waiting");
    t.clock.advance(100);
    t.emit("timeupdate", { position: 0.5 });
    t.clock.advance(500);
    expect(t.sm.state).toBe("playing");
  });

  it("stall watchdog: buffering at 2000 ms, recovery ladder, recovered on progress", async () => {
    const t = await playing();
    t.clock.advance(1999);
    expect(t.sm.state).toBe("playing");
    t.clock.advance(1);
    expect(t.sm.state).toBe("buffering");
    expect(t.engine.slice(-1)).toEqual(["recover(gap-jump,1)"]);
    t.clock.advance(2000);
    expect(t.engine.slice(-1)).toEqual(["recover(nudge,2)"]);
    t.emit("timeupdate", { position: 0.1 });
    expect(t.sm.state).toBe("playing");
    expect(t.types()).toEqual(["statechange", "buffering", "stall:recovery", "stall:recovery", "timeupdate", "stall:recovered", "bufferingend", "statechange", "playing"]);
    expect(t.events.find((e) => e.type === "stall:recovered")!.data).toEqual({ step: "nudge", attempts: 2 });
  });

  it("stall watchdog: fatal 3005 after stallMaxRecoveries", async () => {
    const t = await playing();
    t.clock.advance(7999);
    expect(t.sm.state).toBe("buffering");
    t.clock.advance(1);
    expect(t.sm.state).toBe("error");
    expect(t.engine.filter((c) => c.startsWith("recover"))).toEqual(["recover(gap-jump,1)", "recover(nudge,2)", "recover(reload-segment,3)"]);
    expect(t.events.find((e) => e.type === "error")!.data).toMatchObject({ code: 3005, name: "STALL_UNRECOVERABLE", severity: "fatal" });
  });

  it("pause while buffering goes to paused; play with no data returns to buffering", async () => {
    const t = await playing();
    t.emit("waiting");
    t.clock.advance(200);
    expect(t.sm.state).toBe("buffering");
    t.clock.advance(100);
    t.sm.pause();
    expect(t.sm.state).toBe("paused");
    expect(t.events.find((e) => e.type === "bufferingend")!.data).toEqual({ durationMs: 100, cause: "rebuffer" });
    t.clock.advance(5000);
    expect(t.sm.state).toBe("paused");
    void t.sm.play();
    expect(t.sm.state).toBe("buffering");
    t.emit("timeupdate", { position: 0.25 });
    expect(t.sm.state).toBe("playing");
  });
});

describe("seek, ended and errors", () => {
  it("seek while paused ends in paused with latency", async () => {
    const t = setup();
    void t.sm.load({ url: "u" });
    t.ready();
    void t.sm.play();
    t.emit("firstframe");
    t.sm.pause();
    const s = t.sm.seek(120);
    expect(t.sm.state).toBe("seeking");
    t.clock.advance(80);
    t.emit("seeked", { position: 120 });
    expect(await code(s)).toBe("resolved");
    expect(t.sm.state).toBe("paused");
    expect(t.events.find((e) => e.type === "seeked")!.data).toEqual({ position: 120, latencyMs: 80 });
    expect(t.events.find((e) => e.type === "seeking")!.data).toEqual({ from: 0, to: 120, method: "api" });
  });

  it("a superseded seek rejects with 9009; seek before ready only records the start position", async () => {
    const t = setup();
    void t.sm.load({ url: "u" });
    expect(await code(t.sm.seek(30))).toBe("resolved");
    t.ready();
    void t.sm.play();
    expect(t.engine).toEqual(["load(1,null)", "seek(30)", "play"]);
    t.emit("firstframe");
    const a = t.sm.seek(100);
    const b = t.sm.seek(200);
    expect(await code(a)).toBe(9009);
    t.emit("seeked", { position: 200 });
    expect(await code(b)).toBe("resolved");
    expect(t.sm.state).toBe("playing");
    expect(t.events.filter((e) => e.type === "seeking" || e.type === "seeked").length).toBe(3);
  });

  it("ended only for VOD at position ≥ duration − 0.25 s", async () => {
    const t = setup();
    void t.sm.load({ url: "u" });
    t.ready();
    void t.sm.play();
    t.emit("firstframe");
    t.emit("timeupdate", { position: 599.5 });
    t.emit("ended");
    expect(t.sm.state).toBe("playing");
    t.emit("timeupdate", { position: 599.75 });
    t.emit("ended");
    expect(t.sm.state).toBe("ended");
    void t.sm.play();
    expect(t.sm.state).toBe("buffering");
    expect(t.engine.slice(-2)).toEqual(["seek(0)", "play"]);
    t.emit("timeupdate", { position: 0.25 });
    expect(t.sm.state).toBe("playing");
  });

  it("a fatal engine error rejects pending promises with that error; load() from error works", async () => {
    const t = setup();
    const load = t.sm.load({ url: "u" });
    t.emit("error", { code: 2009, platformCode: "media3:2004", fatal: true });
    expect(await code(load)).toBe(2009);
    expect(t.sm.state).toBe("error");
    expect(await code(t.sm.play())).toBe(9010);
    const again = t.sm.load({ url: "u" });
    expect(t.sm.state).toBe("loading");
    t.ready();
    expect(await code(again)).toBe("resolved");
  });

  it("recoverable engine errors never change state", async () => {
    const t = setup();
    void t.sm.load({ url: "u" });
    t.emit("error", { code: 1002, fatal: false });
    expect(t.sm.state).toBe("loading");
    expect(t.events.at(-1)).toMatchObject({ type: "warning", data: { code: 1002, severity: "recoverable" } });
  });
});
