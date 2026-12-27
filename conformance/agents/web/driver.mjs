#!/usr/bin/env node
// Playwright driver of the browser conformance agent (§S19.2 "Per platform": Playwright drives the web agent in
// Chromium, Firefox and WebKit). It serves the agent bundle (dist/, from build.mjs), launches one browser, opens
// the agent page pointed at the runner, provides screenshots, and exits when the runner ends the session.
//
//   node conformance/agents/web/driver.mjs --runner ws://127.0.0.1:7700/agent [--browser chromium|firefox|webkit]
//        [--media-origin http://127.0.0.1:8700] [--headed] [--timeout 3600000] [--view 640x360] [--port 0]
//        [--channel chrome] [--verbose]
//
// The page: http://127.0.0.1:<port>/index.html?runner=…&media=…&browser=… (src/main.ts). The driver exposes
// __opScreenshot(region) (Playwright screenshot of #player, or of the page for region "screen") and __opStatus().
// Exit codes: 0 the runner closed the session it opened; 1 the page failed (error status, crash after the last
// retry, timeout); 2 usage or start-up problems (missing bundle, browser not installed).
import { createReadStream, existsSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(here, "dist");
const BROWSERS = ["chromium", "firefox", "webkit"];
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".map": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".css": "text/css; charset=utf-8" };

function parseArgs(argv) {
  const o = { runner: null, browser: "chromium", media: [], headed: false, timeoutMs: 3600000, view: null, port: 0, channel: null, verbose: false };
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw Object.assign(new Error(`${name} needs a value`), { exitCode: 2 });
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--runner") o.runner = value(i++, a);
    else if (a === "--browser") o.browser = value(i++, a);
    else if (a === "--media-origin") o.media.push(value(i++, a));
    else if (a === "--headed") o.headed = true;
    else if (a === "--timeout") o.timeoutMs = Number(value(i++, a));
    else if (a === "--view") o.view = value(i++, a);
    else if (a === "--port") o.port = Number(value(i++, a));
    else if (a === "--channel") o.channel = value(i++, a);
    else if (a === "--verbose") o.verbose = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw Object.assign(new Error(`unknown argument ${a}`), { exitCode: 2 });
  }
  if (!o.help && !o.runner) throw Object.assign(new Error("--runner ws://host:port/agent is required"), { exitCode: 2 });
  if (!BROWSERS.includes(o.browser)) throw Object.assign(new Error(`--browser must be one of ${BROWSERS.join(", ")}`), { exitCode: 2 });
  if (o.view !== null && !/^\d+x\d+$/.test(o.view)) throw Object.assign(new Error("--view must be WIDTHxHEIGHT"), { exitCode: 2 });
  if (!(o.timeoutMs > 0)) throw Object.assign(new Error("--timeout must be > 0"), { exitCode: 2 });
  return o;
}

