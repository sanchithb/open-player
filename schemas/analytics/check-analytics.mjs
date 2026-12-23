#!/usr/bin/env node
// Consistency checks for the analytics catalogue, schemas and protobuf file (G0.7).
//   node schemas/analytics/check-analytics.mjs [--plan <path to plan.md>]
// Plain Node (no dependencies). JSON Schema validation is done by tools/schema-tools (validate.mjs);
// this script checks what JSON Schema cannot: that event-catalogue.json, analytics-batch.schema.json,
// analytics-event.schema.json and v1/events.proto describe the same events and fields, and that they
// agree with plan.md §S10.3, §S10.7, §S10.9 and §S10.10. Exit code 0 = consistent.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const argPlan = process.argv.indexOf("--plan");
const planPath = argPlan > 0 ? path.resolve(process.argv[argPlan + 1]) : path.resolve(here, "../../plan.md");
const readJson = (f) => JSON.parse(readFileSync(path.join(here, f), "utf8"));

const catalogue = readJson("event-catalogue.json");
const batch = readJson("analytics-batch.schema.json");
const expanded = readJson("analytics-event.schema.json");
const proto = readFileSync(path.join(here, "v1/events.proto"), "utf8");
const plan = readFileSync(planPath, "utf8");

const problems = [];
let checks = 0;
const check = (cond, msg) => { checks++; if (!cond) problems.push(msg); };
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const pascal = (s) => s.split("_").map((p) => p[0].toUpperCase() + p.slice(1)).join("");

