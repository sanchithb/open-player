import { describe, expect, it } from "vitest";
import { EngineError } from "../src/engine/emitter.js";
import type { EngineFactory, EngineLoadRequest, EngineLoadResult } from "../src/engine/types.js";
import { getPlayerInternals } from "../src/player/player.js";
import { ScriptedEngine, scriptedEngineFactory } from "../src/testing/index.js";
import { codeOf, rig, thrownCode } from "./player-helpers.js";

const SRC = { url: "https://media.example.com/vod/bbb/manifest.mpd", type: "dash" as const, contentId: "bbb" };

class FailingEngine extends ScriptedEngine {
  constructor(id: string, private readonly code: number) {
    super({ id });
  }
  override async load(req: EngineLoadRequest): Promise<EngineLoadResult> {
    await super.load(req);
    throw new EngineError(this.code, `${this.id} cannot play this`, { platformCode: `test:${this.code}` });
  }
}

class BlockedEngine extends ScriptedEngine {
  refusals = 0;
  constructor(private readonly refuse: number) {
    super({ id: "blocked" });
  }
  override async play(): Promise<void> {
    await super.play();
    if (this.refusals < this.refuse) {
      this.refusals++;
      throw Object.assign(new Error("play() denied"), { name: "NotAllowedError" });
    }
  }
}

const factory = (e: ScriptedEngine, canPlay = 1): EngineFactory => ({ ...scriptedEngineFactory(e), canPlay: () => canPlay });

describe("Player facade: lifecycle (§S3 via createPlayer)", () => {
  it("load() resolves at ready; events in transition order; getters reflect the source", async () => {
    const r = await rig();
    const load = r.player.load(SRC);
    await r.settle();
    expect(r.player.state).toBe("loading");
    expect(r.engine.log.some((c) => c.startsWith("load("))).toBe(true);
    r.ready({ audio: [{ id: "a-en", language: "en" }] });
    await expect(load).resolves.toBeUndefined();
    expect(r.player.state).toBe("ready");
    expect(r.types((t) => ["statechange", "loadstart", "loaded"].includes(t))).toEqual(["statechange", "loadstart", "statechange", "loaded"]);
    expect(r.player.getDuration()).toBe(600);
    expect(r.player.isLive()).toBe(false);
    expect(r.player.getVideoTracks()).toEqual([expect.objectContaining({ id: "v1", width: 1920, height: 1080, bitrateKbps: 5000 })]);
    expect(r.player.getAudioTracks()).toEqual([expect.objectContaining({ id: "a-en", language: "en", active: true })]);
    expect(r.player.getStats()).toMatchObject({ engine: "scripted", format: "dash", state: "ready", rebufferCount: 0 });
  });

  it("play() in ready goes through startup buffering to playing on the first frame", async () => {
    const r = await rig();
    void r.player.load(SRC);
    await r.settle();
    r.ready();
    const play = r.player.play();
    expect(r.player.state).toBe("buffering");
    r.inject({ type: "firstframe" }, { type: "timeupdate", position: 0.1 });
    await expect(play).resolves.toBeUndefined();
    expect(r.player.state).toBe("playing");
    expect(r.events.find((e) => e.type === "play")?.data).toEqual({ intent: "api" });
  });

  it("calls in idle reject 9010; every call after destroy() rejects or throws 9010", async () => {
    const r = await rig();
    expect(await codeOf(r.player.play())).toBe(9010);
    expect(thrownCode(() => r.player.selectAudioTrack("x"))).toBe(9010);
    await r.player.destroy();
    expect(r.player.state).toBe("destroyed");
    expect(await codeOf(r.player.load(SRC))).toBe(9010);
    expect(thrownCode(() => r.player.getPosition())).toBe(9010);
    expect(thrownCode(() => r.player.config.get())).toBe(9010);
    expect(thrownCode(() => r.player.on("statechange", () => undefined))).toBe(9010);
    await expect(r.player.destroy()).resolves.toBeUndefined();
    expect(r.types((t) => t === "destroyed")).toEqual(["destroyed"]);
  });

  it("an error that rejects a call carries the session in which the call was made (§S13.1)", async () => {
    const r = await rig();
    const internals = getPlayerInternals(r.player)!;
    const loadA = r.player.load(SRC);
    await r.settle();
    const sessionA = internals.sessionId();
    const loadB = r.player.load({ ...SRC, contentId: "sintel" });
    await r.settle();
    const sessionB = internals.sessionId();
    expect(sessionA).toEqual(expect.any(String));
    expect(sessionB).not.toBe(sessionA);
    const ea = (await loadA.then(() => null, (e: unknown) => e)) as { code: number; sessionId: string | null; supportCode: string };
    expect(ea).toMatchObject({ code: 9009, sessionId: sessionA });
    expect(ea.supportCode).toMatch(/^OP-9009-[A-Z2-7]{4}$/);
    r.ready();
    await loadB;
    const play = r.player.play();
    await r.player.destroy();
    expect(await play.then(() => null, (e: unknown) => e)).toMatchObject({ code: 9009, sessionId: sessionB });
  });

  it("events of an older generation are discarded (§S3 rule 14)", async () => {
    const r = await rig();
    void r.player.load(SRC).catch(() => undefined);
    await r.settle();
    const first = getPlayerInternals(r.player)!.generation;
    void r.player.load({ ...SRC, contentId: "sintel" });
    await r.settle();
    const before = getPlayerInternals(r.player)!.engineEventCounts();
    r.engine.inject([{ type: "manifestloaded", durationSec: 1 }], first);
    expect(getPlayerInternals(r.player)!.engineEventCounts().discarded).toBe(before.discarded + 1);
    expect(r.player.state).toBe("loading");
  });
});

