#!/usr/bin/env node
// Consistency checks for the error catalogue, messages and platform mappings (G0.7).
//   node schemas/errors/check-errors.mjs [--plan <path to plan.md>]
// Plain Node (no dependencies). Schema validation itself is done by tools/schema-tools (validate.mjs);
// this script checks what JSON Schema cannot: uniqueness, cross-references and agreement with plan.md
// §S13.2–§S13.5. Exit code 0 = consistent.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const argPlan = process.argv.indexOf("--plan");
const planPath = argPlan > 0 ? path.resolve(process.argv[argPlan + 1]) : path.resolve(here, "../../plan.md");
const readJson = (f) => JSON.parse(readFileSync(path.join(here, f), "utf8"));

const catalogue = readJson("catalogue.json");
const messages = readJson("messages.en.json");
const mappings = readJson("platform-mappings.json");
const plan = readFileSync(planPath, "utf8");

const problems = [];
const fail = (msg) => problems.push(msg);
let checks = 0;
const check = (cond, msg) => { checks++; if (!cond) fail(msg); };

// ---------- helpers: plan.md sections and tables
function section(startHeading, endHeading) {
  const s = plan.indexOf(startHeading);
  if (s < 0) throw new Error(`plan.md: heading not found: ${startHeading}`);
  const e = plan.indexOf(endHeading, s + startHeading.length);
  return plan.slice(s, e < 0 ? undefined : e);
}
function splitRow(line) {
  // splits a Markdown table row; pipes inside code spans and escaped pipes stay in the cell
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
function tables(text) {
  // returns [{header: [...], rows: [[...]]}]
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("|")) { cur = null; continue; }
    const cells = splitRow(line);
    if (!cur) { cur = { header: cells, rows: [] }; out.push(cur); continue; }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    cur.rows.push(cells);
  }
  return out;
}
function expandCodes(text) {
  // "1002–1004, 1007" → [1002, 1003, 1004, 1007]; also "500–503"
  const out = [];
  for (const m of text.matchAll(/(\d{3,4})(?:\s*[–-]\s*(\d{3,4}))?/g)) {
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let c = a; c <= b; c++) out.push(c);
  }
  return out;
}

// ---------- 1. catalogue: uniqueness, ordering, internal rules
const entries = catalogue.errors;
const byCode = new Map();
const byName = new Map();
for (const e of entries) {
  check(!byCode.has(e.code), `catalogue: duplicate code ${e.code}`);
  check(!byName.has(e.name), `catalogue: duplicate name ${e.name}`);
  byCode.set(e.code, e);
  byName.set(e.name, e);
}
for (let i = 1; i < entries.length; i++) check(entries[i - 1].code < entries[i].code, `catalogue: codes not in ascending order at ${entries[i].code}`);
const expectedCategory = (code) => {
  if (code < 2000) return ["network"];
  if (code < 3000) return ["manifest"];
  if (code < 4000) return ["media"];
  if (code < 5000) return ["drm"];
  if (code < 6000) return ["ads"];
  if (code < 6100) return ["overlay"];
  if (code < 7000) return ["command"];
  if (code < 8000) return ["config", "security", "platform"];
  if (code < 9000) return ["analytics", "storage"];
  return ["platform"];
};
for (const e of entries) {
  check(expectedCategory(e.code).includes(e.category), `catalogue ${e.code}: category ${e.category} not allowed for its range (${expectedCategory(e.code).join("|")})`);
  check(e.severities.includes(e.severity), `catalogue ${e.code}: severities must contain severity`);
  check((e.severities.length > 1) === Boolean(e.escalation), `catalogue ${e.code}: escalation must be present exactly when severities has more than one value`);
  const ads = e.code >= 5000 && e.code < 6000;
  check(ads === Array.isArray(e.vastCodes), `catalogue ${e.code}: vastCodes must be present exactly for 5xxx codes`);
  if (ads) check(!e.severities.includes("fatal"), `catalogue ${e.code}: ad errors are never fatal to content (§S13.3)`);
  check(e.spec[0] === "S13.3", `catalogue ${e.code}: spec must start with S13.3`);
  if (e.autoRetry) check(e.retryable, `catalogue ${e.code}: autoRetry codes must be retryable`);
  if (e.autoRetry) check(e.severities.includes("fatal"), `catalogue ${e.code}: autoRetry applies to fatal errors, so severities must include fatal`);
}

