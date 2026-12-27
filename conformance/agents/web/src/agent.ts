/**
 * Harness protocol, agent side (§S19.2, schemas/conformance/harness-protocol.schema.json), in a browser page: answers
 * the runner's JSON-RPC requests with players built by @openplayer/web/harness (the product package's own
 * services, resources and page behaviour, plus the harness hooks).
 *
 * Two kinds of runs:
 *  - `harness.engine: "scripted"`: the shared ScriptedEngine, a settable display (no media element) and the virtual
 *    or real clock, exactly like the Node reference agent — so every G0 vector also runs in real browsers;
 *  - otherwise real engines (@openplayer/engine-shaka, @openplayer/engine-native) on a `<video>` in `#player`,
 *    playing the reference streams of the local media server in real time (capability realMedia).
 *
 * Methods: agent.hello, player.create/destroy/call, events.subscribe (+ event / call.settled notifications),
 * capture.state/analytics/logs/requests/acks, overlay.rects/host/input/tamper/surface, app.lifecycle, clock.advance,
 * engine.emit, view.resize, net.mock, errors.map, screenshot (through the Playwright driver), reset. input.key and
 * net.profile answer -32601 (no UI before WEB-5, no in-page shaping).
 *
 * Every player gets the DOM overlay host of @openplayer/web on #player, scripted runs included (the container is
 * sized to harness.view), so overlays are drawn, checked for tampering (§S7.12) and described by overlay.host.
 * Requests for the runner's command server (§S12.1) go to the real network (http.ts), WebSocket and SSE through the
 * browser's own WebSocket and streaming fetch.
 */
import { OpenPlayerError, isPlainObject, toJsonValue, type JsonObject, type JsonValue, type LogRecord, type Plugin } from "@openplayer/core";
import { browserDeviceInfo, bundledResources, mapWebError, specVersion as WEB_SPEC_VERSION, version as WEB_VERSION } from "@openplayer/web";
import { createHarnessPlayer, testCommandHandlersPlugin, testDrmFiltersPlugin, type HarnessOptions, type HarnessPlayerHandle } from "@openplayer/web/harness";
import { AgentHttp, parseRoutes } from "./http.js";
import { TAMPER_ACTIONS, Tamperer, type TamperAction } from "./tamper.js";

export const AGENT_PACKAGE = "@openplayer/web";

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

/** What the page gives the agent. */
export interface AgentEnv {
  /** The element the players' `<video>` goes into (real media). */
  container: HTMLElement;
  /** Engine plugins for real media, default engine first. */
  plugins: () => Plugin[];
  /** Engine IDs, default first (agent.hello engines, without "scripted"). */
  engineIds: string[];
  /** Origins whose requests from the player's network service go to the real network (the media server). */
  mediaOrigins: string[];
  /** Capabilities detected in this browser (realMedia, format:…, engineFormat:…, engine flags). */
  mediaCapabilities: string[];
  /** The Playwright browser name (?browser=), when a driver started the page. */
  browserName: string | null;
  /** PNG capture through the driver, or null when the page runs without one. */
  screenshot: ((region: "video" | "screen") => Promise<{ png: string; width: number; height: number }>) | null;
  /** Default size of the real-media view when harness.view is absent. */
  defaultView: { width: number; height: number };
}

export type Send = (message: JsonObject) => void;

/** One macrotask, not throttled like setTimeout in background pages. */
export function settle(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(0);
  });
}

