#!/usr/bin/env node
// End-to-end conformance run on an Android emulator or device through the Android product agent (ANDROID-1:
// packages/android/conformance-agent-android, the Kotlin facade with the Media3 engine).
//
//   node conformance/scripts/e2e-android.mjs [--build | --no-build] [--serial <adb serial>] [--vectors <glob>]
//        [--only <id,id>] [--port <n>] [--media-port <n>] [--report <file>] [--junit <file>]
//        [--agent-timeout <ms>] [--logcat <file>] [--verbose] [--no-generate]
//
// Steps: build the APK (`gradlew :conformance-agent-android:assembleDebug` in packages/android, which Gradle skips when
// nothing changed; the runner is built when its output is missing, or always with --build; --no-build skips both and
// fails when an output is missing), generate the reference streams when conformance/streams/generated is empty (needs
// ffmpeg; --no-generate fails instead), pick the device (--serial, else ANDROID_SERIAL, else the only attached device)
// and wait for its boot, install the APK, start the runner with the embedded media server (tools/test-streams), map
// the runner and media ports into the device with `adb reverse` (the same port on both sides, so local: URLs resolve
// to http://127.0.0.1:<media port> in the runner and in the app), start AgentActivity with the runner and media
// extras, and wait for the report. Afterwards the app is force-stopped (it would otherwise keep reconnecting) and the
// port mappings are removed. Ports default to free ones (0). --logcat <file> saves the device log of the run (logcat
// is cleared first); --verbose makes the agent log every event and log record (tag OpenPlayerAgent, printed here) and
// attach Media3's EventLogger (tag EventLogger: states, dropped frames, audio underruns). adb is $ADB, else the SDK's
// platform-tools (ANDROID_HOME, ANDROID_SDK_ROOT, packages/android/local.properties), else adb on PATH. Reports:
// conformance/reports/android.json and android.junit.xml by default. Exit code: the runner's (0 only when every
// applicable vector passed), 2 for set-up problems.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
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
const rel = (f) => path.relative(repo, f).split(path.sep).join("/");
const fail = (message) => {
  console.error(`e2e-android: ${message}`);
  process.exit(2);
};

const APP = "dev.openplayer.conformance.android";
const ACTIVITY = `${APP}/.AgentActivity`;
const runnerDist = path.join(repo, "conformance/runner/dist/run.js");
const apk = path.join(android, "conformance-agent-android/build/outputs/apk/debug/conformance-agent-android-debug.apk");

function run(cmd, args, cwd, what) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: isWin });
  if (r.status !== 0) fail(`${what} failed (exit ${r.status})`);
}

// ------------------------------------------------------------------ builds and streams

const noBuild = flag("--no-build");
if (!noBuild && (flag("--build") || !existsSync(runnerDist))) {
  run("pnpm", ["--filter", "@openplayer/conformance-runner", "build"], repo, "build of the conformance runner");
}
if (!noBuild) {
  // Absolute path: cmd.exe may be configured not to search the current directory (NoDefaultCurrentDirectoryInExePath).
  const gradlew = path.join(android, isWin ? "gradlew.bat" : "gradlew");
  const quoted = isWin && /\s/.test(gradlew) ? `"${gradlew}"` : gradlew;
  const tasks = [":conformance-agent-android:assembleDebug", "--console=plain", "-q"];
  run(isWin ? quoted : "sh", isWin ? tasks : [gradlew, ...tasks], android, "gradle assembleDebug of the Android agent (needs an Android SDK)");
}
for (const f of [runnerDist, apk]) {
  if (!existsSync(f)) fail(`${rel(f)} is missing; run without --no-build`);
}
if (!existsSync(path.join(repo, "conformance/streams/generated/manifest.json"))) {
  if (flag("--no-generate")) fail("conformance/streams/generated is empty and --no-generate was given; run task teststreams:generate");
  console.log("e2e-android: generating the reference streams (tools/test-streams/generate.mjs)");
  const r = spawnSync(process.execPath, [path.join(repo, "tools/test-streams/generate.mjs")], { cwd: repo, stdio: "inherit" });
  if (r.status !== 0) fail("stream generation failed (ffmpeg with libx264 is required)");
}

// ------------------------------------------------------------------ adb and the device

/** adb: $ADB, else platform-tools of the SDK (ANDROID_HOME, ANDROID_SDK_ROOT, packages/android/local.properties), else PATH. */
function findAdb() {
  if (process.env.ADB) return process.env.ADB;
  const sdks = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT];
  try {
    const m = /^sdk\.dir\s*=\s*(.+)$/m.exec(readFileSync(path.join(android, "local.properties"), "utf8"));
    if (m) sdks.push(m[1].trim().replace(/\\\\/g, "\\").replace(/\\:/g, ":"));
  } catch {
    // no local.properties
  }
  for (const sdk of sdks) {
    if (!sdk) continue;
    const f = path.join(sdk, "platform-tools", isWin ? "adb.exe" : "adb");
    if (existsSync(f)) return f;
  }
  return "adb";
}
const adbPath = findAdb();

