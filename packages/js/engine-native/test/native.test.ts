import { describe, expect, it } from "vitest";
import { PlatformErrorMapper, VirtualClock, type EngineEvent, type EngineLoadRequest, type EngineServices, type PlatformServices } from "@openplayer/core";
import { audioTracksOf, metadataFromCue, metadataFromCues, nativeCanPlay, resolveStart, textTracksOf } from "../src/index.js";
import { NativeEngine } from "../src/native-engine.js";
import { noCapabilities } from "@openplayer/core";

const MAPPER = PlatformErrorMapper.fromDocument({
  sources: [{ id: "web-mediaerror", namespaces: ["mediaerror"], fallbackCode: 3003 }],
  common: [],
  rows: [
    { id: "a", source: "web-mediaerror", platformCode: "mediaerror:1", code: null },
    { id: "n", source: "web-mediaerror", platformCode: "mediaerror:2", code: 1002 },
    { id: "d", source: "web-mediaerror", platformCode: "mediaerror:3", code: 3001 },
    { id: "s", source: "web-mediaerror", platformCode: "mediaerror:4", code: 2002 },
  ],
});

class FakeVideo extends EventTarget {
  src = "";
  currentTime = 0;
  duration = NaN;
  muted = false;
  volume = 1;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preload = "";
  paused = true;
  ended = false;
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  error: { code: number; message: string } | null = null;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  seekable = { length: 0, start: () => 0, end: () => 0 };
  textTracks: Array<{ id: string; kind: string; label: string; language: string; mode: string }> & EventTarget = Object.assign([] as never[], new EventTarget());
  playResult: () => Promise<void> = async () => undefined;
  loads = 0;
  canPlayType(): string {
    return "maybe";
  }
  load(): void {
    this.loads++;
  }
  play(): Promise<void> {
    this.paused = false;
    return this.playResult();
  }
  pause(): void {
    this.paused = true;
  }
  removeAttribute(): void {
    this.src = "";
  }
  fire(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

function services(): EngineServices {
  const clock = new VirtualClock(0);
  return {
    platform: {} as PlatformServices,
    clock,
    log: () => undefined,
    mapError: (input) => {
      const r = MAPPER.resolve(input);
      return r.via === "unknown-source" ? null : { code: r.code, severity: "fatal", via: r.via, rule: r.rule?.id ?? null };
    },
    config: () => ({}),
  };
}

const req = (over: Partial<EngineLoadRequest> = {}): EngineLoadRequest => ({
  generation: 1, url: "https://m/a.mp4", format: "progressive", startPosition: null, source: {}, headers: {},
  preferences: { audioLanguages: [], textLanguages: [], textTrackDefault: "forced-only" }, abr: {}, abrAlgorithm: "dynamic", startBitrateKbps: "auto",
  buffer: {}, retry: {}, lowLatency: {}, drm: null, textTracks: [], muted: true, volume: 0.5, playbackRate: 1, ...over,
});

async function setup() {
  const v = new FakeVideo();
  const e = new NativeEngine({ ...noCapabilities(), pip: true });
  const events: EngineEvent[] = [];
  e.on((ev) => events.push(ev));
  await e.attach(v, services());
  return { v, e, events };
}

describe("native engine (§S5 on HTMLMediaElement)", () => {
  it("load() sets src and resolves at loadedmetadata after manifestloaded and tracks", async () => {
    const { v, e, events } = await setup();
    const p = e.load(req({ startPosition: -10 }));
    expect(v.src).toBe("https://m/a.mp4");
    expect(v.muted).toBe(true);
    expect(v.volume).toBe(0.5);
    v.duration = 100;
    v.videoWidth = 1280;
    v.videoHeight = 720;
    v.fire("loadedmetadata");
    await expect(p).resolves.toMatchObject({ format: "progressive", isLive: false, durationSec: 100 });
    expect(events.map((x) => x.type)).toEqual(["manifestloaded", "tracks"]);
    expect(events[0]).toMatchObject({ generation: 1, durationSec: 100, variants: [{ id: "1280x720", width: 1280, height: 720 }] });
    expect(v.currentTime).toBe(90);
  });

  it("maps media element errors: before metadata load() rejects, afterwards a fatal error event; ABORTED is ignored", async () => {
    const { v, e, events } = await setup();
    const p = e.load(req());
    v.error = { code: 4, message: "unsupported" };
    v.fire("error");
    await expect(p).rejects.toMatchObject({ code: 2002, platformCode: "mediaerror:4" });
    const p2 = e.load(req({ generation: 2 }));
    v.error = null;
    v.duration = 10;
    v.fire("loadedmetadata");
    await p2;
    v.error = { code: 1, message: "aborted" };
    v.fire("error");
    v.error = { code: 3, message: "decode" };
    v.fire("error");
    expect(events.filter((x) => x.type === "error")).toEqual([expect.objectContaining({ code: 3001, platformCode: "mediaerror:3", fatal: true, generation: 2 })]);
  });

  it("forwards transport events with the generation and gives firstframe after play()", async () => {
    const { v, e, events } = await setup();
    const p = e.load(req({ generation: 5 }));
    v.duration = 10;
    v.fire("loadedmetadata");
    await p;
    v.fire("playing");
    expect(events.some((x) => x.type === "firstframe")).toBe(false);
    await e.play();
    v.fire("playing");
    v.currentTime = 0.5;
    v.fire("timeupdate");
    v.fire("waiting");
    v.fire("pause");
    v.fire("ended");
    expect(events.slice(2).map((x) => x.type)).toEqual(["playing", "playing", "firstframe", "timeupdate", "waiting", "paused", "ended"]);
    expect(events.every((x) => x.generation === 5)).toBe(true);
    await e.unload();
    v.fire("timeupdate");
    expect(events.at(-1)!.type).toBe("ended");
  });

  it("the pause the element fires at the end of the media is not reported: playing → ended (§S3 rule 5)", async () => {
    const { v, e, events } = await setup();
    const p = e.load(req());
    v.duration = 10;
    v.fire("loadedmetadata");
    await p;
    await e.play();
    v.fire("playing");
    // end of media: paused and ended are both true when the element fires pause, then ended
    v.currentTime = 10;
    v.paused = true;
    v.ended = true;
    v.fire("pause");
    v.fire("ended");
    expect(events.map((x) => x.type).filter((t) => t === "paused" || t === "ended")).toEqual(["ended"]);
    // a pause before the end is reported
    v.ended = false;
    v.fire("pause");
    expect(events.at(-1)!.type).toBe("paused");
  });

  it("an autoplay refusal rejects play() with EngineError 9005 (not fatal)", async () => {
    const { v, e } = await setup();
    v.playResult = async () => {
      throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
    };
    await expect(e.play()).rejects.toMatchObject({ code: 9005, fatal: false });
  });
});

describe("native engine helpers", () => {
  it("converts track lists", () => {
    expect(audioTracksOf([{ id: "1", kind: "main", label: "English", language: "en", enabled: true }, { id: "2", kind: "main-desc", label: "AD", language: "en", enabled: false }])).toEqual([
      { id: "1", kind: "main", active: true, language: "en", label: "English", default: true },
      { id: "2", kind: "description", active: false, language: "en", label: "AD" },
    ]);
    expect(textTracksOf([{ id: "", kind: "metadata", label: "", language: "", mode: "hidden" }, { id: "t", kind: "forced", label: "F", language: "fr", mode: "showing" }])).toEqual([
      { id: "t", kind: "subtitles", active: true, forced: true, language: "fr", label: "F" },
    ]);
  });

  it("converts metadata cues (ID3, DATERANGE)", () => {
    expect(metadataFromCue({ startTime: 5, endTime: Infinity, type: "org.id3", value: { key: "PRIV", info: "com.example", data: new Uint8Array([1, 2]).buffer } })).toEqual({
      type: "metadata", source: "id3", scheme: "PRIV", startTime: 5, payload: "AQI=", value: "com.example",
    });
    expect(metadataFromCue({ id: "ad-1", startTime: 10, endTime: 40, type: "com.apple.quicktime.HLS", value: { key: "X-AD-ID", data: "42" } })).toMatchObject({ source: "daterange", scheme: "X-AD-ID", id: "ad-1", endTime: 40, payload: "42" });
    // One DATERANGE tag = one §S5 event: Safari's per-attribute cues are grouped by id and start.
    expect(metadataFromCues([
      { id: "101", startTime: 2, endTime: 5, type: "com.apple.quicktime.HLS", value: { key: "CLASS", data: "dev.openplayer.overlay" } },
      { id: "101", startTime: 2, endTime: 5, type: "com.apple.quicktime.HLS", value: { key: "X-OP-PAYLOAD", data: "eyJ9" } },
      { startTime: 3, endTime: 3, type: "org.id3", value: { key: "TXXX", info: "dev.openplayer.overlay", data: "{}" } },
    ])).toEqual([
      { type: "metadata", source: "daterange", scheme: "dev.openplayer.overlay", id: "101", startTime: 2, endTime: 5, payload: { ID: "101", CLASS: "dev.openplayer.overlay", "X-OP-PAYLOAD": "eyJ9" } },
      { type: "metadata", source: "id3", scheme: "TXXX", value: "dev.openplayer.overlay", startTime: 3, payload: "{}" },
    ]);
  });

  it("resolves start positions and canPlay preferences", () => {
    expect(resolveStart(-10, 100, null)).toBe(90);
    expect(resolveStart(-30, Infinity, { start: 0, end: 600 })).toBe(570);
    expect(resolveStart(null, 100, null)).toBeNull();
    const cpt = (m: string) => (m.includes("mpegurl") ? "maybe" : m === "video/mp4" ? "probably" : "");
    const safari = { mediaTracks: true };
    const chromium = { mediaTracks: false };
    // native HLS is preferred (100) only where the element exposes HLS audio and text renditions (Safari)
    expect(nativeCanPlay({ url: "https://a/x.m3u8", format: "hls", protected: false }, cpt, safari)).toBe(100);
    expect(nativeCanPlay({ url: "https://a/x.m3u8", format: "hls", protected: false }, cpt, chromium)).toBe(10);
    expect(nativeCanPlay({ url: "https://a/x.m3u8", format: "hls", protected: false }, () => "", safari)).toBe(0);
    expect(nativeCanPlay({ url: "https://a/x.mp4", format: "progressive", protected: false }, cpt, chromium)).toBe(40);
    expect(nativeCanPlay({ url: "https://a/x.mpd", format: "dash", protected: false }, cpt, safari)).toBe(0);
  });
});
