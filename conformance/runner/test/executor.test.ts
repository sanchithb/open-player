import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { applicability, VectorExecution, type HelloResult } from "../src/executor.js";
import { RpcCallError, type AgentConnection } from "../src/rpc.js";
import type { CapabilityMatrix, LoadedVector } from "../src/vectors.js";

/** Minimal scripted agent: records requests, answers from a table, emits events for some methods. */
class FakeAgent extends EventEmitter {
  closed = false;
  readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  private seq = 0;
  state = "idle";
  constructor(private readonly handlers: Record<string, (p: Record<string, unknown>, a: FakeAgent) => unknown> = {}) {
    super();
  }
  event(type: string, data: Record<string, unknown> = {}): void {
    this.emit("notification", { method: "event", params: { type, data, seq: ++this.seq, mono: 0 } });
  }
  async request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    const h = this.handlers[method];
    if (h) return (await h(params, this)) as T;
    switch (method) {
      case "capture.state": return { state: this.state, context: "content", isStarting: false, position: 0, generation: 0 } as T;
      case "overlay.rects": return { rects: [] } as T;
      case "capture.analytics": return { records: [] } as T;
      case "capture.requests": return { requests: [] } as T;
      default: return {} as T;
    }
  }
}

const hello: HelloResult = { package: "@x/agent", version: "0.0.0", specVersion: "1.0", platform: "web", model: "m", engines: ["scripted"], capabilities: ["scriptedEngine", "overlayRects", "analyticsCapture", "netMock", "stateCapture"] };
const vector = (doc: Record<string, unknown>): LoadedVector => ({ file: "f", rel: "vectors/playback/x.json", id: String(doc.id ?? "playback.x.001"), doc, problems: [], config: { version: 1 }, profiles: [], source: { url: "https://m/a.mpd" } });
const opts = { conformanceDir: ".", keyed: [], artifactsDir: ".", rpcTimeoutMs: 2000 };
const run = (doc: Record<string, unknown>, agent: FakeAgent) => new VectorExecution(vector(doc), agent as unknown as AgentConnection, hello, opts).run();

describe("applicability (§S19.1)", () => {
  const matrix: CapabilityMatrix = { file: "m.json", platform: "web", engines: { scripted: { profiles: { default: { required: ["netMock"], optional: ["screenshot"] }, "test-p": { required: ["inputKeys"] } } } } };
  it("platform filter and capability lookups", () => {
    expect(applicability(vector({ platforms: ["tizen"] }), hello, matrix)?.verdict).toBe("not-applicable");
    expect(applicability(vector({ platforms: "all", requires: ["netMock"] }), hello, matrix)).toBeNull();
    expect(applicability(vector({ platforms: "all", requires: ["screenshot"], harness: { engine: "scripted" } }), hello, matrix)?.verdict).toBe("not-applicable");
    expect(applicability(vector({ platforms: "all", requires: ["fixedTextMetrics"], harness: { engine: "scripted" } }), hello, matrix)?.verdict).toBe("failed");
    expect(applicability(vector({ platforms: "all", requires: ["screenshot"] }), hello, null)?.reason).toMatch(/no capability matrix/);
    const withProfile = { ...vector({ platforms: "all", requires: ["inputKeys"] }), config: { version: 1, compliance: { profiles: ["test-p"] } } };
    expect(applicability(withProfile, hello, matrix)?.verdict).toBe("failed");
  });
});

