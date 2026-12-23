// Unit tests of the code generator (node:test). Run: pnpm --filter @openplayer/schema-tools test
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createAjv } from "../src/ajv.mjs";
import { bundleSchema } from "../src/bundle.mjs";
import { generate, loadProject } from "../src/codegen.mjs";
import { emitCpp } from "../src/emit-cpp.mjs";
import { emitKotlin } from "../src/emit-kotlin.mjs";
import { buildIR } from "../src/ir.mjs";
import { lowerCamel, snake, upperCamel, upperSnake, words } from "../src/naming.mjs";
import { idForName } from "../src/schema-set.mjs";
import { validateSchemas } from "../src/validate.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const FIXTURE_MANIFEST = "tools/schema-tools/test/fixtures/codegen.json";
const fixturesDir = path.join(here, "fixtures/schemas");

/** An in-memory schema set (same shape as loadSchemaSet) for small targeted cases. */
function memorySet(docs) {
  const schemas = Object.entries(docs).map(([name, doc]) => ({ name, id: idForName(name), rel: `mem/${name}.schema.json`, doc: { $id: idForName(name), ...doc } }));
  return { schemas, byId: new Map(schemas.map((s) => [s.id, s])), byName: new Map(schemas.map((s) => [s.name, s])), examples: [], dataFiles: [], problems: [], rel: (p) => p };
}

describe("naming", () => {
  it("splits and recases JSON names and enum values", () => {
    assert.deepEqual(words("maxMemoryMB"), ["max", "Memory", "MB"]);
    assert.equal(lowerCamel("maxMemoryMB"), "maxMemoryMB");
    assert.equal(lowerCamel("session_id"), "sessionId");
    assert.equal(lowerCamel("$delete"), "delete");
    assert.equal(upperCamel("os_version"), "OsVersion");
    assert.equal(snake("startPosition"), "start_position");
    assert.equal(upperSnake("forced-message"), "FORCED_MESSAGE");
    assert.equal(upperSnake("1.4"), "1_4");
    assert.equal(lowerCamel("HW_SECURE_ALL"), "hwSecureAll");
  });
});

describe("IR of the fixtures", async () => {
  const { ir } = await loadProject(FIXTURE_MANIFEST, repoRoot);
  const d = (name) => ir.decls.get(name);

  it("has no warnings", () => assert.deepEqual(ir.warnings, []));

  it("names root types by title and keeps common without a root", () => {
    assert.deepEqual(ir.roots.map((r) => [r.name, r.rootType]), [["common", null], ["envelope", "Envelope"], ["event-batch", "EventBatch"], ["kitchen-sink", "KitchenSink"], ["registry", "Registry"]]);
  });

  it("finds discriminators, also through allOf", () => {
    assert.equal(d("Transport").tag, "type");
    assert.equal(d("AnalyticsEvent").tag, "event");
    assert.deepEqual(d("PauseEvent").variantOf, ["AnalyticsEvent"]);
  });

  it("maps x-codegen json, open objects, extension members and nullability", () => {
    assert.deepEqual(d("GuardRule"), { ...d("GuardRule"), kind: "alias", target: { k: "json" } });
    assert.deepEqual(d("KitchenSink").properties.find((p) => p.jsonName === "patch").type, { k: "jsonObject" });
    assert.deepEqual(d("KitchenSinkMeta").additional, { k: "json" });
    assert.equal(d("VendorExtensible").additionalKeyPrefix, "x-");
    const icon = d("MarkerStyle").properties.find((p) => p.jsonName === "icon");
    assert.equal(icon.required, true);
    assert.deepEqual(icon.type, { k: "nullable", inner: { k: "string" } });
  });

  it("groups union branches by JSON kind", () => {
    assert.deepEqual(d("KitchenSinkLowLatency").members.map((m) => m.label), ["boolean", "string"]);
    assert.deepEqual(d("KitchenSinkAds").members.map((m) => [m.label, m.type]), [["object", { k: "ref", name: "AdsSettings" }], ["boolean", { k: "boolean", literals: [false] }]]);
    assert.deepEqual(d("BreakEntryOffset").members.map((m) => m.label), ["string", "number"]);
  });
});

describe("IR edge cases", () => {
  it("falls back to raw JSON (with a warning) for object unions without a discriminator", () => {
    const set = memorySet({ a: { title: "A", type: "object", properties: { u: { oneOf: [{ type: "object", properties: { x: { type: "string" } } }, { type: "object", properties: { y: { type: "string" } } }] } } } });
    const ir = buildIR(set);
    assert.deepEqual(ir.decls.get("A").properties[0].type, { k: "jsonObject" });
    assert.equal(ir.warnings.length, 1);
  });

  it("rejects duplicate type names, forbidden names and unknown x-codegen values", () => {
    assert.throws(() => buildIR(memorySet({ a: { title: "Same", type: "string" }, b: { title: "Same", type: "string" } })), /already used/);
    assert.throws(() => buildIR(memorySet({ a: { title: "String", type: "string" } })), /collides with a standard/);
    assert.throws(() => buildIR(memorySet({ a: { title: "A", type: "object", "x-codegen": "typed" } })), /unknown x-codegen/);
  });

  it("applies typeNames renames", () => {
    const ir = buildIR(memorySet({ a: { title: "Error", type: "object", properties: { m: { type: "string" } } } }), { typeNames: { Error: "ErrorObject" } });
    assert.ok(ir.decls.has("ErrorObject"));
  });

  it("refuses by-value recursion in C++ and getter clashes in Kotlin are renamed", () => {
    const ir = buildIR(memorySet({ a: { title: "Node", type: "object", properties: { next: { $ref: "#" }, type: { type: "string" }, Type: { type: "string" } } } }));
    assert.throws(() => emitCpp(ir, { outDir: "o", namespace: "n", includePrefix: "o" }, { manifestRel: "m" }), /cyclic by-value dependency/);
    const kt = [...emitKotlin(ir, { outDir: "o", package: "p" }, { manifestRel: "m" }).values()].join("\n");
    assert.match(kt, /@get:JvmName\("getType_"\)/);
  });
});

describe("bundler", () => {
  it("produces a self-contained schema that validates the examples", async () => {
    const { set } = await loadProject(FIXTURE_MANIFEST, repoRoot);
    const bundled = bundleSchema(set, "kitchen-sink");
    const text = JSON.stringify(bundled);
    assert.doesNotMatch(text, /"\$ref":"https:/);
    assert.ok(bundled.$defs["common.Length"]);
    const ajv = createAjv();
    const validate = ajv.compile(bundled);
    const example = (await import("./fixtures/schemas/examples/kitchen-sink/full.json", { with: { type: "json" } })).default;
    assert.equal(validate(example), true, JSON.stringify(validate.errors));
  });
});

describe("fixture files", () => {
  it("validate", async () => {
    const r = await validateSchemas({ root: repoRoot, schemasDir: fixturesDir });
    assert.deepEqual(r.problems, []);
    assert.ok(r.checked >= 10);
  });

  it("generated code in the repository is up to date", async () => {
    const r = await generate({ manifests: [FIXTURE_MANIFEST], check: true, repoRoot, log: () => {} });
    assert.deepEqual(r.problems, []);
  });
});
