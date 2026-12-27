import { createPublicKey, verify as edVerify } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { CommandServer } from "../src/commands.js";
import { TestKeys, applyTransforms, canonicalize, encodeCbor } from "../src/signing.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const keys = TestKeys.forRepo(repoRoot);

/** Verifies a detached unencoded JWS (RFC 7797) over JCS(obj without sig) with a test key's public half. */
function verifiesDetached(obj: Record<string, unknown>, kid: string): boolean {
  const sig = String(obj.sig);
  const [h, , s] = sig.split(".");
  const rest = { ...obj };
  delete rest.sig;
  const input = Buffer.concat([Buffer.from(`${h}.`), Buffer.from(canonicalize(rest), "utf8")]);
  return edVerify(null, input, createPublicKey({ key: keys.key(kid).pub, format: "jwk" }), Buffer.from(s!, "base64url"));
}

describe("test signing (§S12.2 signature profile)", () => {
  it("canonicalises like RFC 8785 and signs detached, unencoded JWS that verify; corrupt ones do not", () => {
    expect(canonicalize({ b: 1, a: [true, null, "x"], c: { z: 1.5, y: -0 } })).toBe('{"a":[true,null,"x"],"b":1,"c":{"y":0,"z":1.5}}');
    const env = { v: 1, id: "c1", type: "ping", payload: {} };
    const signed = { ...env, sig: keys.signDetached(env, "test-cmd-2026") };
    const header = JSON.parse(Buffer.from(signed.sig.split(".")[0]!, "base64url").toString("utf8")) as Record<string, unknown>;
    expect(header).toEqual({ alg: "EdDSA", kid: "test-cmd-2026", b64: false, crit: ["b64"] });
    expect(signed.sig.split(".")[1]).toBe("");
    expect(verifiesDetached(signed, "test-cmd-2026")).toBe(true);
    expect(verifiesDetached({ ...env, sig: keys.signDetached(env, "test-cmd-2026", true) }, "test-cmd-2026")).toBe(false);
    expect(() => keys.key("prod-cmd-2026")).toThrow(/unknown test key/);
  });

  it("applies $signed, $base64, $base64url, $json and $cbor64 innermost first", () => {
    const out = applyTransforms({ p: { $base64: { $signed: { id: "o1" }, kid: "test-ovl-2026" } }, q: { $base64url: "hi?" }, r: { $json: { a: 1 } }, s: { $cbor64: { a: [1, -2, "x"] } } }, keys) as Record<string, string>;
    const decoded = JSON.parse(Buffer.from(out.p!, "base64").toString("utf8")) as Record<string, unknown>;
    expect(decoded.id).toBe("o1");
    expect(verifiesDetached(decoded, "test-ovl-2026")).toBe(true);
    expect(out.q).toBe(Buffer.from("hi?").toString("base64url"));
    expect(out.r).toBe('{"a":1}');
    expect(Buffer.from(out.s!, "base64")).toEqual(encodeCbor({ a: [1, -2, "x"] }));
    expect(encodeCbor({ a: [1, -2, "x"] }).toString("hex")).toBe("a1616183012161 78".replace(/ /g, ""));
  });

  it("signs a keyset with the root key (attached payload) holding the public halves", () => {
    const jws = keys.keysetJws(undefined);
    const [h, p, s] = jws.split(".");
    expect(edVerify(null, Buffer.from(`${h}.${p}`), createPublicKey({ key: keys.key("test-root-2026").pub, format: "jwk" }), Buffer.from(s!, "base64url"))).toBe(true);
    const payload = JSON.parse(Buffer.from(p!, "base64url").toString("utf8")) as { keys: Array<Record<string, unknown>> };
    expect(payload.keys.map((k) => k.kid)).toEqual(["test-cmd-2026", "test-ovl-2026"]);
    expect(payload.keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", alg: "EdDSA", use: "sig", op: { purposes: ["command"], tenants: ["conformance"], issuers: ["sms.test"] } });
    expect(payload.keys[0]).not.toHaveProperty("d");
  });
});

describe("command server (§S12.1)", () => {
  let http: Server;
  let cs: CommandServer;
  let origin = "";

  beforeEach(async () => {
    cs = new CommandServer(keys);
    http = createServer((req, res) => {
      if (!cs.handleHttp(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    http.on("upgrade", (req, socket, head) => {
      if (!cs.handleUpgrade(req, socket, head)) socket.destroy();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    cs.setOrigin(origin);
    cs.beginVector("command.test.001", {});
  });

  afterEach(async () => {
    cs.close();
    await new Promise<void>((r) => http.close(() => r()));
  });

  it("resolves cmd: placeholders to the vector's endpoints", () => {
    expect(cs.resolve({ a: "cmd:poll", b: ["cmd:ws", "cmd:keyset", "cmd: not", "x"] }, "command.test.001")).toEqual({
      a: `${origin}/cmd/command.test.001/poll`,
      b: [`${origin.replace("http", "ws")}/cmd/command.test.001/ws`, `${origin}/cmd/command.test.001/keyset.jws`, "cmd: not", "x"],
    });
  });

  it("poll: commands after the cursor, ETag and 304, refusal; acks recorded with the configured answers", async () => {
    cs.push("command.test.001", "poll", JSON.stringify({ id: "c-1" }));
    cs.push("command.test.001", "websocket", JSON.stringify({ id: "w-2" }));
    cs.push("command.test.001", "poll", JSON.stringify({ id: "c-3" }));
    const url = `${origin}/cmd/command.test.001/poll`;
    const r1 = await fetch(url);
    expect(r1.headers.get("etag")).toBe('"c3"');
    expect(await r1.json()).toEqual({ commands: [{ id: "c-1" }, { id: "c-3" }], cursor: "c3" });
    const r2 = await fetch(url, { headers: { "X-OpenPlayer-Cursor": "c3", "If-None-Match": '"c3"' } });
    expect(r2.status).toBe(304);
    const r3 = await fetch(url, { headers: { "X-OpenPlayer-Cursor": "c1" } });
    expect(await r3.json()).toEqual({ commands: [{ id: "c-3" }], cursor: "c3" });
    cs.control("command.test.001", { refuse: { poll: true }, acks: [{ status: 503, retryAfterSec: 7, times: 1 }, { status: 200 }] });
    expect((await fetch(url)).status).toBe(503);
    const post = (n: number) => fetch(`${origin}/cmd/command.test.001/acks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ acks: [{ cmdId: `a${n}`, status: "executed" }] }) });
    const a1 = await post(1);
    expect([a1.status, a1.headers.get("retry-after")]).toEqual([503, "7"]);
    expect((await post(2)).status).toBe(200);
    expect(cs.acks("command.test.001")).toEqual([{ cmdId: "a2", status: "executed", via: "http", batchId: null }]);
    const pre = await fetch(url, { method: "OPTIONS", headers: { "Access-Control-Request-Headers": "x-openplayer-cursor" } });
    expect([pre.status, pre.headers.get("access-control-allow-origin"), pre.headers.get("access-control-allow-headers")]).toEqual([204, "*", "x-openplayer-cursor"]);
    expect(cs.log("command.test.001").filter((e) => e.method === "POST").map((e) => e.status)).toEqual([503, 200]);
  });

  it("websocket: auth then replay after the cursor, live pushes, pong, acked; cursor-unknown for a foreign cursor", async () => {
    cs.push("command.test.001", "websocket", JSON.stringify({ id: "w-1" }));
    cs.push("command.test.001", "websocket", JSON.stringify({ id: "w-2" }));
    const ws = new WebSocket(`${origin.replace("http", "ws")}/cmd/command.test.001/ws`, ["openplayer.cmd.v1"]);
    const got: Array<Record<string, unknown>> = [];
    ws.on("message", (d) => got.push(JSON.parse(d.toString()) as Record<string, unknown>));
    await new Promise<void>((r) => ws.on("open", () => r()));
    expect(ws.protocol).toBe("openplayer.cmd.v1");
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 150));
    ws.send(JSON.stringify({ type: "auth", deviceId: "d1", cursor: "c1" }));
    await settle();
    ws.send(JSON.stringify({ type: "ping" }));
    await settle();
    ws.send(JSON.stringify({ type: "ack", batchId: "b1", acks: [{ cmdId: "w-2", status: "received" }] }));
    await settle();
    cs.push("command.test.001", "websocket", JSON.stringify({ id: "w-3" }));
    await settle();
    expect(got).toEqual([
      { type: "command", cursor: "c2", envelope: { id: "w-2" } },
      { type: "pong" },
      { type: "acked", batchId: "b1" },
      { type: "command", cursor: "c3", envelope: { id: "w-3" } },
    ]);
    expect(cs.acks("command.test.001")).toEqual([{ cmdId: "w-2", status: "received", via: "websocket", batchId: "b1" }]);
    expect(cs.log("command.test.001").filter((e) => e.method === "WS").map((e) => JSON.parse(String(e.body)).type)).toEqual(["auth", "ping", "ack"]);
    ws.close();
    const ws2 = new WebSocket(`${origin.replace("http", "ws")}/cmd/command.test.001/ws`, ["openplayer.cmd.v1"]);
    const closed = new Promise<string>((r) => ws2.on("message", (d) => r(String(JSON.parse(d.toString()).code))));
    await new Promise<void>((r) => ws2.on("open", () => r()));
    ws2.send(JSON.stringify({ type: "auth", deviceId: "d1", cursor: "zz" }));
    expect(await closed).toBe("cursor-unknown");
  });

  it("sse: replays after Last-Event-ID and streams new commands as command events", async () => {
    cs.push("command.test.001", "sse", JSON.stringify({ id: "s-1" }));
    cs.push("command.test.001", "sse", JSON.stringify({ id: "s-2" }));
    const ctl = new AbortController();
    const res = await fetch(`${origin}/cmd/command.test.001/sse`, { headers: { "Last-Event-ID": "c1", Accept: "text/event-stream" }, signal: ctl.signal });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    let text = "";
    cs.push("command.test.001", "sse", JSON.stringify({ id: "s-3" }));
    while (!text.includes("s-3")) text += new TextDecoder().decode((await reader.read()).value);
    ctl.abort();
    expect(text).toContain('id: c2\nevent: command\ndata: {"id":"s-2"}\n\n');
    expect(text).toContain('id: c3\nevent: command\ndata: {"id":"s-3"}\n\n');
    expect(text).not.toContain("s-1");
  });
});
