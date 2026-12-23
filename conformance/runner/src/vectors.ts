/**
 * Loading of vectors and their inputs: JSON Schema validation (every schemas/**\/*.schema.json is registered
 * so cross-file references resolve), config $ref resolution with the §S4.2 merge rules, profile references,
 * stream sources and the capability matrices.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => void;

export const VECTOR_SCHEMA_ID = "https://openplayer.dev/schemas/conformance-vector/v1.json";
export const MATRIX_SCHEMA_ID = "https://openplayer.dev/schemas/capability-matrix/v1.json";
export const STREAMS_SCHEMA_ID = "https://openplayer.dev/schemas/streams-catalogue/v1.json";
export const CONFIG_SCHEMA_ID = "https://openplayer.dev/schemas/config/v1.json";

const ANNOTATIONS = ["x-apply", "x-keyed", "x-macros", "x-unit", "x-spec", "x-since", "x-deprecated", "x-enum-descriptions", "x-platforms", "x-locked-by", "x-codegen"];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) {
      if (n === "examples" || n === "node_modules") continue;
      walk(p, out);
    } else out.push(p);
  }
  return out;
}

export interface SchemaSet {
  ajv: Ajv2020;
  docs: Map<string, Record<string, unknown>>;
  problems: string[];
  validator(id: string): ValidateFunction | null;
}

export function loadSchemas(schemasDir: string): SchemaSet {
  const ajv = new Ajv2020({ strict: false, allErrors: true, allowUnionTypes: true });
  addFormats(ajv);
  for (const k of ANNOTATIONS) ajv.addKeyword({ keyword: k });
  const docs = new Map<string, Record<string, unknown>>();
  const problems: string[] = [];
  for (const f of walk(schemasDir).filter((x) => x.endsWith(".schema.json"))) {
    try {
      const d = JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>;
      if (typeof d.$id !== "string") continue;
      docs.set(d.$id, d);
      ajv.addSchema(d);
    } catch (e) {
      problems.push(`${f}: ${(e as Error).message}`);
    }
  }
  const cache = new Map<string, ValidateFunction | null>();
  return {
    ajv,
    docs,
    problems,
    validator(id: string): ValidateFunction | null {
      if (cache.has(id)) return cache.get(id)!;
      let v: ValidateFunction | null = null;
      try {
        v = ajv.getSchema(id) ?? null;
      } catch (e) {
        problems.push(`schema ${id} does not compile: ${(e as Error).message}`);
      }
      cache.set(id, v);
      return v;
    },
  };
}

export function errorsText(v: ValidateFunction): string[] {
  return (v.errors ?? []).slice(0, 10).map((e) => `${e.instancePath || "/"} ${e.message ?? ""}${e.params ? ` ${JSON.stringify(e.params)}` : ""}`);
}

// ---------------------------------------------------------------- §S4.2 merge (same rules as @openplayer/core)

/** Keyed arrays of the configuration (x-keyed in config.schema.json; the §S4.2 list when the schema is missing). */
export function keyedPaths(schemas: SchemaSet): string[][] {
  const out = new Set<string>(["/analytics/sinks", "/overrides", "/plugins", "/ads/schedule/breaks", "/security/trustedKeys"]);
  const root = schemas.docs.get(CONFIG_SCHEMA_ID);
  if (root) {
    const seen = new Set<unknown>();
    const resolve = (ref: string, base: string): [unknown, string] => {
      const [uri, frag = ""] = ref.split("#");
      const docId = uri ? uri : base;
      let cur: unknown = schemas.docs.get(docId);
      for (const t of frag.split("/").filter(Boolean)) cur = isObj(cur) ? cur[decodeURIComponent(t).replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
      return [cur, docId];
    };
    const visit = (node: unknown, docId: string, p: string[], depth: number): void => {
      if (!isObj(node) || depth > 14 || seen.has(node)) return;
      seen.add(node);
      if (node["x-keyed"] === true) out.add("/" + p.join("/"));
      if (typeof node.$ref === "string") {
        const [t, d] = resolve(node.$ref, docId);
        visit(t, d, p, depth + 1);
      }
      for (const k of ["oneOf", "anyOf", "allOf"]) if (Array.isArray(node[k])) for (const b of node[k] as unknown[]) visit(b, docId, p, depth + 1);
      if (isObj(node.properties)) for (const [k, s] of Object.entries(node.properties)) visit(s, docId, [...p, k], depth + 1);
      if (isObj(node.additionalProperties)) visit(node.additionalProperties, docId, [...p, "*"], depth + 1);
      if (isObj(node.items)) visit(node.items, docId, [...p, "*"], depth + 1);
      seen.delete(node);
    };
    visit(root, CONFIG_SCHEMA_ID, [], 0);
  }
  return [...out].map((x) => x.slice(1).split("/"));
}

export function mergeConfig(base: unknown, over: unknown, keyed: string[][], p: string[] = []): unknown {
  if (over === undefined) return structuredClone(base);
  if (isObj(over)) {
    const out: Record<string, unknown> = isObj(base) ? structuredClone(base) : {};
    for (const [k, v] of Object.entries(over)) if (v !== undefined) out[k] = mergeConfig(out[k], v, keyed, [...p, k]);
    return out;
  }
  if (Array.isArray(over) && keyed.some((t) => t.length === p.length && t.every((x, i) => x === "*" || x === p[i]))) {
    const out: unknown[] = Array.isArray(base) ? structuredClone(base) : [];
    for (const el of over) {
      if (!isObj(el) || typeof el.id !== "string") {
        out.push(structuredClone(el));
        continue;
      }
      const idx = out.findIndex((e) => isObj(e) && e.id === el.id);
      if (el.$delete === true) {
        if (idx >= 0) out.splice(idx, 1);
        continue;
      }
      const rest = Object.fromEntries(Object.entries(el).filter(([k]) => k !== "$delete"));
      if (idx >= 0) out[idx] = mergeConfig(out[idx], rest, keyed, [...p, "*"]);
      else out.push(mergeConfig(undefined, rest, keyed, [...p, "*"]));
    }
    return out;
  }
  return structuredClone(over);
}

/** Resolves a vector config: base files by $ref (relative to conformance/, recursively, no cycles), then inline members. */
export function resolveConfig(cfg: unknown, conformanceDir: string, keyed: string[][], chain: string[] = []): Record<string, unknown> {
  if (!isObj(cfg)) return {};
  const { $ref, ...inline } = cfg;
  let base: Record<string, unknown> = {};
  if (typeof $ref === "string") {
    if (!/^configs\/[A-Za-z0-9._/-]+\.json$/.test($ref) || $ref.includes("..")) throw new Error(`config $ref ${$ref} must name configs/<file>.json`);
    if (chain.includes($ref)) throw new Error(`config $ref cycle: ${[...chain, $ref].join(" → ")}`);
    const file = path.join(conformanceDir, $ref);
    if (!existsSync(file)) throw new Error(`config $ref ${$ref} not found`);
    base = resolveConfig(JSON.parse(readFileSync(file, "utf8")), conformanceDir, keyed, [...chain, $ref]);
  }
  return mergeConfig(base, inline, keyed) as Record<string, unknown>;
}

// ---------------------------------------------------------------- vectors

export interface LoadedVector {
  file: string;
  rel: string;
  id: string;
  doc: Record<string, unknown>;
  problems: string[];
  config: Record<string, unknown>;
  profiles: Record<string, unknown>[];
  source: Record<string, unknown> | null;
}

export interface StreamEntry {
  id: string;
  url: string | null;
  status: string;
  format: string;
  title?: string;
}

const FORMAT_TO_TYPE: Record<string, string> = { dash: "dash", "ll-dash": "dash", hls: "hls", "ll-hls": "hls", mss: "mss", progressive: "progressive", "mpegts-udp": "mpegts-udp", rtp: "rtp" };

export function loadStreams(conformanceDir: string, schemas: SchemaSet, problems: string[]): Map<string, StreamEntry> {
  const out = new Map<string, StreamEntry>();
  const file = path.join(conformanceDir, "streams.json");
  if (!existsSync(file)) {
    problems.push("conformance/streams.json not found: stream:<id> sources cannot be resolved");
    return out;
  }
  const doc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const v = schemas.validator(STREAMS_SCHEMA_ID);
  if (v && !v(doc)) problems.push(`conformance/streams.json is invalid: ${errorsText(v).join("; ")}`);
  for (const s of Array.isArray(doc.streams) ? doc.streams : []) if (isObj(s) && typeof s.id === "string") out.set(s.id, s as unknown as StreamEntry);
  return out;
}

export function loadVector(file: string, conformanceDir: string, schemas: SchemaSet, keyed: string[][], streams: Map<string, StreamEntry>): LoadedVector {
  const rel = path.relative(conformanceDir, file).split(path.sep).join("/");
  const out: LoadedVector = { file, rel, id: rel, doc: {}, problems: [], config: {}, profiles: [], source: null };
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    out.problems.push(`not valid JSON: ${(e as Error).message}`);
    return out;
  }
  if (!isObj(doc)) {
    out.problems.push("not a JSON object");
    return out;
  }
  out.doc = doc;
  if (typeof doc.id === "string") out.id = doc.id;
  const v = schemas.validator(VECTOR_SCHEMA_ID);
  if (!v) out.problems.push("schemas/conformance/conformance-vector.schema.json is missing or does not compile");
  else if (!v(doc)) out.problems.push(...errorsText(v).map((e) => `schema: ${e}`));
  const area = rel.split("/")[1];
  if (typeof doc.id === "string" && area && doc.id.split(".")[0] !== area) out.problems.push(`id ${doc.id} does not start with its folder vectors/${area}/`);
  try {
    out.config = resolveConfig(doc.config ?? { version: 1 }, conformanceDir, keyed);
  } catch (e) {
    out.problems.push((e as Error).message);
  }
  const harness = isObj(doc.harness) ? doc.harness : {};
  for (const p of Array.isArray(harness.profiles) ? harness.profiles : []) {
    if (isObj(p) && typeof p.$ref === "string") {
      const f = path.join(conformanceDir, p.$ref);
      if (!/^profiles\/[A-Za-z0-9._-]+\.json$/.test(p.$ref) || !existsSync(f)) out.problems.push(`profile ${p.$ref} not found`);
      else out.profiles.push(JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>);
    } else if (isObj(p)) out.profiles.push(p);
  }
  if (typeof doc.source === "string") {
    const id = doc.source.slice("stream:".length);
    const s = streams.get(id);
    if (!s) out.problems.push(`source ${doc.source} is not in conformance/streams.json`);
    else if (s.status !== "available" && harness.engine !== "scripted") out.problems.push(`source ${doc.source} is still planned (no URL); only the scripted engine can use it`);
    else out.source = { url: s.url ?? `https://streams.openplayer.dev/planned/${id}`, type: FORMAT_TO_TYPE[s.format] ?? "auto", contentId: id, ...(s.title ? { title: s.title } : {}) };
  } else if (isObj(doc.source)) out.source = doc.source;
  return out;
}

