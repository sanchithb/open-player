/**
 * JSON helpers: plain-object test, deep clone and deep equality with JSON semantics, RFC 6901 JSON Pointers,
 * and RFC 8785 JSON Canonicalization (JCS) used for proof hashes (§S7.13) and signing (§S7.3).
 */
import type { JsonValue } from "../types.js";

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
}

/** Deep clone of a JSON-compatible value; `undefined` members are dropped. */
export function deepClone<T>(v: T): T {
  if (Array.isArray(v)) return v.map((x) => deepClone(x)) as T;
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = deepClone(x);
    return out as T;
  }
  return v;
}

/** Deep equality with JSON semantics: arrays are ordered, object member order is irrelevant. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return a === b || (Number.isNaN(a) && Number.isNaN(b));
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- JSON Pointer (RFC 6901)

export function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** Splits a JSON Pointer into unescaped reference tokens. "" → []. */
export function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) throw new Error(`invalid JSON Pointer: ${pointer}`);
  return pointer.slice(1).split("/").map(unescapePointerToken);
}

export function formatPointer(tokens: readonly string[]): string {
  return tokens.map((t) => "/" + escapePointerToken(t)).join("");
}

/** Reads the value at a pointer; returns undefined when any step is missing. */
export function getAtPointer(doc: unknown, pointer: string | readonly string[]): unknown {
  const tokens = typeof pointer === "string" ? parsePointer(pointer) : pointer;
  let cur: unknown = doc;
  for (const t of tokens) {
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9][0-9]*)$/.test(t)) return undefined;
      cur = cur[Number(t)];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, t)) return undefined;
      cur = cur[t];
    } else {
      return undefined;
    }
  }
  return cur;
}

/** Sets a value at a pointer, creating intermediate objects. Mutates `doc`. */
export function setAtPointer(doc: Record<string, unknown>, pointer: string, value: unknown): void {
  const tokens = parsePointer(pointer);
  if (tokens.length === 0) throw new Error("cannot set the document root");
  let cur: Record<string, unknown> | unknown[] = doc;
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i]!;
    const next: unknown = Array.isArray(cur) ? cur[Number(t)] : cur[t];
    if (isPlainObject(next) || Array.isArray(next)) {
      cur = next;
    } else {
      const created: Record<string, unknown> = {};
      if (Array.isArray(cur)) cur[Number(t)] = created;
      else cur[t] = created;
      cur = created;
    }
  }
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(cur)) cur[Number(last)] = value;
  else cur[last] = value;
}

/** True when `ancestor` equals `pointer` or is a prefix of it at a token boundary. */
export function pointerCovers(ancestor: string, pointer: string): boolean {
  return ancestor === "" || pointer === ancestor || pointer.startsWith(ancestor + "/");
}

// ---------------------------------------------------------------- JCS (RFC 8785)

/** RFC 8785 canonical JSON text: members sorted by UTF-16 code units, ES number serialisation, no whitespace. */
export function canonicalize(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("JCS: non-finite number");
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalize(v === undefined ? null : v)).join(",") + "]";
  if (isPlainObject(value)) {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
  }
  throw new Error(`JCS: unsupported value of type ${typeof value}`);
}

export function asJson(v: unknown): JsonValue {
  return deepClone(v) as JsonValue;
}
