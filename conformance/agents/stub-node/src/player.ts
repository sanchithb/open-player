/**
 * ReferencePlayer: the composition the Node reference agent drives — @openplayer/core modules wired the way a
 * package wires them (§7 module model), with a scripted engine and the agent's mocked network service.
 *
 * Implemented for the G0 areas: configuration layers 1–9 with remote and extends documents (§S4.2–§S4.6),
 * locks and guards (§S18.0), macros in remote-config and license requests (§S4.5, §S6.4 request building
 * only), the playback state machine (§S3), the overlay host with the local fingerprint schedule and API
 * overlays (§S7.6–§S7.8, §S7.13) and error objects (§S13.1). Everything else answers "not supported".
 */
import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  ConfigManager,
  CsprngRandom,
  MacroError,
  OpenPlayerError,
  PlaybackStateMachine,
  RealClock,
  ReferenceGenerator,
  OverlayScheduler,
  VirtualClock,
  base32,
  base64,
  base64Decode,
  base64url,
  deepClone,
  deviceIdShort,
  evaluateProfileGuards,
  expandRequest,
  expandTemplate,
  isPlainObject,
  keyChain,
  mergeAll,
  mergeLayer,
  resolvePerPlatform,
  sha256Hex,
  toHex,
  type Clock,
  type ComplianceProfile,
  type ConfigIssue,
  type ErrorExtras,
  type ExpandContext,
  type JsonObject,
  type JsonValue,
  type MacroRuntime,
  type MacroValues,
  type RandomSource,
  type ScalingMode,
  type Sha256,
  type Size,
  type TokenProvider,
} from "@openplayer/core";
import type { MockHttp, HttpResponse } from "./net.js";
import type { Resources } from "./resources.js";

export const STUB_VERSION = "0.0.0";
export const SPEC_VERSION = "1.0";

export const sha256: Sha256 = (data) => new Uint8Array(createHash("sha256").update(data).digest());
const randomBytes = (n: number): Uint8Array => new Uint8Array(nodeRandomBytes(n));
const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

/** Lower-case UUID version 7 (RFC 9562) from a wall-clock time and CSPRNG bits (never the seeded generator). */
export function uuidv7(ms: number): string {
  const b = new Uint8Array(16);
  const rnd = randomBytes(10);
  let t = Math.max(0, Math.floor(ms));
  for (let i = 5; i >= 0; i--) {
    b[i] = t % 256;
    t = Math.floor(t / 256);
  }
  b[6] = 0x70 | (rnd[0]! & 0x0f);
  b[7] = rnd[1]!;
  b[8] = 0x80 | (rnd[2]! & 0x3f);
  for (let i = 0; i < 7; i++) b[9 + i] = rnd[3 + i]!;
  const h = toHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const supportSuffix = (id: string): string => base32(sha256(Buffer.from(id.toLowerCase(), "utf8")) as Uint8Array).slice(0, 4);

const isoMs = (ms: number): string => new Date(ms).toISOString();

/** JSON-safe copy: undefined → absent, non-finite numbers → null. */
export function toJson(v: unknown): JsonValue {
  if (v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof OpenPlayerError) return v.toJSON();
  if (Array.isArray(v)) return v.map((x) => toJson(x));
  if (isPlainObject(v)) {
    const o: JsonObject = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k] = toJson(x);
    return o;
  }
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  return String(v);
}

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

export interface PlayerServices {
  resources: Resources;
  http: MockHttp;
  emit: (type: string, data: JsonObject) => void;
  log: (level: "trace" | "debug" | "info" | "warn" | "error" | "fatal", cat: string, msg: string, data?: JsonObject) => void;
  analytics: (record: { sink: string; purpose: string; event: JsonObject }) => void;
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

const DEVICE = { platform: "web" as const, family: "web" as const, formFactor: "desktop" as const, deviceClass: "mid" as const, model: "node-stub", manufacturer: "OpenPlayer", os: "node" };

/** Engine commands the scripted engine received (logged, and kept for diagnostics). */
type EngineCommand = { cmd: string; args: JsonValue[]; generation: number; mono: number };

export class ReferencePlayer {
  readonly id: string;
  readonly clock: Clock;
  readonly virtual: VirtualClock | null;
  private readonly rng: RandomSource;
  private readonly cm: ConfigManager;
  private config: Record<string, unknown>;
  private locks: string[];
  private profiles: ComplianceProfile[];
  private baseLayers: { extends: Record<string, unknown>[]; main: Record<string, unknown>; configOverrides: Record<string, unknown> | undefined };
  private patches: Record<string, unknown>[] = [];
  private readonly sm: PlaybackStateMachine;
  private readonly scheduler: OverlayScheduler;
  private view: Size;
  private readonly scaling: ScalingMode;
  private naturalSize: Size | null = null;
  private pendingNaturalSize: Size | null = null;
  private source: Record<string, unknown> | null = null;
  private sessionId: string | null = null;
  private sessionStartedAt: string | null = null;
  private sessionSeq = 0;
  private playerSeq = 0;
  private appScreen = "player";
  private readonly host: Record<string, unknown>;
  private readonly deviceId: string;
  private readonly idShort: string;
  private readonly tokenProviders: Record<string, TokenProvider>;
  private readonly scope: string;
  private readonly scopeAchieved: string;
  private readonly playerSuffix: string;
  readonly engineCommands: EngineCommand[] = [];
  private destroyed = false;
  private readonly rt: MacroRuntime;

