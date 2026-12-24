/**
 * Web error mapping (§S13.2) with the bundled schemas/errors/platform-mappings.json sources `web-mediaerror` and
 * `web-mse-eme`. Engines on the web call EngineServices.mapError with these platform codes; these helpers build
 * the codes exactly as the sources' codeFormat says and map them outside a player (tests, isSupported).
 *
 *   mediaerror:<MediaError.code>                 e.g. mediaerror:3
 *   mse:<method>/<DOMException name>             e.g. mse:appendBuffer/QuotaExceededError
 *   eme:<method>/<DOMException name>             e.g. eme:generateRequest/NotSupportedError
 * A rejection that is not a DOMException uses its constructor name (TypeError).
 */
import { OpenPlayerError, type MapInput, type MapOutcome } from "@openplayer/core";
import { bundledResources } from "../resources.js";

export function mediaErrorCode(err: { code: number } | null | undefined): string {
  return `mediaerror:${err && typeof err.code === "number" ? err.code : 0}`;
}

export function exceptionName(e: unknown): string {
  if (e && typeof e === "object") {
    const n = (e as { name?: unknown }).name;
    if (typeof n === "string" && n.length > 0 && n !== "Error") return n;
    const c = (e as { constructor?: { name?: unknown } }).constructor?.name;
    if (typeof c === "string" && c.length > 0) return c;
  }
  return "Error";
}

export function mseCode(method: string, e: unknown): string {
  return `mse:${method}/${exceptionName(e)}`;
}

export function emeCode(method: string, e: unknown): string {
  return `eme:${method}/${exceptionName(e)}`;
}

/** Maps a web platform code with the bundled table (common rules first). */
export function mapWebError(input: MapInput, runtime?: { ts?: string }): MapOutcome {
  const r = bundledResources();
  return r.mappings.map(input, r.catalogue, { ts: runtime?.ts ?? new Date().toISOString(), sessionId: null, supportSuffix: null, position: null });
}

export { OpenPlayerError };
