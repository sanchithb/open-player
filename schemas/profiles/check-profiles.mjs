#!/usr/bin/env node
// Checks the compliance profiles against the configuration schema (G0.7).
//   node schemas/profiles/check-profiles.mjs
// Exit code 0 = every check passed. Checks:
//   (a) every profile preset, merged into schemas/examples/config/minimal.json, validates against config.schema.json;
//   (b) every pointer in locks resolves to a property defined by the config schema, and every lock is covered by a guard;
//   (c) every ptr/exists of config guards (and /config/… pointers of runtime guards) resolves likewise;
//   (d) a TEST evaluator of the §S18.0 guard language checks the example configurations against their profiles
//       and checks configurations that must fail (fp-max-gap, PlayReady 150, fingerprint disabled, inline ClearKey keys);
//   (e) conventions of config.schema.json: every property has a description, every object with properties has a
//       title and is closed (or x-codegen json), and every leaf resolves to exactly one x-apply value.
// The evaluator below is a test aid only; the production interpreter lives in packages/js/core.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const requireTools = createRequire(path.join(root, "tools/schema-tools/package.json"));
const Ajv2020 = requireTools("ajv/dist/2020.js").default;
const addFormats = requireTools("ajv-formats").default;
const { ANNOTATIONS } = await import(new URL("../../tools/schema-tools/src/validate.mjs", import.meta.url));

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const CONFIG_ID = "https://openplayer.dev/schemas/config/v1.json";
const configSchema = readJson(path.join(root, "schemas/config.schema.json"));
const commonSchema = readJson(path.join(root, "schemas/common.schema.json"));
const profileSchema = readJson(path.join(here, "compliance-profile.schema.json"));

function makeAjv(useDefaults) {
  const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true, strictRequired: false, useDefaults });
  addFormats(ajv);
  for (const k of ANNOTATIONS) ajv.addKeyword({ keyword: k, schemaType: ["string", "boolean", "object", "array"] });
  ajv.addSchema(commonSchema);
  ajv.addSchema(readJson(path.join(root, "schemas/compat/compat-entry.schema.json"))); // overrides[].when (§S4.4, §S19.6)
  ajv.addSchema(configSchema);
  ajv.addSchema(profileSchema);
  return ajv;
}
const ajv = makeAjv(false);
const ajvDefaults = makeAjv(true);
const validateConfig = ajv.getSchema(CONFIG_ID);
const fillDefaults = ajvDefaults.getSchema(CONFIG_ID);

const problems = [];
const fail = (msg) => problems.push(msg);
let checks = 0;
const clone = (v) => structuredClone(v);

// ---------------------------------------------------------------- merging (§S4.2)
const KEYED = new Set(["/analytics/sinks", "/overrides", "/plugins", "/ads/schedule/breaks", "/security/trustedKeys"]);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function merge(base, patch, at = "") {
  if (isObj(base) && isObj(patch)) {
    const out = { ...base };
    for (const [k, v] of Object.entries(patch)) out[k] = k in base ? merge(base[k], v, `${at}/${k}`) : clone(v);
    return out;
  }
  if (Array.isArray(base) && Array.isArray(patch) && KEYED.has(at)) {
    const out = base.map(clone);
    for (const el of patch) {
      const i = out.findIndex((x) => x.id === el.id);
      if (el.$delete === true) { if (i >= 0) out.splice(i, 1); continue; }
      if (i >= 0) out[i] = merge(out[i], el, `${at}/${el.id}`); else out.push(clone(el));
    }
    return out;
  }
  return clone(patch);
}
// Layers 1 (schema defaults), 3 (presets of the active profiles, in order) and 5 (the document).
function effectiveConfig(doc, profiles) {
  let merged = {};
  for (const pr of profiles) merged = merge(merged, pr.preset);
  merged = merge(merged, doc);
  if (!fillDefaults(merged)) throw new Error("merged configuration invalid: " + ajv.errorsText(fillDefaults.errors));
  return merged;
}

