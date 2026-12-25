/**
 * Transport of the license pipeline (§S6.4 steps 4 and 5): builds each attempt from templates (fresh tokens), runs
 * the request filters, sends with a timeout, runs the response filters, and retries:
 *
 *  - network errors, timeouts, 408, 429 and 5xx: up to drm.retry.maxAttempts attempts per URL (the first included),
 *    waiting Retry-After (≤ 30 s) when the response has one, else baseDelayMs·2ⁿ × U(0.8, 1.2) (n = retries already
 *    made on this URL, jitter from the CSPRNG);
 *  - 401 and 403: the token providers are called again with `refresh: true` and the request is retried once (once
 *    per message; that retry is not counted against maxAttempts);
 *  - when the attempts of a URL are exhausted on a retryable failure, the next drm.failoverLicenseUrls entry gets
 *    its own maxAttempts; when none is left, the pipeline fails;
 *  - any other status (other 4xx, 1xx, 3xx) fails at once, without failover.
 *
 * Request filters run last before sending (plugins in registration order, then drm.setRequestFilter); response
 * filters run first after receiving (drm.setResponseFilter, then plugins), on every response whatever its status.
 * Events (license requests only): `drm:licenserequest {keySystem, messageType, attempt}` per attempt sent and
 * `drm:licenseresponse {keySystem, messageType, attempt, status, latencyMs}` per attempt answered (status 0 for a
 * network error or timeout; latencyMs from the CDM message, retries included).
 */
import type { Clock } from "../clock/virtual-clock.js";
import { MacroError } from "../config/macros.js";
import type { HttpResponseData } from "../platform/services.js";
import type { JsonObject } from "../types.js";
import { utf8Encode } from "../util/encoding.js";
import { fillTemplate, isRetryableLicenseStatus, retryAfterMs, setHeader, templateStrings } from "./formats.js";

/** License-pipeline message types (§S6.4 step 1). */
export type LicenseMessageType = "license-request" | "license-renewal" | "license-release" | "individualization-request" | "provisioning";

/** What request filters receive and return (§S6.4 step 4, DrmApi.setRequestFilter). */
export interface DrmRequest {
  type: "license" | "certificate" | "key";
  keySystem: string;
  /** For licence requests; null for certificates and keys. */
  messageType: LicenseMessageType | null;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | null;
  /** 1 for the first attempt of the message. */
  attempt: number;
}

/** What response filters receive and return (§S6.4 step 4, DrmApi.setResponseFilter). */
export interface DrmResponse {
  type: "license" | "certificate" | "key";
  keySystem: string;
  messageType: LicenseMessageType | null;
  url: string;
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  attempt: number;
}

export type DrmRequestFilter = (r: DrmRequest) => DrmRequest | Promise<DrmRequest>;
export type DrmResponseFilter = (r: DrmResponse) => DrmResponse | Promise<DrmResponse>;

export interface ExpandOptions {
  purpose: string;
  keySystem?: string;
  contentId?: string;
  challenge?: Uint8Array;
  /** The retry after a 401/403: token providers are asked for a fresh token. */
  refresh: boolean;
}

export interface PipelineDeps {
  clock: Clock;
  /** Uniform in [0, 1) from the CSPRNG (backoff jitter). */
  random(): number;
  /** Expands the URL, header and text templates (§S4.5) with fresh tokens. Throws MacroError (7004/7009). */
  expand(t: { url: string; headers: Record<string, string>; texts: string[] }, o: ExpandOptions): Promise<{ url: string; headers: Record<string, string>; texts: string[] }>;
  /** Sends one request: resolves for every HTTP status, rejects for network failures and timeouts. */
  send(r: { method: string; url: string; headers: Record<string, string>; body: Uint8Array | null; purpose: string; timeoutMs: number }): Promise<HttpResponseData>;
  requestFilters(): readonly DrmRequestFilter[];
  responseFilters(): readonly DrmResponseFilter[];
  emit(type: string, data: JsonObject): void;
  log(level: "debug" | "info" | "warn", message: string, data?: JsonObject): void;
}

