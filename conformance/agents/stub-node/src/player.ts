/**
 * HarnessPlayer: the Node reference agent's player — the @openplayer/core Player facade (createPlayer) on Node
 * platform services (node:crypto, the mocked network, a virtual or real clock, in-memory storage, a settable
 * display) with the shared ScriptedEngine (§S19.2 `engine: "scripted"`).
 *
 * Everything a package does lives in the facade; this file keeps only what is harness-specific: building the
 * services from the `harness` options, mapping `player.call` method names onto the public API (§S2.1), and the
 * hooks behind `engine.emit`, `view.resize`, `capture.state` and `overlay.rects`.
 */
import { createHash, createPublicKey, randomBytes as nodeRandomBytes, verify as nodeVerify } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  OpenPlayerError,
  RealClock,
  VirtualClock,
  createPlayer,
  emptyCapabilityReport,
  getPlayerInternals,
  isPlainObject,
  toJsonValue,
  uuidv7,
  MemoryStorage,
  type Clock,
  type ComplianceProfile,
  type CryptoService,
  type JsonObject,
  type JsonValue,
  type LogRecord,
  type PlatformServices,
  type Player,
  type PlayerInternals,
  type ScalingMode,
} from "@openplayer/core";
import { HarnessDisplay, MockHttp, ScriptedEngine, harnessTokenProviders, scriptedEngineFactory, testCommandHandlersPlugin, testDrmFiltersPlugin } from "@openplayer/core/testing";
import { nodeStreams } from "./net.js";
import type { Resources } from "./resources.js";

export const STUB_VERSION = "0.0.0";
export const SPEC_VERSION = "1.0";

const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

/** JSON-safe copy: undefined → absent, non-finite numbers → null, errors → their §S13.1 JSON form. */
export const toJson = (v: unknown): JsonValue => toJsonValue(v);

export interface HarnessOptions {
  seed?: number;
  clock?: "virtual" | "real";
  now?: string;
  deviceId?: string;
  view?: { width: number; height: number; scaling?: ScalingMode };
  fixedTextMetrics?: boolean;
  engine?: "scripted";
  platformDefaults?: Record<string, unknown>;
  tokenProviders?: Record<string, { value?: string; error?: string; delayMs?: number }>;
  profiles?: ComplianceProfile[];
}

export interface CreateParams {
  config: Record<string, unknown>;
  configOverrides?: Record<string, unknown>;
  host?: Record<string, unknown>;
  harness?: HarnessOptions;
}

/** What the agent gives a player: data files, the mocked network, and the capture sinks. */
export interface AgentServices {
  resources: Resources;
  http: MockHttp;
  emit: (type: string, data: JsonObject) => void;
  log: (record: LogRecord) => void;
  analytics: (record: { sink: string; purpose: string; event: JsonObject }) => void;
  /** Command acknowledgements as the player queues them (capture.acks). */
  acks: (ack: JsonObject) => void;
  /** Storage shared by the players of one vector (persisted overlays, the ledger, the inbox, the device block); reset clears it. */
  storage: MemoryStorage;
  /** Directory that bundle:// URLs resolve against (conformance/bundle). */
  bundleDir: string;
  /** Platform defaults (layer 2) of this agent when the harness does not replace them. */
  platformDefaults: Record<string, unknown>;
}

/** Thrown by create() and API calls; carries the OpenPlayerError. */
export class PlayerCallError extends Error {
  constructor(readonly error: OpenPlayerError) {
    super(error.message);
  }
}

export class NotSupportedError extends Error {}
export class UnknownMethodError extends Error {}

