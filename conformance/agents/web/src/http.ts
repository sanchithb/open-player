/**
 * The agent's network service (PlatformServices.http of every player it creates): `net.mock` routes, the real
 * network for the media server, and `capture.requests`.
 *
 * Rules (conformance/README.md "Network mock", plus one for real media):
 *  1. Routes `{match: {method?, url | urlPattern}, respond: {status, headers, body | json | bodyBase64, delayMs,
 *     networkError}, times?}` are tried in registration order; the first route that matches and has uses left
 *     answers. Delays run on the player clock (virtual under `clock: virtual`).
 *  2. A request no route answers goes to the real network when its origin is a pass-through origin (the media
 *     server given to the page with `?media=`), so licence and key requests of real-media vectors reach the local
 *     media server, or when it is a request for the runner's command server (a /cmd/… path on a loopback host,
 *     §S12.1, as in the Node reference agent); any other unanswered request fails with a network error, exactly as
 *     in the Node reference agent (a vector never reaches the internet).
 *  3. Every request is captured (method, URL, headers, UTF-8 body or null, base64 body, purpose, player-clock time,
 *     status — null for a network error).
 *
 * Engine requests (Shaka's networking engine, the media element) do not use this service; the runner sees them in
 * the media server's log.
 */
import { HttpError, type Clock, type HttpRequestInit, type HttpResponseData, type HttpService } from "@openplayer/core";
import { createFetchHttp } from "@openplayer/web";

export interface MockRoute {
  match: { method?: string; url?: string; urlPattern?: string };
  respond: { status?: number; headers?: Record<string, string>; body?: string; json?: unknown; bodyBase64?: string; delayMs?: number; networkError?: boolean };
  times?: number;
}

export interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  bodyBase64: string | null;
  purpose: string;
  mono: number;
  status: number | null;
}

const utf8 = new TextEncoder();
const strictDecoder = new TextDecoder("utf-8", { fatal: true });
const looseDecoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** True for URLs of the runner's command server (cmd: endpoints resolve to loopback /cmd/… URLs). */
export function isCommandServerUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return LOOPBACK.has(u.hostname) && u.pathname.startsWith("/cmd/");
  } catch {
    return false;
  }
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function parseRoutes(v: unknown): MockRoute[] {
  if (!Array.isArray(v)) throw new Error("routes must be an array");
  return v.map((r) => {
    const ok = r && typeof r === "object" && !Array.isArray(r) && (r as MockRoute).match && typeof (r as MockRoute).match === "object" && (r as MockRoute).respond && typeof (r as MockRoute).respond === "object";
    if (!ok) throw new Error("route needs match and respond");
    return r as MockRoute;
  });
}

export class AgentHttp implements HttpService {
  private routes: Array<MockRoute & { used: number }> = [];
  readonly captured: CapturedRequest[] = [];
  private clock: Clock | null = null;
  private readonly passthrough: Set<string>;

  constructor(passthroughOrigins: readonly string[], private readonly real: HttpService = createFetchHttp()) {
    this.passthrough = new Set(passthroughOrigins.map((o) => originOf(o)).filter((o): o is string => o !== null));
  }

  /** Called by createHarnessPlayer: delays and capture times use the player's clock. */
  setClock(clock: Clock): void {
    this.clock = clock;
  }

  addRoutes(routes: MockRoute[], replace = false): void {
    if (replace) this.routes = [];
    for (const r of routes) this.routes.push({ ...r, used: 0 });
  }

  reset(): void {
    this.routes = [];
    this.captured.length = 0;
  }

  private find(method: string, url: string): (MockRoute & { used: number }) | undefined {
    return this.routes.find((r) => {
      if (r.times !== undefined && r.used >= r.times) return false;
      if (r.match.method && r.match.method !== method) return false;
      if (r.match.url !== undefined) return r.match.url === url;
      if (r.match.urlPattern !== undefined) {
        try {
          return new RegExp(r.match.urlPattern).test(url);
        } catch {
          return false;
        }
      }
      return false;
    });
  }

  private delay(ms: number): Promise<void> {
    if (!(ms > 0)) return Promise.resolve();
    const clock = this.clock;
    if (!clock) return new Promise((r) => setTimeout(r, ms));
    return new Promise((resolve) => clock.setTimer(resolve, ms));
  }

  async fetch(req: HttpRequestInit): Promise<HttpResponseData> {
    const method = req.method ?? "GET";
    const bytes = req.body === undefined || req.body === null ? null : typeof req.body === "string" ? utf8.encode(req.body) : req.body;
    let text: string | null = null;
    if (bytes) {
      try {
        text = strictDecoder.decode(bytes);
      } catch {
        text = null;
      }
    }
    const record: CapturedRequest = {
      method,
      url: req.url,
      headers: { ...(req.headers ?? {}) },
      body: text,
      bodyBase64: bytes ? toBase64(bytes) : null,
      purpose: req.purpose ?? "other",
      mono: this.clock ? this.clock.now() : 0,
      status: null,
    };
    this.captured.push(record);
    const route = this.find(method, req.url);
    if (!route) {
      const o = originOf(req.url);
      if ((o === null || !this.passthrough.has(o)) && !isCommandServerUrl(req.url)) throw new HttpError("network", `no mock route for ${method} ${req.url}`);
      const res = await this.real.fetch(req);
      record.status = res.status;
      return res;
    }
    route.used++;
    const r = route.respond;
    await this.delay(r.delayMs ?? 0);
    if (req.signal?.aborted) throw new HttpError("aborted", `aborted: ${method} ${req.url}`);
    if (r.networkError) throw new HttpError("network", `mocked network error for ${method} ${req.url}`);
    let body: Uint8Array = new Uint8Array();
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.headers ?? {})) headers[k.toLowerCase()] = v;
    if (r.body !== undefined) body = utf8.encode(r.body);
    else if (r.json !== undefined) {
      body = utf8.encode(JSON.stringify(r.json));
      if (!("content-type" in headers)) headers["content-type"] = "application/json";
    } else if (r.bodyBase64 !== undefined) body = fromBase64(r.bodyBase64);
    record.status = r.status ?? 200;
    const out = body;
    return { status: record.status, url: req.url, headers, body: out, text: () => looseDecoder.decode(out) };
  }
}
