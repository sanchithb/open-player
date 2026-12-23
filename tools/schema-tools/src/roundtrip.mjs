// Inputs of the schema round-trip tests (tools/schema-tools/README.md, "Round-trip tests"), shared
// by the TypeScript tests: every valid example and every data file of a schema directory, with an
// Ajv validator for them. The Kotlin, Swift and C++ tests discover the same files themselves.
import { readFile } from "node:fs/promises";
import { createAjv } from "./ajv.mjs";
import { loadSchemaSet } from "./schema-set.mjs";

export async function loadRoundTripCases(schemasDir, repoRoot) {
  const set = await loadSchemaSet(schemasDir, repoRoot);
  if (set.problems.length) throw new Error(`schema set has problems:\n  ${set.problems.join("\n  ")}`);
  const ajv = createAjv();
  for (const s of set.schemas) ajv.addSchema(s.doc);
  const cases = [];
  for (const ex of set.examples) {
    if (ex.invalid) continue;
    const entry = set.byName.get(ex.schemaName);
    if (!entry) continue;
    cases.push({ file: ex.file, rel: ex.rel, schemaId: entry.id, text: await readFile(ex.file, "utf8") });
  }
  for (const d of set.dataFiles) cases.push({ file: d.file, rel: d.rel, schemaId: d.schemaId, text: await readFile(d.file, "utf8") });
  const invalid = [];
  for (const ex of set.examples) {
    if (!ex.invalid) continue;
    const entry = set.byName.get(ex.schemaName);
    if (entry) invalid.push({ file: ex.file, rel: ex.rel, schemaId: entry.id, text: await readFile(ex.file, "utf8") });
  }
  const validate = (schemaId, data) => {
    const v = ajv.getSchema(schemaId);
    if (!v) return [`unknown schema ${schemaId}`];
    return v(data) ? [] : v.errors.map((e) => `${e.instancePath || "/"} ${e.message}`);
  };
  return { cases, invalid, validate };
}

/**
 * The comparison rule, identical in all four languages. Returns null when equal, else the JSON
 * pointer of the first difference and a description.
 */
export function firstDifference(expected, actual, path = "") {
  const kind = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
  if (kind(expected) === "object" && kind(actual) === "object") {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
    for (const key of keys) {
      const e = expected[key] ?? null;
      const a = actual[key] ?? null;
      const at = `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
      if (e === null && a === null) continue;
      if (e === null) return `${at}: member added by the round trip: ${JSON.stringify(a)}`;
      if (a === null) return `${at}: member lost by the round trip (was ${JSON.stringify(e)})`;
      const d = firstDifference(e, a, at);
      if (d) return d;
    }
    return null;
  }
  if (kind(expected) === "array" && kind(actual) === "array") {
    if (expected.length !== actual.length) return `${path}: array length ${expected.length} became ${actual.length}`;
    for (let i = 0; i < expected.length; i++) {
      const d = firstDifference(expected[i], actual[i], `${path}/${i}`);
      if (d) return d;
    }
    return null;
  }
  if (kind(expected) === kind(actual) && expected === actual) return null;
  return `${path}: ${JSON.stringify(expected)} became ${JSON.stringify(actual)}`;
}