  private constructor(
    private readonly s: PlayerServices,
    init: {
      clock: Clock;
      virtual: VirtualClock | null;
      rng: RandomSource;
      cm: ConfigManager;
      resolved: { config: Record<string, unknown>; locks: string[]; profiles: ComplianceProfile[] };
      baseLayers: ReferencePlayer["baseLayers"];
      host: Record<string, unknown>;
      deviceId: string;
      idShort: string;
      tokenProviders: Record<string, TokenProvider>;
      view: Size;
      scaling: ScalingMode;
      scope: string;
      scopeAchieved: string;
      fixedTextMetrics: boolean;
    },
  ) {
    this.clock = init.clock;
    this.virtual = init.virtual;
    this.rng = init.rng;
    this.cm = init.cm;
    this.config = init.resolved.config;
    this.locks = init.resolved.locks;
    this.profiles = init.resolved.profiles;
    this.baseLayers = init.baseLayers;
    this.host = init.host;
    this.deviceId = init.deviceId;
    this.idShort = init.idShort;
    this.tokenProviders = init.tokenProviders;
    this.view = init.view;
    this.scaling = init.scaling;
    this.scope = init.scope;
    this.scopeAchieved = init.scopeAchieved;
    this.id = uuidv7(this.clock.wallNow());
    this.playerSuffix = supportSuffix(this.id);
    this.rt = { sha256, randomBytes, wallNow: () => this.clock.wallNow() };

    this.sm = new PlaybackStateMachine({
      clock: this.clock,
      emit: (type, data) => this.onStateMachineEvent(type, data),
      makeError: (code, extras) => this.makeError(code, extras),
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
        load: (r) => this.engineCmd("load", [toJson(r.source), r.startPosition, r.generation]),
        play: () => this.engineCmd("play", []),
        pause: () => this.engineCmd("pause", []),
        seek: (t, mode) => this.engineCmd("seek", [t, mode]),
        recover: (step, n) => this.engineCmd("recover", [step, n]),
        unload: () => this.engineCmd("unload", []),
      },
      onFirstFrame: () => this.onFirstFrame(),
      onSourceEnd: () => undefined,
      log: (msg, data) => this.s.log("debug", "engine", msg, data),
    });

    this.scheduler = new OverlayScheduler({
      clock: this.clock,
      rng: this.rng,
      fixedTextMetrics: init.fixedTextMetrics,
      view: () => this.view,
      videoNaturalSize: () => this.naturalSize,
      scaling: () => this.scaling,
      overlaysConfig: () => this.section("overlays"),
      resolveText: (template, vars) =>
        expandTemplate(template, { kind: "text", overlayText: true, values: { ...this.macroValues(), overlay: { id: vars.overlayId, instance: vars.instance } } }, this.rt),
      sha256Hex: (t) => sha256Hex(sha256, t),
      emit: (type, data) => this.s.emit(type, data),
      proof: (data) => this.analyticsEvent("overlay_displayed", data, "compliance"),
      warn: (code, message) => this.raise(code, { message }),
      context: () => ({
        position: this.source ? this.sm.position : null,
        subscriberIdHash: typeof this.host.subscriberId === "string" ? createHash("sha256").update(this.host.subscriberId).digest("hex") : null,
        appScreen: this.appScreen,
        profile: this.profiles[0]?.id ?? null,
        scopeAchieved: this.scopeAchieved,
        wallIso: isoMs,
      }),
    });
  }

  // ------------------------------------------------------------------ creation (F1)

