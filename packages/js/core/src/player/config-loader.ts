/**
 * Loading of configuration documents (§S4.2 layers 4–6, §S4.3): the main document when CreateOptions.config is a
 * URL, `extends` documents (https:// through PlatformServices.http, bundle:// through the package's bundle
 * loader) and the remote configuration with its detached JWS signature, ETag cache and failure policy.
 *
 * Rules made exact here (proposed spec text in the WEB-1 report):
 *  - URLs of these documents are macro templates (§S4.5) expanded with the values known at that point; a macro
 *    error (7004, 7009) means the request is not sent.
 *  - The signature is read from the X-OpenPlayer-Signature header; when it is absent and
 *    remote.signature.required is true, `<url>.jws` is fetched (same expanded URL plus ".jws"). Without
 *    `required`, a document without a signature is applied as an unsigned layer (locks apply to it); a signature
 *    that is present but does not verify always rejects the document (7002).
 *  - The last good document is cached in PlatformServices.storage under "openplayer.config.remote:" +
 *    SHA-256(hex) of the URL template, with its ETag and whether it was signed; requests send If-None-Match and a
 *    304 reuses the cached copy. onFailure cached-then-bundled uses that copy after a failure, bundled ignores it,
 *    fail raises a fatal 7003.
 */
import type { Clock } from "../clock/virtual-clock.js";
import { MacroError, expandRequest, type MacroRuntime, type MacroValues, type TokenProvider } from "../config/macros.js";
import { verifyDetachedJws } from "../config/jws.js";
import type { ErrorExtras, OpenPlayerError } from "../errors/error.js";
import type { CryptoService, HttpResponseData, HttpService, LogLevel, StorageService } from "../platform/services.js";
import { utf8Encode } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";
import { sha256SyncHex } from "../util/sha256.js";

export interface DocumentLoaderContext {
  http: HttpService;
  clock: Clock;
  crypto: CryptoService;
  storage: StorageService;
  /** Macro values for a request made while `config` is the configuration known so far. */
  macroValues(config: Record<string, unknown>): MacroValues;
  macroRuntime: MacroRuntime;
  tokenProviders: Readonly<Record<string, TokenProvider>>;
  /** bundle:// documents of the package; null when absent. */
  loadBundle?: (path: string) => Promise<string | null>;
  log(level: LogLevel, message: string, data?: Record<string, unknown>): void;
}

export interface LoadedDocument {
  doc?: Record<string, unknown>;
  code?: number;
  message: string;
}

export interface RemoteResult {
  layer: { doc: Record<string, unknown>; signed: boolean } | null;
  fatal?: OpenPlayerError;
  /** True when the layer came from the cache. */
  fromCache?: boolean;
}

interface Fetched {
  status?: number;
  text?: string;
  body?: Uint8Array;
  headers?: Record<string, string>;
  url?: string;
  error?: MacroError;
  network?: string;
}

type MakeError = (code: number, extras: ErrorExtras) => OpenPlayerError;

const section = (doc: Record<string, unknown>, key: string): Record<string, unknown> => (isPlainObject(doc[key]) ? (doc[key] as Record<string, unknown>) : {});

export class ConfigDocuments {
  constructor(private readonly ctx: DocumentLoaderContext) {}

  private timeout(ms: number, what: string): Promise<never> {
    return new Promise<never>((_, rej) => this.ctx.clock.setTimer(() => rej(new Error(`${what}: timeout after ${ms} ms`)), ms));
  }

