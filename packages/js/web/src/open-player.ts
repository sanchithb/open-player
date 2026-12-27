/**
 * The public `OpenPlayer` namespace of §S2.1 for browsers: version, specVersion, create(), isSupported(),
 * registerPlugin().
 *
 * Engines are plugins: register @openplayer/engine-shaka and @openplayer/engine-native (or pass them in
 * CreateOptions.plugins) before loading a source; without an engine every load() fails with 2002.
 *
 *   import { OpenPlayer } from "@openplayer/web";
 *   import { shakaEngine } from "@openplayer/engine-shaka";
 *   import { nativeEngine } from "@openplayer/engine-native";
 *   OpenPlayer.registerPlugin(shakaEngine());
 *   OpenPlayer.registerPlugin(nativeEngine());
 *   const player = await OpenPlayer.create({ container: document.getElementById("player"), config: { version: 1 } });
 *   await player.load({ url: "https://example.com/manifest.mpd" });
 *   await player.play();
 *
 * Page behaviour added by create(): the `<video playsinline>` in the container (view/video-host.ts), display
 * events (fullscreenchange, pipchange, visibilitychange, resize), the Screen Wake Lock while playing when
 * playback.keepScreenOn is true, and — on mobile form factors with playback.backgroundAudio false — a system pause
 * when the page is hidden (pause {reason: system}). WEB-3: the overlay host (overlay/dom-host.ts, a closed shadow root
 * in the container or above the page) draws what the overlay scheduler shows, and §S7.15 prevent replaces native
 * fullscreen by pseudo-fullscreen while compliance overlays are visible or scheduled.
 */
import {
  OpenPlayerError, capabilityNames, createPlayer, getPlayerInternals, isPlainObject, type CreateOptions, type Player, type PlayerInternals,
  type Plugin, type SupportReport,
} from "@openplayer/core";
import { createCapabilityProbe } from "./platform/capabilities.js";
import { DomOverlayHost } from "./overlay/dom-host.js";
import { browserDeviceInfo, createWebServices } from "./platform/web-services.js";
import { bundledResources, webResources } from "./resources.js";
import { SPEC_VERSION, VERSION } from "./version.js";
import { VideoHost } from "./view/video-host.js";

const PLUGIN_NAME = /^[a-z0-9]+([.-][a-z0-9]+)*$/;
const registry: Plugin[] = [];

/** §S2.1 registerPlugin: a later registration with the same name replaces the earlier one. */
export function registerPlugin(p: Plugin): void {
  if (!p || typeof p !== "object" || typeof p.name !== "string" || !PLUGIN_NAME.test(p.name)) {
    throw new OpenPlayerError(bundledResources().catalogue.get(7008), { message: "registerPlugin() needs a plugin with a kebab-case name", severity: "recoverable" });
  }
  const i = registry.findIndex((x) => x.name === p.name);
  if (i >= 0) registry.splice(i, 1, p);
  else registry.push(p);
}

/** Registered plugins (read-only copy). */
export function registeredPlugins(): Plugin[] {
  return [...registry];
}

/** Global registrations first, then CreateOptions.plugins (same name: the create option wins). */
export function mergePlugins(extra: readonly Plugin[] | undefined): Plugin[] {
  const out = [...registry];
  for (const p of extra ?? []) {
    const i = out.findIndex((x) => x.name === p.name);
    if (i >= 0) out.splice(i, 1, p);
    else out.push(p);
  }
  return out;
}

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

/** Display events, wake lock and background pause for a created player. */
export function attachPageBehaviour(player: Player, internals: PlayerInternals, host: VideoHost, formFactor: string): void {
  let lock: WakeLockSentinelLike | null = null;
  let requesting = false;
  const config = (): Record<string, unknown> => {
    try {
      const pb = player.config.get().playback;
      return isPlainObject(pb) ? pb : {};
    } catch {
      return {};
    }
  };
  const release = (): void => {
    const l = lock;
    lock = null;
    if (l) void l.release().catch(() => undefined);
  };
  host.bind({
    fullscreenchange: (fullscreen) => internals.emitPlatformEvent("fullscreenchange", { fullscreen }),
    pipchange: (pip) => internals.emitPlatformEvent("pipchange", { pip }),
    visibilitychange: (visible) => {
      internals.emitPlatformEvent("visibilitychange", { visible });
      if (!visible && formFactor === "mobile" && config().backgroundAudio !== true && (player.state === "playing" || player.state === "buffering")) {
        internals.logger.log("info", "platform", "page hidden: system pause (playback.backgroundAudio false)");
        internals.activeEngine()?.pause();
      }
    },
  });
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> } }) : undefined;
  player.on("statechange", (e) => {
    if (e.to === "playing") {
      if (lock || requesting || !nav?.wakeLock || config().keepScreenOn === false) return;
      requesting = true;
      nav.wakeLock
        .request("screen")
        .then((l) => {
          requesting = false;
          if (player.state === "playing") lock = l;
          else void l.release().catch(() => undefined);
        })
        .catch(() => {
          requesting = false;
        });
    } else if (e.to !== "buffering" && e.to !== "seeking") {
      release();
    }
  });
}

