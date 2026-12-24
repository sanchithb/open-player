/**
 * Real media for vectors (§S19.3): the local media server of tools/test-streams, `local:` URLs, fault prefixes and
 * the server's request log.
 *
 * - **`local:` URLs.** A string `local:/<path>` anywhere in a vector's source, config, configOverrides, host, call
 *   arguments or create overrides, and in the `url` of a `requests` expectation, is resolved against the media base
 *   URL (`--media-origin`, default http://127.0.0.1:8700) with resolveCatalogueUrl of
 *   tools/test-streams/lib/catalogue.mjs. `source: "stream:<id>"` gives such a URL for the catalogue's available
 *   streams.
 * - **Fault prefixes.** The path of a `local:` URL may start with the server's fault prefix
 *   (`local:/fault/status=404/streams/dash-clear-vod/manifest.mpd`); the server keeps the prefix for every URL the
 *   manifest references, so segments, keys and licences of that load see the same faults.
 * - **One URL space per vector.** Every resolved `local:` URL is placed under the fault prefix `/fault/id=<vector id>`
 *   (merged with any fault prefix of the base or the URL: the server reads one prefix), so a browser's HTTP or media
 *   cache can never serve one vector's media to another. An `id` alone applies no fault.
 * - **Request log.** Before each vector the runner clears the server's log and fault counters (`DELETE /_log`); the
 *   `requests` captures of the vector are the agent's own (`capture.requests`, requests through the player's network
 *   service) plus the server's log (`GET /_log`): every request the device sent to the media server, so engine
 *   requests (manifests, segments) that bypass the player's network service are observable too. A log entry that
 *   the agent captured as well (same method and URL) is counted once.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_MEDIA_ORIGIN = "http://127.0.0.1:8700";
export const LOCAL_PREFIX = "local:";

/** The two functions of tools/test-streams/lib/catalogue.mjs the runner uses. */
export interface CatalogueModule {
  isLocalUrl(url: unknown): boolean;
  resolveCatalogueUrl(url: string, base?: string): string;
}

/** Same rules as tools/test-streams/lib/catalogue.mjs; used when that file cannot be loaded (runner outside the repo). */
export const builtinCatalogue: CatalogueModule = {
  isLocalUrl: (url) => typeof url === "string" && url.startsWith(`${LOCAL_PREFIX}/`) && !url.startsWith(`${LOCAL_PREFIX}//`),
  resolveCatalogueUrl(url, base = DEFAULT_MEDIA_ORIGIN) {
    if (!builtinCatalogue.isLocalUrl(url)) return url;
    return base.replace(/\/+$/, "") + url.slice(LOCAL_PREFIX.length);
  },
};

