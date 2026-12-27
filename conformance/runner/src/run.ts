/**
 * The `run` command: load and validate vectors, wait for an agent, run every vector, report.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { glob } from "tinyglobby";
import { applicability, InfraError, VectorExecution, type HelloResult, type VectorResult } from "./executor.js";
import { writeReports, summarise, type RunReport } from "./report.js";
import { RunnerServer, type AgentConnection } from "./rpc.js";
import { errorsText, keyedPaths, loadMatrices, loadSchemas, loadStreams, loadVector, selectMatrix, type LoadedVector } from "./vectors.js";
import { CommandServer } from "./commands.js";
import { TestKeys } from "./signing.js";
import { DEFAULT_MEDIA_ORIGIN, MediaContext, containsLocalUrl, loadCatalogueModule, probeMediaServer, remoteMediaServer, startEmbeddedMediaServer, type MediaServerHandle } from "./media.js";

export const RUNNER_NAME = "@openplayer/conformance-runner";
export const RUNNER_VERSION = "0.0.0";
export const SPEC_VERSION = "1.0";

export interface RunOptions {
  /** Glob(s) relative to the current directory. */
  vectors: string[];
  repoRoot: string;
  port: number;
  host?: string;
  tlsCert?: string;
  tlsKey?: string;
  agentTimeoutMs: number;
  rpcTimeoutMs: number;
  retries: number;
  only?: string[];
  report?: string;
  junit?: string;
  matrix?: string;
  quiet?: boolean;
  /**
   * Base URL of the local media server for local: URLs (§S19.3): its origin, optionally followed by a fault prefix
   * /fault/<spec> that then applies to every vector. Default http://127.0.0.1:8700.
   */
  mediaOrigin?: string;
  /** Start tools/test-streams/server.mjs in this process at the host and port of mediaOrigin (port 0: a free port). */
  startMediaServer?: boolean;
  /** Folder the embedded media server serves at /streams/ (default conformance/streams/generated). */
  mediaRoot?: string;
  /** Called once the server listens (tests and scripts start the agent here). */
  onListening?: (url: string) => void;
  /** Called once the media server is known, with the media base URL (before onListening). */
  onMedia?: (base: string, reachable: boolean) => void;
  /** Folder for screenshots (default conformance/reports/artifacts); captures go to <dir>/<vector id>/<name>.png. */
  artifactsDir?: string;
  /** Aborts the wait for an agent (e.g. the script that starts the agent saw it fail); the run then ends as aborted. */
  signal?: AbortSignal;
  /**
   * Origin agents use to reach the runner's command server (cmd: URLs, §S12.1); default http://127.0.0.1:<port>
   * (https with TLS). Set it when the agent runs on another machine.
   */
  commandOrigin?: string;
}

/** Rejects when `signal` aborts first. */
function abortable<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new Error(`aborted: ${String(signal.reason ?? "")}`));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error(`aborted: ${String(signal.reason ?? "")}`));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