describe("SourceResolver and engine fallback (§S5, 2002)", () => {
  it("tries the next engine of playback.engine when one fails with 2002", async () => {
    const bad = new FailingEngine("bad", 2002);
    const good = new ScriptedEngine({ id: "good" });
    const r = await rig({ engines: [factory(bad), factory(good)], config: { playback: { engine: { default: ["bad", "good"] } } }, engine: good });
    const load = r.player.load(SRC);
    await r.settle();
    expect(bad.log.some((c) => c.startsWith("load("))).toBe(true);
    expect(getPlayerInternals(r.player)!.activeEngine()?.id).toBe("good");
    r.ready();
    await expect(load).resolves.toBeUndefined();
    expect(r.player.getStats().engine).toBe("good");
  });

  it("resolves playback.engine with the key chain and honours Source.engine", async () => {
    const a = new ScriptedEngine({ id: "alpha" });
    const b = new ScriptedEngine({ id: "beta" });
    const r = await rig({ engines: [factory(a), factory(b)], config: { playback: { engine: { default: "alpha", desktop: "beta" } } }, engine: a });
    void r.player.load(SRC);
    await r.settle();
    expect(getPlayerInternals(r.player)!.activeEngine()?.id).toBe("beta");
    void r.player.load({ ...SRC, engine: "alpha" });
    await r.settle();
    expect(getPlayerInternals(r.player)!.activeEngine()?.id).toBe("alpha");
  });

  it("auto orders engines by canPlay preference and fails with 2002 when none can play", async () => {
    const low = new ScriptedEngine({ id: "low" });
    const high = new ScriptedEngine({ id: "high" });
    const r = await rig({ engines: [factory(low, 10), factory(high, 50)], engine: high });
    void r.player.load(SRC);
    await r.settle();
    expect(getPlayerInternals(r.player)!.activeEngine()?.id).toBe("high");
    const none = await rig({ engines: [factory(new ScriptedEngine({ id: "nope" }), 0)] });
    const load = none.player.load(SRC);
    expect(await codeOf(load)).toBe(2002);
    expect(none.player.state).toBe("error");
    expect(none.events.find((e) => e.type === "error")?.data).toMatchObject({ code: 2002, severity: "fatal" });
  });
});

