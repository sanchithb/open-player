#!/usr/bin/env node
// Local media server for conformance runs (tools/test-streams/README.md): serves the generated streams,
// injects faults, logs requests, and is the ClearKey licence and HLS AES-128 key fixture. node: only.
//
//   node tools/test-streams/server.mjs [--port 8700] [--host 127.0.0.1] [--root <dir>] [--keys <file>]
//        [--require-token <token>] [--tls-cert <pem> --tls-key <pem>] [--log]
//
// Routes (every response carries CORS headers and Cache-Control: no-store):
//   GET|HEAD /streams/<id>/<file>   files under --root (default conformance/streams/generated), byte ranges
//   POST     /license/clearkey      W3C Clear Key licence exchange (§S6.4 step 3); ?requireToken=<t>
//   GET      /keys/<name>.key       HLS AES-128 key (16 bytes); ?requireToken=<t>
//   GET      /_log · DELETE /_log   request log as JSON · clear the log and the fault counters
//   GET      /                      index (streams in manifest.json, routes)
//   any      /fault/<spec>/<route>  a route above with faults; <spec> is a ;-separated list:
//            status=<code> delay=<ms> truncate=<bytes> stall=<ms> rate=<kbit/s> reset retry-after=<s>
//            token=<t> match=<substring> times=<n> id=<label> no-laurl (MPDs without licence URLs)
//            (id only labels a URL space, e.g. one conformance vector's: alone it applies no fault)
// Exit codes: 0 stopped by SIGINT/SIGTERM, 1 start-up failure, 2 usage error.
import { readFile, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadKeys } from "./lib/keys.mjs";
import { DEFAULT_KEYS_FILE, DEFAULT_STREAMS_DIR, fromB64url, sleep, toB64url } from "./lib/util.mjs";

export const DEFAULT_PORT = 8700;
export const DEFAULT_HOST = "127.0.0.1";
/** Placeholder in .mpd/.m3u8 files, replaced by the base URL the client used (origin + fault prefix). */
export const SERVER_PLACEHOLDER = "{{server}}";

export const MIME_TYPES = Object.freeze({
  ".mpd": "application/dash+xml",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".m4s": "video/iso.segment",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".cmfv": "video/mp4",
  ".m4a": "audio/mp4",
  ".cmfa": "audio/mp4",
  ".cmft": "application/mp4",
  ".ts": "video/mp2t",
  ".aac": "audio/aac",
  ".mp3": "audio/mpeg",
  ".webm": "video/webm",
  ".vtt": "text/vtt; charset=utf-8",
  ".ttml": "application/ttml+xml",
  ".xml": "application/xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
  ".bif": "application/octet-stream",
  ".key": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
});
const TEMPLATED = new Set([".mpd", ".m3u8"]);
const MAX_BODY = 1024 * 1024;
const MAX_WAIT_MS = 600000;

// ------------------------------------------------------------------------------------------ faults

/** Keys of a parsed fault that change the response; the others (match, times, id) only select or label. */
const FAULT_EFFECTS = Object.freeze(["status", "delay", "truncate", "stall", "rate", "reset", "token", "noLaurl"]);

const FAULT_KEYS = Object.freeze({
  status: "int", delay: "int", truncate: "int", stall: "int", rate: "int", "retry-after": "int", times: "int",
  reset: "flag", token: "string", match: "string", id: "string", "no-laurl": "flag",
});

/**
 * Parses a fault spec ("status=503;times=1;match=.m4s"). Throws on unknown keys or bad values.
 * Returns {status?, delay?, truncate?, stall?, rate?, retryAfter?, times?, reset?, token?, match?, id?, noLaurl?}.
 */
