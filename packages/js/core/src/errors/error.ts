/**
 * Error objects and the catalogue (§S13.1, §S13.3, §S13.5; schemas/errors/README.md).
 *
 * The full catalogue is schemas/errors/catalogue.json, loaded by the platform layer and passed to
 * {@link ErrorCatalogue.fromDocument}. A small built-in table covers the codes the core raises itself, so the
 * core stays usable (with a logged warning) when the file is not available. The JSON form of an error is
 * exactly the closed `OpenPlayerErrorObject` of schemas/errors/error-object.schema.json.
 */
import type { ErrorCategory, ErrorSeverity, JsonObject } from "../types.js";
import { base32 } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";

export interface CatalogueEntry {
  code: number;
  name: string;
  category: ErrorCategory;
  /** Primary severity. */
  severity: ErrorSeverity;
  /** Every severity an occurrence may carry (primary first). */
  severities?: ErrorSeverity[];
  retryable?: boolean;
  autoRetry?: boolean;
  userMessageKey?: string;
}

/** Codes raised by the core modules (§S13.3), used when catalogue.json is not available. */
const BUILTIN: CatalogueEntry[] = [
  { code: 1002, name: "HTTP_ERROR", category: "network", severity: "recoverable", severities: ["recoverable", "fatal"], retryable: true },
  { code: 1003, name: "REQUEST_TIMEOUT", category: "network", severity: "recoverable", severities: ["recoverable", "fatal"], retryable: true },
  { code: 2009, name: "SOURCE_NOT_FOUND", category: "manifest", severity: "fatal", retryable: false },
  { code: 3003, name: "MEDIA_PIPELINE_ERROR", category: "media", severity: "recoverable", severities: ["recoverable", "fatal"], retryable: true },
  { code: 3005, name: "STALL_UNRECOVERABLE", category: "media", severity: "fatal", retryable: true },
  { code: 6004, name: "OVERLAY_INVALID", category: "overlay", severity: "warning", retryable: false },
  { code: 6006, name: "OVERLAY_FINGERPRINT_TOO_SHORT", category: "overlay", severity: "warning", retryable: false },
  { code: 6008, name: "OVERLAY_LAYOUT_FALLBACK", category: "overlay", severity: "warning", retryable: false },
  { code: 7001, name: "CONFIG_INVALID", category: "config", severity: "fatal", severities: ["fatal", "recoverable"], retryable: false },
  { code: 7003, name: "CONFIG_FETCH_FAILED", category: "config", severity: "recoverable", severities: ["recoverable", "fatal"], retryable: true },
  { code: 7004, name: "CONFIG_MACRO_UNRESOLVED", category: "config", severity: "warning", severities: ["warning", "fatal"], retryable: false },
  { code: 7005, name: "CONFIG_VERSION_UNSUPPORTED", category: "config", severity: "recoverable", severities: ["recoverable", "fatal"], retryable: false },
  { code: 7006, name: "CONFIG_KEY_LOCKED", category: "config", severity: "warning", retryable: false },
  { code: 7009, name: "TOKEN_PROVIDER_FAILED", category: "security", severity: "fatal", severities: ["fatal", "warning"], retryable: true },
  { code: 9003, name: "CAPABILITY_MISSING", category: "platform", severity: "warning", retryable: false },
  { code: 9004, name: "OVERLAY_SCOPE_DOWNGRADED", category: "platform", severity: "warning", retryable: false },
  { code: 9005, name: "AUTOPLAY_BLOCKED", category: "platform", severity: "recoverable", retryable: true },
  { code: 9009, name: "OPERATION_ABORTED", category: "platform", severity: "warning", retryable: false },
  { code: 9010, name: "INVALID_STATE", category: "platform", severity: "warning", retryable: false },
];

/** Codes that playback.autoRetry retries (§S13.4). */
export const AUTO_RETRY_CODES: readonly number[] = [1001, 1002, 1003, 1007, 2004, 3005, 4003, 4021];

