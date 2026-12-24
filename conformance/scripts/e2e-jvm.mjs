#!/usr/bin/env node
// End-to-end conformance run against the JVM reference agent (G1.2: Kotlin port of the reference core).
//
//   node conformance/scripts/e2e-jvm.mjs [--build | --no-build] [--vectors <glob>] [--only <id,id>] [--port <n>]
//                                        [--report <file>] [--junit <file>] [--verbose]
//
// Every run first runs `gradlew :conformance-agent-jvm:installDist` in packages/android, which Gradle skips when
// the Kotlin sources are unchanged, so a run never uses a stale agent. The runner (pnpm --filter
// @openplayer/conformance-runner build) is built when its output is missing, or always with --build.
// --no-build skips both builds and fails when an output is missing. The
// runner listens on --port (default: a free port), the agent is started with java -cp <installDist>/lib/*
// and --runner pointing at it, and the exit code is the runner's: 0 only when every applicable vector passed.
// The agent selects conformance/capabilities/jvm-reference.json (platform android, its package).
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const android = path.join(repo, "packages/android");
const argv = process.argv.slice(2);
const opt = (name, d) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const flag = (name) => argv.includes(name);
const isWin = process.platform === "win32";

const runnerDist = path.join(repo, "conformance/runner/dist/run.js");
const installDir = path.join(android, "conformance-agent-jvm/build/install/conformance-agent-jvm");
const libDir = path.join(installDir, "lib");

function run(cmd, args, cwd, what) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: isWin });
  if (r.status !== 0) {
    console.error(`e2e-jvm: ${what} failed (exit ${r.status})`);
    process.exit(2);
  }
}

const noBuild = flag("--no-build");
if (!noBuild && (flag("--build") || !existsSync(runnerDist))) {
  run("pnpm", ["--filter", "@openplayer/conformance-runner", "build"], repo, "build of the conformance runner");
}
if (!noBuild) {
  // Absolute path: cmd.exe may be configured not to search the current directory (NoDefaultCurrentDirectoryInExePath).
  const gradlew = path.join(android, isWin ? "gradlew.bat" : "gradlew");
  const quoted = isWin && /\s/.test(gradlew) ? `"${gradlew}"` : gradlew;
  const tasks = [":conformance-agent-jvm:installDist", "--console=plain", "-q"];
  run(isWin ? quoted : "sh", isWin ? tasks : [gradlew, ...tasks], android, "gradle installDist of the JVM agent");
}
for (const f of [runnerDist, libDir]) {
  if (!existsSync(f)) {
    console.error(`e2e-jvm: ${path.relative(repo, f)} is missing; run without --no-build`);
    process.exit(2);
  }
}

const javaHome = process.env.JAVA_HOME;
const java = javaHome && existsSync(path.join(javaHome, "bin", isWin ? "java.exe" : "java")) ? path.join(javaHome, "bin", isWin ? "java.exe" : "java") : "java";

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
  report: opt("--report", path.join(repo, "conformance/reports/jvm.json")),
  junit: opt("--junit", path.join(repo, "conformance/reports/jvm.junit.xml")),
  onListening: (url) => {
    const args = [`-Dopenplayer.repoRoot=${repo}`, "-cp", path.join(libDir, "*"), "dev.openplayer.conformance.agent.MainKt", "--runner", url.replace("localhost", "127.0.0.1"), "--once"];
    if (flag("--verbose")) args.push("--verbose");
    agent = spawn(java, args, { cwd: repo, stdio: ["ignore", "inherit", "inherit"] });
    agent.on("exit", (code) => {
      if (code && code !== 0) console.error(`e2e-jvm: agent exited with ${code}`);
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
