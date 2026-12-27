/**
 * Command-channel transports (§S12.1): WebSocket, Server-Sent Events and polling. They deliver envelopes to the
 * channel one at a time, in order, and persist each endpoint's delivery cursor after the envelopes it covers were
 * processed. mqtt is an optional plugin (not built in) and push needs the host (commands.onPush), so neither is
 * started here.
 *
 * Exact rules chosen here (proposed spec text in the WEB-3 report):
 *  - A transport is up when its WebSocket is open (the auth message sent), its SSE response is streaming, or its
 *    last poll succeeded (200 or 304); it is down from start until then and from any failure until it is up again.
 *  - WebSocket: subprotocol openplayer.cmd.v1; on open the client sends {type: auth, token?, deviceId, cursor} —
 *    token is the Bearer token of the transport's Authorization header where the platform cannot send headers
 *    (browsers), cursor the stored one or null; ping every 30 s, a missing pong 10 s later closes the connection;
 *    reconnect after min(60 s, 1 s · 2ⁿ) × U(0.8, 1.2), n = consecutive failures, at least retryAfterSec of a
 *    server error; error cursor-unknown deletes the stored cursor, auth-failed asks the token providers again once.
 *  - SSE: streaming GET with Accept: text/event-stream and Last-Event-ID = the stored cursor; each event's data is an
 *    envelope and its id the cursor; the end of the stream or an error reconnects with the same backoff.
 *  - Poll: GET with X-OpenPlayer-Cursor (stored cursor) and If-None-Match (last ETag); 200 → {commands, cursor},
 *    each envelope processed on its own, then the cursor stored; 304 → nothing; the next poll after
 *    intervalSec × U(0.9, 1.1); the first poll at once.
 *  - Jitter draws come from the channel's random source (the CSPRNG; with a test seed a second reference generator
 *    seeded with the same seed, so overlay draws are unaffected).
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import type { HttpService, NetworkStreams, SocketLike, StorageService } from "../platform/services.js";
import type { RandomSource } from "../random/reference-generator.js";
import { isPlainObject } from "../util/json.js";
import { loadCursor, saveCursor } from "./stores.js";

export type TransportType = "websocket" | "sse" | "poll" | "mqtt" | "push";

export interface TransportConfig {
  type: TransportType;
  url: string;
  headers: Record<string, string>;
  intervalSec: number;
}

export interface TransportHost {
  clock: Clock;
  rng: RandomSource;
  deviceId: string;
  http: HttpService;
  streams: NetworkStreams | null;
  storage: StorageService;
  log(level: "debug" | "info" | "warn", message: string, data?: Record<string, unknown>): void;
  /** Processes one received envelope (every step of §S12.2); resolves when done. */
  deliver(envelope: unknown, transport: TransportType): Promise<void>;
  /** The transport's request headers with macros expanded (refresh: token providers are asked again). */
  headers(t: TransportConfig, refresh: boolean): Promise<Record<string, string>>;
  stateChanged(): void;
  /** WebSocket ack confirmation (§S12.1 acked). */
  acked(batchId: string): void;
  /** A WebSocket connection is up (acks can travel over it). */
  connected(t: Transport): void;
}

const PING_MS = 30000;
const PONG_TIMEOUT_MS = 10000;

export function reconnectDelay(failures: number, rng: RandomSource): number {
  const base = Math.min(60000, 1000 * 2 ** Math.max(0, failures - 1));
  return Math.round(base * (0.8 + 0.4 * rng.rand()));
}

export abstract class Transport {
  state: "idle" | "down" | "up" = "idle";
  /** Monotonic time since when it is down (null while up or idle). */
  downSince: number | null = null;
  lastError: string | null = null;
  cursor: string | null = null;
  protected stopped = true;
  protected failures = 0;
  protected timer: TimerHandle | null = null;
  protected chain: Promise<void> = Promise.resolve();
  /** Started as a fallback (stopped again when the primary is back). */
  fallback = false;

  constructor(readonly cfg: TransportConfig, protected readonly host: TransportHost) {}

  get type(): TransportType {
    return this.cfg.type;
  }