// ---------------------------------------------------------------- TEST evaluator of the guard language (§S18.0)
const UNDEF = undefined;
function getPtr(doc, ptr) {
  if (ptr === "") return doc;
  let cur = doc;
  for (const raw of ptr.split("/").slice(1)) {
    const tok = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) { if (!/^(0|[1-9][0-9]*)$/.test(tok) || Number(tok) >= cur.length) return UNDEF; cur = cur[Number(tok)]; }
    else if (isObj(cur)) { if (!Object.prototype.hasOwnProperty.call(cur, tok)) return UNDEF; cur = cur[tok]; }
    else return UNDEF;
  }
  return cur;
}
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
function evaluate(expr, doc) {
  if (expr === null || typeof expr !== "object") return expr;
  if (Array.isArray(expr)) return expr;                       // array literal
  const [op] = Object.keys(expr);
  const arg = expr[op];
  const ev = (x) => evaluate(x, doc);
  switch (op) {
    case "ptr": return getPtr(doc, arg);
    case "exists": return getPtr(doc, arg) !== UNDEF;
    case "add": case "mul": case "min": case "max": {
      const v = arg.map(ev);
      if (!v.every(isNum)) return UNDEF;
      return op === "add" ? v.reduce((s, x) => s + x, 0) : op === "mul" ? v.reduce((s, x) => s * x, 1) : op === "min" ? Math.min(...v) : Math.max(...v);
    }
    case "sub": { const [a, b] = arg.map(ev); return isNum(a) && isNum(b) ? a - b : UNDEF; }
    case "eq": case "ne": {
      const [a, b] = arg.map(ev);
      if (a === UNDEF || b === UNDEF) return false;
      return op === "eq" ? deepEqual(a, b) : !deepEqual(a, b);
    }
    case "lt": case "lte": case "gt": case "gte": {
      const [a, b] = arg.map(ev);
      if (!isNum(a) || !isNum(b)) return false;
      return op === "lt" ? a < b : op === "lte" ? a <= b : op === "gt" ? a > b : a >= b;
    }
    case "and": return arg.map(ev).every((x) => x === true);
    case "or": return arg.map(ev).some((x) => x === true);
    case "not": { const v = ev(arg); return typeof v === "boolean" ? !v : false; }
    case "in": { const [v, a] = arg.map(ev); return v !== UNDEF && Array.isArray(a) && a.some((x) => deepEqual(x, v)); }
    case "contains": { const [a, v] = arg.map(ev); return v !== UNDEF && Array.isArray(a) && a.some((x) => deepEqual(x, v)); }
    case "subset": { const [a, b] = arg.map(ev); return Array.isArray(a) && Array.isArray(b) && a.every((x) => b.some((y) => deepEqual(x, y))); }
    case "count": { const v = ev(arg[0]); return Array.isArray(v) ? v.length : isObj(v) ? Object.keys(v).length : UNDEF; }
    default: throw new Error(`unknown operator ${op}`);
  }
}
// Returns the ids of the guards that fail; guards outside their platforms (or whose when is false) are skipped.
function failingGuards(profiles, target, doc, platform) {
  const failed = [];
  for (const pr of profiles) for (const gd of pr.guards) {
    if (gd.target !== target) continue;
    if (gd.platforms && !gd.platforms.includes(platform)) continue;
    if (gd.when !== undefined && evaluate(gd.when, doc) !== true) continue;
    if (evaluate(gd.rule, doc) !== true) failed.push(`${pr.id}/${gd.id}`);
  }
  return failed;
}

