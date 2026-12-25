#!/usr/bin/env node
// Licence check (ADR 0012): LICENSE is the MIT + NO CLAUDE License 1.0 with the project's copyright line,
// LICENSES/LicenseRef-MITNC-1.0.txt and the LICENSE of every published package are identical to it, and every
// package.json of the workspace declares "license": "LicenseRef-MITNC-1.0". Exit 1 with one line per problem.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ID = "LicenseRef-MITNC-1.0";
// Built from parts: a literal SPDX tag in this file would be read by `reuse lint` as this file's own licence.
const SPDX_TAG = ["SPDX", "License", "Identifier"].join("-");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(path.join(root, p), "utf8");
const problems = [];

const licence = read("LICENSE");
if (!licence.startsWith(`MIT + NO CLAUDE License (MITNC-1.0)\n${SPDX_TAG}: ${ID}\n`)) problems.push("LICENSE: not the MITNC-1.0 text");
if (!licence.includes("Copyright (c) 2026 OpenPlayer contributors")) problems.push("LICENSE: copyright line is not \"Copyright (c) 2026 OpenPlayer contributors\"");
if (!existsSync(path.join(root, "LICENSES", `${ID}.txt`)) || read(`LICENSES/${ID}.txt`) !== licence) problems.push(`LICENSES/${ID}.txt: missing or different from LICENSE`);

// Workspace packages: pnpm-workspace.yaml globs, resolved one directory level deep (packages/js/*, tools/*, …).
const globs = [...read("pnpm-workspace.yaml").matchAll(/^\s*-\s*["']?([^"'\n]+?)["']?\s*$/gm)].map((m) => m[1]);
const dirs = new Set(["."]);
for (const g of globs) {
  if (g.startsWith("!")) continue;
  if (g.endsWith("/*")) {
    const base = g.slice(0, -2);
    const abs = path.join(root, base);
    if (!existsSync(abs)) continue;
    for (const d of readdirSync(abs, { withFileTypes: true })) {
      if (d.isDirectory() && existsSync(path.join(abs, d.name, "package.json"))) dirs.add(`${base}/${d.name}`);
    }
  } else if (existsSync(path.join(root, g, "package.json"))) dirs.add(g);
}
for (const d of [...dirs].sort()) {
  const pkg = JSON.parse(read(path.join(d, "package.json")));
  const where = d === "." ? "package.json" : `${d}/package.json`;
  if (pkg.license !== ID) problems.push(`${where}: license is ${JSON.stringify(pkg.license)}, expected "${ID}"`);
  if (pkg.private !== true) {
    const copy = path.join(d, "LICENSE");
    if (!existsSync(path.join(root, copy)) || read(copy) !== licence) problems.push(`${copy}: a published package needs a copy of the root LICENSE`);
  }
}
if (problems.length) {
  for (const p of problems) console.error(`licence: ${p}`);
  process.exit(1);
}
console.log(`licence: LICENSE, LICENSES/${ID}.txt and ${dirs.size} package(s) are consistent (ADR 0012)`);
