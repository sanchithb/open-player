#!/usr/bin/env node
/**
 * op-conformance — OpenPlayer conformance runner (§S19). Built entry point: conformance/runner/dist/cli.js
 * (op-cli runs `node conformance/runner/dist/cli.js run …` for `op-cli conformance run …`).
 *
 *   op-conformance run [--vectors <glob> …] [--port 7700] [--host 0.0.0.0]
 *                      [--tls-cert <pem> --tls-key <pem>] [--agent-timeout <ms>] [--rpc-timeout <ms>]
 *                      [--retries 1] [--only <id>[,<id>…]] [--report out.json] [--junit out.xml]
 *                      [--matrix <file>] [--repo <dir>] [--quiet]
 *                      [--media-origin http://127.0.0.1:8700] [--start-media-server] [--media-root <dir>]
 *                      [--command-origin http://<host>:<port>]
 *
 * --vectors defaults to every .json file under <repo>/conformance/vectors/. --media-origin is the base URL of the local
 * media server for local: URLs (§S19.3; it may end with a fault prefix /fault/<spec>); --start-media-server runs
 * tools/test-streams/server.mjs inside the runner at that host and port (port 0: any free port), serving --media-root
 * (default conformance/streams/generated). --command-origin is the origin agents use for the runner's command server
 * (cmd: URLs, §S12.1; default http://127.0.0.1:<port>). Unknown options are reported on stderr and ignored. Exit code: 0 when every applicable vector passed; 1 when a vector failed or ended in error; 2 for
 * usage or startup problems.
 */
import { fileURLToPath } from "node:url";
import path from "node:path";
import { findRepoRoot, run } from "./run.js";

const argv = process.argv.slice(2);
const all = (name: string): string[] => argv.flatMap((a, i) => (a === name && argv[i + 1] !== undefined ? [argv[i + 1]!] : []));
const one = (name: string): string | undefined => all(name).at(-1);
const flag = (name: string): boolean => argv.includes(name);

const KNOWN_VALUE = ["--vectors", "--port", "--host", "--tls-cert", "--tls-key", "--agent-timeout", "--rpc-timeout", "--retries", "--only", "--report", "--junit", "--matrix", "--repo", "--media-origin", "--media-root", "--command-origin"];
const KNOWN_FLAG = ["--quiet", "--help", "--start-media-server"];

function usage(code: number): never {
  process.stdout.write(
    "usage: op-conformance run [--vectors <glob>] [--port 7700] [--host 0.0.0.0] [--tls-cert f --tls-key f]\n" +
      "                          [--agent-timeout 60000] [--rpc-timeout 30000] [--retries 1] [--only id,id]\n" +
      "                          [--report out.json] [--junit out.xml] [--matrix file] [--repo dir] [--quiet]\n" +
      "                          [--media-origin http://127.0.0.1:8700] [--start-media-server] [--media-root dir]\n" +
      "                          [--command-origin http://host:port]\n",
  );
  process.exit(code);
}

async function main(): Promise<void> {
  if (argv[0] !== "run" || flag("--help")) usage(argv[0] === undefined || flag("--help") ? 0 : 2);
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (KNOWN_VALUE.includes(a)) i++;
    else if (!KNOWN_FLAG.includes(a)) process.stderr.write(`op-conformance: ignoring unknown argument ${a}\n`);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(one("--repo") ?? findRepoRoot(process.cwd()) ?? path.resolve(here, "../../.."));
  const vectors = all("--vectors");
  if (vectors.length === 0) vectors.push(path.join(repoRoot, "conformance", "vectors", "**", "*.json").split(path.sep).join("/"));
  const num = (name: string, d: number): number => {
    const v = one(name);
    if (v === undefined) return d;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) usage(2);
    return n;
  };
  const opts: Parameters<typeof run>[0] = {
    vectors,
    repoRoot,
    port: num("--port", 7700),
    agentTimeoutMs: num("--agent-timeout", 60000),
    rpcTimeoutMs: num("--rpc-timeout", 30000),
    retries: num("--retries", 1),
    quiet: flag("--quiet"),
  };
  const host = one("--host");
  if (host) opts.host = host;
  const cert = one("--tls-cert");
  const key = one("--tls-key");
  if ((cert && !key) || (key && !cert)) usage(2);
  if (cert && key) {
    opts.tlsCert = cert;
    opts.tlsKey = key;
  }
  const commandOrigin = one("--command-origin");
  if (commandOrigin) opts.commandOrigin = commandOrigin;
  const only = one("--only");
  if (only) opts.only = only.split(",").map((s) => s.trim()).filter(Boolean);
  const report = one("--report");
  if (report) opts.report = report;
  const junit = one("--junit");
  if (junit) opts.junit = junit;
  const matrix = one("--matrix");
  if (matrix) opts.matrix = matrix;
  const mediaOrigin = one("--media-origin");
  if (mediaOrigin) {
    try {
      const u = new URL(mediaOrigin);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("not http(s)");
    } catch {
      process.stderr.write(`op-conformance: --media-origin must be an http(s) URL, got ${mediaOrigin}\n`);
      usage(2);
    }
    opts.mediaOrigin = mediaOrigin;
  }
  if (flag("--start-media-server")) opts.startMediaServer = true;
  const mediaRoot = one("--media-root");
  if (mediaRoot) opts.mediaRoot = path.resolve(mediaRoot);
  const { exitCode } = await run(opts);
  process.exit(exitCode);
}

main().catch((e: unknown) => {
  process.stderr.write(`op-conformance: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
  process.exit(2);
});
