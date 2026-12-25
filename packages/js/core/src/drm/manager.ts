/**
 * DrmManager (§7 module, §S5 DrmBridge, §S6): key-system selection, the license pipeline, server certificates,
 * HLS AES-128 keys, key statuses and the output policy, the concurrency heartbeat and the DrmApi state. One per
 * player; the configuration (drm merged with Source.drm) is taken at each load (x-apply next-load).
 *
 * Rules made exact here (proposed spec text in the WEB-2 report):
 *  - License URL precedence (§S6.2): Source.drm › drm.keySystems › the URL the engine read from the content
 *    (LicenseMessage.url). Renewals use drm.renewal.url first; provisioning and individualisation use
 *    drm.provisioningUrl, else the URL the engine gives (none → 4007). drm.failoverLicenseUrls follow the primary
 *    URL for licence requests and renewals.
 *  - Error codes: 4xx after retries → 4004; network errors, timeouts and 5xx after retries and failover → 4003 (408
 *    and 429 that exhaust their attempts → 4004); 7004/7009 when the request could not be built; a response that
 *    cannot be unwrapped → 4005; a failed filter → 4003. Certificates: 4002 (fatal for FairPlay, recoverable — the
 *    exchange continues without a certificate — otherwise). HLS AES-128 keys: the licence codes (4004/4003).
 *  - drm:error carries every DRM error object the manager creates, before the error/warning event it leads to.
 *  - Inline ClearKey keys (drm.keySystems.clearkey.keys) answer licence requests locally, without a request.
 *  - prefetchLicense(source): reads the manifest's protection signals, selects a key system and fetches its server
 *    certificate; for ClearKey it also fetches the licence for the signalled key IDs and keeps it in the session
 *    pool (drm.sessionPool: enabled, ttlSec; with reuseAcrossChannels false a pooled licence is used once). Other
 *    systems need a CDM session for their challenge, which engines that manage their own sessions (Shaka) do not
 *    share: their licence is requested at load.
 *  - Output policy (§S6.5): caps are the maxHeightBySecurity entry of the achieved level (hardware-crypto counts as
 *    hardware), the hdcpByHeight cap (the lowest minHeight whose HDCP version the output does not reach, minus 1)
 *    and op.policy.maxHeight of the last licence; the player applies their minimum with the ABR caps.
 *    output-restricted: onOutputRestricted error → fatal 4010; downgrade → recoverable 4010 once per load (the
 *    engine removes the restricted variants). expired on VOD → fatal 4011 (live: warning). A second internal-error
 *    for the same key → fatal 4012.
 */
import type { Clock } from "../clock/virtual-clock.js";
import { mergeLayer, type KeyedPaths } from "../config/merge.js";
import type {
  ContentProtectionSignal, DrmBridge, DrmPlan, KeyRequest, KeyStatus, KeySystemId, KeySystemSelection, LicenseMessage, SelectionMedia,
} from "../engine/types.js";
import type { ErrorExtras, OpenPlayerError } from "../errors/error.js";
import type { DrmPlatform, HttpResponseData, StorageService } from "../platform/services.js";
import type { JsonObject } from "../types.js";
import { base64url, fromHex, toHex, utf8Encode } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";
import { sha256Sync } from "../util/sha256.js";
import { CertificateCache } from "./certificates.js";
import { LicenseFormatError, clearKeyLicense, clearKeyLicenseKids, clearKeyRequestKids, kidToHex, unpackPlayReady, unwrapLicense, urlHost, utf8 } from "./formats.js";
import { ConcurrencyHeartbeat, type HeartbeatDeps } from "./heartbeat.js";
import { HLS_AES_128, configuredSystems, keySystemConfig, mappingOf, nameOfKeySystemString, securityLevelOf } from "./keysystems.js";
import { manifestSignals } from "./manifest-signals.js";
import {
  PipelineFailure, defaultContentType, mergeHeaders, runPipeline, type DrmRequestFilter, type DrmResponseFilter, type ExpandOptions, type LicenseMessageType,
  type PipelineCall, type PipelineDeps,
} from "./pipeline.js";
import { drmPlan, namesOfSignal, selectKeySystem as runSelection } from "./selection.js";

/** HDCP versions from strongest to weakest (EME getStatusForPolicy minHdcpVersion values). */
export const HDCP_VERSIONS: readonly string[] = ["2.3", "2.2", "2.1", "2.0", "1.4", "1.3", "1.2", "1.1", "1.0"];

