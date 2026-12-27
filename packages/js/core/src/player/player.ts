/**
 * The Player facade (§7 module 1, §S2.1): createPlayer() wires the core modules — ConfigManager, the playback
 * state machine, SourceResolver, TrackManager, engines, the overlay scheduler, the error pipeline and the
 * logger — onto PlatformServices and the registered engines. Platform packages (`@openplayer/web`) and
 * conformance agents call createPlayer(); applications call the platform package's OpenPlayer.create().
 *
 * Flows: F1 create and load (§8), §S3 rules 1–14 (state machine), §S4.2–§S4.6 (configuration), §S5 (engines,
 * fallback to the next engine on 2002), §S13 (errors, auto-retry, support codes), §S11 (logging).
 *
 * Rules made exact here (proposed spec text in the WEB-1 report, "Spec decisions"):
 *  - The engine pipeline of a load runs after load() returns: format detection, engine order, attach (first use
 *    of an engine), configuration of the adapter, adapter.load(). Only events of the active adapter carrying
 *    the current generation reach the state machine.
 *  - Track preferences are applied when the engine publishes its lists, before the state machine sees them, so
 *    `loaded` and getAudioTracks()/getTextTracks() already reflect the selection. Later list changes emit
 *    `tracks`; selection changes after `ready` emit audiotrackchange/texttrackchange.
 *  - playback.autoplay "muted-fallback": the first 9005 of a source is reported as a warning, the player mutes
 *    (volumechange) and plays again; a second refusal goes to the state machine (paused, play() rejected 9005).
 *  - playback.autoRetry (§S13.4): after a fatal error with an auto-retry code the player reloads the same source
 *    after delayMs[n] (the last entry repeats) at the last position (live: without a start position), keeping the
 *    session ID; the error object's `attempts` is the number of retries already made for this content. A play
 *    intent present at the error is restored (play {intent: auto}). load(), unload() and destroy() cancel a
 *    pending retry; an explicit load() resets the count.
 *  - playback.muted applies at each load() until setMuted() is called; afterwards the application's choice is
 *    kept across sources. playback.loop restarts a VOD at 0 when the engine reports its end.
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import { ConfigManager, type ConfigIssue, type ConfigValidator, type ConfigureResult } from "../config/config-manager.js";
import { MacroError, expandRequest, expandTemplate, type MacroRuntime, type MacroValues, type TokenProvider } from "../config/macros.js";
import { mergeAll, mergeLayer } from "../config/merge.js";
import type { SchemaRegistry } from "../config/schema-walk.js";
import { EngineError, isEngineError } from "../engine/emitter.js";
import {
  capabilityNames, emptySnapshot, emptyStats, type AbrConstraints, type EngineAdapter, type EngineErrorMapping, type EngineEvent,
  type EngineFactory, type EngineLoadRequest, type EngineMappingTable, type EngineServices, type EngineTextTrack, type EngineVideoTrack,
  type KeyStatus, type MediaFormat, type NetRequest, type RequestFilter, type SourceInfo,
} from "../engine/types.js";
import { AUTO_RETRY_CODES, ErrorCatalogue, OpenPlayerError, type ErrorExtras } from "../errors/error.js";
import { PlatformErrorMapper, type MapInput } from "../errors/mapping.js";
import type { Size } from "../overlay/geometry.js";
import type { ScalingMode } from "../overlay/geometry.js";
import { OverlayScheduler, type ItemOrigin } from "../overlay/scheduler.js";
import { InbandOverlayMapper, withCarriageStart } from "../overlay/inband.js";
import { mergePatch, validateOverlay } from "../overlay/validate.js";
import type { OverlaySource } from "../overlay/model.js";
import { KeyStore, keyAuthorises, signedPayloadOf } from "../security/keyset.js";
import { CommandChannel, analyticsRejectReason } from "../commands/channel.js";
import type { DeviceBlock } from "../commands/stores.js";
import type { TargetFacts } from "../policy/target.js";
import { resolvePerPlatform } from "../platform/key-chain.js";
import { deviceKeyChain, type DeviceInfo, type LogLevel, type LogRecord, type OverlayHostScope, type PlatformServices } from "../platform/services.js";
import { evaluateProfileGuards, type ComplianceProfile } from "../policy/guards.js";
import { CsprngRandom, ReferenceGenerator, type RandomSource } from "../random/reference-generator.js";
import { PlaybackStateMachine, type RecoveryStep } from "../state/state-machine.js";
import type { JsonObject, JsonValue, PlayerState } from "../types.js";
import { base32, base64, base64url, encodeUriComponentStrict, toHex, utf8Encode } from "../util/encoding.js";
import { deepClone, isPlainObject } from "../util/json.js";
import { sha256Sync, sha256SyncHex } from "../util/sha256.js";
import { deviceIdShort } from "../util/stable-bucket.js";
import { isoMillis, uuidv7 } from "../util/uuid.js";
import type {
  AudioTrack, ConfigApi, CreateOptions, DiagnosticsApi, OverlayApi, PlaybackStats, Player, PlayerEvents, PlayerEventType, Plugin,
  SeekMethod, SideloadedTextTrack, Source, TextTrack, TimeRange, UiApi, Unsubscribe, VideoTrack,
} from "./api.js";
import { ConfigDocuments } from "./config-loader.js";
import { DrmManager } from "../drm/manager.js";
import type { DrmRequest, DrmRequestFilter, DrmResponse, DrmResponseFilter, ExpandOptions } from "../drm/pipeline.js";
import { HttpError, type HttpResponseData } from "../platform/services.js";
import type { TemplatedRequest, TemplatedRequestOptions, TemplatedResponse } from "./license.js";
import { isLogLevel, Logger } from "./logger.js";
import { detectFormat, engineChoice, orderEngines } from "./source-resolver.js";
import { TrackManager, toVideoTrack, type TrackPreferences } from "./tracks.js";
import { SUBAPI_PHASES, unsupportedApis } from "./unsupported.js";

export const PACKAGE_VERSION_DEFAULT = "0.0.0";
export const PLAYER_SPEC_VERSION = "1.0";

/** Machine-readable contracts the platform package bundles (schemas/). Every member is optional. */
export interface PlayerResources {
  /** schemas/errors/catalogue.json; the built-in subset otherwise. */
  catalogue?: ErrorCatalogue;
  /** schemas/errors/platform-mappings.json. */
  mappings?: PlatformErrorMapper;
  /** config.schema.json (+ referenced schemas): layer 1 and x-apply. */
  schemas?: SchemaRegistry | null;
  /** Configuration validator (§S4.2); without one, layers are not validated. */
  validator?: ConfigValidator | null;
  /** Compliance profiles (schemas/profiles/<id>.json). */
  profile?: (id: string) => ComplianceProfile | undefined;
  /** bundle:// documents. */
  loadBundle?: (path: string) => Promise<string | null>;
  /** Layer 2 (platform defaults of the package). */
  platformDefaults?: Record<string, unknown>;
}

/**
 * Test and harness hooks (§S19.2). Production builds never pass `seed`; the conformance agents use these to
 * observe the player from create() on and to make runs reproducible.
 */
export interface PlayerHooks {
  /** Every player event, including those emitted during create(). */
  onEvent?: (type: string, data: JsonObject) => void;
  /** Analytics records the player produced (P1: overlay proofs, §S7.13). */
  onAnalytics?: (r: { sink: string; purpose: string; event: JsonObject }) => void;
  /** Every stored log record. */
  onLog?: (r: LogRecord) => void;
  /** Every command acknowledgement as it is queued (§S12.4, harness capture.acks). */
  onAck?: (ack: JsonObject) => void;
  /** Seeded reference generator (§S1) instead of the CSPRNG for layout draws. */
  seed?: number;
  fixedTextMetrics?: boolean;
  /** Video scaling mode used by videoContentRect (§S7.8); default contain. */
  scaling?: ScalingMode;
  /** Fixed device ID. */
  deviceId?: string;
  /** Replaces layer 2. */
  platformDefaults?: Record<string, unknown>;
  /** Extra compliance profiles (test profiles). */
  profiles?: ComplianceProfile[];
}

export interface PlayerEnvironment {
  resources?: PlayerResources;
  hooks?: PlayerHooks;
  /** Package semver, reported as ${player.version} and in diagnostics. */
  packageVersion?: string;
  /** Package name for diagnostics (e.g. @openplayer/web). */
  packageName?: string;
}

/** Harness and platform-package access to a player (never part of the public API). */
export interface PlayerInternals {
  readonly clock: Clock;
  readonly generation: number;
  readonly logger: Logger;
  stateSnapshot(): { state: PlayerState; context: "content" | "ad"; isStarting: boolean; position: number; generation: number };
  /** The current analytics session (§S10.6), or null outside a session. */
  sessionId(): string | null;
  overlayRects(): JsonObject[];
  /** Waits until queued overlay work and promise chains have run (`settle` adds the platform's macrotask wait). */
  flush(settle?: () => Promise<void>): Promise<void>;
  /** Cumulative counts of engine events that reached the state machine or were discarded (§S3 rule 14). */
  engineEventCounts(): { accepted: number; discarded: number };
  activeEngine(): EngineAdapter | null;
  /** Display events observed by the platform package (fullscreenchange, pipchange, visibilitychange). */
  emitPlatformEvent(type: "fullscreenchange" | "pipchange" | "visibilitychange", data: JsonObject): void;
  /** Raises a non-fatal error (warning or recoverable) as the platform package observed it. */
  raise(code: number, extras?: ErrorExtras): OpenPlayerError;
  /** A viewer acknowledges or dismisses the newest visible instance of an overlay (§S7.1); false when not applicable. */
  overlayAction(id: string, action: "acknowledge" | "dismiss", input: string): Promise<boolean>;
  /** The app goes to the background or returns (§S7.7 rule 10). */
  setAppBackground(background: boolean): void;
  /** Playback moves to or leaves a surface overlays cannot be drawn on (§S7.15). */
  setUnrenderableSurface(on: boolean, surface: string): void;
  /** Debug description of the overlay host, or null without one. */
  overlayHost(): Record<string, unknown> | null;
  /** True while a compliance overlay (fingerprint, emergency, forced message) is visible or scheduled (§S7.15). */
  complianceOverlays(): boolean;
}

const INTERNALS = new WeakMap<object, PlayerInternals>();

export function getPlayerInternals(p: Player): PlayerInternals | undefined {
  return INTERNALS.get(p);
}

const sectionOf = (doc: Record<string, unknown>, key: string): Record<string, unknown> => (isPlainObject(doc[key]) ? (doc[key] as Record<string, unknown>) : {});
const supportSuffix = (id: string): string => base32(sha256Sync(utf8Encode(id.toLowerCase()))).slice(0, 4);

/** Converts anything to a JSON value: undefined → null, non-finite numbers → null, errors → their JSON form. */
export function toJsonValue(v: unknown): JsonValue {
  if (v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof OpenPlayerError) return v.toJSON();
  if (Array.isArray(v)) return v.map((x) => toJsonValue(x));
  if (isPlainObject(v)) {
    const o: JsonObject = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined && typeof x !== "function") o[k] = toJsonValue(x);
    return o;
  }
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  return String(v);
}

interface Resolved {
  config: Record<string, unknown>;
  locks: string[];
  profiles: ComplianceProfile[];
}

/** Creates a player (§S2.1 OpenPlayer.create, flow F1). Rejects with an OpenPlayerError (7001, 7003, 7007 …). */
export async function createPlayer(options: CreateOptions, services: PlatformServices, engines: readonly EngineFactory[] = [], env: PlayerEnvironment = {}): Promise<Player> {
  return PlayerImpl.create(options ?? {}, services, engines, env);
}

class PlayerImpl implements Player {
  readonly id: string;
  readonly clock: Clock;
  private readonly hooks: PlayerHooks;
  private readonly res: PlayerResources;
  private readonly catalogue: ErrorCatalogue;
  private readonly mapper: PlatformErrorMapper;
  private readonly rng: RandomSource;
  private readonly cm: ConfigManager;
  private cfg: Record<string, unknown>;
  private locks: string[];
  private profiles: ComplianceProfile[];
  private readonly baseLayers: { extends: Record<string, unknown>[]; main: Record<string, unknown>; configOverrides: Record<string, unknown> | undefined };
  private readonly patches: Record<string, unknown>[] = [];
  private readonly sm: PlaybackStateMachine;
  private readonly scheduler: OverlayScheduler;
  private readonly keys: KeyStore;
  private readonly channel: CommandChannel;
  private readonly inband = new InbandOverlayMapper();
  /** Content generation for in-band overlays: verification is asynchronous and must not leak into the next content. */
  private contentGen = 0;
  private block: DeviceBlock | null = null;
  private previousChannelId: string | null = null;
  private tuneReturnTimer: TimerHandle | null = null;
  readonly logger: Logger;
  private readonly tracks = new TrackManager();
  private readonly listeners = new Map<string, Set<(e: never) => void>>();
  private readonly device: DeviceInfo;
  private readonly chain: string[];
  private view: Size;
  private readonly scaling: ScalingMode;
  private naturalSize: Size | null = null;
  private pendingNaturalSize: Size | null = null;
  private source: Record<string, unknown> | null = null;
  private lastSource: Record<string, unknown> | null = null;
  private sessionId: string | null = null;
  private sessionStartedAt: string | null = null;
  private sessionSeq = 0;
  private playerSeq = 0;
  private appScreen = "player";
  private readonly host: Record<string, unknown>;
  private readonly deviceId: string;
  private readonly idShort: string;
  private readonly tokenProviders: Record<string, TokenProvider>;
  private readonly scope: OverlayHostScope;
  private readonly scopeAchieved: OverlayHostScope;
  private readonly playerSuffix: string;
  private destroyed = false;
  private readonly rt: MacroRuntime;
  private readonly docs: ConfigDocuments;
  private readonly engineFactories: EngineFactory[];
  private readonly plugins: Plugin[];
  private readonly adapters = new Map<string, Promise<EngineAdapter>>();
  private readonly adapterSubs: Unsubscribe[] = [];
  private active: EngineAdapter | null = null;
  private activeFormat: MediaFormat | null = null;
  private loadGen = -1;
  private readonly drmManager: DrmManager;
  /** ${wm.token}: the latest fingerprint token from a licence or the heartbeat (§S6.11). */
  private wmToken: string | null = null;
  private readonly engineServices: EngineServices;
  private readonly mapperCache = new WeakMap<EngineMappingTable, PlatformErrorMapper>();
  private accepted = 0;
  private discarded = 0;
  private rate = 1;
  private volume = 1;
  private muted = false;
  private mutedByApi = false;
  private apiAbr: AbrConstraints = {};
  private mutedFallbackGen = -1;
  private tracksPublished = false;
  private stateBeforeError: string | null = null;
  private retryAttempts = 0;
  private retryTimer: TimerHandle | null = null;
  private refreshTimer: TimerHandle | null = null;
  private stats = { startupMs: null as number | null, rebufferCount: 0, rebufferMs: 0, bandwidthKbps: null as number | null, bytes: 0, latencySec: null as number | null };
  private readonly lastErrors: JsonObject[] = [];
  private readonly unsubDisplay: Array<() => void> = [];
  private readonly packageVersion: string;
  private readonly packageName: string;

