import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { StubAgent } from "../src/agent.js";
import { loadResources } from "../src/resources.js";

const schemas = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../schemas");

function harness() {
  const out: Array<Record<string, unknown>> = [];
  const agent = new StubAgent(loadResources(schemas), { send: (m) => out.push(m as Record<string, unknown>) });
  let id = 0;
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const n = out.length;
    await agent.handle(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }));
    const msgs = out.slice(n);
    return { msgs, response: msgs.find((m) => m.id === id) as { result?: Record<string, unknown>; error?: Record<string, unknown> } };
  };
  return { agent, rpc, out };
}

describe("stub agent (harness protocol §S19.2)", () => {
  it("identifies itself as a reference agent of platform web", async () => {
    const { rpc } = harness();
    const r = (await rpc("agent.hello", { runner: { name: "t", version: "0.0.0", specVersion: "1.0" } })).response.result!;
    expect(r).toMatchObject({ kind: "reference", package: "@openplayer/conformance-agent-stub", platform: "web", model: "node-stub" });
    expect(r.capabilities).toEqual(expect.arrayContaining(["scriptedEngine", "virtualClock", "seededRandom", "errorMapping:media3"]));
  });

  it("answers unknown methods with -32601 and player methods without a player with -32001", async () => {
    const { rpc } = harness();
    expect((await rpc("screenshot")).response.error).toMatchObject({ code: -32601 });
    expect((await rpc("capture.state")).response.result).toMatchObject({ state: "idle", generation: 0 });
    expect((await rpc("player.call", { method: "play" })).response.error).toMatchObject({ code: -32001 });
  });

  it("creates a player, forwards events before the response and runs the scripted engine", async () => {
    const { rpc } = harness();
    await rpc("events.subscribe", { types: ["*"] });
    await rpc("player.create", { config: { version: 1 }, harness: { clock: "virtual", now: "2026-12-18T10:00:00.000Z", engine: "scripted" } });
    const load = await rpc("player.call", { method: "load", args: [{ url: "https://m/a.mpd" }], await: false, callId: "l1" });
    expect(load.msgs.map((m) => (m.method === "event" ? (m.params as { type: string }).type : m.id ? "response" : m.method))).toEqual(["statechange", "loadstart", "response"]);
    const emit = await rpc("engine.emit", { events: [{ type: "manifestloaded", durationSec: 10 }, { type: "tracks" }, { type: "timeupdate", position: 1, generation: 7 }] });
    expect(emit.response.result).toEqual({ accepted: 2, discarded: 1 });
    expect(emit.msgs.some((m) => m.method === "call.settled")).toBe(true);
    expect((await rpc("capture.state")).response.result).toMatchObject({ state: "ready", generation: 1 });
    const call = await rpc("player.call", { method: "seek", args: [5] });
    expect(call.response.result).toMatchObject({ status: "fulfilled" });
    const bad = await rpc("player.call", { method: "nonsense" });
    expect(bad.response.error).toMatchObject({ code: -32004 });
  });

  it("maps errors with the shared table", async () => {
    const { rpc } = harness();
    const r = (await rpc("errors.map", { source: "media3", platformCode: "media3:2004", httpStatus: 404, context: { requestType: "manifest" } })).response.result!;
    expect(r).toMatchObject({ via: "common", rule: "manifest-not-found", error: { code: 2009, severity: "fatal", platformCode: "media3:2004" } });
  });
});