export interface PipelineCall {
  type: "license" | "certificate" | "key";
  keySystem: string;
  messageType: LicenseMessageType | null;
  purpose: string;
  /** URL templates: the primary one, then the failover URLs. */
  urls: string[];
  method: string;
  /** Header templates. */
  headers: Record<string, string>;
  /** A binary body sent unchanged, or a JSON template whose string values are macro templates. */
  body: { bytes: Uint8Array | null } | { json: unknown };
  challenge?: Uint8Array;
  contentId?: string;
  retry: { maxAttempts: number; baseDelayMs: number; timeoutMs: number };
  /** Monotonic time of the CDM message (latencyMs origin). */
  started: number;
  /** Checked before each attempt and after each wait: true stops the pipeline (superseded load). */
  aborted?: () => boolean;
}

export interface PipelineResult {
  response: { status: number; headers: Record<string, string>; body: Uint8Array };
  attempts: number;
  /** The URL (after expansion and filters) that answered. */
  url: string;
  latencyMs: number;
}

export type PipelineFailureReason = "macro" | "http" | "network" | "filter" | "aborted";

/** Why the pipeline failed; the caller maps it to an error code (4002, 4003, 4004, 7004, 7009, 9009). */
export class PipelineFailure extends Error {
  constructor(
    readonly reason: PipelineFailureReason,
    message: string,
    readonly details: { status: number | null; attempts: number; latencyMs: number; url: string | null; macroCode?: 7004 | 7009; retryable: boolean },
  ) {
    super(message);
  }
}

