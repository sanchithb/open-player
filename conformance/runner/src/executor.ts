/**
 * Runs one vector against a connected agent (§S19.1, §S19.2) and decides its verdict.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { evaluate, getPointer, type CapturedEvent, type Captures, type Failure } from "./expectations.js";
import { match, describe } from "./matcher.js";
import { ConnectionClosedError, RpcCallError, RpcTimeoutError, type AgentConnection, type Notification } from "./rpc.js";
import { resolveConfig, type CapabilityMatrix, type LoadedVector } from "./vectors.js";
import { compareScreenshot } from "./ssim.js";
import { mergeRequests, type MediaContext } from "./media.js";

export type Verdict = "passed" | "failed" | "not-applicable" | "error";

export interface HelloResult {
  kind?: string;
  package: string;
  version: string;
  specVersion: string;
  platform: string;
  model: string;
  engines?: string[];
  capabilities: string[];
  [k: string]: unknown;
}

export interface VectorResult {
  id: string;
  file: string;
  title?: string;
  spec: string[];
  verdict: Verdict;
  reason?: string;
  durationMs: number;
  attempts: number;
  failures: Failure[];
  skipped: string[];
}

export interface ExecOptions {
  conformanceDir: string;
  keyed: string[][];
  /** Directory for screenshots of this run. */
  artifactsDir: string;
  /** Limit for one RPC that is not a call with its own timeout. */
  rpcTimeoutMs: number;
  /** Real media (§S19.3): local: URL resolution and the media server's request log; absent without one. */
  media?: MediaContext | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Applicability (§S19.1 "Results and the pass rate"). Returns null when the vector must run. */
export function applicability(v: LoadedVector, hello: HelloResult, matrix: CapabilityMatrix | null): { verdict: Verdict; reason: string } | null {
  const doc = v.doc;
  if (Array.isArray(doc.platforms) && !doc.platforms.includes(hello.platform)) return { verdict: "not-applicable", reason: `platforms ${JSON.stringify(doc.platforms)} exclude ${hello.platform}` };
  const requires = Array.isArray(doc.requires) ? (doc.requires as string[]) : [];
  const missing = requires.filter((c) => !hello.capabilities.includes(c));
  if (missing.length === 0) return null;
  if (!matrix) return { verdict: "failed", reason: `agent lacks ${missing.join(", ")} and there is no capability matrix for platform ${hello.platform} / package ${hello.package}, so missing capabilities count as required` };
  const harness = isObj(doc.harness) ? doc.harness : {};
  const engine = typeof harness.engine === "string" ? harness.engine : hello.engines?.[0] ?? "default";
  const eng = matrix.engines[engine];
  if (!eng) return { verdict: "failed", reason: `agent lacks ${missing.join(", ")}; matrix ${path.basename(matrix.file)} has no engine ${engine}` };
  const compliance = isObj(v.config.compliance) ? v.config.compliance : {};
  const profiles = ["default", ...(Array.isArray(compliance.profiles) ? (compliance.profiles as string[]) : [])];
  const required = new Set<string>();
  const optional = new Set<string>();
  for (const p of profiles) {
    for (const c of eng.profiles[p]?.required ?? []) required.add(c);
    for (const c of eng.profiles[p]?.optional ?? []) optional.add(c);
  }
  const hard = missing.filter((c) => required.has(c) || !optional.has(c));
  if (hard.length) return { verdict: "failed", reason: `agent lacks ${hard.map((c) => `${c} (${required.has(c) ? "required" : "not listed"} in ${path.basename(matrix.file)})`).join(", ")}` };
  return { verdict: "not-applicable", reason: `agent lacks optional ${missing.join(", ")} (${path.basename(matrix.file)})` };
}

class InfraError extends Error {}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class VectorExecution {
  private readonly events: CapturedEvent[] = [];
  private cursor = 0;
  private readonly results: Record<string, unknown> = {};
  private readonly deferred = new Map<string, { saveAs: string; expectError?: unknown; settled: boolean; index: number }>();
  private readonly failures: Failure[] = [];
  private readonly skipped: string[] = [];
  private waiters: Array<() => void> = [];
  private readonly screenshots = new Map<string, Buffer>();
  private readonly unavailableShots = new Set<string>();
  private playerExists = false;
  private readonly onNote = (n: Notification): void => this.onNotification(n);
  /** The vector with every local: URL resolved against the media base URL (equal to v.doc without media). */
  private readonly doc: Record<string, unknown>;
  private readonly config: Record<string, unknown>;
  private readonly source: Record<string, unknown> | null;

