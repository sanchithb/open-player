import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PlatformErrorMapper, type EngineLoadRequest } from "@openplayer/core";
import { SHAKA_MAPPING_TABLE, SHAKA_ROWS, requestTypeOf, shakaMapInput } from "../src/error-map.js";
import { audioTrackOf, meetsRestrictions, metadataFromEmsg, metadataFromRegion, restrictionsOf, retryParams, shakaConfigFor, statsOf, textTrackOf, videoTrackId, videoTrackOf, videoTracksOf } from "../src/convert.js";
import { applyRetryPolicy, isRetryableStatus, retryPolicyPlugin, type SchemePluginLike } from "../src/retry.js";
import { normaliseShakaModule } from "../src/shaka-lib.js";
import { shakaCanPlay } from "../src/shaka-engine.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const shared = JSON.parse(readFileSync(path.join(here, "../../../../schemas/errors/platform-mappings.json"), "utf8")) as { sources: never[]; common: never[]; rows: never[] };
const doc = { sources: [...shared.sources, ...SHAKA_MAPPING_TABLE.sources], common: shared.common, rows: [...shared.rows, ...SHAKA_MAPPING_TABLE.rows] };
const mapper = PlatformErrorMapper.fromDocument(doc);

const err = (code: number, data: unknown[] = [], severity = 2) => ({ code, category: Math.floor(code / 1000), severity, data });
const mapped = (e: ReturnType<typeof err>, online: boolean | null = true) => mapper.resolve(shakaMapInput(e, online)).code;

describe("Shaka error mapping table (§S13.2, source shaka)", () => {
  it("every row names a real Shaka 5.3.10 error code with its name", async () => {
    (globalThis as Record<string, unknown>).self ??= globalThis;
    const ns = await import("shaka-player");
    const shaka = normaliseShakaModule(ns);
    expect(shaka.Player.version).toBe("v5.3.10");
    const codes = shaka.util.Error.Code as unknown as Record<string, number>;
    for (const row of SHAKA_ROWS) {
      if (row.platformCode!.endsWith("*")) continue;
      const n = Number(row.platformCode!.slice("shaka:".length));
      expect(codes[row.platformName], row.id).toBe(n);
    }
    expect(shaka.net.NetworkingEngine.RequestType).toMatchObject({ MANIFEST: 0, SEGMENT: 1, LICENSE: 2, SERVER_CERTIFICATE: 5, KEY: 6 });
  });

  it("maps network errors with HTTP status, request type and online state; common rules first", () => {
    expect(mapped(err(1001, ["https://cdn/a.mpd", 404, "", {}, 0]))).toBe(2009);
    expect(mapped(err(1001, ["https://cdn/seg.m4s", 503, "", {}, 1]))).toBe(1002);
    expect(mapped(err(1001, ["https://cdn/x", 451, "", {}, 1]))).toBe(1008);
    expect(mapped(err(1001, ["https://cdn/x", 403, "", { "x-openplayer-reason": "geo" }, 1]))).toBe(1008);
    expect(mapped(err(1001, ["https://lic/wv", 403, "", {}, 2]))).toBe(4004);
    expect(mapped(err(1001, ["https://lic/wv", 500, "", {}, 2]))).toBe(4003);
    expect(mapped(err(1002, ["https://cdn/seg", new Error("x"), 1]), false)).toBe(1001);
    expect(mapped(err(1002, ["https://cdn/seg", new Error("x"), 1]))).toBe(1002);
    expect(mapped(err(1003, ["https://cdn/seg", 1]))).toBe(1003);
    expect(mapped(err(6007, [err(1001, ["https://lic/wv", 401, "", {}, 2])]))).toBe(4004);
    expect(mapped(err(6007, [err(1002, ["https://lic/wv", null, 2])]))).toBe(4003);
  });

  it("maps media, manifest, DRM and player errors", () => {
    expect(mapper.resolve(shakaMapInput(err(3016, [3, null, "decode"]), true))).toMatchObject({ code: 3001, via: "row", rule: { id: "mediaerror-decode" } });
    expect(shakaMapInput(err(3016, [3, null, "decode"]), true).platformCode).toBe("mediaerror:3");
    expect(mapped(err(3017))).toBe(3009);
    expect(mapped(err(3006))).toBe(3003);
    expect(mapped(err(2001))).toBe(3008);
    expect(mapped(err(4000))).toBe(2002);
    expect(mapped(err(4001))).toBe(2001);
    expect(mapped(err(4032))).toBe(3002);
    expect(mapped(err(4036))).toBe(2003);
    expect(mapped(err(4040))).toBe(2002);
    expect(mapped(err(6012))).toBe(4009);
    expect(mapped(err(6014))).toBe(4011);
    expect(mapped(err(6999))).toBe(4012);
    expect(mapped(err(7000))).toBeNull();
    expect(mapped(err(1000))).toBe(2002);
    expect(mapped(err(10007))).toBe(5002);
    expect(mapped(err(8003))).toBe(3003);
  });

  it("translates request types", () => {
    expect(requestTypeOf(0)).toBe("manifest");
    expect(requestTypeOf(1, 0)).toBe("init");
    expect(requestTypeOf(1, 1)).toBe("segment");
    expect(requestTypeOf(2)).toBe("license");
    expect(requestTypeOf(5)).toBe("certificate");
    expect(requestTypeOf(3)).toBe("other");
  });
});

