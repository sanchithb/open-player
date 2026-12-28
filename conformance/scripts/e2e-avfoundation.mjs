#!/usr/bin/env node
// End-to-end conformance run with real media through the AVFoundation product agent (APPLE-1: packages/apple, executable
// openplayer-conformance-agent-avfoundation, the Swift player core with the AVPlayer engine). macOS only.
//
//   node conformance/scripts/e2e-avfoundation.mjs [--build | --no-build] [--no-generate] [--vectors <glob>] [--only <id,id>]
//        [--port <n>] [--media-port <n>] [--report <file>] [--junit <file>] [--diagnostics <file>]
//        [--configuration debug|release] [--swift <path>] [--agent-timeout <ms>] [--verbose]
//
// Steps: `swift build --product openplayer-conformance-agent-avfoundation` in packages/apple (SwiftPM skips unchanged
// sources; the runner is built when its output is missing, or always with --build; --no-build skips both and fails when an
// output is missing), generate the reference streams when conformance/streams/generated is empty (needs ffmpeg with
// libx264; --no-generate fails instead), start the runner with the embedded media server (tools/test-streams) on free
// ports (--port, --media-port fix them), start the agent with --runner, --media (the media server's base URL), --repo,
// --once and --verbose, and wait for the report. The agent selects conformance/capabilities/apple-avfoundation.json
// (platform macos, package OpenPlayer/OpenPlayerKit). An agent that exits abnormally during the run (a crash) is started
// again, up to three times, so one crash does not end the run; the vector it was running ends in error and is repeated.
//
// Diagnostics: the agent's output (its events, log records and, with --verbose, the AVPlayer engine's trace) is kept
// with the time it arrived and assigned to the vector that was running (the runner prints each verdict when the vector
// ends). For every failed vector, --diagnostics (default: the report's name with .diagnostics.txt) receives the failures
// and the agent's lines of that vector. When GITHUB_ACTIONS is set, the script also writes GitHub annotations (one
// ::error per failed vector with its failures, one ::warning per failed vector with the agent's lines, one ::notice with
// the totals; GitHub keeps ten of each kind per step) and a job summary (GITHUB_STEP_SUMMARY).
//
// Reports: conformance/reports/avfoundation.json and avfoundation.junit.xml by default. Exit code: the runner's (0 only
// when every applicable vector passed), 2 for set-up problems.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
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
const rel = (f) => path.relative(repo, f).split(path.sep).join("/");
const fail = (message) => {
  console.error(`e2e-avfoundation: ${message}`);
  process.exit(2);
};

const product = "openplayer-conformance-agent-avfoundation";
const configuration = opt("--configuration", "debug");
const verbose = flag("--verbose");
const github = !!process.env.GITHUB_ACTIONS;
const runnerDist = path.join(repo, "conformance/runner/dist/run.js");
const reportFile = path.resolve(opt("--report", path.join(repo, "conformance/reports/avfoundation.json")));
const junitFile = path.resolve(opt("--junit", path.join(repo, "conformance/reports/avfoundation.junit.xml")));
const diagnosticsFile = path.resolve(opt("--diagnostics", reportFile.replace(/\.json$/i, "") + ".diagnostics.txt"));

if (process.platform !== "darwin") fail(`${product} needs AVFoundation on macOS (this is ${process.platform}); run conformance/scripts/e2e-swift.mjs for the Swift reference agent`);

function run(cmd, args, cwd, what) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: isWin && cmd === "pnpm" });
  if (r.status !== 0) fail(`${what} failed (exit ${r.status ?? r.error?.message})`);
}

// ------------------------------------------------------------------ builds and streams

const swift = opt("--swift", process.env.SWIFT ?? "swift");
const noBuild = flag("--no-build");
if (!noBuild && (flag("--build") || !existsSync(runnerDist))) {
  run("pnpm", ["--filter", "@openplayer/conformance-runner", "build"], repo, "build of the conformance runner");
}
if (!noBuild) run(swift, ["build", "--product", product, "-c", configuration], apple, `swift build of ${product}`);
const binPath = spawnSync(swift, ["build", "-c", configuration, "--show-bin-path"], { cwd: apple, encoding: "utf8" });
const binDir = (binPath.stdout ?? "").trim().split(/\r?\n/).pop();
const agentExe = binDir ? path.join(binDir, product) : "";
for (const f of [runnerDist, agentExe]) {
  if (!f || !existsSync(f)) fail(`${f ? rel(f) : "the agent executable"} is missing; run without --no-build`);
}
if (!existsSync(path.join(repo, "conformance/streams/generated/manifest.json"))) {
  if (flag("--no-generate")) fail("conformance/streams/generated is empty and --no-generate was given; run task teststreams:generate");
  console.log("e2e-avfoundation: generating the reference streams (tools/test-streams/generate.mjs)");
  const r = spawnSync(process.execPath, [path.join(repo, "tools/test-streams/generate.mjs"), "--quiet"], { cwd: repo, stdio: "inherit" });
  if (r.status !== 0) fail("stream generation failed (ffmpeg with libx264 is required)");
}

