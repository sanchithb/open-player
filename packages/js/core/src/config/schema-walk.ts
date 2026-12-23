/**
 * Reads the annotations of the configuration schema (schemas/config.schema.json) that drive the config
 * module: `default` values (precedence layer 1, §S4.2), `x-keyed` arrays (merged by id, §S4.2) and `x-apply`
 * classes (§S4.6). The schema documents are supplied by the caller (no file access in the core).
 */
import { deepClone, formatPointer, isPlainObject, parsePointer } from "../util/json.js";

export type SchemaNode = Record<string, unknown> | boolean;

/** Holds schema documents by their $id and resolves $ref values (absolute URI + fragment, or "#/..."). */
export class SchemaRegistry {
  private readonly docs = new Map<string, Record<string, unknown>>();

  constructor(documents: Iterable<unknown> = []) {
    for (const d of documents) this.add(d);
  }

  add(doc: unknown): void {
    if (!isPlainObject(doc) || typeof doc.$id !== "string") throw new Error("schema document without $id");
    this.docs.set(doc.$id, doc);
  }

  has(id: string): boolean {
    return this.docs.has(id);
  }

  get(id: string): Record<string, unknown> | undefined {
    return this.docs.get(id);
  }

  /** Resolves `ref` relative to the document `baseId`; returns the target node and the id of its document. */
  resolve(ref: string, baseId: string): { node: SchemaNode; docId: string } | undefined {
    const hash = ref.indexOf("#");
    const uri = hash >= 0 ? ref.slice(0, hash) : ref;
    const fragment = hash >= 0 ? ref.slice(hash + 1) : "";
    const docId = uri === "" ? baseId : uri;
    const doc = this.docs.get(docId);
    if (!doc) return undefined;
    let cur: unknown = doc;
    for (const t of parsePointer(decodeURIComponent(fragment))) {
      if (!isPlainObject(cur)) return undefined;
      cur = cur[t];
    }
    if (cur === undefined) return undefined;
    return { node: cur as SchemaNode, docId };
  }
}

/** One schema location: a node plus the id of the document it belongs to (needed for relative refs). */
interface Located {
  node: Record<string, unknown>;
  docId: string;
}

/** Expands $ref chains and allOf members into the list of nodes that apply at one instance location. */
function expand(reg: SchemaRegistry, node: unknown, docId: string, depth = 0): Located[] {
  if (!isPlainObject(node) || depth > 32) return [];
  const out: Located[] = [{ node, docId }];
  if (typeof node.$ref === "string") {
    const r = reg.resolve(node.$ref, docId);
    if (r) out.push(...expand(reg, r.node, r.docId, depth + 1));
  }
  if (Array.isArray(node.allOf)) for (const m of node.allOf) out.push(...expand(reg, m, docId, depth + 1));
  return out;
}

/** Adds the expanded oneOf/anyOf branches of every location (recursively, bounded). */
function withBranches(reg: SchemaRegistry, locs: Located[], depth = 0): Located[] {
  if (depth > 4) return locs;
  const out = [...locs];
  for (const l of locs) {
    for (const key of ["oneOf", "anyOf"] as const) {
      const list = l.node[key];
      if (!Array.isArray(list)) continue;
      for (const b of list) out.push(...withBranches(reg, expand(reg, b, l.docId), depth + 1));
    }
  }
  return out;
}

const INDEX = /^(0|[1-9][0-9]*)$/;

/** Locations that describe the member `token` ("*" = any map value or array item) of the given locations. */
function children(reg: SchemaRegistry, locs: Located[], token: string, branches: boolean): Located[] {
  const out: Located[] = [];
  for (const l of branches ? withBranches(reg, locs) : locs) {
    const n = l.node;
    const props = isPlainObject(n.properties) ? n.properties : undefined;
    if (token !== "*" && props && props[token] !== undefined) {
      out.push(...expand(reg, props[token], l.docId));
      continue;
    }
    if (isPlainObject(n.patternProperties)) {
      for (const [p, s] of Object.entries(n.patternProperties)) {
        if (token === "*" || new RegExp(p, "u").test(token)) out.push(...expand(reg, s, l.docId));
      }
    }
    if (isPlainObject(n.additionalProperties)) out.push(...expand(reg, n.additionalProperties, l.docId));
    if (isPlainObject(n.items) && (token === "*" || INDEX.test(token))) out.push(...expand(reg, n.items, l.docId));
  }
  return out;
}