export async function run(opts: RunOptions): Promise<{ report: RunReport; exitCode: number }> {
  const started = Date.now();
  const say = (s: string): void => {
    if (!opts.quiet) process.stdout.write(s + "\n");
  };
  const conformanceDir = path.join(opts.repoRoot, "conformance");
  const schemas = loadSchemas(path.join(opts.repoRoot, "schemas"));
  const problems = [...schemas.problems];
  const keyed = keyedPaths(schemas);
  // Compiled on first use: only vectors that capture overlay or command analytics events need it.
  let analyticsEvent: ReturnType<typeof schemas.validator> | undefined;
  const validateAnalytics = (ev: unknown): string[] | null => {
    if (analyticsEvent === undefined) analyticsEvent = schemas.validator("https://openplayer.dev/schemas/analytics-batch/v1.json#/$defs/AnalyticsEvent");
    if (!analyticsEvent) return null;
    return analyticsEvent(ev) ? null : errorsText(analyticsEvent);
  };
  const streams = loadStreams(conformanceDir, schemas, problems);
  const matrices = loadMatrices(path.join(conformanceDir, "capabilities"), schemas, problems);

  const files = (await glob(opts.vectors, { absolute: true })).filter((f) => f.endsWith(".json")).sort();
  let vectors: LoadedVector[] = files.map((f) => loadVector(f, conformanceDir, schemas, keyed, streams));
  const ids = new Map<string, string>();
  for (const v of vectors) {
    const prev = ids.get(v.id);
    if (prev) v.problems.push(`duplicate vector id ${v.id} (also ${prev})`);
    ids.set(v.id, v.rel);
  }
  if (opts.only?.length) vectors = vectors.filter((v) => opts.only!.includes(v.id));
  vectors.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  say(`loaded ${vectors.length} vector(s)${problems.length ? `, ${problems.length} problem(s)` : ""}`);
  for (const p of problems) say(`  problem: ${p}`);

  // Real media (§S19.3): the base URL for local: URLs and, when reachable, the media server's request log.
  const catalogue = await loadCatalogueModule(opts.repoRoot);
  if (catalogue.problem) problems.push(catalogue.problem);
  let mediaBase = (opts.mediaOrigin ?? DEFAULT_MEDIA_ORIGIN).replace(/\/+$/, "");
  let mediaServer: MediaServerHandle | null = null;
  let mediaProblem: string | null = null;
  const usesMedia = vectors.some((v) => containsLocalUrl(v.doc, catalogue.module) || containsLocalUrl(v.source, catalogue.module));
  if (opts.startMediaServer) {
    try {
      const u = new URL(mediaBase);
      mediaServer = await startEmbeddedMediaServer(opts.repoRoot, u.origin, opts.mediaRoot);
      mediaBase = mediaServer.origin + u.pathname.replace(/\/+$/, "");
      say(`media server started at ${mediaServer.origin}`);
    } catch (e) {
      mediaProblem = `media server could not be started at ${mediaBase}: ${(e as Error).message}`;
    }
  } else if (usesMedia) {
    let origin = mediaBase;
    try {
      origin = new URL(mediaBase).origin;
    } catch {
      // reported by the probe
    }
    const why = await probeMediaServer(origin);
    if (why === null) mediaServer = remoteMediaServer(origin);
    else mediaProblem = `media server ${origin} is not reachable (${why}); start it with task teststreams:serve or pass --start-media-server`;
  }
  // A server the user asked for is a problem at once; an unreachable one only when an applicable vector needs it.
  if (mediaProblem && opts.startMediaServer) problems.push(mediaProblem);
  let mediaProblemReported = !!opts.startMediaServer;
  const media = new MediaContext(mediaBase, catalogue.module, mediaServer);
  if (usesMedia) say(`media: ${mediaBase}${mediaServer ? "" : " (not reachable: applicable vectors with local: URLs end in error)"}`);
  opts.onMedia?.(mediaBase, mediaServer !== null);

  const keys = TestKeys.forRepo(opts.repoRoot);
  const commands = new CommandServer(keys);
  const server = new RunnerServer({ port: opts.port, ...(opts.host ? { host: opts.host } : {}), ...(opts.tlsCert ? { tlsCert: opts.tlsCert } : {}), ...(opts.tlsKey ? { tlsKey: opts.tlsKey } : {}), commands });
  await server.start();
  commands.setOrigin(opts.commandOrigin ?? `${server.secure ? "https" : "http"}://127.0.0.1:${server.port}`);
  say(`waiting for an agent at ${server.url()} …`);
  opts.onListening?.(server.url());

  const results: VectorResult[] = [];
  let hello: HelloResult | null = null;
  let matrixFile: string | null = null;
  let conn: AgentConnection | null = null;
  const connect = async (): Promise<void> => {
    conn = await abortable(server.waitForAgent(opts.agentTimeoutMs), opts.signal);
    hello = await conn.request<HelloResult>("agent.hello", { runner: { name: RUNNER_NAME, version: RUNNER_VERSION, specVersion: SPEC_VERSION } }, opts.rpcTimeoutMs);
  };
  try {
    await connect();
    const h = hello as unknown as HelloResult;
    let matrix = selectMatrix(matrices, h.platform, h.package);
    if (opts.matrix) matrix = matrices.find((m) => path.resolve(m.file) === path.resolve(opts.matrix!)) ?? matrix;
    matrixFile = matrix ? path.relative(opts.repoRoot, matrix.file).split(path.sep).join("/") : null;
    say(`agent: ${h.package} ${h.version} (${h.kind ?? "product"}) platform ${h.platform} model ${h.model}; matrix: ${matrixFile ?? "none (missing capabilities are failures)"}`);

    for (const v of vectors) {
      const t0 = Date.now();
      const base = { id: v.id, file: v.rel, spec: Array.isArray(v.doc.spec) ? (v.doc.spec as string[]) : [], ...(typeof v.doc.title === "string" ? { title: v.doc.title } : {}) };
      if (v.problems.length) {
        results.push({ ...base, verdict: "error", reason: "invalid vector", durationMs: 0, attempts: 0, failures: v.problems.map((m) => ({ where: "vector", message: m })), skipped: [] });
        say(`  error   ${v.id}: ${v.problems[0]}`);
        continue;
      }
      const app = applicability(v, h, matrix);
      if (app) {
        results.push({ ...base, verdict: app.verdict, reason: app.reason, durationMs: 0, attempts: 0, failures: [], skipped: [] });
        say(`  ${app.verdict === "failed" ? "FAILED " : "n/a    "} ${v.id}: ${app.reason}`);
        continue;
      }
      if (!mediaServer && (containsLocalUrl(v.doc, catalogue.module) || containsLocalUrl(v.source, catalogue.module))) {
        const reason = mediaProblem ?? `media server ${mediaBase} is not reachable`;
        if (!mediaProblemReported) {
          problems.push(reason);
          mediaProblemReported = true;
        }
        results.push({ ...base, verdict: "error", reason: "media server unavailable", durationMs: 0, attempts: 0, failures: [{ where: "harness", message: reason }], skipped: [] });
        say(`  ERROR   ${v.id}: ${reason}`);
        continue;
      }
      let attempts = 0;
      let res: VectorResult | null = null;
      while (attempts <= opts.retries) {
        attempts++;
        try {
          if (!conn || (conn as AgentConnection).closed) await connect();
          const ex = new VectorExecution(v, conn!, h, { conformanceDir, keyed, artifactsDir: opts.artifactsDir ?? path.join(opts.repoRoot, "conformance", "reports", "artifacts"), rpcTimeoutMs: opts.rpcTimeoutMs, media, commands, keys, validateAnalytics });
          const out = await ex.run();
          res = { ...base, verdict: out.failures.length ? "failed" : "passed", durationMs: Date.now() - t0, attempts, failures: out.failures, skipped: out.skipped };
          break;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          res = { ...base, verdict: "error", reason: `harness fault: ${msg}`, durationMs: Date.now() - t0, attempts, failures: [{ where: "harness", message: msg }], skipped: [] };
          if (!(e instanceof InfraError) && !(e instanceof Error && /closed|timed out/.test(msg))) break;
        }
      }
      results.push(res!);
      const r = res!;
      say(`  ${r.verdict === "passed" ? "passed " : r.verdict === "failed" ? "FAILED " : "ERROR  "} ${v.id}${r.verdict === "passed" ? "" : `: ${r.reason ?? r.failures[0]?.where + ": " + r.failures[0]?.message}`}`);
      if (r.verdict === "failed" && !opts.quiet) for (const f of r.failures.slice(0, 5)) say(`           ${f.where}: ${f.message}`);
    }
  } catch (e) {
    problems.push(`run aborted: ${e instanceof Error ? e.message : String(e)}`);
    for (const v of vectors) {
      if (results.some((r) => r.id === v.id)) continue;
      results.push({ id: v.id, file: v.rel, spec: [], verdict: "error", reason: "run aborted", durationMs: 0, attempts: 0, failures: [{ where: "harness", message: String(e) }], skipped: [] });
    }
  } finally {
    (conn as AgentConnection | null)?.close();
    commands.close();
    await server.stop();
    if (mediaServer?.embedded) await mediaServer.close().catch(() => undefined);
  }
  const report: RunReport = {
    runner: { name: RUNNER_NAME, version: RUNNER_VERSION, specVersion: SPEC_VERSION },
    agent: hello,
    matrix: matrixFile,
    ...(usesMedia || opts.startMediaServer ? { media: { base: mediaBase, reachable: mediaServer !== null } } : {}),
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    summary: summarise(results),
    problems,
    vectors: results,
  };
  writeReports(report, opts.report, opts.junit);
  const s = report.summary;
  say(`\n${s.total} vector(s): ${s.passed} passed, ${s.failed} failed, ${s["not-applicable"]} not-applicable, ${s.error} error; pass rate ${s.passRate === null ? "n/a" : (s.passRate * 100).toFixed(1) + " %"}`);
  const exitCode = s.failed === 0 && s.error === 0 ? 0 : 1;
  return { report, exitCode };
}

export function findRepoRoot(start: string): string {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, "schemas")) && existsSync(path.join(dir, "conformance"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(start);
    dir = up;
  }
}
