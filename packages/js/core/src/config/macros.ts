/**
 * Macro expansion (§S4.5, Appendix C6/C16).
 *
 * Grammar: `${` name `}` or `${` name `|` rest `}`; `$${` produces a literal `${`. The macro body ends at the
 * first `}` (nested macros are not expanded). Names are <namespace>.<key> (letters, digits, _), token:<provider>
 * or one of the generators random, nonce, uuid. After the first `|`, segments equal to a filter name are
 * filters, applied left to right; the first segment that is not a filter name starts the fallback, which is
 * the rest of the body verbatim (it may itself contain `|`). The fallback is used, verbatim and without
 * filters or URL encoding, when the value is missing or empty; `${host.ifa|}` yields "".
 *
 * Exact rules chosen where the spec is silent (see conformance/README.md "Spec decisions"):
 *  - missing value (unknown key, absent value, null) without fallback → 7004; an empty string without a
 *    fallback is a resolved empty value (filters still apply);
 *  - inside a URL the final value is percent-encoded once as a URI component (RFC 3986 unreserved kept)
 *    unless the chain contains `raw` or an explicit `urlencode` (which then is not repeated);
 *  - identifier macros (user.id, user.profileId, user.subscriberId, user.householdId, device.id,
 *    session.id) in any part of a URL raise 7004 unless the chain contains `sha256`, whether or not the
 *    value is present;
 *  - namespaces subscriber and overlay resolve only in overlay text, challenge only in DRM request
 *    templates; elsewhere they are unresolved (7004);
 *  - an unterminated `${` or an invalid name is unresolved (7004), so a malformed template never sends;
 *  - generators always use the platform CSPRNG, even when a seed is injected, so request building never
 *    shifts the seeded draw order of §S7.7/§S7.8; random is a decimal unsigned 32-bit integer, nonce 16
 *    random bytes in base64url, uuid a lower-case UUID version 4;
 *  - token providers are called once per distinct provider per request, with ctx.url = the request URL
 *    expanded with every non-token macro and the token macros left as written; a provider that rejects or
 *    takes longer than 5 s raises 7009 (the fallback is not used); a provider that returns "" uses the
 *    fallback when there is one;
 *  - numbers are written in the shortest round-trip form (ECMAScript Number::toString), booleans as
 *    true/false, user.groups as the groups joined with ",".
 */
import type { Sha256 } from "../types.js";
import { base64url, encodeUriComponentStrict, toHex, utf8Encode } from "../util/encoding.js";

export const FILTERS = ["urlencode", "raw", "sha256", "base64url", "lower", "upper"] as const;
export type MacroFilter = (typeof FILTERS)[number];

export const IDENTIFIER_MACROS: readonly string[] = [
  "user.id", "user.profileId", "user.subscriberId", "user.householdId", "device.id", "session.id",
];

export const GENERATORS: readonly string[] = ["random", "nonce", "uuid"];

const NAME_RE = /^(?:[A-Za-z0-9_]+\.[A-Za-z0-9_]+|token:[A-Za-z0-9_.-]+|random|nonce|uuid)$/;

export type TemplatePart =
  | { kind: "text"; text: string }
  | { kind: "macro"; raw: string; name: string; filters: MacroFilter[]; fallback?: string; valid: boolean };

/** Splits a template into literal text and macros. Never throws. */
export function parseTemplate(template: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let text = "";
  let i = 0;
  while (i < template.length) {
    if (template.startsWith("$${", i)) {
      text += "${";
      i += 3;
      continue;
    }
    if (template.startsWith("${", i)) {
      const end = template.indexOf("}", i + 2);
      if (text) parts.push({ kind: "text", text });
      text = "";
      if (end < 0) {
        parts.push({ kind: "macro", raw: template.slice(i), name: template.slice(i + 2), filters: [], valid: false });
        break;
      }
      const body = template.slice(i + 2, end);
      parts.push(parseMacroBody(template.slice(i, end + 1), body));
      i = end + 1;
      continue;
    }
    text += template[i];
    i++;
  }
  if (text) parts.push({ kind: "text", text });
  return parts;
}