  readonly config: ConfigApi;
  readonly overlays: OverlayApi;
  readonly diagnostics: DiagnosticsApi;
  readonly drm: Player["drm"];
  readonly commands: Player["commands"];
  readonly timeline: Player["timeline"];
  readonly thumbnails: Player["thumbnails"];
  readonly ads: Player["ads"];
  readonly analytics: Player["analytics"];
  readonly captions: Player["captions"];
  readonly liveTv: Player["liveTv"];
  readonly offline: Player["offline"];
  readonly ui: UiApi | null = null;

  private constructor(
    private readonly services: PlatformServices,
    init: {
      env: PlayerEnvironment;
      rng: RandomSource;
      channelRng: RandomSource;
      cm: ConfigManager;
      resolved: Resolved;
      baseLayers: PlayerImpl["baseLayers"];
      host: Record<string, unknown>;
      deviceId: string;
      idShort: string;
      tokenProviders: Record<string, TokenProvider>;
      scope: OverlayHostScope;
      scopeAchieved: OverlayHostScope;
      engines: EngineFactory[];
      plugins: Plugin[];
      docs: ConfigDocuments;
      rt: MacroRuntime;
    },
  ) {
    this.hooks = init.env.hooks ?? {};
    this.res = init.env.resources ?? {};
    this.packageVersion = init.env.packageVersion ?? PACKAGE_VERSION_DEFAULT;
    this.packageName = init.env.packageName ?? "@openplayer/core";
    this.catalogue = this.res.catalogue ?? new ErrorCatalogue();
    this.mapper = this.res.mappings ?? new PlatformErrorMapper([], [], []);
    this.clock = services.clock;
    this.rng = init.rng;
    this.cm = init.cm;
    this.cfg = init.resolved.config;
    this.locks = init.resolved.locks;
    this.profiles = init.resolved.profiles;
    this.baseLayers = init.baseLayers;
    this.host = init.host;
    this.deviceId = init.deviceId;
    this.idShort = init.idShort;
    this.tokenProviders = init.tokenProviders;
    this.scope = init.scope;
    this.scopeAchieved = init.scopeAchieved;
    this.engineFactories = init.engines;
    this.plugins = init.plugins;
    this.docs = init.docs;
    this.rt = init.rt;
    this.device = services.device.info();
    this.chain = deviceKeyChain(this.device);
    this.view = services.display ? services.display.viewSize() : { width: 1920, height: 1080 };
    this.scaling = this.hooks.scaling ?? "contain";
    this.id = uuidv7(this.clock.wallNow(), services.crypto.randomBytes);
    this.playerSuffix = supportSuffix(this.id);
    this.muted = this.section("playback").muted === true;

    this.logger = new Logger({
      clock: this.clock,
      sink: services.log,
      onRecord: (r) => this.hooks.onLog?.(r),
      playerId: () => this.id,
      sessionId: () => this.sessionId,
    });
    this.logger.configure(this.section("logging"));

    this.sm = new PlaybackStateMachine({
      clock: this.clock,
      emit: (type, data) => this.onStateMachineEvent(type, data),
      makeError: (code, extras, callSession) => this.makeError(code, extras, callSession),
      callSession: () => this.sessionId,
      settings: () => {
        const pb = this.section("playback");
        const st = this.section("streaming");
        return {
          autoplay: pb.autoplay === true || pb.autoplay === "muted-fallback",
          stallWatchdogMs: typeof st.stallWatchdogMs === "number" ? st.stallWatchdogMs : 2000,
          stallMaxRecoveries: typeof st.stallMaxRecoveries === "number" ? st.stallMaxRecoveries : 3,
          startPosition: typeof pb.startPosition === "number" ? pb.startPosition : null,
        };
      },
      engine: {
        load: (r) => this.engineLoad(r.source as Record<string, unknown>, r.startPosition, r.generation),
        play: () => this.enginePlay(),
        pause: () => this.enginePause(),
        seek: (t, mode) => this.engineSeek(t, mode),
        recover: (step, n) => this.engineRecover(step, n),
        unload: () => this.engineUnload(),
      },
      onFirstFrame: () => this.onFirstFrame(),
      log: (msg, data) => this.logger.log("debug", "engine", msg, data),
    });

    const persistentStorage = services.secureStorage ?? services.storage;
    this.scheduler = new OverlayScheduler({
      clock: this.clock,
      rng: this.rng,
      fixedTextMetrics: this.hooks.fixedTextMetrics === true,
      view: () => this.view,
      videoNaturalSize: () => this.naturalSize,
      scaling: () => this.scaling,
      overlaysConfig: () => this.section("overlays"),
      resolveText: (template, vars) => this.resolveOverlayText(template, vars.overlayId, vars.instance, vars.remaining),
      sha256Hex: async (t) => sha256SyncHex(t),
      emit: (type, data) => {
        if (!this.destroyed) this.emit(type, data);
      },
      analytics: (name, data) => this.analyticsRecord(name, data, "compliance"),
      warn: (code, message, reason, severity) => void this.raise(code, { message, ...(reason !== undefined ? { reason } : {}), ...(severity !== undefined ? { severity } : {}) }),
      context: () => ({
        position: this.source ? this.sm.position : null,
        subscriberIdHash: this.subscriberIdHash(),
        appScreen: this.appScreen,
        profile: this.profiles[0]?.id ?? null,
        profiles: this.profiles.map((p) => p.id),
        scopeAchieved: this.scopeAchieved,
        wallIso: isoMillis,
        target: this.targetFacts(),
        timezone: this.device.timezone || "UTC",
        strict: isPlainObject(this.cfg.compliance) && this.cfg.compliance.strict === true,
      }),
      guards: (doc) =>
        evaluateProfileGuards(this.profiles, "overlay", doc, this.device.platform)
          .filter((g) => g.applies)
          .map((g) => ({ guardId: g.guardId, passed: g.passed, message: g.message })),
      itemEvent: (origin, ev) => this.channel?.itemEvent(origin, ev),
      player: {
        pause: (reason) => {
          try {
            this.sm.pause(reason);
          } catch {
            // destroyed
          }
        },
        play: () => {
          this.sm.play("auto").catch(() => undefined);
        },
        state: () => this.sm.state,
        setMuted: (m) => {
          if (m === this.muted) return;
          this.muted = m;
          this.active?.setMuted(m);
          this.emit("volumechange", { volume: this.volume, muted: m });
        },
        isMuted: () => this.muted,
        stop: () => {
          if (this.source) void this.unload().catch(() => undefined);
        },
      },
      storage: persistentStorage,
      log: (level, message, data) => void this.logger.log(level, "overlay", message, data),
    });

    this.keys = new KeyStore({
      http: services.http,
      storage: services.storage,
      crypto: services.crypto,
      clock: this.clock,
      security: () => this.section("security"),
      log: (level, message, data) => void this.logger.log(level, "command", message, data),
    });

    this.channel = new CommandChannel({
      clock: this.clock,
      rng: init.channelRng,
      storage: persistentStorage,
      http: services.http,
      streams: services.streams ?? null,
      deviceId: this.deviceId,
      keys: this.keys,
      scheduler: this.scheduler,
      commandsConfig: () => this.section("commands"),
      overlaysConfig: () => this.section("overlays"),
      tenant: () => (typeof this.section("app").tenantId === "string" ? (this.section("app").tenantId as string) : null),
      targetFacts: () => this.targetFacts(),
      subscriberIdHash: () => this.subscriberIdHash(),
      emit: (type, data) => {
        if (!this.destroyed) this.emit(type, data);
      },
      warn: (code, message, reason, severity) => void this.raise(code, { message, ...(reason !== undefined ? { reason } : {}), ...(severity !== undefined ? { severity } : {}) }),
      analytics: (name, data) => this.analyticsRecord(name, data, "compliance"),
      log: (level, message, data) => void this.logger.log(level, "command", message, data),
      expandHeaders: async (headers, purpose, refresh) =>
        (await expandRequest({ url: "https://openplayer.invalid/", headers }, { purpose, values: this.macroValues(), tokenProviders: this.tokenProviders, refresh, timeout: (ms) => new Promise<void>((r) => this.clock.setTimer(r, ms)) }, this.rt)).headers,
      expandUrl: async (url, purpose) => (await expandRequest({ url }, { purpose, values: this.macroValues(), tokenProviders: this.tokenProviders, timeout: (ms) => new Promise<void>((r) => this.clock.setTimer(r, ms)) }, this.rt)).url,
      resolveOverlayText: (template, id, n) => this.resolveOverlayText(template, id, n),
      newId: () => uuidv7(this.clock.wallNow(), services.crypto.randomBytes),
      stop: (reason, message) => this.commandStop(reason, message),
      reload: () => this.commandReload(),
      tune: (url, ret) => this.commandTune(url, ret),
      refreshConfig: () => this.refresh(),
      uploadLogs: (o) => this.uploadLogs({ ...(o.ticket !== undefined ? { ticket: o.ticket } : {}), ...(o.since !== undefined ? { since: o.since } : {}), ...(o.level !== undefined && isLogLevel(o.level) ? { level: o.level } : {}), ...(o.commandId !== undefined ? { commandId: o.commandId } : {}) }),
      applyBlock: (b, fresh) => this.applyBlock(b, fresh),
      onAck: (ack) => this.hooks.onAck?.(ack),
    });

    this.drmManager = new DrmManager({
      clock: this.clock,
      platform: services.drm ?? null,
      storage: services.storage,
      chain: this.chain,
      randomBytes: (n) => services.crypto.randomBytes(n),
      baseConfig: () => this.section("drm"),
      keyedArrays: this.cm.keyed,
      complianceActive: () => this.profiles.length > 0,
      expand: (t, o) => this.expandDrm(t, o),
      send: (r) => this.sendRaw(r),
      emit: (type, data) => {
        if (!this.destroyed) this.emit(type, data);
      },
      analytics: (name, data, purpose) => this.analyticsRecord(name, data, purpose),
      makeError: (code, extras) => this.makeError(code, extras),
      raise: (e) => this.emitError(e),
      fatal: (e) => {
        if (this.loadGen >= 0 && !this.superseded(this.loadGen)) {
          this.feedEngineError(this.loadGen, new EngineError(e.code, e.message, { fatal: e.severity === "fatal", ...(e.httpStatus !== undefined ? { httpStatus: e.httpStatus } : {}) }));
        }
      },
      log: (level, message, data) => void this.logger.log(level, "drm", message, data),
      capsChanged: () => this.pushAbrConstraints(),
      onFingerprintToken: (t) => {
        this.wmToken = t;
      },
      onLicenseOverlays: (cmds) => {
        for (const c of cmds) if (isPlainObject(c)) void this.acceptExternalOverlay(c as JsonObject, "license", null);
      },
      heartbeatFacts: () => this.heartbeatFacts(),
      pausePlayback: () => {
        try {
          this.sm.pause();
        } catch {
          // destroyed
        }
      },
      isLive: () => this.sm.isLive(),
      subscriberIdHash: () => (typeof this.host.subscriberId === "string" ? sha256SyncHex(this.host.subscriberId) : null),
    });

    this.engineServices = {
      platform: services,
      clock: this.clock,
      log: (level, message, data) => void this.logger.log(level, "engine", message, data),
      mapError: (input, table) => this.mapPlatformError(input, table),
      config: () => this.cfg,
    };

    const raise9002 = (message: string): OpenPlayerError => this.callError(9002, message);
    const stubs = unsupportedApis(raise9002);
    this.drm = {
      getKeySystem: () => {
        this.assertAlive("drm.getKeySystem");
        return this.drmManager.keySystem();
      },
      getSecurityLevel: () => {
        this.assertAlive("drm.getSecurityLevel");
        return this.drmManager.securityLevel();
      },
      getHdcpLevel: () => (this.destroyed ? Promise.reject(this.callError(9010, "drm.getHdcpLevel() on a destroyed player")) : this.drmManager.hdcpLevel()),
      prefetchLicense: async (source) => {
        if (this.destroyed) throw this.callError(9010, "drm.prefetchLicense() on a destroyed player");
        if (!isPlainObject(source)) throw this.callError(9010, "drm.prefetchLicense() needs a Source");
        await this.drmManager.prefetch(source as unknown as Record<string, unknown>);
      },
      setRequestFilter: (fn) => {
        this.assertAlive("drm.setRequestFilter");
        if (fn !== null && typeof fn !== "function") throw this.callError(9010, "drm.setRequestFilter() needs a function or null");
        this.drmManager.setRequestFilter(fn as DrmRequestFilter | null);
      },
      setResponseFilter: (fn) => {
        this.assertAlive("drm.setResponseFilter");
        if (fn !== null && typeof fn !== "function") throw this.callError(9010, "drm.setResponseFilter() needs a function or null");
        this.drmManager.setResponseFilter(fn as DrmResponseFilter | null);
      },
      listOfflineLicenses: () => Promise.reject(this.callError(9002, `drm.listOfflineLicenses(): offline licenses are not available on this platform (§S6.8)`)),
      removeOfflineLicense: () => Promise.reject(this.callError(9002, `drm.removeOfflineLicense(): offline licenses are not available on this platform (§S6.8)`)),
    };
    this.commands = {
      connect: async () => {
        if (this.destroyed) throw this.callError(9010, "commands.connect() on a destroyed player");
        this.channel.connect();
      },
      disconnect: async () => {
        if (this.destroyed) throw this.callError(9010, "commands.disconnect() on a destroyed player");
        this.channel.disconnect();
      },
      status: () => {
        this.assertAlive("commands.status");
        return this.channel.status();
      },
      registerHandler: (type, fn) => {
        this.assertAlive("commands.registerHandler");
        try {
          return this.channel.registerHandler(String(type), fn);
        } catch (e) {
          throw this.callError(9010, e instanceof Error ? e.message : String(e));
        }
      },
      getInbox: async () => {
        if (this.destroyed) throw this.callError(9010, "commands.getInbox() on a destroyed player");
        return this.channel.getInbox();
      },
      markRead: async (id) => {
        if (this.destroyed) throw this.callError(9010, "commands.markRead() on a destroyed player");
        if (!(await this.channel.markRead(String(id)))) throw this.callError(9010, `no inbox message ${String(id)}`);
      },
      deleteMessage: async (id) => {
        if (this.destroyed) throw this.callError(9010, "commands.deleteMessage() on a destroyed player");
        if (!(await this.channel.deleteMessage(String(id)))) throw this.callError(9010, `no inbox message ${String(id)}`);
      },
    };
    this.timeline = stubs.timeline;
    this.thumbnails = stubs.thumbnails;
    this.ads = stubs.ads;
    this.analytics = stubs.analytics;
    this.captions = stubs.captions;
    this.liveTv = stubs.liveTv;
    this.offline = stubs.offline;

    this.config = {
      get: () => {
        this.assertAlive("config.get");
        return deepClone(this.cfg);
      },
      getLocks: () => {
        this.assertAlive("config.getLocks");
        return [...this.locks];
      },
      configure: (patch) => {
        this.assertAlive("config.configure");
        return this.configure(isPlainObject(patch) ? patch : {});
      },
      refresh: () => (this.destroyed ? Promise.reject(this.callError(9010, "config.refresh() on a destroyed player")) : this.refresh()),
    };

    this.overlays = {
      show: async (cmd) => {
        this.assertAlive("overlays.show");
        if (!isPlainObject(cmd)) throw this.callError(6004, "overlays.show needs an overlay command object");
        let sigKid: string | null = null;
        const ovCfg = this.section("overlays");
        if (ovCfg.requireSignatureForApi === true) {
          const chk = await this.verifyOverlaySignature(cmd);
          if (!chk.ok) {
            this.overlayRejected("api", typeof cmd.id === "string" ? cmd.id : null, 6001, chk.reason, chk.message);
            throw this.callError(6001, `overlay rejected: ${chk.message}`);
          }
          sigKid = chk.kid;
        }
        let id: string;
        try {
          id = this.scheduler.show(cmd, "api", { sigKid });
        } catch (e) {
          const code = typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 6004;
          if (code !== 6002) this.overlayRejected("api", typeof cmd.id === "string" ? cmd.id : null, code, "overlay-invalid", (e as Error).message);
          throw this.callError(code, (e as Error).message);
        }
        await this.scheduler.idle();
        return { id };
      },
      update: async (id, patch) => {
        this.assertAlive("overlays.update");
        const cur = this.scheduler.current("api", String(id));
        if (!cur) throw this.callError(6004, `overlays.update(): no overlay ${String(id)} shown through the API`);
        if (!isPlainObject(patch) || "id" in patch || "kind" in patch) throw this.callError(6004, "overlays.update() needs a merge patch that keeps id and kind");
        const v = validateOverlay(mergePatch(cur.raw, patch), { defaultScope: "content", overlaysConfig: this.section("overlays") });
        if (!v.ok) throw this.callError(6004, v.message);
        for (const w of v.warnings) this.raise(w.code, { message: w.message, ...(w.reason !== undefined ? { reason: w.reason } : {}) });
        this.scheduler.update("api", v.overlay);
        await this.scheduler.idle();
      },
      hide: async (id) => {
        this.assertAlive("overlays.hide");
        this.scheduler.hide(String(id), "api", "removed");
        await this.scheduler.idle();
      },
      clear: async (filter) => {
        this.assertAlive("overlays.clear");
        const f: { layer?: string; kind?: string } = {};
        if (isPlainObject(filter) && typeof filter.layer === "string") f.layer = filter.layer;
        if (isPlainObject(filter) && typeof filter.kind === "string") f.kind = filter.kind;
        this.scheduler.clearNamespace("api", f, "removed");
        await this.scheduler.idle();
      },
      list: () => {
        this.assertAlive("overlays.list");
        return this.scheduler.list();
      },
      setAppScreen: (name) => {
        this.assertAlive("overlays.setAppScreen");
        this.appScreen = String(name);
      },
    };

    this.diagnostics = {
      setLogLevel: (l) => {
        this.assertAlive("diagnostics.setLogLevel");
        if (!isLogLevel(l)) throw this.callError(9010, `unknown log level ${String(l)}`);
        this.logger.setLevel(l);
      },
      getLogs: (n) => {
        this.assertAlive("diagnostics.getLogs");
        return this.logger.records(n);
      },
      uploadLogs: (opts) => this.uploadLogs(opts ?? {}),
      setStatsOverlay: () => {
        this.assertAlive("diagnostics.setStatsOverlay");
        throw this.callError(9002, `diagnostics.setStatsOverlay() is not available yet: ${SUBAPI_PHASES.statsOverlay}`);
      },
    };

    if (services.display) {
      this.unsubDisplay.push(services.display.onViewResize((size) => this.onViewResize(size)));
    }

    const self = this;
    const internals: PlayerInternals = {
      clock: this.clock,
      get generation() {
        return self.sm.generation;
      },
      logger: this.logger,
      stateSnapshot: () => ({ ...this.sm.snapshot() }),
      sessionId: () => this.sessionId,
      overlayRects: () => this.scheduler.rects(),
      flush: (settle) => this.flush(settle),
      engineEventCounts: () => ({ accepted: this.accepted, discarded: this.discarded }),
      activeEngine: () => this.active,
      emitPlatformEvent: (type, data) => {
        if (this.destroyed) return;
        this.emit(type, data);
        // §S7.7 rule 10: a player- or app-scope host draws nothing while the page is hidden.
        if (type === "visibilitychange" && this.scopeAchieved !== "system") this.scheduler.setBackground(data.visible === false);
      },
      raise: (code, extras) => this.raise(code, extras),
      overlayAction: async (id, action, input) => {
        if (this.destroyed) return false;
        return this.scheduler.actOn(id, action === "acknowledge" ? "acknowledged" : "dismissed", input);
      },
      setAppBackground: (background) => {
        if (this.destroyed) return;
        this.emit("visibilitychange", { visible: !background });
        if (this.scopeAchieved !== "system") this.scheduler.setBackground(background);
      },
      setUnrenderableSurface: (on, surface) => this.onUnrenderableSurface(on, surface),
      overlayHost: () => this.scheduler.host?.describe?.() ?? null,
      complianceOverlays: () => this.scheduler.hasCompliance(),
    };
    INTERNALS.set(this, internals);
  }

