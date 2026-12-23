#!/usr/bin/env node
// Validates every OpenPlayer JSON Schema, data file and example (G0.7).
//   node tools/schema-tools/src/validate.mjs [--root <repo root>] [--schemas <schemas dir>]
// Rules: schemas/README.md. Exit code 0 = everything valid, 1 = problems found, 2 = crash.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANNOTATIONS, createAjv } from "./ajv.mjs";
import { loadSchemaSet } from "./schema-set.mjs";

export { ANNOTATIONS, createAjv };

const here = path.dirname(fileURLToPath(import.meta.url));
const readJson = async (p) => JSON.parse(await readFile(p, "utf8"));

/**
 * Validates a schema directory. Returns { schemas, checked, problems } and never throws for
 * content problems. Used by this CLI, by `cli.mjs validate` and by the tests.
 */
export async function validateSchemas({ root, schemasDir }) {
  const set = await loadSchemaSet(schemasDir, root);
  const problems = [...set.problems];
  const { rel } = set;
  const ajv = createAjv();
  for (const s of set.schemas) {
    try { ajv.addSchema(s.doc); } catch (e) { problems.push(`${s.rel}: ${e.message}`); }
  }
  for (const s of set.schemas) {
    try { ajv.getSchema(s.id); } catch (e) { problems.push(`${s.rel}: does not compile: ${e.message}`); }
  }
  let checked = 0;
  const validateWith = (id, data, file, expectValid) => {
    let v;
    try { v = ajv.getSchema(id); } catch (e) { problems.push(`${rel(file)}: schema ${id} does not compile: ${e.message}`); return; }
    if (!v) { problems.push(`${rel(file)}: unknown schema ${id}`); return; }
    const ok = v(data);
    checked++;
    if (ok && !expectValid) problems.push(`${rel(file)}: expected to be INVALID but passed`);
    if (!ok && expectValid) problems.push(`${rel(file)}: ${ajv.errorsText(v.errors, { separator: "\n    " })}`);
  };
  // Data files: any non-schema JSON (outside examples/) whose $schema is an OpenPlayer schema.
  for (const d of set.dataFiles) validateWith(d.schemaId, await readJson(d.file), d.file, true);
  // Examples: examples/<name>/*.json valid, examples/<name>/invalid/*.json invalid.
  const withExamples = new Set();
  for (const ex of set.examples) {
    const entry = set.byName.get(ex.schemaName);
    if (!entry) { problems.push(`${ex.rel}: no schema named ${ex.schemaName}`); continue; }
    if (!ex.invalid) withExamples.add(ex.schemaName);
    validateWith(entry.id, await readJson(ex.file), ex.file, !ex.invalid);
  }
  for (const name of set.byName.keys()) {
    if (name !== "common" && !withExamples.has(name)) {
      problems.push(`${rel(set.dir)}: ${name} has no valid example in ${rel(path.join(set.dir, "examples", name))}/`);
    }
  }
  return { schemas: set.byName.size, checked, problems };
}

export async function main(argv = process.argv.slice(2)) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const root = opt("--root") ? path.resolve(opt("--root")) : path.resolve(here, "../../..");
  const schemasDir = opt("--schemas") ? path.resolve(opt("--schemas")) : path.join(root, "schemas");
  const { schemas, checked, problems } = await validateSchemas({ root, schemasDir });
  console.log(`schemas: ${schemas}, instances checked: ${checked}`);
  if (problems.length) {
    console.error(`\n${problems.length} problem(s):\n  ` + problems.join("\n  "));
    return 1;
  }
  console.log("OK");
  return 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });
}
