import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { VirtualClock } from "../src/clock/virtual-clock.js";
import { ErrorCatalogue } from "../src/errors/error.js";
import { PlatformErrorMapper } from "../src/errors/mapping.js";
import { MemoryStorage, emptyCapabilityReport, type CryptoService, type DeviceInfo, type PlatformServices } from "../src/platform/services.js";
import { createPlayer, getPlayerInternals, type PlayerEnvironment } from "../src/player/player.js";
import type { CreateOptions, Player } from "../src/player/api.js";
import { HarnessDisplay, MockHttp, ScriptedEngine, scriptedEngineFactory } from "../src/testing/index.js";
import type { EngineFactory } from "../src/engine/types.js";
import type { JsonObject } from "../src/types.js";

export const nodeCrypto: CryptoService = {
  sha256: async (d) => new Uint8Array(createHash("sha256").update(d).digest()),
  randomBytes: (n) => new Uint8Array(randomBytes(n)),
  verify: async (alg, key, data, sig) => {
    const jwk: Record<string, string> = { kty: key.kty, crv: key.crv, x: key.x };
    if (key.y) jwk.y = key.y;
    const pub = createPublicKey({ key: jwk, format: "jwk" });
    return alg === "EdDSA" ? verify(null, data, pub, sig) : verify("sha256", data, { key: pub, dsaEncoding: "ieee-p1363" }, sig);
  },
};

/** A minimal platform-mappings document (the web sources and the common rules). */
export const MAPPINGS = PlatformErrorMapper.fromDocument({
  sources: [{ id: "web-mediaerror", namespaces: ["mediaerror"], fallbackCode: 3003 }],
  common: [
    { id: "http-451-geo", conditions: { httpStatus: [451] }, code: 1008 },
    { id: "manifest-not-found", conditions: { requestType: ["manifest"], httpStatus: [404, 410] }, code: 2009 },
  ],
  rows: [
    { id: "mediaerror-aborted", source: "web-mediaerror", platformCode: "mediaerror:1", code: null },
    { id: "mediaerror-network", source: "web-mediaerror", platformCode: "mediaerror:2", code: 1002 },
    { id: "mediaerror-decode", source: "web-mediaerror", platformCode: "mediaerror:3", code: 3001 },
  ],
});

export const CATALOGUE = ErrorCatalogue.fromDocument({
  errors: [
    { code: 1001, name: "NETWORK_OFFLINE", category: "network", severity: "recoverable", severities: ["recoverable", "fatal"], retryable: true },
    { code: 1002, name: "HTTP_ERROR", category: "network", severity: "recoverable", severities: ["recoverable", "fatal"], retryable: true },
    { code: 1008, name: "GEO_BLOCKED", category: "network", severity: "fatal", retryable: false },
    { code: 2002, name: "FORMAT_UNSUPPORTED", category: "manifest", severity: "fatal", retryable: false },
    { code: 2009, name: "SOURCE_NOT_FOUND", category: "manifest", severity: "fatal", retryable: false },
    { code: 3001, name: "DECODE_ERROR", category: "media", severity: "recoverable", severities: ["recoverable", "fatal"], retryable: true },
    { code: 3008, name: "TEXT_TRACK_ERROR", category: "media", severity: "warning", retryable: true },
    { code: 9002, name: "FEATURE_UNSUPPORTED", category: "platform", severity: "warning", severities: ["warning", "fatal"], retryable: false },
    { code: 9005, name: "AUTOPLAY_BLOCKED", category: "platform", severity: "recoverable", retryable: true },
  ],
});

export interface Rig {
  player: Player;
  clock: VirtualClock;
  http: MockHttp;
  display: HarnessDisplay;
  engine: ScriptedEngine;
  events: Array<{ type: string; data: JsonObject }>;
  analytics: JsonObject[];
  types(filter?: (t: string) => boolean): string[];
  inject(...evs: Array<Record<string, unknown>>): void;
  ready(tracks?: Record<string, unknown>): void;
  settle(): Promise<void>;
  advance(ms: number): Promise<void>;
}

export function makeServices(over: { device?: Partial<DeviceInfo>; http?: MockHttp; clock?: VirtualClock; display?: HarnessDisplay } = {}): { services: PlatformServices; clock: VirtualClock; http: MockHttp; display: HarnessDisplay } {
  const clock = over.clock ?? new VirtualClock(Date.UTC(2026, 11, 18, 10));
  const http = over.http ?? new MockHttp();
  http.setClock(clock);
  const display = over.display ?? new HarnessDisplay(1920, 1080);
  const info: DeviceInfo = {
    platform: "web", family: "web", formFactor: "desktop", deviceClass: "mid", os: "test", osVersion: "1.0", model: "unit", manufacturer: "OpenPlayer",
    locale: "en-US", timezone: "UTC", screenWidth: 1920, screenHeight: 1080, devicePixelRatio: 1, ...(over.device ?? {}),
  };
  const services: PlatformServices = {
    http,
    storage: new MemoryStorage(),
    crypto: nodeCrypto,
    clock,
    device: { info: () => info, deviceId: async () => "device-0001" },
    capabilities: { probe: async () => emptyCapabilityReport(), supportsType: () => false },
    log: { write: () => undefined },
    display,
  };
  return { services, clock, http, display };
}

export const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

export async function rig(opts: { config?: Record<string, unknown>; create?: Partial<CreateOptions>; engines?: EngineFactory[]; env?: PlayerEnvironment; device?: Partial<DeviceInfo>; engine?: ScriptedEngine } = {}): Promise<Rig> {
  const { services, clock, http, display } = makeServices({ ...(opts.device ? { device: opts.device } : {}) });
  const engine = opts.engine ?? new ScriptedEngine();
  const events: Array<{ type: string; data: JsonObject }> = [];
  const analytics: JsonObject[] = [];
  const env: PlayerEnvironment = {
    resources: { catalogue: CATALOGUE, mappings: MAPPINGS },
    ...(opts.env ?? {}),
    hooks: { onEvent: (type, data) => events.push({ type, data }), onAnalytics: (r) => analytics.push(r.event), deviceId: "device-0001", ...(opts.env?.hooks ?? {}) },
  };
  const player = await createPlayer({ config: { version: 1, ...(opts.config ?? {}) }, ...(opts.create ?? {}) }, services, opts.engines ?? [scriptedEngineFactory(engine)], env);
  const internals = getPlayerInternals(player)!;
  const r: Rig = {
    player, clock, http, display, engine, events, analytics,
    types: (f) => events.map((e) => e.type).filter((t) => (f ? f(t) : true)),
    inject: (...evs) => engine.inject(evs, internals.generation),
    ready: (tracks = {}) => {
      engine.inject([{ type: "manifestloaded", format: "dash", isLive: false, durationSec: 600 }, { type: "tracks", video: [{ id: "v1", width: 1920, height: 1080, bitrateKbps: 5000 }], audio: [], text: [], ...tracks }], internals.generation);
    },
    settle: async () => {
      for (let i = 0; i < 3; i++) await settle();
    },
    advance: async (ms) => {
      await clock.advanceAsync(ms, settle);
    },
  };
  await r.settle();
  return r;
}

export const codeOf = (p: Promise<unknown>): Promise<number | string> => p.then(() => "resolved", (e: { code?: number }) => e.code ?? "no-code");
export const thrownCode = (fn: () => unknown): number | string => {
  try {
    fn();
    return "returned";
  } catch (e) {
    return (e as { code?: number }).code ?? "no-code";
  }
};
