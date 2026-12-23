// TypeScript emitter: type-only modules. Member names are the JSON names verbatim, so a decoded
// document is exactly JSON.parse output and encoding is JSON.stringify.
import path from "node:path";
import { blockComment, declsBySchema, docLines, headerLine, schemaRelOf } from "./emit-common.mjs";
import { refsOf } from "./ir.mjs";
import { isJsIdentifier } from "./naming.mjs";

const JSON_FILE = "json";

function tsType(t, ctx) {
  switch (t.k) {
    case "string":
    case "integer":
    case "number":
    case "boolean":
      if (t.literals) return t.literals.map((v) => JSON.stringify(v)).join(" | ");
      return t.k === "integer" ? "number" : t.k;
    case "json":
      ctx.json.add("JsonValue");
      return "JsonValue";
    case "jsonObject":
      ctx.json.add("JsonObject");
      return "JsonObject";
    case "ref":
      ctx.refs.add(t.name);
      return t.name;
    case "array": {
      const inner = tsType(t.items, ctx);
      return /[|&\s]/.test(inner) ? `Array<${inner}>` : `${inner}[]`;
    }
    case "map":
      return `{ [key: string]: ${tsType(t.values, ctx)} }`;
    case "nullable":
      return `${tsType(t.inner, ctx)} | null`;
    default:
      throw new Error(`typescript: unknown type ${t.k}`);
  }
}

const propKey = (name) => (isJsIdentifier(name) ? name : JSON.stringify(name));

function emitDecl(d, ctx) {
  const out = [];
  const deprecated = d.doc?.deprecated ? [`@deprecated ${d.doc.deprecated}`] : [];
  const doc = docLines(d.doc, { includeDeprecated: false });
  const comment = (lines, indent = "", extra = []) => blockComment(lines, indent, extra);
  if (d.kind === "object") {
    out.push(...comment(doc, "", [...(doc.length && deprecated.length ? [""] : []), ...deprecated]));
    out.push(`export interface ${d.name} {`);
    for (const p of d.properties) {
      const pd = docLines(p.doc, { includeDeprecated: false });
      const pdep = p.doc?.deprecated ? [`@deprecated ${p.doc.deprecated}`] : [];
      out.push(...comment(pd, "  ", [...(pd.length && pdep.length ? [""] : []), ...pdep]));
      out.push(`  ${propKey(p.jsonName)}${p.required ? "" : "?"}: ${tsType(p.type, ctx)};`);
    }
    if (d.additional) {
      const valueType = tsType(d.additional, ctx);
      const known = d.properties.map((p) => p.jsonName);
      if (d.additionalKeyPrefix && !known.some((k) => k.startsWith(d.additionalKeyPrefix))) {
        out.push(`  /** Extension members whose names start with "${d.additionalKeyPrefix}". */`);
        out.push(`  [key: \`${d.additionalKeyPrefix}\${string}\`]: ${valueType};`);
      } else if (d.properties.length === 0) {
        out.push(`  [key: string]: ${valueType};`);
      } else {
        out.push(`  /** Members not declared by the schema (type ${valueType.replace(/\*\//g, "")}). */`);
        out.push(`  [key: string]: unknown;`);
      }
    }
    out.push(`}`);
  } else if (d.kind === "enum") {
    const lines = [...doc];
    const described = d.values.filter((v) => v.doc?.description);
    if (described.length) {
      if (lines.length) lines.push("");
      for (const v of described) lines.push(`- \`${JSON.stringify(v.value)}\`: ${v.doc.description}`);
    }
    out.push(...comment(lines, "", deprecated));
    out.push(`export type ${d.name} = ${d.values.map((v) => JSON.stringify(v.value)).join(" | ")};`);
  } else if (d.kind === "union") {
    const lines = [...doc];
    if (d.tag) {
      if (lines.length) lines.push("");
      lines.push(`Tagged union: the member "${d.tag}" selects the variant.`);
    }
    out.push(...comment(lines, "", deprecated));
    out.push(`export type ${d.name} = ${d.members.map((m) => tsType(m.type, ctx)).join(" | ")};`);
  } else if (d.kind === "alias") {
    out.push(...comment(doc, "", deprecated));
    out.push(`export type ${d.name} = ${tsType(d.target, ctx)};`);
  } else throw new Error(`typescript: unknown declaration kind ${d.kind}`);
  return out;
}

const JSON_SUPPORT = (header) => `// ${header}

/** Any JSON value (RFC 8259): what JSON.parse returns. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** A JSON object with arbitrary members (open extension points, raw payloads). */
export type JsonObject = { [key: string]: JsonValue };
`;

/**
 * @param ir     IR from buildIR
 * @param target { outDir, indexFile } (repo-relative)
 * @param meta   { manifestRel }
 * @returns Map<repo-relative path, content>
 */
export function emitTypeScript(ir, target, meta) {
  const files = new Map();
  const homeOf = (name) => ir.decls.get(name).home;
  for (const [schema, decls] of declsBySchema(ir)) {
    const ctx = { json: new Set(), refs: new Set() };
    const body = [];
    for (const d of decls) {
      body.push(...emitDecl(d, ctx), "");
    }
    const imports = [];
    if (ctx.json.size) imports.push(`import type { ${[...ctx.json].sort().join(", ")} } from "./${JSON_FILE}.js";`);
    const foreign = new Map();
    for (const r of ctx.refs) {
      const h = homeOf(r);
      if (h === schema) continue;
      if (!foreign.has(h)) foreign.set(h, new Set());
      foreign.get(h).add(r);
    }
    for (const h of [...foreign.keys()].sort()) imports.push(`import type { ${[...foreign.get(h)].sort().join(", ")} } from "./${h}.js";`);
    const text = [`// ${headerLine(schemaRelOf(ir, schema))}`, "", ...(imports.length ? [...imports, ""] : []), ...body].join("\n").replace(/\n+$/, "\n");
    files.set(`${target.outDir}/${schema}.ts`, text);
  }
  files.set(`${target.outDir}/${JSON_FILE}.ts`, JSON_SUPPORT(headerLine(meta.manifestRel)));
  if (target.indexFile) {
    let relDir = path.posix.relative(path.posix.dirname(target.indexFile), target.outDir);
    relDir = relDir === "" ? "." : relDir.startsWith(".") ? relDir : `./${relDir}`;
    const modules = [JSON_FILE, ...[...declsBySchema(ir).keys()]];
    const lines = [`// ${headerLine(meta.manifestRel)}`, ""];
    for (const m of modules) lines.push(`export type * from "${relDir}/${m}.js";`);
    lines.push("");
    lines.push("/** A generated schema: its name (file stem), $id and root type name (null when it has no root type). */");
    lines.push("export interface SchemaInfo {");
    lines.push("  readonly name: string;");
    lines.push("  readonly id: string;");
    lines.push("  readonly rootType: string | null;");
    lines.push("}");
    lines.push("");
    lines.push("/** Every schema the types were generated from, in file-name order. */");
    lines.push("export const schemaRegistry: readonly SchemaInfo[] = [");
    for (const r of ir.roots) lines.push(`  { name: ${JSON.stringify(r.name)}, id: ${JSON.stringify(r.id)}, rootType: ${JSON.stringify(r.rootType)} },`);
    lines.push("];");
    files.set(target.indexFile, lines.join("\n") + "\n");
  }
  void refsOf;
  return files;
}