  // ------------------------------------------------------------------ creation (F1)

  static async create(options: CreateOptions, services: PlatformServices, engines: readonly EngineFactory[], env: PlayerEnvironment): Promise<PlayerImpl> {
    const hooks = env.hooks ?? {};
    const res = env.resources ?? {};
    const clock = services.clock;
    const catalogue = res.catalogue ?? new ErrorCatalogue();
    const createErr = (code: number, extras: ErrorExtras): OpenPlayerError => new OpenPlayerError(catalogue.get(code), extras, { ts: isoMillis(clock.wallNow()), sessionId: null, supportSuffix: null, position: null });
    const rng: RandomSource = typeof hooks.seed === "number" ? new ReferenceGenerator(hooks.seed) : new CsprngRandom((n) => services.crypto.randomBytes(n));
    // The command channel's jitter draws from a stream of its own, so overlay draws (§S7.7 rule 12) stay reproducible.
    const channelRng: RandomSource = typeof hooks.seed === "number" ? new ReferenceGenerator(hooks.seed) : new CsprngRandom((n) => services.crypto.randomBytes(n));
    const host = isPlainObject(options.host) ? (options.host as Record<string, unknown>) : {};
    const device = services.device.info();
    const deviceId = hooks.deviceId ?? (await services.device.deviceId());
    const geo = isPlainObject(host.geo) ? host.geo : {};
    const profileMap = new Map<string, ComplianceProfile>();
    for (const p of hooks.profiles ?? []) profileMap.set(p.id, p);
    const platformDefaults = hooks.platformDefaults ?? res.platformDefaults ?? {};
    const cm = new ConfigManager({
      schemas: res.schemas ?? null,
      validator: res.validator ?? null,
      sha256: (d) => sha256Sync(d),
      loadProfile: (id) => profileMap.get(id) ?? res.profile?.(id),
      platformDefaults,
      device: {
        deviceId,
        platform: device.platform,
        family: device.family,
        formFactor: device.formFactor,
        deviceClass: device.deviceClass,
        osVersion: device.osVersion,
        model: device.model,
        manufacturer: device.manufacturer,
        country: typeof geo.country === "string" ? geo.country : undefined,
        region: typeof geo.region === "string" ? geo.region : undefined,
      },
    });
    const tokenProviders: Record<string, TokenProvider> = { ...(options.tokenProviders ?? {}) };
    const rt: MacroRuntime = { sha256: (d) => sha256Sync(d), randomBytes: (n) => services.crypto.randomBytes(n), wallNow: () => clock.wallNow(), localDate: localDateFn(device.timezone) };
    const idShort = await deviceIdShort((d) => sha256Sync(d), deviceId);
    let player: PlayerImpl | null = null;
    const preValues = (config: Record<string, unknown>): MacroValues => {
      if (player) return player.macroValues();
      const app = sectionOf(config, "app");
      const attrs = isPlainObject(host.attributes) ? (host.attributes as Record<string, string | number | boolean>) : {};
      return {
        device: deviceValues(device, deviceId, idShort, null),
        app: { id: app.id as string, name: app.name as string, version: app.version as string, tenantId: app.tenantId as string },
        user: userValues(host),
        host: attrs,
        player: { version: env.packageVersion ?? PACKAGE_VERSION_DEFAULT, specVersion: PLAYER_SPEC_VERSION, engine: null },
        geo: isPlainObject(host.geo) ? (host.geo as Record<string, string>) : {},
      };
    };
    const docs = new ConfigDocuments({
      http: services.http,
      clock,
      crypto: services.crypto,
      storage: services.storage,
      macroValues: preValues,
      macroRuntime: rt,
      tokenProviders,
      ...(res.loadBundle ? { loadBundle: res.loadBundle } : {}),
      log: (level, message, data) => {
        if (player) player.logger.log(level, "config", message, data);
      },
    });

    // Layer 5: the main document (an object, or a URL / bundle:// reference).
    let main: Record<string, unknown> = {};
    if (typeof options.config === "string") {
      const r = await docs.loadDocument(options.config, "config", {});
      if (!r.doc) throw createErr(r.code === 7004 || r.code === 7009 ? r.code : 7003, { message: `main configuration ${options.config} not loaded: ${r.message}`, severity: "fatal" });
      main = r.doc;
    } else if (isPlainObject(options.config)) {
      main = options.config;
    }

    // Layer 4: extends documents.
    const exts: Record<string, unknown>[] = [];
    const warnings: OpenPlayerError[] = [];
    for (const ref of Array.isArray(main.extends) ? main.extends : []) {
      if (typeof ref !== "string") continue;
      const r = await docs.loadDocument(ref, "config", main);
      if (r.doc) exts.push(r.doc);
      else warnings.push(createErr(r.code ?? 7003, { message: `extends ${ref} skipped: ${r.message}`, severity: r.code === 7004 ? "warning" : "recoverable" }));
    }
    // Layer 6: remote configuration (read from layers 1, 2, 4 and 5).
    const m5 = mergeAll([cm.defaults, platformDefaults, ...exts, main], cm.keyed);
    const remote = await docs.fetchRemote(m5, createErr, warnings);
    if (remote.fatal) throw remote.fatal;
    const configOverrides = isPlainObject(options.configOverrides) ? options.configOverrides : undefined;
    const resolved = await cm.resolve({ extends: exts, main, remote: remote.layer, configOverrides: configOverrides ?? null });
    const fatalIssue = resolved.issues.find((i) => i.severity === "fatal");
    if (fatalIssue) throw createErr(7001, { message: fatalIssue.message, reason: fatalIssue.reason ?? "validation", severity: "fatal" });

    // Plugins and engines (§S2.1, §S5): configuration entries must name registered plugins (7007).
    const plugins = (Array.isArray(options.plugins) ? options.plugins : []).filter((p): p is Plugin => typeof p === "object" && p !== null && typeof (p as Plugin).name === "string");
    const names = new Set(plugins.map((p) => p.name));
    for (const entry of Array.isArray(resolved.config.plugins) ? resolved.config.plugins : []) {
      if (isPlainObject(entry) && typeof entry.name === "string" && !names.has(entry.name)) {
        throw createErr(7007, { message: `configuration plugin ${String(entry.id)} names ${entry.name}, which is not registered`, severity: "fatal", reason: entry.name });
      }
    }
    const allEngines: EngineFactory[] = [];
    for (const f of [...engines, ...plugins.flatMap((p) => [...(p.engines ?? [])])]) if (!allEngines.some((x) => x.id === f.id)) allEngines.push(f);

    // Overlay host scope (§S7.6): the widest scope the platform offers up to the requested one.
    const overlays = sectionOf(resolved.config, "overlays");
    const hostCfg = sectionOf(overlays, "host");
    const scope = (typeof hostCfg.scope === "string" ? hostCfg.scope : "app") as OverlayHostScope;
    const offered: readonly OverlayHostScope[] = services.display?.overlayScopes ?? ["player", "app"];
    const order: OverlayHostScope[] = ["player", "app", "system"];
    let scopeAchieved: OverlayHostScope = scope;
    if (!offered.includes(scope)) {
      const lower = order.slice(0, Math.max(0, order.indexOf(scope))).reverse().find((s) => offered.includes(s));
      scopeAchieved = lower ?? "player";
    }
    const capabilityFlags = [...new Set(allEngines.flatMap((f) => capabilityNames(f.capabilities)))];
    const runtimeDoc = { config: resolved.config, platform: device.platform, family: device.family, formFactor: device.formFactor, overlayScope: scopeAchieved, capabilities: capabilityFlags, plugins: plugins.map((p) => p.name) };
    const strict = isPlainObject(resolved.config.compliance) && resolved.config.compliance.strict === true;
    const runtimeFailures = evaluateProfileGuards(resolved.profiles, "runtime", runtimeDoc, device.platform).filter((g) => !g.passed);
    if (runtimeFailures.length && strict) {
      const g = runtimeFailures[0]!;
      throw createErr(7001, { message: `runtime guard ${g.profileId}/${g.guardId} failed: ${g.message}`, reason: g.guardId, severity: "fatal" });
    }

    const p = new PlayerImpl(services, {
      env,
      rng,
      channelRng,
      cm,
      resolved: { config: resolved.config, locks: resolved.locks, profiles: resolved.profiles },
      baseLayers: { extends: exts, main, configOverrides },
      host,
      deviceId,
      idShort,
      tokenProviders,
      scope,
      scopeAchieved,
      engines: allEngines,
      plugins,
      docs,
      rt,
    });
    player = p;
    for (const w of warnings) p.emitError(w);
    for (const i of resolved.issues) p.emitIssue(i);
    for (const g of runtimeFailures) p.raise(7001, { message: `runtime guard ${g.profileId}/${g.guardId} failed: ${g.message}`, severity: "recoverable", reason: g.guardId });
    if (scopeAchieved !== scope) p.raise(9004, { message: `overlay host scope ${scope} is not available on this platform; using ${scopeAchieved}` });
    // §S7.6: the platform's overlay host (web: a closed shadow root) draws what the scheduler shows.
    if (services.overlayHost) p.scheduler.attachRenderer(services.overlayHost, scopeAchieved);
    // §S7.7 rule 11: the overlay host attaches at create() for scopes app and system.
    if (scopeAchieved !== "player") p.scheduler.startLocalSchedule(false);
    // §S16.2 keyset, §S7.7 rule 9 stored EMM-class overlays, §S12 held commands, acks and the device block.
    void p.keys.load();
    await p.scheduler.restore();
    await p.setupPlugins();
    await p.channel.start();
    p.scheduleRemoteRefresh();
    p.logger.log("info", "platform", "player created", { package: p.packageName, version: p.packageVersion, engines: allEngines.map((f) => f.id), platform: device.platform, keyChain: p.chain });
    await p.scheduler.idle();
    return p;
  }

