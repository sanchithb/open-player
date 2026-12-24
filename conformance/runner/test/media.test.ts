import { EventEmitter } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { VectorExecution, type HelloResult } from "../src/executor.js";
import {
  MediaContext, builtinCatalogue, containsLocalUrl, loadCatalogueModule, mergeRequests, probeMediaServer, purposeOf, remoteMediaServer, requestsFromLog,
  resolveLocalUrls, scopeUrl, startEmbeddedMediaServer, type MediaLogEntry, type MediaServerHandle,
} from "../src/media.js";
import type { AgentConnection } from "../src/rpc.js";
import { run } from "../src/run.js";
import type { LoadedVector } from "../src/vectors.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("local: URLs (§S19.3)", () => {
  it("resolves every local:/ string, deep, and leaves the rest alone", () => {
    const doc = {
      url: "local:/streams/dash-clear-vod/manifest.mpd",
      list: ["local:/license/clearkey", "https://cdn.example.com/a.mpd", "local://not-a-local-url", "local:", 3, null],
      nested: { drm: { licenseUrl: "local:/fault/status=503;times=1/license/clearkey" }, flag: true },
    };
    const out = resolveLocalUrls(doc, "http://10.0.0.5:8700/");
    expect(out).toEqual({
      url: "http://10.0.0.5:8700/streams/dash-clear-vod/manifest.mpd",
      list: ["http://10.0.0.5:8700/license/clearkey", "https://cdn.example.com/a.mpd", "local://not-a-local-url", "local:", 3, null],
      nested: { drm: { licenseUrl: "http://10.0.0.5:8700/fault/status=503;times=1/license/clearkey" }, flag: true },
    });
    expect(doc.url).toBe("local:/streams/dash-clear-vod/manifest.mpd");
    expect(resolveLocalUrls("local:/streams/x.mpd", "http://127.0.0.1:8700/fault/delay=100")).toBe("http://127.0.0.1:8700/fault/delay=100/streams/x.mpd");
    expect(containsLocalUrl({ a: [{ b: "local:/x" }] })).toBe(true);
    expect(containsLocalUrl({ a: ["local://x", "http://y"] })).toBe(false);
  });

  it("puts every local: URL of a vector in its own URL space, merging fault prefixes into one", () => {
    expect(scopeUrl("http://h:8700/streams/x.mpd", "playback.a.001")).toBe("http://h:8700/fault/id=playback.a.001/streams/x.mpd");
    expect(scopeUrl("http://h:8700/fault/status=404/streams/x.mpd", "v")).toBe("http://h:8700/fault/id=v;status=404/streams/x.mpd");
    expect(scopeUrl("http://h/streams/x.mpd?a=1#f", "v")).toBe("http://h/fault/id=v/streams/x.mpd?a=1#f");
    expect(scopeUrl("not a url", "v")).toBe("not a url");
    expect(resolveLocalUrls({ s: "local:/fault/status=503;times=1/streams/x", o: "https://cdn/y" }, "http://h/fault/delay=100", builtinCatalogue, "v")).toEqual({
      s: "http://h/fault/id=v;delay=100;status=503;times=1/streams/x",
      o: "https://cdn/y",
    });
  });

  it("uses tools/test-streams/lib/catalogue.mjs, which agrees with the built-in copy", async () => {
    const { module, problem } = await loadCatalogueModule(repoRoot);
    expect(problem).toBeUndefined();
    for (const u of ["local:/streams/a.mpd", "local:/fault/status=404/streams/b.m3u8", "local://x", "https://x/y"]) {
      expect(module.resolveCatalogueUrl(u, "http://h:1")).toBe(builtinCatalogue.resolveCatalogueUrl(u, "http://h:1"));
      expect(module.isLocalUrl(u)).toBe(builtinCatalogue.isLocalUrl(u));
    }
    const missing = await loadCatalogueModule(path.join(repoRoot, "no-such-dir"));
    expect(missing.module).toBe(builtinCatalogue);
    expect(missing.problem).toMatch(/could not be loaded/);
  });
});