// ---------- 2. §S13.3: every code, name and cell
const s133 = section("### S13.3 Catalogue", "### S13.4");
const planCodes = new Map();
for (const t of tables(s133)) {
  if (t.header[0] !== "Code") continue;
  const col = (name) => t.header.indexOf(name);
  for (const row of t.rows) {
    const code = Number(row[0]);
    if (!Number.isInteger(code)) continue;
    const rec = { code, name: row[col("Name")].replace(/\s*\(warning\)\s*$/, "") };
    if (col("Severity") >= 0) rec.severity = row[col("Severity")];
    if (col("Raised when") >= 0) rec.raisedWhen = row[col("Raised when")];
    if (col("Recovery") >= 0) rec.recovery = row[col("Recovery")];
    if (col("`vastCode`") >= 0) rec.vast = row[col("`vastCode`")];
    check(!planCodes.has(code), `plan.md §S13.3: code ${code} listed twice`);
    planCodes.set(code, rec);
  }
}
check(planCodes.size > 0, "plan.md §S13.3: no codes parsed");
for (const [code, p] of planCodes) {
  const e = byCode.get(code);
  if (!e) { fail(`catalogue: missing code ${code} ${p.name} from plan.md §S13.3`); continue; }
  check(e.name === p.name, `catalogue ${code}: name ${e.name} differs from plan.md ${p.name}`);
  if (p.severity !== undefined) check(e.specSeverity === p.severity, `catalogue ${code}: specSeverity differs from the §S13.3 Severity cell "${p.severity}"`);
  if (p.raisedWhen !== undefined) check(e.raisedWhen === p.raisedWhen, `catalogue ${code}: raisedWhen differs from the §S13.3 cell "${p.raisedWhen}"`);
  if (p.recovery !== undefined) check(e.recovery === p.recovery, `catalogue ${code}: recovery differs from the §S13.3 cell "${p.recovery}"`);
  if (p.vast !== undefined) {
    const expected = p.vast.startsWith("—") ? [] : expandCodes(p.vast);
    check(JSON.stringify(e.vastCodes) === JSON.stringify(expected), `catalogue ${code}: vastCodes ${JSON.stringify(e.vastCodes)} differ from plan.md ${JSON.stringify(expected)}`);
  }
}
for (const e of entries) if (!e.retired) check(planCodes.has(e.code), `catalogue: code ${e.code} is not in plan.md §S13.3`);
check(byCode.has(6107) && byCode.has(9009) && byCode.has(9010), "catalogue: the G0 codes 6107, 9009 and 9010 must be present");

// ---------- 3. §S13.4 automatic retry
const s134 = section("### S13.4 Automatic retry", "### S13.5");
const retryMatch = s134.match(/for codes ([\d,\sand]+)/);
check(Boolean(retryMatch), "plan.md §S13.4: code list not found");
if (retryMatch) {
  const planRetry = expandCodes(retryMatch[1]).sort((a, b) => a - b);
  const catRetry = entries.filter((e) => e.autoRetry).map((e) => e.code).sort((a, b) => a - b);
  check(JSON.stringify(planRetry) === JSON.stringify(catRetry), `catalogue: autoRetry codes ${catRetry} differ from §S13.4 ${planRetry}`);
}

