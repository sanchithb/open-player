#!/usr/bin/env node
// End-to-end conformance run in real browsers: for each browser, the runner (with the local media server of
// tools/test-streams embedded) and the Playwright-driven web agent (conformance/agents/web) over the vectors.
//
//   node conformance/scripts/e2e-web.mjs [--build] [--browsers chromium,firefox,webkit] [--vectors <glob>]
//        [--only <id,id>] [--reports <dir>] [--headed] [--channel chrome] [--verbose] [--no-generate]
//
// --build compiles @openplayer/core, @openplayer/web, the two engines and the runner (tsc) and bundles the agent
// (esbuild). The reference streams are generated first when conformance/streams/generated/manifest.json is missing
// (tools/test-streams/generate.mjs; needs ffmpeg) unless --no-generate. Reports: <dir>/web-<browser>.json and
// .junit.xml (default conformance/reports), plus web-summary.json. Browsers run one after another (real playback
// timing). Exit code: 0 only when every applicable vector passed in every browser; 1 otherwise; 2 for set-up
// problems.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const argv = process.argv.slice(2);
const opt = (name, d) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const flag = (name) => argv.includes(name);
const rel = (f) => path.relative(repo, f).split(path.sep).join("/");

const browsers = opt("--browsers", "chromium,firefox,webkit").split(",").map((s) => s.trim()).filter(Boolean);
for (const b of browsers) {
  if (!["chromium", "firefox", "webkit"].includes(b)) {
    console.error(`e2e-web: unknown browser ${b} (chromium, firefox, webkit)`);
    process.exit(2);
  }
}
const reportsDir = path.resolve(repo, opt("--reports", "conformance/reports"));

// Capabilities each browser must report: the matrix (web.json) has to keep format:dash/hls optional for WebKit on
// Windows (no MediaSource), so the floor per browser keeps Chromium and Firefox from silently losing them. The overlay
// and command capabilities are optional in every matrix (the JVM and Android agents lack them); every browser must
// keep them (OVERLAY_FLOOR).
const OVERLAY_FLOOR = [
  "ackCapture", "appLifecycle", "overlayInput", "overlaySurface", "overlayDom", "overlayTamper", "overlayScheduler", "inbandOverlays",
  "commandChannel", "commandTransport:websocket", "commandTransport:sse", "commandTransport:poll",
];
const FLOOR = {
  chromium: ["realMedia", "format:dash", "format:hls", "format:progressive", "engineFormat:shaka.dash", "engineFormat:shaka.hls", "engineFormat:native.progressive", "keySystem:clearkey", "encryptionScheme:clearkey.cbcs", "keySystem:hls-aes-128", "testPlugins", "screenshot"],
  firefox: ["realMedia", "format:dash", "format:hls", "format:progressive", "engineFormat:shaka.dash", "engineFormat:shaka.hls", "engineFormat:native.progressive", "keySystem:clearkey", "encryptionScheme:clearkey.cbcs", "keySystem:hls-aes-128", "testPlugins", "screenshot"],
  webkit: ["realMedia", "format:progressive", "engineFormat:native.progressive", "screenshot"],
};
for (const b of Object.keys(FLOOR)) FLOOR[b].push(...OVERLAY_FLOOR);

const sh = (cmd, args) => spawnSync(cmd, args, { cwd: repo, stdio: "inherit", shell: process.platform === "win32" });

if (flag("--build")) {
  for (const pkg of ["@openplayer/core", "@openplayer/web", "@openplayer/engine-shaka", "@openplayer/engine-native", "@openplayer/conformance-runner"]) {
    if (sh("pnpm", ["--filter", pkg, "build"]).status !== 0) {
      console.error(`e2e-web: build of ${pkg} failed`);
      process.exit(2);
    }
  }
  if (sh(process.execPath, [path.join(repo, "conformance/agents/web/build.mjs")]).status !== 0) {
    console.error("e2e-web: bundling the web agent failed");
    process.exit(2);
  }
}

const runnerDist = path.join(repo, "conformance/runner/dist/run.js");
for (const f of [runnerDist, path.join(repo, "conformance/agents/web/dist/agent.js")]) {
  if (!existsSync(f)) {
    console.error(`e2e-web: ${rel(f)} is missing; run with --build (or task conformance:web:build)`);
    process.exit(2);
  }
}

