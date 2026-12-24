/**
 * ShakaEngine against a scripted Shaka namespace and media element (no browser): end-of-media pause, variant
 * change reasons, start positions set before Shaka's playhead has started, and the configuration given to Shaka.
 */
import { describe, expect, it } from "vitest";
import { PlatformErrorMapper, VirtualClock, type EngineEvent, type EngineLoadRequest, type EngineServices, type PlatformServices } from "@openplayer/core";
import { ShakaEngine } from "../src/shaka-engine.js";
import { applyRetryPolicy } from "../src/retry.js";

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

class FakeVideo extends EventTarget {
  src = "";
  currentTime = 0;
  duration = NaN;
  muted = false;
  volume = 1;
  playbackRate = 1;
  paused = true;
  ended = false;
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  /** Positions written to currentTime, in order. */
  writes: number[] = [];
  constructor() {
    super();
    let t = 0;
    Object.defineProperty(this, "currentTime", {
      get: () => t,
      set: (x: number) => {
        t = x;
        this.writes.push(x);
      },
    });
  }
  canPlayType(): string {
    return "maybe";
  }
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  fire(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

type Variant = { id: number; active: boolean; width: number; height: number; bandwidth: number; videoBandwidth: number; videoId: number; audioId: number; audioLanguage: string; frameRate: number; label: string | null; videoLabel: string | null; codecs: string | null; videoCodec: string; hdr: null };
const variant = (id: number, height: number, bandwidth: number, active = false): Variant => ({
  id, active, width: Math.round((height * 16) / 9), height, bandwidth: bandwidth + 128_000, videoBandwidth: bandwidth, videoId: 10 + id, audioId: 1, audioLanguage: "en", frameRate: 30, label: "English", videoLabel: null, codecs: null, videoCodec: "avc1.64001f", hdr: null,
});

class FakeShakaPlayer extends EventTarget {
  static version = "v5.3.10";
  static isBrowserSupported(): boolean {
    return true;
  }
  static last: FakeShakaPlayer | null = null;
  configs: Array<Record<string, unknown>> = [];
  loads: Array<[string, number | null, string | null]> = [];
  variants: Variant[] = [];
  video: FakeVideo | null = null;
  /** Shaka's start time, applied at loadedmetadata like shaka.media.VideoWrapper. */
  startTime = 0;
  constructor() {
    super();
    FakeShakaPlayer.last = this;
  }
  async attach(v: FakeVideo): Promise<void> {
    this.video = v;
  }
  getNetworkingEngine(): null {
    return null;
  }
  resetConfiguration(): void {
    this.configs = [];
  }
  configure(c: Record<string, unknown>): void {
    this.configs.push(c);
  }
  async load(url: string, start: number | null, mime: string | null): Promise<void> {
    this.loads.push([url, start, mime]);
    const v = this.video!;
    // VideoWrapper: listens for loadedmetadata during load() and seeks to the start time unless already there
    v.addEventListener("loadedmetadata", () => {
      if (Math.abs(v.currentTime - this.startTime) >= 0.001) v.currentTime = this.startTime;
    }, { once: true });
  }
  isLive(): boolean {
    return false;
  }
  seekRange(): { start: number; end: number } {
    return { start: 0, end: 30 };
  }
  getStats(): Record<string, number> {
    return { manifestTimeSeconds: NaN, estimatedBandwidth: NaN };
  }
  getVariantTracks(): Variant[] {
    return this.variants;
  }
  getAudioTracks(): never[] {
    return [];
  }
  getTextTracks(): never[] {
    return [];
  }
  getLoadMode(): number {
    return 2;
  }
  selectVariantTrack(t: Variant): void {
    for (const v of this.variants) v.active = v === t;
  }
  getPresentationStartTimeAsDate(): null {
    return null;
  }
  async unload(): Promise<void> {}
  async destroy(): Promise<void> {}
  /** Makes variant `id` the rendered one and fires `type` (adaptation or variantchanged). */
  switchTo(id: number, type: "adaptation" | "variantchanged"): void {
    for (const v of this.variants) v.active = v.id === id;
    this.dispatchEvent(new Event(type));
  }
}

const registered: Array<[string, number]> = [];
const fakeShaka = {
  Player: FakeShakaPlayer,
  polyfill: { installAll: () => undefined },
  net: {
    NetworkingEngine: { registerScheme: (s: string, _p: unknown, prio: number) => registered.push([s, prio]), PluginPriority: { APPLICATION: 3 } },
    HttpFetchPlugin: { isSupported: () => true, parse: () => ({ promise: Promise.resolve(), abort: () => undefined }) },
    HttpXHRPlugin: { parse: () => ({ promise: Promise.resolve(), abort: () => undefined }) },
  },
  util: { AbortableOperation: class { constructor(public promise: Promise<unknown>, public onAbort: () => unknown) {} abort(): unknown { return this.onAbort(); } } },
};

function services(config: Record<string, unknown> = {}): EngineServices {
  const mapper = PlatformErrorMapper.fromDocument({ sources: [], common: [{ id: "manifest-not-found", conditions: { requestType: ["manifest"], httpStatus: [404, 410] }, code: 2009 }], rows: [] });
  return {
    platform: { device: { online: () => true } } as unknown as PlatformServices,
    clock: new VirtualClock(0),
    log: () => undefined,
    mapError: (input, table) => {
      const m = table ? PlatformErrorMapper.fromDocument({ sources: table.sources, common: [{ id: "manifest-not-found", conditions: { requestType: ["manifest"], httpStatus: [404, 410] }, code: 2009 }], rows: table.rows }) : mapper;
      const r = m.resolve(input);
      return r.via === "unknown-source" ? null : { code: r.code, severity: "fatal", via: r.via, rule: r.rule?.id ?? null };
    },
    config: () => config,
  };
}

const req = (over: Partial<EngineLoadRequest> = {}): EngineLoadRequest => ({
  generation: 1, url: "https://m/a.mpd", format: "dash", startPosition: null, source: {}, headers: {},
  preferences: { audioLanguages: [], textLanguages: [], textTrackDefault: "forced-only" }, abr: {}, abrAlgorithm: "dynamic", startBitrateKbps: "auto",
  buffer: {}, retry: {}, lowLatency: {}, drm: null, textTracks: [], muted: true, volume: 1, playbackRate: 1, ...over,
});

async function setup(variants: Variant[] = [variant(0, 720, 2_512_589, true), variant(1, 480, 1_204_919), variant(2, 360, 601_213)]) {
  const v = new FakeVideo();
  const e = new ShakaEngine({ shaka: fakeShaka as never });
  const events: EngineEvent[] = [];
  e.on((ev) => events.push(ev));
  await e.attach(v, services());
  const p = FakeShakaPlayer.last!;
  p.variants = variants;
  return { v, e, p, events };
}

const reasons = (events: EngineEvent[]): string[] => events.filter((x) => x.type === "variantchange").map((x) => (x as { reason: string }).reason);

describe("ShakaEngine (scripted Shaka)", () => {
  it("registers the retry policy for http and https once, at APPLICATION priority", async () => {
    await setup();
    await setup();
    expect(registered).toEqual([["http", 3], ["https", 3]]);
  });

  it("the pause the element fires at the end of the media is not reported: playing → ended (§S3 rule 5)", async () => {
    const { v, e, events } = await setup();
    await e.load(req());
    await e.play();
    v.fire("playing");
    v.paused = true;
    v.ended = true;
    v.fire("pause");
    v.fire("ended");
    expect(events.map((x) => x.type).filter((t) => t === "paused" || t === "ended")).toEqual(["ended"]);
    v.ended = false;
    v.fire("pause");
    expect(events.at(-1)!.type).toBe("paused");
  });

  it("a switch that new ABR caps force is reported with reason constraint; relaxed caps leave the next switch to ABR", async () => {
    const { e, p, events } = await setup();
    await e.load(req());
    expect(reasons(events)).toEqual(["startup"]);
    p.switchTo(1, "adaptation");
    expect(reasons(events)).toEqual(["startup", "abr"]);
    // 480p does not meet maxHeight 360: the next ABR switch is caused by the cap
    e.setAbrConstraints({ maxHeight: 360 });
    expect(p.configs.at(-1)).toMatchObject({ abr: { restrictions: { maxHeight: 360 } } });
    p.switchTo(2, "adaptation");
    expect(events.filter((x) => x.type === "variantchange").at(-1)).toMatchObject({ from: { height: 480 }, to: { height: 360, width: 640 }, reason: "constraint" });
    // the cap is lifted: 360p meets it, so the following up-switch is an ABR decision
    e.setAbrConstraints({});
    p.switchTo(0, "adaptation");
    expect(reasons(events)).toEqual(["startup", "abr", "constraint", "abr"]);
    // a manual selection clears a pending constraint switch
    e.setAbrConstraints({ maxBitrateKbps: 1000 });
    p.switchTo(1, "variantchanged");
    p.switchTo(2, "adaptation");
    expect(reasons(events).slice(4)).toEqual(["manual", "abr"]);
  });

  it("video track IDs name video streams: stable across audio switches; selectVideo keeps the audio being played", async () => {
    const hi = (v: Variant, id: number): Variant => ({ ...v, id, audioId: 2, audioLanguage: "hi", active: false });
    const en = [variant(0, 720, 2_512_589, true), variant(1, 480, 1_204_919), variant(2, 360, 601_213)];
    const { e, p, events } = await setup([...en, hi(en[0]!, 3), hi(en[1]!, 4), hi(en[2]!, 5)]);
    const r = await e.load(req());
    expect(r.tracks!.video.map((t) => t.id)).toEqual(["10", "11", "12"]);
    // the Hindi audio is selected: variant 3 renders the same video stream
    for (const v of p.variants) v.active = v.id === 3;
    p.dispatchEvent(new Event("variantchanged"));
    p.dispatchEvent(new Event("trackschanged"));
    expect(reasons(events)).toEqual(["startup"]);
    expect((events.filter((x) => x.type === "tracks").at(-1) as { video: Array<{ id: string; active: boolean }> }).video.map((t) => [t.id, t.active])).toEqual([["10", true], ["11", false], ["12", false]]);
    let selected: Variant | null = null;
    p.selectVariantTrack = (t: Variant) => {
      selected = t;
    };
    e.selectVideo("12");
    expect(selected).toMatchObject({ id: 5, videoId: 12, audioLanguage: "hi" });
    expect(p.configs.at(-1)).toEqual({ abr: { enabled: false } });
  });

  it("caps are checked against the variant's total bandwidth, as Shaka's restrictions are", async () => {
    const { e, p, events } = await setup([variant(0, 360, 601_213, true), variant(1, 240, 300_000)]);
    await e.load(req());
    // video 601 kbit/s + audio 128 kbit/s = 729 kbit/s > 700: the cap forces a switch
    e.setAbrConstraints({ maxBitrateKbps: 700 });
    p.switchTo(1, "adaptation");
    expect(reasons(events)).toEqual(["startup", "constraint"]);
  });

  it("a position set before Shaka's playhead has applied its start time is applied after it (seek in ready, §S3 rule 13)", async () => {
    const { v, e, p } = await setup();
    await e.load(req());
    expect(p.loads[0]).toEqual(["https://m/a.mpd", null, null]);
    await e.seek(20, "accurate");
    // nothing written before loadedmetadata (it would become the element's default playback start position)
    expect(v.writes).toEqual([]);
    v.readyState = 1;
    v.fire("loadedmetadata");
    expect(v.currentTime).toBe(20);
    await tick();
    // after the start, seeks apply at once
    await e.seek(5, "accurate");
    expect(v.currentTime).toBe(5);
  });

  it("a position set while loadedmetadata is being dispatched is applied by the task after the event", async () => {
    const { v, e, p } = await setup();
    p.startTime = 3;
    await e.load(req());
    // a listener added during the dispatch is not called for it: the attach-time listener's task applies the position
    v.addEventListener("loadedmetadata", () => void e.seek(12, "accurate"), { once: true });
    v.readyState = 1;
    v.fire("loadedmetadata");
    expect(v.currentTime).toBe(3);
    await tick();
    expect(v.currentTime).toBe(12);
  });

  it("negative start positions go to Shaka with MediaSource formats; reloads forget pending positions", async () => {
    const { v, e, p } = await setup();
    await e.load(req({ startPosition: -10 }));
    expect(p.loads[0]![1]).toBe(-10);
    expect(v.writes).toEqual([]);
    await e.seek(7, "accurate");
    await e.load(req({ generation: 2 }));
    v.readyState = 1;
    v.fire("loadedmetadata");
    await tick();
    expect(v.writes).toEqual([]);
  });

  it("Shaka makes the initial text choice of textTrackDefault (none with off) and no text choice after load()", async () => {
    const { e, p } = await setup();
    await e.load(req({ preferences: { audioLanguages: ["hi"], textLanguages: ["en"], textTrackDefault: "off" } }));
    expect(p.configs).toEqual([expect.objectContaining({ preferredText: [], accessibility: { handleForcedSubtitlesAutomatically: false }, preferredAudio: [{ language: "hi" }] })]);
    await e.load(req({ generation: 2, preferences: { audioLanguages: [], textLanguages: ["en"], textTrackDefault: "forced-only" } }));
    expect(p.configs[0]).toMatchObject({ preferredText: [], accessibility: { handleForcedSubtitlesAutomatically: true } });
    expect(p.configs.at(-1)).toEqual({ accessibility: { handleForcedSubtitlesAutomatically: false } });
    await e.load(req({ generation: 3, preferences: { audioLanguages: [], textLanguages: ["en"], textTrackDefault: "on" } }));
    expect(p.configs[0]).toMatchObject({ preferredText: [{ language: "en" }], accessibility: { handleForcedSubtitlesAutomatically: true } });
    expect(p.configs.at(-1)).toEqual({ accessibility: { handleForcedSubtitlesAutomatically: false } });
  });

  it("a status the retry policy does not retry maps as before: manifest 404 → 2009 at load, segment 404 → 1002", async () => {
    const { e, p, events } = await setup();
    const err = (type: number) => applyRetryPolicy({ code: 1001, category: 1, severity: 1, data: [type === 0 ? "https://m/a.mpd" : "https://m/s.m4s", 404, "", {}, type] }, type) as { severity: number };
    p.load = async () => {
      throw err(0);
    };
    await expect(e.load(req())).rejects.toMatchObject({ code: 2009, httpStatus: 404, requestType: "manifest", fatal: true });
    p.load = async () => undefined;
    await e.load(req({ generation: 2 }));
    const seg = err(1);
    expect(seg.severity).toBe(2);
    p.dispatchEvent(Object.assign(new Event("error"), { detail: seg }));
    // CRITICAL, as the NetworkingEngine reports every error after its retries; StreamingEngine may downgrade it
    expect(events.filter((x) => x.type === "error").at(-1)).toMatchObject({ code: 1002, httpStatus: 404, fatal: true, generation: 2 });
    p.dispatchEvent(Object.assign(new Event("error"), { detail: { ...seg, severity: 1 } }));
    expect(events.filter((x) => x.type === "error").at(-1)).toMatchObject({ code: 1002, fatal: false });
  });
});