// ---------------------------------------------------------------- schema walking
const defsOf = { [CONFIG_ID]: configSchema.$defs, "https://openplayer.dev/schemas/common/v1.json": commonSchema.$defs };
function deref(s) {
  while (s && s.$ref) {
    const [base, frag] = s.$ref.split("#");
    const defs = base ? defsOf[base] : configSchema.$defs;
    const name = frag.replace("/$defs/", "");
    if (!defs || !defs[name]) throw new Error(`unresolvable $ref ${s.$ref}`);
    s = { ...defs[name], ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== "$ref")) };
  }
  return s;
}
function branches(s) {
  s = deref(s);
  const out = [s];
  for (const k of ["anyOf", "oneOf", "allOf"]) for (const b of s[k] ?? []) out.push(...branches(b));
  for (const k of ["then", "else"]) if (s[k]) out.push(...branches(s[k]));
  return out;
}
// Resolves a JSON Pointer against the config schema; returns the subschema or null.
function schemaAt(ptr) {
  let cands = [configSchema];
  for (const raw of ptr.split("/").slice(1)) {
    const tok = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    const next = [];
    for (const c of cands) for (const b of branches(c)) {
      if (b["x-codegen"] === "json" && (b.type === "object" || b.type === "array")) { next.push({}); continue; }
      if (b.properties && tok in b.properties) next.push(b.properties[tok]);
      else if (b.items && /^(0|[1-9][0-9]*)$/.test(tok)) next.push(b.items);
      else if (b.additionalProperties && typeof b.additionalProperties === "object" && !(b.properties && tok in b.properties)) {
        const pn = b.propertyNames ? deref(b.propertyNames) : null;
        if (!pn?.pattern || new RegExp(pn.pattern, "u").test(tok)) next.push(b.additionalProperties);
      }
    }
    if (!next.length) return null;
    cands = next;
  }
  return cands[0];
}
const RUNTIME_MEMBERS = new Set(["platform", "family", "formFactor", "overlayScope", "capabilities", "plugins"]);
const OVERLAY_PLACED = new Set(["x", "y", "w", "h", "anchor"]);
function pointersOf(expr, out = []) {
  if (expr === null || typeof expr !== "object") return out;
  if (Array.isArray(expr)) { for (const x of expr) pointersOf(x, out); return out; }
  const [op] = Object.keys(expr);
  if (op === "ptr" || op === "exists") out.push(expr[op]);
  else pointersOf(expr[op], out);
  return out;
}

// ---------------------------------------------------------------- load profiles
const profiles = new Map();
for (const f of readdirSync(here).filter((f) => f.endsWith(".json") && !f.endsWith(".schema.json")).sort()) {
  const pr = readJson(path.join(here, f));
  if (`${pr.id}.json` !== f) fail(`${f}: id ${pr.id} does not match the file name`);
  if (!ajv.validate("https://openplayer.dev/schemas/compliance-profile/v1.json", pr)) fail(`${f}: ${ajv.errorsText()}`);
  const ids = pr.guards.map((g) => g.id);
  if (new Set(ids).size !== ids.length) fail(`${f}: duplicate guard id`);
  profiles.set(pr.id, pr);
}
const expectedIds = ["in-trai-sch3", "in-trai-sch10", "in-it-rules-2021", "in-mib-ott-a11y-2026", "in-dpdp", "kr-broadcast", "kr-ott", "jp-arib", "jp-iptvfj",
  "cn-nrta-iptv", "cn-ott-licensee", "cn-minor-mode", "us-fcc-captions", "us-cvaa-ui", "us-eas", "us-calm", "us-vppa", "us-coppa", "us-ada-508",
  "eu-eaa", "eu-avmsd", "eu-gdpr", "eu-cra", "uk-ofcom", "movielabs-ecp", "hbbtv", "br-tv3"];
for (const id of expectedIds) if (!profiles.has(id)) fail(`profile ${id} (§S18.0 table) is missing`);
const minimal = readJson(path.join(root, "schemas/examples/config/minimal.json"));

