#!/usr/bin/env node
// Bundles the browser conformance agent (src/main.ts) with esbuild into dist/: agent.js (one ES module with
// @openplayer/web, the Shaka and native engines and Shaka itself) and index.html.
//
//   node conformance/agents/web/build.mjs [--watch] [--minify]
//
// Inputs are the built packages (dist/ of @openplayer/core, @openplayer/web, @openplayer/engine-shaka and
// @openplayer/engine-native): build them first (conformance/scripts/e2e-web.mjs --build does).
//
// @openplayer/core is a direct dependency. pnpm links it to the same directory @openplayer/web links, and esbuild
// follows symlinks to real paths, so the bundle holds one core instance (OpenPlayerError and HttpError identity).
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "dist");
const argv = process.argv.slice(2);

for (const pkg of ["core", "web", "engine-shaka", "engine-native"]) {
  if (!existsSync(path.join(here, "../../../packages/js", pkg, "dist", "index.js"))) {
    console.error(`build: packages/js/${pkg}/dist is missing; run pnpm --filter @openplayer/${pkg} build first`);
    process.exit(2);
  }
}

mkdirSync(out, { recursive: true });
copyFileSync(path.join(here, "static", "index.html"), path.join(out, "index.html"));
const options = {
  entryPoints: [path.join(here, "src", "main.ts")],
  outfile: path.join(out, "agent.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome109", "firefox115", "safari15"],
  sourcemap: true,
  minify: argv.includes("--minify"),
  legalComments: "linked",
  logLevel: "warning",
  // The Shaka build references Node globals only behind feature checks.
  define: { "process.env.NODE_ENV": '"production"' },
};
if (argv.includes("--watch")) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log(`build: watching; output in ${path.relative(process.cwd(), out)}`);
} else {
  const r = await esbuild.build({ ...options, metafile: true });
  const bytes = Object.values(r.metafile.outputs).reduce((a, o) => a + o.bytes, 0);
  console.log(`build: ${path.relative(process.cwd(), out)}/agent.js (${(bytes / 1024).toFixed(0)} KiB with source map)`);
}