/** Static server for dist/ (index.html, agent.js and its source map). */
export async function serveAgent(port = 0, host = "127.0.0.1") {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://localhost");
    const rel = decodeURIComponent(u.pathname === "/" ? "/index.html" : u.pathname).replace(/^\/+/, "");
    const file = path.join(DIST, rel);
    if (!file.startsWith(DIST + path.sep) || rel.split("/").some((s) => s.startsWith(".")) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
    createReadStream(file).pipe(res);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return { origin: `http://${host}:${server.address().port}`, close: () => new Promise((r) => server.close(() => r())) };
}

/** Browser launch options: media autoplay without a user gesture where the browser has a switch for it. */
export function launchOptions(browser, { headed = false, channel = null } = {}) {
  const o = { headless: !headed };
  if (browser === "chromium") {
    o.args = ["--autoplay-policy=no-user-gesture-required"];
    if (channel) o.channel = channel;
  }
  if (browser === "firefox") o.firefoxUserPrefs = { "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0, "media.block-autoplay-until-in-foreground": false };
  return o;
}

function pngSize(buf) {
  return buf.length >= 24 ? { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) } : { width: 0, height: 0 };
}

/**
 * Runs one browser against one runner session. Resolves {code, status, detail}: code 0 when the runner closed the
 * session after the agent connected.
 */
export async function drive(opts, log = (s) => process.stdout.write(s + "\n")) {
  if (!existsSync(path.join(DIST, "agent.js")) || !existsSync(path.join(DIST, "index.html"))) {
    return { code: 2, status: "error", detail: `${path.relative(process.cwd(), DIST)}/agent.js is missing: run node conformance/agents/web/build.mjs` };
  }
  let pw;
  try {
    pw = await import("@playwright/test");
  } catch (e) {
    return { code: 2, status: "error", detail: `@playwright/test is not installed: ${e.message}` };
  }
  const site = await serveAgent(opts.port ?? 0);
  const tag = `[driver ${opts.browser}]`;
  let browser = null;
  let finish;
  const finished = new Promise((r) => (finish = r));
  let connected = false;
  const timer = setTimeout(() => finish({ code: 1, status: "timeout", detail: `no end of session within ${opts.timeoutMs} ms` }), opts.timeoutMs);
  try {
    try {
      browser = await pw[opts.browser].launch(launchOptions(opts.browser, opts));
    } catch (e) {
      return { code: 2, status: "error", detail: `cannot launch ${opts.browser} (install it with: pnpm --filter @openplayer/conformance-agent-web exec playwright install ${opts.browser}): ${e.message.split("\n")[0]}` };
    }
    log(`${tag} ${opts.browser} ${browser.version()} launched; agent page at ${site.origin}`);
    // 1920×1200: scripted vectors size #player to harness.view (up to 1920×1200), and the DOM overlay host's tamper
    // checks (§S7.12) need every overlay inside the viewport.
    const context = await browser.newContext({ viewport: { width: 1920, height: 1200 } });
    const params = new URLSearchParams({ runner: opts.runner, browser: opts.browser });
    for (const m of opts.media ?? []) params.append("media", m);
    if (opts.view) params.set("view", opts.view);
    if (opts.verbose) params.set("verbose", "1");
    const url = `${site.origin}/index.html?${params}`;
    let crashes = 0;
    const open = async () => {
      const page = await context.newPage();
      await page.exposeFunction("__opScreenshot", async (region) => {
        const buf = region === "screen" ? await page.screenshot({ type: "png" }) : await page.locator("#player").screenshot({ type: "png" });
        return { png: buf.toString("base64"), ...pngSize(buf) };
      });
      await page.exposeFunction("__opStatus", (status, detail) => {
        if (opts.verbose || status !== "connecting") log(`${tag} agent ${status}${detail ? `: ${detail}` : ""}`);
        if (status === "connected") connected = true;
        if (status === "closed") finish({ code: connected ? 0 : 1, status, detail });
        if (status === "error") finish({ code: 1, status, detail });
      });
      page.on("pageerror", (e) => log(`${tag} page error: ${e.stack ?? e.message}`));
      page.on("console", (m) => {
        if (opts.verbose || m.type() === "error") log(`${tag} console.${m.type()}: ${m.text()}`);
      });
      page.on("crash", () => {
        crashes++;
        log(`${tag} the page crashed (${crashes})`);
        if (crashes > 2) finish({ code: 1, status: "crash", detail: "the page crashed three times" });
        else void page.close().catch(() => undefined).then(open);
      });
      await page.goto(url);
    };
    await open();
    return await finished;
  } finally {
    clearTimeout(timer);
    await browser?.close().catch(() => undefined);
    await site.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("usage: node conformance/agents/web/driver.mjs --runner ws://127.0.0.1:7700/agent [--browser chromium|firefox|webkit] [--media-origin url] [--headed] [--timeout ms] [--view WxH] [--port n] [--channel chrome] [--verbose]");
    return 0;
  }
  const stop = () => process.exit(130);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const r = await drive(opts);
  console.log(`[driver ${opts.browser}] ${r.status}${r.detail ? `: ${r.detail}` : ""}`);
  return r.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`driver: ${e.message}`);
      process.exit(e.exitCode ?? 2);
    },
  );
}