  static async create(params: CreateParams, s: PlayerServices): Promise<ReferencePlayer> {
    const h = params.harness ?? {};
    const startWall = h.now ? Date.parse(h.now) : Date.now();
    const virtual = h.clock === "virtual" ? new VirtualClock(startWall) : null;
    const t0 = performance.now();
    const clock: Clock = virtual ?? new RealClock(() => performance.now() - t0, () => Date.now(), (fn, ms) => setTimeout(fn, ms), (hd) => clearTimeout(hd as NodeJS.Timeout));
    s.http.setClock(clock);
    const rng: RandomSource = typeof h.seed === "number" ? new ReferenceGenerator(h.seed) : new CsprngRandom(randomBytes);
    const host = isPlainObject(params.host) ? params.host : {};
    const deviceId = h.deviceId ?? uuidv7(clock.wallNow());
    const geo = isPlainObject(host.geo) ? host.geo : {};
    const profiles = new Map(s.resources.profiles);
    for (const p of h.profiles ?? []) profiles.set(p.id, p);
    const cm = new ConfigManager({
      schemas: s.resources.registry,
      validator: s.resources.validator,
      sha256,
      loadProfile: (id) => profiles.get(id),
      platformDefaults: h.platformDefaults ?? s.platformDefaults,
      device: {
        deviceId,
        platform: DEVICE.platform,
        family: DEVICE.family,
        formFactor: DEVICE.formFactor,
        deviceClass: DEVICE.deviceClass,
        osVersion: process.versions.node,
        model: DEVICE.model,
        manufacturer: DEVICE.manufacturer,
        country: typeof geo.country === "string" ? geo.country : undefined,
        region: typeof geo.region === "string" ? geo.region : undefined,
      },
    });
    const pre = new Prelude(s, clock, host, deviceId, h);
    const tokenProviders = pre.tokenProviders;
    const main = isPlainObject(params.config) ? params.config : {};
    const createErr = (code: number, extras: ErrorExtras): OpenPlayerError =>
      new OpenPlayerError(s.resources.catalogue.get(code), extras, { ts: isoMs(clock.wallNow()), sessionId: null, supportSuffix: null, position: null });

    // Layer 4: extends documents.
    const exts: Record<string, unknown>[] = [];
    const warnings: OpenPlayerError[] = [];
    for (const ref of Array.isArray(main.extends) ? main.extends : []) {
      if (typeof ref !== "string") continue;
      const r = await pre.loadDocument(ref, "config", main);
      if (r.doc) exts.push(r.doc);
      else warnings.push(createErr(r.code ?? 7003, { message: `extends ${ref} skipped: ${r.message}`, severity: r.code === 7004 ? "warning" : "recoverable" }));
    }
    // Layer 6: remote configuration (read from layers 1, 2, 4 and 5).
    const m5 = mergeAll([cm.defaults, h.platformDefaults ?? s.platformDefaults, ...exts, main], cm.keyed);
    const remote = await pre.fetchRemote(m5, createErr, warnings);
    if (remote.fatal) throw new PlayerCallError(remote.fatal);
    const resolved = await cm.resolve({ extends: exts, main, remote: remote.layer, configOverrides: params.configOverrides ?? null });
    const fatalIssue = resolved.issues.find((i) => i.severity === "fatal");
    if (fatalIssue) throw new PlayerCallError(createErr(7001, { message: fatalIssue.message, reason: fatalIssue.reason ?? "validation" }));

    // Overlay host scope (§S7.6): the reference agent can draw in the player view and above the app, not above other apps.
    const overlays = isPlainObject(resolved.config.overlays) ? resolved.config.overlays : {};
    const hostCfg = isPlainObject(overlays.host) ? overlays.host : {};
    const scope = typeof hostCfg.scope === "string" ? hostCfg.scope : "app";
    const scopeAchieved = scope === "system" ? "app" : scope;
    const runtimeDoc = { config: resolved.config, platform: DEVICE.platform, family: DEVICE.family, formFactor: DEVICE.formFactor, overlayScope: scopeAchieved, capabilities: [], plugins: [] };
    const strict = isPlainObject(resolved.config.compliance) && resolved.config.compliance.strict === true;
    const runtimeFailures = evaluateProfileGuards(resolved.profiles, "runtime", runtimeDoc, DEVICE.platform).filter((g) => !g.passed);
    if (runtimeFailures.length && strict) throw new PlayerCallError(createErr(7001, { message: `runtime guard ${runtimeFailures[0]!.profileId}/${runtimeFailures[0]!.guardId} failed: ${runtimeFailures[0]!.message}`, reason: runtimeFailures[0]!.guardId }));

    const view = h.view ?? { width: 1920, height: 1080 };
    const player = new ReferencePlayer(s, {
      clock, virtual, rng, cm,
      resolved: { config: resolved.config, locks: resolved.locks, profiles: resolved.profiles },
      baseLayers: { extends: exts, main, configOverrides: params.configOverrides },
      host, deviceId,
      idShort: await deviceIdShort(sha256, deviceId),
      tokenProviders, view: { width: view.width, height: view.height }, scaling: view.scaling ?? "contain",
      scope, scopeAchieved, fixedTextMetrics: h.fixedTextMetrics === true,
    });
    pre.bind(player);
    for (const w of warnings) player.emitError(w);
    for (const i of resolved.issues) player.emitIssue(i);
    for (const g of runtimeFailures) player.raise(7001, { message: `runtime guard ${g.profileId}/${g.guardId} failed: ${g.message}`, severity: "recoverable", reason: g.guardId });
    if (scope === "system") player.raise(9004, { message: "overlay host scope system is not available in the reference agent; using app" });
    // §S7.7 rule 11: the overlay host attaches at create() for scopes app and system.
    if (scope !== "player") player.scheduler.startLocalSchedule(false);
    await player.flush();
    return player;
  }

  // ------------------------------------------------------------------ helpers

  section(name: string): Record<string, unknown> {
    const v = this.config[name];
    return isPlainObject(v) ? v : {};
  }

  private runtime(): { ts: string; sessionId: string | null; supportSuffix: string | null; position: number | null } {
    return {
      ts: isoMs(this.clock.wallNow()),
      sessionId: this.sessionId,
      supportSuffix: this.sessionId ? supportSuffix(this.sessionId) : this.playerSuffix,
      position: this.source ? this.sm.position : null,
    };
  }

  makeError(code: number, extras: ErrorExtras = {}): OpenPlayerError {
    return new OpenPlayerError(this.s.resources.catalogue.get(code), extras, this.runtime());
  }