const variant = (o: Record<string, unknown>) => ({ id: 1, active: false, bandwidth: 1_000_000, videoBandwidth: null, audioId: 1, audioLanguage: "en", videoId: 1, width: 1280, height: 720, codecs: null, videoCodec: "avc1.4d401f", frameRate: 25, hdr: null, label: null, videoLabel: null, ...o }) as never;

describe("conversions", () => {
  it("video renditions follow the active audio, one per video stream, with the video stream's ID", () => {
    const vs = [
      variant({ id: 1, videoId: 10, height: 720, bandwidth: 3_000_000, active: true }),
      variant({ id: 2, videoId: 11, height: 1080, width: 1920, bandwidth: 6_000_000 }),
      variant({ id: 3, videoId: 11, audioId: 2, audioLanguage: "fr", height: 1080, width: 1920, bandwidth: 6_100_000 }),
      variant({ id: 4, videoId: 10, audioId: 2, audioLanguage: "fr", height: 720, bandwidth: 3_100_000 }),
    ];
    expect(videoTracksOf(vs)).toEqual([
      { id: "11", active: false, width: 1920, height: 1080, bitrateKbps: 6000, codecs: "avc1.4d401f", frameRate: 25 },
      { id: "10", active: true, width: 1280, height: 720, bitrateKbps: 3000, codecs: "avc1.4d401f", frameRate: 25 },
    ]);
    // after an audio switch the variants differ, the video track IDs do not (§S2.1: stable for a loaded source)
    const fr = vs.map((v) => ({ ...(v as object), active: (v as { id: number }).id === 4 })) as never[];
    expect(videoTracksOf(fr).map((t) => t.id)).toEqual(["11", "10"]);
    expect(videoTrackId(variant({ id: 7, videoId: null }))).toBe("variant-7");
  });

  it("audio and text tracks", () => {
    expect(audioTrackOf({ active: true, language: "en", label: "English AD", roles: ["description"], channelsCount: 2, codecs: "mp4a.40.2", primary: false, accessibilityPurpose: null, audioSamplingRate: 48000, mimeType: "audio/mp4", originalLanguage: null, spatialAudio: false })).toEqual({
      id: "audio:en:description:English AD:2:mp4a.40.2", kind: "description", roles: ["description"], active: true, default: false, language: "en", label: "English AD", codecs: "mp4a.40.2", channels: 2,
    });
    expect(textTrackOf({ id: 7, active: false, kind: "subtitle", language: "fr", label: null, roles: ["forced-subtitle"], forced: false, primary: false, codecs: "wvtt", mimeType: "application/mp4", bandwidth: 0, accessibilityPurpose: null, originalLanguage: null, originalTextId: "t1", type: "text" })).toMatchObject({ id: "7", kind: "subtitles", forced: true, language: "fr" });
  });

  it("configuration, restrictions, metadata and stats", () => {
    const req = {
      buffer: { forwardGoalSec: 30, rebufferGoalSec: 2, backwardSec: 30 }, retry: { manifest: { maxAttempts: 4, baseDelayMs: 500 }, segment: { maxAttempts: 3, baseDelayMs: 250 }, timeoutMs: { manifest: 10000, segment: 15000 } },
      lowLatency: { enabled: true }, abr: { maxHeight: 720, maxBitrateKbps: 4000 }, startBitrateKbps: 2500,
      preferences: { audioLanguages: ["hi", "en"], textLanguages: ["en"], textTrackDefault: "on" },
    } as unknown as EngineLoadRequest;
    const attempt = { fuzzFactor: 0.2, connectionTimeout: 0, stallTimeout: 0 };
    expect(shakaConfigFor(req, { capToViewport: true, minSwitchIntervalSec: 4 })).toEqual({
      streaming: { bufferingGoal: 30, rebufferingGoal: 2, bufferBehind: 30, retryParameters: { maxAttempts: 3, baseDelay: 250, backoffFactor: 2, timeout: 15000, ...attempt }, lowLatencyMode: true },
      manifest: { retryParameters: { maxAttempts: 4, baseDelay: 500, backoffFactor: 2, timeout: 10000, ...attempt } },
      abr: { enabled: true, restrictions: { minBandwidth: 0, maxBandwidth: 4_000_000, minHeight: 0, maxHeight: 720, maxWidth: Infinity, maxFrameRate: Infinity }, restrictToElementSize: true, defaultBandwidthEstimate: 2_500_000, switchInterval: 4 },
      preferredAudio: [{ language: "hi" }, { language: "en" }],
      preferredText: [{ language: "en" }],
      accessibility: { handleForcedSubtitlesAutomatically: true },
    });
    expect(restrictionsOf({ minBitrateKbps: 500 })).toMatchObject({ minBandwidth: 500_000, maxBandwidth: Infinity });
    expect(metadataFromEmsg({ schemeIdUri: "urn:scte:scte35:2013:bin", value: "1", id: 9, startTime: 12, endTime: 42, messageData: new Uint8Array([0xfc]), eventDuration: 30, presentationTimeDelta: 0, timescale: 90000 } as never, () => "2026-12-18T10:00:12.000Z")).toEqual({
      type: "metadata", source: "emsg", scheme: "urn:scte:scte35:2013:bin", value: "1", id: "9", startTime: 12, payload: "/A==", endTime: 42, utc: "2026-12-18T10:00:12.000Z",
    });
    expect(metadataFromRegion({ schemeIdUri: "https://openplayer.dev/scheme/marker/v1", value: "", id: "m1", startTime: 5, endTime: 5, eventNode: null, timescale: 1 } as never, false)).toMatchObject({ source: "eventstream", id: "m1", startTime: 5 });
    // §S5 eventstream: payload = base64 of the Event's message data (text content, XML-unescaped, or messageData).
    const node = { tagName: "Event", attributes: { id: "101" }, children: ['{"id":"a","t":"&lt;b&gt; &amp; c"}'], parent: null };
    expect(metadataFromRegion({ schemeIdUri: "https://openplayer.dev/scheme/overlay/v1", value: "json", id: "101", startTime: 2, endTime: 5, eventNode: node, timescale: 1000 } as never, false).payload).toBe(Buffer.from('{"id":"a","t":"<b> & c"}').toString("base64"));
    expect(metadataFromRegion({ schemeIdUri: "s", value: "v", id: "1", startTime: 0, endTime: 1, eventNode: { tagName: "Event", attributes: { messageData: "hi" }, children: [], parent: null }, timescale: 1 } as never, false).payload).toBe("aGk=");
    // §S5 daterange: scheme = CLASS, payload = the attributes as strings (START-DATE and DURATION rebuilt).
    expect(metadataFromRegion({ schemeIdUri: "dev.openplayer.overlay", value: "", id: "101", startTime: 2, endTime: 5, eventNode: null, timescale: 1, values: [{ key: "ID", data: "101", description: "", mimeType: null }, { key: "X-OP-PAYLOAD", data: "eyJ9", description: "", mimeType: null }] } as never, true, () => "2026-12-18T10:00:02.000Z")).toEqual({
      type: "metadata", source: "daterange", scheme: "dev.openplayer.overlay", id: "101", startTime: 2, endTime: 5, utc: "2026-12-18T10:00:02.000Z",
      payload: { ID: "101", CLASS: "dev.openplayer.overlay", "START-DATE": "2026-12-18T10:00:02.000Z", DURATION: "3", "X-OP-PAYLOAD": "eyJ9" },
    });
    expect(metadataFromRegion({ schemeIdUri: "com.apple.quicktime.HLS", value: "", id: "x", startTime: 0, endTime: Infinity, eventNode: null, timescale: 1, values: [] } as never, true).scheme).toBe("urn:openplayer:hls:daterange");
    expect(statsOf({ estimatedBandwidth: 5_123_456, decodedFrames: 100, droppedFrames: 2, corruptedFrames: 0, bytesDownloaded: 1000, currentCodecs: "avc1", liveLatency: NaN, manifestTimeSeconds: 0.25 } as never, null, 12)).toMatchObject({ bandwidthKbps: 5123.5, droppedFrames: 2, latencySec: null, manifestTimeMs: 250, bufferSec: 12 });
  });

  it("retry parameters follow streaming.retry: attempts, first and last delay, fuzz U(0.8, 1.2), attempt timeout only", () => {
    const attempt = { fuzzFactor: 0.2, connectionTimeout: 0, stallTimeout: 0 };
    // defaults: the ceiling is not reached, so Shaka's sequence equals min(maxDelayMs, baseDelayMs·2ⁿ)
    expect(retryParams({ maxAttempts: 4, baseDelayMs: 500, maxDelayMs: 8000 }, 10000)).toEqual({ maxAttempts: 4, baseDelay: 500, backoffFactor: 2, timeout: 10000, ...attempt });
    expect(retryParams({ maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 100 }, 1000)).toEqual({ maxAttempts: 2, baseDelay: 100, backoffFactor: 2, timeout: 1000, ...attempt });
    // the ceiling binds: the last delay is maxDelayMs (500·√2⁸ = 8000), none exceeds it
    const capped = retryParams({ maxAttempts: 10, baseDelayMs: 500, maxDelayMs: 8000 }, undefined)!;
    expect(capped).toMatchObject({ maxAttempts: 10, baseDelay: 500, fuzzFactor: 0.2 });
    expect(capped.backoffFactor).toBeCloseTo(Math.SQRT2, 10);
    expect(500 * capped.backoffFactor! ** 8).toBeCloseTo(8000, 6);
    expect(capped.timeout).toBeUndefined();
    // a base above the ceiling: every delay is the ceiling
    expect(retryParams({ maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 500 }, undefined)).toEqual({ maxAttempts: 3, baseDelay: 500, backoffFactor: 1, fuzzFactor: 0.2 });
    expect(retryParams({}, undefined)).toBeUndefined();
  });

  it("video tracks take their own stream's label, not the audio label of the variant", () => {
    expect(videoTrackOf(variant({ id: 4, active: true, label: "English", videoLabel: null })).label).toBeUndefined();
    expect(videoTrackOf(variant({ id: 4, active: true, label: "English", videoLabel: "Camera 2" })).label).toBe("Camera 2");
  });

  it("meetsRestrictions mirrors Shaka's restriction check (longer side as width, total bandwidth)", () => {
    const r = restrictionsOf({ maxHeight: 360 });
    expect(meetsRestrictions({ width: 640, height: 360, frameRate: 30, bandwidth: 729_213 }, r)).toBe(true);
    expect(meetsRestrictions({ width: 1280, height: 720, frameRate: 30, bandwidth: 2_640_589 }, r)).toBe(false);
    expect(meetsRestrictions({ width: 360, height: 640, bandwidth: 1 }, r)).toBe(true);
    expect(meetsRestrictions({ width: 640, height: 360, bandwidth: 729_213 }, restrictionsOf({ maxBitrateKbps: 700 }))).toBe(false);
    expect(meetsRestrictions({ width: 640, height: 360, frameRate: 60, bandwidth: 1 }, restrictionsOf({ maxFrameRate: 30 }))).toBe(false);
    expect(meetsRestrictions({ width: 640, height: 360, bandwidth: 1 }, restrictionsOf({ minHeight: 480 }))).toBe(false);
    expect(meetsRestrictions({ width: null, height: null, bandwidth: 128_000 }, r)).toBe(true);
  });

  it("canPlay and module normalisation", () => {
    expect(shakaCanPlay({ url: "u", format: "dash", protected: false }, { mse: true })).toBe(50);
    expect(shakaCanPlay({ url: "u", format: "hls", protected: false }, { mse: false })).toBe(0);
    expect(shakaCanPlay({ url: "u", format: "progressive", protected: false }, { mse: false })).toBe(10);
    const ns = { Player: function Player() {} };
    expect(normaliseShakaModule({ default: ns })).toBe(ns);
    expect(normaliseShakaModule(ns)).toBe(ns);
    expect(() => normaliseShakaModule({})).toThrow();
  });
});