/** Runs one pipeline call (see the module notes). */
export async function runPipeline(call: PipelineCall, d: PipelineDeps): Promise<PipelineResult> {
  const maxAttempts = Math.max(1, Math.floor(call.retry.maxAttempts));
  const isLicense = call.type === "license";
  const texts = "json" in call.body ? templateStrings(call.body.json) : [];
  let total = 0;
  let refreshed = false;
  let lastStatus: number | null = null;
  let lastUrl: string | null = null;
  let lastNet = "";
  const latency = (): number => Math.max(0, Math.round(d.clock.now() - call.started));
  const sleep = (ms: number): Promise<void> => new Promise((r) => d.clock.setTimer(r, ms));
  const fail = (reason: PipelineFailureReason, message: string, extra: { macroCode?: 7004 | 7009; retryable?: boolean } = {}): PipelineFailure =>
    new PipelineFailure(reason, message, { status: lastStatus, attempts: Math.max(total, 1), latencyMs: latency(), url: lastUrl, retryable: extra.retryable ?? false, ...(extra.macroCode ? { macroCode: extra.macroCode } : {}) });
  const ev = (data: JsonObject): JsonObject => ({ keySystem: call.keySystem, messageType: call.messageType, ...data });

  for (let u = 0; u < call.urls.length; u++) {
    let onUrl = 0;
    let refreshNow = false;
    for (;;) {
      if (call.aborted?.()) throw fail("aborted", "superseded");
      onUrl++;
      total++;
      let expanded: { url: string; headers: Record<string, string>; texts: string[] };
      try {
        const o: ExpandOptions = { purpose: call.purpose, keySystem: call.keySystem, refresh: refreshNow };
        if (call.contentId !== undefined) o.contentId = call.contentId;
        if (call.challenge) o.challenge = call.challenge;
        expanded = await d.expand({ url: call.urls[u]!, headers: call.headers, texts }, o);
      } catch (e) {
        if (e instanceof MacroError) throw fail("macro", e.message, { macroCode: e.code });
        throw e;
      }
      let body: Uint8Array | null;
      if ("json" in call.body) {
        body = utf8Encode(JSON.stringify(fillTemplate(call.body.json, expanded.texts)));
      } else {
        body = call.body.bytes;
      }
      let req: DrmRequest = { type: call.type, keySystem: call.keySystem, messageType: call.messageType, url: expanded.url, method: call.method, headers: { ...expanded.headers }, body, attempt: total };
      try {
        for (const f of d.requestFilters()) req = await f({ ...req, headers: { ...req.headers } });
      } catch (e) {
        throw fail("filter", `request filter failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      lastUrl = req.url;
      if (isLicense) d.emit("drm:licenserequest", ev({ attempt: total }));
      let status = 0;
      let resp: DrmResponse | null = null;
      try {
        const r = await d.send({ method: req.method, url: req.url, headers: req.headers, body: req.body, purpose: call.purpose, timeoutMs: call.retry.timeoutMs });
        resp = { type: call.type, keySystem: call.keySystem, messageType: call.messageType, url: r.url || req.url, status: r.status, headers: { ...r.headers }, body: r.body, attempt: total };
      } catch (e) {
        lastNet = e instanceof Error ? e.message : String(e);
        d.log("warn", `${call.type} request failed: ${lastNet}`, { keySystem: call.keySystem, attempt: total });
      }
      if (resp) {
        try {
          for (const f of d.responseFilters()) resp = await f({ ...resp, headers: { ...resp.headers } });
        } catch (e) {
          throw fail("filter", `response filter failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        status = resp.status;
      }
      lastStatus = status;
      if (isLicense) d.emit("drm:licenseresponse", ev({ attempt: total, status, latencyMs: latency() }));
      if (call.aborted?.()) throw fail("aborted", "superseded");
      if (resp && status >= 200 && status <= 299) {
        return { response: { status, headers: resp.headers, body: resp.body }, attempts: total, url: resp.url, latencyMs: latency() };
      }
      if ((status === 401 || status === 403) && !refreshed) {
        refreshed = true;
        refreshNow = true;
        onUrl--;
        d.log("info", `${call.type} request answered ${status}: refreshing the token and retrying once`, { keySystem: call.keySystem });
        continue;
      }
      refreshNow = false;
      if (!isRetryableLicenseStatus(status)) {
        throw fail("http", `${call.type} server answered ${status}`);
      }
      if (onUrl < maxAttempts) {
        const ra = resp ? retryAfterMs(resp.headers, d.clock.wallNow()) : null;
        const n = onUrl - 1;
        const delay = ra ?? Math.round(call.retry.baseDelayMs * 2 ** n * (0.8 + 0.4 * d.random()));
        d.log("info", `${call.type} request ${status === 0 ? "failed" : `answered ${status}`}; retry in ${delay} ms`, { keySystem: call.keySystem, attempt: total, delayMs: delay, retryAfter: ra !== null });
        await sleep(delay);
        continue;
      }
      break;
    }
    if (u + 1 < call.urls.length) d.log("warn", `${call.type} URL failed after ${onUrl} attempt(s); failing over`, { keySystem: call.keySystem, next: u + 1 });
  }
  if (lastStatus !== null && lastStatus !== 0) throw fail("http", `${call.type} server answered ${lastStatus} after retries and failover`, { retryable: true });
  throw fail("network", `${call.type} request failed after retries and failover: ${lastNet || "network error"}`, { retryable: true });
}

/** Content-Type default per key system for raw licence bodies (§S6.4 step 3). */
export function defaultContentType(keySystem: string): string {
  if (keySystem === "clearkey") return "application/json";
  if (keySystem === "playready") return "text/xml; charset=utf-8";
  return "application/octet-stream";
}

/** Merges header maps; later maps win, names compared case-insensitively. */
export function mergeHeaders(...maps: ReadonlyArray<Readonly<Record<string, unknown>> | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of maps) if (m) for (const [k, v] of Object.entries(m)) if (typeof v === "string") setHeader(out, k, v);
  return out;
}
