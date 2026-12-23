// Loads a directory of OpenPlayer JSON Schemas (schemas/README.md): the schemas, their examples and
// the data files that name a schema in "$schema". References are resolved against the local index
// of "$id"s only; nothing is ever fetched from the network.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { glob } from "tinyglobby";

export const ID_PREFIX = "https://openplayer.dev/schemas/";
export const idForName = (name) => `${ID_PREFIX}${name}/v1.json`;

const toPosix = (p) => p.split(path.sep).join("/");

/**
 * @param {string} schemasDir absolute directory that contains *.schema.json
 * @param {string} repoRoot absolute repository root (for repo-relative paths in messages and headers)
 */
export async function loadSchemaSet(schemasDir, repoRoot) {
  const rel = (p) => toPosix(path.relative(repoRoot, p));
  const problems = [];
  const schemas = [];
  const byId = new Map();
  const byName = new Map();
  const files = (await glob("**/*.schema.json", { cwd: schemasDir, absolute: true, ignore: ["**/node_modules/**"] })).sort();
  for (const file of files) {
    let doc;
    try {
      doc = JSON.parse(await readFile(file, "utf8"));
    } catch (e) {
      problems.push(`${rel(file)}: not valid JSON: ${e.message}`);
      continue;
    }
    const name = path.basename(file, ".schema.json");
    const entry = { name, file, rel: rel(file), id: typeof doc?.$id === "string" ? doc.$id : idForName(name), doc };
    if (doc?.$id !== idForName(name)) problems.push(`${entry.rel}: $id must be ${idForName(name)}`);
    if (byName.has(name)) {
      problems.push(`${entry.rel}: duplicate schema name ${name}`);
      continue;
    }
    byName.set(name, entry);
    byId.set(entry.id, entry);
    schemas.push(entry);
  }

  // Examples: <dir>/examples/<name>/*.json are valid, <dir>/examples/<name>/invalid/*.json invalid.
  const examples = [];
  for (const file of (await glob(["examples/**/*.json"], { cwd: schemasDir, absolute: true })).sort()) {
    const parts = toPosix(path.relative(schemasDir, file)).split("/");
    const name = parts[1];
    const invalid = parts[2] === "invalid";
    if (parts.length !== (invalid ? 4 : 3)) {
      problems.push(`${rel(file)}: examples must be examples/<name>/<file>.json or examples/<name>/invalid/<file>.json`);
      continue;
    }
    examples.push({ file, rel: rel(file), schemaName: name, invalid });
  }

  // Data files: any other JSON under the directory whose $schema is an OpenPlayer schema ID.
  const dataFiles = [];
  const candidates = await glob(["**/*.json"], {
    cwd: schemasDir,
    absolute: true,
    ignore: ["**/*.schema.json", "examples/**", "**/node_modules/**", "tokens/**"],
  });
  for (const file of candidates.sort()) {
    let doc;
    try {
      doc = JSON.parse(await readFile(file, "utf8"));
    } catch (e) {
      problems.push(`${rel(file)}: not valid JSON: ${e.message}`);
      continue;
    }
    if (typeof doc?.$schema === "string" && doc.$schema.startsWith(ID_PREFIX)) {
      dataFiles.push({ file, rel: rel(file), schemaId: doc.$schema });
    }
  }
  return { dir: schemasDir, repoRoot, schemas, byId, byName, examples, dataFiles, problems, rel };
}

// ---------------------------------------------------------------------------------------------
// JSON pointers and references

export const escapePointer = (s) => String(s).replace(/~/g, "~0").replace(/\//g, "~1");
const unescapePointer = (s) => decodeURIComponent(s).replace(/~1/g, "/").replace(/~0/g, "~");

export function getPointer(doc, pointer) {
  if (pointer === "" || pointer === "#") return doc;
  const p = pointer.startsWith("#") ? pointer.slice(1) : pointer;
  let node = doc;
  for (const seg of p.split("/").slice(1)) {
    const key = unescapePointer(seg);
    if (node === null || typeof node !== "object" || !(key in node)) return undefined;
    node = node[key];
  }
  return node;
}

/**
 * Resolves a $ref relative to the document `baseId`. Supported forms: "#<pointer>" and
 * "https://openplayer.dev/schemas/<name>/v1.json[#<pointer>]". Anchors, $dynamicRef and relative
 * file paths are rejected (schemas/README.md rule 4).
 */
export function resolveRef(set, ref, baseId) {
  if (typeof ref !== "string") throw new Error(`$ref must be a string (in ${baseId})`);
  const hash = ref.indexOf("#");
  const docPart = hash < 0 ? ref : ref.slice(0, hash);
  const pointer = hash < 0 ? "" : ref.slice(hash + 1);
  if (pointer && !pointer.startsWith("/")) throw new Error(`${ref}: only JSON-pointer fragments are supported (in ${baseId})`);
  const docId = docPart === "" ? baseId : docPart;
  if (docPart !== "" && !docPart.startsWith(ID_PREFIX)) throw new Error(`${ref}: references must be "#/..." or absolute ${ID_PREFIX}... URIs (in ${baseId})`);
  const entry = set.byId.get(docId);
  if (!entry) throw new Error(`${ref}: no local schema has $id ${docId} (in ${baseId}); references are never fetched from the network`);
  const node = getPointer(entry.doc, pointer);
  if (node === undefined) throw new Error(`${ref}: pointer ${pointer} does not exist in ${entry.rel}`);
  return { entry, pointer, node };
}