/** End-user message key of a code (§S13.5). */
export function userMessageKeyFor(code: number): string {
  if (code === 1001) return "error.offline";
  if ([1002, 1003, 1004, 1007, 2004, 3005, 4003, 4021].includes(code)) return "error.network";
  if (code === 1008) return "error.region";
  if ([2002, 2003, 3002, 4001, 9001].includes(code)) return "error.unsupported";
  if (code === 4010) return "error.output";
  if (code === 4020) return "error.concurrency";
  if (code === 4030) return "error.entitlement";
  if (code >= 4000 && code < 5000) return "error.drm";
  if (code === 7012) return "error.blocked";
  return "error.generic";
}

/** Category by range (schemas/errors/README.md). */
export function categoryFor(code: number): ErrorCategory {
  if (code < 2000) return "network";
  if (code < 3000) return "manifest";
  if (code < 4000) return "media";
  if (code < 5000) return "drm";
  if (code < 6000) return "ads";
  if (code < 6100) return "overlay";
  if (code < 7000) return "command";
  if (code <= 7007) return "config";
  if (code === 7008) return "platform";
  if (code < 8000) return "security";
  if (code < 8004) return "analytics";
  if (code < 9000) return "storage";
  return "platform";
}

const CATEGORIES = new Set(["network", "manifest", "media", "drm", "ads", "overlay", "command", "config", "security", "analytics", "storage", "platform"]);
const SEVERITIES = new Set(["fatal", "recoverable", "warning"]);

export class ErrorCatalogue {
  private readonly byCode = new Map<number, CatalogueEntry>();
  /** True when built from catalogue.json rather than the built-in table only. */
  readonly complete: boolean;

  constructor(entries: Iterable<CatalogueEntry> = [], complete = false) {
    for (const e of BUILTIN) this.byCode.set(e.code, e);
    for (const e of entries) this.byCode.set(e.code, e);
    this.complete = complete;
  }

  /** Reads schemas/errors/catalogue.json ({ errors: [...] }); unknown members are ignored. */
  static fromDocument(doc: unknown): ErrorCatalogue {
    const list = isPlainObject(doc) && Array.isArray(doc.errors) ? doc.errors : Array.isArray(doc) ? doc : [];
    const entries: CatalogueEntry[] = [];
    for (const r of list) {
      if (!isPlainObject(r) || typeof r.code !== "number" || typeof r.name !== "string") continue;
      const severity = typeof r.severity === "string" && SEVERITIES.has(r.severity) ? (r.severity as ErrorSeverity) : "warning";
      const e: CatalogueEntry = {
        code: r.code,
        name: r.name,
        category: (typeof r.category === "string" && CATEGORIES.has(r.category) ? r.category : categoryFor(r.code)) as ErrorCategory,
        severity,
      };
      if (Array.isArray(r.severities)) e.severities = r.severities.filter((s): s is ErrorSeverity => typeof s === "string" && SEVERITIES.has(s));
      if (typeof r.retryable === "boolean") e.retryable = r.retryable;
      if (typeof r.autoRetry === "boolean") e.autoRetry = r.autoRetry;
      if (typeof r.userMessageKey === "string") e.userMessageKey = r.userMessageKey;
      entries.push(e);
    }
    return new ErrorCatalogue(entries, entries.length > 0);
  }

  get(code: number): CatalogueEntry {
    return this.byCode.get(code) ?? { code, name: `UNKNOWN_${code}`, category: categoryFor(code), severity: "warning" };
  }

  has(code: number): boolean {
    return this.byCode.has(code);
  }
}

/** Runtime facts every error object carries (§S13.1); supplied by the player when an error is raised. */
export interface ErrorRuntime {
  /** Device wall-clock time as ISO-8601 with milliseconds. */
  ts: string;
  sessionId: string | null;
  /** First 4 base32 characters of SHA-256(lower-case session ID), or of the player ID without a session; null before the player exists. */
  supportSuffix: string | null;
  position: number | null;
}

/** Optional members of one error occurrence. */
export interface ErrorExtras {
  message?: string;
  severity?: ErrorSeverity;
  platformCode?: string;
  httpStatus?: number;
  url?: string;
  vastCode?: number;
  keySystem?: string;
  retryable?: boolean;
  attempts?: number;
  position?: number | null;
  /** Machine-readable reason (guard id, locked pointer …). Kept on the object, not in its JSON form. */
  reason?: string;
  cause?: OpenPlayerError | { message: string };
}