for (const pr of profiles.values()) {
  // (a) preset merged into minimal.json validates.
  checks++;
  const merged = merge(clone(pr.preset), minimal);
  if (!validateConfig(merged)) fail(`(a) ${pr.id}: preset + minimal.json invalid: ${ajv.errorsText(validateConfig.errors)}`);
  // (b) locks resolve and are covered by a guard.
  const guardPtrs = [];
  for (const gd of pr.guards) {
    const ptrs = gd.target === "overlay" ? [] : pointersOf(gd.rule).concat(gd.when ? pointersOf(gd.when) : []);
    for (const p of ptrs) {
      checks++;
      if (gd.target === "config") {
        if (!schemaAt(p)) fail(`(c) ${pr.id}/${gd.id}: pointer ${p} is not a config key`); else guardPtrs.push(p);
      } else if (p.startsWith("/config/")) {
        const cp = p.slice("/config".length);
        if (!schemaAt(cp)) fail(`(c) ${pr.id}/${gd.id}: pointer ${p} is not a config key`); else guardPtrs.push(cp);
      } else if (!RUNTIME_MEMBERS.has(p.split("/")[1]) || p.split("/").length > 3) fail(`(c) ${pr.id}/${gd.id}: ${p} is not a member of the runtime document`);
    }
    if (gd.target === "overlay") for (const p of pointersOf(gd.rule).concat(pointersOf(gd.when ?? null))) {
      checks++;
      const [, head, member] = p.split("/");
      if (head === "placed" ? !OVERLAY_PLACED.has(member) : head !== "command") fail(`(c) ${pr.id}/${gd.id}: ${p} is not a member of the overlay document`);
    }
  }
  for (const lock of pr.locks) {
    checks++;
    if (!schemaAt(lock)) { fail(`(b) ${pr.id}: lock ${lock} is not a config key`); continue; }
    const covered = guardPtrs.some((p) => p === lock || p.startsWith(lock + "/") || lock.startsWith(p + "/"));
    if (!covered) fail(`(b) ${pr.id}: lock ${lock} is not covered by any config or runtime guard`);
  }
}