  /** Emits an error object as `error` (fatal) or `warning` (§S13.1) and logs it (§S11). */
  emitError(e: OpenPlayerError): void {
    this.s.log(e.severity === "fatal" ? "fatal" : e.severity === "recoverable" ? "error" : "warn", "platform", `${e.code} ${e.name}: ${e.message}`, { code: e.code });
    this.s.emit(e.severity === "fatal" ? "error" : "warning", e.toJSON());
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
    const e = this.makeError(i.code, extras);
    this.emitError(e);
  }

  private engineCmd(cmd: string, args: JsonValue[]): void {
    const c = { cmd, args, generation: this.sm?.generation ?? 0, mono: this.clock.now() };
    this.engineCommands.push(c);
    this.s.log("debug", "engine", `scripted engine ← ${cmd}`, { args, generation: c.generation });
  }

  private onStateMachineEvent(type: string, data: JsonObject): void {
    if (type === "error") {
      this.s.log("fatal", "platform", `${String(data.code)} ${String(data.name)}: ${String(data.message)}`, { code: data.code ?? null });
    }
    this.s.emit(type, data);
  }

  private onFirstFrame(): void {
    if (this.pendingNaturalSize) this.naturalSize = this.pendingNaturalSize;
    if (this.scope === "player") this.scheduler.startLocalSchedule(true);
    else if (this.naturalSize) this.scheduler.relayout();
  }

