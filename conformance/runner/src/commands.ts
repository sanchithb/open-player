/**
 * The runner's command server (§S12.1, conformance/README.md "Command server"): one URL space per vector on the
 * runner's own HTTP port, so vectors push signed commands to the agent's command channel and observe its
 * acknowledgements end to end.
 *
 *   ws   GET  /cmd/<vector id>/ws          WebSocket, subprotocol openplayer.cmd.v1 (§S12.1 messages)
 *   sse  GET  /cmd/<vector id>/sse         text/event-stream, Last-Event-ID resumes after a cursor
 *   poll GET  /cmd/<vector id>/poll        {commands, cursor}; X-OpenPlayer-Cursor, ETag / If-None-Match → 304
 *        POST /cmd/<vector id>/acks        {acks: […]} (§S12.4); answers from the vector's commandServer.acks
 *        GET  /cmd/<vector id>/keyset.jws  the vector's keyset signed by the test root key (§S16.2)
 *
 * Vectors write these as cmd:ws, cmd:sse, cmd:poll, cmd:acks and cmd:keyset. Cursors are "c<n>", n counting the
 * vector's command steps; each transport delivers the commands pushed on it whose n is above the client's cursor.
 * The WebSocket server expects the auth message within 5 s (error auth-timeout), replays the commands after its
 * cursor, answers ping with pong and ack batches with acked (both configurable), and logs every client message;
 * HTTP requests are logged too, and the log joins the vector's request captures (via command-server, WebSocket
 * messages as method WS).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { TestKeys } from "./signing.js";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const CMD_PREFIX = "cmd:";
const ENDPOINTS: Record<string, string> = { ws: "ws", sse: "sse", poll: "poll", acks: "acks", keyset: "keyset.jws" };
const AUTH_TIMEOUT_MS = 5000;

export type CommandTransportType = "websocket" | "sse" | "poll";

export interface CommandLogEntry {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  bodyBase64: string | null;
  purpose: string;
  mono: number;
  status: number | null;
  via: "command-server";
  [k: string]: unknown;
}

export interface ServerAck {
  via: "http" | "websocket";
  batchId: string | null;
  [k: string]: unknown;
}

interface AckAnswer {
  status: number;
  retryAfterSec?: number;
  times?: number;
  used: number;
}

interface WsClient {
  ws: WebSocket;
  authed: boolean;
  timer: NodeJS.Timeout | null;
}

class VectorSpace {
  entries: Array<{ n: number; via: CommandTransportType; text: string; raw: boolean }> = [];
  refuse: Record<CommandTransportType, boolean> = { websocket: false, sse: false, poll: false };
  ackAnswers: AckAnswer[] = [];
  ackConfirm = true;
  pong = true;
  readonly ws = new Set<WsClient>();
  readonly sse = new Set<ServerResponse>();
  readonly log: CommandLogEntry[] = [];
  readonly acks: ServerAck[] = [];
  readonly t0 = Date.now();
  constructor(readonly id: string, readonly spec: Record<string, unknown>) {
    const r = isObj(spec.refuse) ? spec.refuse : {};
    for (const k of ["websocket", "sse", "poll"] as const) this.refuse[k] = r[k] === true;
    this.ackAnswers = (Array.isArray(spec.acks) ? spec.acks : []).filter(isObj).map((a) => ({ status: Number(a.status), ...(typeof a.retryAfterSec === "number" ? { retryAfterSec: a.retryAfterSec } : {}), ...(typeof a.times === "number" ? { times: a.times } : {}), used: 0 }));
    if (spec.ackConfirm === false) this.ackConfirm = false;
    if (spec.pong === false) this.pong = false;
  }
}

const headerText = (h: IncomingMessage["headers"]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (v !== undefined) out[k] = Array.isArray(v) ? v.join(", ") : String(v);
  return out;
};

const cursorN = (c: string | null | undefined): number | null => {
  if (c === null || c === undefined || c === "") return 0;
  const m = /^c([0-9]+)$/.exec(c);
  return m ? Number(m[1]) : null;
};

export class CommandServer {
  private readonly spaces = new Map<string, VectorSpace>();
  private readonly wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has("openplayer.cmd.v1") ? "openplayer.cmd.v1" : false) });
  private originBase = "http://127.0.0.1:7700";

  constructor(private readonly keys: TestKeys) {}

  setOrigin(origin: string): void {
    this.originBase = origin.replace(/\/+$/, "");
  }

  get origin(): string {
    return this.originBase;
  }

  /** URL of an endpoint of a vector's space. */
  url(vectorId: string, endpoint: string): string {
    const path = `/cmd/${encodeURIComponent(vectorId)}/${ENDPOINTS[endpoint] ?? endpoint.replace(/^\/+/, "")}`;
    return endpoint === "ws" ? this.originBase.replace(/^http/, "ws") + path : this.originBase + path;
  }

  /** A deep copy of `value` with every "cmd:<endpoint>" string resolved for this vector. */
  resolve<T>(value: T, vectorId: string): T {
    const walk = (v: unknown): unknown => {
      if (typeof v === "string") return v.startsWith(CMD_PREFIX) && /^cmd:[a-z][a-z0-9./-]*$/.test(v) ? this.url(vectorId, v.slice(CMD_PREFIX.length)) : v;
      if (Array.isArray(v)) return v.map(walk);
      if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    return walk(value) as T;
  }

  /** Starts a vector's space (closing any previous one with the same id). */
  beginVector(vectorId: string, spec: unknown): void {
    this.endVector(vectorId);
    this.spaces.set(vectorId, new VectorSpace(vectorId, isObj(spec) ? spec : {}));
  }

  endVector(vectorId: string): void {
    const s = this.spaces.get(vectorId);
    if (!s) return;
    for (const c of s.ws) {
      if (c.timer) clearTimeout(c.timer);
      c.ws.terminate();
    }
    for (const r of s.sse) r.destroy();
    this.spaces.delete(vectorId);
  }

  close(): void {
    for (const id of [...this.spaces.keys()]) this.endVector(id);
    this.wss.close();
  }

  private space(vectorId: string): VectorSpace {
    const s = this.spaces.get(vectorId);
    if (!s) throw new Error(`no command space for ${vectorId}`);
    return s;
  }

  acks(vectorId: string): ServerAck[] {
    return [...(this.spaces.get(vectorId)?.acks ?? [])];
  }

  log(vectorId: string): CommandLogEntry[] {
    return [...(this.spaces.get(vectorId)?.log ?? [])];
  }

  /** Queues a message for a transport and delivers it to the connected clients. Returns its cursor. */
  push(vectorId: string, via: CommandTransportType, text: string, raw = false): string {
    const s = this.space(vectorId);
    const n = s.entries.length + 1;
    s.entries.push({ n, via, text, raw });
    if (via === "websocket") for (const c of s.ws) if (c.authed) this.sendCommand(c.ws, n, text, raw);
    if (via === "sse") for (const r of s.sse) this.sendSse(r, n, text);
    return `c${n}`;
  }

  control(vectorId: string, ctrl: Record<string, unknown>): void {
    const s = this.space(vectorId);
    if (isObj(ctrl.refuse)) {
      for (const k of ["websocket", "sse", "poll"] as const) {
        if (typeof ctrl.refuse[k] !== "boolean") continue;
        s.refuse[k] = ctrl.refuse[k] as boolean;
        if (s.refuse[k] && k === "websocket") for (const c of [...s.ws]) c.ws.terminate();
        if (s.refuse[k] && k === "sse") for (const r of [...s.sse]) r.destroy();
      }
    }
    if (ctrl.disconnect === "websocket") for (const c of [...s.ws]) c.ws.terminate();
    if (ctrl.disconnect === "sse") for (const r of [...s.sse]) r.destroy();
    if (isObj(ctrl.error)) {
      const msg: Record<string, unknown> = { type: "error", code: ctrl.error.code, message: "test error" };
      if (typeof ctrl.error.retryAfterSec === "number") msg.retryAfterSec = ctrl.error.retryAfterSec;
      for (const c of [...s.ws]) {
        c.ws.send(JSON.stringify(msg));
        c.ws.close(1008, String(ctrl.error.code));
      }
    }
    if (Array.isArray(ctrl.acks)) s.ackAnswers = ctrl.acks.filter(isObj).map((a) => ({ status: Number(a.status), ...(typeof a.retryAfterSec === "number" ? { retryAfterSec: a.retryAfterSec } : {}), ...(typeof a.times === "number" ? { times: a.times } : {}), used: 0 }));
    if (typeof ctrl.ackConfirm === "boolean") s.ackConfirm = ctrl.ackConfirm;
    if (typeof ctrl.pong === "boolean") s.pong = ctrl.pong;
  }

  private sendCommand(ws: WebSocket, n: number, text: string, raw: boolean): void {
    if (raw) {
      ws.send(text);
      return;
    }
    ws.send(JSON.stringify({ type: "command", cursor: `c${n}`, envelope: JSON.parse(text) as unknown }));
  }

  private sendSse(res: ServerResponse, n: number, text: string): void {
    const data = text.split(/\r\n|\r|\n/).map((l) => `data: ${l}`).join("\n");
    res.write(`id: c${n}\nevent: command\n${data}\n\n`);
  }

  private record(s: VectorSpace, req: IncomingMessage, url: string, body: string | null, status: number | null, purpose: string): CommandLogEntry {
    const e: CommandLogEntry = {
      method: String(req.method ?? "GET").toUpperCase(),
      url,
      headers: headerText(req.headers),
      body,
      bodyBase64: body === null ? null : Buffer.from(body, "utf8").toString("base64"),
      purpose,
      mono: Date.now() - s.t0,
      status,
      via: "command-server",
    };
    s.log.push(e);
    return e;
  }

  private cors(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "ETag, Retry-After, Content-Type");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] ?? "*");
      res.setHeader("Access-Control-Max-Age", "600");
    }
  }

  /** Handles /cmd/… HTTP requests; returns false for other paths. */
  handleHttp(req: IncomingMessage, res: ServerResponse): boolean {
    const u = new URL(req.url ?? "/", "http://localhost");
    const m = /^\/cmd\/([^/]+)\/(sse|poll|acks|keyset\.jws)$/.exec(u.pathname);
    if (!m) return false;
    this.cors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return true;
    }
    const s = this.spaces.get(decodeURIComponent(m[1]!));
    const full = this.originBase + u.pathname + u.search;
    if (!s) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("no such vector\n");
      return true;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : null;
      const endpoint = m[2]!;
      try {
        if (endpoint === "keyset.jws") {
          const text = this.keys.keysetJws(isObj(s.spec.keyset) ? s.spec.keyset : undefined);
          this.record(s, req, full, body, 200, "keyset");
          res.writeHead(200, { "Content-Type": "application/jose" });
          res.end(text);
        } else if (endpoint === "acks") this.onAcks(s, req, res, full, body);
        else if (endpoint === "poll") this.onPoll(s, req, res, full, body);
        else this.onSse(s, req, res, full, body);
      } catch (e) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(`${(e as Error).message}\n`);
      }
    });
    return true;
  }

  private onAcks(s: VectorSpace, req: IncomingMessage, res: ServerResponse, url: string, body: string | null): void {
    let parsed: unknown = null;
    try {
      parsed = body ? JSON.parse(body) : null;
    } catch {
      parsed = null;
    }
    const answer = s.ackAnswers.find((a) => a.times === undefined || a.used < a.times) ?? s.ackAnswers[s.ackAnswers.length - 1];
    if (answer) answer.used++;
    const status = answer ? answer.status : 200;
    this.record(s, req, url, body, status, "ack");
    if (status >= 200 && status < 300 && isObj(parsed) && Array.isArray(parsed.acks)) {
      for (const a of parsed.acks) if (isObj(a)) s.acks.push({ ...a, via: "http", batchId: null });
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (answer?.retryAfterSec !== undefined) headers["Retry-After"] = String(answer.retryAfterSec);
    res.writeHead(status, headers);
    res.end(status >= 200 && status < 300 ? "{}" : JSON.stringify({ error: "test" }));
  }

  private onPoll(s: VectorSpace, req: IncomingMessage, res: ServerResponse, url: string, body: string | null): void {
    if (s.refuse.poll) {
      this.record(s, req, url, body, 503, "command");
      res.writeHead(503);
      res.end();
      return;
    }
    const after = cursorN(typeof req.headers["x-openplayer-cursor"] === "string" ? req.headers["x-openplayer-cursor"] : null) ?? 0;
    const mine = s.entries.filter((e) => e.via === "poll");
    const fresh = mine.filter((e) => e.n > after);
    const last = mine.length ? mine[mine.length - 1]!.n : 0;
    const etag = `"c${Math.max(last, after)}"`;
    if (fresh.length === 0 && req.headers["if-none-match"] === etag) {
      this.record(s, req, url, body, 304, "command");
      res.writeHead(304, { ETag: etag });
      res.end();
      return;
    }
    const commands = fresh.map((e) => {
      try {
        return JSON.parse(e.text) as unknown;
      } catch {
        return e.text;
      }
    });
    const cursor = `c${fresh.length ? fresh[fresh.length - 1]!.n : Math.max(after, 0)}`;
    this.record(s, req, url, body, 200, "command");
    res.writeHead(200, { "Content-Type": "application/json", ETag: etag });
    res.end(JSON.stringify({ commands, cursor }));
  }

  private onSse(s: VectorSpace, req: IncomingMessage, res: ServerResponse, url: string, body: string | null): void {
    if (s.refuse.sse) {
      this.record(s, req, url, body, 503, "command");
      res.writeHead(503);
      res.end();
      return;
    }
    const last = typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : null;
    const after = cursorN(last) ?? 0;
    this.record(s, req, url, body, 200, "command");
    res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
    res.write(": open\n\n");
    for (const e of s.entries) if (e.via === "sse" && e.n > after) this.sendSse(res, e.n, e.text);
    s.sse.add(res);
    res.on("close", () => s.sse.delete(res));
  }

  /** Handles WebSocket upgrades of /cmd/<id>/ws; returns false for other paths. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const u = new URL(req.url ?? "/", "http://localhost");
    const m = /^\/cmd\/([^/]+)\/ws$/.exec(u.pathname);
    if (!m) return false;
    const s = this.spaces.get(decodeURIComponent(m[1]!));
    const url = this.url(decodeURIComponent(m[1]!), "ws");
    if (!s || s.refuse.websocket) {
      if (s) this.record(s, req, url, null, 503, "command");
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return true;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.record(s, req, url, null, 101, "command");
      const c: WsClient = { ws, authed: false, timer: null };
      s.ws.add(c);
      c.timer = setTimeout(() => {
        if (c.authed) return;
        ws.send(JSON.stringify({ type: "error", code: "auth-timeout", message: "no auth message within 5 s" }));
        ws.close(1008, "auth-timeout");
      }, AUTH_TIMEOUT_MS);
      ws.on("message", (data) => this.onWsMessage(s, c, url, data.toString()));
      ws.on("close", () => {
        if (c.timer) clearTimeout(c.timer);
        s.ws.delete(c);
      });
      ws.on("error", () => undefined);
    });
    return true;
  }

  private onWsMessage(s: VectorSpace, c: WsClient, url: string, text: string): void {
    s.log.push({ method: "WS", url, headers: {}, body: text, bodyBase64: Buffer.from(text, "utf8").toString("base64"), purpose: "command", mono: Date.now() - s.t0, status: null, via: "command-server" });
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      c.ws.send(JSON.stringify({ type: "error", code: "message-invalid" }));
      return;
    }
    if (!isObj(m)) return;
    if (m.type === "auth") {
      if (c.timer) clearTimeout(c.timer);
      const after = cursorN(typeof m.cursor === "string" ? m.cursor : null);
      if (after === null) {
        c.ws.send(JSON.stringify({ type: "error", code: "cursor-unknown", message: `unknown cursor ${String(m.cursor)}` }));
        c.ws.close(1008, "cursor-unknown");
        return;
      }
      c.authed = true;
      for (const e of s.entries) if (e.via === "websocket" && e.n > after) this.sendCommand(c.ws, e.n, e.text, e.raw);
      return;
    }
    if (m.type === "ping") {
      if (s.pong) c.ws.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (m.type === "ack" && Array.isArray(m.acks)) {
      for (const a of m.acks) if (isObj(a)) s.acks.push({ ...a, via: "websocket", batchId: typeof m.batchId === "string" ? m.batchId : null });
      if (s.ackConfirm && typeof m.batchId === "string") c.ws.send(JSON.stringify({ type: "acked", batchId: m.batchId }));
    }
  }
}
