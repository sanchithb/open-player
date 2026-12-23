#!/usr/bin/env node
// @openplayer/schema-tools command line (tools/schema-tools/README.md).
//
//   node tools/schema-tools/src/cli.mjs generate [--check] [--manifest <file>]... [--lang <language>]... [--strict]
//   node tools/schema-tools/src/cli.mjs validate [--schemas <dir>]
//   node tools/schema-tools/src/cli.mjs bundle <schema name> [--manifest <file>] [--out <file>]
//   node tools/schema-tools/src/cli.mjs quicktype-compare --out <dir> [--manifest <file>]
//
// Exit codes: 0 success, 1 problems found (or, with --check, generated files out of date), 2 crash.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { bundleSchema } from "./bundle.mjs";
import { DEFAULT_MANIFESTS, REPO_ROOT, generate, loadProject } from "./codegen.mjs";
import { main as validateMain } from "./validate.mjs";

const argv = process.argv.slice(2);
const command = argv[0];
const all = (name) => argv.flatMap((a, i) => (a === name && argv[i + 1] ? [argv[i + 1]] : []));
const one = (name) => all(name)[0];
const flag = (name) => argv.includes(name);

async function run() {
  switch (command) {
    case "generate": {
      const manifests = all("--manifest").length ? all("--manifest") : DEFAULT_MANIFESTS;
      const languages = all("--lang").length ? all("--lang") : undefined;
      const check = flag("--check");
      const r = await generate({ manifests, check, languages });
      for (const w of r.warnings) console.warn(`warning: ${w}`);
      if (!r.ok) {
        console.error(`\n${r.problems.length} problem(s):\n  ${r.problems.join("\n  ")}`);
        return 1;
      }
      if (flag("--strict") && r.warnings.length) {
        console.error(`\n--strict: ${r.warnings.length} warning(s) treated as errors`);
        return 1;
      }
      console.log(check ? `generated code is up to date (${r.unchanged} files)` : `generated ${r.written} file(s), ${r.unchanged} unchanged`);
      return 0;
    }
    case "validate":
      return validateMain(argv.slice(1));
    case "bundle": {
      const name = argv[1];
      if (!name || name.startsWith("--")) throw new Error("usage: bundle <schema name> [--manifest <file>] [--out <file>]");
      const { set } = await loadProject(one("--manifest") ?? DEFAULT_MANIFESTS[0]);
      const bundled = bundleSchema(set, name);
      const text = JSON.stringify(bundled, null, 2) + "\n";
      if (one("--out")) {
        await mkdir(path.dirname(path.resolve(one("--out"))), { recursive: true });
        await writeFile(path.resolve(one("--out")), text);
      } else process.stdout.write(text);
      return 0;
    }
    case "quicktype-compare": {
      const out = one("--out");
      if (!out) throw new Error("usage: quicktype-compare --out <dir> [--manifest <file>]");
      const { quicktypeCompare } = await import("./quicktype-compare.mjs");
      await quicktypeCompare({ manifest: one("--manifest") ?? DEFAULT_MANIFESTS[1], outDir: path.resolve(out), repoRoot: REPO_ROOT });
      return 0;
    }
    default:
      console.error("usage: cli.mjs <generate|validate|bundle|quicktype-compare> [options] (see tools/schema-tools/README.md)");
      return 2;
  }
}

run().then((code) => process.exit(code), (e) => { console.error(e?.stack ?? e); process.exit(2); });