/** Runs adb; returns {status, out} (stdout and stderr). */
function adb(args, { serial = null, timeoutMs = 120000 } = {}) {
  const full = serial ? ["-s", serial, ...args] : args;
  const r = spawnSync(adbPath, full, { encoding: "utf8", timeout: timeoutMs });
  if (r.error) return { status: -1, out: String(r.error.message) };
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

const listed = adb(["devices"]);
if (listed.status !== 0) fail(`adb devices failed (${adbPath}): ${listed.out}`);
const devices = listed.out
  .split(/\r?\n/)
  .slice(1)
  .map((l) => l.trim().split(/\s+/))
  .filter((p) => p.length >= 2 && p[1] === "device")
  .map((p) => p[0]);
const serial = opt("--serial", process.env.ANDROID_SERIAL || (devices.length === 1 ? devices[0] : null));
if (!serial) fail(devices.length ? `several devices are attached (${devices.join(", ")}); pass --serial` : "no device or emulator is attached (adb devices)");
if (!devices.includes(serial)) fail(`device ${serial} is not attached and online (adb devices: ${devices.join(", ") || "none"})`);

const bootDeadline = Date.now() + 180000;
while (adb(["shell", "getprop", "sys.boot_completed"], { serial }).out.trim() !== "1") {
  if (Date.now() > bootDeadline) fail(`${serial} did not finish booting within 180 s`);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
}
const model = adb(["shell", "getprop", "ro.product.model"], { serial }).out;
const sdkLevel = adb(["shell", "getprop", "ro.build.version.sdk"], { serial }).out;
console.log(`e2e-android: device ${serial} (${model}, API ${sdkLevel})`);

let installed = adb(["install", "-r", apk], { serial, timeoutMs: 300000 });
if (installed.status !== 0 && /INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i.test(installed.out)) {
  // An agent signed with another debug key: replace it.
  adb(["uninstall", APP], { serial });
  installed = adb(["install", "-r", apk], { serial, timeoutMs: 300000 });
}
if (installed.status !== 0) fail(`adb install of ${rel(apk)} failed: ${installed.out}`);
console.log(`e2e-android: installed ${rel(apk)}`);
// The agent's activity needs a visible window for its SurfaceView: wake the screen (a no-op when it is on).
adb(["shell", "input", "keyevent", "KEYCODE_WAKEUP"], { serial });
adb(["shell", "wm", "dismiss-keyguard"], { serial });

// ------------------------------------------------------------------ device log

const children = [];
const logcatFile = opt("--logcat", null);
const verbose = flag("--verbose");
if (logcatFile || verbose) adb(["logcat", "-c"], { serial });
if (logcatFile) {
  const out = createWriteStream(path.resolve(logcatFile));
  const p = spawn(adbPath, ["-s", serial, "logcat", "-v", "threadtime"], { stdio: ["ignore", "pipe", "ignore"] });
  p.stdout.pipe(out);
  children.push(p);
}
if (verbose) {
  const p = spawn(adbPath, ["-s", serial, "logcat", "-v", "brief", "-s", "OpenPlayerAgent:I"], { stdio: ["ignore", "pipe", "ignore"] });
  p.stdout.on("data", (b) => process.stdout.write(b));
  children.push(p);
}

// ------------------------------------------------------------------ the run

const mapped = [];
function cleanup() {
  adb(["shell", "am", "force-stop", APP], { serial, timeoutMs: 30000 });
  for (const port of mapped.splice(0)) adb(["reverse", "--remove", `tcp:${port}`], { serial, timeoutMs: 30000 });
  for (const p of children.splice(0)) if (p.exitCode === null) p.kill();
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    cleanup();
    process.exit(130);
  });
}

const { run: runVectors } = await import(pathToFileURL(runnerDist).href);
const vectors = opt("--vectors", path.join(repo, "conformance/vectors/**/*.json").split(path.sep).join("/"));
const abort = new AbortController();
let mediaBase = null;
const options = {
  vectors: [vectors],
  repoRoot: repo,
  port: Number(opt("--port", "0")),
  agentTimeoutMs: Number(opt("--agent-timeout", "180000")),
  rpcTimeoutMs: 30000,
  retries: 1,
  report: opt("--report", path.join(repo, "conformance/reports/android.json")),
  junit: opt("--junit", path.join(repo, "conformance/reports/android.junit.xml")),
  artifactsDir: path.join(repo, "conformance/reports/artifacts-android"),
  startMediaServer: true,
  mediaOrigin: `http://127.0.0.1:${Number(opt("--media-port", "0"))}`,
  signal: abort.signal,
  onMedia: (base) => {
    mediaBase = base;
  },
  onListening: (url) => {
    const runnerPort = Number(new URL(url).port);
    const mediaPort = mediaBase ? Number(new URL(mediaBase).port) : null;
    for (const port of [runnerPort, mediaPort]) {
      if (!port) continue;
      const r = adb(["reverse", `tcp:${port}`, `tcp:${port}`], { serial });
      if (r.status !== 0) {
        abort.abort(`adb reverse tcp:${port} failed: ${r.out}`);
        return;
      }
      mapped.push(port);
    }
    const extras = ["-e", "runner", `ws://127.0.0.1:${runnerPort}/agent`];
    if (mediaPort) extras.push("-e", "media", `http://127.0.0.1:${mediaPort}`);
    if (verbose) extras.push("-e", "verbose", "true");
    const started = adb(["shell", "am", "start", "-S", "-n", ACTIVITY, ...extras], { serial });
    if (started.status !== 0 || /^Error/m.test(started.out)) abort.abort(`am start ${ACTIVITY} failed: ${started.out}`);
    else console.log(`e2e-android: started ${ACTIVITY} (runner ws://127.0.0.1:${runnerPort}/agent${mediaPort ? `, media http://127.0.0.1:${mediaPort}` : ""})`);
  },
};
const only = opt("--only");
if (only) options.only = only.split(",");
let exitCode = 2;
try {
  const result = await runVectors(options);
  exitCode = result.exitCode;
  const s = result.report.summary;
  console.log(`e2e-android: ${s.passed} passed, ${s.failed} failed, ${s["not-applicable"]} not-applicable, ${s.error} error → ${rel(path.resolve(options.report))}`);
} catch (e) {
  console.error(`e2e-android: runner failed: ${e?.stack ?? e}`);
} finally {
  cleanup();
}
process.exit(exitCode);
