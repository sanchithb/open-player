/**
 * Harness helpers shared by the conformance agents (§S19.2): token providers from `harness.tokenProviders`,
 * a settable display for `view.resize`, and the reference agents' device facts.
 */
import type { Clock } from "../clock/virtual-clock.js";
import type { TokenProvider } from "../config/macros.js";
import type { DisplayService, DrmPlatform, OverlayHostScope } from "../platform/services.js";
import type { Plugin } from "../player/api.js";
import { base64Decode } from "../util/encoding.js";

/** harness.tokenProviders: `{name: {value | error, delayMs}}` → providers that answer on the player clock. */
export function harnessTokenProviders(defs: Readonly<Record<string, { value?: string; error?: string; delayMs?: number }>> | undefined, clock: () => Clock): Record<string, TokenProvider> {
  const out: Record<string, TokenProvider> = {};
  for (const [name, def] of Object.entries(defs ?? {})) {
    out[name] = () =>
      new Promise<string>((resolve, reject) => {
        const done = (): void => (def.error !== undefined ? reject(new Error(def.error)) : resolve(def.value ?? ""));
        if (def.delayMs && def.delayMs > 0) clock().setTimer(done, def.delayMs);
        else done();
      });
  }
  return out;
}

/** A DisplayService whose size the harness sets (`view.resize`); it has no media view (scripted engine). */
export class HarnessDisplay implements DisplayService {
  private size: { width: number; height: number };
  private readonly listeners = new Set<(s: { width: number; height: number }) => void>();
  constructor(
    width = 1920,
    height = 1080,
    readonly overlayScopes: readonly OverlayHostScope[] = ["player", "app"],
    private readonly view: unknown = null,
  ) {
    this.size = { width, height };
  }
  mediaView(): unknown {
    return this.view;
  }
  viewSize(): { width: number; height: number } {
    return { ...this.size };
  }
  onViewResize(cb: (s: { width: number; height: number }) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
  /** view.resize: sets the size and notifies the player (which emits `resize` and relayouts overlays). */
  resize(width: number, height: number): void {
    this.size = { width, height };
    for (const cb of [...this.listeners]) cb({ width, height });
  }
}

/**
 * Test plugin `test-drm-filters` (harness capability testPlugins, see the capability matrices): agents register it
 * in every player so vectors can observe license-pipeline filters (§S6.4 step 4) through configuration:
 *   plugins: [{ "id": "f", "name": "test-drm-filters", "options": {
 *     "types": ["license"],                 // DRM request types the filters apply to (license, certificate, key); default all
 *     "requestHeaders": { "X-Test": "1" },  // request filter: headers set on each request
 *     "responseBodyBase64": "…",            // response filter: the body replaced (status set to 200)
 *     "responseHeaders": { "X-Seen": "1" }  // response filter: headers set on each response
 *   } }]
 * Without options the plugin installs no filter.
 */
export const TEST_DRM_FILTERS_PLUGIN = "test-drm-filters";

export function testDrmFiltersPlugin(): Plugin {
  return {
    name: TEST_DRM_FILTERS_PLUGIN,
    version: "1.0.0",
    setup: (ctx) => {
      const o = ctx.options as Record<string, unknown>;
      const types = Array.isArray(o.types) ? o.types.filter((t): t is string => typeof t === "string") : ["license", "certificate", "key"];
      const strMap = (v: unknown): Record<string, string> => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === "string")) as Record<string, string> : {});
      const reqHeaders = strMap(o.requestHeaders);
      const respHeaders = strMap(o.responseHeaders);
      const body = typeof o.responseBodyBase64 === "string" ? base64Decode(o.responseBodyBase64) : null;
      if (Object.keys(reqHeaders).length) {
        ctx.drm.addRequestFilter((r) => (types.includes(r.type) ? { ...r, headers: { ...r.headers, ...reqHeaders } } : r));
      }
      if (body || Object.keys(respHeaders).length) {
        ctx.drm.addResponseFilter((r) => (types.includes(r.type) ? { ...r, ...(body ? { body, status: 200 } : {}), headers: { ...r.headers, ...respHeaders } } : r));
      }
    },
  };
}

/**
 * Test plugin `test-command-handlers` (harness capability testPlugins): registers vendor command handlers (§S12.3
 * x-<vendor>.<name>, CommandApi.registerHandler) so vectors can observe dispatch of vendor types:
 *   plugins: [{ "id": "h", "name": "test-command-handlers", "options": {
 *     "echo": ["x-test.echo"],   // handler resolves {echo: <payload>} (sent as the executed ack's details)
 *     "fail": ["x-test.fail"]    // handler throws (ack failed, reason handler-failed, 6106)
 *   } }]
 */
export const TEST_COMMAND_HANDLERS_PLUGIN = "test-command-handlers";

export function testCommandHandlersPlugin(): Plugin {
  return {
    name: TEST_COMMAND_HANDLERS_PLUGIN,
    version: "1.0.0",
    setup: (ctx) => {
      const o = ctx.options as Record<string, unknown>;
      const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : []);
      for (const t of list(o.echo)) ctx.player.commands.registerHandler(t, (cmd) => ({ echo: (cmd as Record<string, unknown>).payload ?? null }));
      for (const t of list(o.fail)) {
        ctx.player.commands.registerHandler(t, () => {
          throw new Error(`test handler for ${t} failed on purpose`);
        });
      }
    },
  };
}

/**
 * A DrmPlatform for runs without a CDM (the scripted engine): every probe succeeds, HDCP cannot be queried.
 * Reference agents without EME use no platform at all, which the DrmManager treats the same way.
 */
export class ScriptedDrmPlatform implements DrmPlatform {
  readonly id = "scripted";
  async probe(): Promise<{ supported: boolean }> {
    return { supported: true };
  }
}