export interface DrmManagerDeps {
  clock: Clock;
  platform: DrmPlatform | null;
  storage: StorageService | null;
  chain: readonly string[];
  randomBytes(n: number): Uint8Array;
  /** The player's drm section (layer-merged), without Source.drm. */
  baseConfig(): Record<string, unknown>;
  keyedArrays: KeyedPaths;
  complianceActive(): boolean;
  expand(t: { url: string; headers: Record<string, string>; texts: string[] }, o: ExpandOptions): Promise<{ url: string; headers: Record<string, string>; texts: string[] }>;
  send(r: { method: string; url: string; headers: Record<string, string>; body: Uint8Array | null; purpose: string; timeoutMs: number }): Promise<HttpResponseData>;
  emit(type: string, data: JsonObject): void;
  analytics(name: string, data: JsonObject, purpose: string): void;
  makeError(code: number, extras: ErrorExtras): OpenPlayerError;
  /** Emits a non-fatal error (warning event, §S13.1). */
  raise(e: OpenPlayerError): void;
  /** Fails the current load with a fatal error (fed to the state machine as an engine error of the load). */
  fatal(e: OpenPlayerError): void;
  log(level: "debug" | "info" | "warn" | "error", message: string, data?: JsonObject): void;
  /** The output caps changed (the player recomputes the ABR caps). */
  capsChanged(): void;
  /** op.fingerprintToken / heartbeat fingerprintToken (§S6.11, ${wm.token}). */
  onFingerprintToken(token: string): void;
  /** Overlay commands piggybacked on a JSON licence (§S7.5). */
  onLicenseOverlays?(commands: unknown[]): void;
  /** Heartbeat facts and actions (§S6.7). */
  heartbeatFacts: HeartbeatDeps["facts"];
  pausePlayback(): void;
  isLive(): boolean;
  /** SHA-256 hex of the host's subscriber ID (§S10.10 rule 2), or null. */
  subscriberIdHash(): string | null;
}

interface LoadState {
  gen: number;
  source: Record<string, unknown>;
  cfg: Record<string, unknown>;
  aborted: boolean;
  selection: KeySystemSelection | null;
  keyStatus: Map<string, string>;
  internalErrors: Map<string, number>;
  restrictedRaised: boolean;
  securityCap: number | null;
  hdcpCap: number | null;
  policyCap: number | null;
  hdcp: Promise<string | null> | null;
}

interface PoolEntry {
  kids: string[];
  license: Uint8Array;
  expiresAt: number;
  channelId: string | null;
}

const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

export class DrmManager {
  private load: LoadState | null = null;
  private readonly certificates: CertificateCache;
  private readonly pluginRequestFilters: DrmRequestFilter[] = [];
  private readonly pluginResponseFilters: DrmResponseFilter[] = [];
  private apiRequestFilter: DrmRequestFilter | null = null;
  private apiResponseFilter: DrmResponseFilter | null = null;
  private readonly pool: PoolEntry[] = [];
  private readonly heartbeat: ConcurrencyHeartbeat;
  /** The bridge handed to engines. */
  readonly bridge: DrmBridge;

  constructor(private readonly d: DrmManagerDeps) {
    this.certificates = new CertificateCache(d.storage, () => d.clock.wallNow());
    this.heartbeat = new ConcurrencyHeartbeat({
      clock: d.clock,
      settings: () => (isPlainObject(this.config().concurrency) ? (this.config().concurrency as Record<string, unknown>) : {}),
      facts: () => d.heartbeatFacts(),
      build: async (url) => {
        const e = await d.expand({ url, headers: { Authorization: "Bearer ${token:drm|}" }, texts: [] }, { purpose: "heartbeat", refresh: false });
        const auth = e.headers.Authorization ?? "";
        return { url: e.url, authorization: auth.length > "Bearer ".length ? auth : null };
      },
      send: async (r) => {
        const resp = await d.send({ method: "POST", url: r.url, headers: r.headers, body: r.body, purpose: "heartbeat", timeoutMs: r.timeoutMs });
        return { status: resp.status, body: resp.body };
      },
      onToken: (t) => d.onFingerprintToken(t),
      onDenied: (action, message) => this.onDenied(action, message),
      onLost: (ms) => {
        const e = this.error(4021, { message: `concurrency heartbeat unreachable for ${Math.round(ms / 1000)} s (drm.concurrency.offlineGraceSec)`, severity: "fatal" });
        d.fatal(e);
      },
      log: (level, message, data) => d.log(level, `heartbeat: ${message}`, data),
    });
    const self = this;
    this.bridge = {
      selectKeySystem: (signals, media) => self.selectKeySystem(signals, media),
      getServerCertificate: (ks) => self.getServerCertificate(ks),
      exchange: (msg) => self.exchange(msg),
      onKeyStatuses: (s) => self.onKeyStatuses(s),
      plan: () => self.plan(),
      confirmKeySystem: (sel) => self.confirmKeySystem(sel),
      fetchKey: (req) => self.fetchKey(req),
    };
  }

  // ------------------------------------------------------------------ lifecycle

  /** The drm configuration of the current load (or of the player between loads). */
  config(): Record<string, unknown> {
    return this.load ? this.load.cfg : this.d.baseConfig();
  }

  private mergedFor(source: Record<string, unknown> | null): Record<string, unknown> {
    const base = this.d.baseConfig();
    const per = source && isPlainObject(source.drm) ? source.drm : null;
    return per ? mergeLayer(base, per, this.d.keyedArrays) : base;
  }

  /** A new load (§S3 rule 14): the configuration is taken now; work of the previous load is abandoned. */
  beginLoad(source: Record<string, unknown>, gen: number): void {
    this.endLoad();
    this.load = {
      gen, source, cfg: this.mergedFor(source), aborted: false, selection: null, keyStatus: new Map(), internalErrors: new Map(), restrictedRaised: false,
      securityCap: null, hdcpCap: null, policyCap: null, hdcp: null,
    };
  }

  /** unload / a superseding load: pending pipeline calls stop, the heartbeat stops, the selection is forgotten. */
  endLoad(): void {
    const had = this.load;
    if (had) had.aborted = true;
    this.heartbeat.stop();
    this.load = null;
    this.prunePool();
    if (had && (had.securityCap !== null || had.hdcpCap !== null || had.policyCap !== null)) this.d.capsChanged();
  }

