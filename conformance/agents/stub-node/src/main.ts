#!/usr/bin/env node
/**
 * op-conformance-stub — Node reference conformance agent.
 *
 *   node dist/main.js --runner ws://localhost:7700/agent [--schemas <dir>] [--once] [--verbose]
 *
 * Connects to the runner (§S19.2), answers the harness protocol with @openplayer/core, and reconnects with
 * a 1 s → 10 s backoff when the connection drops (unless --once).
 */
import path from "node:path";
import { WebSocket } from "ws";
import { StubAgent } from "./agent.js";
import { defaultRepoRoot, loadResources } from "./resources.js";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}
const flag = (name: string): boolean => process.argv.includes(name);

if (flag("--help")) {
  process.stdout.write("usage: op-conformance-stub --runner ws://localhost:7700/agent [--schemas <dir>] [--once] [--verbose]\n");
  process.exit(0);
}

const runnerUrl = arg("--runner", process.env.OP_RUNNER_URL ?? "ws://localhost:7700/agent")!;
const schemasDir = path.resolve(arg("--schemas", path.join(defaultRepoRoot(), "schemas"))!);
const once = flag("--once");
const verbose = flag("--verbose");

const resources = loadResources(schemasDir);
for (const p of resources.problems) process.stderr.write(`[agent] warning: ${p}\n`);

let backoff = 1000;
let stopping = false;

function connect(): void {
  const ws = new WebSocket(runnerUrl, { rejectUnauthorized: process.env.OP_TLS_INSECURE !== "1" });
  const agent = new StubAgent(resources, { send: (m) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m)) }, { verbose });
  ws.on("open", () => {
    backoff = 1000;
    process.stderr.write(`[agent] connected to ${runnerUrl}\n`);
  });
  ws.on("message", (data) => {
    void agent.handle(data.toString());
  });
  ws.on("close", () => {
    if (stopping || once) {
      process.stderr.write("[agent] connection closed\n");
      process.exit(0);
    }
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 10000);
  });
  ws.on("error", (e) => {
    if (verbose) process.stderr.write(`[agent] ${e.message}\n`);
  });
}

process.on("SIGINT", () => {
  stopping = true;
  process.exit(0);
});
process.on("SIGTERM", () => {
  stopping = true;
  process.exit(0);
});

connect();
