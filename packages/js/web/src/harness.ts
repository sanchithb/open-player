/**
 * @openplayer/web/harness — test-only entry for the browser conformance agent (§S19.2). Never imported by
 * applications; production builds (WEB-9 bundles) exclude it, so production code can never receive a seed.
 *
 * createHarnessPlayer() builds a player exactly as OpenPlayer.create() does (same bundled resources, same browser
 * services, same page behaviour) and adds the harness options of `player.create`:
 *   seed, clock ("virtual" | "real"), now, deviceId, view {width, height, scaling}, fixedTextMetrics,
 *   engine ("scripted" | an engine plugin ID), platformDefaults, tokenProviders, profiles
 * plus observation hooks (onEvent from create() on, onAnalytics, onLog, onAck) and an optional HttpService (pass the
 * core's MockHttp for `net.mock` / `capture.requests`).
 *
 * In a page (bundled with esbuild by conformance/agents/web):
 *   import { createHarnessPlayer } from "@openplayer/web/harness";
 *   import { MockHttp } from "@openplayer/core/testing";
 *   const http = new MockHttp();
 *   const h = await createHarnessPlayer({ config, configOverrides, host, harness, container: el, http,
 *     hooks: { onEvent: (type, data) => notify("event", { type, data }), onAnalytics: …, onLog: … } });
 *   await h.player.load(source);                  // player.call
 *   h.scripted?.inject(events, h.internals.generation);   // engine.emit (count accepted with engineEventCounts)
 *   await h.virtual?.advanceAsync(ms, () => h.internals.flush(settle));   // clock.advance
 *   h.internals.stateSnapshot(); h.internals.overlayRects();               // capture.state, overlay.rects
 *   h.resize(w, h2);                               // view.resize (scripted runs use a settable display)
 * `settle` should wait one macrotask (setTimeout 0 or a MessageChannel) so promise chains finish before replying.
 *
 * With a container, the player always gets the DOM overlay host (overlay/dom-host.ts) on it — also with the scripted
 * engine, whose view size stays the settable display's (the agent sizes the container to harness.view) — returned as
 * `overlayHost`: `overlayHost.describe()` answers the harness's overlay.host, and its `element` is the light-DOM host
 * a tamper simulation can remove, hide, restyle or cover.
 */
import {
  OpenPlayerError, VirtualClock, createPlayer, getPlayerInternals, isPlainObject, type Clock, type ComplianceProfile, type CreateOptions,
  type DisplayService, type HttpService, type JsonObject, type LogRecord, type NetworkStreams, type Player, type PlayerInternals, type Plugin,
  type ScalingMode,
} from "@openplayer/core";
import { HarnessDisplay, ScriptedDrmPlatform, ScriptedEngine, harnessTokenProviders, scriptedEngineFactory } from "@openplayer/core/testing";
import { attachPageBehaviour, bindOverlayHost, mergePlugins } from "./open-player.js";
import { DomOverlayHost } from "./overlay/dom-host.js";
import { createWebClock, createWebServices } from "./platform/web-services.js";
import { webResources } from "./resources.js";
import { VERSION } from "./version.js";
import { VideoHost } from "./view/video-host.js";

export interface HarnessOptions {
  seed?: number;
  clock?: "virtual" | "real";
  now?: string;
  deviceId?: string;
  view?: { width: number; height: number; scaling?: ScalingMode };
  fixedTextMetrics?: boolean;
  /** "scripted" or the ID of a registered engine; absent: the configured engines. */
  engine?: string;
  platformDefaults?: Record<string, unknown>;
  tokenProviders?: Record<string, { value?: string; error?: string; delayMs?: number }>;
  profiles?: ComplianceProfile[];
}

export interface HarnessCreateParams {
  config?: Record<string, unknown>;
  configOverrides?: Record<string, unknown>;
  host?: Record<string, unknown>;
  container?: HTMLElement | null;
  harness?: HarnessOptions;
  hooks?: {
    onEvent?: (type: string, data: JsonObject) => void;
    onAnalytics?: (r: { sink: string; purpose: string; event: JsonObject }) => void;
    onLog?: (r: LogRecord) => void;
    /** Command acknowledgements as the player queues them (§S12.4, capture.acks). */
    onAck?: (ack: JsonObject) => void;
  };
  /** Network service (MockHttp for net.mock); default: fetch. */
  http?: HttpService;
  /** Engine plugins (shaka, native) for runs with real media. */
  plugins?: Plugin[];
  /** Test plugins registered in every player (scripted or real), e.g. test-drm-filters (capability testPlugins). */
  testPlugins?: Plugin[];
  /** Command-channel streams (§S12.1); default: the browser's WebSocket and streaming fetch. */
  streams?: NetworkStreams | null;
}

