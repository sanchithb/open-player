/**
 * Mocked network service (§S19.2 `net.mock`, `capture.requests`): an HttpService answering from a route table
 * and recording every request. Shared by the conformance agents.
 *
 * Rules (conformance/README.md "Network mock"): routes `{match: {method?, url | urlPattern}, respond: {status,
 * headers, body | json | bodyBase64, delayMs, networkError}, times?}` are tried in order; the first route that
 * matches and has uses left answers; a request no route answers fails with a network error (status null in the
 * capture). Delays run on the player clock, so they are virtual under `clock: virtual`.
 */
import type { Clock } from "../clock/virtual-clock.js";
import { TextDecoderLite } from "../config/jws.js";
import { HttpError, type HttpRequestInit, type HttpResponseData, type HttpService } from "../platform/services.js";
import { base64, base64Decode, utf8Encode } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";

export interface MockRoute {
  match: { method?: string; url?: string; urlPattern?: string };
  respond: { status?: number; headers?: Record<string, string>; body?: string; json?: unknown; bodyBase64?: string; delayMs?: number; networkError?: boolean };
  times?: number;
}

export interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** UTF-8 body, or null when absent or not valid UTF-8. */
  body: string | null;
  bodyBase64: string | null;
  purpose: string;
  /** Player clock when the request was sent. */
  mono: number;
  /** HTTP status, or null for a network error. */
  status: number | null;
}

const decoder = new TextDecoderLite();

export class MockHttp implements HttpService {
  private routes: Array<MockRoute & { used: number }> = [];
  readonly captured: CapturedRequest[] = [];
  private clockRef: Clock | null = null;
  /**
   * Answers requests no route matches (the agents pass the runner's command server, §S12.1, and the media server
   * through to the real network); null: a network error as before.
   */
  fallback: ((req: HttpRequestInit) => Promise<HttpResponseData> | null) | null = null;

  /** The clock of the player being created or running (delays and capture times use it). */
  setClock(clock: Clock): void {
    this.clockRef = clock;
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
    const clock = this.clockRef;
    if (!clock) throw new Error("network service used before a player clock exists");
    return new Promise((resolve) => clock.setTimer(resolve, ms));
  }

  async fetch(req: HttpRequestInit): Promise<HttpResponseData> {
    const method = req.method ?? "GET";
    const bytes = req.body === undefined || req.body === null ? null : typeof req.body === "string" ? utf8Encode(req.body) : req.body;
    let text: string | null = null;
    if (bytes) {
      const t = decoder.decode(bytes);
      const round = utf8Encode(t);
      text = round.length === bytes.length && round.every((b, i) => b === bytes[i]) ? t : null;
    }
    const record: CapturedRequest = {
      method,
      url: req.url,
      headers: { ...(req.headers ?? {}) },
      body: text,
      bodyBase64: bytes ? base64(bytes) : null,
      purpose: req.purpose ?? "other",
      mono: this.clockRef ? this.clockRef.now() : 0,
      status: null,
    };
    this.captured.push(record);
    const route = this.find(method, req.url);
    if (!route) {
      const real = this.fallback?.(req) ?? null;
      if (!real) throw new HttpError("network", `no mock route for ${method} ${req.url}`);
      const res = await real;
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
    if (r.body !== undefined) body = utf8Encode(r.body);
    else if (r.json !== undefined) {
      body = utf8Encode(JSON.stringify(r.json));
      if (!("content-type" in headers)) headers["content-type"] = "application/json";
    } else if (r.bodyBase64 !== undefined) body = base64Decode(r.bodyBase64);
    record.status = r.status ?? 200;
    const out = body;
    return { status: record.status, url: req.url, headers, body: out, text: () => decoder.decode(out) };
  }

  static parseRoutes(v: unknown): MockRoute[] {
    if (!Array.isArray(v)) throw new Error("routes must be an array");
    return v.map((r) => {
      if (!isPlainObject(r) || !isPlainObject(r.match) || !isPlainObject(r.respond)) throw new Error("route needs match and respond");
      return r as unknown as MockRoute;
    });
  }
}