describe("media server log → captured requests", () => {
  it("classifies requests by path", () => {
    expect(purposeOf("/streams/dash-clear-vod/manifest.mpd")).toBe("manifest");
    expect(purposeOf("/fault/status=404/streams/hls-clear-vod/master.m3u8?x=1")).toBe("manifest");
    expect(purposeOf("/streams/dash-clear-vod/init-0.mp4")).toBe("init");
    expect(purposeOf("/streams/hls-clear-vod/720p/init.mp4")).toBe("init");
    expect(purposeOf("/streams/dash-clear-vod/seg-0-00003.m4s")).toBe("segment");
    expect(purposeOf("/streams/hls-ts-vod/720p/seg-00001.ts")).toBe("segment");
    expect(purposeOf("/streams/dash-clear-vod/forced-en.vtt")).toBe("segment");
    expect(purposeOf("/streams/progressive-mp4/progressive.mp4")).toBe("media");
    expect(purposeOf("/fault/status=503/license/clearkey")).toBe("license");
    expect(purposeOf("/keys/hls-aes128.key")).toBe("key");
    expect(purposeOf("/streams/dash-clear-vod/sprite.jpg")).toBe("thumbnail");
    expect(purposeOf("/")).toBe("other");
  });

  it("builds HarnessCapturedRequest-shaped records", () => {
    const log: MediaLogEntry[] = [
      { method: "GET", url: "/fault/status=404/streams/a/manifest.mpd", headers: { host: "127.0.0.1:8700", "x-multi": ["a", "b"], gone: undefined }, ts: 1_000_250, status: 404, fault: "status=404", faultApplied: true },
      { method: "post", url: "/license/clearkey", headers: {}, ts: 1_000_100, body: '{"kids":["x"]}' },
    ];
    const out = requestsFromLog(log, "http://127.0.0.1:8700/", 1_000_000);
    expect(out[0]).toMatchObject({ method: "GET", url: "http://127.0.0.1:8700/fault/status=404/streams/a/manifest.mpd", headers: { host: "127.0.0.1:8700", "x-multi": "a, b" }, body: null, bodyBase64: null, purpose: "manifest", mono: 250, status: 404, fault: "status=404", faultApplied: true });
    expect(out[0]!.headers).not.toHaveProperty("gone");
    expect(out[1]).toMatchObject({ method: "POST", url: "http://127.0.0.1:8700/license/clearkey", body: '{"kids":["x"]}', bodyBase64: Buffer.from('{"kids":["x"]}').toString("base64"), purpose: "license", mono: 100, status: null });
  });

  it("merges agent and server captures, counting a request seen by both once", () => {
    const agent = [{ method: "POST", url: "http://m/license/clearkey", purpose: "license" }, { method: "GET", url: "https://compliance.example.com/x" }];
    const media = requestsFromLog(
      [
        { method: "POST", url: "/license/clearkey", headers: {}, ts: 0 },
        { method: "POST", url: "/license/clearkey", headers: {}, ts: 1 },
        { method: "GET", url: "/streams/a.mpd", headers: {}, ts: 2 },
      ],
      "http://m",
      0,
    );
    const merged = mergeRequests(agent, media);
    expect(merged.map((r) => `${String(r.method)} ${String(r.url)}`)).toEqual([
      "POST http://m/license/clearkey",
      "GET https://compliance.example.com/x",
      "POST http://m/license/clearkey",
      "GET http://m/streams/a.mpd",
    ]);
    expect(merged[0]).toHaveProperty("purpose", "license");
  });
});

