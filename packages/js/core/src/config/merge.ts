/**
 * Layer merge rules (§S4.2):
 *  - objects deep-merge;
 *  - scalars (null included) and arrays replace;
 *  - arrays documented as keyed (x-keyed in the schema: analytics.sinks, overrides, plugins,
 *    ads.schedule.breaks, security.trustedKeys) merge by element `id`: an element whose id exists in the
 *    lower layer is deep-merged into it (keeping its position), a new id is appended in layer order, and
 *    `{ "id": "x", "$delete": true }` removes the entry (a no-op when absent). `$delete` members never
 *    appear in a merged result; elements without a string id are appended.
 *  - a member whose value is undefined is ignored (it cannot occur in JSON).
 * The inputs are never mutated.
 */
import { deepClone, isPlainObject } from "../util/json.js";

export class KeyedPaths {
  private readonly templates: string[][];

  /** @param templates JSON Pointer templates of keyed arrays; "*" matches any single token. */
  constructor(templates: Iterable<string>) {
    this.templates = [...templates].map((t) => (t === "" ? [] : t.slice(1).split("/")));
  }

  matches(path: readonly string[]): boolean {
    return this.templates.some((t) => t.length === path.length && t.every((tok, i) => tok === "*" || tok === path[i]));
  }
}

function mergeValue(base: unknown, over: unknown, path: string[], keyed: KeyedPaths): unknown {
  if (over === undefined) return deepClone(base);
  if (isPlainObject(over)) {
    const out: Record<string, unknown> = isPlainObject(base) ? deepClone(base) : {};
    for (const [k, v] of Object.entries(over)) {
      if (v === undefined) continue;
      out[k] = mergeValue(out[k], v, [...path, k], keyed);
    }
    return out;
  }
  if (Array.isArray(over)) {
    if (keyed.matches(path)) return mergeKeyed(Array.isArray(base) ? base : [], over, path, keyed);
    return deepClone(over);
  }
  return over;
}

function mergeKeyed(base: readonly unknown[], over: readonly unknown[], path: string[], keyed: KeyedPaths): unknown[] {
  const out: unknown[] = base.map((e) => deepClone(e));
  const elementPath = [...path, "*"];
  for (const el of over) {
    if (!isPlainObject(el) || typeof el.id !== "string") {
      out.push(mergeValue(undefined, el, elementPath, keyed));
      continue;
    }
    const idx = out.findIndex((e) => isPlainObject(e) && e.id === el.id);
    if (el.$delete === true) {
      if (idx >= 0) out.splice(idx, 1);
      continue;
    }
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(el)) if (k !== "$delete") rest[k] = v;
    if (idx >= 0) out[idx] = mergeValue(out[idx], rest, elementPath, keyed);
    else out.push(mergeValue(undefined, rest, elementPath, keyed));
  }
  return out;
}

/** Merges `layer` over `base` (both config documents or fragments) and returns a new document. */
export function mergeLayer(base: Record<string, unknown>, layer: Record<string, unknown>, keyed: KeyedPaths): Record<string, unknown> {
  return mergeValue(base, layer, [], keyed) as Record<string, unknown>;
}

/** Merges the layers left to right (lowest precedence first). */
export function mergeAll(layers: ReadonlyArray<Record<string, unknown> | undefined | null>, keyed: KeyedPaths): Record<string, unknown> {
  let out: Record<string, unknown> = {};
  for (const l of layers) if (l) out = mergeLayer(out, l, keyed);
  return out;
}

/** Normalises one layer on its own (drops $delete entries of keyed arrays, clones). */
export function normaliseLayer(layer: Record<string, unknown>, keyed: KeyedPaths): Record<string, unknown> {
  return mergeLayer({}, layer, keyed);
}