// ------------------------------------------------------------------ output capture

/** Lines of the agent's output: {t (ms, this process's clock), text}. */
const agentLines = [];
const startedAt = Date.now();
/** Vector verdict lines of the runner, in order: {t, id, verdict}. */
const verdictLines = [];
const writeOut = process.stdout.write.bind(process.stdout);
const VERDICT = /^ {2}(passed|FAILED|n\/a|ERROR|error)\s+([A-Za-z0-9][A-Za-z0-9._-]*)/;
let pendingOut = "";
process.stdout.write = (chunk, ...rest) => {
  pendingOut += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  const parts = pendingOut.split("\n");
  pendingOut = parts.pop() ?? "";
  for (const line of parts) {
    const m = VERDICT.exec(line);
    if (m) verdictLines.push({ t: Date.now(), verdict: m[1], id: m[2] });
  }
  return writeOut(chunk, ...rest);
};

/** Splits a child's stream into lines and records them. */
function captureLines(stream) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (s) => {
    buf += s;
    const parts = buf.split(/\r?\n/);
    buf = parts.pop() ?? "";
    for (const text of parts) onAgentLine(text);
  });
  stream.on("end", () => {
    if (buf) onAgentLine(buf);
    buf = "";
  });
}

function onAgentLine(text) {
  agentLines.push({ t: Date.now(), text });
  const chatty = text.startsWith("[agent] event ") || text.startsWith("[agent] log ") || text.startsWith("[avplayer] ");
  if (verbose || github || !chatty) process.stderr.write(`${text}\n`);
}

// ------------------------------------------------------------------ the agent

let agent = null;
let agentArgs = null;
let finished = false;
let restarts = 0;
const crashes = [];
const abort = new AbortController();