function parseMacroBody(raw: string, body: string): TemplatePart {
  const bar = body.indexOf("|");
  const name = bar < 0 ? body : body.slice(0, bar);
  const filters: MacroFilter[] = [];
  let fallback: string | undefined;
  if (bar >= 0) {
    let rest = body.slice(bar + 1);
    for (;;) {
      const next = rest.indexOf("|");
      const seg = next < 0 ? rest : rest.slice(0, next);
      if ((FILTERS as readonly string[]).includes(seg)) {
        filters.push(seg as MacroFilter);
        if (next < 0) break;
        rest = rest.slice(next + 1);
        continue;
      }
      fallback = rest;
      break;
    }
  }
  const part: TemplatePart = { kind: "macro", raw, name, filters, valid: NAME_RE.test(name) };
  if (fallback !== undefined) part.fallback = fallback;
  return part;
}

/** True when the template contains at least one macro. */
export function hasMacros(template: string): boolean {
  return parseTemplate(template).some((p) => p.kind === "macro");
}

/** Names of the token providers referenced by a template. */
export function tokenNames(template: string): string[] {
  const out: string[] = [];
  for (const p of parseTemplate(template)) {
    if (p.kind === "macro" && p.valid && p.name.startsWith("token:")) {
      const n = p.name.slice(6);
      if (!out.includes(n)) out.push(n);
    }
  }
  return out;
}

export type MacroErrorReason = "unresolved" | "identifier-in-url" | "invalid-macro" | "namespace-not-allowed" | "token-failed";

export class MacroError extends Error {
  constructor(
    readonly code: 7004 | 7009,
    readonly reason: MacroErrorReason,
    readonly macro: string,
    message: string,
  ) {
    super(message);
  }
}

/** Values of the static namespaces; each namespace is a flat map key → value. */
export type MacroValues = Partial<Record<string, Record<string, string | number | boolean | null | undefined | readonly string[]>>>;

export interface MacroRuntime {
  sha256: Sha256;
  /** Platform CSPRNG. */
  randomBytes: (n: number) => Uint8Array;
  /** Wall-clock epoch milliseconds (virtual under the harness). */
  wallNow: () => number;
  /** YYYY-MM-DD of an instant in the device time zone; defaults to UTC. */
  localDate?: (epochMs: number) => string;
}

export interface ExpandContext {
  kind: "url" | "text";
  /** Overlay text may use subscriber.* and overlay.*. */
  overlayText?: boolean;
  /** DRM request templates may use challenge.*. */
  drmTemplate?: boolean;
  values: MacroValues;
  /** Token values already obtained for this request, by provider name. */
  tokens?: Readonly<Record<string, string>>;
  /** Leave token macros as written (used to build ctx.url for providers). */
  keepTokens?: boolean;
}

const pad = (n: number, w = 2): string => String(n).padStart(w, "0");