// ---------------------------------------------------------------- (d) guard evaluation
const exampleDir = path.join(root, "schemas/examples/config");
const example = (f) => readJson(path.join(exampleDir, f));
// Runtime documents assumed for the examples (platform, family, formFactor, overlayScope, capabilities, plugins).
const RUNTIME = {
  "reference-ott.json": { platform: "android", family: "android", formFactor: "mobile", overlayScope: "app", capabilities: [], plugins: ["drmtoday-auth"] },
  "operator-trai-sch3.json": { platform: "rdk", family: "native", formFactor: "tv", overlayScope: "system", capabilities: ["multicast"], plugins: [] },
  "androidtv-operator-trai-sch10.json": { platform: "androidtv", family: "android", formFactor: "tv", overlayScope: "system", capabilities: ["multicast"], plugins: ["client-watermark"] },
  "korean-iptv-kr-broadcast.json": { platform: "rdk", family: "native", formFactor: "tv", overlayScope: "system", capabilities: [], plugins: [] },
  "kids-app-us-coppa.json": { platform: "ios", family: "apple", formFactor: "mobile", overlayScope: "app", capabilities: [], plugins: [] },
};
function expectGuards(label, doc, ids, runtime, expectFail) {
  checks++;
  const active = ids.map((id) => profiles.get(id)).filter(Boolean);
  let cfg;
  try { cfg = effectiveConfig(clone(doc), active); } catch (e) { fail(`(d) ${label}: ${e.message}`); return; }
  const rt = { config: cfg, ...runtime };
  const failed = [...failingGuards(active, "config", cfg, runtime.platform), ...failingGuards(active, "runtime", rt, runtime.platform)];
  if (expectFail === undefined && failed.length) fail(`(d) ${label}: expected to pass, failed ${failed.join(", ")}`);
  if (expectFail !== undefined && !failed.includes(expectFail)) fail(`(d) ${label}: expected guard ${expectFail} to fail; failing: ${failed.join(", ") || "none"}`);
  return failed;
}
// Every example configuration that names profiles passes all their config and runtime guards.
for (const f of readdirSync(exampleDir).filter((f) => f.endsWith(".json")).sort()) {
  const doc = example(f);
  const ids = doc.compliance?.profiles ?? [];
  if (!ids.length) continue;
  for (const id of ids) if (!profiles.has(id)) fail(`(d) ${f}: unknown profile ${id}`);
  if (!RUNTIME[f]) { fail(`(d) ${f}: no runtime document declared in check-profiles.mjs`); continue; }
  expectGuards(f, doc, ids, RUNTIME[f]);
}
const ref = example("reference-ott.json");
if (JSON.stringify(ref.compliance.profiles) !== JSON.stringify(["in-it-rules-2021", "in-dpdp"])) fail("(d) reference-ott.json must activate in-it-rules-2021 and in-dpdp");
const op = example("operator-trai-sch3.json");
const opRt = RUNTIME["operator-trai-sch3.json"];
{
  const gap = clone(op); gap.overlays.fingerprint.schedule.intervalSec = 600; gap.overlays.fingerprint.schedule.jitterSec = 60;
  expectGuards("operator-trai-sch3 with intervalSec 600 + jitterSec 60", gap, ["in-trai-sch3"], opRt, "in-trai-sch3/fp-max-gap");
  const pr150 = clone(op); pr150.drm.keySystems.playready = { licenseUrl: "https://license.example-dpo.in/playready", robustness: ["3000", "150"] };
  expectGuards("operator-trai-sch3 with PlayReady 150", pr150, ["in-trai-sch3"], opRt, "in-trai-sch3/no-playready-150");
  const off = clone(op); off.overlays.fingerprint.enabled = false;
  expectGuards("operator-trai-sch3 with fingerprint disabled", off, ["in-trai-sch3"], opRt, "in-trai-sch3/fp-enabled");
  expectGuards("operator-trai-sch3 when only app scope was achieved", op, ["in-trai-sch3"], { ...opRt, overlayScope: "app" }, "in-trai-sch3/system-scope");
}
// Overlay guard of in-trai-sch3: tickers in the lower third only.
{
  const sch3 = [profiles.get("in-trai-sch3")];
  const cases = [
    [{ command: { kind: "ticker" }, placed: { x: 0, y: 0.8, w: 1, h: 0.06, anchor: "video" } }, []],
    [{ command: { kind: "marquee" }, placed: { x: 0.1, y: 0.2, w: 0.5, h: 0.06, anchor: "video" } }, ["in-trai-sch3/scroll-lower-third"]],
    [{ command: { kind: "osd" }, placed: { x: 0.1, y: 0.2, w: 0.5, h: 0.06, anchor: "video" } }, []],
  ];
  for (const [doc, want] of cases) {
    checks++;
    const got = failingGuards(sch3, "overlay", doc, "rdk");
    if (JSON.stringify(got) !== JSON.stringify(want)) fail(`(d) overlay guard on ${doc.command.kind} at y ${doc.placed.y}: expected [${want}], got [${got}]`);
  }
}
// Every profile rejects PlayReady level 150 and inline ClearKey keys, and allowInsecure.
for (const pr of profiles.values()) {
  const doc = { version: 1, compliance: { profiles: [pr.id] } };
  const rt = { platform: pr.platforms[0], family: "native", formFactor: "tv", overlayScope: "system", capabilities: [], plugins: ["client-watermark"] };
  const withPr150 = merge(doc, { drm: { keySystems: { playready: { licenseUrl: "https://license.example.com/pr", robustness: ["150"] } } } });
  expectGuards(`${pr.id} with PlayReady 150`, withPr150, [pr.id], rt, `${pr.id}/no-playready-150`);
  const withKeys = merge(doc, { drm: { keySystems: { clearkey: { keys: { "AAAAAAAAAAAAAAAAAAAAAA": "BBBBBBBBBBBBBBBBBBBBBB" } } } } });
  expectGuards(`${pr.id} with inline ClearKey keys`, withKeys, [pr.id], rt, `${pr.id}/no-inline-clearkey`);
  const insecure = merge(doc, { security: { allowInsecure: true } });
  expectGuards(`${pr.id} with allowInsecure`, insecure, [pr.id], rt, `${pr.id}/no-insecure-transport`);
}
// The evaluator itself: fail-closed semantics on missing and mistyped values.
{
  const d = { a: 1, s: "x", arr: [1, 2], o: { k: 1 } };
  const cases = [
    [{ eq: [{ ptr: "/missing" }, 1] }, false], [{ ne: [{ ptr: "/missing" }, 1] }, false], [{ lt: [{ ptr: "/s" }, 2] }, false],
    [{ not: { ptr: "/missing" } }, false], [{ or: [{ ptr: "/missing" }, true] }, true], [{ and: [{ ptr: "/missing" }, true] }, false],
    [{ in: [1, { ptr: "/arr" }] }, true], [{ contains: [{ ptr: "/arr" }, 3] }, false], [{ subset: [[1], { ptr: "/arr" }] }, true],
    [{ eq: [{ count: [{ ptr: "/o" }] }, 1] }, true], [{ eq: [{ add: [{ ptr: "/a" }, { ptr: "/s" }] }, 1] }, false],
    [{ exists: "/o/k" }, true], [{ eq: [{ sub: [5, 2] }, 3] }, true], [{ eq: [{ max: [1, 4, 2] }, 4] }, true],
  ];
  for (const [e, want] of cases) { checks++; if (evaluate(e, d) !== want) fail(`(d) evaluator: ${JSON.stringify(e)} should be ${want}`); }
}

