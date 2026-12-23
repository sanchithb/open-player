/**
 * Platform error mapping (§S13.2), evaluated exactly as schemas/errors/README.md "Platform mappings" defines
 * for schemas/errors/platform-mappings.json:
 *
 *  1. evaluate `common` in array order; the first rule whose conditions all hold gives the code;
 *  2. otherwise evaluate the `rows` of the source in array order; the first row whose platformCode matches
 *     (exact, a prefix ending in "*", or "*" alone for any code of the source) and whose conditions all hold
 *     gives the code;
 *  3. otherwise the source's fallbackCode;
 *  4. a null code means no error is raised.
 * Conditions (all must hold; an unknown input never holds): httpStatus, httpStatusRange {min, max},
 * requestType, fatal, online, codecSupported, reasonHeader (case-insensitive).
 * Severity: the catalogue severity, escalated to fatal for 1002–1004 when requestType is "manifest".
 */
import type { ErrorSeverity } from "../types.js";
import { isPlainObject } from "../util/json.js";
import { OpenPlayerError, type ErrorCatalogue, type ErrorRuntime } from "./error.js";

export interface MappingConditions {
  httpStatus?: number[];
  httpStatusRange?: { min: number; max: number };
  requestType?: string[];
  fatal?: boolean;
  online?: boolean;
  codecSupported?: boolean;
  reasonHeader?: string;
}

export interface MappingSource {
  id: string;
  namespaces: string[];
  fallbackCode: number | null;
}

export interface MappingRule {
  id: string;
  /** Present on rows; absent on common rules. */
  source?: string;
  platformCode?: string;
  conditions?: MappingConditions;
  code: number | null;
  normative?: boolean;
}

export interface MapInput {
  source: string;
  /** Namespaced code, e.g. media3:2004. */
  platformCode: string;
  httpStatus?: number;
  context?: {
    requestType?: string;
    fatal?: boolean;
    online?: boolean;
    codecSupported?: boolean;
    reasonHeader?: string;
  };
}

export interface MapOutcome {
  /** "common" | "row" | "fallback" | "unknown-source" | "namespace-mismatch". */
  via: string;
  rule: MappingRule | null;
  /** null when the native error is ignored (code null) or could not be mapped. */
  code: number | null;
  error: OpenPlayerError | null;
}

export class PlatformErrorMapper {
  constructor(
    readonly sources: MappingSource[],
    readonly common: MappingRule[],
    readonly rows: MappingRule[],
  ) {}

  static fromDocument(doc: unknown): PlatformErrorMapper {
    if (!isPlainObject(doc)) return new PlatformErrorMapper([], [], []);
    const sources: MappingSource[] = [];
    for (const s of Array.isArray(doc.sources) ? doc.sources : []) {
      if (!isPlainObject(s) || typeof s.id !== "string") continue;
      sources.push({
        id: s.id,
        namespaces: Array.isArray(s.namespaces) ? s.namespaces.filter((n): n is string => typeof n === "string") : [],
        fallbackCode: typeof s.fallbackCode === "number" ? s.fallbackCode : null,
      });
    }
    const rule = (r: unknown): MappingRule | null => {
      if (!isPlainObject(r) || typeof r.id !== "string") return null;
      if (r.code !== null && typeof r.code !== "number") return null;
      const out: MappingRule = { id: r.id, code: r.code as number | null };
      if (typeof r.source === "string") out.source = r.source;
      if (typeof r.platformCode === "string") out.platformCode = r.platformCode;
      if (isPlainObject(r.conditions)) out.conditions = r.conditions as MappingConditions;
      if (typeof r.normative === "boolean") out.normative = r.normative;
      return out;
    };
    const common = (Array.isArray(doc.common) ? doc.common : []).map(rule).filter((r): r is MappingRule => r !== null);
    const rows = (Array.isArray(doc.rows) ? doc.rows : []).map(rule).filter((r): r is MappingRule => r !== null);
    return new PlatformErrorMapper(sources, common, rows);
  }

  sourceIds(): string[] {
    return this.sources.map((s) => s.id);
  }

  private holds(c: MappingConditions | undefined, input: MapInput): boolean {
    if (!c) return true;
    const ctx = input.context ?? {};
    if (c.httpStatus !== undefined && (input.httpStatus === undefined || !c.httpStatus.includes(input.httpStatus))) return false;
    if (c.httpStatusRange !== undefined && (input.httpStatus === undefined || input.httpStatus < c.httpStatusRange.min || input.httpStatus > c.httpStatusRange.max)) return false;
    if (c.requestType !== undefined && (ctx.requestType === undefined || !c.requestType.includes(ctx.requestType))) return false;
    if (c.fatal !== undefined && ctx.fatal !== c.fatal) return false;
    if (c.online !== undefined && ctx.online !== c.online) return false;
    if (c.codecSupported !== undefined && ctx.codecSupported !== c.codecSupported) return false;
    if (c.reasonHeader !== undefined && (ctx.reasonHeader === undefined || ctx.reasonHeader.toLowerCase() !== c.reasonHeader.toLowerCase())) return false;
    return true;
  }

  private codeMatches(pattern: string | undefined, platformCode: string, source: MappingSource): boolean {
    if (pattern === undefined || pattern === "*") return source.namespaces.some((n) => platformCode.startsWith(n + ":"));
    if (pattern.endsWith("*")) return platformCode.startsWith(pattern.slice(0, -1));
    return pattern === platformCode;
  }

  /** Evaluates the table (steps 1–4). */
  resolve(input: MapInput): Omit<MapOutcome, "error"> {
    const source = this.sources.find((s) => s.id === input.source);
    if (!source) return { via: "unknown-source", rule: null, code: null };
    if (!source.namespaces.some((n) => input.platformCode.startsWith(n + ":"))) return { via: "namespace-mismatch", rule: null, code: null };
    for (const r of this.common) if (this.holds(r.conditions, input)) return { via: "common", rule: r, code: r.code };
    for (const r of this.rows) {
      if (r.source !== input.source) continue;
      if (this.codeMatches(r.platformCode, input.platformCode, source) && this.holds(r.conditions, input)) return { via: "row", rule: r, code: r.code };
    }
    return { via: "fallback", rule: null, code: source.fallbackCode };
  }

  /** Maps and builds the error object (§S13.1). */
  map(input: MapInput, catalogue: ErrorCatalogue, runtime?: Partial<ErrorRuntime>): MapOutcome {
    const r = this.resolve(input);
    if (r.code === null) return { ...r, error: null };
    const entry = catalogue.get(r.code);
    let severity: ErrorSeverity = entry.severity;
    if (r.code >= 1002 && r.code <= 1004 && input.context?.requestType === "manifest") severity = "fatal";
    const extras: { platformCode: string; httpStatus?: number; severity: ErrorSeverity; message: string } = {
      platformCode: input.platformCode,
      severity,
      message: `${input.platformCode} mapped by ${r.rule ? `${r.via} rule ${r.rule.id}` : r.via} to ${entry.name}`,
    };
    if (input.httpStatus !== undefined) extras.httpStatus = input.httpStatus;
    return { ...r, error: new OpenPlayerError(entry, extras, runtime) };
  }
}
