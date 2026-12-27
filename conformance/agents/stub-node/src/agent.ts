/**
 * Harness protocol server side (§S19.2, schemas/conformance/harness-protocol.schema.json): answers the
 * runner's JSON-RPC requests on one WebSocket connection with a HarnessPlayer: the @openplayer/core Player
 * facade on Node services with the scripted engine (player.ts).
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { MemoryStorage, isPlainObject, type JsonObject, type JsonValue, type LogRecord } from "@openplayer/core";
import { commandServerFallback } from "./net.js";
import { MockHttp } from "@openplayer/core/testing";
import { HarnessPlayer, NotSupportedError, PlayerCallError, SPEC_VERSION, STUB_VERSION, UnknownMethodError, toJson, type AgentServices, type CreateParams } from "./player.js";
import type { Resources } from "./resources.js";

export const AGENT_PACKAGE = "@openplayer/conformance-agent-stub";

export const RPC = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  PLAYER_ERROR: -32000,
  NO_PLAYER: -32001,
  PLAYER_EXISTS: -32002,
  CAPABILITY_MISSING: -32003,
  UNKNOWN_API_METHOD: -32004,
  NOT_SUPPORTED: -32005,
  TIMEOUT: -32006,
} as const;

export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: JsonValue) {
    super(message);
  }
}

export interface Transport {
  send(message: JsonObject): void;
}

const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

export class StubAgent {
  private player: HarnessPlayer | null = null;
  private readonly http: MockHttp;
  private subscribed: Set<string> | null = null;
  private eventSeq = 0;
  private readonly analytics: JsonObject[] = [];
  private readonly logs: JsonObject[] = [];
  private readonly acks: JsonObject[] = [];
  private storage = new MemoryStorage();
  readonly capabilities: string[];

  constructor(
    private readonly resources: Resources,
    private readonly transport: Transport,
    private readonly opts: { bundleDir?: string; verbose?: boolean } = {},
  ) {
    this.http = new MockHttp();
    this.http.fallback = commandServerFallback;
    this.capabilities = [
      "scriptedEngine", "virtualClock", "seededRandom", "fixedTextMetrics", "netMock", "overlayRects", "stateCapture",
      "analyticsCapture", "logCapture", "viewResize", "tokenProviders", "platformDefaults", "profileInjection", "testPlugins",
      "ackCapture", "appLifecycle", "overlayInput", "overlaySurface", "overlayScheduler", "inbandOverlays", "commandChannel",
      "commandTransport:websocket", "commandTransport:sse", "commandTransport:poll",
      ...resources.mapper.sourceIds().map((s) => `errorMapping:${s}`),
    ];
  }

  // ------------------------------------------------------------------ transport

  async handle(raw: string): Promise<void> {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      this.transport.send({ jsonrpc: "2.0", id: null, error: { code: RPC.PARSE, message: "parse error" } });
      return;
    }
    if (!isPlainObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      const id = isPlainObject(msg) && (typeof msg.id === "number" || typeof msg.id === "string") ? msg.id : null;
      this.transport.send({ jsonrpc: "2.0", id, error: { code: RPC.INVALID_REQUEST, message: "invalid request" } });
      return;
    }
    const id = typeof msg.id === "number" || typeof msg.id === "string" ? msg.id : null;
    const params = isPlainObject(msg.params) ? msg.params : {};
    try {
      const result = await this.dispatch(msg.method, params);
      if (id !== null) this.transport.send({ jsonrpc: "2.0", id, result: toJson(result ?? {}) });
    } catch (e) {
      if (id === null) return;
      const err = this.toRpcError(e);
      const error: JsonObject = { code: err.code, message: err.message };
      if (err.data !== undefined) error.data = err.data;
      this.transport.send({ jsonrpc: "2.0", id, error });
    }
  }

  private toRpcError(e: unknown): RpcError {
    if (e instanceof RpcError) return e;
    if (e instanceof PlayerCallError) return new RpcError(RPC.PLAYER_ERROR, `${e.error.code} ${e.error.name}: ${e.error.message}`, e.error.toJSON());
    if (e instanceof NotSupportedError) return new RpcError(RPC.NOT_SUPPORTED, e.message);
    if (e instanceof UnknownMethodError) return new RpcError(RPC.UNKNOWN_API_METHOD, e.message, { method: e.message.split(" ")[0] ?? "" });
    if (isPlainObject(e) || (e instanceof Error && typeof (e as { code?: unknown }).code === "number" && (e as { toJSON?: unknown }).toJSON)) {
      const pe = e as unknown as { code: number; name: string; message: string; toJSON(): JsonObject };
      if (typeof pe.toJSON === "function") return new RpcError(RPC.PLAYER_ERROR, `${pe.code} ${pe.name}: ${pe.message}`, pe.toJSON());
    }
    return new RpcError(RPC.INTERNAL, e instanceof Error ? e.message : String(e));
  }

  private notify(method: string, params: JsonObject): void {
    this.transport.send({ jsonrpc: "2.0", method, params });
  }

  // ------------------------------------------------------------------ services given to the player

  private emitEvent(type: string, data: JsonObject): void {
    if (this.subscribed && (this.subscribed.has("*") || this.subscribed.has(type))) {
      const clock = this.player?.clock;
      this.notify("event", {
        type,
        data: toJson(data) as JsonObject,
        seq: ++this.eventSeq,
        mono: clock ? clock.now() : 0,
        wall: new Date(clock ? clock.wallNow() : Date.now()).toISOString(),
      });
    }
    if (this.opts.verbose) process.stderr.write(`[agent] event ${type} ${JSON.stringify(data)}\n`);
  }

  private log(record: LogRecord): void {
    this.logs.push(toJson(record) as JsonObject);
    if (this.opts.verbose) process.stderr.write(`[agent] log ${record.level} ${record.cat} ${record.msg}\n`);
  }

  private requirePlayer(): HarnessPlayer {
    if (!this.player) throw new RpcError(RPC.NO_PLAYER, "no player: call player.create first");
    return this.player;
  }

  // ------------------------------------------------------------------ methods

  private async dispatch(method: string, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "agent.hello":
        return {
          kind: "reference",
          package: AGENT_PACKAGE,
          version: STUB_VERSION,
          specVersion: SPEC_VERSION,
          platform: "web",
          family: "web",
          formFactor: "desktop",
          model: "node-stub",
          osVersion: `node-${process.versions.node}`,
          engines: ["scripted"],
          capabilities: this.capabilities,
        };
      case "player.create":
        return this.create(p);
      case "player.destroy": {
        const pl = this.player;
        if (pl) {
          await pl.destroy();
          await pl.flush();
        }
        this.player = null;
        return {};
      }
      case "player.call":
        return this.call(p);
      case "events.subscribe": {
        if (!Array.isArray(p.types) || p.types.length === 0) throw new RpcError(RPC.INVALID_PARAMS, "types must be a non-empty array");
        this.subscribed = new Set(p.types.map(String));
        return {};
      }
      case "capture.analytics": {
        const records = [...this.analytics];
        if (p.clear === true) this.analytics.length = 0;
        return { records };
      }
      case "capture.logs": {
        const records = [...this.logs];
        if (p.clear === true) this.logs.length = 0;
        return { records };
      }
      case "capture.acks": {
        const acks = [...this.acks];
        if (p.clear === true) this.acks.length = 0;
        return { acks };
      }
      case "overlay.host":
        return { host: this.player ? (this.player.internals.overlayHost() as JsonValue) : null };
      case "overlay.input": {
        const pl = this.requirePlayer();
        if (typeof p.id !== "string" || (p.action !== "acknowledge" && p.action !== "dismiss")) throw new RpcError(RPC.INVALID_PARAMS, "id and action (acknowledge, dismiss) are required");
        const applied = await pl.internals.overlayAction(p.id, p.action, typeof p.input === "string" ? p.input : "remote");
        await pl.flush();
        return { applied };
      }
      case "app.lifecycle": {
        const pl = this.requirePlayer();
        pl.internals.setAppBackground(p.background === true);
        await pl.flush();
        return {};
      }
      case "overlay.surface": {
        const pl = this.requirePlayer();
        if (typeof p.surface !== "string") throw new RpcError(RPC.INVALID_PARAMS, "surface is required");
        pl.internals.setUnrenderableSurface(p.on === true, p.surface);
        await pl.flush();
        return {};
      }
      case "capture.requests": {
        const requests = this.http.captured.map((r) => ({ ...r }));
        if (p.clear === true) this.http.captured.length = 0;
        return { requests };
      }
      case "capture.state":
        return this.player ? this.player.snapshot() : { state: "idle", context: "content", isStarting: false, position: 0, generation: 0 };
      case "overlay.rects":
        return { rects: this.player ? this.player.rects() : [] };
      case "clock.advance": {
        const pl = this.requirePlayer();
        if (!pl.virtual) throw new RpcError(RPC.NOT_SUPPORTED, "clock.advance needs harness.clock virtual");
        const ms = Number(p.ms);
        if (!(ms >= 0)) throw new RpcError(RPC.INVALID_PARAMS, "ms must be ≥ 0");
        await pl.virtual.advanceAsync(ms, async () => {
          await settle();
          await pl.flush();
        });
        await pl.flush();
        return { mono: pl.clock.now(), wall: new Date(pl.clock.wallNow()).toISOString() };
      }
      case "engine.emit": {
        const pl = this.requirePlayer();
        if (!Array.isArray(p.events)) throw new RpcError(RPC.INVALID_PARAMS, "events must be an array");
        const r = pl.emitEngine(p.events.filter(isPlainObject));
        await pl.flush();
        return r;
      }
      case "view.resize": {
        const pl = this.requirePlayer();
        pl.resize(Number(p.width), Number(p.height));
        await pl.flush();
        return {};
      }
      case "net.mock":
        this.http.addRoutes(MockHttp.parseRoutes(p.routes), p.replace === true);
        return {};
      case "errors.map": {
        if (typeof p.source !== "string" || typeof p.platformCode !== "string") throw new RpcError(RPC.INVALID_PARAMS, "source and platformCode are required");
        if (!this.capabilities.includes(`errorMapping:${p.source}`)) throw new RpcError(RPC.CAPABILITY_MISSING, `errorMapping:${p.source} is not supported`, { capability: `errorMapping:${p.source}` });
        const input: Parameters<typeof this.resources.mapper.map>[0] = { source: p.source, platformCode: p.platformCode };
        if (typeof p.httpStatus === "number") input.httpStatus = p.httpStatus;
        if (isPlainObject(p.context)) input.context = p.context as NonNullable<typeof input.context>;
        const runtime = this.player
          ? { ts: new Date(this.player.clock.wallNow()).toISOString(), sessionId: null, supportSuffix: null, position: null }
          : { ts: new Date().toISOString(), sessionId: null, supportSuffix: null, position: null };
        const out = this.resources.mapper.map(input, this.resources.catalogue, runtime);
        if (out.via === "unknown-source" || out.via === "namespace-mismatch") throw new RpcError(RPC.INVALID_PARAMS, `${out.via}: ${p.source} / ${p.platformCode}`);
        return { error: out.error ? out.error.toJSON() : null, via: out.via, rule: out.rule?.id ?? null };
      }
      case "reset": {
        if (this.player) {
          await this.player.destroy().catch(() => undefined);
          await this.player.flush();
        }
        this.player = null;
        this.http.reset();
        this.analytics.length = 0;
        this.logs.length = 0;
        this.acks.length = 0;
        this.storage = new MemoryStorage();
        this.subscribed = null;
        return {};
      }
      default:
        throw new RpcError(RPC.METHOD_NOT_FOUND, `method not found: ${method}`, { method });
    }
  }

  private async create(p: Record<string, unknown>): Promise<unknown> {
    if (this.player) throw new RpcError(RPC.PLAYER_EXISTS, "a player exists: call player.destroy first");
    if (!isPlainObject(p.config)) throw new RpcError(RPC.INVALID_PARAMS, "config must be an object");
    const harness = isPlainObject(p.harness) ? p.harness : {};
    if (harness.engine !== undefined && harness.engine !== "scripted") throw new RpcError(RPC.CAPABILITY_MISSING, `engine ${String(harness.engine)} is not available`, { capability: "scriptedEngine" });
    const params = { config: p.config, harness } as unknown as CreateParams;
    if (isPlainObject(p.configOverrides)) params.configOverrides = p.configOverrides;
    if (isPlainObject(p.host)) params.host = p.host;
    const services: AgentServices = {
      resources: this.resources,
      http: this.http,
      emit: (type: string, data: JsonObject) => this.emitEvent(type, data),
      log: (record: LogRecord) => this.log(record),
      analytics: (r: { sink: string; purpose: string; event: JsonObject }) => this.analytics.push({ sink: r.sink, purpose: r.purpose, event: r.event }),
      acks: (a: JsonObject) => this.acks.push(a),
      storage: this.storage,
      bundleDir: this.opts.bundleDir ?? path.join(this.resources.repoRoot, "conformance", "bundle"),
      platformDefaults: {},
    };
    const pl = await HarnessPlayer.create(params, services);
    this.player = pl;
    await pl.flush();
    return { playerId: pl.id, state: pl.snapshot().state };
  }

  private async call(p: Record<string, unknown>): Promise<unknown> {
    const pl = this.requirePlayer();
    if (typeof p.method !== "string") throw new RpcError(RPC.INVALID_PARAMS, "method must be a string");
    const args = Array.isArray(p.args) ? p.args : [];
    const method = p.method;
    if (p.await === false) {
      const callId = typeof p.callId === "string" ? p.callId : `call-${createHash("sha1").update(String(Math.random())).digest("hex").slice(0, 8)}`;
      let promise: Promise<unknown>;
      try {
        promise = Promise.resolve(pl.call(method, args));
      } catch (e) {
        promise = Promise.reject(e);
      }
      promise.then(
        (value) => this.notify("call.settled", { callId, status: "fulfilled", value: toJson(value) }),
        (e: unknown) => {
          const err = this.toRpcError(e);
          if (err.code === RPC.PLAYER_ERROR) this.notify("call.settled", { callId, status: "rejected", error: err.data as JsonObject });
          else this.notify("call.settled", { callId, status: "rejected", error: { code: 9999, name: "HARNESS_ERROR", category: "platform", severity: "warning", message: err.message, retryable: false, attempts: 0, sessionId: null, position: null, ts: new Date().toISOString(), supportCode: "OP-9999", userMessageKey: "error.generic" } });
        },
      );
      await pl.flush();
      return { status: "pending", callId };
    }
    const value = await pl.call(method, args);
    await pl.flush();
    return { status: "fulfilled", value: toJson(value) };
  }
}