export function parseFaultSpec(spec) {
  const fault = {};
  for (const part of spec.split(";")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const key = eq < 0 ? part : part.slice(0, eq);
    const value = eq < 0 ? null : part.slice(eq + 1);
    const kind = FAULT_KEYS[key];
    if (!kind) throw new Error(`unknown fault key "${key}" (known: ${Object.keys(FAULT_KEYS).join(", ")})`);
    const name = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (kind === "flag") {
      if (value !== null && value !== "1" && value !== "true") throw new Error(`fault ${key} takes no value`);
      fault[name] = true;
    } else if (kind === "int") {
      if (!/^\d+$/.test(value ?? "")) throw new Error(`fault ${key} needs a non-negative integer`);
      fault[name] = Number(value);
    } else {
      if (!value) throw new Error(`fault ${key} needs a value`);
      fault[name] = value;
    }
  }
  if (fault.status !== undefined && (fault.status < 100 || fault.status > 599)) throw new Error("fault status must be 100–599");
  for (const k of ["delay", "stall"]) if (fault[k] > MAX_WAIT_MS) throw new Error(`fault ${k} must be ≤ ${MAX_WAIT_MS} ms`);
  if (fault.rate === 0) throw new Error("fault rate must be ≥ 1 kbit/s");
  return fault;
}

// ------------------------------------------------------------------------------------------ helpers

const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};

/** Single byte range of RFC 9110 §14.1.2: {start, end} (inclusive), "unsatisfiable", or null (serve 200). */
export function parseRange(header, size) {
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header ?? "");
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start;
  let end;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
    if (m[2] !== "" && Number(m[2]) < start) return null; // invalid range: ignore the header
  }
  if (start >= size || size === 0) return "unsatisfiable";
  return { start, end };
}

const bearer = (req) => /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;

const text = (status, message, headers = {}) => ({ status, headers: { "Content-Type": "text/plain; charset=utf-8", ...headers }, body: Buffer.from(`${message}\n`) });
const json = (status, value, headers = {}) => ({ status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers }, body: Buffer.from(JSON.stringify(value)) });

/** null when no token is expected or the request carries "Authorization: Bearer <expected>", else a 401 response. */
function tokenDenied(req, expected) {
  if (!expected) return null;
  const got = bearer(req);
  if (got === expected) return null;
  const challenge = got ? 'Bearer realm="openplayer-test-streams", error="invalid_token"' : 'Bearer realm="openplayer-test-streams"';
  return json(401, { error: got ? "invalid-token" : "missing-token" }, { "WWW-Authenticate": challenge });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("request body too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function setCors(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Content-Type, Retry-After, WWW-Authenticate");
  res.setHeader("Timing-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, DELETE, OPTIONS");
    // Echo the requested headers: "*" does not cover Authorization (Fetch standard).
    res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] ?? "*");
    res.setHeader("Access-Control-Max-Age", "600");
  }
}

/** Writes a response, applying the body faults (stall, rate, truncate) of `fault`. */
async function send(req, res, { status, headers = {}, body }, fault) {
  const data = body ?? Buffer.alloc(0);
  res.writeHead(status, status === 204 || status === 304 ? headers : { ...headers, "Content-Length": data.length });
  if (req.method === "HEAD" || data.length === 0) {
    res.end();
    return;
  }
  const limit = fault?.truncate !== undefined ? Math.min(fault.truncate, data.length) : data.length;
  let stallAt = fault?.stall ? Math.floor(limit / 2) : -1;
  const chunk = fault?.rate ? Math.max(1, Math.floor((fault.rate * 1000) / 8 / 20)) : 256 * 1024; // rate: one chunk per 50 ms
  const write = (buf) => new Promise((resolve) => (res.destroyed ? resolve() : res.write(buf, () => resolve())));
  let off = 0;
  while (off < limit && !res.destroyed) {
    if (off === stallAt) {
      await sleep(fault.stall);
      stallAt = -1;
    }
    let end = Math.min(limit, off + chunk);
    if (stallAt > off && stallAt < end) end = stallAt;
    await write(data.subarray(off, end));
    off = end;
    if (fault?.rate && off < limit) await sleep(50);
  }
  if (limit < data.length) {
    // Close the connection before Content-Length bytes were sent: the client sees a premature end.
    const socket = res.socket;
    if (typeof socket?.destroySoon === "function") socket.destroySoon();
    else socket?.end();
  } else res.end();
}