function isoMillis(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}Z`;
}

function stringify(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) return v.map((x) => String(x)).join(",");
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : undefined;
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
}

function uuidV4(bytes: Uint8Array): string {
  const b = Uint8Array.from(bytes);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = toHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function lookup(name: string, ctx: ExpandContext, rt: MacroRuntime): { value: string | undefined; allowed: boolean } {
  if (name === "random") {
    const b = rt.randomBytes(4);
    return { value: String(((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0), allowed: true };
  }
  if (name === "nonce") return { value: base64url(rt.randomBytes(16)), allowed: true };
  if (name === "uuid") return { value: uuidV4(rt.randomBytes(16)), allowed: true };
  const dot = name.indexOf(".");
  const ns = name.slice(0, dot);
  const key = name.slice(dot + 1);
  if ((ns === "subscriber" || ns === "overlay") && !ctx.overlayText) return { value: undefined, allowed: false };
  if (ns === "challenge" && !ctx.drmTemplate) return { value: undefined, allowed: false };
  if (ns === "time") {
    const now = rt.wallNow();
    if (key === "now") return { value: isoMillis(now), allowed: true };
    if (key === "epochMs") return { value: String(Math.floor(now)), allowed: true };
    if (key === "date") return { value: rt.localDate ? rt.localDate(now) : isoMillis(now).slice(0, 10), allowed: true };
    return { value: undefined, allowed: true };
  }
  const table = ctx.values[ns];
  if (!table || !Object.prototype.hasOwnProperty.call(table, key)) return { value: undefined, allowed: true };
  return { value: stringify(table[key]), allowed: true };
}

async function applyFilters(value: string, filters: readonly MacroFilter[], rt: MacroRuntime): Promise<string> {
  let v = value;
  for (const f of filters) {
    switch (f) {
      case "sha256": v = toHex(await rt.sha256(utf8Encode(v))); break;
      case "base64url": v = base64url(utf8Encode(v)); break;
      case "lower": v = v.toLowerCase(); break;
      case "upper": v = v.toUpperCase(); break;
      case "urlencode": v = encodeUriComponentStrict(v); break;
      case "raw": break;
    }
  }
  return v;
}

/** Checks the identifier rule for a URL template without resolving anything (§S4.5, §S17.5). */
export function identifierViolations(template: string): string[] {
  const out: string[] = [];
  for (const p of parseTemplate(template)) {
    if (p.kind === "macro" && IDENTIFIER_MACROS.includes(p.name) && !p.filters.includes("sha256")) out.push(p.raw);
  }
  return out;
}

/** Expands one template. Throws MacroError (7004) when a macro cannot be resolved. */
export async function expandTemplate(template: string, ctx: ExpandContext, rt: MacroRuntime): Promise<string> {
  let out = "";
  for (const part of parseTemplate(template)) {
    if (part.kind === "text") {
      out += part.text;
      continue;
    }
    if (!part.valid) throw new MacroError(7004, "invalid-macro", part.raw, `invalid macro ${part.raw}`);
    if (ctx.kind === "url" && IDENTIFIER_MACROS.includes(part.name) && !part.filters.includes("sha256")) {
      throw new MacroError(7004, "identifier-in-url", part.raw, `identifier macro ${part.raw} in a URL must be hashed with |sha256`);
    }
    let value: string | undefined;
    if (part.name.startsWith("token:")) {
      if (ctx.keepTokens) {
        out += part.raw;
        continue;
      }
      value = ctx.tokens?.[part.name.slice(6)];
    } else {
      const r = lookup(part.name, ctx, rt);
      if (!r.allowed) throw new MacroError(7004, "namespace-not-allowed", part.raw, `macro ${part.raw} is not available in this context`);
      value = r.value;
    }
    if (value === undefined || value === "") {
      if (part.fallback !== undefined) {
        out += part.fallback;
        continue;
      }
      if (value === undefined) throw new MacroError(7004, "unresolved", part.raw, `macro ${part.raw} is unresolved`);
    }
    let v = await applyFilters(value, part.filters, rt);
    if (ctx.kind === "url" && !part.filters.includes("raw") && !part.filters.includes("urlencode")) v = encodeUriComponentStrict(v);
    out += v;
  }
  return out;
}

/**
 * A host token provider (§S2.1 CreateOptions.tokenProviders). `refresh` is true when the player asks again after a
 * 401/403 from a license server (§S6.4 step 5): the provider must not return a cached token.
 */
export type TokenProvider = (ctx: { purpose: string; url: string; contentId?: string; keySystem?: string; refresh?: boolean }) => Promise<string>;

export interface RequestTemplate {
  url: string;
  headers?: Readonly<Record<string, string>>;
  /** Body template (text); bodies that are not templates are passed by the caller unchanged. */
  body?: string;
  /** Further text templates expanded with the same tokens (the string values of a JSON body template). */
  texts?: readonly string[];
}

export interface ExpandedRequest {
  url: string;
  headers: Record<string, string>;
  body?: string;
  /** The `texts` templates, expanded in order. */
  texts?: string[];
  /** Provider names called, in call order. */
  tokensUsed: string[];
}

export interface RequestExpandOptions {
  purpose: string;
  values: MacroValues;
  contentId?: string;
  keySystem?: string;
  drmTemplate?: boolean;
  tokenProviders?: Readonly<Record<string, TokenProvider>>;
  /** Passed to the providers as ctx.refresh (the retry after a 401/403, §S6.4 step 5). */
  refresh?: boolean;
  /** Timer for the 5 s provider timeout; omit to disable the timeout. */
  timeout?: (ms: number) => Promise<void>;
  tokenTimeoutMs?: number;
}

/**
 * Builds a request from templates (§S4.5): URL macros are percent-encoded, header and body macros are inserted
 * unchanged. Order: (1) identifier check of the URL; (2) every non-token macro of the URL is expanded, token
 * macros kept, giving ctx.url; (3) each distinct provider is awaited once; (4) URL, headers and body are
 * expanded with the token values. Any MacroError means the request must not be sent.
 */
export async function expandRequest(tpl: RequestTemplate, opts: RequestExpandOptions, rt: MacroRuntime): Promise<ExpandedRequest> {
  const ids = identifierViolations(tpl.url);
  if (ids.length > 0) throw new MacroError(7004, "identifier-in-url", ids[0]!, `identifier macro ${ids[0]!} in a URL must be hashed with |sha256`);
  const names: string[] = [];
  for (const t of [tpl.url, ...Object.values(tpl.headers ?? {}), tpl.body ?? "", ...(tpl.texts ?? [])]) for (const n of tokenNames(t)) if (!names.includes(n)) names.push(n);
  const ctxUrl = await expandTemplate(tpl.url, { kind: "url", values: opts.values, keepTokens: true, drmTemplate: opts.drmTemplate ?? false }, rt);
  const tokens: Record<string, string> = {};
  for (const n of names) {
    const provider = opts.tokenProviders?.[n];
    if (!provider) continue;
    const ctx: { purpose: string; url: string; contentId?: string; keySystem?: string; refresh?: boolean } = { purpose: opts.purpose, url: ctxUrl };
    if (opts.contentId !== undefined) ctx.contentId = opts.contentId;
    if (opts.keySystem !== undefined) ctx.keySystem = opts.keySystem;
    if (opts.refresh === true) ctx.refresh = true;
    try {
      const call = provider(ctx);
      const timeoutMs = opts.tokenTimeoutMs ?? 5000;
      const v = opts.timeout
        ? await Promise.race([call, opts.timeout(timeoutMs).then(() => Promise.reject(new Error(`token provider ${n} timed out after ${timeoutMs} ms`)))])
        : await call;
      if (typeof v !== "string") throw new Error(`token provider ${n} returned ${typeof v}`);
      tokens[n] = v;
    } catch (e) {
      throw new MacroError(7009, "token-failed", `\${token:${n}}`, e instanceof Error ? e.message : String(e));
    }
  }
  const base: Omit<ExpandContext, "kind"> = { values: opts.values, tokens, drmTemplate: opts.drmTemplate ?? false };
  const url = await expandTemplate(tpl.url, { ...base, kind: "url" }, rt);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(tpl.headers ?? {})) headers[k] = await expandTemplate(v, { ...base, kind: "text" }, rt);
  const out: ExpandedRequest = { url, headers, tokensUsed: names.filter((n) => n in tokens) };
  if (tpl.body !== undefined) out.body = await expandTemplate(tpl.body, { ...base, kind: "text" }, rt);
  if (tpl.texts !== undefined) {
    out.texts = [];
    for (const t of tpl.texts) out.texts.push(await expandTemplate(t, { ...base, kind: "text" }, rt));
  }
  return out;
}