  /** Waits until queued overlay work and promise chains have run (so their events precede a response). */
  async flush(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await settle();
      await this.scheduler.idle();
    }
  }

  macroValues(): MacroValues {
    const app = this.section("app");
    const src = this.source ?? {};
    const attrs = isPlainObject(this.host.attributes) ? (this.host.attributes as Record<string, string | number | boolean>) : {};
    const geo = isPlainObject(this.host.geo) ? (this.host.geo as Record<string, string>) : {};
    const live = src.isLive === true || this.sm.isLive();
    return {
      device: {
        id: this.deviceId, idShort: this.idShort, platform: DEVICE.platform, os: DEVICE.os, osVersion: process.versions.node,
        model: DEVICE.model, manufacturer: DEVICE.manufacturer, deviceClass: DEVICE.deviceClass,
        screenWidth: this.view.width, screenHeight: this.view.height, locale: "en-US", timezone: "UTC",
      },
      app: { id: app.id as string, name: app.name as string, version: app.version as string, tenantId: app.tenantId as string },
      user: {
        id: this.host.userId as string, profileId: this.host.profileId as string, subscriberId: this.host.subscriberId as string,
        householdId: this.host.householdId as string, groups: Array.isArray(this.host.groups) ? (this.host.groups as string[]) : undefined,
      },
      host: attrs,
      session: { id: this.sessionId ?? undefined, startedAt: this.sessionStartedAt ?? undefined },
      content: this.source
        ? {
            id: src.contentId as string, channelId: src.channelId as string,
            type: live ? (typeof src.channelId === "string" ? "linear" : "live") : "vod",
            title: src.title as string, durationSec: Number.isFinite(this.sm.getDuration()) ? this.sm.getDuration() : undefined,
          }
        : {},
      player: { version: STUB_VERSION, specVersion: SPEC_VERSION, engine: "scripted" },
      geo,
      subscriber: { id: this.host.subscriberId as string, vc: attrs.vc as string },
    };
  }

  /** Builds and sends one request from templates (§S4.5). Returns the response, or the OpenPlayerError that stopped it. */
  async request(
    tpl: { method: string; url: string; headers?: Record<string, string>; body?: string; bodyBytes?: Uint8Array },
    opts: { purpose: string; contentId?: string; keySystem?: string; drmTemplate?: boolean; challenge?: Uint8Array; timeoutMs?: number; needed: boolean },
  ): Promise<{ response?: HttpResponse; error?: OpenPlayerError; networkError?: string }> {
    const values = this.macroValues();
    if (opts.challenge) values.challenge = { base64: base64(opts.challenge), base64url: base64url(opts.challenge), hex: toHex(opts.challenge) };
    let expanded;
    try {
      const ro: Parameters<typeof expandRequest>[1] = {
        purpose: opts.purpose, values, tokenProviders: this.tokenProviders, drmTemplate: opts.drmTemplate ?? false,
        timeout: (ms) => new Promise<void>((r) => this.clock.setTimer(r, ms)),
      };
      if (opts.contentId !== undefined) ro.contentId = opts.contentId;
      if (opts.keySystem !== undefined) ro.keySystem = opts.keySystem;
      const t: Parameters<typeof expandRequest>[0] = { url: tpl.url };
      if (tpl.headers) t.headers = tpl.headers;
      if (tpl.body !== undefined) t.body = tpl.body;
      expanded = await expandRequest(t, ro, this.rt);
    } catch (e) {
      if (e instanceof MacroError) {
        const err = this.makeError(e.code, { message: `${opts.purpose} request not sent: ${e.message}`, severity: opts.needed ? "fatal" : "warning" });
        return { error: err };
      }
      throw e;
    }
    try {
      const body = tpl.bodyBytes ?? expanded.body;
      const fetching = this.s.http.fetch({ method: tpl.method, url: expanded.url, headers: expanded.headers, body: body ?? null, purpose: opts.purpose });
      const response = opts.timeoutMs
        ? await Promise.race([fetching, new Promise<never>((_, rej) => this.clock.setTimer(() => rej(new Error(`timeout after ${opts.timeoutMs} ms`)), opts.timeoutMs!))])
        : await fetching;
      return { response };
    } catch (e) {
      return { networkError: (e as Error).message };
    }
  }

  private analyticsEvent(name: string, data: JsonObject, purpose: string): void {
    const sinks = Array.isArray(this.section("analytics").sinks) ? (this.section("analytics").sinks as unknown[]) : [];
    const sink = sinks.find((x) => isPlainObject(x) && (x.purpose ?? "analytics") === purpose && typeof x.id === "string") as { id: string } | undefined;
    const inSession = this.sessionId !== null && this.source !== null;
    const src = this.source ?? {};
    const seq = inSession ? ++this.sessionSeq : ++this.playerSeq;
    const live = src.isLive === true || this.sm.isLive();
    const event: JsonObject = {
      event_id: uuidv7(this.clock.wallNow()),
      event: name,
      seq,
      ts: isoMs(this.clock.wallNow()),
      mono_ms: Math.floor(this.clock.now()),
      clock_offset_ms: null,
      session_id: inSession ? this.sessionId : null,
      player_id: this.id,
      content: inSession
        ? {
            id: typeof src.contentId === "string" ? src.contentId : null,
            type: live ? (typeof src.channelId === "string" ? "linear" : "live") : "vod",
            channel_id: typeof src.channelId === "string" ? src.channelId : null,
            duration_s: Number.isFinite(this.sm.getDuration()) ? this.sm.getDuration() : null,
            rating: null,
          }
        : null,
      playback: inSession
        ? {
            position_s: this.sm.position, state: this.sm.state, context: "content", engine: null, bitrate_kbps: null,
            width: this.naturalSize?.width ?? null, height: this.naturalSize?.height ?? null, fps: null, video_codec: null,
            audio_codec: null, audio_lang: null, text_lang: null, rate: 1, volume: 1, muted: false, fullscreen: false,
            pip: false, casting: false, live_latency_s: null, buffer_s: null, bandwidth_kbps: null, cdn: null,
          }
        : null,
      data,
    };
    this.s.analytics({ sink: sink?.id ?? "capture", purpose, event });
  }

  // ------------------------------------------------------------------ harness hooks

  snapshot(): JsonObject {
    return { ...this.sm.snapshot() };
  }

  rects(): JsonObject[] {
    return this.scheduler.rects();
  }

  resize(width: number, height: number): void {
    this.view = { width, height };
    this.s.emit("resize", { width, height });
    this.scheduler.relayout();
  }

  /** engine.emit: generation check by the state machine (§S3 rule 14), then side effects of accepted events. */
  emitEngine(events: Record<string, unknown>[]): { accepted: number; discarded: number } {
    let accepted = 0;
    let discarded = 0;
    for (const raw of events) {
      const ev = { ...raw };
      if (typeof ev.generation !== "number") ev.generation = this.sm.generation;
      if (ev.type === "variantchange" && isPlainObject(ev.to)) {
        // Remember the size before the state machine sees the event, so a first frame in the same batch uses it.
        if (this.sm.generation === ev.generation && this.sm.state !== "idle" && this.sm.state !== "stopped" && this.sm.state !== "destroyed") {
          const to = ev.to;
          if (typeof to.width === "number" && typeof to.height === "number") this.pendingNaturalSize = { width: to.width, height: to.height };
        }
      }
      const ok = this.sm.handleEngineEvent(ev);
      if (!ok) {
        discarded++;
        continue;
      }
      accepted++;
      if (ev.type === "variantchange" && this.sm.firstFrameShown && this.pendingNaturalSize) {
        const changed = !this.naturalSize || this.naturalSize.width !== this.pendingNaturalSize.width || this.naturalSize.height !== this.pendingNaturalSize.height;
        this.naturalSize = this.pendingNaturalSize;
        if (changed) this.scheduler.relayout();
      }
      if (ev.type === "drm" && ev.kind === "challenge") void this.licenseExchange(ev);
    }
    return { accepted, discarded };
  }

  /** Minimal license exchange (§S6.4 request building): URL, headers and body from drm.keySystems.<ks>. */
  private async licenseExchange(ev: Record<string, unknown>): Promise<void> {
    const gen = this.sm.generation;
    const drm = this.section("drm");
    const chain = keyChain({ deviceClass: DEVICE.deviceClass, platform: DEVICE.platform, family: DEVICE.family, formFactor: DEVICE.formFactor });
    const preferred = resolvePerPlatform(drm.preferred as Record<string, string[]>, chain) as string[] | undefined;
    const ks = typeof ev.keySystem === "string" ? ev.keySystem : preferred?.[0] ?? "widevine";
    const kss = isPlainObject(drm.keySystems) ? drm.keySystems : {};
    const cfg = isPlainObject(kss[ks]) ? (kss[ks] as Record<string, unknown>) : {};
    const src = this.source ?? {};
    const fail = (code: number, message: string): void => {
      if (this.sm.generation !== gen) return;
      this.sm.handleEngineEvent({ type: "error", code, fatal: true, message, generation: gen });
    };
    if (typeof cfg.licenseUrl !== "string") return fail(4009, `no license URL for ${ks} (§S6.2)`);
    const challenge = typeof ev.challengeBase64 === "string" ? base64Decode(ev.challengeBase64) : new Uint8Array();
    const req = isPlainObject(cfg.request) ? cfg.request : {};
    const headers: Record<string, string> = isPlainObject(cfg.headers) ? (cfg.headers as Record<string, string>) : {};
    const tpl: Parameters<ReferencePlayer["request"]>[0] = { method: "POST", url: cfg.licenseUrl, headers: { ...headers } };
    if (req.format === "json" && isPlainObject(req.template)) {
      tpl.headers = { "Content-Type": "application/json", ...headers };
      // Every string value of the template is a macro template; values are inserted as JSON strings.
      const tplText = JSON.stringify(req.template);
      tpl.body = tplText;
    } else {
      tpl.headers = { "Content-Type": "application/octet-stream", ...headers };
      tpl.bodyBytes = challenge;
    }
    this.s.emit("drm:licenserequest", { keySystem: ks });
    const started = this.clock.now();
    const opts: Parameters<ReferencePlayer["request"]>[1] = { purpose: "license", keySystem: ks, drmTemplate: true, challenge, needed: true };
    if (typeof src.contentId === "string") opts.contentId = src.contentId;
    const r = await this.request(tpl, opts);
    if (this.sm.generation !== gen) return;
    if (r.error) {
      this.sm.handleEngineEvent({ type: "error", code: r.error.code, fatal: true, message: r.error.message, generation: gen });
      return;
    }
    if (r.networkError || !r.response) return fail(4003, `license request failed: ${r.networkError ?? "no response"}`);
    const status = r.response.status;
    this.s.emit("drm:licenseresponse", { latencyMs: this.clock.now() - started, status });
    if (status >= 400 && status < 500) return fail(4004, `license server answered ${status}`);
    if (status >= 500) return fail(4003, `license server answered ${status}`);
  }

  // ------------------------------------------------------------------ public API (§S2.1)

  async call(method: string, args: unknown[]): Promise<unknown> {
    if (this.destroyed && method !== "destroy") throw new PlayerCallError(this.makeError(9010, { message: `${method}() on a destroyed player` }));
    const a0 = args[0];
    switch (method) {
      case "load": return this.load(a0);
      case "unload": {
        const had = this.source !== null;
        const p = this.sm.unload();
        if (had) this.endContent();
        return p;
      }
      case "destroy": return this.destroy();
      case "play": return this.sm.play();
      case "pause": return this.sm.pause();
      case "togglePlay": return this.sm.togglePlay();
      case "seek": return this.sm.seek(Number(a0), isPlainObject(args[1]) ? (args[1] as { mode?: "accurate" | "fast"; reason?: string }) : {});
      case "seekBy": return this.sm.seek(this.sm.position + Number(a0), { reason: typeof args[1] === "string" ? args[1] : "api" });
      case "getPosition": return this.sm.position;
      case "getDuration": return this.sm.getDuration();
      case "isLive": return this.sm.isLive();
      case "state": case "getState": return this.sm.state;
      case "id": return this.id;
      case "config.get": return deepClone(this.config);
      case "config.getLocks": return [...this.locks];
      case "config.configure": return this.configure(isPlainObject(a0) ? a0 : {});
      case "config.refresh": return this.refresh();
      case "overlays.show": {
        if (!isPlainObject(a0)) throw new PlayerCallError(this.makeError(6004, { message: "overlays.show needs an overlay command object" }));
        try {
          const id = this.scheduler.show(a0, "api");
          await this.flush();
          return { id };
        } catch (e) {
          const code = typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 6004;
          throw new PlayerCallError(this.makeError(code, { message: (e as Error).message }));
        }
      }
      case "overlays.hide": this.scheduler.hide(String(a0)); await this.flush(); return null;
      case "overlays.clear": this.scheduler.clear(); await this.flush(); return null;
      case "overlays.list": return this.scheduler.list();
      case "overlays.setAppScreen": this.appScreen = String(a0); return null;
      default:
        if (/^(config|drm|overlays|commands|timeline|thumbnails|ads|analytics|captions|liveTv|offline|diagnostics|ui)\./.test(method) || ["seekToLive", "setPlaybackRate", "setVolume", "setMuted", "getSeekableRange", "getBufferedRanges", "getLiveLatency", "getProgramDateTime", "isPlayingAd", "getPlaybackRate", "getVolume", "isMuted", "getVideoTracks", "getAudioTracks", "getTextTracks", "selectVideoTrack", "selectAudioTrack", "selectTextTrack", "setAbrConstraints", "addTextTrack", "setFullscreen", "setPictureInPicture", "setVideoRect", "getStats", "on", "once"].includes(method)) {
          throw new NotSupportedError(`${method} is part of the API but not implemented by the reference agent`);
        }
        throw new UnknownMethodError(`${method} is not a public API method (§S2.1)`);
    }
  }

  private load(source: unknown): Promise<void> {
    if (this.source) this.endContent();
    const src = isPlainObject(source) ? source : {};
    const p = this.sm.load(src);
    if (this.sm.state === "loading") {
      this.source = src;
      this.sessionId = uuidv7(this.clock.wallNow());
      this.sessionStartedAt = isoMs(this.clock.wallNow());
      this.sessionSeq = 0;
      this.naturalSize = null;
      this.pendingNaturalSize = null;
    }
    return p;
  }

  /** Content change (§S7.7 rule 7): content-scope overlays end; a player-scope host restarts its schedule at the next first frame. */
  private endContent(): void {
    this.scheduler.contentChanged();
    this.source = null;
    this.sessionId = null;
    this.naturalSize = null;
    this.pendingNaturalSize = null;
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    if (this.source) this.endContent();
    this.scheduler.clear("content-change");
    await this.flush();
    this.destroyed = true;
    await this.sm.destroy();
  }

  private configure(patch: Record<string, unknown>): JsonObject {
    const r = this.cm.configure({ config: this.config, locks: this.locks, profiles: this.profiles }, patch);
    for (const i of r.issues) this.emitIssue(i);
    const rejectedAll = r.result.rejected.some((x) => x.code === 7001);
    if (rejectedAll) {
      const reason = r.result.rejected.find((x) => x.code === 7001)!.reason;
      this.s.emit("config:error", { code: 7001, reason, rejected: toJson(r.result.rejected) });
    } else if (r.changed) {
      this.config = r.config;
      this.patches.push(patch);
      this.s.emit("config:updated", { applied: r.result.applied, deferred: toJson(r.result.deferred) });
      if (r.result.applied.some((p) => p.startsWith("/overlays/fingerprint"))) {
        if (this.scope !== "player" || this.sm.firstFrameShown) this.scheduler.startLocalSchedule(this.scope === "player");
      }
    }
    return toJson(r.result) as JsonObject;
  }

  /** ConfigApi.refresh(): fetch layer 6 again and re-resolve layers 1–9 (§S4.3); rejected as a whole on failure. */
  private async refresh(): Promise<JsonObject> {
    const warnings: OpenPlayerError[] = [];
    const m5 = mergeAll([this.cm.defaults, ...this.baseLayers.extends, this.baseLayers.main], this.cm.keyed);
    const pre = new Prelude(this.s, this.clock, this.host, this.deviceId, {});
    pre.bind(this);
    const remote = await pre.fetchRemote(m5, (code, extras) => this.makeError(code, extras), warnings);
    for (const w of warnings) this.emitError(w);
    if (remote.fatal) {
      this.emitError(remote.fatal);
      return { updated: false };
    }
    const resolved = await this.cm.resolve({ extends: this.baseLayers.extends, main: this.baseLayers.main, remote: remote.layer, configOverrides: this.baseLayers.configOverrides ?? null, sessionId: this.sessionId });
    const fatal = resolved.issues.find((i) => i.severity === "fatal");
    if (fatal) {
      const e = this.makeError(7001, { message: `refresh rejected: ${fatal.message}`, severity: "recoverable", reason: fatal.reason ?? "validation" });
      this.emitError(e);
      this.s.emit("config:error", { code: 7001, reason: fatal.reason ?? "validation" });
      return { updated: false };
    }
    let config = resolved.config;
    for (const p of this.patches) config = mergeLayer(config, this.cm.configure({ config, locks: resolved.locks, profiles: resolved.profiles }, p).config, this.cm.keyed);
    for (const i of resolved.issues) this.emitIssue(i);
    this.config = config;
    this.locks = resolved.locks;
    this.profiles = resolved.profiles;
    this.s.emit("config:updated", { applied: ["/"], deferred: [] });
    return { updated: remote.layer !== null };
  }
}