describe("step engine", () => {
  it("creates the player, runs calls, saves outcomes and checks expectError", async () => {
    const agent = new FakeAgent({
      "player.call": (p) => {
        if (p.method === "play") throw new RpcCallError(-32000, "9010", { code: 9010, name: "INVALID_STATE" });
        return { status: "fulfilled", value: { echo: p.method } };
      },
    });
    const out = await run({ id: "playback.a.001", steps: [{ call: "config.get", saveAs: "c" }, { call: "play", expectError: 9010, saveAs: "p" }], expect: { results: [{ pointer: "/c/value/echo", match: "config.get" }, { pointer: "/p/error/code", match: 9010 }] } }, agent);
    expect(out.failures).toEqual([]);
    expect(agent.calls.map((c) => c.method)).toEqual(["reset", "events.subscribe", "player.create", "player.call", "player.call", "capture.state", "overlay.rects", "capture.analytics", "capture.requests", "player.destroy"]);
    expect(agent.calls[2]!.params).toMatchObject({ config: { version: 1 }, harness: { clock: "real" } });
  });

  it("an unexpected rejection fails the vector; a missing expected error too", async () => {
    const agent = new FakeAgent({ "player.call": () => { throw new RpcCallError(-32000, "x", { code: 9009 }); } });
    const out = await run({ steps: [{ call: "load" }], expect: {} }, agent);
    expect(out.failures[0]!.message).toMatch(/rejected unexpectedly with 9009/);
    const agent2 = new FakeAgent({ "player.call": () => ({ status: "fulfilled", value: null }) });
    const out2 = await run({ steps: [{ call: "play", expectError: 9010 }], expect: {} }, agent2);
    expect(out2.failures[0]!.message).toMatch(/fulfilled but error 9010/);
  });

  it("deferred calls settle through call.settled; waitFor event consumes events in order", async () => {
    const agent = new FakeAgent({
      "player.call": (p, a) => {
        setTimeout(() => {
          a.event("statechange", { to: "ready" });
          a.emit("notification", { method: "call.settled", params: { callId: p.callId, status: "rejected", error: { code: 9009 } } });
        }, 10);
        return { status: "pending", callId: p.callId };
      },
    });
    const out = await run({
      steps: [{ call: "load", await: false, saveAs: "l" }, { waitFor: { event: "statechange", match: { to: "ready" } } }, { waitFor: { call: "l" } }],
      expect: { results: [{ pointer: "/l/error/code", match: 9009 }], events: { mode: "exact", items: [{ type: "statechange", match: { to: "ready" } }] } },
    }, agent);
    expect(out.failures).toEqual([]);
    expect(agent.calls.find((c) => c.method === "player.call")!.params).toMatchObject({ method: "load", args: [{ url: "https://m/a.mpd" }], await: false, callId: "l" });
  });

  it("waitFor times out with a failure; mock steps before the first player step run before create", async () => {
    const agent = new FakeAgent();
    const out = await run({ steps: [{ mock: [{ match: { url: "u" }, respond: {} }] }, { waitFor: { event: "never" }, timeoutMs: 50 }], expect: {} }, agent);
    expect(out.failures[0]!.message).toMatch(/not observed within 50 ms/);
    expect(agent.calls.map((c) => c.method).slice(0, 4)).toEqual(["reset", "events.subscribe", "net.mock", "player.create"]);
  });

  it("an explicit create step replaces the automatic one and checks expectError", async () => {
    const agent = new FakeAgent({ "player.create": () => { throw new RpcCallError(-32000, "7001", { code: 7001, supportCode: "OP-7001" }); } });
    const out = await run({ steps: [{ create: {}, saveAs: "c", expectError: 7001 }], expect: { results: [{ pointer: "/c/error/supportCode", match: "OP-7001" }] } }, agent);
    expect(out.failures).toEqual([]);
    expect(agent.calls.filter((c) => c.method === "player.create").length).toBe(1);
  });

  it("screenshots are skipped without the capability (§S19.4)", async () => {
    const agent = new FakeAgent();
    const out = await run({ steps: [{ screenshot: "s1" }], expect: { screenshots: { s1: { ssimMin: 0.98 } } } }, agent);
    expect(out.failures).toEqual([]);
    expect(out.skipped.length).toBe(2);
  });
});

describe("result references in call arguments", () => {
  it("replaces {$result: pointer} by an earlier outcome and fails the step for a missing pointer", async () => {
    const agent = new FakeAgent({
      "player.call": (p) => {
        if (p.method === "getTextTracks") return { status: "fulfilled", value: [{ id: "t-7", language: "en" }, { id: "t-9", language: "hi" }] };
        return { status: "fulfilled", value: null };
      },
    });
    const out = await run({ steps: [{ call: "getTextTracks", saveAs: "tt" }, { call: "selectTextTrack", args: [{ $result: "/tt/value/1/id" }] }, { call: "x", args: [{ nested: [{ $result: "/tt/value/0" }] }] }], expect: {} }, agent);
    expect(out.failures).toEqual([]);
    const calls = agent.calls.filter((c) => c.method === "player.call").map((c) => c.params.args);
    expect(calls[1]).toEqual(["t-9"]);
    expect(calls[2]).toEqual([{ nested: [{ id: "t-7", language: "en" }] }]);
    const bad = await run({ steps: [{ call: "selectTextTrack", args: [{ $result: "/nope/value" }] }], expect: {} }, new FakeAgent());
    expect(bad.failures[0]!.message).toMatch(/no such value in the results/);
  });
});

describe("screenshots the agent cannot take", () => {
  it("-32005 from screenshot skips the capture and its comparison instead of failing", async () => {
    const agent = new FakeAgent({ screenshot: () => { throw new RpcCallError(-32005, "no rendered view with the scripted engine"); } });
    const withShots: HelloResult = { ...hello, capabilities: [...hello.capabilities, "screenshot"] };
    const out = await new VectorExecution(vector({ steps: [{ screenshot: "s1" }], expect: { screenshots: { s1: { ssimMin: 0.98 } } } }), agent as unknown as AgentConnection, withShots, opts).run();
    expect(out.failures).toEqual([]);
    expect(out.skipped.join("\n")).toMatch(/cannot capture this view \(no rendered view/);
    expect(out.skipped.join("\n")).toMatch(/not compared/);
    const agent2 = new FakeAgent({ screenshot: () => { throw new RpcCallError(-32603, "boom"); } });
    const out2 = await new VectorExecution(vector({ steps: [{ screenshot: "s1" }], expect: {} }), agent2 as unknown as AgentConnection, withShots, opts).run();
    expect(out2.failures[0]!.message).toMatch(/boom/);
  });
});