describe("media server access", () => {
  let root: string;
  let srv: MediaServerHandle;
  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), "op-media-"));
    mkdirSync(path.join(root, "s"), { recursive: true });
    writeFileSync(path.join(root, "s", "manifest.mpd"), "<MPD/>");
    srv = await startEmbeddedMediaServer(repoRoot, "http://127.0.0.1:0", root);
  });
  afterAll(async () => {
    await srv.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("starts tools/test-streams/server.mjs in process and reads its log, directly and over HTTP", async () => {
    expect(srv.embedded).toBe(true);
    expect(srv.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await fetch(`${srv.origin}/streams/s/manifest.mpd`);
    expect(await res.text()).toBe("<MPD/>");
    const res404 = await fetch(`${srv.origin}/fault/status=404/streams/s/manifest.mpd`);
    expect(res404.status).toBe(404);
    const log = await srv.getLog();
    expect(log.map((e) => [e.url, e.status])).toEqual([["/streams/s/manifest.mpd", 200], ["/fault/status=404/streams/s/manifest.mpd", 404]]);
    const remote = remoteMediaServer(srv.origin);
    expect((await remote.getLog()).length).toBe(2);
    await remote.clearLog();
    expect(await srv.getLog()).toEqual([]);
    expect(await probeMediaServer(srv.origin)).toBeNull();
  });

  it("probe reports an unreachable server", async () => {
    const why = await probeMediaServer("http://127.0.0.1:9", fetch, 1000);
    expect(why).toEqual(expect.any(String));
  });

  it("MediaContext: beginVector clears the log; requests() returns what was fetched since", async () => {
    const ctx = new MediaContext(srv.origin + "/fault/id=x", builtinCatalogue, srv);
    await fetch(`${srv.origin}/streams/s/manifest.mpd`);
    await ctx.beginVector();
    await fetch(ctx.resolve("local:/streams/s/manifest.mpd"));
    const reqs = await ctx.requests();
    // An id alone labels a URL space (one vector's): it is not an applied fault.
    expect(reqs.map((r) => [r.url, r.status, r.faultApplied])).toEqual([[`${srv.origin}/fault/id=x/streams/s/manifest.mpd`, 200, false]]);
  });
});

/** FakeAgent as in executor.test.ts, recording requests. */
class FakeAgent extends EventEmitter {
  closed = false;
  readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  constructor(private readonly handlers: Record<string, (p: Record<string, unknown>) => unknown> = {}) {
    super();
  }
  async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    const h = this.handlers[method];
    if (h) return (await h(params)) as T;
    switch (method) {
      case "capture.state": return { state: "playing", context: "content", isStarting: false, position: 0, generation: 1 } as T;
      case "capture.requests": return { requests: [] } as T;
      default: return {} as T;
    }
  }
}