export interface HarnessPlayerHandle {
  player: Player;
  internals: PlayerInternals;
  /** The scripted engine when harness.engine is "scripted". */
  scripted: ScriptedEngine | null;
  clock: Clock;
  virtual: VirtualClock | null;
  display: DisplayService;
  /** view.resize (only with the scripted engine's settable display; otherwise resize the container). */
  resize(width: number, height: number): void;
  /** The DOM overlay host on the container (null without a container). */
  overlayHost: DomOverlayHost | null;
}

export async function createHarnessPlayer(p: HarnessCreateParams): Promise<HarnessPlayerHandle> {
  const h = p.harness ?? {};
  const startWall = h.now ? Date.parse(h.now) : Date.now();
  const virtual = h.clock === "virtual" ? new VirtualClock(startWall) : null;
  const clock: Clock = virtual ?? createWebClock();
  const scripted = h.engine === "scripted" ? new ScriptedEngine() : null;
  const settable = scripted !== null || !p.container ? new HarnessDisplay(h.view?.width ?? 1920, h.view?.height ?? 1080, ["player", "app"]) : null;
  const host = settable ? null : new VideoHost(p.container);
  const display: DisplayService = settable ?? host!;
  const overlayHost = p.container ? new DomOverlayHost({ container: p.container, video: host?.video ?? null }) : null;
  const http = p.http;
  if (http && typeof (http as { setClock?: unknown }).setClock === "function") (http as unknown as { setClock(c: Clock): void }).setClock(clock);
  // The scripted engine has no CDM: its key-system probes all succeed, as on the reference agents (§S19.2).
  const services = createWebServices({
    display, clock, ...(http ? { http } : {}), ...(scripted ? { drm: new ScriptedDrmPlatform() } : {}), ...(overlayHost ? { overlayHost } : {}),
    ...(p.streams !== undefined ? { streams: p.streams } : {}),
  });
  const opts: CreateOptions = {
    config: isPlainObject(p.config) ? p.config : { version: 1 },
    tokenProviders: harnessTokenProviders(h.tokenProviders, () => clock),
    plugins: mergePlugins(p.plugins),
  };
  if (isPlainObject(p.configOverrides)) opts.configOverrides = p.configOverrides;
  if (isPlainObject(p.host)) opts.host = p.host;
  const hooks: NonNullable<Parameters<typeof createPlayer>[3]>["hooks"] = { fixedTextMetrics: h.fixedTextMetrics === true, scaling: h.view?.scaling ?? "contain" };
  if (p.hooks?.onEvent) hooks.onEvent = p.hooks.onEvent;
  if (p.hooks?.onAnalytics) hooks.onAnalytics = p.hooks.onAnalytics;
  if (p.hooks?.onLog) hooks.onLog = p.hooks.onLog;
  if (p.hooks?.onAck) hooks.onAck = p.hooks.onAck;
  if (typeof h.seed === "number") hooks.seed = h.seed;
  if (typeof h.deviceId === "string") hooks.deviceId = h.deviceId;
  if (h.platformDefaults) hooks.platformDefaults = h.platformDefaults;
  if (Array.isArray(h.profiles)) hooks.profiles = h.profiles;
  let player: Player;
  try {
    let engines = scripted ? [scriptedEngineFactory(scripted)] : [];
    if (scripted) opts.plugins = [...(p.testPlugins ?? [])];
    else if (h.engine) {
      // harness.engine names the engine under test: only that engine is offered to the SourceResolver.
      const all = opts.plugins ?? [];
      engines = all.flatMap((pl) => [...(pl.engines ?? [])]).filter((f) => f.id === h.engine);
      opts.plugins = all.map((pl) => ({ ...pl, engines: [] }));
    }
    if (!scripted) opts.plugins = [...(opts.plugins ?? []), ...(p.testPlugins ?? [])];
    player = await createPlayer(opts, services, engines, { resources: webResources(), hooks, packageVersion: VERSION, packageName: "@openplayer/web" });
  } catch (e) {
    overlayHost?.detach();
    host?.release();
    if (e instanceof OpenPlayerError) throw e;
    throw e;
  }
  const internals = getPlayerInternals(player)!;
  if (overlayHost) bindOverlayHost(overlayHost, player, internals, host);
  if (host) attachPageBehaviour(player, internals, host, services.device.info().formFactor);
  return {
    player,
    internals,
    scripted,
    clock,
    virtual,
    display,
    resize: (width, height) => {
      if (settable) settable.resize(width, height);
    },
    overlayHost,
  };
}

export { MockHttp, ScriptedEngine, testCommandHandlersPlugin, testDrmFiltersPlugin } from "@openplayer/core/testing";
export { DomOverlayHost, HOST_ATTRIBUTE, isPseudoFullscreen, pseudoFullscreen } from "./overlay/dom-host.js";
