#!/usr/bin/env node
// End-to-end conformance run against the Swift reference agent (APPLE-1: Swift port of the reference core).
//
//   node conformance/scripts/e2e-swift.mjs [--build | --no-build] [--vectors <glob>] [--only <id,id>] [--port <n>]
//                                          [--report <file>] [--junit <file>] [--configuration debug|release]
//                                          [--swift <path to swift>] [--verbose]
//
// Every run first runs `swift build --product openplayer-conformance-agent` in packages/apple, which SwiftPM skips when the
// sources are unchanged, so a run never uses a stale agent. The runner (pnpm --filter @openplayer/conformance-runner build)
// is built when its output is missing, or always with --build. --no-build skips both builds and fails when an output is
// missing. The runner listens on --port (default: a free port), the agent is started with --runner pointing at it and
// --repo at this repository, and the exit code is the runner's: 0 only when every applicable vector passed. The agent
// selects conformance/capabilities/swift-reference.json (platform ios, its package).
//
// Swift: `swift` from PATH, else --swift or the SWIFT environment variable; on Windows, when neither is set and swift is not
// on PATH, the newest toolchain of the per-user installer (%LOCALAPPDATA%\Programs\Swift) is used with its runtime and SDK.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const apple = path.join(repo, "packages/apple");
const argv = process.argv.slice(2);
const opt = (name, d) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const flag = (name) => argv.includes(name);
const isWin = process.platform === "win32";
const product = "openplayer-conformance-agent";
const configuration = opt("--configuration", "debug");

const runnerDist = path.join(repo, "conformance/runner/dist/run.js");

function run(cmd, args, cwd, what, env = process.env) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: isWin && cmd === "pnpm", env });
  if (r.status !== 0) {
    console.error(`e2e-swift: ${what} failed (exit ${r.status ?? r.error?.message})`);
    process.exit(2);
  }
}

/** The swift executable and the environment it needs (PATH and SDKROOT for the Windows per-user installer). */
function swiftToolchain() {
  const explicit = opt("--swift", process.env.SWIFT);
  if (explicit) return { swift: explicit, env: process.env };
  const probe = spawnSync("swift", ["--version"], { stdio: "ignore" });
  if (probe.status === 0) return { swift: "swift", env: process.env };
  if (isWin && process.env.LOCALAPPDATA) {
    const base = path.join(process.env.LOCALAPPDATA, "Programs", "Swift");
    const newest = (dir) => {
      const p = path.join(base, dir);
      if (!existsSync(p)) return null;
      const names = readdirSync(p).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      return names.length ? path.join(p, names[0]) : null;
    };
    const toolchain = newest("Toolchains");
    const runtime = newest("Runtimes");
    const platform = newest("Platforms");
    if (toolchain && existsSync(path.join(toolchain, "usr", "bin", "swift.exe"))) {
      const env = { ...process.env };
      const extra = [path.join(toolchain, "usr", "bin")];
      if (runtime) extra.push(path.join(runtime, "usr", "bin"));
      const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "Path";
      env[key] = extra.join(path.delimiter) + path.delimiter + (env[key] ?? "");
      if (platform && !env.SDKROOT) env.SDKROOT = path.join(platform, "Windows.platform", "Developer", "SDKs", "Windows.sdk") + path.sep;
      return { swift: path.join(toolchain, "usr", "bin", "swift.exe"), env };
    }
  }
  console.error("e2e-swift: swift not found (install a Swift 6 toolchain, put it on PATH or pass --swift)");
  process.exit(2);
}

const noBuild = flag("--no-build");
if (!noBuild && (flag("--build") || !existsSync(runnerDist))) {
  run("pnpm", ["--filter", "@openplayer/conformance-runner", "build"], repo, "build of the conformance runner");
}
const { swift, env } = swiftToolchain();
if (!noBuild) {
  run(swift, ["build", "--product", product, "-c", configuration], apple, `swift build of ${product}`, env);
}
const binPath = spawnSync(swift, ["build", "-c", configuration, "--show-bin-path"], { cwd: apple, env, encoding: "utf8" });
const binDir = (binPath.stdout ?? "").trim().split(/\r?\n/).pop();
const agentExe = binDir ? path.join(binDir, product + (isWin ? ".exe" : "")) : "";
for (const f of [runnerDist, agentExe]) {
  if (!f || !existsSync(f)) {
    console.error(`e2e-swift: ${f ? path.relative(repo, f) : "the agent executable"} is missing; run without --no-build`);
    process.exit(2);
  }
}

const { run: runVectors } = await import(pathToFileURL(runnerDist).href);
let agent = null;
const vectors = opt("--vectors", path.join(repo, "conformance/vectors/**/*.json").split(path.sep).join("/"));
const options = {
  vectors: [vectors],
  repoRoot: repo,
  port: Number(opt("--port", "0")),
  agentTimeoutMs: 120000,
  rpcTimeoutMs: 30000,
  retries: 1,
  report: opt("--report", path.join(repo, "conformance/reports/swift.json")),
  junit: opt("--junit", path.join(repo, "conformance/reports/swift.junit.xml")),
  onListening: (url) => {
    const args = ["--runner", url.replace("localhost", "127.0.0.1"), "--repo", repo, "--once"];
    if (flag("--verbose")) args.push("--verbose");
    agent = spawn(agentExe, args, { cwd: repo, stdio: ["ignore", "inherit", "inherit"], env });
    agent.on("exit", (code) => {
      if (code && code !== 0) console.error(`e2e-swift: agent exited with ${code}`);
    });
  },
};
const only = opt("--only");
if (only) options.only = only.split(",");
let exitCode = 2;
try {
  const result = await runVectors(options);
  exitCode = result.exitCode;
} finally {
  if (agent && agent.exitCode === null) agent.kill();
}
process.exit(exitCode);