// ---------- 4. §S13.5 end-user messages
const s135 = section("### S13.5 End-user messages", "## S14.");
const keyRows = tables(s135).find((t) => t.header[0] === "Key")?.rows ?? [];
check(keyRows.length === 11, `plan.md §S13.5: expected 11 keys, parsed ${keyRows.length}`);
const expectedKey = new Map();
let otherDrmKey = null;
let elseKey = null;
const planTexts = new Map();
for (const [keyCell, codesCell, textCell] of keyRows) {
  const key = keyCell.replace(/`/g, "");
  if (/^".*"$/.test(textCell)) planTexts.set(key, textCell.slice(1, -1));
  if (/other 4xxx/.test(codesCell)) otherDrmKey = key;
  else if (/everything else/.test(codesCell)) elseKey = key;
  else for (const c of expandCodes(codesCell)) expectedKey.set(c, key);
}
for (const c of expectedKey.keys()) check(byCode.has(c), `plan.md §S13.5 names code ${c}, which is not in the catalogue`);
for (const e of entries) {
  const want = expectedKey.get(e.code) ?? (e.code >= 4000 && e.code < 5000 ? otherDrmKey : elseKey);
  check(e.userMessageKey === want, `catalogue ${e.code}: userMessageKey ${e.userMessageKey}, §S13.5 gives ${want}`);
}
const msgKeys = Object.keys(messages.messages);
for (const row of keyRows) {
  const key = row[0].replace(/`/g, "");
  check(msgKeys.includes(key), `messages.en.json: missing key ${key}`);
}
for (const k of msgKeys) check(keyRows.some((r) => r[0].replace(/`/g, "") === k), `messages.en.json: key ${k} is not in §S13.5`);
for (const [key, text] of planTexts) check(messages.messages[key] === text, `messages.en.json ${key}: text differs from §S13.5 "${text}"`);
for (const e of entries) check(msgKeys.includes(e.userMessageKey), `catalogue ${e.code}: userMessageKey ${e.userMessageKey} has no text in messages.en.json`);
check(messages.locale === "en", "messages.en.json: locale must be en");

// ---------- 5. platform mappings: references and structure
const sourceIds = new Set();
const namespaces = new Map();
for (const s of mappings.sources) {
  check(!sourceIds.has(s.id), `platform-mappings: duplicate source ${s.id}`);
  sourceIds.add(s.id);
  namespaces.set(s.id, new Set(s.namespaces));
  check(byCode.has(s.fallbackCode), `platform-mappings source ${s.id}: fallbackCode ${s.fallbackCode} not in the catalogue`);
}
const ruleIds = new Set();
for (const rule of [...mappings.common, ...mappings.rows]) {
  check(!ruleIds.has(rule.id), `platform-mappings: duplicate id ${rule.id}`);
  ruleIds.add(rule.id);
  if (rule.code !== null) {
    check(byCode.has(rule.code), `platform-mappings ${rule.id}: code ${rule.code} not in the catalogue`);
    check(!byCode.get(rule.code)?.retired, `platform-mappings ${rule.id}: code ${rule.code} is retired`);
  }
  const hs = rule.conditions?.httpStatusRange;
  if (hs) check(hs.min <= hs.max, `platform-mappings ${rule.id}: httpStatusRange min > max`);
}
for (const row of mappings.rows) {
  check(sourceIds.has(row.source), `platform-mappings ${row.id}: unknown source ${row.source}`);
  if (row.platformCode !== "*") {
    const ns = row.platformCode.split(":")[0];
    check(namespaces.get(row.source)?.has(ns), `platform-mappings ${row.id}: namespace ${ns} is not declared by source ${row.source}`);
  }
}
// a row that can never match: an unconditional row followed by a row with the same or narrower platformCode
const covers = (a, b) => a === "*" || a === b || (a.endsWith("*") && b.startsWith(a.slice(0, -1)));
for (let i = 0; i < mappings.rows.length; i++) {
  const a = mappings.rows[i];
  if (a.conditions) continue;
  for (let j = i + 1; j < mappings.rows.length; j++) {
    const b = mappings.rows[j];
    if (b.source === a.source && covers(a.platformCode, b.platformCode)) fail(`platform-mappings ${b.id}: unreachable, ${a.id} matches first`);
  }
}

// ---------- 6. §S13.2 coverage: every code named in a row has a normative row of that source
const s132 = section("### S13.2 Platform error mapping", "### S13.3");
const sourceOfLabel = (label) => {
  if (/HTMLMediaElement/.test(label)) return "web-mediaerror";
  if (/MSE \/ EME/.test(label)) return "web-mse-eme";
  if (/Media3/.test(label)) return "media3";
  if (/AVFoundation/.test(label)) return "avfoundation";
  if (/WinRT/.test(label)) return "winrt";
  if (/GStreamer/.test(label)) return "gstreamer";
  if (/AVPlay/.test(label)) return "tizen-avplay";
  if (/Roku/.test(label)) return "roku";
  if (/HarmonyOS/.test(label)) return "harmony";
  return null;
};
const s132rows = tables(s132).find((t) => t.header[0] === "Source")?.rows ?? [];
check(s132rows.length === 9, `plan.md §S13.2: expected 9 source rows, parsed ${s132rows.length}`);
for (const [label, examples] of s132rows) {
  const src = sourceOfLabel(label);
  check(src !== null && sourceIds.has(src), `platform-mappings: no source for §S13.2 row "${label}"`);
  if (!src) continue;
  const normative = mappings.rows.filter((r) => r.source === src && r.normative);
  const produced = new Set(normative.map((r) => r.code));
  const commonCodes = new Set(mappings.common.filter((c) => c.normative).map((c) => c.code));
  for (const m of examples.matchAll(/→\s*(\d{4}(?:\s*(?:\/|or)\s*\d{4})*|ignored)/g)) {
    if (m[1] === "ignored") { check(produced.has(null), `platform-mappings ${src}: §S13.2 "${m[0]}" needs a normative row with code null`); continue; }
    for (const code of m[1].match(/\d{4}/g).map(Number)) {
      check(byCode.has(code), `plan.md §S13.2 (${src}) maps to ${code}, which is not in the catalogue`);
      check(produced.has(code) || commonCodes.has(code), `platform-mappings ${src}: §S13.2 "${m[0].trim()}" but no normative row produces ${code}`);
    }
  }
  for (const m of examples.matchAll(/\((\d{4}) for a manifest[^)]*\)/g)) check(produced.has(Number(m[1])), `platform-mappings ${src}: no normative row for "${m[0]}"`);
}

// ---------- report
if (problems.length) {
  console.error(`check-errors: ${problems.length} problem(s) in ${checks} checks:\n  ` + problems.join("\n  "));
  process.exit(1);
}
console.log(`check-errors: OK (${entries.length} codes, ${mappings.rows.length} mapping rows, ${mappings.common.length} common rules, ${msgKeys.length} message keys; ${checks} checks)`);