// ---------------------------------------------------------------- capability matrices

export interface CapabilityMatrix {
  file: string;
  platform: string;
  package?: string;
  engines: Record<string, { profiles: Record<string, { required?: string[]; optional?: string[] }> }>;
}

export function loadMatrices(dir: string, schemas: SchemaSet, problems: string[]): CapabilityMatrix[] {
  const out: CapabilityMatrix[] = [];
  const v = schemas.validator(MATRIX_SCHEMA_ID);
  for (const f of walk(dir).filter((x) => x.endsWith(".json"))) {
    try {
      const d = JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>;
      if (v && !v(d)) {
        problems.push(`${path.basename(f)} is not a valid capability matrix: ${errorsText(v).join("; ")}`);
        continue;
      }
      out.push({ file: f, ...(d as unknown as Omit<CapabilityMatrix, "file">) });
    } catch (e) {
      problems.push(`${f}: ${(e as Error).message}`);
    }
  }
  return out;
}

/** Matrix selection (§S19.1, HarnessHelloResult): platform + package, else the platform's matrix without package. */
export function selectMatrix(matrices: CapabilityMatrix[], platform: string, pkg: string): CapabilityMatrix | null {
  return matrices.find((m) => m.platform === platform && m.package === pkg) ?? matrices.find((m) => m.platform === platform && m.package === undefined) ?? null;
}