/** Fetching of extends and remote documents, shared by create() and refresh(). */
class Prelude {
  readonly tokenProviders: Record<string, TokenProvider> = {};
  private player: ReferencePlayer | null = null;
  private readonly fallbackValues: MacroValues;

  constructor(
    private readonly s: PlayerServices,
    private readonly clock: Clock,
    host: Record<string, unknown>,
    deviceId: string,
    h: HarnessOptions,
  ) {
    for (const [name, def] of Object.entries(h.tokenProviders ?? {})) {
      this.tokenProviders[name] = () =>
        new Promise<string>((resolve, reject) => {
          const done = (): void => (def.error !== undefined ? reject(new Error(def.error)) : resolve(def.value ?? ""));
          if (def.delayMs && def.delayMs > 0) this.clock.setTimer(done, def.delayMs);
          else done();
        });
    }
    const attrs = isPlainObject(host.attributes) ? (host.attributes as Record<string, string | number | boolean>) : {};
    this.fallbackValues = {
      device: { id: deviceId, idShort: base32(sha256(Buffer.from(deviceId, "utf8")) as Uint8Array).slice(0, 12), platform: DEVICE.platform, os: DEVICE.os, osVersion: process.versions.node, model: DEVICE.model, manufacturer: DEVICE.manufacturer, deviceClass: DEVICE.deviceClass, locale: "en-US", timezone: "UTC" },
      host: attrs,
      user: { id: host.userId as string, profileId: host.profileId as string, subscriberId: host.subscriberId as string, householdId: host.householdId as string, groups: Array.isArray(host.groups) ? (host.groups as string[]) : undefined },
      player: { version: STUB_VERSION, specVersion: SPEC_VERSION, engine: "scripted" },
      geo: isPlainObject(host.geo) ? (host.geo as Record<string, string>) : {},
    };
  }