const frames = (n: number): Promise<void> =>
  new Promise((resolve) => {
    let left = n;
    const step = (): void => {
      if (--left <= 0) resolve();
      else requestAnimationFrame(step);
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(step);
    else setTimeout(resolve, 16 * n);
  });

const toJson = (v: unknown): JsonValue => toJsonValue(v);

const SUB_APIS = ["config", "drm", "overlays", "commands", "timeline", "thumbnails", "ads", "analytics", "captions", "liveTv", "offline", "diagnostics", "ui"] as const;
const PLAYER_METHODS = new Set([
  "load", "unload", "destroy", "play", "pause", "togglePlay", "seek", "seekBy", "seekToLive", "setPlaybackRate", "setVolume", "setMuted",
  "getPosition", "getDuration", "getSeekableRange", "getBufferedRanges", "getLiveLatency", "getProgramDateTime", "isLive", "isPlayingAd",
  "getPlaybackRate", "getVolume", "isMuted", "getVideoTracks", "getAudioTracks", "getTextTracks", "selectVideoTrack", "selectAudioTrack",
  "selectTextTrack", "setAbrConstraints", "addTextTrack", "setFullscreen", "setPictureInPicture", "setVideoRect", "getStats",
]);

/** Harness capabilities the agent always has (§S19.2 vocabulary). */
const HARNESS_CAPABILITIES = [
  "scriptedEngine", "virtualClock", "seededRandom", "fixedTextMetrics", "netMock", "overlayRects", "stateCapture", "analyticsCapture",
  "logCapture", "viewResize", "tokenProviders", "platformDefaults", "profileInjection", "testPlugins",
  "ackCapture", "appLifecycle", "overlayInput", "overlaySurface", "overlayDom", "overlayTamper", "overlayScheduler", "inbandOverlays",
  "commandChannel", "commandTransport:websocket", "commandTransport:sse", "commandTransport:poll",
];

/** Clears the player's IndexedDB store (database "openplayer", store "kv" of @openplayer/web) and Web Storage. */
async function clearPlayerStorage(): Promise<void> {
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    // storage blocked
  }
  if (typeof indexedDB === "undefined") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2000);
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    let r: IDBOpenDBRequest;
    try {
      r = indexedDB.open("openplayer");
    } catch {
      done();
      return;
    }
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains("kv")) r.result.createObjectStore("kv");
    };
    r.onerror = done;
    r.onsuccess = () => {
      const db = r.result;
      try {
        if (!db.objectStoreNames.contains("kv")) {
          db.close();
          done();
          return;
        }
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").clear();
        tx.oncomplete = tx.onerror = tx.onabort = () => {
          db.close();
          done();
        };
      } catch {
        db.close();
        done();
      }
    };
  });
}

export class WebAgent {
  private h: HarnessPlayerHandle | null = null;
  private creating = false;
  readonly http: AgentHttp;
  private subscribed: Set<string> | null = null;
  private seq = 0;
  private readonly analytics: JsonObject[] = [];
  private readonly logs: JsonObject[] = [];
  private readonly acks: JsonObject[] = [];
  private readonly tamper = new Tamperer(document);
  readonly capabilities: string[];
  private readonly errorSources: string[];

  constructor(
    private readonly env: AgentEnv,
    private readonly send: Send,
    private readonly verbose = false,
  ) {
    this.http = new AgentHttp(env.mediaOrigins);
    this.errorSources = mapWebErrorSources();
    this.capabilities = [
      ...HARNESS_CAPABILITIES,
      ...this.errorSources.map((s) => `errorMapping:${s}`),
      ...(env.screenshot ? ["screenshot"] : []),
      ...env.mediaCapabilities,
    ].filter((c, i, a) => a.indexOf(c) === i);
  }

  // ------------------------------------------------------------------ transport