function section(start, end) {
  const s = plan.indexOf(start);
  if (s < 0) throw new Error(`plan.md: heading not found: ${start}`);
  const e = plan.indexOf(end, s + start.length);
  return plan.slice(s, e < 0 ? undefined : e);
}
function splitRow(line) {
  const cells = [];
  let cur = "";
  let inCode = false;
  for (let i = 1; i < line.length; i++) {
    const ch = line[i];
    if (ch === "`") inCode = !inCode;
    if (ch === "\\" && line[i + 1] === "|") { cur += "|"; i++; continue; }
    if (ch === "|" && !inCode) { cells.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  return cells;
}

const events = catalogue.events;
const byName = new Map(events.map((e) => [e.name, e]));
check(byName.size === events.length, "event-catalogue: duplicate event names");

// ---------- 1. §S10.3 table: every event, with its group
const groupIdOf = new Map(catalogue.groups.map((g) => [g.title, g.id]));
const s103 = section("### S10.3 Event catalogue", "### S10.4");
const tableEvents = new Map();
for (const line of s103.split(/\r?\n/)) {
  if (!line.startsWith("| ")) continue;
  const [groupTitle, cell] = splitRow(line);
  if (!cell || groupTitle === "Group" || /^-+$/.test(groupTitle)) continue;
  const gid = groupIdOf.get(groupTitle);
  check(gid !== undefined, `event-catalogue: no group for §S10.3 row "${groupTitle}"`);
  for (const item of cell.split("·")) {
    const head = item.split("(")[0];
    for (const m of head.matchAll(/`([a-z][a-z0-9_]*)`/g)) tableEvents.set(m[1], gid);
  }
}
check(tableEvents.size >= 77, `plan.md §S10.3: parsed only ${tableEvents.size} events`);
for (const [name, gid] of tableEvents) {
  const e = byName.get(name);
  check(Boolean(e), `event-catalogue: missing §S10.3 event ${name}`);
  if (!e) continue;
  check(e.group === gid, `event-catalogue ${name}: group ${e.group}, §S10.3 puts it in ${gid}`);
  check(e.spec[0] === "S10.3", `event-catalogue ${name}: spec must start with S10.3`);
}
for (const e of events) {
  if (tableEvents.has(e.name)) continue;
  check(e.spec[0] !== "S10.3", `event-catalogue ${e.name}: not in the §S10.3 table, so spec[0] must name its defining section`);
  check(plan.includes("`" + e.name + "`"), `event-catalogue ${e.name}: plan.md never names it`);
}

// ---------- 2. classes, consent, criticality, sampling
const s107 = section("### S10.7 Transport", "### S10.8");
const complianceList = s107.match(/Compliance-class events \(([^)]*)\)/);
check(Boolean(complianceList), "plan.md §S10.7 rule 0: compliance list not found");
const compliancePatterns = complianceList ? [...complianceList[1].matchAll(/`([a-z_*]+)`/g)].map((m) => m[1]) : [];
const isCompliance = (n) => compliancePatterns.some((p) => (p.endsWith("*") ? n.startsWith(p.slice(0, -1)) : n === p));
const expectedClasses = (n) => {
  if (isCompliance(n)) return ["compliance"];
  if (n.startsWith("ad_") || n === "pause_ad_shown") return ["advertising", "analytics"];
  if (n === "error" || n === "capability_report") return ["diagnostics", "analytics"];
  if (["memory_warning", "thermal_warning", "decoder_reset", "abr_decision", "drm_session_rebuilt"].includes(n)) return ["diagnostics"];
  return ["analytics"];
};
const consentOf = { analytics: "analytics", advertising: "advertising", diagnostics: "diagnostics", compliance: "necessary" };
const s109 = section("### S10.9 Sampling", "### S10.10");
const highVolume = new Set([...(s109.match(/high-volume events \(([^)]*)\)/)?.[1] ?? "").matchAll(/`([a-z_]+)`/g)].map((m) => m[1]));
for (const line of s103.split(/\r?\n/)) for (const m of line.matchAll(/`([a-z_]+)` \(sampled/g)) highVolume.add(m[1]);
check(highVolume.size === 4, `plan.md §S10.9/§S10.3: expected 4 sampleable events, parsed ${[...highVolume]}`);
for (const e of events) {
  check(JSON.stringify(e.classes) === JSON.stringify(expectedClasses(e.name)), `event-catalogue ${e.name}: classes ${e.classes}, expected ${expectedClasses(e.name)}`);
  check(sameSet(Object.keys(e.consentByClass), e.classes), `event-catalogue ${e.name}: consentByClass keys must equal classes`);
  for (const c of e.classes) check(e.consentByClass[c] === consentOf[c], `event-catalogue ${e.name}: consent for class ${c} must be ${consentOf[c]} (§S10.10 rule 1)`);
  const critical = e.classes.includes("compliance") || e.name === "error" || e.name === "session_end";
  check(e.critical === critical, `event-catalogue ${e.name}: critical must be ${critical} (§S10.7 rule 2)`);
  check(e.sampleable === highVolume.has(e.name), `event-catalogue ${e.name}: sampleable must be ${highVolume.has(e.name)} (§S10.9)`);
  if (critical || e.name === "session_start") check(!e.sampleable, `event-catalogue ${e.name}: never sampled (§S10.9)`);
  check(e.dataType === pascal(e.name) + "Data", `event-catalogue ${e.name}: dataType must be ${pascal(e.name)}Data`);
}

// ---------- 3. analytics-batch.schema.json
const defs = batch.$defs;
const ev = defs.AnalyticsEvent;
check(JSON.stringify(ev.properties.event.enum) === JSON.stringify(events.map((e) => e.name)), "analytics-batch: AnalyticsEvent.event enum must list the catalogue events in catalogue order");
function dataRules(schema, where, prefix) {
  const out = new Map();
  for (const r of schema.allOf ?? []) {
    const name = r.if?.properties?.event?.const;
    const ref = r.then?.properties?.data?.$ref;
    check(Boolean(name && ref), `${where}: every allOf entry must be if event const → then data $ref`);
    check(!out.has(name), `${where}: two data rules for ${name}`);
    check(ref?.startsWith(prefix), `${where}: data rule of ${name} must reference ${prefix}…`);
    out.set(name, ref?.slice(prefix.length));
  }
  return out;
}
const ruleOf = dataRules(ev, "analytics-batch AnalyticsEvent", "#/$defs/");
check(ruleOf.size === events.length, `analytics-batch: ${ruleOf.size} data rules for ${events.length} events`);
const usedData = new Set();
for (const e of events) {
  check(ruleOf.get(e.name) === e.dataType, `analytics-batch: data rule of ${e.name} must reference $defs/${e.dataType}`);
  const d = defs[e.dataType];
  check(Boolean(d), `analytics-batch: missing $defs/${e.dataType}`);
  if (d) check(d.title === e.dataType && d.additionalProperties === false, `analytics-batch: $defs/${e.dataType} needs title ${e.dataType} and additionalProperties false`);
  usedData.add(e.dataType);
}
for (const k of Object.keys(defs)) if (k.endsWith("Data") && !usedData.has(k)) check(false, `analytics-batch: $defs/${k} is not used by any event`);
for (const [k, d] of Object.entries(defs)) if (d.type === "object" || d.properties) check(d.title === k, `analytics-batch: $defs/${k} must have title ${k}`);

// ---------- 4. analytics-event.schema.json (expanded NDJSON form)
for (const k of Object.keys(ev.properties)) {
  check(expanded.properties[k]?.$ref === `${batch.$id}#/$defs/AnalyticsEvent/properties/${k}`, `analytics-event: property ${k} must reference AnalyticsEvent/properties/${k}`);
}
for (const k of ["schema", "batch_id", "sent_at", "dropped_events", "dropped_critical_events"]) check(expanded.properties[k]?.$ref === `${batch.$id}#/properties/${k}`, `analytics-event: property ${k} must reference the batch property`);
check(expanded.properties.context?.$ref === `${batch.$id}#/$defs/AnalyticsContext`, "analytics-event: context must reference AnalyticsContext");
for (const r of [...ev.required, ...batch.required.filter((r) => r !== "events")]) check(expanded.required.includes(r), `analytics-event: ${r} must be required`);
const expandedRules = dataRules(expanded, "analytics-event", `${batch.$id}#/$defs/`);
check(expandedRules.size === ruleOf.size && [...ruleOf].every(([n, t]) => expandedRules.get(n) === t), "analytics-event: its data rules must equal those of AnalyticsEvent");

// ---------- 5. v1/events.proto
const messages = new Map();
{
  // parse message blocks (nested ones are flattened by name)
  const lines = proto.split(/\r?\n/);
  const stack = [];
  for (const raw of lines) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    let m;
    if ((m = line.match(/^message (\w+) \{$/))) { stack.push(m[1]); messages.set(m[1], { fields: new Map(), oneof: new Map() }); continue; }
    if (line.startsWith("oneof ")) { stack.push("#oneof"); continue; }
    if (line === "}") { stack.pop(); continue; }
    const owner = [...stack].reverse().find((s) => s !== "#oneof");
    if (!owner) continue;
    if ((m = line.match(/^(optional |repeated )?([\w.<>, ]+?) (\w+) = (\d+);$/))) {
      const target = stack[stack.length - 1] === "#oneof" ? messages.get(owner).oneof : messages.get(owner).fields;
      target.set(m[3], { optional: m[1] === "optional ", type: m[2], num: Number(m[4]) });
    }
  }
}
const nullable = (s) => (Array.isArray(s.type) && s.type.includes("null")) || (s.oneOf ?? []).some((x) => x.type === "null");
const isObjectRef = (s) => {
  const r = s.$ref ?? (s.oneOf ?? []).find((x) => x.$ref)?.$ref;
  const t = r?.startsWith("#/$defs/") ? defs[r.slice(8)] : null;
  return Boolean(t && (t.type === "object" || t.properties));
};
function compare(msgName, jsonDef, { skip = [], extra = [] } = {}) {
  const msg = messages.get(msgName);
  check(Boolean(msg), `events.proto: message ${msgName} missing`);
  if (!msg) return;
  const jsonNames = Object.keys(jsonDef.properties).filter((k) => !skip.includes(k));
  const protoNames = [...msg.fields.keys()].filter((k) => !extra.includes(k));
  check(sameSet(jsonNames, protoNames), `events.proto ${msgName}: fields [${protoNames}] differ from JSON [${jsonNames}]`);
  for (const k of jsonNames) {
    const f = msg.fields.get(k);
    if (!f) continue;
    const s = jsonDef.properties[k];
    const scalar = !f.type.startsWith("map<") && f.type !== "google.protobuf.Struct" && !isObjectRef(s) && !messages.has(f.type) && !messages.has(f.type.split(".").pop());
    const optionalInJson = nullable(s) || (!(jsonDef.required ?? []).includes(k) && s.default === undefined);
    if (scalar && s.type !== "array") check(f.optional === optionalInJson, `events.proto ${msgName}.${k}: ${optionalInJson ? "nullable or optional in JSON, must be proto3 optional" : "required (or defaulted) and non-null in JSON, must not be optional"}`);
  }
}
compare("Batch", batch);
compare("Context", defs.AnalyticsContext);
compare("Device", defs.AnalyticsContextDevice);
compare("App", defs.AnalyticsContextApp);
compare("Sdk", defs.AnalyticsContextSdk);
compare("User", defs.AnalyticsContextUser);
compare("Consent", defs.AnalyticsContextConsent);
compare("Content", defs.AnalyticsEventContent, { extra: ["metadata"] });
compare("Playback", defs.AnalyticsEventPlayback);
compare("Event", ev, { skip: ["data"] });
const payload = messages.get("Event")?.oneof ?? new Map();
check(payload.get("data")?.type === "google.protobuf.Struct", "events.proto: Event.payload must contain google.protobuf.Struct data");
const typed = [...payload.keys()].filter((k) => k !== "data");
check(sameSet(typed, ["heartbeat", ...highVolume]), `events.proto: typed payloads [${typed}] must be heartbeat plus the sampleable events [${[...highVolume]}]`);
for (const name of typed) {
  const e = byName.get(name);
  check(Boolean(e), `events.proto: typed payload ${name} is not a catalogue event`);
  if (!e) continue;
  check(payload.get(name).type === e.dataType, `events.proto: payload ${name} must have type ${e.dataType}`);
  compare(e.dataType, defs[e.dataType]);
}

// ---------- report
if (problems.length) {
  console.error(`check-analytics: ${problems.length} problem(s) in ${checks} checks:\n  ` + problems.join("\n  "));
  process.exit(1);
}
console.log(`check-analytics: OK (${events.length} events, ${tableEvents.size} from the §S10.3 table, ${typed.length} typed protobuf payloads; ${checks} checks)`);