  /** GET of a templated URL with a timeout on the player clock. */
  async get(urlTemplate: string, config: Record<string, unknown>, purpose: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<Fetched> {
    let expanded;
    try {
      expanded = await expandRequest(
        { url: urlTemplate, headers },
        { purpose, values: this.ctx.macroValues(config), tokenProviders: this.ctx.tokenProviders, timeout: (ms) => new Promise<void>((r) => this.ctx.clock.setTimer(r, ms)) },
        this.ctx.macroRuntime,
      );
    } catch (e) {
      if (e instanceof MacroError) return { error: e };
      throw e;
    }
    try {
      const resp: HttpResponseData = await Promise.race([
        this.ctx.http.fetch({ method: "GET", url: expanded.url, headers: expanded.headers, purpose }),
        this.timeout(timeoutMs, expanded.url),
      ]);
      return { status: resp.status, text: resp.text(), body: resp.body, headers: resp.headers, url: expanded.url };
    } catch (e) {
      return { network: e instanceof Error ? e.message : String(e), url: expanded.url };
    }
  }

  /** Loads a main or `extends` document: https:// through the network service, bundle:// through the package. */
  async loadDocument(ref: string, purpose: string, config: Record<string, unknown>): Promise<LoadedDocument> {
    let text: string;
    if (ref.startsWith("bundle://")) {
      const path = ref.slice("bundle://".length);
      const t = this.ctx.loadBundle ? await this.ctx.loadBundle(path).catch(() => null) : null;
      if (t === null) return { code: 7003, message: `bundle document ${path} not found` };
      text = t;
    } else {
      const r = await this.get(ref, config, purpose, 3000);
      if (r.error) return { code: r.error.code, message: r.error.message };
      if (r.network) return { code: 7003, message: r.network };
      if (!r.status || r.status < 200 || r.status > 299) return { code: 7003, message: `HTTP ${r.status}` };
      text = r.text ?? "";
    }
    try {
      const doc = JSON.parse(text) as unknown;
      if (!isPlainObject(doc)) return { code: 7003, message: "not a JSON object" };
      return { doc, message: "ok" };
    } catch (e) {
      return { code: 7003, message: `invalid JSON: ${(e as Error).message}` };
    }
  }

  private cacheKey(urlTemplate: string): string {
    return `openplayer.config.remote:${sha256SyncHex(urlTemplate)}`;
  }

  private async readCache(key: string): Promise<{ etag: string | null; doc: Record<string, unknown>; signed: boolean } | null> {
    try {
      const raw = await this.ctx.storage.get(key);
      if (!raw) return null;
      const v = JSON.parse(raw) as unknown;
      if (!isPlainObject(v) || !isPlainObject(v.doc)) return null;
      return { etag: typeof v.etag === "string" ? v.etag : null, doc: v.doc, signed: v.signed === true };
    } catch {
      return null;
    }
  }

  private async writeCache(key: string, etag: string | null, doc: Record<string, unknown>, signed: boolean): Promise<void> {
    try {
      await this.ctx.storage.set(key, JSON.stringify({ etag, doc, signed, storedAt: this.ctx.clock.wallNow() }));
    } catch (e) {
      this.ctx.log("warn", "remote configuration not cached", { error: (e as Error).message });
    }
  }

  /** Remote configuration (§S4.3), read from the configuration merged up to layer 5. */
  async fetchRemote(m5: Record<string, unknown>, mk: MakeError, warnings: OpenPlayerError[]): Promise<RemoteResult> {
    const remote = section(m5, "remote");
    if (typeof remote.url !== "string" || remote.url.length === 0) return { layer: null };
    const onFailure = typeof remote.onFailure === "string" ? remote.onFailure : "cached-then-bundled";
    const timeoutMs = typeof remote.timeoutMs === "number" ? remote.timeoutMs : 3000;
    const required = section(remote, "signature").required !== false;
    const security = section(m5, "security");
    const key = this.cacheKey(remote.url);
    const cached = await this.readCache(key);
    const failed = (code: number, message: string): RemoteResult => {
      if (onFailure === "fail") return { layer: null, fatal: mk(7003, { message: `remote configuration unavailable: ${message}`, severity: "fatal" }) };
      warnings.push(mk(code, { message, severity: code === 7004 || code === 7009 ? "warning" : "recoverable" }));
      if (onFailure === "cached-then-bundled" && cached) return { layer: { doc: cached.doc, signed: cached.signed }, fromCache: true };
      return { layer: null };
    };
    const r = await this.get(remote.url, m5, "config", timeoutMs, cached?.etag ? { "If-None-Match": cached.etag } : {});
    if (r.error) return failed(r.error.code, `remote configuration request not sent: ${r.error.message}`);
    if (r.network) return failed(7003, r.network);
    if (r.status === 304 && cached) return { layer: { doc: cached.doc, signed: cached.signed }, fromCache: true };
    if (!r.status || r.status < 200 || r.status > 299) return failed(7003, `HTTP ${r.status}`);
    let doc: unknown;
    try {
      doc = JSON.parse(r.text ?? "");
    } catch (e) {
      return failed(7003, `invalid JSON: ${(e as Error).message}`);
    }
    if (!isPlainObject(doc)) return failed(7003, "remote document is not a JSON object");
    let sig = r.headers?.["x-openplayer-signature"] ?? null;
    if (!sig && required && r.url) {
      // The expanded URL plus ".jws" is expanded again as a template, so its macro openers are escaped ("$${" is a
      // literal "${", §S4.5). A function replacement: in a replacement string "$$" collapses to a single "$".
      const s = await this.get(`${r.url}.jws`.replace(/\$\{/g, () => "$${"), m5, "config", timeoutMs);
      if (!s.error && !s.network && s.status && s.status >= 200 && s.status < 300) sig = (s.text ?? "").trim();
    }
    let signed = false;
    if (sig) {
      const v = await verifyDetachedJws(sig, r.body ?? utf8Encode(r.text ?? ""), Array.isArray(security.trustedKeys) ? security.trustedKeys : [], Array.isArray(security.revokedKids) ? security.revokedKids : [], this.ctx.crypto);
      if (!v.ok) {
        warnings.push(mk(7002, { message: `remote configuration signature rejected (${v.reason}${v.kid ? `, kid ${v.kid}` : ""}); cached/bundled configuration kept`, severity: "recoverable" }));
        if (onFailure === "cached-then-bundled" && cached) return { layer: { doc: cached.doc, signed: cached.signed }, fromCache: true };
        if (onFailure === "fail") return { layer: null, fatal: mk(7003, { message: "remote configuration signature rejected", severity: "fatal" }) };
        return { layer: null };
      }
      signed = true;
    } else if (required) {
      warnings.push(mk(7002, { message: "remote configuration has no signature (remote.signature.required); cached/bundled configuration kept", severity: "recoverable" }));
      if (onFailure === "cached-then-bundled" && cached) return { layer: { doc: cached.doc, signed: cached.signed }, fromCache: true };
      if (onFailure === "fail") return { layer: null, fatal: mk(7003, { message: "remote configuration unsigned", severity: "fatal" }) };
      return { layer: null };
    }
    await this.writeCache(key, r.headers?.["etag"] ?? null, doc, signed);
    return { layer: { doc, signed } };
  }
}
