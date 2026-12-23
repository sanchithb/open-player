#!/usr/bin/env node
// End-to-end conformance run: the runner and the Node reference agent over every vector.
//
//   node conformance/scripts/e2e.mjs [--build] [--vectors <glob>] [--only <id,id>] [--report <file>] [--junit <file>] [--verbose]
//
// --build first compiles @openplayer/core, the runner and the stub agent (tsc). The runner listens on a free
// port, the agent is started with --runner pointing at it, and the exit code is the runner's: 0 only when
// every applicable vector passed.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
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

if (flag("--build")) {
  for (const pkg of ["@openplayer/core", "@openplayer/conformance-runner", "@openplayer/conformance-agent-stub"]) {
    const r = spawnSync("pnpm", ["--filter", pkg, "build"], { cwd: repo, stdio: "inherit", shell: process.platform === "win32" });
    if (r.status !== 0) {
      console.error(`e2e: build of ${pkg} failed`);
      process.exit(2);
    }
  }
}

const runnerDist = path.join(repo, "conformance/runner/dist/run.js");
const agentDist = path.join(repo, "conformance/agents/stub-node/dist/main.js");
for (const f of [runnerDist, agentDist, path.join(repo, "packages/js/core/dist/index.js")]) {
  if (!existsSync(f)) {
    console.error(`e2e: ${path.relative(repo, f)} is missing; run with --build (or task conformance:build)`);
    process.exit(2);
  }
}

const { run } = await import(pathToFileURL(runnerDist).href);
let agent = null;
const vectors = opt("--vectors", path.join(repo, "conformance/vectors/**/*.json").split(path.sep).join("/"));
const options = {
  vectors: [vectors],
  repoRoot: repo,
  port: 0,
  agentTimeoutMs: 30000,
  rpcTimeoutMs: 30000,
  retries: 1,
  report: opt("--report", path.join(repo, "conformance/reports/e2e.json")),
  junit: opt("--junit", path.join(repo, "conformance/reports/e2e.junit.xml")),
  onListening: (url) => {
    agent = spawn(process.execPath, [agentDist, "--runner", url, "--once", ...(flag("--verbose") ? ["--verbose"] : [])], { cwd: repo, stdio: ["ignore", "inherit", "inherit"] });
    agent.on("exit", (code) => {
      if (code && code !== 0) console.error(`e2e: agent exited with ${code}`);
    });
  },
};
const only = opt("--only");
if (only) options.only = only.split(",");
let exitCode = 2;
try {
  const result = await run(options);
  exitCode = result.exitCode;
} finally {
  if (agent && agent.exitCode === null) agent.kill();
}
process.exit(exitCode);