  constructor(
    private readonly v: LoadedVector,
    private readonly conn: AgentConnection,
    private readonly hello: HelloResult,
    private readonly opts: ExecOptions,
  ) {
    const m = opts.media;
    if (m) {
      const { notes, title, ...rest } = v.doc;
      this.doc = { ...m.resolve(rest, v.id), ...(notes !== undefined ? { notes } : {}), ...(title !== undefined ? { title } : {}) };
      this.config = m.resolve(v.config, v.id);
      this.source = v.source ? m.resolve(v.source, v.id) : null;
    } else {
      this.doc = v.doc;
      this.config = v.config;
      this.source = v.source;
    }
  }

  private onNotification(n: Notification): void {
    if (n.method === "event") {
      const p = n.params;
      this.events.push({ type: String(p.type), data: isObj(p.data) ? p.data : {}, seq: Number(p.seq), mono: Number(p.mono) });
    } else if (n.method === "call.settled") {
      const id = String(n.params.callId);
      const d = this.deferred.get(id);
      if (d) {
        d.settled = true;
        const outcome: Record<string, unknown> = { status: n.params.status };
        if (n.params.status === "fulfilled") outcome.value = n.params.value ?? null;
        else outcome.error = n.params.error;
        this.results[d.saveAs] = outcome;
        // Deferred calls: without expectError the outcome is only saved (vectors check it with results).
        if (d.expectError !== undefined) this.checkExpectedError(outcome, d.expectError, `step ${d.index + 1} (call, settled)`);
      }
    }
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  private nextNotification(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, timeoutMs);
      this.waiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  private async rpc<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = this.opts.rpcTimeoutMs): Promise<T> {
    try {
      return await this.conn.request<T>(method, params, timeoutMs);
    } catch (e) {
      if (e instanceof RpcTimeoutError || e instanceof ConnectionClosedError) throw new InfraError(e.message);
      throw e;
    }
  }

  private checkExpectedError(outcome: Record<string, unknown>, expectError: unknown, where: string): void {
    if (expectError === undefined) {
      if (outcome.status === "rejected") {
        const e = isObj(outcome.error) ? outcome.error : {};
        this.failures.push({ where, message: `call rejected unexpectedly with ${String(e.code)} ${String(e.name)}: ${String(e.message)}`, actual: outcome.error });
      }
      return;
    }
    if (outcome.status !== "rejected") {
      this.failures.push({ where, message: `call fulfilled but ${expectError === true ? "an error" : `error ${String(expectError)}`} was expected`, expected: expectError, actual: outcome.value });
      return;
    }
    const code = isObj(outcome.error) ? outcome.error.code : undefined;
    if (expectError !== true && code !== expectError) this.failures.push({ where, message: `call rejected with ${String(code)}, expected ${String(expectError)}`, expected: expectError, actual: outcome.error });
  }

  private createParams(over: Record<string, unknown> = {}): Record<string, unknown> {
    const doc = this.doc;
    const harness: Record<string, unknown> = { ...(isObj(doc.harness) ? doc.harness : {}) };
    delete harness.profiles;
    if (this.v.profiles.length) harness.profiles = this.v.profiles;
    if (typeof doc.seed === "number") harness.seed = doc.seed;
    harness.clock = doc.clock ?? "real";
    const params: Record<string, unknown> = {
      config: over.config !== undefined ? this.resolveMedia(resolveConfig(over.config, this.opts.conformanceDir, this.opts.keyed)) : this.config,
      harness,
    };
    const co = over.configOverrides ?? doc.configOverrides;
    if (co !== undefined) params.configOverrides = co;
    const host = over.host ?? doc.host;
    if (host !== undefined) params.host = host;
    return params;
  }

  private async create(over: Record<string, unknown>, saveAs: string | undefined, expectError: unknown, where: string): Promise<void> {
    let outcome: Record<string, unknown>;
    try {
      const value = await this.rpc("player.create", this.createParams(over));
      outcome = { status: "fulfilled", value };
      this.playerExists = true;
    } catch (e) {
      if (!(e instanceof RpcCallError)) throw e;
      if (e.code !== -32000) throw new InfraError(`player.create: ${e.code} ${e.message}`);
      outcome = { status: "rejected", error: e.data };
    }
    if (saveAs) this.results[saveAs] = outcome;
    this.checkExpectedError(outcome, expectError, where);
  }

