/**
 * HttpService on fetch with AbortController (timeouts and caller aborts). HTTP error statuses resolve; network
 * failures (including CORS and mixed-content blocks, which fetch cannot tell apart) reject with HttpError
 * "network", timeouts with "timeout", aborts with "aborted". Response header names are lower case.
 */
import { HttpError, type HttpRequestInit, type HttpResponseData, type HttpService } from "@openplayer/core";

const decoder = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;

export function createFetchHttp(fetchFn: typeof fetch = (...a) => fetch(...a)): HttpService {
  return {
    async fetch(req: HttpRequestInit): Promise<HttpResponseData> {
      const ctrl = new AbortController();
      let timedOut = false;
      const onAbort = (): void => ctrl.abort();
      if (req.signal) {
        if (req.signal.aborted) throw new HttpError("aborted", `aborted before sending: ${req.url}`);
        req.signal.addEventListener("abort", onAbort);
      }
      const timer = req.timeoutMs && req.timeoutMs > 0 ? setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, req.timeoutMs) : null;
      try {
        const init: RequestInit = { method: req.method ?? "GET", headers: req.headers ?? {}, signal: ctrl.signal, credentials: req.withCredentials ? "include" : "same-origin", redirect: "follow" };
        if (req.body !== undefined && req.body !== null) init.body = typeof req.body === "string" ? req.body : new Uint8Array(req.body);
        const res = await fetchFn(req.url, init);
        const body = new Uint8Array(await res.arrayBuffer());
        const headers: Record<string, string> = {};
        res.headers.forEach((value, name) => {
          headers[name.toLowerCase()] = value;
        });
        return { status: res.status, url: res.url || req.url, headers, body, text: () => (decoder ? decoder.decode(body) : String.fromCharCode(...body)) };
      } catch (e) {
        if (timedOut) throw new HttpError("timeout", `timeout after ${req.timeoutMs} ms: ${req.url}`);
        if (req.signal?.aborted || (e instanceof Error && e.name === "AbortError")) throw new HttpError("aborted", `aborted: ${req.url}`);
        throw new HttpError("network", `${e instanceof Error ? e.message : String(e)}: ${req.url}`);
      } finally {
        if (timer !== null) clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
