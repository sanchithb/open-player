/**
 * The agent's network service: every HTTP request the reference player makes goes through it. Requests are
 * answered from the net.mock route table (§S19.2) and recorded for capture.requests. A request no route
 * answers fails with a network error (status 0). Delays run on the harness clock, so they are virtual under
 * clock: virtual.
 */
import type { Clock } from "@openplayer/core";
import { isPlainObject } from "@openplayer/core";

export interface MockRoute {
  match: { method?: string; url?: string; urlPattern?: string };
  respond: { status?: number; headers?: Record<string, string>; body?: string; json?: unknown; bodyBase64?: string; delayMs?: number; networkError?: boolean };
  times?: number;
}

export interface HttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Uint8Array | string | null;
  purpose: string;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  text(): string;
}

export class NetworkError extends Error {}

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

export class MockHttp {
  private routes: Array<MockRoute & { used: number }> = [];
  readonly captured: CapturedRequest[] = [];

  private clockRef: Clock | null = null;

  /** The harness clock of the player being created or running (delays and capture times use it). */
  setClock(clock: Clock): void {
    this.clockRef = clock;
  }

  private clock(): Clock {
    if (!this.clockRef) throw new Error("network service used before a player clock exists");
    return this.clockRef;
  }

  addRoutes(routes: MockRoute[], replace = false): void {
    if (replace) this.routes = [];
    for (const r of routes) this.routes.push({ ...r, used: 0 });
  }

  reset(): void {
    this.routes = [];
    this.captured.length = 0;
  }

  private find(req: HttpRequest): (MockRoute & { used: number }) | undefined {
    return this.routes.find((r) => {
      if (r.times !== undefined && r.used >= r.times) return false;
      if (r.match.method && r.match.method !== req.method) return false;
      if (r.match.url !== undefined) return r.match.url === req.url;
      if (r.match.urlPattern !== undefined) {
        try {
          return new RegExp(r.match.urlPattern).test(req.url);
        } catch {
          return false;
        }
      }
      return false;
    });
  }

  private delay(ms: number): Promise<void> {
    if (!(ms > 0)) return Promise.resolve();
    return new Promise((resolve) => this.clock().setTimer(resolve, ms));
  }

  async fetch(req: HttpRequest): Promise<HttpResponse> {
    const bytes = req.body === undefined || req.body === null ? null : typeof req.body === "string" ? Buffer.from(req.body, "utf8") : Buffer.from(req.body);
    const text = bytes ? bytes.toString("utf8") : null;
    const validUtf8 = bytes ? Buffer.from(text!, "utf8").equals(bytes) : false;
    const record: CapturedRequest = {
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      body: bytes && validUtf8 ? text : null,
      bodyBase64: bytes ? bytes.toString("base64") : null,
      purpose: req.purpose,
      mono: this.clockRef ? this.clockRef.now() : 0,
      status: null,
    };
    this.captured.push(record);
    const route = this.find(req);
    if (!route) throw new NetworkError(`no mock route for ${req.method} ${req.url}`);
    route.used++;
    const r = route.respond;
    await this.delay(r.delayMs ?? 0);
    if (r.networkError) throw new NetworkError(`mocked network error for ${req.method} ${req.url}`);
    let body: Buffer = Buffer.alloc(0);
    const headers: Record<string, string> = { ...(r.headers ?? {}) };
    if (r.body !== undefined) body = Buffer.from(r.body, "utf8");
    else if (r.json !== undefined) {
      body = Buffer.from(JSON.stringify(r.json), "utf8");
      if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
    } else if (r.bodyBase64 !== undefined) body = Buffer.from(r.bodyBase64, "base64");
    record.status = r.status ?? 200;
    const out = new Uint8Array(body);
    return { status: record.status, headers, body: out, text: () => Buffer.from(out).toString("utf8") };
  }

  static parseRoutes(v: unknown): MockRoute[] {
    if (!Array.isArray(v)) throw new Error("routes must be an array");
    return v.map((r) => {
      if (!isPlainObject(r) || !isPlainObject(r.match) || !isPlainObject(r.respond)) throw new Error("route needs match and respond");
      return r as unknown as MockRoute;
    });
  }
}