  /** Storage key of this endpoint's cursor. */
  get endpoint(): string {
    return `${this.cfg.type}:${this.cfg.url}`;
  }

  get running(): boolean {
    return !this.stopped;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.failures = 0;
    this.markDown(null);
    void this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.host.clock.clearTimer(this.timer);
    this.timer = null;
    this.close();
    this.state = "idle";
    this.downSince = null;
    this.host.stateChanged();
  }

  protected markUp(): void {
    this.failures = 0;
    this.lastError = null;
    if (this.state !== "up") {
      this.state = "up";
      this.downSince = null;
      this.host.stateChanged();
    }
  }

  protected markDown(err: string | null): void {
    if (err) this.lastError = err;
    if (this.state !== "down") {
      this.state = "down";
      this.downSince = this.host.clock.now();
      this.host.stateChanged();
    }
  }

  protected retryLater(minMs = 0): void {
    if (this.stopped) return;
    this.failures++;
    const delay = Math.max(reconnectDelay(this.failures, this.host.rng), minMs);
    this.host.log("debug", `${this.type} ${this.cfg.url}: reconnect in ${delay} ms`);
    if (this.timer !== null) this.host.clock.clearTimer(this.timer);
    this.timer = this.host.clock.setTimer(() => {
      this.timer = null;
      if (!this.stopped) void this.open();
    }, delay);
  }

  /** Processes envelopes in order, then stores the cursor that covers them. */
  protected process(envelopes: unknown[], cursor: string | null): Promise<void> {
    this.chain = this.chain.then(async () => {
      for (const e of envelopes) {
        if (this.stopped) return;
        await this.host.deliver(e, this.type).catch((err: unknown) => this.host.log("warn", `command processing failed: ${err instanceof Error ? err.message : String(err)}`));
      }
      if (cursor !== null && !this.stopped) {
        this.cursor = cursor;
        await saveCursor(this.host.storage, this.endpoint, cursor);
      }
    });
    return this.chain;
  }

  protected abstract open(): Promise<void>;
  protected abstract close(): void;

  /** Sends an ack batch over this transport (WebSocket only); null when it cannot. */
  sendAcks(_batch: { batchId: string; acks: unknown[] }): boolean {
    return false;
  }

  describe(): Record<string, unknown> {
    return { type: this.type, url: this.cfg.url, state: this.state, fallback: this.fallback, cursor: this.cursor, lastError: this.lastError };
  }
}

export class WebSocketTransport extends Transport {
  private socket: SocketLike | null = null;
  private pingTimer: TimerHandle | null = null;
  private pongTimer: TimerHandle | null = null;
  private refreshedToken = false;
  private retryAfterMs = 0;

  protected async open(): Promise<void> {
    const streams = this.host.streams;
    if (!streams?.webSocket) {
      this.markDown("WebSocket is not available on this platform");
      return;
    }
    this.cursor = await loadCursor(this.host.storage, this.endpoint);
    if (this.stopped) return;
    let headers: Record<string, string>;
    try {
      headers = await this.host.headers(this.cfg, this.refreshedToken);
    } catch (e) {
      this.markDown(`headers: ${e instanceof Error ? e.message : String(e)}`);
      this.retryLater();
      return;
    }
    if (this.stopped) return;
    const auth = Object.entries(headers).find(([k]) => k.toLowerCase() === "authorization")?.[1];
    const bearer = auth ? /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? null : null;
    let sock: SocketLike;
    try {
      sock = streams.webSocket(this.cfg.url, ["openplayer.cmd.v1"], streams.webSocketHeaders ? headers : {});
    } catch (e) {
      this.markDown(e instanceof Error ? e.message : String(e));
      this.retryLater();
      return;
    }
    this.socket = sock;
    this.retryAfterMs = 0;
    sock.onopen = () => {
      if (this.socket !== sock) return;
      const msg: Record<string, unknown> = { type: "auth", deviceId: this.host.deviceId, cursor: this.cursor };
      if (bearer && !streams.webSocketHeaders) msg.token = bearer;
      sock.send(JSON.stringify(msg));
      this.markUp();
      this.clearPing();
      this.armPing();
      this.host.connected(this);
    };
    sock.onmessage = (text) => {
      if (this.socket === sock) this.onMessage(text);
    };
    sock.onerror = (m) => {
      if (this.socket === sock) this.lastError = m;
    };
    sock.onclose = (code, reason) => {
      if (this.socket !== sock) return;
      this.socket = null;
      this.clearPing();
      this.markDown(`closed ${code}${reason ? ` ${reason}` : ""}`);
      this.retryLater(this.retryAfterMs);
    };
  }

