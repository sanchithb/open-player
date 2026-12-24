/**
 * License exchange part of the DrmBridge (§S5, §S6.4 steps 1–6 and 9): builds the license request from
 * drm.keySystems.<keySystem> (URL, headers and body templates with macros, §S4.5), sends it, and maps the outcome.
 * Key-system selection, server certificates, response formats other than raw, retries, failover and key status
 * policy are P2 (WEB-2); until then selectKeySystem() returns the first preferred key system the content signals.
 *
 * Outcomes: no license URL → 4009; macro error → 7004/7009 (the request is not sent); network failure → 4003;
 * HTTP 4xx → 4004; HTTP 5xx → 4003; HTTP 2xx → the response body. Every error is fatal (§S13.3).
 * Events: `drm:licenserequest {keySystem}` before the request is built, `drm:licenseresponse {latencyMs, status}`
 * when an HTTP response arrives.
 */
import type { Clock } from "../clock/virtual-clock.js";
import type { ContentProtectionSignal, DrmBridge, KeyStatus, KeySystemId, KeySystemSelection, LicenseMessage } from "../engine/types.js";
import type { ErrorExtras, OpenPlayerError } from "../errors/error.js";
import type { HttpResponseData } from "../platform/services.js";
import { resolvePerPlatform } from "../platform/key-chain.js";
import type { JsonObject } from "../types.js";
import { isPlainObject } from "../util/json.js";

export interface TemplatedRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  /** Text body template (macros expanded). */
  body?: string;
  /** Binary body sent unchanged. */
  bodyBytes?: Uint8Array;
}

export interface TemplatedRequestOptions {
  purpose: string;
  contentId?: string;
  keySystem?: string;
  drmTemplate?: boolean;
  challenge?: Uint8Array;
  timeoutMs?: number;
  /** Errors are fatal when the request is needed (license), warnings otherwise (remote config). */
  needed: boolean;
}

export interface TemplatedResponse {
  response?: HttpResponseData;
  error?: OpenPlayerError;
  networkError?: string;
}

export interface LicenseContext {
  /** drm section merged with Source.drm. */
  drm(): Record<string, unknown>;
  chain(): readonly string[];
  source(): Record<string, unknown> | null;
  request(tpl: TemplatedRequest, opts: TemplatedRequestOptions): Promise<TemplatedResponse>;
  emit(type: string, data: JsonObject): void;
  clock: Clock;
  makeError(code: number, extras?: ErrorExtras): OpenPlayerError;
}

/** CDM identifiers of the key systems (§S6.1). */
export const CDM_IDS: Readonly<Record<string, string>> = {
  widevine: "com.widevine.alpha",
  playready: "com.microsoft.playready.recommendation",
  fairplay: "com.apple.fps",
  clearkey: "org.w3.clearkey",
  wiseplay: "com.huawei.wiseplay",
};

export class LicenseBridge implements DrmBridge {
  constructor(private readonly c: LicenseContext) {}

  private preferred(): string[] {
    const drm = this.c.drm();
    const pref = isPlainObject(drm.preferred) ? resolvePerPlatform(drm.preferred as Record<string, unknown>, this.c.chain()) : drm.preferred;
    return Array.isArray(pref) ? pref.filter((x): x is string => typeof x === "string") : [];
  }

  async selectKeySystem(signals: ContentProtectionSignal[]): Promise<KeySystemSelection | null> {
    const offered = new Set(signals.map((s) => s.keySystem).filter((x): x is string => typeof x === "string"));
    for (const ks of this.preferred()) {
      if (offered.size > 0 && !offered.has(ks)) continue;
      return { keySystem: ks, cdmId: CDM_IDS[ks] ?? ks };
    }
    return null;
  }

  async getServerCertificate(_ks: KeySystemId): Promise<Uint8Array | null> {
    return null;
  }

  async exchange(msg: LicenseMessage): Promise<Uint8Array> {
    const drm = this.c.drm();
    const ks = msg.keySystem && msg.keySystem.length > 0 ? msg.keySystem : this.preferred()[0] ?? "widevine";
    const kss = isPlainObject(drm.keySystems) ? drm.keySystems : {};
    const cfg = isPlainObject(kss[ks]) ? (kss[ks] as Record<string, unknown>) : {};
    const licenseUrl = typeof cfg.licenseUrl === "string" ? cfg.licenseUrl : msg.url;
    if (typeof licenseUrl !== "string" || licenseUrl.length === 0) throw this.c.makeError(4009, { message: `no license URL for ${ks} (§S6.2)`, keySystem: ks, severity: "fatal" });
    const req = isPlainObject(cfg.request) ? cfg.request : {};
    const headers: Record<string, string> = isPlainObject(cfg.headers) ? (cfg.headers as Record<string, string>) : {};
    const tpl: TemplatedRequest = { method: "POST", url: licenseUrl };
    if (req.format === "json" && isPlainObject(req.template)) {
      tpl.headers = { "Content-Type": "application/json", ...headers };
      tpl.body = JSON.stringify(req.template);
    } else {
      tpl.headers = { "Content-Type": "application/octet-stream", ...headers };
      tpl.bodyBytes = msg.message;
    }
    this.c.emit("drm:licenserequest", { keySystem: ks });
    const started = this.c.clock.now();
    const src = this.c.source() ?? {};
    const opts: TemplatedRequestOptions = { purpose: "license", keySystem: ks, drmTemplate: true, challenge: msg.message, needed: true };
    if (typeof src.contentId === "string") opts.contentId = src.contentId;
    const r = await this.c.request(tpl, opts);
    if (r.error) throw r.error;
    if (r.networkError || !r.response) throw this.c.makeError(4003, { message: `license request failed: ${r.networkError ?? "no response"}`, keySystem: ks, severity: "fatal" });
    const status = r.response.status;
    this.c.emit("drm:licenseresponse", { latencyMs: this.c.clock.now() - started, status });
    if (status >= 400 && status < 500) throw this.c.makeError(4004, { message: `license server answered ${status}`, httpStatus: status, keySystem: ks, severity: "fatal" });
    if (status >= 500) throw this.c.makeError(4003, { message: `license server answered ${status}`, httpStatus: status, keySystem: ks, severity: "fatal" });
    return r.response.body;
  }

  onKeyStatuses(s: KeyStatus[]): void {
    for (const k of s) this.c.emit("drm:keystatus", { kid: k.kid, status: k.status });
  }
}