  bind(p: ReferencePlayer): void {
    this.player = p;
  }

  private values(config: Record<string, unknown>): MacroValues {
    if (this.player) return this.player.macroValues();
    const app = isPlainObject(config.app) ? config.app : {};
    return { ...this.fallbackValues, app: { id: app.id as string, name: app.name as string, version: app.version as string, tenantId: app.tenantId as string } };
  }

  private async get(url: string, config: Record<string, unknown>, purpose: string, timeoutMs: number): Promise<{ status?: number; text?: string; error?: MacroError; network?: string }> {
    let expanded;
    try {
      expanded = await expandRequest({ url }, { purpose, values: this.values(config), tokenProviders: this.tokenProviders, timeout: (ms) => new Promise<void>((r) => this.clock.setTimer(r, ms)) }, { sha256, randomBytes, wallNow: () => this.clock.wallNow() });
    } catch (e) {
      if (e instanceof MacroError) return { error: e };
      throw e;
    }
    try {
      const resp = await Promise.race([
        this.s.http.fetch({ method: "GET", url: expanded.url, headers: expanded.headers, purpose }),
        new Promise<never>((_, rej) => this.clock.setTimer(() => rej(new Error(`timeout after ${timeoutMs} ms`)), timeoutMs)),
      ]);
      return { status: resp.status, text: resp.text() };
    } catch (e) {
      return { network: (e as Error).message };
    }
  }