  /** Playback started (first `playing` of the load): starts the concurrency heartbeat (§S6.7). */
  onPlaybackStarted(): void {
    if (this.load && !this.load.aborted) this.heartbeat.start();
  }

  /** The media ended or a fatal error stopped the load. */
  onPlaybackStopped(): void {
    this.heartbeat.stop();
  }

  destroy(): void {
    this.endLoad();
    this.pool.length = 0;
  }

  /** Minimum of the output caps (§S6.5) for the ABR caps, or null. */
  maxHeightCap(): number | null {
    const l = this.load;
    if (!l) return null;
    const caps = [l.securityCap, l.hdcpCap, l.policyCap].filter((x): x is number => typeof x === "number" && x > 0);
    return caps.length ? Math.min(...caps) : null;
  }

  // ------------------------------------------------------------------ filters and API state

  addPluginFilters(req: DrmRequestFilter | null, resp: DrmResponseFilter | null): void {
    if (req) this.pluginRequestFilters.push(req);
    if (resp) this.pluginResponseFilters.push(resp);
  }

  setRequestFilter(f: DrmRequestFilter | null): void {
    this.apiRequestFilter = f;
  }

  setResponseFilter(f: DrmResponseFilter | null): void {
    this.apiResponseFilter = f;
  }

  keySystem(): string | null {
    return this.load?.selection?.keySystem ?? null;
  }

  securityLevel(): string | null {
    return this.load?.selection?.securityLevel ?? null;
  }

  /** HDCP version of the output (§S6.5): the strongest usable version, "none", or null when it cannot be queried. */
  async hdcpLevel(): Promise<string | null> {
    const l = this.load;
    const p = this.d.platform;
    if (!p || typeof p.hdcpStatus !== "function") return null;
    const ksString = l?.selection?.cdmId ?? (await this.anyKeySystemString());
    if (!ksString) return null;
    if (l && l.selection && l.hdcp) return l.hdcp;
    const q = (async (): Promise<string | null> => {
      let answered = false;
      for (const v of HDCP_VERSIONS) {
        let s: string | null = null;
        try {
          s = await p.hdcpStatus!(ksString, v);
        } catch {
          s = null;
        }
        if (s === null) continue;
        answered = true;
        if (s === "usable") return v;
      }
      return answered ? "none" : null;
    })();
    if (l && l.selection) l.hdcp = q;
    return q;
  }

