// Schema round-trip tests (G0.7), TypeScript side. For every valid example and data file of the
// real schemas (schemas/) and of the generator fixtures (tools/schema-tools/test/fixtures/schemas):
//  1. it validates with Ajv against its schema;
//  2. "decoding" type-checks it: the TypeScript compiler checks the document, written as an object
//     literal, against the generated root type (excess members, missing members, wrong kinds and
//     unknown enum values are compile errors);
//  3. the runtime round trip JSON.parse -> JSON.stringify keeps it equal under the comparison rule
//     of tools/schema-tools/README.md (the TS types use the JSON names, so no mapping exists).
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { firstDifference, loadRoundTripCases, type RoundTripCase } from "../../../../tools/schema-tools/src/roundtrip.mjs";
import { schemaRegistry as fixtureRegistry } from "./fixtures-generated/index.js";
import { schemaRegistry as realRegistry, type SchemaInfo } from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");

interface Suite {
  readonly title: string;
  readonly schemasDir: string;
  readonly registry: readonly SchemaInfo[];
  /** Module that exports the generated types, relative to this directory. */
  readonly typesModule: string;
}

const suites: Suite[] = [
  { title: "real schemas", schemasDir: path.join(repoRoot, "schemas"), registry: realRegistry, typesModule: "../src/index.js" },
  { title: "fixtures", schemasDir: path.join(repoRoot, "tools/schema-tools/test/fixtures/schemas"), registry: fixtureRegistry, typesModule: "./fixtures-generated/index.js" },
];

/** Type-checks documents against root types in one TypeScript program; returns errors per case. */
function typeCheck(docs: { rootType: string; text: string }[], typesModule: string): string[][] {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  const virtual = new Map<string, string>();
  const names = docs.map((d, i) => {
    const name = path.join(here, `__roundtrip_${i}__.ts`);
    virtual.set(path.normalize(name), `import type { ${d.rootType} } from ${JSON.stringify(typesModule)};\nexport const value: ${d.rootType} = ${JSON.stringify(JSON.parse(d.text), null, 1)};\n`);
    return name;
  });
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (f) => virtual.has(path.normalize(f)) || fileExists.call(host, f);
  host.readFile = (f) => virtual.get(path.normalize(f)) ?? readFile.call(host, f);
  host.getSourceFile = (f, lang, ...rest) => {
    const text = virtual.get(path.normalize(f));
    return text !== undefined ? ts.createSourceFile(f, text, lang) : getSourceFile.call(host, f, lang, ...rest);
  };
  const program = ts.createProgram(names, options, host);
  return names.map((n) => {
    const sf = program.getSourceFile(n);
    if (!sf) return [`${n}: not in the program`];
    return ts.getPreEmitDiagnostics(program, sf).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  });
}

for (const suite of suites) {
  describe(`schema round trip (${suite.title})`, async () => {
    const inputs = await loadRoundTripCases(suite.schemasDir, repoRoot);
    const rootOf = (id: string) => suite.registry.find((s) => s.id === id)?.rootType ?? null;
    const typed = inputs.cases.filter((c) => rootOf(c.schemaId));
    const errors = typed.length ? typeCheck(typed.map((c) => ({ rootType: rootOf(c.schemaId)!, text: c.text })), suite.typesModule) : [];

    it.each(inputs.cases.map((c) => [c.rel, c] as [string, RoundTripCase]))("%s validates with Ajv", (_rel, c) => {
      expect(inputs.validate(c.schemaId, JSON.parse(c.text))).toEqual([]);
    });

    it.each(typed.map((c, i) => [c.rel, i] as [string, number]))("%s type-checks against its root type", (_rel, i) => {
      expect(errors[i]).toEqual([]);
    });

    it.each(inputs.cases.map((c) => [c.rel, c] as [string, RoundTripCase]))("%s survives JSON.parse/JSON.stringify", (_rel, c) => {
      const original: unknown = JSON.parse(c.text);
      const encoded: unknown = JSON.parse(JSON.stringify(original));
      expect(firstDifference(original, encoded)).toBeNull();
    });
  });
}

describe("fixture checks", async () => {
  const fixtures = suites[1]!;
  const inputs = await loadRoundTripCases(fixtures.schemasDir, repoRoot);

  it("every fixture root type has an example", () => {
    const covered = new Set(inputs.cases.map((c) => c.schemaId));
    for (const s of fixtureRegistry) if (s.rootType) expect(covered.has(s.id), s.id).toBe(true);
  });

  it("the static check rejects documents with unknown members, unknown enum values and missing required members", () => {
    const rootOf = (id: string) => fixtureRegistry.find((s) => s.id === id)!.rootType!;
    const bad = inputs.invalid.filter((c) => /(unknown-member|bad-enum|required-null-missing)\.json$/.test(c.rel));
    expect(bad).toHaveLength(3);
    const errors = typeCheck(bad.map((c) => ({ rootType: rootOf(c.schemaId), text: c.text })), fixtures.typesModule);
    for (const [i, c] of bad.entries()) expect(errors[i]!.length, c.rel).toBeGreaterThan(0);
  });

  it("the comparison rule ignores member order and null members but catches loss", () => {
    const a = { a: 1, b: null, c: [1, null], d: { e: 1 } };
    expect(firstDifference(a, { c: [1, null], a: 1, d: { e: 1 } })).toBeNull();
    expect(firstDifference(a, { a: 1, c: [1, null], d: {} })).toBe("/d/e: member lost by the round trip (was 1)");
    expect(firstDifference(a, { a: 1, c: [1], d: { e: 1 } })).not.toBeNull();
    expect(firstDifference(a, { a: "1", c: [1, null], d: { e: 1 } })).not.toBeNull();
  });
});