if (!existsSync(path.join(repo, "conformance/streams/generated/manifest.json"))) {
  if (flag("--no-generate")) {
    console.error("e2e-web: conformance/streams/generated is empty and --no-generate was given; run task teststreams:generate");
    process.exit(2);
  }
  console.log("e2e-web: generating the reference streams (tools/test-streams/generate.mjs)");
  if (sh(process.execPath, [path.join(repo, "tools/test-streams/generate.mjs")]).status !== 0) {
    console.error("e2e-web: stream generation failed (ffmpeg with libx264 is required)");
    process.exit(2);
  }
}

const { run } = await import(pathToFileURL(runnerDist).href);
const { drive } = await import(pathToFileURL(path.join(repo, "conformance/agents/web/driver.mjs")).href);
const vectors = opt("--vectors", path.join(repo, "conformance/vectors/**/*.json").split(path.sep).join("/"));
const only = opt("--only");

const summary = [];
let exitCode = 0;
mkdirSync(reportsDir, { recursive: true });
for (const browser of browsers) {
  console.log(`\n=== ${browser} ===`);
  let mediaBase = null;
  let driving = null;
  const abort = new AbortController();
  const report = path.join(reportsDir, `web-${browser}.json`);
  const junit = path.join(reportsDir, `web-${browser}.junit.xml`);
  const options = {
    vectors: [vectors],
    repoRoot: repo,
    port: 0,
    agentTimeoutMs: 120000,
    rpcTimeoutMs: 30000,
    retries: 1,
    report,
    junit,
    artifactsDir: path.join(reportsDir, `artifacts-${browser}`),
    startMediaServer: true,
    mediaOrigin: "http://127.0.0.1:0",
    signal: abort.signal,
    onMedia: (base) => {
      mediaBase = base;
    },
    onListening: (url) => {
      driving = drive({ runner: url.replace("://localhost:", "://127.0.0.1:"), browser, media: mediaBase ? [new URL(mediaBase).origin] : [], headed: flag("--headed"), channel: opt("--channel", null), verbose: flag("--verbose"), timeoutMs: 3600000 });
      // A driver that ends before the runner (launch failure, page error) aborts the wait for an agent.
      driving.then((d) => {
        if (d.code !== 0) abort.abort(`${browser} driver: ${d.status}${d.detail ? ` (${d.detail})` : ""}`);
      });
    },
  };
  if (only) options.only = only.split(",");
  let result = null;
  try {
    result = await run(options);
  } catch (e) {
    console.error(`e2e-web: ${browser}: runner failed: ${e.stack ?? e.message}`);
  }
  const d = driving ? await driving : { code: 2, status: "error", detail: "the driver was not started" };
  if (d.code !== 0) console.error(`e2e-web: ${browser}: driver ended with ${d.status}${d.detail ? `: ${d.detail}` : ""}`);
  const s = result?.report.summary ?? null;
  const caps = result?.report.agent?.capabilities ?? [];
  const missing = result?.report.agent ? FLOOR[browser].filter((c) => !caps.includes(c)) : [];
  if (missing.length) console.error(`e2e-web: ${browser} lacks ${missing.join(", ")}, which every ${browser} build must have (FLOOR in e2e-web.mjs)`);
  summary.push({ browser, model: result?.report.agent?.model ?? null, summary: s, report: rel(report), junit: rel(junit), driver: d, missingCapabilities: missing });
  if (!result || result.exitCode !== 0 || d.code !== 0 || missing.length) exitCode = 1;
}

writeFileSync(path.join(reportsDir, "web-summary.json"), JSON.stringify({ startedAt: new Date().toISOString(), browsers: summary }, null, 2) + "\n");
console.log("\n=== web conformance ===");
for (const r of summary) {
  const s = r.summary;
  console.log(`${r.browser.padEnd(9)} ${r.model ?? "?"}: ${s ? `${s.passed} passed, ${s.failed} failed, ${s["not-applicable"]} not-applicable, ${s.error} error (pass rate ${s.passRate === null ? "n/a" : (s.passRate * 100).toFixed(1) + " %"})` : "no report"} → ${r.report}`);
}
process.exit(exitCode);
