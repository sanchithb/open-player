/**
 * Real network for the Node reference agent where vectors need it (§S12.1 command channel): WebSocket and streaming
 * GET (Server-Sent Events) as PlatformServices.streams, and the fallback of the mocked network service that sends
 * requests for the runner's command server (paths /cmd/… on a loopback host) to the real network. Everything else
 * stays mocked (net.mock).
 */
import { HttpError, type HttpRequestInit, type HttpResponseData, type NetworkStreams, type SocketLike, type StreamResponse } from "@openplayer/core";
import { WebSocket } from "ws";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** True for URLs of the runner's command server (cmd: endpoints resolve to loopback /cmd/… URLs). */
export function isCommandServerUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return LOOPBACK.has(u.hostname) && u.pathname.startsWith("/cmd/");
  } catch {
    return false;
  }
}

/** MockHttp fallback: real fetch for command-server URLs, null (network error) for the rest. */
export function commandServerFallback(req: HttpRequestInit): Promise<HttpResponseData> | null {
  if (!isCommandServerUrl(req.url)) return null;
  return (async () => {
    const ctl = new AbortController();
    const timer = req.timeoutMs ? setTimeout(() => ctl.abort(), req.timeoutMs) : null;
    try {
      const body = req.body === undefined || req.body === null ? undefined : typeof req.body === "string" ? req.body : Buffer.from(req.body);
      const res = await fetch(req.url, { method: req.method ?? "GET", headers: req.headers ?? {}, ...(body !== undefined ? { body } : {}), signal: ctl.signal });
      const bytes = new Uint8Array(await res.arrayBuffer());
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, url: res.url || req.url, headers, body: bytes, text: () => Buffer.from(bytes).toString("utf8") };
    } catch (e) {
      throw new HttpError(ctl.signal.aborted ? "timeout" : "network", e instanceof Error ? e.message : String(e));
    } finally {
      if (timer) clearTimeout(timer);
    }
  })();
}

class NodeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: ((code: number, reason: string) => void) | null = null;
  onerror: ((message: string) => void) | null = null;
  private readonly ws: WebSocket;
  constructor(url: string, protocols: string[], headers: Record<string, string>) {
    this.ws = new WebSocket(url, protocols, { headers });
    this.ws.on("open", () => this.onopen?.());
    this.ws.on("message", (d) => this.onmessage?.(d.toString()));
    this.ws.on("close", (code, reason) => this.onclose?.(code, reason.toString()));
    this.ws.on("error", (e) => this.onerror?.(e.message));
    // A refused upgrade (HTTP 503) ends in error then close.
  }
  send(text: string): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(text);
  }
  close(code?: number, reason?: string): void {
    try {
      if (this.ws.readyState === WebSocket.CONNECTING) this.ws.terminate();
      else this.ws.close(code, reason);
    } catch {
      this.ws.terminate();
    }
  }
}

/** PlatformServices.streams of the Node agent. */
export function nodeStreams(): NetworkStreams {
  return {
    webSocketHeaders: true,
    webSocket: (url, protocols, headers) => new NodeSocket(url, protocols, headers),
    stream: async (req): Promise<StreamResponse> => {
      const ctl = new AbortController();
      const res = await fetch(req.url, { method: req.method ?? "GET", headers: req.headers ?? {}, signal: ctl.signal });
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      const reader = res.body?.getReader() ?? null;
      const dec = new TextDecoder();
      return {
        status: res.status,
        headers,
        read: async () => {
          if (!reader) return null;
          try {
            const { value, done } = await reader.read();
            if (done) return null;
            return dec.decode(value, { stream: true });
          } catch {
            return null;
          }
        },
        cancel: () => ctl.abort(),
      };
    },
  };
}