  // ------------------------------------------------------------------ helpers

  section(name: string): Record<string, unknown> {
    return sectionOf(this.cfg, name);
  }

  private runtime(): { ts: string; sessionId: string | null; supportSuffix: string | null; position: number | null } {
    return {
      ts: isoMillis(this.clock.wallNow()),
      sessionId: this.sessionId,
      supportSuffix: this.sessionId ? supportSuffix(this.sessionId) : this.playerSuffix,
      position: this.source ? this.sm.position : null,
    };
  }

  makeError(code: number, extras: ErrorExtras = {}, callSession?: string | null): OpenPlayerError {
    const x: ErrorExtras = { ...extras };
    if (x.attempts === undefined) x.attempts = this.retryAttempts;
    if (x.url !== undefined) x.url = this.logger.redactUrl(x.url);
    const rt = this.runtime();
    if (callSession !== undefined) {
      // An error that rejects an API call carries the session in which the call was made (§S13.1).
      rt.sessionId = callSession;
      rt.supportSuffix = callSession ? supportSuffix(callSession) : this.playerSuffix;
    }
    return new OpenPlayerError(this.catalogue.get(code), x, rt);
  }

  /** An error that rejects an API call: logged, never emitted as an event (§S13.1). */
  private callError(code: number, message: string): OpenPlayerError {
    const e = this.makeError(code, { message });
    this.logger.log("warn", "platform", `API call rejected: ${code} ${e.name}: ${message}`, { code });
    return e;
  }

  private assertAlive(method: string): void {
    if (this.destroyed) throw this.callError(9010, `${method}() on a destroyed player`);
  }

  private recordError(data: JsonObject): void {
    const sev = String(data.severity);
    const level: LogLevel = sev === "fatal" ? "fatal" : sev === "recoverable" ? "error" : "warn";
    this.logger.log(level, categoryLog(Number(data.code)), `${String(data.code)} ${String(data.name)}: ${String(data.message)}`, { code: data.code ?? null, platformCode: data.platformCode ?? null, severity: sev });
    this.lastErrors.push(data);
    if (this.lastErrors.length > 20) this.lastErrors.shift();
  }

  /** Emits an error object as `error` (fatal) or `warning` (§S13.1) and logs it (§S11). */
  emitError(e: OpenPlayerError): void {
    const data = e.toJSON();
    this.recordError(data);
    this.emit(e.severity === "fatal" ? "error" : "warning", data);
  }

  /** Raises a non-fatal error (warning event). */
  raise(code: number, extras: ErrorExtras = {}): OpenPlayerError {
    const e = this.makeError(code, extras);
    this.emitError(e);
    return e;
  }

  private emitIssue(i: ConfigIssue): void {
    const extras: ErrorExtras = { message: i.message, severity: i.code === 7001 ? "recoverable" : "warning" };
    if (i.reason !== undefined) extras.reason = i.reason;
    this.emitError(this.makeError(i.code, extras));
  }