function rootLocs(reg: SchemaRegistry, rootId: string): Located[] {
  const root = reg.get(rootId);
  if (!root) throw new Error(`schema ${rootId} is not registered`);
  return expand(reg, root, rootId);
}

/**
 * Builds the layer-1 document from `default` annotations (§S4.2 layer 1) with the semantics of JSON Schema
 * validators that fill defaults (Ajv useDefaults), so every implementation derives the same document:
 * starting from {}, a missing property whose own schema (the subschema under `properties`, not a $ref
 * target) carries `default` receives a copy of it; then the defaults of the properties of every object that
 * now exists are filled the same way, following $ref and allOf (but not oneOf/anyOf). An object property
 * without its own `default` is not created, even when its members have defaults.
 */
export function extractDefaults(reg: SchemaRegistry, rootId: string): Record<string, unknown> {
  const doc: Record<string, unknown> = {};
  const fill = (obj: Record<string, unknown>, locs: Located[], depth: number): void => {
    if (depth > 24) return;
    const props = new Map<string, Located[]>();
    for (const l of locs) {
      if (!isPlainObject(l.node.properties)) continue;
      for (const [name, sub] of Object.entries(l.node.properties)) {
        if (obj[name] === undefined && isPlainObject(sub) && sub.default !== undefined) obj[name] = deepClone(sub.default);
        if (!props.has(name)) props.set(name, []);
        props.get(name)!.push(...expand(reg, sub, l.docId));
      }
    }
    for (const [name, subLocs] of props) {
      const v = obj[name];
      if (isPlainObject(v)) fill(v, subLocs, depth + 1);
    }
  };
  fill(doc, rootLocs(reg, rootId), 0);
  return doc;
}

/** Pointer templates ("*" = any array element or map key) of arrays annotated x-keyed: true (§S4.2). */
export function collectKeyedPaths(reg: SchemaRegistry, rootId: string): Set<string> {
  const found = new Set<string>();
  const seen = new Set<string>();
  const walk = (locs: Located[], path: string[], depth: number): void => {
    if (depth > 16 || locs.length === 0) return;
    const sig = path.join("\u0000");
    if (seen.has(sig)) return;
    seen.add(sig);
    const all = withBranches(reg, locs);
    const names = new Set<string>();
    let wild = false;
    for (const l of all) {
      if (l.node["x-keyed"] === true) found.add(formatPointer(path));
      if (isPlainObject(l.node.properties)) for (const k of Object.keys(l.node.properties)) names.add(k);
      if (isPlainObject(l.node.additionalProperties) || isPlainObject(l.node.items) || isPlainObject(l.node.patternProperties)) wild = true;
    }
    for (const k of names) walk(children(reg, locs, k, true), [...path, k], depth + 1);
    if (wild) walk(children(reg, locs, "*", true), [...path, "*"], depth + 1);
  };
  walk(rootLocs(reg, rootId), [], 0);
  return found;
}

export type ApplyClass = "hot" | "next-load" | "restart";

/**
 * x-apply class of the value at `pointer` (§S4.6): the nearest x-apply annotation on the path from the root
 * (annotations are inherited by descendants). Members unknown to the schema inherit from their nearest known
 * ancestor. Returns undefined when no node on the path is annotated.
 */
export function applyClassAt(reg: SchemaRegistry, rootId: string, pointer: string): ApplyClass | undefined {
  let locs = rootLocs(reg, rootId);
  let found: ApplyClass | undefined;
  const pick = (ls: Located[]): void => {
    for (const l of withBranches(reg, ls)) {
      const a = l.node["x-apply"];
      if (a === "hot" || a === "next-load" || a === "restart") {
        found = a;
        return;
      }
    }
  };
  pick(locs);
  for (const token of parsePointer(pointer)) {
    const next = children(reg, locs, token, true);
    if (next.length === 0) break;
    locs = next;
    pick(locs);
  }
  return found;
}

/** Keyed arrays named by the spec (§S4.2); used when no schema is available. */
export const SPEC_KEYED_PATHS: readonly string[] = [
  "/analytics/sinks",
  "/overrides",
  "/plugins",
  "/ads/schedule/breaks",
  "/security/trustedKeys",
];