describe("tracks and preferences (§S4.7 playback.*)", () => {
  const audio = [
    { id: "a-hi", language: "hin" },
    { id: "a-en", language: "en-GB", default: true },
    { id: "a-en-ad", language: "en", kind: "description" },
  ];
  const text = [
    { id: "t-en", language: "en", kind: "subtitles" },
    { id: "t-hi-forced", language: "hi", forced: true },
    { id: "t-fr", language: "fr", kind: "captions" },
  ];

  it("selects the preferred audio language (main before description) and the forced track of that language", async () => {
    const r = await rig({ config: { playback: { preferredAudioLanguages: ["hi", "en"], textTrackDefault: "forced-only" } } });
    void r.player.load(SRC);
    await r.settle();
    r.ready({ audio, text });
    expect(r.player.getAudioTracks().find((t) => t.active)?.id).toBe("a-hi");
    expect(r.player.getTextTracks().find((t) => t.active)?.id).toBe("t-hi-forced");
    expect(r.engine.log).toContain('selectAudio("a-hi")');
    expect(r.engine.log).toContain('selectText("t-hi-forced")');
  });

  it("textTrackDefault on picks the preferred subtitle language; off selects none; user choices emit change events", async () => {
    const r = await rig({ config: { playback: { preferredAudioLanguages: ["en"], preferredTextLanguages: ["fr"], textTrackDefault: "on" } } });
    void r.player.load(SRC);
    await r.settle();
    r.ready({ audio, text });
    expect(r.player.getAudioTracks().find((t) => t.active)?.id).toBe("a-en");
    expect(r.player.getTextTracks().find((t) => t.active)?.id).toBe("t-fr");
    r.player.selectTextTrack(null);
    r.player.selectAudioTrack("a-en-ad");
    expect(r.types((t) => t.endsWith("trackchange"))).toEqual(["texttrackchange", "audiotrackchange"]);
    expect(r.player.getTextTracks().some((t) => t.active)).toBe(false);
    expect(thrownCode(() => r.player.selectAudioTrack("nope"))).toBe(9010);
    const off = await rig({ config: { playback: { textTrackDefault: "off" } } });
    void off.player.load(SRC);
    await off.settle();
    off.ready({ audio, text });
    expect(off.player.getTextTracks().some((t) => t.active)).toBe(false);
  });

  it("forced subtitles follow every audio switch until the user picks a text track, off included (§S15.1)", async () => {
    const tracks = {
      audio: [{ id: "a-en", language: "en", default: true }, { id: "a-hi", language: "hi", kind: "dub" }],
      text: [{ id: "t-en", language: "en", kind: "subtitles" }, { id: "t-en-forced", language: "en", forced: true }, { id: "t-hi-forced", language: "hi", forced: true }],
    };
    const r = await rig({ config: { playback: { textTrackDefault: "forced-only" } } });
    void r.player.load(SRC);
    await r.settle();
    r.ready(tracks);
    expect(r.player.getTextTracks().find((t) => t.active)?.id).toBe("t-en-forced");
    r.player.selectAudioTrack("a-hi");
    expect(r.types((t) => t.endsWith("trackchange"))).toEqual(["audiotrackchange", "texttrackchange"]);
    expect(r.events.find((e) => e.type === "texttrackchange")?.data).toMatchObject({ from: { id: "t-en-forced", forced: true }, to: { id: "t-hi-forced", language: "hi", forced: true, active: true } });
    expect(r.engine.log.at(-1)).toBe('selectText("t-hi-forced")');
    expect(r.player.getTextTracks().find((t) => t.active)?.id).toBe("t-hi-forced");
    r.player.selectAudioTrack("a-en");
    expect(r.player.getTextTracks().find((t) => t.active)?.id).toBe("t-en-forced");
    // the user turns text off: later audio switches leave it off
    r.player.selectTextTrack(null);
    const n = r.events.length;
    r.player.selectAudioTrack("a-hi");
    expect(r.events.slice(n).map((e) => e.type)).toEqual(["audiotrackchange"]);
    expect(r.player.getTextTracks().some((t) => t.active)).toBe(false);
  });

  it("selection changes made by the engine after loaded emit audiotrackchange/texttrackchange", async () => {
    const audio = [{ id: "a-en", language: "en", default: true, active: true }, { id: "a-hi", language: "hi" }];
    const r = await rig({ config: { playback: { textTrackDefault: "forced-only" } } });
    void r.player.load(SRC);
    await r.settle();
    r.ready({ audio, text: [{ id: "t-en", language: "en", kind: "subtitles" }] });
    expect(r.player.getTextTracks().some((t) => t.active)).toBe(false);
    // a forced English track appears in a later list: the automatic choice takes it
    r.inject({ type: "tracks", text: [{ id: "t-en", language: "en", kind: "subtitles" }, { id: "t-en-forced", language: "en", forced: true }] });
    expect(r.events.filter((e) => e.type === "texttrackchange").map((e) => e.data)).toEqual([expect.objectContaining({ from: null, to: expect.objectContaining({ id: "t-en-forced" }) })]);
  });

  it("variantchange emits videoqualitychange and marks the rendered variant", async () => {
    const r = await rig();
    void r.player.load(SRC);
    await r.settle();
    r.ready({ video: [{ id: "v1", width: 1280, height: 720 }, { id: "v2", width: 1920, height: 1080 }] });
    r.inject({ type: "variantchange", from: null, to: { id: "v2", width: 1920, height: 1080 }, reason: "startup" });
    expect(r.events.find((e) => e.type === "videoqualitychange")?.data).toMatchObject({ from: null, to: { id: "v2" }, reason: "startup" });
    expect(r.player.getVideoTracks().find((t) => t.active)?.id).toBe("v2");
  });

  it("setAbrConstraints intersects with the configuration caps", async () => {
    const r = await rig({ config: { streaming: { abr: { maxHeight: 1080, maxBitrateKbps: 8000 } } } });
    void r.player.load(SRC);
    await r.settle();
    r.player.setAbrConstraints({ maxHeight: 720, maxBitrateKbps: 12000 });
    const last = r.engine.commands.filter((c) => c.cmd === "setAbrConstraints").pop()!;
    expect(last.args[0]).toMatchObject({ maxHeight: 720, maxBitrateKbps: 8000 });
  });
});

