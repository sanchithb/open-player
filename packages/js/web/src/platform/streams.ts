/**
 * Command-channel streams for browsers (§S12.1): the WebSocket transport on the browser WebSocket (text frames only;
 * browsers cannot set request headers on WebSockets, so the token travels in the auth message) and the SSE transport
 * on a streaming fetch (so Last-Event-ID and Authorization can be sent, which EventSource cannot do on a fresh
 * connection), read chunk by chunk through a streaming TextDecoder.
 */
import type { HttpRequestInit, NetworkStreams, SocketLike, StreamResponse } from "@openplayer/core";

type WsCtor = new (url: string, protocols?: string | string[]) => WebSocket;

export interface WebStreamsOptions {
  fetchFn?: typeof fetch;
  WebSocketCtor?: WsCtor;
}

export function createWebStreams(o: WebStreamsOptions = {}): NetworkStreams {
  const fetchFn = o.fetchFn ?? (typeof fetch === "function" ? (...a: Parameters<typeof fetch>) => fetch(...a) : undefined);
  const Ws = o.WebSocketCtor ?? (typeof WebSocket === "function" ? WebSocket : undefined);
  const streams: { -readonly [K in keyof NetworkStreams]: NetworkStreams[K] } = { webSocketHeaders: false };
  if (Ws) {
    streams.webSocket = (url: string, protocols: string[]): SocketLike => {
      const ws = new Ws(url, protocols);
      const s: SocketLike = {
        send: (text) => ws.send(text),
        close: (code, reason) => {
          // Browsers accept only 1000 and 3000–4999 from scripts.
          const c = code === undefined || code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
          try {
            ws.close(c, reason);
          } catch {
            ws.close();
          }
        },
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      ws.onopen = () => s.onopen?.();
      ws.onmessage = (e: MessageEvent) => {
        if (typeof e.data === "string") s.onmessage?.(e.data);
      };
      ws.onerror = () => s.onerror?.("WebSocket error");
      ws.onclose = (e: CloseEvent) => s.onclose?.(e.code, e.reason);
      return s;
    };
  }
  if (fetchFn) {
    streams.stream = async (req: HttpRequestInit): Promise<StreamResponse> => {
      const ctrl = new AbortController();
      const res = await fetchFn(req.url, { method: req.method ?? "GET", headers: req.headers ?? {}, signal: ctrl.signal, cache: "no-store", credentials: req.withCredentials ? "include" : "same-origin" });
      const headers: Record<string, string> = {};
      res.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value;
      });
      const reader = res.body ? res.body.getReader() : null;
      const decoder = new TextDecoder();
      let done = false;
      return {
        status: res.status,
        headers,
        read: async () => {
          if (done || !reader) return null;
          for (;;) {
            const r = await reader.read();
            if (r.done) {
              done = true;
              const tail = decoder.decode();
              return tail.length ? tail : null;
            }
            const text = decoder.decode(r.value, { stream: true });
            if (text.length) return text;
          }
        },
        cancel: () => {
          done = true;
          ctrl.abort();
          reader?.cancel().catch(() => undefined);
        },
      };
    };
  }
  return streams;
}