  /**
   * Call arguments may reference earlier outcomes: an object `{"$result": "<JSON Pointer>"}` (exactly that member) is
   * replaced by the value at the pointer in the results map, e.g. `{"$result": "/tracks/value/1/id"}` after a call
   * saved as `tracks` — needed for IDs the engine assigns (tracks). A pointer that does not resolve fails the step.
   */
  private substituteResults(v: unknown): unknown {
    if (Array.isArray(v)) return v.map((x) => this.substituteResults(x));
    if (isObj(v)) {
      const keys = Object.keys(v);
      if (keys.length === 1 && keys[0] === "$result" && typeof v.$result === "string") {
        const r = getPointer(this.results, v.$result);
        if (!r.found) throw new Error(`argument {"$result": "${v.$result}"}: no such value in the results (${Object.keys(this.results).join(", ") || "none saved"})`);
        return structuredClone(r.value);
      }
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = this.substituteResults(x);
      return out;
    }
    return v;
  }

  private resolveMedia<T>(v: T): T {
    return this.opts.media ? this.opts.media.resolve(v, this.v.id) : v;
  }

  private captures(state: Record<string, unknown> | null, rects: Array<Record<string, unknown>>, analytics: Captures["analytics"], requests: Captures["requests"]): Captures {
    return { events: this.events, analytics, requests, state, rects, results: this.results };
  }

  private async snapshot(): Promise<Captures> {
    const caps = this.hello.capabilities;
    const state = await this.rpc<Record<string, unknown>>("capture.state");
    const rects = caps.includes("overlayRects") ? (await this.rpc<{ rects: Array<Record<string, unknown>> }>("overlay.rects")).rects : [];
    const analytics = caps.includes("analyticsCapture") ? (await this.rpc<{ records: Captures["analytics"] }>("capture.analytics")).records : [];
    const agentRequests = caps.includes("netMock") ? (await this.rpc<{ requests: Captures["requests"] }>("capture.requests")).requests : [];
    let requests = agentRequests;
    if (this.opts.media?.server) {
      try {
        requests = mergeRequests(agentRequests, await this.opts.media.requests());
      } catch (e) {
        throw new InfraError(`media server log: ${(e as Error).message}`);
      }
    }
    return this.captures(state, rects, analytics, requests);
  }

  private static isPlayerStep(s: Record<string, unknown>): boolean {
    return !("mock" in s) && !("mapError" in s) && !("sleepMs" in s) && !("reset" in s);
  }

  /** Runs the vector; throws InfraError for harness faults (→ verdict error). */
  async run(): Promise<{ failures: Failure[]; skipped: string[] }> {
    this.conn.on("notification", this.onNote);
    try {
      await this.rpc("reset");
      await this.rpc("events.subscribe", { types: ["*"] });
      if (this.opts.media?.server) {
        try {
          await this.opts.media.beginVector();
        } catch (e) {
          throw new InfraError(`media server log: ${(e as Error).message}`);
        }
      }
      const doc = this.doc;
      if (typeof doc.network === "string") {
        if (!this.hello.capabilities.includes("netProfile")) throw new InfraError(`network ${doc.network} needs in-agent shaping (netProfile) or op-netem, neither is available`);
        await this.rpc("net.profile", { trace: doc.network });
      }
      const steps = (Array.isArray(doc.steps) ? doc.steps : []) as Array<Record<string, unknown>>;
      // Mock steps before the first player step run before player.create (create() may fetch documents).
      let i = 0;
      for (; i < steps.length && "mock" in steps[i]!; i++) await this.step(steps[i]!, i);
      const firstPlayer = steps.slice(i).find((s) => VectorExecution.isPlayerStep(s));
      if (!(firstPlayer && "create" in firstPlayer)) await this.create({}, undefined, undefined, "create");
      if (!this.playerExists && !(firstPlayer && "create" in firstPlayer)) return { failures: this.failures, skipped: this.skipped };
      for (; i < steps.length; i++) {
        try {
          await this.step(steps[i]!, i);
        } catch (e) {
          if (e instanceof InfraError) throw e;
          this.failures.push({ where: `step ${i + 1} (${Object.keys(steps[i]!).find((k) => k !== "comment") ?? "?"})`, message: e instanceof Error ? e.message : String(e) });
          break;
        }
      }
      for (const [id, d] of this.deferred) {
        if (!d.settled && d.expectError !== undefined) this.failures.push({ where: `step ${d.index + 1} (call ${id})`, message: "call still pending at the end of the vector but an error was expected" });
      }
      const expect = isObj(doc.expect) ? doc.expect : {};
      const caps = await this.snapshot();
      this.failures.push(...evaluate(expect, caps));
      if (isObj(expect.screenshots)) await this.compareScreenshots(expect.screenshots);
      return { failures: this.failures, skipped: this.skipped };
    } finally {
      this.conn.off("notification", this.onNote);
      if (!this.conn.closed) await this.conn.request("player.destroy", {}, this.opts.rpcTimeoutMs).catch(() => undefined);
    }
  }