  private onMessage(text: string): void {
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      this.host.log("warn", "WebSocket message is not JSON; ignored");
      return;
    }
    if (!isPlainObject(m)) return;
    switch (m.type) {
      case "command":
        void this.process([m.envelope], typeof m.cursor === "string" ? m.cursor : null);
        return;
      case "acked":
        if (typeof m.batchId === "string") this.host.acked(m.batchId);
        return;
      case "pong":
        if (this.pongTimer !== null) this.host.clock.clearTimer(this.pongTimer);
        this.pongTimer = null;
        return;
      case "error": {
        const code = String(m.code);
        this.lastError = `server error ${code}`;
        this.host.log("warn", `command WebSocket error ${code}${typeof m.message === "string" ? `: ${m.message}` : ""}`);
        if (typeof m.retryAfterSec === "number") this.retryAfterMs = m.retryAfterSec * 1000;
        if (code === "cursor-unknown") {
          this.cursor = null;
          void saveCursor(this.host.storage, this.endpoint, null);
        }
        if (code === "auth-failed" && !this.refreshedToken) this.refreshedToken = true;
        return;
      }
      default:
        return;
    }
  }

  private armPing(): void {
    if (this.pingTimer !== null) this.host.clock.clearTimer(this.pingTimer);
    this.pingTimer = this.host.clock.setTimer(() => {
      this.pingTimer = null;
      const s = this.socket;
      if (!s) return;
      try {
        s.send(JSON.stringify({ type: "ping" }));
      } catch {
        // closed
      }
      if (this.pongTimer === null) this.pongTimer = this.host.clock.setTimer(() => {
        this.pongTimer = null;
        this.host.log("warn", "no pong within 10 s: the command WebSocket is down");
        if (this.socket === s) {
          this.socket = null;
          try {
            s.close(4000, "pong timeout");
          } catch {
            // ignore
          }
          this.markDown("pong timeout");
          this.retryLater();
        }
      }, PONG_TIMEOUT_MS);
      this.armPing();
    }, PING_MS);
  }

  private clearPing(): void {
    if (this.pingTimer !== null) this.host.clock.clearTimer(this.pingTimer);
    if (this.pongTimer !== null) this.host.clock.clearTimer(this.pongTimer);
    this.pingTimer = null;
    this.pongTimer = null;
  }

  protected close(): void {
    this.clearPing();
    const s = this.socket;
    this.socket = null;
    if (s) {
      try {
        s.close(1000, "closed by the client");
      } catch {
        // ignore
      }
    }
  }

  override sendAcks(batch: { batchId: string; acks: unknown[] }): boolean {
    if (!this.socket || this.state !== "up") return false;
    try {
      this.socket.send(JSON.stringify({ type: "ack", batchId: batch.batchId, acks: batch.acks }));
      return true;
    } catch {
      return false;
    }
  }
}

/** Parses text/event-stream (WHATWG HTML §9.2.6) incrementally. */
export class SseParser {
  private buf = "";
  private data: string[] = [];
  private id: string | null = null;
  private event = "message";

  push(chunk: string, onEvent: (e: { id: string | null; event: string; data: string }) => void): void {
    this.buf += chunk;
    for (;;) {
      const nl = this.buf.search(/\r\n|\r|\n/);
      if (nl < 0) break;
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + (this.buf.startsWith("\r\n", nl) ? 2 : 1));
      if (line === "") {
        if (this.data.length) onEvent({ id: this.id, event: this.event, data: this.data.join("\n") });
        this.data = [];
        this.event = "message";
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") this.data.push(value);
      else if (field === "id" && !value.includes("\0")) this.id = value;
      else if (field === "event") this.event = value;
    }
  }
}

