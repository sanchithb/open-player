/**
 * Page entry of the browser conformance agent (conformance/agents/web/static/index.html):
 *
 *   index.html?runner=ws://127.0.0.1:7700/agent&media=http://127.0.0.1:8700[&media=…][&browser=chromium]
 *             [&view=640x360][&reconnect=1][&verbose=1]
 *
 * - runner: the runner's WebSocket URL (default ws://127.0.0.1:7700/agent). The page retries for 120 s until it
 *   connects; after the runner closes the session the page stops (reconnect=1 keeps it waiting for the next run).
 * - media: origins whose requests from the player's network service may go to the real network (the local media
 *   server; default http://127.0.0.1:8700). Engine requests (manifests, segments) are not restricted.
 * - browser: the Playwright browser name, reported in agent.hello model.
 * - view: default size of the real-media view when a vector sets no harness.view.
 *
 * The Playwright driver (driver.mjs) exposes `__opScreenshot(region)` (PNG capture) and `__opStatus(status,
 * detail)` before the page loads; without a driver the page works the same, minus screenshots (open it by hand in
 * Safari or Edge to run the suite there).
 */
import type { Plugin } from "@openplayer/core";
import { nativeEngine } from "@openplayer/engine-native";
import { shakaEngine } from "@openplayer/engine-shaka";
import { WebAgent, type AgentEnv } from "./agent.js";
import { keySystemCapabilities, mediaCapabilities, probeMedia } from "./env.js";

declare global {
  interface Window {
    __opScreenshot?: (region: string) => Promise<{ png: string; width: number; height: number }>;
    __opStatus?: (status: string, detail?: string) => void;
    __opAgent?: WebAgent;
  }
}

const q = new URLSearchParams(location.search);
const runnerUrl = q.get("runner") ?? "ws://127.0.0.1:7700/agent";
const media = q.getAll("media").filter(Boolean);
const mediaOrigins = media.length ? media : ["http://127.0.0.1:8700"];
const verbose = q.get("verbose") === "1";
const reconnect = q.get("reconnect") === "1";
const viewMatch = /^(\d+)x(\d+)$/.exec(q.get("view") ?? "");
const defaultView = viewMatch ? { width: Number(viewMatch[1]), height: Number(viewMatch[2]) } : { width: 640, height: 360 };

const statusEl = document.getElementById("status");
function status(s: string, detail = ""): void {
  document.title = `op-agent: ${s}`;
  if (statusEl) statusEl.textContent = `${s}${detail ? ` — ${detail}` : ""}`;
  try {
    window.__opStatus?.(s, detail);
  } catch {
    // the driver went away
  }
}

/** Engines for real media, default first: Shaka (DASH, HLS, MSS over MSE) then the media element. */
const plugins = (): Plugin[] => [shakaEngine(), nativeEngine()];

const support = probeMedia();
const env: AgentEnv = {
  container: document.getElementById("player") as HTMLElement,
  plugins,
  engineIds: plugins().flatMap((p) => (p.engines ?? []).map((f) => f.id)),
  mediaOrigins,
  mediaCapabilities: mediaCapabilities(support, plugins()),
  browserName: q.get("browser"),
  screenshot: typeof window.__opScreenshot === "function" ? (region) => window.__opScreenshot!(region) : null,
  defaultView,
};

let sessions = 0;
const started = Date.now();

function connect(): void {
  let opened = false;
  let ws: WebSocket;
  try {
    ws = new WebSocket(runnerUrl);
  } catch (e) {
    status("error", `bad runner URL ${runnerUrl}: ${(e as Error).message}`);
    return;
  }
  const agent = new WebAgent(env, (m) => ws.send(JSON.stringify(m)), verbose);
  window.__opAgent = agent;
  ws.onopen = () => {
    opened = true;
    sessions++;
    status("connected", `${runnerUrl} (session ${sessions}); media ${mediaOrigins.join(", ")}; ${JSON.stringify(support)}`);
  };
  ws.onmessage = (ev) => {
    void agent.handle(typeof ev.data === "string" ? ev.data : String(ev.data));
  };
  ws.onclose = () => {
    if (opened) {
      void agent.shutdown().finally(() => {
        if (reconnect) {
          status("waiting", "the runner closed the session; waiting for the next run");
          setTimeout(connect, 500);
        } else status("closed", `the runner closed session ${sessions}`);
      });
      return;
    }
    if (Date.now() - started > 120000) {
      status("error", `could not connect to ${runnerUrl} within 120 s`);
      return;
    }
    status("connecting", runnerUrl);
    setTimeout(connect, 500);
  };
}

status("probing", "key systems");
void keySystemCapabilities(support, plugins()).then((ks) => {
  env.mediaCapabilities = [...env.mediaCapabilities, ...ks];
  status("connecting", runnerUrl);
  connect();
});