// ---------------------------------------------------------------- (e) config schema conventions
const APPLY = new Set(["hot", "next-load", "restart"]);
function lint(s, where, inherited, seen = new Set()) {
  const own = s["x-apply"];
  if (own !== undefined && !APPLY.has(own)) fail(`(e) ${where}: x-apply ${own}`);
  let applies = own ?? inherited;
  if (s.$ref) {
    let t;
    try { t = deref({ $ref: s.$ref }); } catch { t = {}; } // schemas other than config/common (e.g. compat-entry): x-apply comes from the referencing property
    applies = s["x-apply"] ?? t["x-apply"] ?? inherited;
    if (s.$ref.startsWith("#") && !seen.has(s.$ref)) return lint({ ...t, "x-apply": applies }, where, applies, new Set([...seen, s.$ref]));
    if (!applies) fail(`(e) ${where}: no x-apply`);
    return;
  }
  for (const k of ["anyOf", "oneOf", "allOf"]) (s[k] ?? []).forEach((b, i) => lint(b, `${where}/${k}/${i}`, applies, seen));
  if (s.properties) {
    checks++;
    if (!s.title) fail(`(e) ${where}: object with properties has no title`);
    if (s.additionalProperties !== false && typeof s.additionalProperties !== "object" && s["x-codegen"] !== "json") fail(`(e) ${where}: not closed`);
    for (const [k, v] of Object.entries(s.properties)) {
      if (!v.description) fail(`(e) ${where}/${k}: no description`);
      lint(v, `${where}/${k}`, applies, seen);
    }
  } else {
    checks++;
    if (!applies) fail(`(e) ${where}: leaf without x-apply`);
  }
  if (s.items && !s.items.$ref?.startsWith("https:")) lint(s.items, `${where}/items`, applies, seen);
  if (s.additionalProperties && typeof s.additionalProperties === "object") lint(s.additionalProperties, `${where}/*`, applies, seen);
}
lint(configSchema, "config", undefined);
for (const [name, def] of Object.entries(configSchema.$defs)) if (def.properties && !def.title) fail(`(e) $defs/${name}: no title`);

console.log(`profiles: ${profiles.size}, checks: ${checks}`);
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n  ` + problems.join("\n  "));
  process.exit(1);
}
console.log("OK");
