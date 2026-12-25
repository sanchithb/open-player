/**
 * Which failed requests Shaka retries (config.schema.json streaming.retry, §S13.3 1002): manifest, playlist and
 * segment requests (media, init and HLS key segments) are retried only for network errors, timeouts, 408, 429 and
 * 5xx; any other HTTP status fails at once (a manifest 404/410 is then 2009 SOURCE_NOT_FOUND, §S13.2 common rules).
 *
 * Shaka's NetworkingEngine retries every RECOVERABLE error, and its HTTP plugins report every bad status as
 * RECOVERABLE. Shaka loads manifests through a NetworkingEngine of its own per load (PreloadManager), so neither
 * the player's networking engine nor its `retry` event sees them; the policy therefore sits in the scheme plugin:
 * installRetryPolicy() registers, once per shaka namespace, a wrapper of the built-in HTTP plugin (Fetch where
 * supported, else XHR) for http and https at APPLICATION priority. The wrapper marks a BAD_HTTP_STATUS (1001) of a
 * governed request type whose status is not retryable as CRITICAL (same object: code, category and data are kept),
 * which stops the retries. CRITICAL is also what the NetworkingEngine makes of every error once the retries are
 * exhausted, so the rest of Shaka (StreamingEngine stream disabling, error events) and the adapter's mapping
 * (manifest 404/410 → 2009, other statuses → 1002) see the same error as before, after one request instead of
 * maxAttempts.
 *
 * Side effect: the registration is global to the shaka namespace, so other players of the page built on the same
 * namespace get the same policy. Requests of other types (license, server certificate, timing, …) are untouched:
 * the DRM path (§S6.4) has its own retry rules. The same plugin answers the requests an engine routed through the
 * license pipeline (drm.ts): licences, server certificates and HLS AES-128 keys.
 */
import { routeOf } from "./drm.js";
import { RequestTypeCodes, isShakaError } from "./error-map.js";
import type { ShakaNamespace } from "./shaka-types.js";

/** HTTP statuses that streaming.retry retries: 408, 429 and 5xx. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** Request types (shaka.net.NetworkingEngine.RequestType) whose retries streaming.retry governs. */
export const GOVERNED_REQUEST_TYPES: ReadonlySet<number> = new Set<number>([RequestTypeCodes.MANIFEST, RequestTypeCodes.SEGMENT, RequestTypeCodes.KEY, RequestTypeCodes.PLAYLIST]);

const BAD_HTTP_STATUS = 1001;
const RECOVERABLE = 1;
const CRITICAL = 2;

/**
 * Applies the policy to an error of a scheme plugin: a RECOVERABLE BAD_HTTP_STATUS of a governed request type with
 * a status that is not retried becomes CRITICAL (the same object, so data and stack are kept). Anything else is
 * returned unchanged.
 */
export function applyRetryPolicy(e: unknown, requestType: number): unknown {
  if (!isShakaError(e) || e.code !== BAD_HTTP_STATUS || e.severity !== RECOVERABLE) return e;
  const d = e.data ?? [];
  const status = d[1];
  const type = typeof d[4] === "number" ? d[4] : requestType;
  if (typeof status !== "number" || isRetryableStatus(status) || !GOVERNED_REQUEST_TYPES.has(type)) return e;
  (e as { severity: number }).severity = CRITICAL;
  return e;
}

/** The members of an IAbortableOperation the wrapper uses. */
export interface AbortableLike<T> {
  promise: Promise<T>;
  abort(): unknown;
}

/** shaka.extern.SchemePlugin, loosely typed. */
export type SchemePluginLike = (uri: string, request: unknown, requestType: number, progressUpdated: unknown, headersReceived: unknown, config: unknown) => AbortableLike<unknown>;

/**
 * Wraps a scheme plugin with the policy; `Op` is shaka.util.AbortableOperation. A request object the engine routed
 * through the license pipeline (drm.ts routeRequest: licences, server certificates, HLS AES-128 keys) is answered by
 * its route instead of the network: status 200 with the pipeline's body, or the route's rejection. An abort rejects
 * with `aborted()` (Shaka's OPERATION_ABORTED) when given.
 */
export function retryPolicyPlugin(inner: SchemePluginLike, Op: new (promise: Promise<unknown>, onAbort: () => unknown) => AbortableLike<unknown>, aborted?: () => unknown): SchemePluginLike {
  return (uri, request, requestType, progressUpdated, headersReceived, config) => {
    const route = routeOf(request);
    if (route) {
      const started = Date.now();
      const ctl: { abort?: (e: unknown) => void } = {};
      const abortP = new Promise<never>((_, rej) => {
        ctl.abort = rej;
      });
      const promise = Promise.race([
        route(uri, requestType).then((data) => ({ uri, originalUri: uri, data, headers: {}, status: 200, timeMs: Date.now() - started, fromCache: false, originalRequest: request })),
        abortP,
      ]);
      promise.catch(() => undefined);
      return new Op(promise, () => {
        ctl.abort?.(aborted ? aborted() : new Error("aborted"));
        return Promise.resolve();
      });
    }
    const op = inner(uri, request, requestType, progressUpdated, headersReceived, config);
    const promise = op.promise.catch((e: unknown) => {
      throw applyRetryPolicy(e, requestType);
    });
    return new Op(promise, () => op.abort());
  };
}

interface ShakaNetLike {
  net: {
    NetworkingEngine: { registerScheme(scheme: string, plugin: unknown, priority?: number, progressSupport?: boolean): void; PluginPriority: { APPLICATION: number } };
    HttpFetchPlugin?: { isSupported(): boolean; parse: SchemePluginLike };
    HttpXHRPlugin?: { parse: SchemePluginLike };
  };
  util: {
    AbortableOperation: new (promise: Promise<unknown>, onAbort: () => unknown) => AbortableLike<unknown>;
    Error?: (new (severity: number, category: number, code: number, ...data: unknown[]) => unknown) & { Severity?: Record<string, number>; Category?: Record<string, number>; Code?: Record<string, number> };
  };
}

const installed = new WeakSet<object>();

/** Registers the wrapped HTTP plugin for http and https once per shaka namespace (see the module notes). */
export function installRetryPolicy(shaka: ShakaNamespace): void {
  const ns = shaka as unknown as ShakaNetLike;
  if (installed.has(ns)) return;
  installed.add(ns);
  let fetchSupported = false;
  try {
    fetchSupported = !!ns.net.HttpFetchPlugin && ns.net.HttpFetchPlugin.isSupported();
  } catch {
    fetchSupported = false;
  }
  const inner = fetchSupported ? ns.net.HttpFetchPlugin!.parse : ns.net.HttpXHRPlugin?.parse;
  if (!inner) return;
  const E = ns.util.Error;
  const aborted = E ? () => new E(E.Severity?.CRITICAL ?? 2, E.Category?.PLAYER ?? 7, E.Code?.OPERATION_ABORTED ?? 7001) : undefined;
  const plugin = retryPolicyPlugin(inner, ns.util.AbortableOperation, aborted);
  const NE = ns.net.NetworkingEngine;
  for (const scheme of ["http", "https"]) NE.registerScheme(scheme, plugin, NE.PluginPriority.APPLICATION, true);
}