/**
 * Connects an overlay host to its player once the player exists: the overlays configuration, the compliance state
 * (§S7.15) and the unrenderable-surface reports; and the video host's pseudo-fullscreen decision.
 */
export function bindOverlayHost(overlayHost: DomOverlayHost, player: Player, internals: PlayerInternals, videoHost: VideoHost | null): void {
  const overlays = (): Record<string, unknown> => {
    try {
      const o = player.config.get().overlays;
      return isPlainObject(o) ? o : {};
    } catch {
      return {};
    }
  };
  overlayHost.bindPlayer({
    overlaysConfig: overlays,
    complianceActive: () => internals.complianceOverlays(),
    onSurface: (on, surface) => internals.setUnrenderableSurface(on, surface),
  });
  videoHost?.setPreventNativeFullscreen(() => {
    const mode = overlays().unrenderableSurface ?? "prevent";
    return (mode === "prevent" || mode === "receiver") && internals.complianceOverlays();
  });
}

/** §S2.1 OpenPlayer.create (flow F1). Rejects with an OpenPlayerError (7001, 7003, 7007 …). */
export async function create(opts: CreateOptions = {}): Promise<Player> {
  const host = new VideoHost(opts.container);
  // Without a container there is no view to draw in: overlays are scheduled (and proven) but not drawn.
  const container = host.containerElement;
  const overlayHost = container ? new DomOverlayHost({ container, video: host.video }) : null;
  const services = createWebServices({ display: host, ...(overlayHost ? { overlayHost } : {}) });
  let player: Player;
  try {
    player = await createPlayer({ ...opts, plugins: mergePlugins(opts.plugins) }, services, [], { resources: webResources(), packageVersion: VERSION, packageName: "@openplayer/web" });
  } catch (e) {
    overlayHost?.detach();
    host.release();
    throw e;
  }
  const internals = getPlayerInternals(player)!;
  if (overlayHost) bindOverlayHost(overlayHost, player, internals, host);
  attachPageBehaviour(player, internals, host, services.device.info().formFactor);
  return player;
}

const MINIMUM: Readonly<Record<string, number>> = { chrome: 109, edge: 109, opera: 95, "samsung-internet": 21, firefox: 115, safari: 15 };

/** §S2.1 OpenPlayer.isSupported: codecs, key systems (P2), HDR, engines, overlay scopes. */
export async function isSupported(): Promise<SupportReport> {
  const info = browserDeviceInfo();
  const caps = await createCapabilityProbe().probe();
  const engines = mergePlugins([]).flatMap((p) => [...(p.engines ?? [])]).map((f) => ({ id: f.id, capabilities: capabilityNames(f.capabilities) }));
  const reasons: string[] = [];
  if (!caps.mse && !caps.nativeHls) reasons.push("neither MediaSource/ManagedMediaSource nor native HLS is available");
  const min = info.browser ? MINIMUM[info.browser] : undefined;
  if (min !== undefined && info.browserVersion && Number(info.browserVersion) < min) reasons.push(`${info.browser} ${info.browserVersion} is below the minimum ${min} (WEB scope)`);
  if (engines.length === 0) reasons.push("no engine plugin is registered (register @openplayer/engine-shaka or @openplayer/engine-native)");
  return {
    supported: reasons.length === 0,
    platform: info.platform,
    family: info.family,
    formFactor: info.formFactor,
    browser: info.browser ?? null,
    engines,
    mse: caps.mse,
    managedMediaSource: caps.managedMediaSource,
    eme: caps.eme,
    nativeHls: caps.nativeHls,
    codecs: caps.codecs,
    keySystems: caps.keySystems,
    hdr: caps.hdr,
    overlayScopes: ["player", "app"],
    reasons,
  };
}

/** The §S2.1 namespace. */
export const OpenPlayer = {
  version: VERSION,
  specVersion: SPEC_VERSION,
  create,
  isSupported,
  registerPlugin,
} as const;