describe("vectors with local: URLs", () => {
  const hello: HelloResult = { package: "@x/agent", version: "0.0.0", specVersion: "1.0", platform: "web", model: "m", engines: ["shaka"], capabilities: ["stateCapture", "realMedia"] };

  it("resolves the source, config, call arguments and request expectations; merges the server log", async () => {
    let cleared = 0;
    const server: MediaServerHandle = {
      origin: "http://127.0.0.1:8700",
      embedded: false,
      clearLog: async () => {
        cleared++;
      },
      getLog: async () => [
        { method: "GET", url: "/fault/id=playback.media.001;status=404/streams/dash-clear-vod/manifest.mpd", headers: {}, ts: Date.now(), status: 404, fault: "id=playback.media.001;status=404", faultApplied: true },
        { method: "GET", url: "/fault/id=playback.media.001/streams/dash-clear-vod/manifest.mpd", headers: {}, ts: Date.now(), status: 200, fault: "id=playback.media.001", faultApplied: false },
      ],
      close: async () => undefined,
    };
    const media = new MediaContext("http://127.0.0.1:8700", builtinCatalogue, server);
    const doc = {
      id: "playback.media.001",
      notes: ["local:/kept/as/is"],
      config: { drm: { keySystems: { clearkey: { licenseUrl: "local:/license/clearkey" } } } },
      steps: [{ call: "load" }, { call: "load", args: [{ url: "local:/fault/status=404/streams/dash-clear-vod/manifest.mpd", type: "dash" }] }],
      expect: { requests: [{ url: "local:/fault/status=404/streams/dash-clear-vod/manifest.mpd", count: 1, match: undefined }, { urlPattern: "/streams/dash-clear-vod/manifest\\.mpd$", count: 2 }] },
    };
    const v: LoadedVector = { file: "f", rel: "vectors/playback/x.json", id: doc.id, doc, problems: [], config: { version: 1, drm: { keySystems: { clearkey: { licenseUrl: "local:/license/clearkey" } } } }, profiles: [], source: { url: "local:/streams/dash-clear-vod/manifest.mpd", type: "dash", contentId: "dash-clear-vod" } };
    const agent = new FakeAgent({ "player.call": () => ({ status: "fulfilled", value: null }) });
    const out = await new VectorExecution(v, agent as unknown as AgentConnection, hello, { conformanceDir: ".", keyed: [], artifactsDir: ".", rpcTimeoutMs: 2000, media }).run();
    expect(out.failures).toEqual([]);
    expect(cleared).toBe(1);
    const create = agent.calls.find((c) => c.method === "player.create")!;
    // Every local: URL of the vector lives in its own URL space (/fault/id=<vector id>), fault prefixes merged.
    expect(create.params.config).toEqual({ version: 1, drm: { keySystems: { clearkey: { licenseUrl: "http://127.0.0.1:8700/fault/id=playback.media.001/license/clearkey" } } } });
    const loads = agent.calls.filter((c) => c.method === "player.call").map((c) => (c.params.args as Array<{ url: string }>)[0]!.url);
    expect(loads).toEqual(["http://127.0.0.1:8700/fault/id=playback.media.001/streams/dash-clear-vod/manifest.mpd", "http://127.0.0.1:8700/fault/id=playback.media.001;status=404/streams/dash-clear-vod/manifest.mpd"]);
    expect(agent.calls.map((c) => c.method)).toContain("capture.state");
  });

  it("run(): a vector with local: URLs ends in error when the media server is unreachable", async () => {
    // A scratch repository: the real schemas plus one vector (the area check needs conformance/vectors/<area>/).
    const dir = mkdtempSync(path.join(tmpdir(), "op-vec-"));
    try {
      cpSync(path.join(repoRoot, "schemas"), path.join(dir, "schemas"), { recursive: true });
      mkdirSync(path.join(dir, "conformance", "vectors", "playback"), { recursive: true });
      const file = path.join(dir, "conformance", "vectors", "playback", "playback.media.unreachable.001.json");
      writeFileSync(
        file,
        JSON.stringify({
          $schema: "https://openplayer.dev/schemas/conformance-vector/v1.json",
          id: "playback.media.unreachable.001",
          spec: ["S19.3"],
          specVersion: "1.0",
          tiers: [1],
          platforms: "all",
          requires: ["stateCapture"],
          source: { url: "local:/streams/dash-clear-vod/manifest.mpd", type: "dash" },
          steps: [{ call: "load" }],
          expect: {},
        }),
      );
      const result = await run({
        vectors: [file.split(path.sep).join("/")],
        repoRoot: dir,
        port: 0,
        agentTimeoutMs: 5000,
        rpcTimeoutMs: 5000,
        retries: 0,
        quiet: true,
        mediaOrigin: "http://127.0.0.1:9",
        onListening: (url) => {
          const ws = new WebSocket(url);
          ws.on("message", (raw) => {
            const msg = JSON.parse(raw.toString()) as { id: number; method: string };
            const result = msg.method === "agent.hello" ? { ...hello, package: "@openplayer/test-fake" } : {};
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
          });
        },
      });
      expect(result.report.vectors.map((r) => [r.id, r.verdict, r.reason])).toEqual([["playback.media.unreachable.001", "error", "media server unavailable"]]);
      expect(result.report.problems.join("\n")).toMatch(/media server http:\/\/127\.0\.0\.1:9 is not reachable/);
      expect(result.report.media).toEqual({ base: "http://127.0.0.1:9", reachable: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