/** Node implementation of PlatformServices.crypto (JWS verification with node:crypto, §S4.3). */
export const nodeCrypto: CryptoService = {
  sha256: async (d) => new Uint8Array(createHash("sha256").update(d).digest()),
  randomBytes: (n) => new Uint8Array(nodeRandomBytes(n)),
  verify: async (alg, key, data, signature) => {
    const jwk: Record<string, string> = { kty: key.kty, crv: key.crv, x: key.x };
    if (key.y) jwk.y = key.y;
    const pub = createPublicKey({ key: jwk, format: "jwk" });
    if (alg === "EdDSA") return nodeVerify(null, data, pub, signature);
    return nodeVerify("sha256", data, { key: pub, dsaEncoding: "ieee-p1363" }, signature);
  },
};

const SUB_APIS = ["config", "drm", "overlays", "commands", "timeline", "thumbnails", "ads", "analytics", "captions", "liveTv", "offline", "diagnostics", "ui"] as const;
const PLAYER_METHODS = new Set([
  "load", "unload", "destroy", "play", "pause", "togglePlay", "seek", "seekBy", "seekToLive", "setPlaybackRate", "setVolume", "setMuted",
  "getPosition", "getDuration", "getSeekableRange", "getBufferedRanges", "getLiveLatency", "getProgramDateTime", "isLive", "isPlayingAd",
  "getPlaybackRate", "getVolume", "isMuted", "getVideoTracks", "getAudioTracks", "getTextTracks", "selectVideoTrack", "selectAudioTrack",
  "selectTextTrack", "setAbrConstraints", "addTextTrack", "setFullscreen", "setPictureInPicture", "setVideoRect", "getStats",
]);

export class HarnessPlayer {
  private constructor(
    readonly player: Player,
    readonly internals: PlayerInternals,
    readonly engine: ScriptedEngine,
    readonly display: HarnessDisplay,
    readonly clock: Clock,
    readonly virtual: VirtualClock | null,
  ) {}

  get id(): string {
    return this.player.id;
  }

  static async create(params: CreateParams, s: AgentServices): Promise<HarnessPlayer> {
    const h = params.harness ?? {};
    const startWall = h.now ? Date.parse(h.now) : Date.now();
    const virtual = h.clock === "virtual" ? new VirtualClock(startWall) : null;
    const t0 = performance.now();
    const clock: Clock = virtual ?? new RealClock(() => performance.now() - t0, () => Date.now(), (fn, ms) => setTimeout(fn, ms), (hd) => clearTimeout(hd as NodeJS.Timeout));
    s.http.setClock(clock);
    const view = h.view ?? { width: 1920, height: 1080 };
    const display = new HarnessDisplay(view.width, view.height, ["player", "app"]);
    const services: PlatformServices = {
      http: s.http,
      storage: s.storage,
      crypto: nodeCrypto,
      streams: nodeStreams(),
      clock,
      device: {
        info: () => ({
          platform: "web",
          family: "web",
          formFactor: "desktop",
          deviceClass: "mid",
          os: "node",
          osVersion: process.versions.node,
          model: "node-stub",
          manufacturer: "OpenPlayer",
          locale: "en-US",
          timezone: "UTC",
          screenWidth: display.viewSize().width,
          screenHeight: display.viewSize().height,
          devicePixelRatio: 1,
          runtime: `node-${process.versions.node}`,
        }),
        deviceId: async () => uuidv7(clock.wallNow(), nodeCrypto.randomBytes),
      },
      capabilities: { probe: async () => emptyCapabilityReport(), supportsType: () => false },
      log: { write: () => undefined },
      display,
    };
    const engine = new ScriptedEngine();
    const r = s.resources;
    const hooks: NonNullable<Parameters<typeof createPlayer>[3]>["hooks"] = {
      onEvent: (type, data) => s.emit(type, data),
      onAnalytics: (rec) => s.analytics(rec),
      onAck: (ack) => s.acks(ack),
      onLog: (rec) => s.log(rec),
      fixedTextMetrics: h.fixedTextMetrics === true,
      scaling: view.scaling ?? "contain",
      platformDefaults: h.platformDefaults ?? s.platformDefaults,
    };
    if (typeof h.seed === "number") hooks.seed = h.seed;
    if (typeof h.deviceId === "string") hooks.deviceId = h.deviceId;
    if (Array.isArray(h.profiles)) hooks.profiles = h.profiles;
    const createOptions: Parameters<typeof createPlayer>[0] = {
      config: isPlainObject(params.config) ? params.config : {},
      tokenProviders: harnessTokenProviders(h.tokenProviders, () => clock),
      plugins: [testDrmFiltersPlugin(), testCommandHandlersPlugin()],
    };
    if (isPlainObject(params.configOverrides)) createOptions.configOverrides = params.configOverrides;
    if (isPlainObject(params.host)) createOptions.host = params.host;
    let player: Player;
    try {
      player = await createPlayer(createOptions, services, [scriptedEngineFactory(engine)], {
        resources: {
          catalogue: r.catalogue,
          mappings: r.mapper,
          schemas: r.registry,
          validator: r.validator,
          profile: (id) => r.profiles.get(id),
          loadBundle: async (p) => {
            const file = path.join(s.bundleDir, p);
            return existsSync(file) ? readFileSync(file, "utf8") : null;
          },
        },
        hooks,
        packageVersion: STUB_VERSION,
        packageName: "@openplayer/conformance-agent-stub",
      });
    } catch (e) {
      if (e instanceof OpenPlayerError) throw new PlayerCallError(e);
      throw e;
    }
    const internals = getPlayerInternals(player)!;
    const hp = new HarnessPlayer(player, internals, engine, display, clock, virtual);
    await hp.flush();
    return hp;
  }