function startAgent() {
  const p = spawn(agentExe, agentArgs, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
  captureLines(p.stdout);
  captureLines(p.stderr);
  p.on("error", (e) => {
    crashes.push({ t: Date.now(), what: `could not start ${product}: ${e.message}` });
    abort.abort(`could not start ${product}: ${e.message}`);
  });
  p.on("exit", (code, signal) => {
    // With --once the agent ends with 0 when the runner closes the connection (at the end of the run).
    if (finished || (code === 0 && !signal)) return;
    const what = `${product} exited during the run (${signal ? `signal ${signal}` : `exit ${code}`})`;
    console.error(`e2e-avfoundation: ${what}`);
    crashes.push({ t: Date.now(), what });
    if (code === 2) {
      abort.abort(`${what}: usage or platform problem`);
      return;
    }
    if (restarts >= 3) {
      abort.abort(`${what}; not restarted again after three restarts`);
      return;
    }
    restarts++;
    console.error(`e2e-avfoundation: starting the agent again (${restarts}/3)`);
    agent = startAgent();
  });
  return p;
}

// ------------------------------------------------------------------ the run

const { run: runVectors } = await import(pathToFileURL(runnerDist).href);
const vectors = opt("--vectors", path.join(repo, "conformance/vectors/**/*.json").split(path.sep).join("/"));
let mediaBase = null;
const options = {
  vectors: [vectors],
  repoRoot: repo,
  port: Number(opt("--port", "0")),
  agentTimeoutMs: Number(opt("--agent-timeout", "120000")),
  rpcTimeoutMs: 30000,
  retries: 1,
  report: reportFile,
  junit: junitFile,
  artifactsDir: path.join(repo, "conformance/reports/artifacts-avfoundation"),
  startMediaServer: true,
  mediaOrigin: `http://127.0.0.1:${Number(opt("--media-port", "0"))}`,
  signal: abort.signal,
  onMedia: (base) => {
    mediaBase = base;
  },
  onListening: (url) => {
    agentArgs = ["--runner", url.replace("localhost", "127.0.0.1"), "--repo", repo, "--once", "--verbose"];
    if (mediaBase) agentArgs.push("--media", mediaBase);
    console.log(`e2e-avfoundation: starting ${product} (runner ${agentArgs[1]}${mediaBase ? `, media ${mediaBase}` : ""})`);
    agent = startAgent();
  },
};
const only = opt("--only");
if (only) options.only = only.split(",");
let exitCode = 2;
let report = null;
try {
  const result = await runVectors(options);
  exitCode = result.exitCode;
  report = result.report;
} catch (e) {
  console.error(`e2e-avfoundation: runner failed: ${e?.stack ?? e}`);
} finally {
  finished = true;
  if (agent && agent.exitCode === null) agent.kill();
}
// Lines still in the pipes arrive after the agent exited.
await new Promise((r) => setTimeout(r, 200));

// ------------------------------------------------------------------ diagnostics

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const compact = (v) => {
  if (v === undefined) return "undefined";
  try {
    return clip(JSON.stringify(v), 600);
  } catch {
    return String(v);
  }
};

/** The agent's lines of each vector that ran: those after the previous verdict line, up to its own. */
function linesByVector() {
  const out = new Map();
  let from = startedAt;
  let i = 0;
  for (const v of verdictLines) {
    const own = [];
    while (i < agentLines.length && agentLines[i].t <= v.t) own.push(agentLines[i++]);
    out.set(v.id, { from, to: v.t, lines: own });
    from = v.t;
  }
  return out;
}

/**
 * Condenses a vector's agent lines: runs of timeupdate events become one line, long lines are clipped (width), and
 * `filter` keeps only some lines; beyond `max` lines the middle is left out.
 */
function condense(lines, start, max, width = 400, filter = () => true) {
  const out = [];
  let run = null;
  const flush = () => {
    if (!run) return;
    out.push(run.n === 1 ? run.first : `${run.first}  … ${run.n} timeupdates up to ${run.last}`);
    run = null;
  };
  for (const { t, text } of lines) {
    if (!filter(text)) continue;
    const stamp = `+${String(Math.max(0, t - start)).padStart(5)}ms `;
    const m = /^\[agent\] event timeupdate (.*)$/.exec(text);
    if (m) {
      if (run) {
        run.n++;
        run.last = m[1];
      } else run = { first: stamp + clip(text, width), last: m[1], n: 1 };
      continue;
    }
    flush();
    out.push(stamp + clip(text, width));
  }
  flush();
  if (out.length <= max) return out;
  const head = Math.floor(max / 2);
  return [...out.slice(0, head), `… ${out.length - max} line(s) left out …`, ...out.slice(out.length - (max - head))];
}

/** Lines that say most about the engine: its trace, the agent's errors and warnings, state changes and errors. */
const keyLine = (text) =>
  text.startsWith("[avplayer] ") || /^\[agent\] event (statechange|error|warning|firstframe|loaded|buffering|pause) /.test(text) || (text.startsWith("[agent] ") && !text.startsWith("[agent] event ") && !text.startsWith("[agent] log "));

function failureText(v) {
  const lines = [];
  if (v.reason) lines.push(v.reason);
  for (const f of v.failures.slice(0, 8)) {
    let s = `${f.where}: ${f.message}`;
    if (f.path !== undefined) s += ` (at ${f.path})`;
    if (f.expected !== undefined) s += `\n  expected ${compact(f.expected)}`;
    if (f.actual !== undefined) s += `\n  actual ${compact(f.actual)}`;
    lines.push(s);
  }
  if (v.failures.length > 8) lines.push(`… ${v.failures.length - 8} more failure(s)`);
  return lines.join("\n");
}

const byVector = linesByVector();
const bad = report ? report.vectors.filter((v) => v.verdict === "failed" || v.verdict === "error") : [];
const sections = [];
for (const v of bad) {
  const own = byVector.get(v.id);
  const lines = own ? condense(own.lines, own.from, 400) : [];
  sections.push(`=== ${v.id}: ${v.verdict}\n${failureText(v)}\n--- agent output (${own ? own.lines.length : 0} line(s))\n${lines.join("\n")}\n`);
}
if (crashes.length) sections.push(`=== agent crashes\n${crashes.map((c) => c.what).join("\n")}\n`);
if (report?.problems?.length) sections.push(`=== run problems\n${report.problems.join("\n")}\n`);
mkdirSync(path.dirname(diagnosticsFile), { recursive: true });
writeFileSync(diagnosticsFile, sections.length ? sections.join("\n") : "every applicable vector passed\n");

// ------------------------------------------------------------------ GitHub annotations and job summary

/** Workflow-command escaping (data; properties also escape : and ,). */
const escData = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
const annotate = (kind, title, message) => writeOut(`::${kind} title=${escProp(title)}::${escData(clip(message, 7500))}\n`);

if (github) {
  const s = report?.summary;
  const hello = report?.agent;
  const head = hello ? `${hello.package} on ${hello.model} (${hello.osVersion ?? "?"}), matrix ${report.matrix ?? "none"}` : `${product}: no agent connected`;
  const totals = s ? `${s.passed} passed, ${s.failed} failed, ${s["not-applicable"]} not applicable, ${s.error} error` : "the run did not complete";
  const passed = report ? report.vectors.filter((v) => v.verdict === "passed").map((v) => v.id) : [];
  annotate("notice", "AVFoundation agent run", `${head}\n${totals}\npassed: ${passed.join(" ")}`);
  // The engine trace of passed real-media vectors (the ones whose output has [avplayer] lines), to see how AVPlayer
  // behaved without the job log: at most eight, since GitHub keeps ten notices per step.
  const played = report ? report.vectors.filter((v) => v.verdict === "passed" && byVector.get(v.id)?.lines.some((l) => l.text.startsWith("[avplayer] "))) : [];
  for (const v of played.slice(0, 8)) {
    const own = byVector.get(v.id);
    annotate("notice", `${v.id} (engine trace)`, condense(own.lines, own.from, 45, 200, keyLine).join("\n"));
  }
  for (const v of bad.slice(0, bad.length > 10 ? 9 : 10)) {
    const own = byVector.get(v.id);
    const key = own ? condense(own.lines, own.from, 30, 220, keyLine) : [];
    annotate("error", v.id, `${clip(failureText(v), 3000)}${key.length ? `\n--- engine trace and state\n${key.join("\n")}` : ""}`);
  }
  if (bad.length > 10) annotate("error", `${bad.length - 9} more failed vectors`, bad.slice(9).map((v) => `${v.id}: ${clip(v.reason ?? v.failures[0]?.message ?? v.verdict, 300)}`).join("\n"));
  for (const v of bad.filter((x) => byVector.get(x.id)?.lines.length).slice(0, 10)) {
    const own = byVector.get(v.id);
    annotate("warning", `${v.id} (agent output)`, condense(own.lines, own.from, 60, 220).join("\n"));
  }
  if (!bad.length && exitCode !== 0) annotate("error", "AVFoundation agent run", [...crashes.map((c) => c.what), ...(report?.problems ?? []), `exit ${exitCode}`].join("\n"));
  else if (crashes.length) annotate("error", "AVFoundation agent crashed", crashes.map((c) => c.what).join("\n"));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const md = [`### Conformance run: AVFoundation agent (real media)`, "", head, "", `**${totals}**`, ""];
    if (bad.length) {
      md.push("| Vector | Verdict | Reason |", "|---|---|---|");
      for (const v of bad) md.push(`| \`${v.id}\` | ${v.verdict} | ${clip((v.reason ?? v.failures[0]?.message ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "), 300)} |`);
      md.push("", `Details: \`${rel(diagnosticsFile)}\` in the uploaded reports.`, "");
    }
    if (crashes.length) md.push("Agent crashes:", "", ...crashes.map((c) => `- ${c.what}`), "");
    const na = report ? report.vectors.filter((v) => v.verdict === "not-applicable") : [];
    if (na.length) {
      const reasons = new Map();
      for (const v of na) reasons.set(v.reason ?? "", (reasons.get(v.reason ?? "") ?? 0) + 1);
      md.push("<details><summary>Not applicable</summary>", "", "| Vectors | Reason |", "|---|---|");
      for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1])) md.push(`| ${n} | ${reason.replace(/\|/g, "\\|")} |`);
      md.push("", "</details>", "");
    }
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join("\n") + "\n");
  }
}

if (report) {
  const s = report.summary;
  const where = report.agent ? `${report.agent.model} (${report.agent.osVersion ?? "?"}): ` : "";
  const crashed = crashes.length ? `; ${crashes.length} agent crash(es)` : "";
  console.log(`e2e-avfoundation: ${where}${s.passed} passed, ${s.failed} failed, ${s["not-applicable"]} not-applicable, ${s.error} error${crashed} → ${rel(reportFile)}${bad.length ? `; diagnostics → ${rel(diagnosticsFile)}` : ""}`);
}
process.exit(exitCode);
