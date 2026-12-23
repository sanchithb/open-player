#!/usr/bin/env node
// Builds the OpenPlayer design-token outputs with Style Dictionary 5 (spec §S14.1, ADR 009).
//
//   node src/build.mjs                 build into schemas/tokens/generated/
//   node src/build.mjs --out <dir>     build into another directory
//   node src/build.mjs --check         build into a temporary directory and fail (exit 1)
//                                      when schemas/tokens/generated/ differs from it
//
// The token model (model.mjs) validates the source and resolves every theme × layout;
// Style Dictionary parses the DTCG source, applies the name transforms below and writes
// one file per custom format (formats.mjs).

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import StyleDictionary from "style-dictionary";
import * as formats from "./formats.mjs";
import { camel, kebab, loadModel, OUTPUT_REL, REPO_ROOT, snake, SOURCE_PATH } from "./model.mjs";

export const DEFAULT_OUT = path.join(REPO_ROOT, OUTPUT_REL);
const posix = (p) => p.split(path.sep).join("/");

/** Files written by build(), relative to the output directory. */
export const OUTPUT_FILES = Object.freeze([
  "README.md",
  "web/tokens.css",
  "web/tokens.json",
  "android/values/op_tokens.xml",
  "compose/OpTokens.kt",
  "apple/OPTokens.swift",
  "cpp/op_tokens.hpp",
  "roku/OpTokens.brs",
  "harmony/resources/base/element/color.json",
  "harmony/resources/base/element/float.json",
  "harmony/resources/base/element/integer.json",
  "harmony/resources/base/element/string.json",
]);

/**
 * Builds every output into `outDir`. Files are overwritten, never deleted: `--check`
 * reports stale files left behind by a renamed output.
 * @param {{ outDir?: string, sourcePath?: string }} [options]
 */
export async function build({ outDir = DEFAULT_OUT, sourcePath = SOURCE_PATH } = {}) {
  const model = loadModel(sourcePath);
  const nameTransform = (fn) => ({ type: "name", transform: (token) => fn(token.path.join(".")) });
  const fmt = (render) => ({ dictionary }) => render(model, dictionary.allTokens);
  const dir = (sub) => `${posix(path.join(outDir, sub))}/`;
  const file = (destination, format, options) => ({ destination, format, ...(options ? { options } : {}) });

  const sd = new StyleDictionary({
    source: [posix(sourcePath)],
    usesDtcg: true,
    log: { verbosity: "silent", warnings: "error", errors: { brokenReferences: "throw" } },
    hooks: {
      transforms: {
        "op/name/kebab": nameTransform(kebab),
        "op/name/snake": nameTransform(snake),
        "op/name/camel": nameTransform(camel),
        "op/name/path": nameTransform((p) => p),
      },
      formats: {
        "op/index": () => formats.renderIndex(model),
        "op/css": fmt(formats.renderCss),
        "op/json": fmt(formats.renderJson),
        "op/android-xml": fmt(formats.renderAndroidXml),
        "op/compose": fmt(formats.renderCompose),
        "op/swift": fmt(formats.renderSwift),
        "op/cpp": fmt(formats.renderCpp),
        "op/roku": fmt(formats.renderRoku),
        "op/harmony": ({ dictionary, options }) => formats.renderHarmony(model, dictionary.allTokens, options.resource),
      },
    },
    platforms: {
      index: { transforms: ["op/name/path"], buildPath: dir(""), files: [file("README.md", "op/index")] },
      web: { transforms: ["op/name/kebab"], buildPath: dir("web"), files: [file("tokens.css", "op/css"), file("tokens.json", "op/json")] },
      android: { transforms: ["op/name/snake"], buildPath: dir("android/values"), files: [file("op_tokens.xml", "op/android-xml")] },
      compose: { transforms: ["op/name/camel"], buildPath: dir("compose"), files: [file("OpTokens.kt", "op/compose")] },
      apple: { transforms: ["op/name/camel"], buildPath: dir("apple"), files: [file("OPTokens.swift", "op/swift")] },
      cpp: { transforms: ["op/name/snake"], buildPath: dir("cpp"), files: [file("op_tokens.hpp", "op/cpp")] },
      roku: { transforms: ["op/name/path"], buildPath: dir("roku"), files: [file("OpTokens.brs", "op/roku")] },
      harmony: {
        transforms: ["op/name/snake"],
        buildPath: dir("harmony/resources/base/element"),
        files: ["color", "float", "integer", "string"].map((r) => file(`${r}.json`, "op/harmony", { resource: r })),
      },
    },
  });
  await sd.buildAllPlatforms();
  return model;
}

/** Relative paths (posix) of every file under `dir`. */
async function listFiles(dir, prefix = "") {
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const out = [];
  for (const d of names) {
    const rel = prefix ? `${prefix}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...(await listFiles(path.join(dir, d.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

/**
 * Builds into a temporary directory and compares it with `committedDir`.
 * @returns {Promise<string[]>} problems (empty when up to date)
 */
export async function check({ committedDir = DEFAULT_OUT, sourcePath = SOURCE_PATH } = {}) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "op-tokens-"));
  try {
    await build({ outDir: tmp, sourcePath });
    const fresh = await listFiles(tmp);
    const committed = await listFiles(committedDir);
    const problems = [];
    for (const f of fresh) {
      if (!committed.includes(f)) problems.push(`missing: ${f}`);
      else if ((await readFile(path.join(tmp, f), "utf8")) !== (await readFile(path.join(committedDir, f), "utf8"))) problems.push(`out of date: ${f}`);
    }
    for (const f of committed) if (!fresh.includes(f)) problems.push(`stale (no longer generated): ${f}`);
    return problems;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function main(argv) {
  const outIdx = argv.indexOf("--out");
  if (argv.includes("--check")) {
    const problems = await check();
    if (problems.length) {
      console.error(`${posix(OUTPUT_REL)} is not up to date with ${posix(path.relative(REPO_ROOT, SOURCE_PATH))}:\n  ${problems.join("\n  ")}\nRun: pnpm --filter @openplayer/design-tokens build`);
      return 1;
    }
    console.log(`${posix(OUTPUT_REL)} is up to date.`);
    return 0;
  }
  const outDir = outIdx >= 0 ? path.resolve(argv[outIdx + 1] ?? "") : DEFAULT_OUT;
  const model = await build({ outDir });
  console.log(`${model.tokens.length} tokens -> ${posix(path.relative(process.cwd(), outDir)) || "."} (${OUTPUT_FILES.length} files)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e.message ?? e); process.exit(2); });
}