  private emit(type: string, data: JsonObject): void {
    this.hooks.onEvent?.(type, data);
    const set = this.listeners.get(type);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      try {
        (fn as (e: JsonObject) => void)(data);
      } catch (e) {
        this.logger.log("error", "plugin", `listener for ${type} threw`, { error: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  private onStateMachineEvent(type: string, data: JsonObject): void {
    switch (type) {
      case "error":
      case "warning":
        this.recordError(data);
        break;
      case "firstframe":
        if (typeof data.startupMs === "number") this.stats.startupMs = data.startupMs;
        break;
      case "bufferingend":
        if (data.cause === "rebuffer") {
          this.stats.rebufferCount++;
          this.stats.rebufferMs += typeof data.durationMs === "number" ? data.durationMs : 0;
        }
        break;
      case "loaded":
        this.tracksPublished = true;
        break;
      case "pause":
        if (data.reason === "api" || data.reason === "user") queueMicrotaskSafe(() => this.scheduler.lifecycle("pause"));
        break;
      case "statechange":
        if (data.to === "ended") queueMicrotaskSafe(() => this.scheduler.lifecycle("content-end"));
        if (data.to === "error") this.stateBeforeError = typeof data.from === "string" ? data.from : null;
        // §S6.7: the heartbeat runs from the first `playing` of a load (and again after `ended` or a denial pause).
        if (data.to === "playing") this.drmManager.onPlaybackStarted();
        if (data.to === "error" || data.to === "ended" || data.to === "stopped") this.drmManager.onPlaybackStopped();
        break;
      default:
        break;
    }
    this.emit(type, data);
    if (type === "error") this.maybeAutoRetry(data);
  }

  private onFirstFrame(): void {
    if (this.pendingNaturalSize) this.naturalSize = this.pendingNaturalSize;
    if (this.scopeAchieved === "player") this.scheduler.startLocalSchedule(true);
    else if (this.naturalSize) this.scheduler.relayout();
    // §S7.10 automatic rating card at the programme start.
    const rating = isPlainObject(this.source?.rating) ? (this.source!.rating as Record<string, unknown>) : null;
    if (rating && typeof rating.system === "string" && typeof rating.value === "string") {
      this.scheduler.startRatingCard({ system: rating.system, value: rating.value, ...(Array.isArray(rating.descriptors) ? { descriptors: rating.descriptors as string[] } : {}) }, this.section("parental").ratingCards !== false);
    }
    // §S7.7 rule 3 event: starts.
    this.scheduler.onPosition(this.sm.position, "firstframe");
    this.scheduler.lifecycle("content-start");
    const ch = typeof this.source?.channelId === "string" ? this.source.channelId : null;
    if (ch !== null && this.previousChannelId !== null && ch !== this.previousChannelId) this.scheduler.lifecycle("zap");
  }

  private onViewResize(size: { width: number; height: number }): void {
    if (this.destroyed) return;
    this.view = { width: size.width, height: size.height };
    this.emit("resize", { width: size.width, height: size.height });
    this.scheduler.relayout();
  }

  private async flush(settle?: () => Promise<void>): Promise<void> {
    for (let i = 0; i < 3; i++) {
      if (settle) await settle();
      else await Promise.resolve();
      await this.scheduler.idle();
    }
  }

  macroValues(): MacroValues {
    const app = this.section("app");
    const src = this.source ?? {};
    const attrs = isPlainObject(this.host.attributes) ? (this.host.attributes as Record<string, string | number | boolean>) : {};
    const live = src.isLive === true || this.sm.isLive();
    const dur = this.sm.getDuration();
    return {
      device: deviceValues(this.device, this.deviceId, this.idShort, this.view),
      app: { id: app.id as string, name: app.name as string, version: app.version as string, tenantId: app.tenantId as string },
      user: userValues(this.host),
      host: attrs,
      session: { id: this.sessionId ?? undefined, startedAt: this.sessionStartedAt ?? undefined },
      content: this.source
        ? {
            id: src.contentId as string,
            channelId: src.channelId as string,
            type: live ? (typeof src.channelId === "string" ? "linear" : "live") : "vod",
            title: src.title as string,
            durationSec: Number.isFinite(dur) ? dur : undefined,
          }
        : {},
      player: { version: this.packageVersion, specVersion: PLAYER_SPEC_VERSION, engine: this.active?.id ?? null },
      geo: isPlainObject(this.host.geo) ? (this.host.geo as Record<string, string>) : {},
      subscriber: { id: this.host.subscriberId as string, vc: attrs.vc as string },
      wm: { token: this.wmToken ?? undefined },
    };
  }

  // ------------------------------------------------------------------ overlays and commands (§S7, §S12)

  private subscriberIdHash(): string | null {
    return typeof this.host.subscriberId === "string" ? sha256SyncHex(this.host.subscriberId) : null;
  }

  /** Device, identity and playing facts for Target matching (§S12.2 step 6, §S7.3 target). */
  private targetFacts(): TargetFacts {
    const ident = this.section("identity");
    const geo = isPlainObject(this.host.geo) ? this.host.geo : {};
    const src = this.source ?? {};
    const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
    return {
      deviceId: this.deviceId,
      platform: this.device.platform,
      userId: str(this.host.userId),
      userSalt: ident.hash === undefined || ident.hash === "client" ? str(ident.salt) : null,
      subscriberId: str(this.host.subscriberId),
      householdId: str(this.host.householdId),
      groups: Array.isArray(this.host.groups) ? this.host.groups.filter((g): g is string => typeof g === "string") : [],
      country: str(geo.country),
      region: str(geo.region),
      channelId: str(src.channelId),
      contentId: str(src.contentId),
    };
  }

  /** Overlay text with the overlay-text macros (§S4.5 subscriber.*, overlay.*). */
  private resolveOverlayText(template: string, overlayId: string, instance: number, remaining?: string): Promise<string> {
    return expandTemplate(template, { kind: "text", overlayText: true, values: { ...this.macroValues(), overlay: { id: overlayId, instance, ...(remaining !== undefined ? { remaining } : {}) } } }, this.rt);
  }

  /** §S7.4 rule 9: the overlay's own signature, by a key authorised for purpose overlay and the app's tenant. */
  private async verifyOverlaySignature(cmd: Record<string, unknown>): Promise<{ ok: true; kid: string } | { ok: false; reason: string; message: string }> {
    await this.keys.ready();
    const chk = await this.keys.verify(typeof cmd.sig === "string" ? cmd.sig : null, signedPayloadOf(cmd));
    if (!chk.ok) return { ok: false, reason: chk.reason, message: chk.message };
    const tenant = typeof this.section("app").tenantId === "string" ? (this.section("app").tenantId as string) : null;
    if (!keyAuthorises(chk.key, "overlay", { tenant })) return { ok: false, reason: "key-not-authorised", message: `kid ${chk.kid} is not authorised to sign overlays for tenant ${String(tenant)}` };
    return { ok: true, kid: chk.kid };
  }

  /** command_rejected for an overlay that did not arrive over the command channel (§S10.3). */
  private overlayRejected(channel: OverlaySource, overlayId: string | null, code: number, reason: string, message: string): void {
    this.logger.log("warn", "overlay", `overlay ${overlayId ?? "?"} from ${channel} rejected (${code} ${reason}): ${message}`);
    const ch = channel === "api" || channel === "license" ? channel : channel.startsWith("inband") ? "inband" : "command";
    this.analyticsRecord("command_rejected", { channel: ch, command_id: overlayId, issuer: null, seq: null, type: null, code, reason: analyticsRejectReason(reason), subscriber_id_hash: this.subscriberIdHash() }, "compliance");
  }

  /** In-band carriage (§S7.5): metadata → overlay command. */
  private async handleInband(ev: Extract<EngineEvent, { type: "metadata" }>): Promise<void> {
    if (this.destroyed) return;
    const r = this.inband.map(ev, sectionOf(this.section("overlays"), "inband"));
    if (r.kind === "none" || r.kind === "duplicate") return;
    if (r.kind === "invalid") {
      this.raise(6004, { message: r.message, reason: r.reason });
      this.overlayRejected(r.source, null, 6004, "overlay-invalid", r.message);
      return;
    }
    await this.acceptExternalOverlay(r.command, r.source, r.carriageTime);
  }

  /**
   * In-band and licence overlays (§S7.5): signature when overlays.inband.requireSignature (default true; a present
   * signature is always checked), validation, then scheduling; in-band commands are timed at their carriage time.
   */
  private async acceptExternalOverlay(cmd: JsonObject, source: OverlaySource, carriageTime: number | null): Promise<void> {
    const gen = this.contentGen;
    const id = typeof cmd.id === "string" ? cmd.id : null;
    const required = sectionOf(this.section("overlays"), "inband").requireSignature !== false;
    let sigKid: string | null = null;
    if (required || typeof cmd.sig === "string") {
      const chk = await this.verifyOverlaySignature(cmd);
      if (this.destroyed || (source !== "license" && gen !== this.contentGen)) return;
      if (!chk.ok) {
        if (required) {
          this.raise(6001, { message: `overlay ${id ?? "?"} from ${source}: ${chk.message}`, reason: chk.reason });
          this.overlayRejected(source, id, 6001, chk.reason, chk.message);
          return;
        }
      } else sigKid = chk.kid;
    }
    const v = validateOverlay(carriageTime !== null ? withCarriageStart(cmd, carriageTime) : cmd, { defaultScope: "content", overlaysConfig: this.section("overlays") });
    if (!v.ok) {
      this.raise(v.code, { message: `overlay from ${source}: ${v.message}`, reason: v.reason });
      this.overlayRejected(source, id, v.code, "overlay-invalid", v.message);
      return;
    }
    for (const w of v.warnings) this.raise(w.code, { message: w.message, ...(w.reason !== undefined ? { reason: w.reason } : {}) });
    // In-band carriage reaches every viewer of the content: its target is ignored (§S7.2, §S7.3 target).
    if (source.startsWith("inband")) v.overlay.target = null;
    const origin: ItemOrigin = { namespace: source === "license" ? "license" : "inband", issuer: null, commandSeq: null, commandId: null, commandType: null, sigKid, ack: null };
    if (this.scheduler.accept(v.overlay, source, origin) === "expired") this.raise(6002, { message: `overlay ${v.overlay.id} from ${source} expired before it was displayed (§S7.4 rule 8)` });
  }

  private async commandStop(reason: string, message: string | null): Promise<void> {
    this.logger.log("info", "command", `player.stop: ${reason}${message ? ` (${message})` : ""}`);
    if (this.source) await this.unload().catch(() => undefined);
  }

  /** player.reload (§S12.3): the current source at the current position (live: the live edge), like an auto-retry. */
  private async commandReload(): Promise<boolean> {
    if (!this.lastSource || !this.source) return false;
    const src: Record<string, unknown> = { ...this.lastSource };
    if (this.sm.isLive()) delete src.startPosition;
    else src.startPosition = this.sm.position;
    const resume = this.sm.state === "playing" || this.sm.state === "buffering";
    this.loadInternal(src as unknown as Source, true).catch(() => undefined);
    if (resume) this.sm.play("auto").catch(() => undefined);
    return true;
  }

  /** emergency.alert tuneTo.url: loads the URL now and, with returnAfterSec, the previous source afterwards. */
  private async commandTune(url: string, returnAfterSec: number | null): Promise<void> {
    if (this.block) return;
    const prev = this.lastSource;
    this.cancelRetry();
    this.retryAttempts = 0;
    this.loadInternal({ url } as Source, false).catch(() => undefined);
    this.sm.play("auto").catch(() => undefined);
    if (returnAfterSec !== null && prev) {
      if (this.tuneReturnTimer !== null) this.clock.clearTimer(this.tuneReturnTimer);
      this.tuneReturnTimer = this.clock.setTimer(() => {
        this.tuneReturnTimer = null;
        if (this.destroyed || this.block) return;
        this.loadInternal(prev as unknown as Source, false).catch(() => undefined);
        this.sm.play("auto").catch(() => undefined);
      }, returnAfterSec * 1000);
    }
  }

  /** device.block / device.unblock (§S12.3): playback stops and 7012 is raised; load() and play() reject meanwhile. */
  private applyBlock(b: DeviceBlock | null, fresh: boolean): void {
    this.block = b;
    if (!b) {
      this.logger.log("info", "command", "device unblocked");
      return;
    }
    if (this.source) void this.unload().catch(() => undefined);
    if (fresh) this.analyticsRecord("device_blocked", { source: "command", command_id: b.commandId, issuer: b.issuer, reason: b.reason, until: b.until, subscriber_id_hash: this.subscriberIdHash() }, "compliance");
    this.raise(7012, { message: b.message, reason: b.reason, severity: "fatal" });
  }

  /** §S7.15: playback moved to (or left) a surface the overlay host cannot draw on. */
  private onUnrenderableSurface(on: boolean, surface: string): void {
    if (this.destroyed) return;
    if (on) {
      const mode = this.section("overlays").unrenderableSurface ?? "prevent";
      if (this.scheduler.hasCompliance()) this.raise(6009, { message: `playback moved to ${surface}, where overlays cannot be drawn (overlays.unrenderableSurface ${String(mode)})`, reason: surface });
      this.scheduler.setHidden("unrenderable-surface", true);
    } else this.scheduler.setHidden("unrenderable-surface", false);
  }

  /** Builds and sends one request from templates (§S4.5). */
  async request(tpl: TemplatedRequest, opts: TemplatedRequestOptions): Promise<TemplatedResponse> {
    const values = this.macroValues();
    if (opts.challenge) values.challenge = { base64: base64(opts.challenge), base64url: base64url(opts.challenge), hex: toHex(opts.challenge) };
    let expanded;
    try {
      const ro: Parameters<typeof expandRequest>[1] = {
        purpose: opts.purpose,
        values,
        tokenProviders: this.tokenProviders,
        drmTemplate: opts.drmTemplate ?? false,
        timeout: (ms) => new Promise<void>((r) => this.clock.setTimer(r, ms)),
      };
      if (opts.contentId !== undefined) ro.contentId = opts.contentId;
      if (opts.keySystem !== undefined) ro.keySystem = opts.keySystem;
      const t: Parameters<typeof expandRequest>[0] = { url: tpl.url };
      if (tpl.headers) t.headers = tpl.headers;
      if (tpl.body !== undefined) t.body = tpl.body;
      expanded = await expandRequest(t, ro, this.rt);
    } catch (e) {
      if (e instanceof MacroError) return { error: this.makeError(e.code, { message: `${opts.purpose} request not sent: ${e.message}`, severity: opts.needed ? "fatal" : "warning" }) };
      throw e;
    }
    try {
      const body = tpl.bodyBytes ?? expanded.body;
      const fetching = this.services.http.fetch({ method: tpl.method, url: expanded.url, headers: expanded.headers, body: body ?? null, purpose: opts.purpose });
      const response = opts.timeoutMs
        ? await Promise.race([fetching, new Promise<never>((_, rej) => this.clock.setTimer(() => rej(new Error(`timeout after ${opts.timeoutMs} ms`)), opts.timeoutMs!))])
        : await fetching;
      return { response };
    } catch (e) {
      return { networkError: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Expands DRM request templates (§S4.5, §S6.4 step 3): challenge.* in licence templates, fresh tokens. */
  private async expandDrm(t: { url: string; headers: Record<string, string>; texts: string[] }, o: ExpandOptions): Promise<{ url: string; headers: Record<string, string>; texts: string[] }> {
    const values = this.macroValues();
    if (o.contentId !== undefined) values.content = { ...(values.content ?? {}), id: o.contentId };
    if (o.challenge) values.challenge = { base64: base64(o.challenge), base64url: base64url(o.challenge), hex: toHex(o.challenge) };
    const ro: Parameters<typeof expandRequest>[1] = {
      purpose: o.purpose,
      values,
      tokenProviders: this.tokenProviders,
      drmTemplate: o.purpose === "license",
      refresh: o.refresh,
      timeout: (ms) => new Promise<void>((r) => this.clock.setTimer(r, ms)),
    };
    const src = this.source ?? {};
    const contentId = o.contentId ?? (typeof src.contentId === "string" ? src.contentId : undefined);
    if (contentId !== undefined) ro.contentId = contentId;
    if (o.keySystem !== undefined) ro.keySystem = o.keySystem;
    const ex = await expandRequest({ url: t.url, headers: t.headers, texts: t.texts }, ro, this.rt);
    return { url: ex.url, headers: ex.headers, texts: ex.texts ?? [] };
  }

  /** One HTTP request with a timeout on the player clock; rejects for network failures and timeouts. */
  private async sendRaw(r: { method: string; url: string; headers: Record<string, string>; body: Uint8Array | null; purpose: string; timeoutMs: number }): Promise<HttpResponseData> {
    let timer: TimerHandle | null = null;
    const fetching = this.services.http.fetch({ method: r.method, url: r.url, headers: r.headers, body: r.body, purpose: r.purpose });
    try {
      return await Promise.race([
        fetching,
        new Promise<never>((_, rej) => {
          timer = this.clock.setTimer(() => rej(new HttpError("timeout", `timeout after ${r.timeoutMs} ms`)), r.timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== null) this.clock.clearTimer(timer);
      fetching.catch(() => undefined);
    }
  }

  /** Fields of a concurrency heartbeat (§S6.7). */
  private heartbeatFacts(): { sessionId: string | null; deviceId: string; userId: string | null; contentId: string | null; state: string; positionSec: number | null; ts: string } {
    const st = this.sm.state;
    const state = st === "playing" || st === "paused" || st === "buffering" || st === "seeking" ? st : "paused";
    const ident = this.section("identity");
    const mode = typeof ident.hash === "string" ? ident.hash : "client";
    const uid = typeof this.host.userId === "string" && this.host.userId.length > 0 ? this.host.userId : null;
    const salt = typeof ident.salt === "string" && ident.salt.length > 0 ? ident.salt : null;
    const userId = uid === null ? null : mode === "client" ? sha256SyncHex(salt ? `${salt}:${uid}` : uid) : uid;
    const src = this.source ?? {};
    return {
      sessionId: this.sessionId,
      deviceId: this.deviceId,
      userId,
      contentId: typeof src.contentId === "string" && src.contentId.length > 0 ? src.contentId : null,
      state,
      positionSec: this.sm.firstFrameShown ? this.sm.position : null,
      ts: isoMillis(this.clock.wallNow()),
    };
  }

  /** Analytics record (§S10.2 envelope). P1 produces overlay proofs only; P4 adds sinks and the full catalogue. */
  private analyticsRecord(name: string, data: JsonObject, purpose: string): void {
    const sinks = Array.isArray(this.section("analytics").sinks) ? (this.section("analytics").sinks as unknown[]) : [];
    const sink = sinks.find((x) => isPlainObject(x) && (x.purpose ?? "analytics") === purpose && typeof x.id === "string") as { id: string } | undefined;
    const inSession = this.sessionId !== null && this.source !== null;
    const src = this.source ?? {};
    const seq = inSession ? ++this.sessionSeq : ++this.playerSeq;
    const live = src.isLive === true || this.sm.isLive();
    const dur = this.sm.getDuration();
    const event: JsonObject = {
      event_id: uuidv7(this.clock.wallNow(), this.services.crypto.randomBytes),
      event: name,
      seq,
      ts: isoMillis(this.clock.wallNow()),
      mono_ms: Math.floor(this.clock.now()),
      clock_offset_ms: null,
      session_id: inSession ? this.sessionId : null,
      player_id: this.id,
      content: inSession
        ? {
            id: typeof src.contentId === "string" ? src.contentId : null,
            type: live ? (typeof src.channelId === "string" ? "linear" : "live") : "vod",
            channel_id: typeof src.channelId === "string" ? src.channelId : null,
            duration_s: Number.isFinite(dur) ? dur : null,
            rating: null,
          }
        : null,
      playback: inSession
        ? {
            position_s: this.sm.position, state: this.sm.state, context: "content", engine: this.active?.id ?? null, bitrate_kbps: intOrNull(this.tracks.currentVariant()?.bitrateKbps),
            width: this.naturalSize?.width ?? null, height: this.naturalSize?.height ?? null, fps: null, video_codec: null,
            audio_codec: null, audio_lang: this.tracks.audioLanguage(), text_lang: null, rate: this.rate, volume: this.volume, muted: this.muted, fullscreen: this.services.display?.isFullscreen?.() ?? false,
            pip: this.services.display?.isPictureInPicture?.() ?? false, casting: false, live_latency_s: this.stats.latencySec, buffer_s: null, bandwidth_kbps: intOrNull(this.stats.bandwidthKbps), cdn: null,
          }
        : null,
      data,
    };
    this.logger.log("debug", "analytics", `analytics event ${name}`, { sink: sink?.id ?? "capture", purpose });
    this.hooks.onAnalytics?.({ sink: sink?.id ?? "capture", purpose, event });
  }

  private mapPlatformError(input: MapInput, table?: EngineMappingTable): EngineErrorMapping | null {
    let mapper = this.mapper;
    if (table) {
      let m = this.mapperCache.get(table);
      if (!m) {
        m = new PlatformErrorMapper([...this.mapper.sources, ...table.sources], this.mapper.common, [...this.mapper.rows, ...table.rows]);
        this.mapperCache.set(table, m);
      }
      mapper = m;
    }
    const r = mapper.resolve(input);
    if (r.via === "unknown-source" || r.via === "namespace-mismatch") return null;
    if (r.code === null) return { code: null, severity: "warning", via: r.via, rule: r.rule?.id ?? null };
    let severity = this.catalogue.get(r.code).severity;
    if (r.code >= 1002 && r.code <= 1004 && input.context?.requestType === "manifest") severity = "fatal";
    return { code: r.code, severity, via: r.via, rule: r.rule?.id ?? null };
  }

  // ------------------------------------------------------------------ plugins and remote refresh

  private async setupPlugins(): Promise<void> {
    const entries = Array.isArray(this.cfg.plugins) ? this.cfg.plugins.filter(isPlainObject) : [];
    for (const p of this.plugins) {
      if (typeof p.setup !== "function") continue;
      const mine = entries.filter((e) => e.name === p.name);
      const list = mine.length ? mine : [{ id: p.name, options: {} }];
      for (const e of list) {
        try {
          await p.setup({
            player: this,
            options: isPlainObject(e.options) ? (deepClone(e.options) as JsonObject) : {},
            id: typeof e.id === "string" ? e.id : p.name,
            log: (level, message, data) => void this.logger.log(level, "plugin", `${p.name}: ${message}`, data),
            drm: {
              addRequestFilter: (fn: (r: DrmRequest) => DrmRequest | Promise<DrmRequest>) => this.drmManager.addPluginFilters(fn, null),
              addResponseFilter: (fn: (r: DrmResponse) => DrmResponse | Promise<DrmResponse>) => this.drmManager.addPluginFilters(null, fn),
            },
          });
        } catch (err) {
          this.raise(7008, { message: `plugin ${p.name} failed in setup: ${err instanceof Error ? err.message : String(err)}`, reason: p.name });
        }
      }
    }
  }

  private scheduleRemoteRefresh(): void {
    if (this.refreshTimer !== null) this.clock.clearTimer(this.refreshTimer);
    this.refreshTimer = null;
    const remote = this.section("remote");
    if (typeof remote.url !== "string" || remote.url.length === 0) return;
    const sec = typeof remote.refreshIntervalSec === "number" && remote.refreshIntervalSec > 0 ? remote.refreshIntervalSec : 900;
    const b = this.services.crypto.randomBytes(2);
    const u = (((b[0] ?? 0) << 8) | (b[1] ?? 0)) / 65536;
    const delay = Math.round(sec * 1000 * (0.9 + 0.2 * u));
    this.refreshTimer = this.clock.setTimer(() => {
      this.refreshTimer = null;
      if (this.destroyed) return;
      void this.refresh().finally(() => this.scheduleRemoteRefresh());
    }, delay);
  }

  // ------------------------------------------------------------------ configuration API (§S2.1 ConfigApi)

  private configure(patch: Record<string, unknown>): ConfigureResult {
    const r = this.cm.configure({ config: this.cfg, locks: this.locks, profiles: this.profiles }, patch);
    for (const i of r.issues) this.emitIssue(i);
    const rejectedAll = r.result.rejected.some((x) => x.code === 7001);
    if (rejectedAll) {
      const reason = r.result.rejected.find((x) => x.code === 7001)!.reason;
      this.emit("config:error", { code: 7001, reason, rejected: toJsonValue(r.result.rejected) });
    } else if (r.changed) {
      this.cfg = r.config;
      this.patches.push(patch);
      this.emit("config:updated", { applied: r.result.applied, deferred: toJsonValue(r.result.deferred) });
      this.applyHot(r.result.applied);
    }
    return r.result;
  }

  private applyHot(applied: readonly string[]): void {
    this.logger.configure(this.section("logging"));
    if (applied.some((p) => p === "/" || p.startsWith("/streaming/abr"))) this.pushAbrConstraints();
    if (applied.some((p) => p === "/" || p.startsWith("/overlays/fingerprint"))) {
      if (this.scopeAchieved !== "player" || this.sm.firstFrameShown) this.scheduler.startLocalSchedule(this.scopeAchieved === "player");
    }
  }

  /** ConfigApi.refresh(): fetch layer 6 again and re-resolve layers 1–9 (§S4.3); rejected as a whole on failure. */
  private async refresh(): Promise<{ updated: boolean }> {
    const warnings: OpenPlayerError[] = [];
    const m5 = mergeAll([this.cm.defaults, this.hooks.platformDefaults ?? this.res.platformDefaults ?? {}, ...this.baseLayers.extends, this.baseLayers.main], this.cm.keyed);
    const remote = await this.docs.fetchRemote(m5, (code, extras) => this.makeError(code, extras), warnings);
    for (const w of warnings) this.emitError(w);
    if (remote.fatal) {
      this.emitError(this.makeError(remote.fatal.code, { message: remote.fatal.message, severity: "recoverable" }));
      return { updated: false };
    }
    const resolved = await this.cm.resolve({ extends: this.baseLayers.extends, main: this.baseLayers.main, remote: remote.layer, configOverrides: this.baseLayers.configOverrides ?? null, sessionId: this.sessionId });
    const fatal = resolved.issues.find((i) => i.severity === "fatal");
    if (fatal) {
      const e = this.makeError(7001, { message: `refresh rejected: ${fatal.message}`, severity: "recoverable", reason: fatal.reason ?? "validation" });
      this.emitError(e);
      this.emit("config:error", { code: 7001, reason: fatal.reason ?? "validation" });
      return { updated: false };
    }
    let config = resolved.config;
    for (const p of this.patches) config = mergeLayer(config, this.cm.configure({ config, locks: resolved.locks, profiles: resolved.profiles }, p).config, this.cm.keyed);
    for (const i of resolved.issues) this.emitIssue(i);
    this.cfg = config;
    this.locks = resolved.locks;
    this.profiles = resolved.profiles;
    this.emit("config:updated", { applied: ["/"], deferred: [] });
    this.applyHot(["/"]);
    return { updated: remote.layer !== null };
  }

  // ------------------------------------------------------------------ engine pipeline (§S5)

  private superseded(gen: number): boolean {
    return this.destroyed || this.loadGen !== gen || this.sm.generation !== gen;
  }

  private engineLoad(source: Record<string, unknown>, startPosition: number | null, gen: number): void {
    this.loadGen = gen;
    this.active = null;
    this.activeFormat = null;
    this.drmManager.beginLoad(source, gen);
    void this.runEngineLoad(source, startPosition, gen).catch((e) => {
      this.logger.log("error", "engine", "engine pipeline failed", { error: e instanceof Error ? e.message : String(e) });
      if (!this.superseded(gen)) this.feedEngineError(gen, new EngineError(3003, `engine pipeline failed: ${e instanceof Error ? e.message : String(e)}`));
    });
  }

  private async runEngineLoad(src: Record<string, unknown>, startPosition: number | null, gen: number): Promise<void> {
    const url = typeof src.url === "string" ? src.url : "";
    const detected = await detectFormat({ url, ...(typeof src.type === "string" ? { type: src.type } : {}) }, { probeContentType: (u) => this.probeContentType(u) });
    if (this.superseded(gen)) return;
    const info: SourceInfo = { url, format: detected.format, protected: isPlainObject(src.drm) && Object.keys(src.drm).length > 0 };
    if (detected.mimeType) info.mimeType = detected.mimeType;
    if (typeof src.isLive === "boolean") info.isLive = src.isLive;
    const choice = engineChoice(src, this.section("playback"), this.chain);
    const order = await orderEngines(choice, this.engineFactories, info, this.services);
    if (this.superseded(gen)) return;
    for (const id of order.unknown) this.logger.log("warn", "engine", `engine ${id} named by playback.engine is not registered`, { engine: id });
    const tried: string[] = [...order.rejected];
    for (const f of order.candidates) {
      if (this.superseded(gen)) return;
      let adapter: EngineAdapter;
      try {
        adapter = await this.ensureAdapter(f);
      } catch (e) {
        this.logger.log("error", "engine", `engine ${f.id} failed to attach`, { error: e instanceof Error ? e.message : String(e) });
        tried.push(f.id);
        continue;
      }
      if (this.superseded(gen)) return;
      this.active = adapter;
      this.activeFormat = detected.format;
      try {
        this.configureAdapter(adapter);
        const req = await this.buildLoadRequest(gen, src, startPosition, detected, adapter);
        if (this.superseded(gen)) return;
        this.logger.log("info", "engine", `loading with ${f.id}`, { engine: f.id, format: detected.format, via: detected.via, generation: gen });
        const result = await adapter.load(req);
        if (this.superseded(gen)) return;
        this.logger.log("debug", "engine", `engine ${f.id} loaded`, { format: result.format, isLive: result.isLive, durationSec: result.durationSec });
        return;
      } catch (e) {
        if (this.superseded(gen)) return;
        const ee = toEngineError(e);
        if (ee.code === 2002) {
          tried.push(f.id);
          this.logger.log("warn", "engine", `engine ${f.id} cannot play this source (2002); trying the next engine`, { engine: f.id, message: ee.message });
          this.active = null;
          await adapter.unload().catch(() => undefined);
          continue;
        }
        this.feedEngineError(gen, ee);
        return;
      }
    }
    if (this.superseded(gen)) return;
    this.feedEngineError(gen, new EngineError(2002, `no engine can play ${detected.format} from ${this.logger.redactUrl(url)}${tried.length ? ` (tried ${tried.join(", ")})` : ""}`));
  }

  private ensureAdapter(f: EngineFactory): Promise<EngineAdapter> {
    let p = this.adapters.get(f.id);
    if (!p) {
      p = (async () => {
        const a = f.create();
        this.adapterSubs.push(a.on((ev) => this.onEngineEvent(a, ev)));
        await a.attach(this.services.display ? this.services.display.mediaView() : null, this.engineServices);
        a.setDrmBridge(this.drmManager.bridge);
        return a;
      })();
      this.adapters.set(f.id, p);
      p.catch(() => this.adapters.delete(f.id));
    }
    return p;
  }

  private configureAdapter(a: EngineAdapter): void {
    a.setDrmBridge(this.drmManager.bridge);
    if (a.capabilities.networkHooks && typeof a.setRequestFilter === "function") a.setRequestFilter(this.makeRequestFilter());
    a.setAbrConstraints(this.effectiveAbr());
  }

  /** Headers (streaming.requestHeaders then Source.headers) and URL tokens added to manifest and segment requests. */
  private makeRequestFilter(): RequestFilter {
    return async (r: NetRequest): Promise<NetRequest> => {
      if (r.type !== "manifest" && r.type !== "init" && r.type !== "segment") return r;
      const tpl = this.headerTemplates();
      const tokens = sectionOf(this.section("streaming"), "urlTokens");
      const query = isPlainObject(tokens.query) ? (tokens.query as Record<string, unknown>) : {};
      if (Object.keys(tpl).length === 0 && Object.keys(query).length === 0) return r;
      try {
        const values = this.macroValues();
        const base = { purpose: r.type, values, tokenProviders: this.tokenProviders, timeout: (ms: number) => new Promise<void>((res) => this.clock.setTimer(res, ms)) };
        const ex = await expandRequest({ url: "https://openplayer.invalid/", headers: tpl }, base, this.rt);
        let url = r.url;
        for (const [k, v] of Object.entries(query)) {
          if (typeof v !== "string") continue;
          const val = (await expandRequest({ url: "https://openplayer.invalid/", headers: { v } }, base, this.rt)).headers.v ?? "";
          url = setQueryParam(url, k, val);
        }
        return { ...r, url, headers: { ...r.headers, ...ex.headers } };
      } catch (e) {
        if (e instanceof MacroError) {
          this.raise(e.code, { message: `${r.type} request headers not added: ${e.message}`, severity: "warning" });
          return r;
        }
        throw e;
      }
    };
  }

  private headerTemplates(): Record<string, string> {
    const out: Record<string, string> = {};
    const st = this.section("streaming");
    for (const src of [st.requestHeaders, this.source?.headers]) {
      if (!isPlainObject(src)) continue;
      for (const [k, v] of Object.entries(src)) {
        if (typeof v !== "string") continue;
        for (const existing of Object.keys(out)) if (existing.toLowerCase() === k.toLowerCase()) delete out[existing];
        out[k] = v;
      }
    }
    return out;
  }

  private async buildLoadRequest(gen: number, src: Record<string, unknown>, startPosition: number | null, detected: { format: MediaFormat; mimeType?: string }, a: EngineAdapter): Promise<EngineLoadRequest> {
    const pb = this.section("playback");
    const st = this.section("streaming");
    const abr = sectionOf(st, "abr");
    const buffer = sectionOf(st, "buffer");
    let headers: Record<string, string> = {};
    const hooks = a.capabilities.networkHooks && typeof a.setRequestFilter === "function";
    const tpl = this.headerTemplates();
    if (!hooks && Object.keys(tpl).length > 0) {
      try {
        headers = (await expandRequest({ url: "https://openplayer.invalid/", headers: tpl }, { purpose: "manifest", values: this.macroValues(), tokenProviders: this.tokenProviders, timeout: (ms) => new Promise<void>((r) => this.clock.setTimer(r, ms)) }, this.rt)).headers;
      } catch (e) {
        if (!(e instanceof MacroError)) throw e;
        this.raise(e.code, { message: `request headers not added: ${e.message}`, severity: "warning" });
      }
    }
    const maxMem = buffer.maxMemoryMB;
    const mem = isPlainObject(maxMem) ? resolvePerPlatform(maxMem as Record<string, number>, this.chain) : typeof maxMem === "number" ? maxMem : undefined;
    const textTracks = Array.isArray(src.textTracks) ? (src.textTracks.filter((t) => isPlainObject(t) && typeof t.url === "string") as unknown as SideloadedTextTrack[]) : [];
    if (!this.mutedByApi) this.muted = pb.muted === true;
    const prefs = this.trackPreferences();
    const req: EngineLoadRequest = {
      generation: gen,
      url: typeof src.url === "string" ? src.url : "",
      format: detected.format,
      startPosition,
      source: src,
      headers,
      preferences: { audioLanguages: prefs.audioLanguages, textLanguages: prefs.textLanguages, textTrackDefault: prefs.textTrackDefault },
      abr: this.effectiveAbr(),
      abrAlgorithm: typeof abr.algorithm === "string" ? abr.algorithm : "dynamic",
      startBitrateKbps: typeof abr.startBitrateKbps === "number" ? abr.startBitrateKbps : "auto",
      buffer: {
        ...(typeof buffer.forwardGoalSec === "number" ? { forwardGoalSec: buffer.forwardGoalSec } : {}),
        ...(typeof buffer.rebufferGoalSec === "number" ? { rebufferGoalSec: buffer.rebufferGoalSec } : {}),
        ...(typeof buffer.backwardSec === "number" ? { backwardSec: buffer.backwardSec } : {}),
        ...(typeof mem === "number" ? { maxMemoryMB: mem } : {}),
      },
      retry: sectionOf(st, "retry"),
      lowLatency: sectionOf(st, "lowLatency"),
      drm: Object.keys(this.drmManager.config()).length > 0 ? this.drmManager.config() : null,
      textTracks,
      muted: this.muted,
      volume: this.volume,
      playbackRate: this.rate,
    };
    if (detected.mimeType) req.mimeType = detected.mimeType;
    return req;
  }

  private async probeContentType(url: string): Promise<string | null> {
    const st = this.section("streaming");
    const t = sectionOf(sectionOf(st, "retry"), "timeoutMs");
    const timeoutMs = typeof t.manifest === "number" ? t.manifest : 10000;
    try {
      const r = await Promise.race([
        this.services.http.fetch({ method: "HEAD", url, headers: {}, purpose: "manifest" }),
        new Promise<never>((_, rej) => this.clock.setTimer(() => rej(new Error("timeout")), timeoutMs)),
      ]);
      return r.headers["content-type"] ?? null;
    } catch {
      return null;
    }
  }

  private enginePlay(): void {
    const a = this.active;
    if (!a) return;
    const gen = this.loadGen;
    a.play().catch((e: unknown) => this.onPlayRejected(a, gen, e));
  }

  private enginePause(): void {
    this.active?.pause();
  }

  private engineSeek(t: number, mode: "accurate" | "fast"): void {
    const a = this.active;
    if (!a) return;
    a.seek(t, mode).catch((e: unknown) => this.logger.log("warn", "engine", "engine seek failed", { error: e instanceof Error ? e.message : String(e), position: t }));
  }

  private engineRecover(step: RecoveryStep, attempt: number): void {
    const a = this.active;
    if (!a) return;
    this.logger.log("warn", "buffer", `stall recovery ${step} (attempt ${attempt})`, { step, attempt, position: this.sm.position });
    if (typeof a.recover === "function") {
      a.recover(step, attempt).catch((e: unknown) => this.logger.log("warn", "engine", "engine recovery failed", { step, error: e instanceof Error ? e.message : String(e) }));
      return;
    }
    // Emulation with seeks (§S3 rule 3) for engines without recover().
    const pos = this.sm.position;
    let target = pos + 0.1;
    if (step === "gap-jump") {
      const next = a.snapshot().buffered.find((r) => r.start > pos && r.start - pos <= 1);
      target = next ? next.start + 0.01 : pos + 0.1;
    } else if (step === "reload-segment" || step === "reset-pipeline") {
      target = pos;
    }
    a.seek(target, "accurate").catch(() => undefined);
    if (step === "reset-pipeline") a.play().catch(() => undefined);
  }

  private engineUnload(): void {
    this.loadGen = -1;
    this.drmManager.endLoad();
    const a = this.active;
    this.active = null;
    if (a) a.unload().catch((e: unknown) => this.logger.log("warn", "engine", "engine unload failed", { error: e instanceof Error ? e.message : String(e) }));
  }

  private onPlayRejected(a: EngineAdapter, gen: number, e: unknown): void {
    if (this.superseded(gen) || a !== this.active) return;
    const name = isPlainObject(e) || e instanceof Error ? String((e as { name?: unknown }).name ?? "") : "";
    if (name === "AbortError") return;
    const ee = isEngineError(e)
      ? e
      : name === "NotAllowedError"
        ? new EngineError(9005, `play() refused by the autoplay policy (${name})`, { fatal: false })
        : new EngineError(3003, `play() failed: ${e instanceof Error ? e.message : String(e)}`, { fatal: false });
    this.onEngineEvent(a, { type: "error", code: ee.code, fatal: ee.fatal && ee.code !== 9005, message: ee.message, generation: gen, ...(ee.platformCode ? { platformCode: ee.platformCode } : {}) });
  }

  /** Feeds an engine-level failure into the state machine as a fatal engine `error` event of generation gen. */
  private feedEngineError(gen: number, e: EngineError): void {
    const ev: Record<string, unknown> = { type: "error", code: e.code, fatal: e.fatal, message: e.message, generation: gen };
    if (e.platformCode) ev.platformCode = e.platformCode;
    if (e.httpStatus !== undefined) ev.httpStatus = e.httpStatus;
    if (e.url !== undefined) ev.url = e.url;
    if (this.sm.handleEngineEvent(ev)) this.accepted++;
    else this.discarded++;
  }

  private trackPreferences(): TrackPreferences {
    const pb = this.section("playback");
    const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const ttd = pb.textTrackDefault === "off" || pb.textTrackDefault === "on" ? pb.textTrackDefault : "forced-only";
    return { audioLanguages: strs(pb.preferredAudioLanguages), textLanguages: strs(pb.preferredTextLanguages), textTrackDefault: ttd, uiLocale: this.device.locale ?? null };
  }

  /** Normalised engine events (§S5) of the active adapter (§S3 rule 14). */
  private onEngineEvent(a: EngineAdapter, ev: EngineEvent): void {
    if (this.destroyed || a !== this.active || ev.generation !== this.loadGen) {
      this.discarded++;
      this.logger.log("debug", "engine", "engine event discarded", { type: ev.type, generation: ev.generation, current: this.loadGen });
      return;
    }
    const gen = ev.generation;
    // The selection before this event: a `tracks` update below may change it (audiotrackchange/texttrackchange
    // only for changes after `loaded`: the selection made before it is part of `loaded`).
    const before = { audio: this.tracks.selectedAudioId, text: this.tracks.selectedTextId, published: this.tracksPublished };
    switch (ev.type) {
      case "error":
        if (ev.code === 9005 && this.autoplayMuteRetry(a, gen, ev.message)) {
          this.accepted++;
          return;
        }
        break;
      case "tracks": {
        const actions = this.tracks.update({ ...(ev.video ? { video: ev.video } : {}), ...(ev.audio ? { audio: ev.audio } : {}), ...(ev.text ? { text: ev.text } : {}) }, this.trackPreferences());
        if (actions.audio !== undefined) a.selectAudio(actions.audio);
        if (actions.text !== undefined) a.selectText(actions.text);
        break;
      }
      case "variantchange":
        if (isPlainObject(ev.to) && typeof ev.to.width === "number" && typeof ev.to.height === "number") this.pendingNaturalSize = { width: ev.to.width, height: ev.to.height };
        break;
      case "ended": {
        const pb = this.section("playback");
        if (pb.loop === true && !this.sm.isLive() && (this.sm.state === "playing" || this.sm.state === "buffering")) {
          this.accepted++;
          a.seek(0, "accurate").then(() => a.play()).catch(() => undefined);
          return;
        }
        break;
      }
      default:
        break;
    }
    const ok = this.sm.handleEngineEvent(ev as unknown as Record<string, unknown>);
    if (!ok) {
      this.discarded++;
      return;
    }
    this.accepted++;
    this.afterEngineEvent(a, ev, before);
  }

  private afterEngineEvent(a: EngineAdapter, ev: EngineEvent, before: { audio: string | null; text: string | null; published: boolean }): void {
    switch (ev.type) {
      case "tracks":
        if (this.tracksPublished && this.sm.state !== "loading") {
          this.emit("tracks", { video: toJsonValue(this.tracks.video()), audio: toJsonValue(this.tracks.audio()), text: toJsonValue(this.tracks.text()) } as JsonObject);
          if (before.published && before.audio !== this.tracks.selectedAudioId) this.emit("audiotrackchange", { from: toJsonValue(this.tracks.audioTrack(before.audio)), to: toJsonValue(this.tracks.audioTrack(this.tracks.selectedAudioId)) });
          if (before.published && before.text !== this.tracks.selectedTextId) this.emit("texttrackchange", { from: toJsonValue(this.tracks.textTrack(before.text)), to: toJsonValue(this.tracks.textTrack(this.tracks.selectedTextId)) });
        }
        break;
      case "variantchange": {
        const prev = this.tracks.setVariant(ev.to);
        this.emit("videoqualitychange", { from: prev ? (toJsonValue(toVideoTrack(prev, prev.id)) as JsonObject) : null, to: toJsonValue(toVideoTrack(ev.to, ev.to.id)) as JsonObject, reason: ev.reason });
        if (this.sm.firstFrameShown && this.pendingNaturalSize) {
          const changed = !this.naturalSize || this.naturalSize.width !== this.pendingNaturalSize.width || this.naturalSize.height !== this.pendingNaturalSize.height;
          this.naturalSize = this.pendingNaturalSize;
          if (changed) this.scheduler.relayout();
        }
        break;
      }
      case "ratechange":
        if (typeof ev.rate === "number" && ev.rate !== this.rate) {
          this.rate = ev.rate;
          this.emit("ratechange", { rate: ev.rate });
        }
        break;
      case "volumechange": {
        const v = typeof ev.volume === "number" ? ev.volume : this.volume;
        const m = typeof ev.muted === "boolean" ? ev.muted : this.muted;
        if (v !== this.volume || m !== this.muted) {
          this.volume = v;
          this.muted = m;
          this.emit("volumechange", { volume: v, muted: m });
        }
        break;
      }
      case "cues":
        this.emit("cue", { trackId: ev.trackId, cues: toJsonValue(ev.cues) });
        break;
      case "metadata": {
        const { generation: _g, type: _t, ...rest } = ev;
        this.emit("metadata", toJsonValue(rest) as JsonObject);
        void this.handleInband(ev);
        break;
      }
      case "timeupdate":
        this.scheduler.onPosition(this.sm.position, "timeupdate");
        break;
      case "seeked":
        this.scheduler.onPosition(this.sm.position, "seeked");
        break;
      case "latency":
        this.stats.latencySec = ev.latencySec;
        this.emit("livelatency", { sec: ev.latencySec });
        break;
      case "bandwidth":
        this.stats.bandwidthKbps = ev.estimateKbps;
        break;
      case "request":
        if (typeof ev.bytes === "number") this.stats.bytes += ev.bytes;
        this.logger.log("trace", "net", `${ev.requestType} ${ev.status} ${ev.url}`, { type: ev.requestType, status: ev.status, durationMs: ev.durationMs ?? null, bytes: ev.bytes ?? null });
        break;
      case "drm":
        if (ev.kind === "keystatus" && typeof ev.kid === "string" && typeof ev.status === "string") {
          const ks: KeyStatus = { kid: ev.kid, status: ev.status as KeyStatus["status"] };
          if (ev.keySystem) ks.keySystem = ev.keySystem;
          if (ev.sessionId) ks.sessionId = ev.sessionId;
          this.drmManager.onKeyStatuses([ks]);
        }
        break;
      default:
        break;
    }
    void a;
  }

  /** playback.autoplay "muted-fallback" (§S13.3 9005): returns true when the refusal was handled by muting. */
  private autoplayMuteRetry(a: EngineAdapter, gen: number, message: string | undefined): boolean {
    const pb = this.section("playback");
    if (pb.autoplay !== "muted-fallback" || this.muted || this.mutedFallbackGen === gen) return false;
    this.mutedFallbackGen = gen;
    this.raise(9005, { message: `${message ?? "autoplay refused"}; retrying muted (playback.autoplay muted-fallback)`, severity: "recoverable" });
    this.muted = true;
    a.setMuted(true);
    this.emit("volumechange", { volume: this.volume, muted: true });
    a.play().catch((e: unknown) => this.onPlayRejected(a, gen, e));
    return true;
  }

  private maybeAutoRetry(err: JsonObject): void {
    const code = typeof err.code === "number" ? err.code : 0;
    if (!AUTO_RETRY_CODES.includes(code) || this.destroyed || !this.lastSource) return;
    const ar = sectionOf(this.section("playback"), "autoRetry");
    const max = typeof ar.maxAttempts === "number" ? ar.maxAttempts : 2;
    if (this.retryAttempts >= max) return;
    const delays = Array.isArray(ar.delayMs) && ar.delayMs.length ? ar.delayMs.filter((x): x is number => typeof x === "number") : [2000, 8000];
    const delay = delays[Math.min(this.retryAttempts, delays.length - 1)] ?? 2000;
    const src: Record<string, unknown> = { ...this.lastSource };
    if (this.sm.isLive()) delete src.startPosition;
    else src.startPosition = this.sm.position;
    const resume = this.stateBeforeError === "playing" || this.stateBeforeError === "buffering";
    if (this.retryTimer !== null) this.clock.clearTimer(this.retryTimer);
    this.logger.log("info", "platform", `auto-retry ${this.retryAttempts + 1}/${max} in ${delay} ms`, { code, delayMs: delay });
    this.retryTimer = this.clock.setTimer(() => {
      this.retryTimer = null;
      if (this.destroyed || this.sm.state !== "error") return;
      this.retryAttempts++;
      this.loadInternal(src as unknown as Source, true).catch(() => undefined);
      if (resume) this.sm.play("auto").catch(() => undefined);
    }, delay);
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) this.clock.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }

  // ------------------------------------------------------------------ public API (§S2.1)

  get state(): PlayerState {
    return this.sm.state;
  }

  load(source: Source): Promise<void> {
    if (this.destroyed) return Promise.reject(this.callError(9010, "load() on a destroyed player"));
    if (this.block) return Promise.reject(this.callError(7012, `the device is blocked: ${this.block.message}`));
    this.cancelRetry();
    this.retryAttempts = 0;
    return this.loadInternal(source, false);
  }

  private loadInternal(source: Source, retry: boolean): Promise<void> {
    const kept = retry && this.sessionId !== null ? { id: this.sessionId, startedAt: this.sessionStartedAt } : null;
    if (this.source) this.endContent();
    const src = isPlainObject(source) ? (source as unknown as Record<string, unknown>) : {};
    this.source = src;
    this.lastSource = src;
    if (kept) {
      // An automatic retry continues the analytics session of the failed attempt (§S13.4).
      this.sessionId = kept.id;
      this.sessionStartedAt = kept.startedAt;
    } else {
      this.sessionId = uuidv7(this.clock.wallNow(), this.services.crypto.randomBytes);
      this.sessionStartedAt = isoMillis(this.clock.wallNow());
      this.sessionSeq = 0;
    }
    this.naturalSize = null;
    this.pendingNaturalSize = null;
    this.tracks.reset();
    this.tracksPublished = false;
    this.mutedFallbackGen = -1;
    this.stats = { startupMs: null, rebufferCount: 0, rebufferMs: 0, bandwidthKbps: null, bytes: 0, latencySec: null };
    this.logger.log("info", "platform", retry ? "auto-retry load" : "load", { url: typeof src.url === "string" ? src.url : null, type: typeof src.type === "string" ? src.type : "auto", contentId: typeof src.contentId === "string" ? src.contentId : null });
    return this.sm.load(src);
  }

  unload(): Promise<void> {
    if (this.destroyed) return Promise.reject(this.callError(9010, "unload() on a destroyed player"));
    this.cancelRetry();
    const had = this.source !== null;
    const p = this.sm.unload();
    if (had) this.endContent();
    return p;
  }

  /** Content change (§S7.7 rule 7): content-scope overlays end; a player-scope host restarts at the next first frame. */
  private endContent(): void {
    this.previousChannelId = typeof this.source?.channelId === "string" ? this.source.channelId : null;
    this.scheduler.lifecycle("content-end");
    this.scheduler.contentChanged();
    this.inband.reset();
    this.contentGen++;
    this.source = null;
    this.sessionId = null;
    this.naturalSize = null;
    this.pendingNaturalSize = null;
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.cancelRetry();
    if (this.refreshTimer !== null) this.clock.clearTimer(this.refreshTimer);
    this.refreshTimer = null;
    if (this.source) this.endContent();
    if (this.tuneReturnTimer !== null) this.clock.clearTimer(this.tuneReturnTimer);
    this.tuneReturnTimer = null;
    this.channel.destroy();
    await this.channel.idle().catch(() => undefined);
    await this.scheduler.shutdown();
    this.destroyed = true;
    this.drmManager.destroy();
    await this.sm.destroy();
    for (const u of this.adapterSubs.splice(0)) u();
    for (const p of [...this.adapters.values()]) {
      try {
        const a = await p;
        await a.destroy();
      } catch {
        // destroy failures are ignored
      }
    }
    this.adapters.clear();
    this.active = null;
    for (const pl of this.plugins) {
      try {
        await pl.teardown?.();
      } catch {
        // teardown failures are ignored
      }
    }
    for (const u of this.unsubDisplay.splice(0)) u();
    this.services.display?.release?.();
    this.logger.log("info", "platform", "player destroyed");
  }

  play(): Promise<void> {
    if (this.destroyed) return Promise.reject(this.callError(9010, "play() on a destroyed player"));
    if (this.block) return Promise.reject(this.callError(7012, `the device is blocked: ${this.block.message}`));
    return this.sm.play();
  }

  pause(): void {
    this.assertAlive("pause");
    this.sm.pause();
  }

  togglePlay(): void {
    this.assertAlive("togglePlay");
    this.sm.togglePlay();
  }

  seek(position: number, opts: { mode?: "accurate" | "fast"; reason?: SeekMethod } = {}): Promise<void> {
    if (this.destroyed) return Promise.reject(this.callError(9010, "seek() on a destroyed player"));
    if (typeof position !== "number" || !Number.isFinite(position)) return Promise.reject(this.callError(9010, `seek() needs a finite position, got ${String(position)}`));
    return this.sm.seek(position, isPlainObject(opts) ? opts : {});
  }

  seekBy(deltaSec: number, reason?: SeekMethod): Promise<void> {
    if (this.destroyed) return Promise.reject(this.callError(9010, "seekBy() on a destroyed player"));
    return this.seek(this.sm.position + Number(deltaSec), { reason: reason ?? "api" });
  }

  seekToLive(): Promise<void> {
    if (this.destroyed) return Promise.reject(this.callError(9010, "seekToLive() on a destroyed player"));
    if (!this.sm.isLive()) return Promise.reject(this.callError(9010, "seekToLive() needs a live source"));
    const range = this.active?.snapshot().seekable ?? null;
    const target = range ? range.end : this.sm.position;
    return this.seek(target, { reason: "live-edge" });
  }

  setPlaybackRate(rate: number): void {
    this.assertAlive("setPlaybackRate");
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) throw this.callError(9010, `invalid playback rate ${String(rate)}`);
    if (rate === this.rate) return;
    this.rate = rate;
    this.active?.setPlaybackRate(rate);
    this.emit("ratechange", { rate });
  }

  setVolume(v: number): void {
    this.assertAlive("setVolume");
    if (typeof v !== "number" || Number.isNaN(v)) throw this.callError(9010, `invalid volume ${String(v)}`);
    const vol = Math.min(1, Math.max(0, v));
    if (vol === this.volume) return;
    this.volume = vol;
    this.active?.setVolume(vol);
    this.emit("volumechange", { volume: vol, muted: this.muted });
  }

  setMuted(m: boolean): void {
    this.assertAlive("setMuted");
    this.mutedByApi = true;
    const muted = m === true;
    if (muted === this.muted) return;
    this.muted = muted;
    this.active?.setMuted(muted);
    this.emit("volumechange", { volume: this.volume, muted });
  }

  getPosition(): number {
    this.assertAlive("getPosition");
    return this.sm.position;
  }
  getDuration(): number {
    this.assertAlive("getDuration");
    return this.sm.getDuration();
  }
  getSeekableRange(): TimeRange | null {
    this.assertAlive("getSeekableRange");
    return this.active ? this.active.snapshot().seekable : null;
  }
  getBufferedRanges(): TimeRange[] {
    this.assertAlive("getBufferedRanges");
    return this.active ? this.active.snapshot().buffered : [];
  }
  getLiveLatency(): number | null {
    this.assertAlive("getLiveLatency");
    if (!this.sm.isLive() || !this.active) return null;
    return this.active.snapshot().latencySec ?? this.stats.latencySec;
  }
  getProgramDateTime(): string | null {
    this.assertAlive("getProgramDateTime");
    return this.active ? this.active.snapshot().programDateTime : null;
  }
  isLive(): boolean {
    this.assertAlive("isLive");
    return this.sm.isLive();
  }
  isPlayingAd(): boolean {
    this.assertAlive("isPlayingAd");
    return false;
  }
  getPlaybackRate(): number {
    this.assertAlive("getPlaybackRate");
    return this.rate;
  }
  getVolume(): number {
    this.assertAlive("getVolume");
    return this.volume;
  }
  isMuted(): boolean {
    this.assertAlive("isMuted");
    return this.muted;
  }

  getVideoTracks(): VideoTrack[] {
    this.assertAlive("getVideoTracks");
    return this.tracks.video();
  }
  getAudioTracks(): AudioTrack[] {
    this.assertAlive("getAudioTracks");
    return this.tracks.audio();
  }
  getTextTracks(): TextTrack[] {
    this.assertAlive("getTextTracks");
    return this.tracks.text();
  }

  private assertSource(method: string): void {
    this.assertAlive(method);
    const s = this.sm.state;
    if (s === "idle" || s === "stopped" || s === "error") throw this.callError(9010, `${method}() in state ${s}`);
  }

  selectVideoTrack(id: string | "auto"): void {
    this.assertSource("selectVideoTrack");
    if (id !== "auto" && !this.tracks.engineLists.video.some((t) => t.id === id)) throw this.callError(9010, `unknown video track ${String(id)}`);
    this.tracks.fixedVideo = id === "auto" ? null : id;
    this.active?.selectVideo(id);
  }

  selectAudioTrack(id: string): void {
    this.assertSource("selectAudioTrack");
    const from = this.tracks.audioTrack(this.tracks.selectedAudioId);
    if (!this.tracks.selectAudioByUser(id)) throw this.callError(9010, `unknown audio track ${String(id)}`);
    this.active?.selectAudio(id);
    if (from?.id !== id) this.emit("audiotrackchange", { from: toJsonValue(from), to: toJsonValue(this.tracks.audioTrack(id)) });
    // Automatic text selection follows the audio language until the user picks a text track (§S2.1 track rules, §S15.1).
    const textFrom = this.tracks.textTrack(this.tracks.selectedTextId);
    const follow = this.tracks.followAudio(this.trackPreferences());
    if (follow.text !== undefined) {
      this.active?.selectText(follow.text);
      this.emit("texttrackchange", { from: toJsonValue(textFrom), to: toJsonValue(this.tracks.textTrack(follow.text)) });
    }
  }

  selectTextTrack(id: string | null): void {
    this.assertSource("selectTextTrack");
    const from = this.tracks.textTrack(this.tracks.selectedTextId);
    if (!this.tracks.selectTextByUser(id)) throw this.callError(9010, `unknown text track ${String(id)}`);
    this.active?.selectText(id);
    if ((from?.id ?? null) !== id) this.emit("texttrackchange", { from: toJsonValue(from), to: toJsonValue(this.tracks.textTrack(id)) });
  }

  /** Configuration caps (streaming.abr, data saver) intersected with setAbrConstraints() (§S5.1 rule 4). */
  private effectiveAbr(): AbrConstraints {
    const abr = sectionOf(this.section("streaming"), "abr");
    const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const minOf = (a: number | null, b: number | null | undefined): number | null => (a === null ? (b ?? null) : b === null || b === undefined ? a : Math.min(a, b));
    const maxOf = (a: number | null, b: number | null | undefined): number | null => (a === null ? (b ?? null) : b === null || b === undefined ? a : Math.max(a, b));
    let maxHeight = minOf(num(abr.maxHeight), this.apiAbr.maxHeight);
    maxHeight = minOf(maxHeight, this.drmManager.maxHeightCap());
    const ds = abr.dataSaver;
    const conn = this.services.device.connection?.() ?? null;
    if (ds === "always" || (ds === "cellular" && conn?.type === "cellular") || (ds === "cellular" && conn?.saveData === true)) maxHeight = minOf(maxHeight, 480);
    const out: AbrConstraints = {
      minBitrateKbps: maxOf(num(abr.minBitrateKbps), this.apiAbr.minBitrateKbps),
      maxBitrateKbps: minOf(num(abr.maxBitrateKbps), this.apiAbr.maxBitrateKbps),
      minHeight: this.apiAbr.minHeight ?? null,
      maxHeight,
      maxWidth: this.apiAbr.maxWidth ?? null,
      maxFrameRate: this.apiAbr.maxFrameRate ?? null,
    };
    return out;
  }

  private pushAbrConstraints(): void {
    this.active?.setAbrConstraints(this.effectiveAbr());
  }

  setAbrConstraints(c: AbrConstraints): void {
    this.assertAlive("setAbrConstraints");
    const n = (v: unknown): number | null | undefined => (v === null ? null : typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
    const src = isPlainObject(c) ? c : {};
    const next: AbrConstraints = {};
    for (const k of ["minBitrateKbps", "maxBitrateKbps", "minHeight", "maxHeight", "maxWidth", "maxFrameRate"] as const) {
      const v = n((src as Record<string, unknown>)[k]);
      if (v !== undefined && v !== null) next[k] = v;
    }
    this.apiAbr = next;
    this.pushAbrConstraints();
  }

  async addTextTrack(t: SideloadedTextTrack): Promise<TextTrack> {
    if (this.destroyed) throw this.callError(9010, "addTextTrack() on a destroyed player");
    const s = this.sm.state;
    if (s === "idle" || s === "stopped" || s === "error" || s === "loading") throw this.callError(9010, `addTextTrack() in state ${s}`);
    if (!isPlainObject(t) || typeof t.url !== "string" || typeof t.language !== "string") throw this.callError(9010, "addTextTrack() needs {url, language}");
    const a = this.active;
    if (!a || typeof a.addTextTrack !== "function") throw this.callError(9002, `the ${a?.id ?? "current"} engine cannot add text tracks`);
    let et: EngineTextTrack;
    try {
      et = await a.addTextTrack(t);
    } catch (e) {
      const ee = toEngineError(e, 3008);
      const err = this.makeError(ee.code, { message: ee.message, severity: "warning", ...(ee.platformCode ? { platformCode: ee.platformCode } : {}) });
      this.emitError(err);
      throw err;
    }
    this.tracks.addText(et);
    this.emit("tracks", { video: toJsonValue(this.tracks.video()), audio: toJsonValue(this.tracks.audio()), text: toJsonValue(this.tracks.text()) } as JsonObject);
    return this.tracks.textTrack(et.id) ?? { id: et.id, language: et.language ?? null, label: et.label ?? null, kind: et.kind ?? "subtitles", forced: et.forced === true, sideloaded: true, active: false };
  }

  setFullscreen(on: boolean): Promise<void> {
    if (this.destroyed) return Promise.reject(this.callError(9010, "setFullscreen() on a destroyed player"));
    const d = this.services.display;
    if (!d?.setFullscreen) return Promise.reject(this.callError(9002, "fullscreen is not available on this platform"));
    return d.setFullscreen(on === true);
  }

  setPictureInPicture(on: boolean): Promise<void> {
    if (this.destroyed) return Promise.reject(this.callError(9010, "setPictureInPicture() on a destroyed player"));
    const d = this.services.display;
    if (!d?.setPictureInPicture) return Promise.reject(this.callError(9002, "picture-in-picture is not available on this platform"));
    return d.setPictureInPicture(on === true);
  }

  setVideoRect(r: { x: number; y: number; w: number; h: number }): void {
    this.assertAlive("setVideoRect");
    const d = this.services.display;
    if (!d?.setVideoRect) throw this.callError(9002, "setVideoRect() needs a hardware-plane engine");
    d.setVideoRect(r);
  }

  on<K extends PlayerEventType>(type: K, fn: (e: PlayerEvents[K]) => void): Unsubscribe {
    this.assertAlive("on");
    if (typeof fn !== "function") throw this.callError(9010, "on() needs a listener function");
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    const f = fn as unknown as (e: never) => void;
    set.add(f);
    return () => {
      this.listeners.get(type)?.delete(f);
    };
  }

  once<K extends PlayerEventType>(type: K, fn: (e: PlayerEvents[K]) => void): Unsubscribe {
    const off = this.on(type, (e) => {
      off();
      fn(e);
    });
    return off;
  }

  getStats(): PlaybackStats {
    this.assertAlive("getStats");
    const a = this.active;
    const es = a ? a.stats() : emptyStats();
    const snap = a ? a.snapshot() : emptySnapshot();
    const variant = es.variant ?? this.tracks.currentVariant();
    const dur = this.sm.getDuration();
    const pos = this.sm.position;
    let bufferSec = es.bufferSec;
    if (bufferSec === null && a) {
      const r = snap.buffered.find((b) => b.start <= pos + 0.01 && b.end >= pos);
      bufferSec = r ? Math.max(0, r.end - pos) : 0;
    }
    return {
      engine: a?.id ?? null,
      format: this.activeFormat,
      state: this.sm.state,
      sessionId: this.sessionId,
      position: pos,
      durationSec: Number.isFinite(dur) ? dur : null,
      bufferSec,
      bandwidthKbps: es.bandwidthKbps ?? this.stats.bandwidthKbps,
      variant: variant ? toVideoTrack(variant, variant.id) : null,
      decodedFrames: es.decodedFrames,
      droppedFrames: es.droppedFrames,
      bytesDownloaded: es.bytesDownloaded ?? (this.stats.bytes > 0 ? this.stats.bytes : null),
      liveLatencySec: this.sm.isLive() ? (es.latencySec ?? this.stats.latencySec) : null,
      startupMs: this.stats.startupMs,
      rebufferCount: this.stats.rebufferCount,
      rebufferMs: this.stats.rebufferMs,
      playbackRate: this.rate,
      volume: this.volume,
      muted: this.muted,
      retryAttempts: this.retryAttempts,
    };
  }

  // ------------------------------------------------------------------ diagnostics (§S11)

  private async uploadLogs(opts: { ticket?: string; since?: string; level?: LogLevel; commandId?: string }): Promise<{ ticketId: string }> {
    if (this.destroyed) throw this.callError(9010, "diagnostics.uploadLogs() on a destroyed player");
    const remote = sectionOf(this.section("logging"), "remote");
    if (typeof remote.url !== "string" || remote.url.length === 0) throw this.callError(9002, "diagnostics.uploadLogs() needs logging.remote.url (§S11)");
    const level: LogLevel = opts.level && isLogLevel(opts.level) ? opts.level : "trace";
    const since = typeof opts.since === "string" ? opts.since : null;
    const records = this.logger.records().filter((r) => (since === null || r.ts >= since) && levelAtLeast(r.level, level));
    const bundle: JsonObject = {
      schema: "openplayer.diagnostics/1.0",
      bundle_id: uuidv7(this.clock.wallNow(), this.services.crypto.randomBytes),
      created_at: isoMillis(this.clock.wallNow()),
      trigger: opts.commandId !== undefined ? "command" : "api",
      ticket: typeof opts.ticket === "string" && opts.ticket.length > 0 ? opts.ticket : null,
      command_id: opts.commandId ?? null,
      range: { since, until: null, level },
      context: {
        player_id: this.id,
        device: { platform: this.device.platform, family: this.device.family, form_factor: this.device.formFactor, os: this.device.os, os_version: this.device.osVersion ?? null, model: this.device.model ?? null },
        app: { id: (this.section("app").id as string) ?? null, version: (this.section("app").version as string) ?? null },
        package: { name: this.packageName, version: this.packageVersion, spec_version: PLAYER_SPEC_VERSION },
      },
      snapshot: {
        versions: { package: this.packageVersion, spec: PLAYER_SPEC_VERSION, engine: this.active?.id ?? null },
        config_hash: sha256SyncHex(JSON.stringify(this.cfg)),
        compliance_profiles: this.profiles.map((p) => p.id),
        capabilities: { engines: this.engineFactories.map((f) => f.id) },
        stats: toJsonValue(this.getStats()) as JsonObject,
        errors: this.lastErrors.slice(-20),
      },
      logs: records as unknown as JsonValue,
      dead_letters: [],
    };
    const headers: Record<string, string> = { "Content-Type": "application/json", ...(isPlainObject(remote.headers) ? (remote.headers as Record<string, string>) : {}) };
    const r = await this.request({ method: "POST", url: remote.url, headers, bodyBytes: utf8Encode(JSON.stringify(bundle)) }, { purpose: "logs", needed: false, timeoutMs: 15000 });
    if (r.error) throw r.error;
    if (!r.response) throw this.callError(1002, `diagnostics upload failed: ${r.networkError ?? "no response"}`);
    if (r.response.status < 200 || r.response.status > 299) throw this.makeError(1002, { message: `diagnostics upload answered ${r.response.status}`, httpStatus: r.response.status });
    try {
      const body = JSON.parse(r.response.text()) as unknown;
      if (isPlainObject(body) && typeof body.ticketId === "string") return { ticketId: body.ticketId };
    } catch {
      // fall through
    }
    throw this.callError(1002, "diagnostics upload response has no ticketId");
  }
}

// ---------------------------------------------------------------- helpers

/** A kbps figure as the integer of the analytics envelope (AnalyticsEventPlayback), or null. */
function intOrNull(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null;
}

/** Runs fn after the current call stack (state-machine events must not re-enter the scheduler synchronously). */
function queueMicrotaskSafe(fn: () => void): void {
  void Promise.resolve().then(fn);
}

function toEngineError(e: unknown, fallbackCode = 3003): EngineError {
  if (isEngineError(e)) return e;
  if (e instanceof OpenPlayerError) return new EngineError(e.code, e.message, { platformCode: e.platformCode, httpStatus: e.httpStatus, fatal: e.severity === "fatal" });
  return new EngineError(fallbackCode, e instanceof Error ? e.message : String(e));
}

function categoryLog(code: number): "net" | "manifest" | "engine" | "drm" | "ads" | "overlay" | "command" | "config" | "analytics" | "platform" {
  if (code < 2000) return "net";
  if (code < 3000) return "manifest";
  if (code < 4000) return "engine";
  if (code < 5000) return "drm";
  if (code < 6000) return "ads";
  if (code < 6100) return "overlay";
  if (code < 7000) return "command";
  if (code < 8000) return "config";
  if (code < 9000) return "analytics";
  return "platform";
}

const LEVELS: readonly LogLevel[] = ["trace", "debug", "info", "warn", "error", "fatal"];
function levelAtLeast(l: LogLevel, min: LogLevel): boolean {
  return LEVELS.indexOf(l) >= LEVELS.indexOf(min);
}

function deviceValues(d: DeviceInfo, id: string, idShort: string, view: Size | null): Record<string, string | number | undefined> {
  return {
    id, idShort, platform: d.platform, os: d.os, osVersion: d.osVersion, model: d.model, manufacturer: d.manufacturer, deviceClass: d.deviceClass,
    screenWidth: view ? view.width : d.screenWidth, screenHeight: view ? view.height : d.screenHeight, locale: d.locale, timezone: d.timezone,
  };
}

function userValues(host: Record<string, unknown>): Record<string, string | readonly string[] | undefined> {
  return {
    id: host.userId as string, profileId: host.profileId as string, subscriberId: host.subscriberId as string,
    householdId: host.householdId as string, groups: Array.isArray(host.groups) ? (host.groups as string[]) : undefined,
  };
}

function localDateFn(timeZone: string): ((ms: number) => string) | undefined {
  if (!timeZone || timeZone === "UTC") return undefined;
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    return (ms) => f.format(new Date(ms));
  } catch {
    return undefined;
  }
}

/** Sets (or replaces) one query parameter of a URL; the value is percent-encoded (§S4.5). */
export function setQueryParam(url: string, name: string, value: string): string {
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const q = base.indexOf("?");
  const path = q >= 0 ? base.slice(0, q) : base;
  const params = q >= 0 ? base.slice(q + 1).split("&").filter((p) => p.length > 0) : [];
  const enc = encodeUriComponentStrict(name);
  const kept = params.filter((p) => (p.split("=")[0] ?? "") !== enc);
  kept.push(`${enc}=${encodeUriComponentStrict(value)}`);
  return `${path}?${kept.join("&")}${hash}`;
}