/** Loads tools/test-streams/lib/catalogue.mjs from the repository (the reference implementation of `local:`). */
export async function loadCatalogueModule(repoRoot: string): Promise<{ module: CatalogueModule; problem?: string }> {
  const file = path.join(repoRoot, "tools", "test-streams", "lib", "catalogue.mjs");
  try {
    const m = (await import(pathToFileURL(file).href)) as Partial<CatalogueModule>;
    if (typeof m.resolveCatalogueUrl !== "function" || typeof m.isLocalUrl !== "function") throw new Error("resolveCatalogueUrl/isLocalUrl not exported");
    return { module: { isLocalUrl: m.isLocalUrl, resolveCatalogueUrl: m.resolveCatalogueUrl } };
  } catch (e) {
    return { module: builtinCatalogue, problem: `${path.relative(repoRoot, file)} could not be loaded (${(e as Error).message}); local: URLs use the runner's built-in copy of its rules` };
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Puts a resolved media URL in the URL space of one vector: the fault prefixes at the start of its path
 * (`/fault/<spec>`, from the base or from the `local:` path) are merged into one, led by `id=<label>`
 * (`http://h/fault/status=404/x` → `http://h/fault/id=<label>;status=404/x`). Other URLs are returned unchanged.
 */
export function scopeUrl(url: string, label: string): string {
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)(\/[^?#]*)?(.*)$/i.exec(url);
  if (!m) return url;
  let rest = m[2] ?? "/";
  const specs = [`id=${label}`];
  for (let f = /^\/fault\/([^/]+)(\/.*)$/.exec(rest); f; f = /^\/fault\/([^/]+)(\/.*)$/.exec(rest)) {
    specs.push(f[1]!);
    rest = f[2]!;
  }
  return `${m[1]}/fault/${specs.join(";")}${rest}${m[3] ?? ""}`;
}

/** A deep copy of `value` in which every `local:/…` string is resolved against `base` (and scoped to `label`). */
export function resolveLocalUrls<T>(value: T, base: string, cat: CatalogueModule = builtinCatalogue, label?: string): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (!cat.isLocalUrl(v)) return v;
      const u = cat.resolveCatalogueUrl(v, base);
      return label ? scopeUrl(u, label) : u;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

/** True when a `local:/…` string occurs anywhere in `value`. */
export function containsLocalUrl(value: unknown, cat: CatalogueModule = builtinCatalogue): boolean {
  if (typeof value === "string") return cat.isLocalUrl(value);
  if (Array.isArray(value)) return value.some((v) => containsLocalUrl(v, cat));
  if (isObj(value)) return Object.values(value).some((v) => containsLocalUrl(v, cat));
  return false;
}

// ---------------------------------------------------------------- request log

/** One entry of the media server's GET /_log (tools/test-streams/README.md "Routes"). */
export interface MediaLogEntry {
  method: string;
  /** Request target as sent (path and query, including any fault prefix). */
  url: string;
  headers: Record<string, string | string[] | undefined>;
  /** Epoch ms when the request arrived. */
  ts: number;
  /** 0 for a connection reset by a fault; absent while the response is still running. */
  status?: number;
  fault?: string;
  faultApplied?: boolean;
  body?: string;
  aborted?: boolean;
}

/** HarnessCapturedRequest (schemas/conformance/harness-protocol.schema.json) built from a log entry. */
export interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  bodyBase64: string | null;
  purpose: string;
  mono: number;
  status: number | null;
  [k: string]: unknown;
}

/** What a request to the media server was for, from its path (the reference streams' naming). */
export function purposeOf(target: string): string {
  let p = target.split("?")[0] ?? target;
  const fault = /^\/fault\/[^/]+(\/.*)$/.exec(p);
  if (fault) p = fault[1]!;
  const base = p.slice(p.lastIndexOf("/") + 1).toLowerCase();
  if (p.startsWith("/license/")) return "license";
  if (p.startsWith("/keys/")) return "key";
  if (/\.(mpd|m3u8)$/.test(base)) return "manifest";
  if (/^init[^/]*\.(mp4|m4s|cmfv|cmfa)$/.test(base)) return "init";
  if (/\.(m4s|ts|aac|cmfv|cmfa|cmft)$/.test(base)) return "segment";
  if (/\.(vtt|ttml|xml)$/.test(base)) return "segment";
  if (/\.(jpg|jpeg|png|webp|bif)$/.test(base)) return "thumbnail";
  if (/\.(mp4|m4v|m4a|webm|mp3)$/.test(base)) return "media";
  return "other";
}

const headerText = (h: MediaLogEntry["headers"]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) if (v !== undefined) out[k] = Array.isArray(v) ? v.join(", ") : String(v);
  return out;
};

/**
 * Log entries → captured requests: absolute URL (origin + target), headers as strings, UTF-8 body, purpose from the
 * path, mono = ms since `t0` (runner wall clock at the start of the vector), status (null while unfinished).
 */
export function requestsFromLog(entries: MediaLogEntry[], origin: string, t0: number): CapturedRequest[] {
  const o = origin.replace(/\/+$/, "");
  return entries.map((e) => {
    const body = typeof e.body === "string" ? e.body : null;
    const r: CapturedRequest = {
      method: String(e.method).toUpperCase(),
      url: /^[a-z][a-z0-9+.-]*:\/\//i.test(e.url) ? e.url : o + e.url,
      headers: headerText(e.headers),
      body,
      bodyBase64: body === null ? null : Buffer.from(body, "utf8").toString("base64"),
      purpose: purposeOf(e.url),
      mono: Math.max(0, e.ts - t0),
      status: typeof e.status === "number" ? e.status : null,
      via: "media-server",
    };
    if (typeof e.fault === "string") r.fault = e.fault;
    if (typeof e.faultApplied === "boolean") r.faultApplied = e.faultApplied;
    if (e.aborted === true) r.aborted = true;
    return r;
  });
}

/** The agent's captures plus the media log entries that the agent did not capture itself (same method and URL). */
export function mergeRequests(agent: Array<Record<string, unknown>>, media: CapturedRequest[]): Array<Record<string, unknown>> {
  const unmatched = agent.map((r) => `${String(r.method ?? "GET").toUpperCase()} ${String(r.url)}`);
  const extra: CapturedRequest[] = [];
  for (const m of media) {
    const k = unmatched.indexOf(`${m.method} ${m.url}`);
    if (k >= 0) unmatched[k] = "";
    else extra.push(m);
  }
  return [...agent, ...extra];
}

// ---------------------------------------------------------------- server access

export interface MediaServerHandle {
  /** Origin of the server (the base for local: URLs, without fault prefix). */
  readonly origin: string;
  /** True when this runner started the server (it stops it at the end). */
  readonly embedded: boolean;
  clearLog(): Promise<void>;
  getLog(): Promise<MediaLogEntry[]>;
  close(): Promise<void>;
}

/** A server that is already running (lab or a separate `task teststreams:serve`): talks to /_log over HTTP. */
export function remoteMediaServer(origin: string, fetchFn: typeof fetch = fetch, timeoutMs = 5000): MediaServerHandle {
  const o = origin.replace(/\/+$/, "");
  const call = async (method: string): Promise<Response> => {
    const res = await fetchFn(`${o}/_log`, { method, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`${method} ${o}/_log answered ${res.status}`);
    return res;
  };
  return {
    origin: o,
    embedded: false,
    clearLog: async () => {
      await call("DELETE");
    },
    getLog: async () => (await (await call("GET")).json()) as MediaLogEntry[],
    close: async () => undefined,
  };
}

/** Starts tools/test-streams/server.mjs in this process at the host and port of `origin` (port 0: any free port). */
export async function startEmbeddedMediaServer(repoRoot: string, origin: string, root?: string): Promise<MediaServerHandle> {
  const u = new URL(origin);
  if (u.protocol !== "http:") throw new Error(`--start-media-server serves http only (origin ${origin})`);
  const file = path.join(repoRoot, "tools", "test-streams", "server.mjs");
  const mod = (await import(pathToFileURL(file).href)) as {
    startServer(o: { port?: number; host?: string; root?: string }): Promise<{ origin: string; getLog(): MediaLogEntry[]; clearLog(): void; close(): Promise<void> }>;
  };
  const host = u.hostname.replace(/^\[|\]$/g, "") || "127.0.0.1";
  const port = u.port === "" ? 80 : Number(u.port);
  const srv = await mod.startServer({ host, port, ...(root ? { root } : {}) });
  return {
    origin: srv.origin,
    embedded: true,
    clearLog: async () => srv.clearLog(),
    getLog: async () => srv.getLog(),
    close: () => srv.close(),
  };
}

/**
 * The media side of one run: resolves local: URLs and captures the server's log per vector. `server` is null when
 * the media server is not reachable (vectors with local: URLs then fail in the agent, and the report says why).
 */
export class MediaContext {
  private t0 = Date.now();
  constructor(
    readonly base: string,
    readonly catalogue: CatalogueModule,
    readonly server: MediaServerHandle | null,
  ) {}

  /** Resolves the local: URLs of `value`; with `vectorId`, in that vector's own URL space (scopeUrl). */
  resolve<T>(value: T, vectorId?: string): T {
    return resolveLocalUrls(value, this.base, this.catalogue, vectorId);
  }

  /** Start of a vector: clears the server's log and fault counters. */
  async beginVector(): Promise<void> {
    this.t0 = Date.now();
    if (this.server) await this.server.clearLog();
  }

  /** The server's log since beginVector() as captured requests. */
  async requests(): Promise<CapturedRequest[]> {
    if (!this.server) return [];
    return requestsFromLog(await this.server.getLog(), this.server.origin, this.t0);
  }
}

/** Probes a running server: GET /_log answers a JSON array. */
export async function probeMediaServer(origin: string, fetchFn: typeof fetch = fetch, timeoutMs = 2000): Promise<string | null> {
  try {
    const res = await fetchFn(`${origin.replace(/\/+$/, "")}/_log`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return `GET /_log answered ${res.status}`;
    const body = (await res.json()) as unknown;
    return Array.isArray(body) ? null : "GET /_log did not answer a JSON array";
  } catch (e) {
    return (e as Error).message;
  }
}