/** The OpenPlayerError of §S13.1. `name` is the catalogue name (e.g. CONFIG_KEY_LOCKED). */
export class OpenPlayerError extends Error {
  readonly code: number;
  readonly category: ErrorCategory;
  readonly severity: ErrorSeverity;
  readonly platformCode?: string;
  readonly httpStatus?: number;
  readonly url?: string;
  readonly vastCode?: number;
  readonly keySystem?: string;
  readonly retryable: boolean;
  readonly attempts: number;
  readonly sessionId: string | null;
  readonly position: number | null;
  readonly ts: string;
  readonly supportCode: string;
  readonly userMessageKey: string;
  readonly reason?: string;
  override readonly cause?: OpenPlayerError | { message: string };

  constructor(entry: CatalogueEntry, extras: ErrorExtras = {}, runtime?: Partial<ErrorRuntime>) {
    super(extras.message && extras.message.length > 0 ? extras.message : entry.name);
    this.name = entry.name;
    this.code = entry.code;
    this.category = entry.category;
    this.severity = extras.severity ?? entry.severity;
    if (extras.platformCode !== undefined) this.platformCode = extras.platformCode;
    if (extras.httpStatus !== undefined) this.httpStatus = extras.httpStatus;
    if (extras.url !== undefined) this.url = extras.url;
    if (extras.vastCode !== undefined) this.vastCode = extras.vastCode;
    if (extras.keySystem !== undefined) this.keySystem = extras.keySystem;
    this.retryable = extras.retryable ?? entry.retryable ?? AUTO_RETRY_CODES.includes(entry.code);
    this.attempts = extras.attempts ?? 0;
    this.sessionId = runtime?.sessionId ?? null;
    this.position = extras.position !== undefined ? extras.position : runtime?.position ?? null;
    this.ts = runtime?.ts ?? "1970-01-01T00:00:00.000Z";
    const suffix = runtime?.supportSuffix;
    this.supportCode = `OP-${String(entry.code).padStart(4, "0")}${suffix ? `-${suffix}` : ""}`;
    this.userMessageKey = entry.userMessageKey ?? userMessageKeyFor(entry.code);
    if (extras.reason !== undefined) this.reason = extras.reason;
    if (extras.cause !== undefined) this.cause = extras.cause;
  }

  /** JSON form: exactly the members of OpenPlayerErrorObject (schemas/errors/error-object.schema.json). */
  toJSON(): JsonObject {
    const o: JsonObject = {
      code: this.code,
      name: this.name,
      category: this.category,
      severity: this.severity,
      message: this.message,
    };
    if (this.platformCode !== undefined) o.platformCode = this.platformCode;
    if (this.httpStatus !== undefined) o.httpStatus = this.httpStatus;
    if (this.url !== undefined) o.url = this.url;
    if (this.vastCode !== undefined) o.vastCode = this.vastCode;
    if (this.keySystem !== undefined) o.keySystem = this.keySystem;
    o.retryable = this.retryable;
    o.attempts = this.attempts;
    o.sessionId = this.sessionId;
    o.position = this.position;
    o.ts = this.ts;
    o.supportCode = this.supportCode;
    o.userMessageKey = this.userMessageKey;
    if (this.cause !== undefined) o.cause = this.cause instanceof OpenPlayerError ? this.cause.toJSON() : { message: this.cause.message };
    return o;
  }
}

/** Factory bound to a catalogue and to the player's runtime facts. */
export function errorFactory(catalogue: ErrorCatalogue, runtime: () => Partial<ErrorRuntime> = () => ({})): (code: number, extras?: ErrorExtras) => OpenPlayerError {
  return (code, extras) => new OpenPlayerError(catalogue.get(code), extras, runtime());
}

/** Support-code suffix: first 4 RFC 4648 base32 characters of a SHA-256 digest (pass the digest of the lower-case ID). */
export function supportSuffixFromDigest(digest: Uint8Array): string {
  return base32(digest).slice(0, 4);
}