describe("error pipeline (§S13)", () => {
  it("fatal engine errors move to error with a namespaced platformCode and a support code; recoverable ones are warnings", async () => {
    const r = await rig();
    void r.player.load(SRC).catch(() => undefined);
    await r.settle();
    r.ready();
    r.inject({ type: "error", code: 3001, platformCode: "mediaerror:3", fatal: false, message: "decode glitch" });
    expect(r.player.state).toBe("ready");
    expect(r.events.find((e) => e.type === "warning")?.data).toMatchObject({ code: 3001, severity: "recoverable", platformCode: "mediaerror:3" });
    r.inject({ type: "error", code: 2009, platformCode: "test:404", httpStatus: 404, fatal: true, message: "gone" });
    expect(r.player.state).toBe("error");
    const err = r.events.find((e) => e.type === "error")!.data;
    expect(err).toMatchObject({ code: 2009, severity: "fatal", platformCode: "test:404", httpStatus: 404, retryable: false, attempts: 0, userMessageKey: "error.generic" });
    expect(String(err.supportCode)).toMatch(/^OP-2009-[A-Z2-7]{4}$/);
    expect(r.engine.log).toContain("unload()");
  });

  it("maps native errors with the shared table through EngineServices.mapError", async () => {
    let mapped: unknown = null;
    const probe = new ScriptedEngine({ id: "probe" });
    const orig = probe.attach.bind(probe);
    probe.attach = async (v, s) => {
      await orig(v, s);
      mapped = [s.mapError({ source: "web-mediaerror", platformCode: "mediaerror:2" }), s.mapError({ source: "web-mediaerror", platformCode: "mediaerror:1" }), s.mapError({ source: "web-mediaerror", platformCode: "mediaerror:9", httpStatus: 451 })];
    };
    const r = await rig({ engines: [factory(probe)], engine: probe });
    void r.player.load(SRC);
    await r.settle();
    expect(mapped).toEqual([
      { code: 1002, severity: "recoverable", via: "row", rule: "mediaerror-network" },
      { code: null, severity: "warning", via: "row", rule: "mediaerror-aborted" },
      { code: 1008, severity: "fatal", via: "common", rule: "http-451-geo" },
    ]);
  });

  it("playback.autoRetry reloads after delayMs at the last position and stops after maxAttempts (§S13.4)", async () => {
    const r = await rig({ config: { playback: { autoRetry: { maxAttempts: 1, delayMs: [500] } } } });
    void r.player.load(SRC).catch(() => undefined);
    await r.settle();
    r.ready();
    void r.player.play().catch(() => undefined);
    r.inject({ type: "firstframe" }, { type: "timeupdate", position: 42 });
    r.inject({ type: "error", code: 1002, fatal: true, httpStatus: 503, message: "segment 503" });
    expect(r.player.state).toBe("error");
    await r.advance(499);
    expect(r.player.state).toBe("error");
    await r.advance(1);
    expect(r.player.state).toBe("loading");
    const loads = r.engine.commands.filter((c) => c.cmd === "load");
    expect(loads[1]!.args[1]).toBe(42);
    expect(r.events.filter((e) => e.type === "play").map((e) => e.data.intent)).toEqual(["api", "auto"]);
    await r.settle();
    r.ready();
    r.inject({ type: "error", code: 1002, fatal: true, message: "again" });
    const errors = r.events.filter((e) => e.type === "error");
    expect(errors.map((e) => e.data.attempts)).toEqual([0, 1]);
    expect(errors[1]!.data.sessionId).toBe(errors[0]!.data.sessionId);
    await r.advance(5000);
    expect(r.player.state).toBe("error");
  });

  it("playback.autoplay muted-fallback: the first refusal mutes and retries; a second refusal pauses with 9005", async () => {
    const engine = new BlockedEngine(2);
    const r = await rig({ config: { playback: { autoplay: "muted-fallback" } }, engines: [factory(engine)], engine });
    const load = r.player.load(SRC);
    await r.settle();
    r.ready();
    await load;
    await r.settle();
    expect(r.player.isMuted()).toBe(true);
    expect(r.events.filter((e) => e.type === "warning").map((e) => e.data.code)).toEqual([9005, 9005]);
    expect(r.types((t) => t === "volumechange")).toEqual(["volumechange"]);
    expect(r.player.state).toBe("paused");
    const once = new BlockedEngine(1);
    const ok = await rig({ config: { playback: { autoplay: "muted-fallback" } }, engines: [factory(once)], engine: once });
    void ok.player.load(SRC);
    await ok.settle();
    ok.ready();
    await ok.settle();
    expect(ok.player.isMuted()).toBe(true);
    expect(ok.player.state).toBe("buffering");
  });
});