  async handle(raw: string): Promise<void> {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      this.send({ jsonrpc: "2.0", id: null, error: { code: RPC.PARSE, message: "parse error" } });
      return;
    }
    if (!isPlainObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      const id = isPlainObject(msg) && (typeof msg.id === "number" || typeof msg.id === "string") ? msg.id : null;
      this.send({ jsonrpc: "2.0", id, error: { code: RPC.INVALID_REQUEST, message: "invalid request" } });
      return;
    }
    const id = typeof msg.id === "number" || typeof msg.id === "string" ? msg.id : null;
    const params = isPlainObject(msg.params) ? msg.params : {};
    try {
      const result = await this.dispatch(msg.method, params);
      if (id !== null) this.send({ jsonrpc: "2.0", id, result: toJson(result ?? {}) });
    } catch (e) {
      if (id === null) return;
      const err = this.toRpcError(e);
      const error: JsonObject = { code: err.code, message: err.message };
      if (err.data !== undefined) error.data = err.data;
      this.send({ jsonrpc: "2.0", id, error });
    }
  }

  private toRpcError(e: unknown): RpcError {
    if (e instanceof RpcError) return e;
    if (e instanceof OpenPlayerError) return new RpcError(RPC.PLAYER_ERROR, `${e.code} ${e.name}: ${e.message}`, e.toJSON() as unknown as JsonObject);
    const pe = e as { code?: unknown; name?: unknown; message?: unknown; toJSON?: unknown } | null;
    if (pe && typeof pe.code === "number" && typeof pe.toJSON === "function") {
      return new RpcError(RPC.PLAYER_ERROR, `${pe.code} ${String(pe.name)}: ${String(pe.message)}`, (pe.toJSON as () => JsonObject)());
    }
    return new RpcError(RPC.INTERNAL, e instanceof Error ? e.message : String(e));
  }

  private notify(method: string, params: JsonObject): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private emitEvent(type: string, data: JsonObject): void {
    if (this.verbose) console.debug(`[agent] event ${type}`, data);
    if (!this.subscribed || !(this.subscribed.has("*") || this.subscribed.has(type))) return;
    const clock = this.h?.clock;
    this.notify("event", {
      type,
      data: (toJson(data) ?? {}) as JsonObject,
      seq: ++this.seq,
      mono: clock ? clock.now() : performance.now(),
      wall: new Date(clock ? clock.wallNow() : Date.now()).toISOString(),
    });
  }

  private requirePlayer(): HarnessPlayerHandle {
    if (!this.h) throw new RpcError(RPC.NO_PLAYER, "no player: call player.create first");
    return this.h;
  }

  private flush(h: HarnessPlayerHandle | null = this.h): Promise<void> {
    return h ? h.internals.flush(settle) : settle();
  }

  // ------------------------------------------------------------------ methods

  hello(): JsonObject {
    const info = browserDeviceInfo();
    const browser = [this.env.browserName ?? info.browser ?? "browser", info.browserVersion].filter(Boolean).join(" ");
    return {
      kind: "product",
      package: AGENT_PACKAGE,
      version: WEB_VERSION,
      specVersion: WEB_SPEC_VERSION,
      platform: "web",
      family: "web",
      formFactor: info.formFactor,
      model: browser,
      osVersion: [info.os, info.osVersion].filter(Boolean).join(" ") || "unknown",
      engines: [...this.env.engineIds, "scripted"],
      capabilities: this.capabilities,
    };
  }

  async dispatch(method: string, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "agent.hello":
        return this.hello();
      case "player.create":
        return this.create(p);
      case "player.destroy":
        await this.destroyPlayer();
        return {};
      case "player.call":
        return this.call(p);
      case "events.subscribe":
        if (!Array.isArray(p.types) || p.types.length === 0) throw new RpcError(RPC.INVALID_PARAMS, "types must be a non-empty array");
        this.subscribed = new Set(p.types.map(String));
        return {};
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
        return { host: this.h?.overlayHost ? (toJson(this.h.overlayHost.describe()) as JsonObject) : null };
      case "overlay.input": {
        const h = this.requirePlayer();
        if (typeof p.id !== "string" || (p.action !== "acknowledge" && p.action !== "dismiss")) throw new RpcError(RPC.INVALID_PARAMS, "id and action (acknowledge, dismiss) are required");
        const applied = await h.internals.overlayAction(p.id, p.action, typeof p.input === "string" ? p.input : "remote");
        await this.flush(h);
        return { applied };
      }
      case "overlay.tamper": {
        const h = this.requirePlayer();
        const action = String(p.action);
        if (!TAMPER_ACTIONS.has(action)) throw new RpcError(RPC.INVALID_PARAMS, `unknown tamper action ${action}`);
        if (!h.overlayHost && action !== "clear") throw new RpcError(RPC.CAPABILITY_MISSING, "no DOM overlay host", { capability: "overlayTamper" });
        this.tamper.apply(action as TamperAction, h.overlayHost?.element ?? null);
        await this.flush(h);
        return {};
      }
      case "overlay.surface": {
        const h = this.requirePlayer();
        if (typeof p.surface !== "string") throw new RpcError(RPC.INVALID_PARAMS, "surface is required");
        h.internals.setUnrenderableSurface(p.on === true, p.surface);
        await this.flush(h);
        return {};
      }
      case "app.lifecycle": {
        const h = this.requirePlayer();
        h.internals.setAppBackground(p.background === true);
        await this.flush(h);
        return {};
      }
      case "capture.requests": {
        const requests = this.http.captured.map((r) => ({ ...r }));
        if (p.clear === true) this.http.captured.length = 0;
        return { requests };
      }
      case "capture.state":
        return this.h ? { ...this.h.internals.stateSnapshot() } : { state: "idle", context: "content", isStarting: false, position: 0, generation: 0 };
      case "overlay.rects":
        return { rects: this.h ? this.h.internals.overlayRects() : [] };
      case "clock.advance": {
        const h = this.requirePlayer();
        if (!h.virtual) throw new RpcError(RPC.NOT_SUPPORTED, "clock.advance needs harness.clock virtual");
        const ms = Number(p.ms);
        if (!(ms >= 0)) throw new RpcError(RPC.INVALID_PARAMS, "ms must be ≥ 0");
        await h.virtual.advanceAsync(ms, () => h.internals.flush(settle));
        await this.flush(h);
        return { mono: h.clock.now(), wall: new Date(h.clock.wallNow()).toISOString() };
      }
      case "engine.emit": {
        const h = this.requirePlayer();
        if (!h.scripted) throw new RpcError(RPC.CAPABILITY_MISSING, "engine.emit needs harness.engine scripted", { capability: "scriptedEngine" });
        if (!Array.isArray(p.events)) throw new RpcError(RPC.INVALID_PARAMS, "events must be an array");
        const events = p.events.filter(isPlainObject);
        const before = h.internals.engineEventCounts().accepted;
        h.scripted.inject(events as never, h.internals.generation);
        const accepted = h.internals.engineEventCounts().accepted - before;
        await this.flush(h);
        return { accepted, discarded: Math.max(0, events.length - accepted) };
      }
      case "view.resize":
        return this.resize(p);
      case "net.mock":
        try {
          this.http.addRoutes(parseRoutes(p.routes), p.replace === true);
        } catch (e) {
          throw new RpcError(RPC.INVALID_PARAMS, (e as Error).message);
        }
        return {};
      case "errors.map":
        return this.mapError(p);
      case "screenshot": {
        if (!this.env.screenshot) throw new RpcError(RPC.NOT_SUPPORTED, "screenshot needs the Playwright driver (the page was opened without it)");
        const region = p.region === "screen" ? "screen" : "video";
        // The video region is the real player view; the scripted engine has none (a settable display only).
        if (region === "video" && (!this.h || this.h.scripted || !this.env.container.querySelector("video"))) {
          throw new RpcError(RPC.NOT_SUPPORTED, "no rendered player view to capture (scripted engine or no player); use region screen or overlay.rects");
        }
        await frames(2);
        return this.env.screenshot(region);
      }
      case "reset": {
        await this.destroyPlayer();
        this.http.reset();
        this.analytics.length = 0;
        this.logs.length = 0;
        this.acks.length = 0;
        this.subscribed = null;
        await clearPlayerStorage();
        return {};
      }
      default:
        throw new RpcError(RPC.METHOD_NOT_FOUND, `method not found: ${method}`, { method });
    }
  }

  private async destroyPlayer(): Promise<void> {
    const h = this.h;
    this.h = null;
    this.tamper.clear();
    if (h) {
      await h.player.destroy().catch(() => undefined);
      await h.internals.flush(settle).catch(() => undefined);
    }
    // Players do not remove the <video> their VideoHost added; a fresh view per player keeps runs independent.
    this.env.container.replaceChildren();
  }

  private async create(p: Record<string, unknown>): Promise<unknown> {
    if (this.h || this.creating) throw new RpcError(RPC.PLAYER_EXISTS, "a player exists: call player.destroy first");
    if (!isPlainObject(p.config)) throw new RpcError(RPC.INVALID_PARAMS, "config must be an object");
    const harness = (isPlainObject(p.harness) ? { ...p.harness } : {}) as HarnessOptions & Record<string, unknown>;
    const engine = harness.engine;
    if (engine !== undefined && engine !== "scripted" && !this.env.engineIds.includes(String(engine))) {
      throw new RpcError(RPC.CAPABILITY_MISSING, `engine ${String(engine)} is not available`, { capability: "scriptedEngine" });
    }
    const real = engine !== "scripted";
    const c = this.env.container;
    c.replaceChildren();
    const view = harness.view ?? this.env.defaultView;
    c.style.width = `${view.width}px`;
    c.style.height = `${view.height}px`;
    this.creating = true;
    try {
      const h = await createHarnessPlayer({
        config: p.config,
        ...(isPlainObject(p.configOverrides) ? { configOverrides: p.configOverrides } : {}),
        ...(isPlainObject(p.host) ? { host: p.host } : {}),
        harness,
        container: c,
        http: this.http,
        plugins: real ? this.env.plugins() : [],
        testPlugins: [testDrmFiltersPlugin(), testCommandHandlersPlugin()],
        hooks: {
          onEvent: (type, data) => this.emitEvent(type, data),
          onAnalytics: (r) => this.analytics.push({ sink: r.sink, purpose: r.purpose, event: r.event }),
          onAck: (ack) => this.acks.push(toJson(ack) as JsonObject),
          onLog: (r: LogRecord) => {
            this.logs.push(toJson(r) as JsonObject);
            if (this.verbose) console.debug(`[agent] log ${r.level} ${r.cat} ${r.msg}`);
          },
        },
      });
      if (real) {
        const video = c.querySelector("video");
        if (video && harness.view?.scaling) video.style.objectFit = harness.view.scaling;
      }
      this.h = h;
      await this.flush(h);
      return { playerId: h.player.id, state: h.internals.stateSnapshot().state };
    } finally {
      this.creating = false;
    }
  }

  private async resize(p: Record<string, unknown>): Promise<unknown> {
    const h = this.requirePlayer();
    const width = Number(p.width);
    const height = Number(p.height);
    if (!(Number.isInteger(width) && width >= 1 && Number.isInteger(height) && height >= 1)) throw new RpcError(RPC.INVALID_PARAMS, "width and height must be integers ≥ 1");
    if (h.scripted || !this.env.container.querySelector("video")) {
      // Scripted runs: the settable display is the view; the container (the DOM overlay host's parent) follows it.
      this.env.container.style.width = `${width}px`;
      this.env.container.style.height = `${height}px`;
      h.resize(width, height);
    }
    else {
      // Real media: the VideoHost measures the container (ResizeObserver), as for any page layout change.
      this.env.container.style.width = `${width}px`;
      this.env.container.style.height = `${height}px`;
      await frames(3);
    }
    await this.flush(h);
    return {};
  }

  private mapError(p: Record<string, unknown>): unknown {
    if (typeof p.source !== "string" || typeof p.platformCode !== "string") throw new RpcError(RPC.INVALID_PARAMS, "source and platformCode are required");
    if (!this.errorSources.includes(p.source)) throw new RpcError(RPC.CAPABILITY_MISSING, `errorMapping:${p.source} is not supported`, { capability: `errorMapping:${p.source}` });
    const input: Parameters<typeof mapWebError>[0] = { source: p.source, platformCode: p.platformCode };
    if (typeof p.httpStatus === "number") input.httpStatus = p.httpStatus;
    if (isPlainObject(p.context)) input.context = p.context as NonNullable<typeof input.context>;
    const ts = new Date(this.h ? this.h.clock.wallNow() : Date.now()).toISOString();
    const out = mapWebError(input, { ts });
    if (out.via === "unknown-source" || out.via === "namespace-mismatch") throw new RpcError(RPC.INVALID_PARAMS, `${out.via}: ${p.source} / ${p.platformCode}`);
    return { error: out.error ? out.error.toJSON() : null, via: out.via, rule: out.rule?.id ?? null };
  }

  /** player.call: a method of §S2.1 (sub-APIs as `config.get`) on the player. */
  private async call(p: Record<string, unknown>): Promise<unknown> {
    const h = this.requirePlayer();
    if (typeof p.method !== "string") throw new RpcError(RPC.INVALID_PARAMS, "method must be a string");
    const args = Array.isArray(p.args) ? p.args : [];
    const method = p.method;
    if (p.await === false) {
      const callId = typeof p.callId === "string" ? p.callId : `call-${Math.random().toString(16).slice(2, 10)}`;
      let promise: Promise<unknown>;
      try {
        promise = Promise.resolve(this.invoke(h, method, args));
      } catch (e) {
        promise = Promise.reject(e);
      }
      promise.then(
        (value) => this.notify("call.settled", { callId, status: "fulfilled", value: toJson(value) }),
        (e: unknown) => {
          const err = this.toRpcError(e);
          if (err.code === RPC.PLAYER_ERROR) this.notify("call.settled", { callId, status: "rejected", error: err.data as JsonObject });
          else this.notify("call.settled", { callId, status: "rejected", error: harnessError(err.message) });
        },
      );
      await this.flush(h);
      return { status: "pending", callId };
    }
    const value = await this.invoke(h, method, args);
    await this.flush(h);
    return { status: "fulfilled", value: toJson(value) };
  }

  private async invoke(h: HarnessPlayerHandle, method: string, args: unknown[]): Promise<unknown> {
    const pl = h.player;
    if (method === "state" || method === "getState") return pl.state;
    if (method === "id") return pl.id;
    const dot = method.indexOf(".");
    if (dot > 0) {
      const api = method.slice(0, dot);
      const name = method.slice(dot + 1);
      if (!(SUB_APIS as readonly string[]).includes(api)) throw new RpcError(RPC.UNKNOWN_API_METHOD, `${method} is not a public API method (§S2.1)`, { method });
      const obj = (pl as unknown as Record<string, unknown>)[api];
      if (obj === null || obj === undefined) throw new RpcError(RPC.NOT_SUPPORTED, `${api} is not available in this package (player.${api} is null)`);
      const fn = (obj as Record<string, unknown>)[name];
      if (typeof fn !== "function") throw new RpcError(RPC.UNKNOWN_API_METHOD, `${method} is not a public API method (§S2.1)`, { method });
      return await (fn as (...a: unknown[]) => unknown).apply(obj, args);
    }
    if (method === "on" || method === "once") throw new RpcError(RPC.NOT_SUPPORTED, `${method} takes a listener function and cannot be called through the harness; use events.subscribe`);
    if (!PLAYER_METHODS.has(method)) throw new RpcError(RPC.UNKNOWN_API_METHOD, `${method} is not a public API method (§S2.1)`, { method });
    const fn = (pl as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
    if (typeof fn !== "function") throw new RpcError(RPC.NOT_SUPPORTED, `${method} is not implemented by this package`);
    return await fn.apply(pl, args);
  }

  /** Page teardown (the runner closed the connection). */
  async shutdown(): Promise<void> {
    await this.destroyPlayer().catch(() => undefined);
  }
}

/** Sources of the platform-mapping table bundled with @openplayer/web (every source of platform-mappings.json). */
function mapWebErrorSources(): string[] {
  return bundledResources().mappings.sourceIds();
}

/** An error object for a call that failed inside the harness rather than in the player. */
function harnessError(message: string): JsonObject {
  return {
    code: 9999, name: "HARNESS_ERROR", category: "platform", severity: "warning", message, retryable: false, attempts: 0, sessionId: null, position: null,
    ts: new Date().toISOString(), supportCode: "OP-9999", userMessageKey: "error.generic",
  };
}