describe("retry policy (streaming.retry, §S13.3 1002) with Shaka's NetworkingEngine", () => {
  it("classifies statuses and marks only governed request types", () => {
    for (const s of [408, 429, 500, 503, 599]) expect(isRetryableStatus(s), String(s)).toBe(true);
    for (const s of [400, 401, 403, 404, 410, 451, 304, 202, 600]) expect(isRetryableStatus(s), String(s)).toBe(false);
    const e404 = { code: 1001, category: 1, severity: 1, data: ["https://cdn/a.mpd", 404, "", {}, 0] };
    expect(applyRetryPolicy(e404, 0)).toBe(e404);
    expect(e404.severity).toBe(2);
    const lic = { code: 1001, category: 1, severity: 1, data: ["https://lic/wv", 403, "", {}, 2] };
    expect(applyRetryPolicy(lic, 2)).toMatchObject({ severity: 1 });
    const e503 = { code: 1001, category: 1, severity: 1, data: ["https://cdn/s.m4s", 503, "", {}, 1] };
    expect(applyRetryPolicy(e503, 1)).toMatchObject({ severity: 1 });
    const timeout = { code: 1003, category: 1, severity: 1, data: ["https://cdn/s.m4s", 1] };
    expect(applyRetryPolicy(timeout, 1)).toMatchObject({ severity: 1 });
  });

  it("a non-retryable status is requested once, a retryable one maxAttempts times; mappings are unchanged", async () => {
    (globalThis as Record<string, unknown>).self ??= globalThis;
    const shaka = normaliseShakaModule(await import("shaka-player"));
    const NE = shaka.net.NetworkingEngine;
    const S = shaka.util.Error;
    let calls = 0;
    let status = 404;
    const failing: SchemePluginLike = (uri, _request, requestType) => {
      calls++;
      return shaka.util.AbortableOperation.failed(new S(S.Severity.RECOVERABLE, S.Category.NETWORK, S.Code.BAD_HTTP_STATUS, uri, status, "", {}, requestType, uri)) as never;
    };
    NE.registerScheme("optest", retryPolicyPlugin(failing, shaka.util.AbortableOperation as never) as never, NE.PluginPriority.APPLICATION, false);
    const ne = new NE();
    ne.configure({ forceHTTP: false, forceHTTPS: false, minBytesForProgressEvents: 16000 } as never);
    const params = { maxAttempts: 4, baseDelay: 1, backoffFactor: 1, fuzzFactor: 0, timeout: 0, stallTimeout: 0, connectionTimeout: 0 };
    const send = async (type: number, url: string): Promise<{ code: number; severity: number; data: unknown[] }> => {
      calls = 0;
      try {
        await ne.request(type as never, NE.makeRequest([url], params)).promise;
      } catch (e) {
        return e as never;
      }
      throw new Error("request did not fail");
    };
    try {
      const manifest404 = await send(NE.RequestType.MANIFEST, "optest://cdn/a.mpd");
      expect(calls).toBe(1);
      expect(manifest404).toMatchObject({ code: 1001, severity: 2 });
      expect(mapped(manifest404 as never)).toBe(2009);
      status = 410;
      await send(NE.RequestType.SEGMENT, "optest://cdn/seg.m4s");
      expect(calls).toBe(1);
      for (const s of [503, 408, 429]) {
        status = s;
        const e = await send(NE.RequestType.SEGMENT, "optest://cdn/seg.m4s");
        expect(calls, String(s)).toBe(4);
        // the NetworkingEngine makes every error CRITICAL once the retries are exhausted
        expect(e).toMatchObject({ code: 1001, severity: 2 });
        if (s === 503) expect(mapped(e as never)).toBe(1002);
      }
      // license requests keep Shaka's behaviour (§S6.4 has its own rules)
      status = 403;
      await send(NE.RequestType.LICENSE, "optest://lic/wv");
      expect(calls).toBe(4);
    } finally {
      NE.unregisterScheme("optest");
      await ne.destroy();
    }
  });
});
