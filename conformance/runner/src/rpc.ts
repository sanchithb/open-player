/**
 * Runner side of the harness transport (§S19.2): a WebSocket server at ws(s)://<host>:<port>/agent; each
 * agent connection is a JSON-RPC 2.0 peer to which the runner sends requests and from which it receives the
 * notifications event and call.settled.
 */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { WebSocketServer, WebSocket } from "ws";
import type { CommandServer } from "./commands.js";

export class RpcCallError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
  }
}

export class RpcTimeoutError extends Error {}
export class ConnectionClosedError extends Error {}

export interface Notification {
  method: string;
  params: Record<string, unknown>;
}

export class AgentConnection extends EventEmitter {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout; method: string }>();
  private isClosed = false;
  readonly remote: string;

  constructor(private readonly ws: WebSocket, remote: string) {
    super();
    this.remote = remote;
    ws.on("message", (data) => this.onMessage(data.toString()));
    ws.on("close", () => this.onClose());
    ws.on("error", () => this.onClose());
  }

  get closed(): boolean {
    return this.isClosed;
  }

  private onClose(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ConnectionClosedError(`agent connection closed during ${p.method}`));
    }
    this.pending.clear();
    this.emit("close");
  }

  private onMessage(text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      this.emit("protocol-error", `unparseable message: ${text.slice(0, 200)}`);
      return;
    }
    if (typeof msg.method === "string" && msg.id === undefined) {
      this.emit("notification", { method: msg.method, params: (msg.params ?? {}) as Record<string, unknown> } satisfies Notification);
      return;
    }
    if (typeof msg.id !== "number") {
      this.emit("protocol-error", `message without numeric id: ${text.slice(0, 200)}`);
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error && typeof msg.error === "object") {
      const e = msg.error as { code?: number; message?: string; data?: unknown };
      p.reject(new RpcCallError(typeof e.code === "number" ? e.code : -32603, e.message ?? "error", e.data));
    } else {
      p.resolve(msg.result);
    }
  }

  request<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30000): Promise<T> {
    if (this.isClosed) return Promise.reject(new ConnectionClosedError("agent connection is closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcTimeoutError(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, method });
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // already closed
    }
    this.onClose();
  }
}

export interface ServerOptions {
  port: number;
  host?: string;
  tlsCert?: string;
  tlsKey?: string;
  /** The per-vector command server (§S12.1) sharing this port: /cmd/… requests and WebSocket upgrades. */
  commands?: CommandServer | null;
}

export class RunnerServer {
  private http: HttpServer | null = null;
  private wss: WebSocketServer | null = null;
  private readonly waiting: Array<(c: AgentConnection) => void> = [];
  private readonly queue: AgentConnection[] = [];
  port = 0;
  secure = false;

  constructor(private readonly opts: ServerOptions) {}

  async start(): Promise<void> {
    this.secure = !!(this.opts.tlsCert && this.opts.tlsKey);
    const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
      if (this.opts.commands?.handleHttp(req, res)) return;
      res.writeHead(404);
      res.end();
    };
    this.http = this.secure ? createHttpsServer({ cert: readFileSync(this.opts.tlsCert!), key: readFileSync(this.opts.tlsKey!) }, onRequest) : createHttpServer(onRequest);
    this.wss = new WebSocketServer({ noServer: true });
    this.http.on("upgrade", (req, socket, head) => {
      const p = new URL(req.url ?? "/", "http://localhost").pathname;
      if (p === "/agent") this.wss!.handleUpgrade(req, socket, head, (ws) => this.wss!.emit("connection", ws, req));
      else if (!this.opts.commands?.handleUpgrade(req, socket, head)) socket.destroy();
    });
    this.wss.on("connection", (ws, req) => {
      const conn = new AgentConnection(ws, `${req.socket.remoteAddress ?? "?"}:${req.socket.remotePort ?? "?"}`);
      const w = this.waiting.shift();
      if (w) w(conn);
      else this.queue.push(conn);
    });
    await new Promise<void>((resolve, reject) => {
      this.http!.once("error", reject);
      this.http!.listen(this.opts.port, this.opts.host ?? "0.0.0.0", () => resolve());
    });
    const addr = this.http.address();
    this.port = typeof addr === "object" && addr ? addr.port : this.opts.port;
  }

  url(): string {
    return `${this.secure ? "wss" : "ws"}://localhost:${this.port}/agent`;
  }

  /** Resolves with the next agent connection (one that already arrived first). */
  waitForAgent(timeoutMs: number): Promise<AgentConnection> {
    for (;;) {
      const queued = this.queue.shift();
      if (!queued) break;
      if (!queued.closed) return Promise.resolve(queued);
    }
    return new Promise<AgentConnection>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.waiting.indexOf(done);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(new RpcTimeoutError(`no agent connected within ${timeoutMs} ms`));
      }, timeoutMs);
      const done = (c: AgentConnection): void => {
        clearTimeout(timer);
        resolve(c);
      };
      this.waiting.push(done);
    });
  }

  async stop(): Promise<void> {
    for (const c of this.wss?.clients ?? []) c.terminate();
    await new Promise<void>((r) => (this.wss ? this.wss.close(() => r()) : r()));
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
  }
}