export class SseTransport extends Transport {
  private cancel: (() => void) | null = null;

  protected async open(): Promise<void> {
    const streams = this.host.streams;
    if (!streams?.stream) {
      this.markDown("streaming HTTP is not available on this platform");
      return;
    }
    this.cursor = await loadCursor(this.host.storage, this.endpoint);
    if (this.stopped) return;
    let res;
    try {
      const headers: Record<string, string> = { ...(await this.host.headers(this.cfg, false)), Accept: "text/event-stream" };
      if (this.cursor !== null) headers["Last-Event-ID"] = this.cursor;
      res = await streams.stream({ url: this.cfg.url, method: "GET", headers, purpose: "command" });
    } catch (e) {
      this.markDown(e instanceof Error ? e.message : String(e));
      this.retryLater();
      return;
    }
    if (this.stopped) {
      res.cancel();
      return;
    }
    if (res.status !== 200) {
      res.cancel();
      this.markDown(`HTTP ${res.status}`);
      this.retryLater();
      return;
    }
    this.cancel = () => res.cancel();
    this.markUp();
    const parser = new SseParser();
    try {
      for (;;) {
        const chunk = await res.read();
        if (chunk === null || this.stopped) break;
        parser.push(chunk, (e) => {
          if (e.event !== "command" && e.event !== "message") return;
          let env: unknown;
          try {
            env = JSON.parse(e.data);
          } catch {
            env = e.data;
          }
          void this.process([env], e.id);
        });
      }
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    }
    this.cancel = null;
    if (this.stopped) return;
    this.markDown(this.lastError ?? "stream ended");
    this.retryLater();
  }

  protected close(): void {
    this.cancel?.();
    this.cancel = null;
  }
}

export class PollTransport extends Transport {
  private etag: string | null = null;

  protected async open(): Promise<void> {
    await this.poll();
  }

  private schedule(): void {
    if (this.stopped) return;
    const iv = Math.max(5, this.cfg.intervalSec) * 1000;
    const delay = Math.round(iv * (0.9 + 0.2 * this.host.rng.rand()));
    this.timer = this.host.clock.setTimer(() => {
      this.timer = null;
      void this.poll();
    }, delay);
  }

  /** Polls now (also used by push-triggered polls). */
  async poll(): Promise<void> {
    if (this.stopped) return;
    this.cursor = await loadCursor(this.host.storage, this.endpoint);
    let res;
    try {
      const headers = { ...(await this.host.headers(this.cfg, false)) };
      if (this.cursor !== null) headers["X-OpenPlayer-Cursor"] = this.cursor;
      if (this.etag !== null) headers["If-None-Match"] = this.etag;
      res = await this.host.http.fetch({ url: this.cfg.url, method: "GET", headers, purpose: "command", timeoutMs: 15000 });
    } catch (e) {
      this.markDown(e instanceof Error ? e.message : String(e));
      this.schedule();
      return;
    }
    if (this.stopped) return;
    if (res.status === 304) {
      this.markUp();
      this.schedule();
      return;
    }
    if (res.status < 200 || res.status > 299) {
      this.markDown(`HTTP ${res.status}`);
      this.schedule();
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(res.text());
    } catch {
      body = null;
    }
    if (!isPlainObject(body) || !Array.isArray(body.commands) || typeof body.cursor !== "string") {
      this.markDown("poll response is not {commands, cursor}");
      this.schedule();
      return;
    }
    this.markUp();
    if (typeof res.headers.etag === "string") this.etag = res.headers.etag;
    await this.process(body.commands, body.cursor);
    this.schedule();
  }

  protected close(): void {
    // nothing open between polls
  }
}

export function createTransport(cfg: TransportConfig, host: TransportHost): Transport | null {
  switch (cfg.type) {
    case "websocket":
      return new WebSocketTransport(cfg, host);
    case "sse":
      return new SseTransport(cfg, host);
    case "poll":
      return new PollTransport(cfg, host);
    default:
      return null;
  }
}