// ------------------------------------------------------------------------------------------ server

/**
 * Starts the server. Options: port (default 8700; 0 = any free port), host (default 127.0.0.1), root
 * (default conformance/streams/generated), keysFile, requireToken (Bearer token every licence and key
 * request must carry unless ?requireToken= names another), tls {cert, key} (PEM; serves https),
 * logLimit (default 10000 entries), onRequest(entry) (called when a response ends).
 * Resolves {origin, port, host, close(), getLog(), clearLog()}.
 */
export async function startServer({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  root = DEFAULT_STREAMS_DIR,
  keysFile = DEFAULT_KEYS_FILE,
  requireToken = null,
  tls = null,
  logLimit = 10000,
  onRequest = null,
} = {}) {
  const rootDir = path.resolve(root);
  const keys = loadKeys(keysFile);
  const scheme = tls ? "https" : "http";
  let log = [];
  const counters = new Map();
  let actualPort = port;

  async function serveStatic(req, pathname, base, fault) {
    if (req.method !== "GET" && req.method !== "HEAD") return text(405, "method not allowed", { Allow: "GET, HEAD, OPTIONS" });
    const rel = safeDecode(pathname.slice("/streams/".length));
    if (rel === null) return text(400, "bad path encoding");
    const parts = rel.split("/");
    if (parts.some((p) => p === "" || p.startsWith(".") || p.includes("\\") || p.includes(":"))) return text(404, "not found");
    const file = path.join(rootDir, ...parts);
    if (!file.startsWith(rootDir + path.sep)) return text(404, "not found");
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return text(404, "not found");
    const ext = path.extname(file).toLowerCase();
    let data = await readFile(file);
    if (TEMPLATED.has(ext)) {
      let t = data.toString("utf8").replaceAll(SERVER_PLACEHOLDER, base);
      // no-laurl: the MPD loses its licence URLs (dashif:Laurl, ms:laurl, clearkey:Laurl), for "no licence URL" tests (§S6.2).
      if (fault?.noLaurl && ext === ".mpd") t = t.replace(/\s*<(dashif:Laurl|ms:laurl|clearkey:Laurl)\b[^>]*?(\/>|>[\s\S]*?<\/\1>)/gi, "");
      data = Buffer.from(t);
    }
    const headers = { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream", "Accept-Ranges": "bytes" };
    const range = req.headers.range ? parseRange(req.headers.range, data.length) : null;
    if (range === "unsatisfiable") return { status: 416, headers: { ...headers, "Content-Range": `bytes */${data.length}` }, body: Buffer.alloc(0) };
    if (range) {
      return { status: 206, headers: { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${data.length}` }, body: data.subarray(range.start, range.end + 1) };
    }
    return { status: 200, headers, body: data };
  }

  function clearKeyLicence(req, url, body) {
    if (req.method !== "POST") return text(405, "method not allowed", { Allow: "POST, OPTIONS" });
    const denied = tokenDenied(req, url.searchParams.get("requireToken") ?? requireToken);
    if (denied) return denied;
    let request;
    try {
      request = JSON.parse(body.toString("utf8"));
    } catch {
      return json(400, { error: "invalid-json" });
    }
    if (!request || typeof request !== "object" || !Array.isArray(request.kids) || request.kids.length === 0) return json(400, { error: "invalid-request", detail: "kids must be a non-empty array" });
    const type = request.type ?? "temporary";
    if (type !== "temporary" && type !== "persistent-license") return json(400, { error: "invalid-request", detail: `unsupported type ${JSON.stringify(type)}` });
    const found = new Map();
    const unknown = [];
    for (const kid of request.kids) {
      const raw = typeof kid === "string" ? fromB64url(kid) : null;
      if (!raw || raw.length !== 16) return json(400, { error: "invalid-kid", kid });
      const k = keys.findClearKey(raw.toString("hex"));
      if (k) found.set(k.kid, { kty: "oct", kid: k.kidB64, k: k.keyB64 });
      else unknown.push(toB64url(raw));
    }
    if (found.size === 0) return json(403, { error: "unknown-kid", kids: unknown });
    return json(200, { keys: [...found.values()], type });
  }

  function aesKey(req, url, name) {
    if (req.method !== "GET" && req.method !== "HEAD") return text(405, "method not allowed", { Allow: "GET, HEAD, OPTIONS" });
    const denied = tokenDenied(req, url.searchParams.get("requireToken") ?? requireToken);
    if (denied) return denied;
    const k = keys.findAes128(name);
    if (!k) return text(404, "unknown key");
    return { status: 200, headers: { "Content-Type": "application/octet-stream" }, body: Buffer.from(k.key, "hex") };
  }

  async function index() {
    const manifest = await readFile(path.join(rootDir, "manifest.json"), "utf8").then(JSON.parse, () => null);
    return json(200, {
      name: "@openplayer/test-streams",
      root: rootDir,
      generated: Boolean(manifest),
      streams: (manifest?.streams ?? []).map((s) => ({ id: s.id, format: s.format, path: `/streams/${s.id}/${s.entry}` })),
      routes: ["/streams/<id>/<file>", "POST /license/clearkey", "/keys/<name>.key", "/fault/<spec>/<route>", "GET|DELETE /_log"],
    });
  }

  async function handle(req, res) {
    const entry = { method: req.method, url: req.url, headers: req.headers, ts: Date.now() };
    const url = new URL(req.url, "http://localhost");
    let pathname = url.pathname;
    setCors(req, res);
    if (pathname === "/_log") {
      if (req.method === "GET") return send(req, res, json(200, log), null);
      if (req.method === "DELETE") {
        log = [];
        counters.clear();
        return send(req, res, { status: 204 }, null);
      }
      if (req.method === "OPTIONS") return send(req, res, { status: 204 }, null);
      return send(req, res, text(405, "method not allowed", { Allow: "GET, DELETE, OPTIONS" }), null);
    }
    log.push(entry);
    if (log.length > logLimit) log.splice(0, log.length - logLimit);
    res.on("finish", () => {
      entry.status = res.statusCode;
    });
    res.on("close", () => {
      if (!res.writableFinished) {
        entry.status = res.headersSent ? res.statusCode : 0;
        entry.aborted = true;
      }
      onRequest?.(entry);
    });
    if (req.method === "OPTIONS") return send(req, res, { status: 204 }, null); // preflights never get faults

    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return send(req, res, text(e.status ?? 400, e.message), null);
    }
    if (body.length) entry.body = body.toString("utf8").slice(0, 65536);

    let fault = null;
    let prefix = "";
    if (pathname.startsWith("/fault/")) {
      const rest = pathname.slice("/fault/".length);
      const slash = rest.indexOf("/");
      if (slash <= 0) return send(req, res, text(400, "usage: /fault/<spec>/<path>"), null);
      const rawSpec = rest.slice(0, slash);
      const spec = safeDecode(rawSpec);
      try {
        if (spec === null) throw new Error("bad percent-encoding in fault spec");
        fault = parseFaultSpec(spec);
      } catch (e) {
        return send(req, res, text(400, `invalid fault spec: ${e.message}`), null);
      }
      prefix = `/fault/${rawSpec}`;
      pathname = rest.slice(slash);
      entry.fault = spec;
      if (fault.match !== undefined && !(safeDecode(pathname) ?? pathname).includes(fault.match)) fault = null;
      else if (fault.times !== undefined) {
        const n = (counters.get(spec) ?? 0) + 1;
        counters.set(spec, n);
        if (n > fault.times) fault = null;
      }
      // An id alone (a vector's URL space) is not a fault.
      entry.faultApplied = fault !== null && FAULT_EFFECTS.some((k) => fault[k] !== undefined);
    }

    if (fault?.delay) await sleep(fault.delay);
    if (fault?.reset) {
      req.socket.destroy();
      return;
    }
    if (fault?.token !== undefined) {
      const denied = tokenDenied(req, fault.token);
      if (denied) return send(req, res, denied, fault);
    }
    if (fault?.status !== undefined) {
      const headers = fault.retryAfter !== undefined ? { "Retry-After": String(fault.retryAfter) } : {};
      return send(req, res, text(fault.status, `fault: status ${fault.status}`, headers), fault);
    }

    const base = `${scheme}://${req.headers.host ?? `${host}:${actualPort}`}${prefix}`;
    let response;
    const keyMatch = /^\/keys\/([a-z0-9][a-z0-9-]*)\.key$/.exec(pathname);
    if (pathname.startsWith("/streams/")) response = await serveStatic(req, pathname, base, fault);
    else if (pathname === "/license/clearkey") response = clearKeyLicence(req, url, body);
    else if (keyMatch) response = aesKey(req, url, keyMatch[1]);
    else if (pathname === "/" && !prefix && (req.method === "GET" || req.method === "HEAD")) response = await index();
    else response = text(404, "not found");
    if (fault?.retryAfter !== undefined) response.headers = { ...response.headers, "Retry-After": String(fault.retryAfter) };
    return send(req, res, response, fault);
  }

  const listener = (req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) send(req, res, text(500, `internal error: ${e.message}`), null).catch(() => {});
      else res.destroy();
    });
  };
  const server = tls ? https.createServer({ cert: tls.cert, key: tls.key }, listener) : http.createServer(listener);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  actualPort = server.address().port;
  const originHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  return {
    origin: `${scheme}://${originHost}:${actualPort}`,
    port: actualPort,
    host,
    root: rootDir,
    getLog: () => log.slice(),
    clearLog: () => {
      log = [];
      counters.clear();
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

// ------------------------------------------------------------------------------------------ CLI

function parseArgs(argv) {
  const opts = {};
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw Object.assign(new Error(`${name} needs a value`), { exitCode: 2 });
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--port") opts.port = Number(value(i++, a));
    else if (a === "--host") opts.host = value(i++, a);
    else if (a === "--root") opts.root = path.resolve(value(i++, a));
    else if (a === "--keys") opts.keysFile = path.resolve(value(i++, a));
    else if (a === "--require-token") opts.requireToken = value(i++, a);
    else if (a === "--tls-cert") opts.tlsCert = value(i++, a);
    else if (a === "--tls-key") opts.tlsKey = value(i++, a);
    else if (a === "--log") opts.printLog = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else throw Object.assign(new Error(`unknown argument ${a}`), { exitCode: 2 });
  }
  if (opts.port !== undefined && !(Number.isInteger(opts.port) && opts.port >= 0 && opts.port < 65536)) throw Object.assign(new Error("--port must be 0–65535"), { exitCode: 2 });
  if (Boolean(opts.tlsCert) !== Boolean(opts.tlsKey)) throw Object.assign(new Error("--tls-cert and --tls-key go together"), { exitCode: 2 });
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("usage: node tools/test-streams/server.mjs [--port 8700] [--host 127.0.0.1] [--root <dir>] [--keys <file>] [--require-token <t>] [--tls-cert <pem> --tls-key <pem>] [--log]");
    return;
  }
  const tls = opts.tlsCert ? { cert: readFileSync(opts.tlsCert), key: readFileSync(opts.tlsKey) } : null;
  const srv = await startServer({
    ...opts,
    tls,
    onRequest: opts.printLog ? (e) => console.log(`${new Date(e.ts).toISOString()} ${e.status} ${e.method} ${e.url}${e.fault ? ` [fault ${e.faultApplied ? "applied" : "skipped"}]` : ""}`) : null,
  });
  const manifest = await stat(path.join(srv.root, "manifest.json")).catch(() => null);
  if (!manifest) console.error(`warning: ${srv.root} has no manifest.json; run node tools/test-streams/generate.mjs first`);
  console.log(`test-streams server ready: ${srv.origin} (streams: ${srv.root})`);
  const stop = () => srv.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`error: ${e.code === "EADDRINUSE" ? `port already in use (${e.message})` : e.message}`);
    process.exit(e.exitCode ?? 1);
  });
}
