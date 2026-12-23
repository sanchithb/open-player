/**
 * The `run` command: load and validate vectors, wait for an agent, run every vector, report.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { glob } from "tinyglobby";
import { applicability, InfraError, VectorExecution, type HelloResult, type VectorResult } from "./executor.js";
import { writeReports, summarise, type RunReport } from "./report.js";
import { RunnerServer, type AgentConnection } from "./rpc.js";
import { keyedPaths, loadMatrices, loadSchemas, loadStreams, loadVector, selectMatrix, type LoadedVector } from "./vectors.js";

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
  /** Called once the server listens (tests and scripts start the agent here). */
  onListening?: (url: string) => void;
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

  const server = new RunnerServer({ port: opts.port, ...(opts.host ? { host: opts.host } : {}), ...(opts.tlsCert ? { tlsCert: opts.tlsCert } : {}), ...(opts.tlsKey ? { tlsKey: opts.tlsKey } : {}) });
  await server.start();
  say(`waiting for an agent at ${server.url()} …`);
  opts.onListening?.(server.url());

  const results: VectorResult[] = [];
  let hello: HelloResult | null = null;
  let matrixFile: string | null = null;
  let conn: AgentConnection | null = null;
  const connect = async (): Promise<void> => {
    conn = await server.waitForAgent(opts.agentTimeoutMs);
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
      let attempts = 0;
      let res: VectorResult | null = null;
      while (attempts <= opts.retries) {
        attempts++;
        try {
          if (!conn || (conn as AgentConnection).closed) await connect();
          const ex = new VectorExecution(v, conn!, h, { conformanceDir, keyed, artifactsDir: path.join(opts.repoRoot, "conformance", "reports", "artifacts"), rpcTimeoutMs: opts.rpcTimeoutMs });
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
    await server.stop();
  }
  const report: RunReport = {
    runner: { name: RUNNER_NAME, version: RUNNER_VERSION, specVersion: SPEC_VERSION },
    agent: hello,
    matrix: matrixFile,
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