describe("sub-APIs, diagnostics and config (§S2.1)", () => {
  it("sub-APIs outside P1–P3 reject or throw 9002 with their phase; ui is null", async () => {
    const r = await rig();
    expect(r.player.drm.getKeySystem()).toBeNull();
    expect(r.player.drm.getSecurityLevel()).toBeNull();
    expect(await codeOf(r.player.drm.listOfflineLicenses())).toBe(9002);
    expect(await codeOf(r.player.drm.removeOfflineLicense("x"))).toBe(9002);
    expect(await codeOf(r.player.commands.connect())).toBe("resolved");
    expect(r.player.commands.status()).toMatchObject({ enabled: false, connected: false, pendingAcks: 0 });
    expect(thrownCode(() => r.player.timeline.addMarker({}))).toBe(9002);
    expect(await codeOf(r.player.thumbnails.get(1))).toBe(9002);
    expect(await codeOf(r.player.ads.skip())).toBe(9002);
    expect(thrownCode(() => r.player.analytics.track("x"))).toBe(9002);
    expect(thrownCode(() => r.player.captions.getStyle())).toBe(9002);
    expect(await codeOf(r.player.liveTv.zap("next"))).toBe(9002);
    expect(await codeOf(r.player.offline.list())).toBe(9002);
    expect(await codeOf(r.player.overlays.update("x", {}))).toBe(6004);
    expect(thrownCode(() => r.player.diagnostics.setStatsOverlay(true))).toBe(9002);
    expect(r.player.ui).toBeNull();
    expect(r.types((t) => t === "warning" || t === "error")).toEqual([]);
    await expect(r.player.analytics.flush()).rejects.toThrow(/P4 \(WEB-4\)/);
  });

  it("uploadLogs() rejects 9002 without logging.remote.url and posts a bundle with one", async () => {
    const r = await rig({ config: { logging: { level: "debug", redact: ["token"] } } });
    expect(await codeOf(r.player.diagnostics.uploadLogs())).toBe(9002);
    r.player.config.configure({ logging: { remote: { url: "https://logs.example.com/v1/bundles" } } });
    r.http.addRoutes([{ match: { method: "POST", url: "https://logs.example.com/v1/bundles" }, respond: { json: { ticketId: "T-1" } } }]);
    await expect(r.player.diagnostics.uploadLogs({ ticket: "case-9" })).resolves.toEqual({ ticketId: "T-1" });
    const body = JSON.parse(r.http.captured.at(-1)!.body!);
    expect(body).toMatchObject({ schema: "openplayer.diagnostics/1.0", trigger: "api", ticket: "case-9" });
    expect(Array.isArray(body.logs)).toBe(true);
  });

  it("logs are redacted, levelled and kept in the ring buffer", async () => {
    const r = await rig({ config: { logging: { level: "info", redact: ["token", "authorization"] } } });
    const l = getPlayerInternals(r.player)!.logger;
    l.log("info", "net", "GET https://cdn.example.com/a.mpd?hdnts=abc&token=s3cret&x=1", { headers: { Authorization: "Bearer x" }, body: new Uint8Array([1, 2, 3]) });
    l.log("debug", "net", "dropped");
    const logs = r.player.diagnostics.getLogs(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]!.msg).toBe("GET https://cdn.example.com/a.mpd?hdnts=abc&token=[redacted]&x=1");
    expect(logs[0]!.data).toMatchObject({ headers: { Authorization: "[redacted]" }, body: { size: 3 } });
    expect(logs[0]!.player_id).toBe(r.player.id);
    r.player.diagnostics.setLogLevel("debug");
    l.log("debug", "net", "kept");
    expect(r.player.diagnostics.getLogs(1)[0]!.msg).toBe("kept");
  });

  it("configure() applies hot keys, emits config:updated and reports locked keys", async () => {
    const r = await rig({ config: { security: { lockedKeys: ["/streaming/abr/maxHeight"] } } });
    const res = r.player.config.configure({ streaming: { abr: { maxHeight: 720, maxBitrateKbps: 3000 } } });
    expect(res.rejected).toEqual([{ pointer: "/streaming/abr/maxHeight", code: 7006, reason: "locked:/streaming/abr/maxHeight" }]);
    expect(r.types((t) => t.startsWith("config:"))).toEqual(["config:updated"]);
    expect(r.player.config.getLocks()).toContain("/streaming/abr/maxHeight");
  });

  it("rate, volume and mute changes emit events once and reach the engine", async () => {
    const r = await rig();
    r.player.setPlaybackRate(1.5);
    r.player.setPlaybackRate(1.5);
    r.player.setVolume(0.4);
    r.player.setMuted(true);
    expect(r.types((t) => t === "ratechange" || t === "volumechange")).toEqual(["ratechange", "volumechange", "volumechange"]);
    expect(thrownCode(() => r.player.setPlaybackRate(0))).toBe(9010);
    void r.player.load(SRC);
    await r.settle();
    const load = r.engine.commands.find((c) => c.cmd === "load");
    expect(load).toBeDefined();
    expect(r.engine.snapshot()).toMatchObject({ rate: 1.5, volume: 0.4, muted: true });
  });

  it("a configuration naming an unregistered plugin fails create() with 7007; registered plugins are set up", async () => {
    await expect(rig({ config: { plugins: [{ id: "auth", name: "drm-auth" }] } })).rejects.toMatchObject({ code: 7007, severity: "fatal" });
    const seen: unknown[] = [];
    const r = await rig({ config: { plugins: [{ id: "auth", name: "drm-auth", options: { merchant: "m" } }] }, create: { plugins: [{ name: "drm-auth", setup: (ctx) => void seen.push([ctx.id, ctx.options]) }] } });
    expect(seen).toEqual([["auth", { merchant: "m" }]]);
    expect(r.player.state).toBe("idle");
  });
});