  private async anyKeySystemString(): Promise<string | null> {
    const p = this.d.platform;
    if (!p) return null;
    const cfg = this.config();
    for (const sys of drmPlan(cfg, this.d.chain, { complianceActive: this.d.complianceActive() }).systems) {
      for (const c of sys.candidates) {
        try {
          const r = await p.probe({ keySystemString: c.keySystemString, videoTypes: [], audioTypes: [], videoRobustness: "", audioRobustness: "", encryptionScheme: null, initDataTypes: [], sessionType: "temporary", persistentState: "optional" });
          if (r.supported) return c.keySystemString;
        } catch {
          // next
        }
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ errors

  private error(code: number, extras: ErrorExtras): OpenPlayerError {
    const e = this.d.makeError(code, extras);
    this.d.emit("drm:error", e.toJSON());
    return e;
  }

  private current(): LoadState {
    const l = this.load;
    if (!l || l.aborted) throw this.d.makeError(9009, { message: "no current load (superseded or unloaded)" });
    return l;
  }

  // ------------------------------------------------------------------ selection (§S6.3)

  plan(): DrmPlan {
    return drmPlan(this.config(), this.d.chain, { complianceActive: this.d.complianceActive() });
  }

  async selectKeySystem(signals: ContentProtectionSignal[], media?: SelectionMedia): Promise<KeySystemSelection | null> {
    const l = this.current();
    let sel: KeySystemSelection | null;
    try {
      const o: Parameters<typeof runSelection>[2] = { chain: this.d.chain, platform: this.d.platform, complianceActive: this.d.complianceActive(), log: (m, data) => this.d.log("debug", m, data as JsonObject) };
      if (media) o.media = media;
      sel = await runSelection(signals, l.cfg, o);
    } catch (e) {
      const err = this.error(4001, { message: e instanceof Error ? e.message : String(e), severity: "fatal" });
      throw err;
    }
    if (!sel || l.aborted) return sel;
    const mapping = mappingOf(l.cfg);
    const licenseUrl = this.licenseUrlFor(l.cfg, sel.keySystem, signals.find((s) => s.licenseUrl && namesOfSignal(s, mapping).includes(sel!.keySystem))?.licenseUrl);
    if (licenseUrl) sel.licenseUrl = licenseUrl;
    this.record(l, sel);
    return sel;
  }

  async confirmKeySystem(sel: KeySystemSelection): Promise<KeySystemSelection> {
    const l = this.current();
    const mapping = mappingOf(l.cfg);
    const name = sel.keySystem && configuredSystems(l.cfg).includes(sel.keySystem) ? sel.keySystem : nameOfKeySystemString(sel.cdmId, mapping);
    if (!name || !configuredSystems(l.cfg).includes(name)) {
      throw this.error(4001, { message: `the engine chose ${sel.cdmId}, which drm.keySystems does not configure (§S6.3 set C)`, severity: "fatal", keySystem: sel.cdmId });
    }
    if (l.selection && l.selection.keySystem === name && l.selection.cdmId === sel.cdmId) return l.selection;
    const cfg = keySystemConfig(l.cfg, name);
    const video = sel.robustness?.video ?? "";
    const out: KeySystemSelection = {
      ...sel,
      keySystem: name,
      securityLevel: sel.securityLevel ?? securityLevelOf(name, sel.cdmId, video, cfg),
      sessionType: sel.sessionType ?? "temporary",
      persistentState: sel.persistentState ?? "optional",
    };
    this.record(l, out);
    return out;
  }

  private record(l: LoadState, sel: KeySystemSelection): void {
    l.selection = sel;
    const video = sel.robustness?.video ?? "";
    const audio = sel.robustness?.audio ?? "";
    this.d.emit("drm:keysystem", {
      id: sel.keySystem, robustness: video.length ? video : null, keySystemString: sel.cdmId, securityLevel: sel.securityLevel ?? "unknown",
      encryptionScheme: sel.encryptionScheme ?? null,
    });
    this.d.log("info", `key system ${sel.keySystem} (${sel.cdmId})`, { keySystem: sel.keySystem, keySystemString: sel.cdmId, videoRobustness: video, audioRobustness: audio, securityLevel: sel.securityLevel ?? "unknown" });
    // §S6.5 proactive caps: security level, then HDCP.
    const policy = isPlainObject(l.cfg.outputPolicy) ? l.cfg.outputPolicy : {};
    const byLevel = isPlainObject(policy.maxHeightBySecurity) ? policy.maxHeightBySecurity : {};
    const level = sel.securityLevel === "hardware-crypto" ? "hardware" : (sel.securityLevel ?? "unknown");
    const cap = byLevel[level];
    l.securityCap = typeof cap === "number" && cap > 0 ? cap : null;
    if (l.securityCap !== null) this.d.capsChanged();
    void this.hdcpLevel().then((hdcp) => {
      if (l.aborted) return;
      this.d.analytics("drm_keysystem_selected", {
        key_system: sel.keySystem, key_system_string: sel.cdmId, video_robustness: video, audio_robustness: audio,
        security_level: sel.securityLevel ?? "unknown", encryption_scheme: sel.encryptionScheme ?? "cenc", hdcp, session_type: sel.sessionType ?? "temporary",
      }, "analytics");
      const rules = Array.isArray(policy.hdcpByHeight) ? policy.hdcpByHeight.filter(isPlainObject) : [];
      if (!rules.length || hdcp === null) return;
      const have = hdcp === "none" ? -1 : Number(hdcp);
      const failing = rules.filter((r) => typeof r.minHeight === "number" && typeof r.hdcp === "string" && Number(r.hdcp) > have).map((r) => r.minHeight as number);
      const hcap = failing.length ? Math.min(...failing) - 1 : null;
      if (hcap !== l.hdcpCap) {
        l.hdcpCap = hcap !== null && hcap > 0 ? hcap : null;
        this.d.log("info", `HDCP ${hdcp}: ${l.hdcpCap === null ? "no cap" : `cap ${l.hdcpCap} px`} (drm.outputPolicy.hdcpByHeight)`);
        this.d.capsChanged();
      }
    });
  }

  // ------------------------------------------------------------------ pipeline plumbing

  private pipelineDeps(l: LoadState): PipelineDeps {
    return {
      clock: this.d.clock,
      random: () => {
        const b = this.d.randomBytes(4);
        return ((((b[0] ?? 0) << 24) | ((b[1] ?? 0) << 16) | ((b[2] ?? 0) << 8) | (b[3] ?? 0)) >>> 0) / 4294967296;
      },
      expand: (t, o) => this.d.expand(t, o),
      send: (r) => this.d.send(r),
      requestFilters: () => [...this.pluginRequestFilters, ...(this.apiRequestFilter ? [this.apiRequestFilter] : [])],
      responseFilters: () => [...(this.apiResponseFilter ? [this.apiResponseFilter] : []), ...this.pluginResponseFilters],
      emit: (type, data) => {
        if (l.aborted) return;
        const { kidCount, urlHost: host, ...pub } = data;
        this.d.emit(type, pub);
        if (type === "drm:licenserequest" && pub.attempt === 1) {
          this.d.analytics("drm_license_requested", { key_system: String(pub.keySystem), message_type: String(pub.messageType ?? "license-request"), kid_count: typeof kidCount === "number" ? kidCount : 0, url_host: typeof host === "string" ? host : null }, "analytics");
        }
      },
      log: (level, message, data) => this.d.log(level, message, data),
    };
  }

  private retrySettings(cfg: Record<string, unknown>): PipelineCall["retry"] {
    const r = isPlainObject(cfg.retry) ? cfg.retry : {};
    return { maxAttempts: Math.max(1, Math.floor(num(r.maxAttempts, 3))), baseDelayMs: Math.max(0, num(r.baseDelayMs, 500)), timeoutMs: Math.max(1, num(r.timeoutMs, 10000)) };
  }

  /** §S6.2 precedence: Source.drm › drm.keySystems (merged in cfg) › the content's URL. */
  private licenseUrlFor(cfg: Record<string, unknown>, ks: string, contentUrl: string | undefined): string | undefined {
    const k = keySystemConfig(cfg, ks);
    if (typeof k.licenseUrl === "string" && k.licenseUrl.length > 0) return k.licenseUrl;
    return contentUrl && contentUrl.length > 0 ? contentUrl : undefined;
  }

  private mapFailure(f: PipelineFailure, ks: string, what: "license" | "key"): OpenPlayerError {
    const x: ErrorExtras = { message: `${what} ${f.message}`, severity: "fatal", keySystem: ks };
    if (f.details.status !== null && f.details.status > 0) x.httpStatus = f.details.status;
    if (f.reason === "aborted") return this.d.makeError(9009, { message: `${what} request abandoned: the load was superseded` });
    if (f.reason === "macro") return this.error(f.details.macroCode ?? 7004, { ...x, message: `${what} request not sent: ${f.message}` });
    if (f.reason === "http" && f.details.status !== null && f.details.status >= 400 && f.details.status <= 499) return this.error(4004, x);
    return this.error(4003, x);
  }

  // ------------------------------------------------------------------ licences (§S6.4)

  exchange(msg: LicenseMessage): Promise<Uint8Array> {
    try {
      return this.exchangeWith(this.current(), msg);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  private async exchangeWith(l: LoadState, msg: LicenseMessage): Promise<Uint8Array> {
    const cfg = l.cfg;
    const ks = msg.keySystem && msg.keySystem.length > 0 ? msg.keySystem : (l.selection?.keySystem ?? configuredSystems(cfg)[0] ?? "widevine");
    const ksCfg = keySystemConfig(cfg, ks);
    const messageType: LicenseMessageType =
      msg.kind === "renewal" ? "license-renewal" : msg.kind === "release" ? "license-release" : msg.kind === "provisioning" ? "provisioning" : msg.kind === "individualization" ? "individualization-request" : "license-request";
    const started = this.d.clock.now();
    const kids = msg.kids ?? clearKeyRequestKids(msg.message)?.kids.map(kidToHex) ?? [];

    // Inline ClearKey keys and pooled (prefetched) ClearKey licences answer locally.
    if (ks === "clearkey" && msg.kind === "license") {
      const local = this.localClearKey(l, ksCfg, msg.message);
      if (local) {
        this.d.analytics("drm_license_received", { key_system: ks, message_type: messageType, latency_ms: 0, bytes: local.length, renewal: false, attempts: 1, url_host: null }, "analytics");
        return local;
      }
    }

    // URL (§S6.2 precedence), failover list (§S6.4 step 5).
    let primary: string | undefined;
    if (msg.kind === "renewal") {
      const ren = isPlainObject(cfg.renewal) ? cfg.renewal : {};
      primary = typeof ren.url === "string" && ren.url.length > 0 ? ren.url : this.licenseUrlFor(cfg, ks, msg.url);
    } else if (msg.kind === "provisioning" || msg.kind === "individualization") {
      primary = typeof cfg.provisioningUrl === "string" && cfg.provisioningUrl.length > 0 ? cfg.provisioningUrl : msg.url;
      if (!primary) throw this.error(4007, { message: `no ${msg.kind} URL (drm.provisioningUrl, §S6.4 step 9)`, severity: "fatal", keySystem: ks });
    } else {
      primary = this.licenseUrlFor(cfg, ks, msg.url);
    }
    if (!primary) throw this.error(4009, { message: `no license URL for ${ks}: Source.drm, drm.keySystems.${ks}.licenseUrl and the content give none (§S6.2)`, severity: "fatal", keySystem: ks });
    const failover = msg.kind === "license" || msg.kind === "renewal" ? (Array.isArray(cfg.failoverLicenseUrls) ? cfg.failoverLicenseUrls.filter((u): u is string => typeof u === "string" && u.length > 0) : []) : [];

    // Body and headers (§S6.4 step 3).
    const reqCfg = isPlainObject(ksCfg.request) ? ksCfg.request : {};
    let body: PipelineCall["body"];
    let defaults: Record<string, string>;
    if (reqCfg.format === "json" && reqCfg.template !== undefined) {
      body = { json: reqCfg.template };
      defaults = { "Content-Type": "application/json" };
    } else {
      defaults = { "Content-Type": defaultContentType(ks) };
      let bytes = msg.message;
      if (ks === "playready") {
        const pr = unpackPlayReady(msg.message);
        if (pr) {
          bytes = pr.body;
          defaults = mergeHeaders(defaults, pr.headers);
        }
      }
      body = { bytes };
    }
    const headers = mergeHeaders(defaults, msg.headers ?? {}, isPlainObject(ksCfg.headers) ? ksCfg.headers : {});
    const contentId = this.contentIdFor(l, ks, ksCfg, msg);
    const call: PipelineCall = {
      type: "license", keySystem: ks, messageType, purpose: "license", urls: [primary, ...failover], method: "POST", headers, body, challenge: msg.message,
      retry: this.retrySettings(cfg), started, aborted: () => l.aborted,
    };
    if (contentId !== undefined) call.contentId = contentId;
    const deps = this.pipelineDeps(l);
    const baseEmit = deps.emit;
    deps.emit = (type, data) => baseEmit(type, type === "drm:licenserequest" ? { ...data, kidCount: kids.length, urlHost: urlHost(primary!) } : data);
    let result;
    try {
      result = await runPipeline(call, deps);
    } catch (e) {
      if (!(e instanceof PipelineFailure)) throw e;
      const err = this.mapFailure(e, ks, "license");
      if (err.code !== 9009) {
        this.d.analytics("drm_license_failed", {
          key_system: ks, message_type: messageType, http_status: e.details.status && e.details.status > 0 ? e.details.status : null, code: err.code,
          attempts: e.details.attempts, latency_ms: e.details.latencyMs, url_host: e.details.url ? urlHost(e.details.url) : urlHost(primary),
        }, "analytics");
      }
      throw err;
    }
    // Unwrap (§S6.4 step 6).
    let unwrapped;
    try {
      unwrapped = unwrapLicense(result.response.body, isPlainObject(ksCfg.response) ? ksCfg.response : {});
    } catch (e) {
      const msgText = e instanceof LicenseFormatError ? e.message : String(e);
      const err = this.error(4005, { message: `license response rejected: ${msgText}`, severity: "fatal", keySystem: ks });
      this.d.analytics("drm_license_failed", { key_system: ks, message_type: messageType, http_status: result.response.status, code: 4005, attempts: result.attempts, latency_ms: result.latencyMs, url_host: urlHost(result.url) }, "analytics");
      throw err;
    }
    if (unwrapped.policy?.maxHeight !== undefined && !l.aborted) {
      l.policyCap = unwrapped.policy.maxHeight;
      this.d.capsChanged();
    }
    if (unwrapped.fingerprintToken !== undefined) this.d.onFingerprintToken(unwrapped.fingerprintToken);
    if (unwrapped.overlays && unwrapped.overlays.length) {
      if (this.d.onLicenseOverlays) this.d.onLicenseOverlays(unwrapped.overlays);
      else this.d.log("info", "overlay commands in the license response are ignored (§S7.5 license piggyback: P3)", { count: unwrapped.overlays.length });
    }
    this.d.analytics("drm_license_received", {
      key_system: ks, message_type: messageType, latency_ms: Math.max(0, Math.round(this.d.clock.now() - started)), bytes: unwrapped.license.length,
      renewal: msg.kind === "renewal", attempts: result.attempts, url_host: urlHost(result.url),
    }, "analytics");
    return unwrapped.license;
  }

  /** FairPlay content ID (contentIdFrom, §S6.4 step 3); other systems: Source.contentId (macro default). */
  private contentIdFor(l: LoadState, ks: string, ksCfg: Record<string, unknown>, msg: LicenseMessage): string | undefined {
    if (ks !== "fairplay" || !msg.contentId) return undefined;
    const from = typeof ksCfg.contentIdFrom === "string" ? ksCfg.contentIdFrom : "skd-host";
    if (from === "content.id") return typeof l.source.contentId === "string" ? l.source.contentId : undefined;
    if (from === "skd-full") return msg.contentId;
    const m = /^skd:\/\/([^/?#]*)/i.exec(msg.contentId);
    return m ? m[1]! : msg.contentId.replace(/^skd:\/\//i, "");
  }

  private localClearKey(l: LoadState, ksCfg: Record<string, unknown>, message: Uint8Array): Uint8Array | null {
    const req = clearKeyRequestKids(message);
    if (!req) return null;
    const keys = isPlainObject(ksCfg.keys) ? (ksCfg.keys as Record<string, string>) : {};
    if (Object.keys(keys).length > 0) {
      const r = clearKeyLicense(req.kids, keys, req.type);
      if (r.found === 0) throw this.error(4004, { message: "no inline ClearKey key (drm.keySystems.clearkey.keys) for the requested key IDs", severity: "fatal", keySystem: "clearkey" });
      this.d.log("info", "ClearKey licence answered from drm.keySystems.clearkey.keys", { kids: r.found });
      return r.license;
    }
    const pooled = this.fromPool(l, req.kids.map(kidToHex));
    if (pooled) this.d.log("info", "ClearKey licence answered from the session pool (prefetchLicense)", { kids: req.kids.length });
    return pooled;
  }

  // ------------------------------------------------------------------ session pool (ClearKey prefetch, §S6.6)

  private poolSettings(cfg: Record<string, unknown>): { enabled: boolean; maxSessions: number; ttlMs: number; reuse: boolean } {
    const p = isPlainObject(cfg.sessionPool) ? cfg.sessionPool : {};
    return { enabled: p.enabled !== false, maxSessions: Math.max(1, num(p.maxSessions, 4)), ttlMs: Math.max(0, num(p.ttlSec, 600)) * 1000, reuse: p.reuseAcrossChannels !== false };
  }

  private prunePool(): void {
    const now = this.d.clock.now();
    for (let i = this.pool.length - 1; i >= 0; i--) if (this.pool[i]!.expiresAt <= now) this.pool.splice(i, 1);
  }

  private fromPool(l: LoadState, kids: string[]): Uint8Array | null {
    this.prunePool();
    if (!kids.length) return null;
    const s = this.poolSettings(l.cfg);
    if (!s.enabled) return null;
    const i = this.pool.findIndex((e) => kids.every((k) => e.kids.includes(k)));
    if (i < 0) return null;
    const e = this.pool[i]!;
    if (!s.reuse) this.pool.splice(i, 1);
    const keys = clearKeyLicenseKids(e.license);
    if (!keys) return null;
    // keep only the requested keys
    try {
      const doc = JSON.parse(utf8(e.license)) as { keys: Array<{ kid: string }>; type?: string };
      const want = new Set(kids);
      doc.keys = doc.keys.filter((k) => want.has(kidToHex(k.kid)));
      return utf8Encode(JSON.stringify(doc));
    } catch {
      return e.license;
    }
  }

  /** DrmApi.prefetchLicense (see the module notes). */
  async prefetch(source: Record<string, unknown>): Promise<void> {
    const url = typeof source.url === "string" ? source.url : "";
    if (!url) throw this.d.makeError(9010, { message: "prefetchLicense() needs a source with a url" });
    const cfg = this.mergedFor(source);
    const type = typeof source.type === "string" && source.type !== "auto" ? source.type : /\.mpd(\?|#|$)/i.test(url) ? "dash" : /\.m3u8?(\?|#|$)/i.test(url) ? "hls" : "";
    if (type !== "dash" && type !== "hls") throw this.d.makeError(9002, { message: `prefetchLicense() reads DASH and HLS manifests; ${type || "this source"} is not supported` });
    const r = await this.d.send({ method: "GET", url, headers: {}, body: null, purpose: "manifest", timeoutMs: this.retrySettings(cfg).timeoutMs }).catch((e: unknown) => {
      throw this.d.makeError(1002, { message: `prefetchLicense(): manifest request failed: ${e instanceof Error ? e.message : String(e)}`, url });
    });
    if (r.status < 200 || r.status > 299) throw this.d.makeError(r.status === 404 || r.status === 410 ? 2009 : 1002, { message: `prefetchLicense(): manifest answered ${r.status}`, httpStatus: r.status, url });
    const sig = manifestSignals(utf8(r.body), type, url);
    const keySignals = sig.signals.filter((s) => s.keyFormat !== "identity");
    if (!keySignals.length) return;
    let sel: KeySystemSelection | null;
    try {
      sel = await runSelection(keySignals, cfg, { chain: this.d.chain, platform: this.d.platform, media: sig.media, complianceActive: this.d.complianceActive() });
    } catch (e) {
      throw this.error(4001, { message: `prefetchLicense(): ${e instanceof Error ? e.message : String(e)}`, severity: "fatal" });
    }
    if (!sel) return;
    const ks = sel.keySystem;
    const ksCfg = keySystemConfig(cfg, ks);
    if (typeof ksCfg.certificateUrl === "string" && ksCfg.certificateUrl.length > 0) await this.certificateFor(cfg, ks, null);
    if (ks !== "clearkey") {
      this.d.log("info", `prefetchLicense(): ${ks} needs a CDM session for its challenge; the licence is requested at load`, { keySystem: ks });
      return;
    }
    const kids: string[] = [];
    for (const s of keySignals) for (const k of s.kids ?? []) if (!kids.includes(k)) kids.push(k);
    if (!kids.length) return;
    const pool = this.poolSettings(cfg);
    if (!pool.enabled) return;
    const contentUrl = keySignals.find((s) => s.licenseUrl && (s.systemId?.startsWith("e2719d58") || s.systemId?.startsWith("1077efec")))?.licenseUrl;
    const message = utf8Encode(JSON.stringify({ kids: kids.map((k) => base64url(fromHex(k))), type: "temporary" }));
    if (isPlainObject(ksCfg.keys) && Object.keys(ksCfg.keys).length > 0) return;
    // The prefetch is not a load: its exchange runs on a state of its own.
    const temp: LoadState = { gen: -1, source, cfg, aborted: false, selection: sel, keyStatus: new Map(), internalErrors: new Map(), restrictedRaised: false, securityCap: null, hdcpCap: null, policyCap: null, hdcp: null };
    const m: LicenseMessage = { kind: "license", keySystem: "clearkey", message, kids };
    if (contentUrl) m.url = contentUrl;
    const license = await this.exchangeWith(temp, m);
    this.pool.push({ kids, license, expiresAt: this.d.clock.now() + pool.ttlMs, channelId: typeof source.channelId === "string" ? source.channelId : null });
    while (this.pool.length > pool.maxSessions) this.pool.shift();
  }

  // ------------------------------------------------------------------ certificates (§S6.4 step 2)

  async getServerCertificate(ks: KeySystemId): Promise<Uint8Array | null> {
    const l = this.current();
    return this.certificateFor(l.cfg, ks, l);
  }

  private async certificateFor(cfg: Record<string, unknown>, ks: string, l: LoadState | null): Promise<Uint8Array | null> {
    const ksCfg = keySystemConfig(cfg, ks);
    const tpl = typeof ksCfg.certificateUrl === "string" && ksCfg.certificateUrl.length > 0 ? ksCfg.certificateUrl : null;
    if (!tpl) return null;
    const fatal = ks === "fairplay";
    try {
      return await this.certificates.get(`${ks}|${tpl}`, async () => {
        const call: PipelineCall = {
          type: "certificate", keySystem: ks, messageType: null, purpose: "certificate", urls: [tpl], method: "GET", headers: {}, body: { bytes: null },
          retry: this.retrySettings(cfg), started: this.d.clock.now(), aborted: () => l?.aborted ?? false,
        };
        const r = await runPipeline(call, this.pipelineDeps(l ?? { aborted: false } as LoadState));
        if (r.response.body.length === 0) throw new PipelineFailure("http", "certificate response is empty", { status: r.response.status, attempts: r.attempts, latencyMs: r.latencyMs, url: r.url, retryable: false });
        return r.response.body;
      });
    } catch (e) {
      if (e instanceof PipelineFailure && e.reason === "aborted") throw this.d.makeError(9009, { message: "certificate request abandoned: the load was superseded" });
      const x: ErrorExtras = { message: `server certificate for ${ks} not available: ${e instanceof Error ? e.message : String(e)}${fatal ? "" : " (continuing without privacy mode)"}`, severity: fatal ? "fatal" : "recoverable", keySystem: ks };
      if (e instanceof PipelineFailure && e.details.status) x.httpStatus = e.details.status;
      if (e instanceof PipelineFailure && e.reason === "macro") throw this.error(e.details.macroCode ?? 7004, { ...x, severity: "fatal" });
      const err = this.error(4002, x);
      if (fatal) throw err;
      this.d.raise(err);
      return null;
    }
  }

  // ------------------------------------------------------------------ HLS AES-128 keys (§S6.1)

  async fetchKey(req: KeyRequest): Promise<Uint8Array> {
    const l = this.current();
    const cfg = l.cfg;
    const kcfg = keySystemConfig(cfg, HLS_AES_128);
    const literal = req.url.replace(/\$\{/g, "$${");
    const call: PipelineCall = {
      type: "key", keySystem: HLS_AES_128, messageType: null, purpose: "key", urls: [literal], method: req.method ?? "GET",
      headers: mergeHeaders(Object.fromEntries(Object.entries(req.headers ?? {}).map(([k, v]) => [k, v.replace(/\$\{/g, "$${")])), isPlainObject(kcfg.headers) ? kcfg.headers : {}),
      body: { bytes: null }, retry: this.retrySettings(cfg), started: this.d.clock.now(), aborted: () => l.aborted,
    };
    try {
      const r = await runPipeline(call, this.pipelineDeps(l));
      return r.response.body;
    } catch (e) {
      if (!(e instanceof PipelineFailure)) throw e;
      throw this.mapFailure(e, HLS_AES_128, "key");
    }
  }

  // ------------------------------------------------------------------ key statuses and output policy (§S6.5)

  onKeyStatuses(list: KeyStatus[]): void {
    const l = this.load;
    if (!l || l.aborted) return;
    const ks = l.selection?.keySystem ?? list.find((s) => s.keySystem)?.keySystem ?? configuredSystems(l.cfg)[0] ?? "unknown";
    for (const s of list) {
      const kid = /^[0-9a-fA-F-]{32,36}$/.test(s.kid) ? s.kid.replace(/-/g, "").toLowerCase() : kidToHex(s.kid);
      if (l.keyStatus.get(kid) === s.status) continue;
      l.keyStatus.set(kid, s.status);
      this.d.emit("drm:keystatus", { kid, status: s.status, keySystem: s.keySystem ?? ks });
      let kidHash: string;
      try {
        kidHash = toHex(sha256Sync(fromHex(kid)));
      } catch {
        kidHash = toHex(sha256Sync(utf8Encode(kid)));
      }
      this.d.analytics("drm_key_status", { key_system: s.keySystem ?? ks, kid_hash: kidHash, status: s.status }, "analytics");
      this.applyStatus(l, kid, s.status, s.keySystem ?? ks);
    }
  }

  private applyStatus(l: LoadState, kid: string, status: string, ks: string): void {
    if (status === "output-restricted") {
      const policy = isPlainObject(l.cfg.outputPolicy) ? l.cfg.outputPolicy : {};
      if (policy.onOutputRestricted === "error") {
        this.d.fatal(this.error(4010, { message: `key ${kid} is output-restricted (drm.outputPolicy.onOutputRestricted error)`, severity: "fatal", keySystem: ks }));
      } else if (!l.restrictedRaised) {
        l.restrictedRaised = true;
        this.d.raise(this.error(4010, { message: `key ${kid} is output-restricted: variants using it are removed (downgrade)`, severity: "recoverable", keySystem: ks }));
      }
    } else if (status === "expired") {
      if (this.d.isLive()) this.d.raise(this.error(4011, { message: `key ${kid} expired; live content waits for a new licence`, severity: "warning", keySystem: ks }));
      else this.d.fatal(this.error(4011, { message: `key ${kid} expired and is not renewable`, severity: "fatal", keySystem: ks }));
    } else if (status === "internal-error") {
      const n = (l.internalErrors.get(kid) ?? 0) + 1;
      l.internalErrors.set(kid, n);
      if (n >= 2) this.d.fatal(this.error(4012, { message: `CDM internal error for key ${kid} after one session recreation`, severity: "fatal", keySystem: ks }));
      else this.d.log("warn", `CDM internal error for key ${kid}: the engine recreates the session once`, { kid });
    }
  }

  // ------------------------------------------------------------------ concurrency (§S6.7)

  private onDenied(action: "stop-with-message" | "pause" | "log", message: string | null): void {
    this.d.analytics("concurrency_denied", { action, subscriber_id_hash: this.d.subscriberIdHash() }, "compliance");
    const text = message ?? "error.concurrency";
    if (action === "stop-with-message") {
      this.d.fatal(this.error(4020, { message: `concurrency limit: ${text}`, severity: "fatal" }));
    } else if (action === "pause") {
      this.d.pausePlayback();
      this.d.raise(this.error(4020, { message: `concurrency limit (paused): ${text}`, severity: "recoverable" }));
    } else {
      this.d.raise(this.error(4020, { message: `concurrency limit (logged): ${text}`, severity: "warning" }));
    }
  }
}