  /** Waits until queued overlay work and promise chains have run (so their events precede a response). */
  flush(): Promise<void> {
    return this.internals.flush(settle);
  }

  snapshot(): JsonObject {
    return { ...this.internals.stateSnapshot() };
  }

  rects(): JsonObject[] {
    return this.internals.overlayRects();
  }

  resize(width: number, height: number): void {
    this.display.resize(width, height);
  }

  /** engine.emit: events without a generation get the player's current one (§S3 rule 14). */
  emitEngine(events: Record<string, unknown>[]): { accepted: number; discarded: number } {
    const before = this.internals.engineEventCounts().accepted;
    this.engine.inject(events, this.internals.generation);
    const accepted = this.internals.engineEventCounts().accepted - before;
    return { accepted, discarded: Math.max(0, events.length - accepted) };
  }

  async destroy(): Promise<void> {
    await this.player.destroy();
  }

  /** player.call: maps a method name of §S2.1 (sub-APIs as `config.get`) onto the Player. */
  async call(method: string, args: unknown[]): Promise<unknown> {
    const p = this.player;
    try {
      if (method === "state" || method === "getState") return p.state;
      if (method === "id") return p.id;
      if (method === "destroy") return await this.destroy();
      const dot = method.indexOf(".");
      if (dot > 0) {
        const api = method.slice(0, dot);
        const name = method.slice(dot + 1);
        if (!(SUB_APIS as readonly string[]).includes(api)) throw new UnknownMethodError(`${method} is not a public API method (§S2.1)`);
        const obj = (p as unknown as Record<string, unknown>)[api];
        if (obj === null || obj === undefined) throw new NotSupportedError(`${api} is not available in this package (player.${api} is null)`);
        const fn = (obj as Record<string, unknown>)[name];
        if (typeof fn !== "function") throw new UnknownMethodError(`${method} is not a public API method (§S2.1)`);
        return await (fn as (...a: unknown[]) => unknown).apply(obj, args);
      }
      if (method === "on" || method === "once") throw new NotSupportedError(`${method} takes a listener function and cannot be called through the harness; use events.subscribe`);
      if (!PLAYER_METHODS.has(method)) throw new UnknownMethodError(`${method} is not a public API method (§S2.1)`);
      const fn = (p as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!;
      return await fn.apply(p, args);
    } catch (e) {
      if (e instanceof OpenPlayerError) throw new PlayerCallError(e);
      throw e;
    }
  }
}