  /** Loads an extends document: https:// through the network service, bundle:// from conformance/bundle. */
  async loadDocument(ref: string, purpose: string, config: Record<string, unknown>): Promise<{ doc?: Record<string, unknown>; code?: number; message: string }> {
    let text: string;
    if (ref.startsWith("bundle://")) {
      const p = path.join(this.s.bundleDir, ref.slice("bundle://".length));
      if (!existsSync(p)) return { code: 7003, message: `bundle file ${p} not found` };
      text = readFileSync(p, "utf8");
    } else {
      const r = await this.get(ref, config, purpose, 3000);
      if (r.error) return { code: r.error.code, message: r.error.message };
      if (r.network) return { code: 7003, message: r.network };
      if (!r.status || r.status < 200 || r.status > 299) return { code: 7003, message: `HTTP ${r.status}` };
      text = r.text ?? "";
    }
    try {
      const doc = JSON.parse(text) as unknown;
      if (!isPlainObject(doc)) return { code: 7003, message: "not a JSON object" };
      return { doc, message: "ok" };
    } catch (e) {
      return { code: 7003, message: `invalid JSON: ${(e as Error).message}` };
    }
  }

  /**
   * Remote configuration (§S4.3). The reference agent cannot verify signatures (it holds no trusted keys), so
   * every remote document is unsigned: with remote.signature.required (the default) it is rejected with 7002,
   * otherwise it is applied as an unsigned layer (locks apply to it).
   */
  async fetchRemote(
    m5: Record<string, unknown>,
    mk: (code: number, extras: ErrorExtras) => OpenPlayerError,
    warnings: OpenPlayerError[],
  ): Promise<{ layer: { doc: Record<string, unknown>; signed: boolean } | null; fatal?: OpenPlayerError }> {
    const remote = isPlainObject(m5.remote) ? m5.remote : {};
    if (typeof remote.url !== "string") return { layer: null };
    const onFailure = typeof remote.onFailure === "string" ? remote.onFailure : "cached-then-bundled";
    const timeoutMs = typeof remote.timeoutMs === "number" ? remote.timeoutMs : 3000;
    const failed = (code: number, message: string): { layer: null; fatal?: OpenPlayerError } => {
      if (onFailure === "fail") return { layer: null, fatal: mk(7003, { message: `remote configuration unavailable: ${message}`, severity: "fatal" }) };
      if (code === 7004 || code === 7009) warnings.push(mk(code, { message, severity: "warning" }));
      else warnings.push(mk(code, { message, severity: "recoverable" }));
      return { layer: null };
    };
    const r = await this.get(remote.url, m5, "config", timeoutMs);
    if (r.error) return failed(r.error.code, `remote configuration request not sent: ${r.error.message}`);
    if (r.network) return failed(7003, r.network);
    if (!r.status || r.status < 200 || r.status > 299) return failed(7003, `HTTP ${r.status}`);
    let doc: unknown;
    try {
      doc = JSON.parse(r.text ?? "");
    } catch (e) {
      return failed(7003, `invalid JSON: ${(e as Error).message}`);
    }
    if (!isPlainObject(doc)) return failed(7003, "remote document is not a JSON object");
    const sig = isPlainObject(remote.signature) ? remote.signature : {};
    if (sig.required !== false) {
      warnings.push(mk(7002, { message: "remote configuration has no verifiable signature (the reference agent holds no trusted keys); cached/bundled configuration kept", severity: "recoverable" }));
      return { layer: null };
    }
    return { layer: { doc, signed: false } };
  }
}

export type { ExpandContext };