  private async compareScreenshots(spec: Record<string, unknown>): Promise<void> {
    for (const [name, s] of Object.entries(spec)) {
      if (!this.hello.capabilities.includes("screenshot")) {
        this.skipped.push(`screenshot ${name}: agent has no screenshot capability; rectangles are checked instead (§S19.4)`);
        continue;
      }
      const png = this.screenshots.get(name);
      if (!png && this.unavailableShots.has(name)) {
        this.skipped.push(`screenshot ${name}: not compared, the agent could not capture the view; rectangles are checked instead (§S19.4)`);
        continue;
      }
      if (!png) {
        this.failures.push({ where: `expect.screenshots.${name}`, message: "no screenshot step produced this name" });
        continue;
      }
      const golden = path.join(this.opts.conformanceDir, "expected", this.hello.platform, this.v.id, `${name}.png`);
      const r = compareScreenshot(png, golden);
      const min = isObj(s) && typeof s.ssimMin === "number" ? s.ssimMin : 0.98;
      if (r.missing) this.failures.push({ where: `expect.screenshots.${name}`, message: `no golden at ${path.relative(this.opts.conformanceDir, golden)}; the capture was saved to the report folder for review` });
      else if (r.error) this.failures.push({ where: `expect.screenshots.${name}`, message: r.error });
      else if (r.ssim < min) this.failures.push({ where: `expect.screenshots.${name}`, message: `SSIM ${r.ssim.toFixed(4)} < ${min}`, expected: min, actual: r.ssim });
    }
  }

  private async step(s: Record<string, unknown>, index: number): Promise<void> {
    const where = `step ${index + 1}`;
    if ("call" in s) {
      const method = String(s.call);
      let args = Array.isArray(s.args) ? s.args : [];
      if (method === "load" && args.length === 0) {
        if (!this.source) throw new Error("load without args needs the vector's source");
        args = [this.source];
      }
      args = this.substituteResults(args) as unknown[];
      const saveAs = typeof s.saveAs === "string" ? s.saveAs : undefined;
      if (s.await === false) {
        const callId = saveAs ?? `call${index + 1}`;
        this.deferred.set(callId, { saveAs: callId, expectError: s.expectError, settled: false, index });
        this.results[callId] = { status: "pending" };
        await this.rpc("player.call", { method, args, await: false, callId });
        return;
      }
      const timeout = typeof s.timeoutMs === "number" ? s.timeoutMs : 10000;
      let outcome: Record<string, unknown>;
      try {
        const r = await this.rpc<{ value?: unknown }>("player.call", { method, args, await: true }, timeout + 1000);
        outcome = { status: "fulfilled", value: r.value ?? null };
      } catch (e) {
        if (!(e instanceof RpcCallError)) throw e;
        if (e.code !== -32000) throw new Error(`player.call ${method}: agent answered ${e.code} ${e.message}`);
        outcome = { status: "rejected", error: e.data };
      }
      if (saveAs) this.results[saveAs] = outcome;
      this.checkExpectedError(outcome, s.expectError, `${where} (call ${method})`);
      return;
    }
    if ("waitFor" in s) return this.waitFor(s.waitFor as Record<string, unknown>, typeof s.timeoutMs === "number" ? s.timeoutMs : 5000, where);
    if ("advanceMs" in s) {
      if ((this.doc.clock ?? "real") !== "virtual") throw new InfraError("advanceMs needs clock virtual");
      await this.rpc("clock.advance", { ms: s.advanceMs }, 120000);
      return;
    }
    if ("sleepMs" in s) return sleep(Number(s.sleepMs));
    if ("screenshot" in s) {
      if (!this.hello.capabilities.includes("screenshot")) {
        this.skipped.push(`${where} screenshot ${String(s.screenshot)}: skipped, the agent has no screenshot capability (§S19.4)`);
        return;
      }
      let r: { png: string };
      try {
        r = await this.rpc<{ png: string }>("screenshot", { region: s.region ?? "video" });
      } catch (e) {
        // -32005: the agent has a capture path but not for this view (e.g. a browser agent running the scripted
        // engine has no rendered player view). The capture is skipped, like a missing capability (§S19.4).
        if (!(e instanceof RpcCallError) || e.code !== -32005) throw e;
        this.unavailableShots.add(String(s.screenshot));
        this.skipped.push(`${where} screenshot ${String(s.screenshot)}: skipped, the agent cannot capture this view (${e.message})`);
        return;
      }
      const png = Buffer.from(r.png, "base64");
      this.screenshots.set(String(s.screenshot), png);
      const dir = path.join(this.opts.artifactsDir, this.v.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `${String(s.screenshot)}.png`), png);
      return;
    }
    if ("key" in s) {
      await this.rpc("input.key", { key: s.key });
      return;
    }
    if ("resize" in s) {
      await this.rpc("view.resize", s.resize as Record<string, unknown>);
      return;
    }
    if ("emit" in s) {
      await this.rpc("engine.emit", { events: Array.isArray(s.emit) ? s.emit : [s.emit] });
      return;
    }
    if ("mock" in s) {
      await this.rpc("net.mock", { routes: s.mock });
      return;
    }
    if ("configure" in s) {
      let outcome: Record<string, unknown>;
      try {
        const r = await this.rpc<{ value?: unknown }>("player.call", { method: "config.configure", args: [s.configure], await: true });
        outcome = { status: "fulfilled", value: r.value ?? null };
      } catch (e) {
        if (!(e instanceof RpcCallError) || e.code !== -32000) throw e;
        outcome = { status: "rejected", error: e.data };
      }
      if (typeof s.saveAs === "string") this.results[s.saveAs] = outcome;
      this.checkExpectedError(outcome, undefined, `${where} (configure)`);
      return;
    }
    if ("assert" in s) {
      const caps = await this.snapshot();
      this.failures.push(...evaluate(s.assert as Record<string, unknown>, caps, `${where} (assert)`));
      return;
    }
    if ("create" in s) {
      await this.create(isObj(s.create) ? s.create : {}, typeof s.saveAs === "string" ? s.saveAs : undefined, s.expectError, `${where} (create)`);
      return;
    }
    if ("destroy" in s) {
      await this.rpc("player.destroy");
      this.playerExists = false;
      return;
    }
    if ("reset" in s) {
      await this.rpc("reset");
      await this.rpc("events.subscribe", { types: ["*"] });
      this.playerExists = false;
      return;
    }
    if ("mapError" in s) {
      let outcome: Record<string, unknown>;
      try {
        outcome = { status: "fulfilled", value: await this.rpc("errors.map", s.mapError as Record<string, unknown>) };
      } catch (e) {
        if (!(e instanceof RpcCallError)) throw e;
        outcome = { status: "rejected", error: { code: e.code, message: e.message, data: e.data } };
      }
      this.results[String(s.saveAs)] = outcome;
      return;
    }
    throw new Error(`unknown step ${JSON.stringify(s)}`);
  }

  private async waitFor(cond: Record<string, unknown>, timeoutMs: number, where: string): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const remaining = (): number => deadline - Date.now();
    if (typeof cond.event === "string") {
      for (;;) {
        for (let k = this.cursor; k < this.events.length; k++) {
          const e = this.events[k]!;
          if (e.type === cond.event && (cond.match === undefined || match(cond.match, e.data).length === 0)) {
            this.cursor = k + 1;
            return;
          }
        }
        if (remaining() <= 0) throw new Error(`waitFor event ${cond.event}${cond.match ? ` ${JSON.stringify(cond.match)}` : ""}: not observed within ${timeoutMs} ms`);
        await this.nextNotification(Math.min(remaining(), 250));
      }
    }
    if (typeof cond.state === "string") {
      for (;;) {
        const st = await this.rpc<Record<string, unknown>>("capture.state");
        if (st.state === cond.state) return;
        if (remaining() <= 0) throw new Error(`waitFor state ${cond.state}: state is ${String(st.state)} after ${timeoutMs} ms`);
        await this.nextNotification(Math.min(remaining(), 100));
      }
    }
    if (typeof cond.analytics === "string") {
      for (;;) {
        const r = await this.rpc<{ records: Array<{ event: Record<string, unknown> }> }>("capture.analytics");
        const hit = r.records.some((x) => x.event.event === cond.analytics && (cond.match === undefined || match(cond.match, x.event).length === 0) && (cond.data === undefined || match(cond.data, x.event.data).length === 0));
        if (hit) return;
        if (remaining() <= 0) throw new Error(`waitFor analytics ${cond.analytics}: not captured within ${timeoutMs} ms`);
        await sleep(50);
      }
    }
    if (typeof cond.call === "string") {
      const d = this.deferred.get(cond.call);
      if (!d) throw new Error(`${where}: no deferred call saved as ${cond.call}`);
      while (!d.settled) {
        if (remaining() <= 0) throw new Error(`waitFor call ${cond.call}: still pending after ${timeoutMs} ms`);
        await this.nextNotification(Math.min(remaining(), 250));
      }
      return;
    }
    throw new Error(`${where}: waitFor needs event, state, analytics or call`);
  }
}

export { InfraError, describe };
