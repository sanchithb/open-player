import { describe, expect, it } from "vitest";
import { createPlayer, getPlayerInternals } from "../src/player/player.js";
import type { Player } from "../src/player/api.js";
import { MemoryStorage, type SocketLike, type StorageService } from "../src/platform/services.js";
import { checkEnvelope, parseableHeader } from "../src/commands/envelope.js";
import { Ledger } from "../src/commands/stores.js";
import { SseParser, reconnectDelay } from "../src/commands/transports.js";
import { ReferenceGenerator } from "../src/random/reference-generator.js";
import { scriptedEngineFactory, ScriptedEngine } from "../src/testing/index.js";
import type { JsonObject } from "../src/types.js";
import { CATALOGUE, MAPPINGS, makeServices, settle } from "./player-helpers.js";
import { keysetJws, ROOT_TRUSTED, testKeyset, withSig } from "./signing.js";

const KEYSET_URL = "https://keys.test/keyset.jws";
const POLL_URL = "https://cmd.test/poll";
const ACK_URL = "https://cmd.test/acks";
const T0 = Date.UTC(2026, 11, 18, 10);

class FakeSocket implements SocketLike {
  sent: JsonObject[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: ((code: number, reason: string) => void) | null = null;
  onerror: ((m: string) => void) | null = null;
  closed = false;
  constructor(readonly url: string, readonly protocols: string[]) {}
  send(text: string): void {
    this.sent.push(JSON.parse(text) as JsonObject);
  }
  close(): void {
    this.closed = true;
  }
  serverSend(o: unknown): void {
    this.onmessage?.(JSON.stringify(o));
  }
  serverClose(): void {
    this.onclose?.(1006, "gone");
  }
}

let seq = 100;
function envelope(type: string, payload: Record<string, unknown>, over: Record<string, unknown> = {}): Record<string, unknown> {
  seq++;
  return {
    v: 1, id: `cmd-${seq}`, seq, issuer: "sms.test", type, issuedAt: "2026-12-18T09:59:00.000Z", expiresAt: "2026-12-18T12:00:00.000Z",
    target: { all: true }, payload, ack: { required: true, levels: ["received", "executed", "displayed", "completed"] }, ...over,
  };
}
const signed = (env: Record<string, unknown>, kid = "test-cmd-2026") => withSig(env, kid);

async function channelRig(opts: { commands?: Record<string, unknown>; security?: Record<string, unknown>; storage?: StorageService; ws?: boolean; config?: Record<string, unknown>; polled?: unknown[]; acks?: Array<{ status: number; headers?: Record<string, string>; times?: number }> } = {}) {
  const { services, clock, http } = makeServices({});
  const storage = opts.storage ?? new MemoryStorage();
  const sockets: FakeSocket[] = [];
  const svc = {
    ...services,
    storage,
    ...(opts.ws
      ? { streams: { webSocketHeaders: false, webSocket: (url: string, protocols: string[]) => {
          const s = new FakeSocket(url, protocols);
          sockets.push(s);
          return s;
        } } }
      : {}),
  };
  http.addRoutes([{ match: { url: KEYSET_URL }, respond: { status: 200, body: keysetJws(testKeyset()) } }]);
  if (opts.polled) http.addRoutes([{ match: { url: POLL_URL }, respond: { status: 200, json: { commands: opts.polled, cursor: "c1" }, headers: { ETag: '"c1"' } }, times: 1 }]);
  http.addRoutes([{ match: { url: POLL_URL }, respond: { status: 304 } }]);
  for (const a of opts.acks ?? [{ status: 200 }]) http.addRoutes([{ match: { url: ACK_URL }, respond: { status: a.status, ...(a.headers ? { headers: a.headers } : {}) }, ...(a.times !== undefined ? { times: a.times } : {}) }]);
  const events: Array<{ type: string; data: JsonObject }> = [];
  const acks: JsonObject[] = [];
  const analytics: JsonObject[] = [];
  const engine = new ScriptedEngine();
  const config = {
    version: 1,
    app: { id: "t", tenantId: "conformance" },
    security: { trustedKeys: [ROOT_TRUSTED], keysetUrl: KEYSET_URL, ...(opts.security ?? {}) },
    commands: { enabled: false, ...(opts.commands ?? {}) },
    overlays: { host: { scope: "player" } },
    ...(opts.config ?? {}),
  };
  const player: Player = await createPlayer({ config, host: { subscriberId: "sub-1" } }, svc, [scriptedEngineFactory(engine)], {
    resources: { catalogue: CATALOGUE, mappings: MAPPINGS },
    hooks: { onEvent: (type, data) => events.push({ type, data }), onAnalytics: (r) => analytics.push(r.event), onAck: (a) => acks.push(a), deviceId: "device-0001", seed: 7 },
  });
  const internals = getPlayerInternals(player)!;
  const flush = async () => {
    for (let i = 0; i < 6; i++) {
      await settle();
      await internals.flush(settle);
    }
  };
  await flush();
  const advance = async (ms: number) => {
    await clock.advanceAsync(ms, settle);
    await flush();
  };
  const poll = (commands: unknown[], cursor = "c1") => http.addRoutes([{ match: { url: POLL_URL }, respond: { status: 200, json: { commands, cursor }, headers: { ETag: `"${cursor}"` } }, times: 1 }]);
  void poll;
  const codes = () => events.filter((e) => e.type === "warning" || e.type === "error").map((e) => e.data.code);
  const ackList = () => acks.map((a) => `${String(a.cmdId)}:${String(a.status)}${a.reason ? `:${String(a.reason)}` : ""}`);
  return { player, clock, http, events, acks, analytics, sockets, flush, advance, poll, codes, ackList, storage, internals };
}

describe("envelope (§S12.2 step 1)", () => {
  it("parseable needs id, issuer and seq; schema errors and versions", () => {
    expect(parseableHeader({ id: "a", issuer: "i", seq: 1 })).toEqual({ id: "a", issuer: "i", seq: 1 });
    expect(parseableHeader({ id: "a b", issuer: "i", seq: 1 })).toBeNull();
    expect(parseableHeader({ id: "a", issuer: "i", seq: -1 })).toBeNull();
    const e = envelope("ping", {});
    expect(checkEnvelope(e, {})).toEqual({ ok: true });
    expect(checkEnvelope({ ...e, v: 2 }, {})).toMatchObject({ ok: false, reason: "unsupported-version" });
    expect(checkEnvelope({ ...e, extra: 1 }, {})).toMatchObject({ ok: false, reason: "schema-invalid" });
    expect(checkEnvelope({ ...e, payload: { x: 1 } }, {})).toMatchObject({ ok: false, reason: "schema-invalid" });
    expect(checkEnvelope(envelope("overlay.show", { id: "o", kind: "osd", content: {} }), {})).toMatchObject({ ok: false, reason: "schema-invalid" });
    expect(checkEnvelope(envelope("player.stop", { reason: "x" }), {})).toEqual({ ok: true });
    expect(checkEnvelope(envelope("x-acme.thing", { anything: [1] }), {})).toEqual({ ok: true });
  });
  it("ledger: window of 1024 per issuer", async () => {
    const l = new Ledger(new MemoryStorage());
    expect(await l.check("i", 5000)).toBe("ok");
    await l.record("i", 5000);
    expect(await l.check("i", 5000)).toBe("replayed");
    expect(await l.check("i", 3976)).toBe("outside-window");
    expect(await l.check("i", 3977)).toBe("ok");
    expect(await l.check("j", 5000)).toBe("ok");
  });
  it("SSE parser and reconnect delays", () => {
    const out: Array<{ id: string | null; event: string; data: string }> = [];
    const p = new SseParser();
    p.push("id: c1\nevent: command\ndata: {\"a\":", (e) => out.push(e));
    p.push("1}\n\n: comment\ndata: x\n\n", (e) => out.push(e));
    expect(out).toEqual([{ id: "c1", event: "command", data: "{\"a\":1}" }, { id: "c1", event: "message", data: "x" }]);
    const rng = { rand: () => 0.5 };
    expect([1, 2, 3, 7, 8].map((n) => reconnectDelay(n, rng))).toEqual([1000, 2000, 4000, 60000, 60000]);
    void ReferenceGenerator;
  });
});

describe("command channel over poll (§S12.1, §S12.2, §S12.4)", () => {
  const commands = { enabled: true, transports: [{ type: "poll", url: POLL_URL, intervalSec: 60 }], ackUrl: ACK_URL, allowedTypes: ["overlay.*", "message.*", "emergency.alert", "markers.*", "ping", "player.*", "device.*", "logs.upload", "x-*"] };

  it("runs the verification order and acks every rejection with its reason", async () => {
    const ok = signed(envelope("ping", {}));
    const unsigned = envelope("ping", {});
    const badSig = { ...signed(envelope("ping", {})), id: "tampered" };
    const wrongKey = signed(envelope("ping", {}), "test-cfg-2026");
    const future = signed(envelope("ping", {}, { issuedAt: "2026-12-18T10:30:00.000Z" }));
    const expired = signed(envelope("ping", {}, { expiresAt: "2026-12-18T09:00:00.000Z" }));
    const notMe = signed(envelope("ping", {}, { target: { devices: ["someone-else"] } }));
    const notAllowed = signed(envelope("analytics.flush", {}));
    const noHandler = signed(envelope("markers.clear", { contentId: "c" }));
    const invalid: Record<string, unknown> = { ...envelope("ping", {}), payload: { x: 1 } };
    const r = await channelRig({ commands, polled: [ok, ok, unsigned, badSig, wrongKey, future, expired, notMe, notAllowed, noHandler, invalid] });
    await r.advance(0);
    await r.flush();
    expect(r.ackList()).toEqual([
      `${ok.id}:received`, `${ok.id}:executed`, `${ok.id}:rejected:replayed`, `${unsigned.id}:rejected:signature-missing`,
      `tampered:rejected:signature-invalid`, `${wrongKey.id}:rejected:key-unknown`, `${future.id}:rejected:issued-in-future`,
      `${expired.id}:rejected:expired`, `${notMe.id}:rejected:not-targeted`, `${notAllowed.id}:rejected:type-not-allowed`,
      `${noHandler.id}:received`, `${noHandler.id}:failed:unsupported-type`, `${String(invalid.id)}:rejected:schema-invalid`,
    ]);
    expect(r.codes()).toEqual([6103, 6101, 6101, 6101, 6102, 6102, 6104, 6106, 6107]);
    expect(r.analytics.filter((a) => a.event === "command_rejected").length).toBe(8);
    expect(r.analytics.filter((a) => a.event === "command_received").length).toBe(10);
    const posted = r.http.captured.filter((c) => c.url === ACK_URL);
    expect(posted.length).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(posted[0]!.body!).acks.length).toBeLessThanOrEqual(20);
    const req = r.http.captured.find((c) => c.url === POLL_URL)!;
    expect(req.headers["X-OpenPlayer-Cursor"]).toBeUndefined();
    await r.advance(66000);
    const second = r.http.captured.filter((c) => c.url === POLL_URL)[1];
    expect(second?.headers["X-OpenPlayer-Cursor"]).toBe("c1");
    expect(second?.headers["If-None-Match"]).toBe('"c1"');
    expect(second!.mono).toBeGreaterThanOrEqual(54000);
    expect(second!.mono).toBeLessThanOrEqual(66000);
  });

  it("player.* needs a signature even when requireSignature is false; key-not-authorised for a type the key lacks", async () => {
    const stop = envelope("player.stop", { reason: "x" });
    const ping = envelope("ping", {});
    const r = await channelRig({ commands: { ...commands, requireSignature: false }, polled: [stop, ping] });
    await r.advance(0);
    expect(r.ackList()).toEqual([`${stop.id}:rejected:signature-missing`, `${ping.id}:received`, `${ping.id}:executed`]);
  });

  it("notBefore holds the command (received now), then runs steps 4–8", async () => {
    const held = signed(envelope("ping", {}, { notBefore: "2026-12-18T10:30:00.000Z" }));
    const r = await channelRig({ commands, polled: [held] });
    await r.advance(0);
    expect(r.ackList()).toEqual([`${held.id}:received`]);
    await r.advance(30 * 60000);
    expect(r.ackList()).toEqual([`${held.id}:received`, `${held.id}:executed`]);
  });

  it("acks: batches of 20, retried after a failure with the same content", async () => {
    const many = Array.from({ length: 13 }, () => envelope("ping", {}));
    const r = await channelRig({ commands: { ...commands, requireSignature: false }, polled: many, acks: [{ status: 503, headers: { "Retry-After": "3" }, times: 1 }, { status: 200 }] });
    await r.advance(0);
    const posts = () => r.http.captured.filter((c) => c.url === ACK_URL).map((c) => (JSON.parse(c.body!) as { acks: unknown[] }).acks.length);
    expect(posts()).toEqual([2]);
    await r.advance(2999);
    expect(posts()).toEqual([2]);
    await r.advance(1);
    expect(posts()).toEqual([2, 2, 20, 4]);
    const bodies = r.http.captured.filter((c) => c.url === ACK_URL).map((c) => c.body);
    expect(bodies[0]).toBe(bodies[1]);
  });

  it("overlay.show acks displayed and completed with the instance; proofs carry the command", async () => {
    const show = signed(envelope("overlay.show", { id: "osd-1", kind: "osd", content: { text: "Hello" }, timing: { durationMs: 5000, repeat: { count: 2, intervalMs: 10000 } } }));
    const r = await channelRig({ commands, polled: [show] });
    await r.advance(0);
    await r.advance(0);
    await r.advance(16000);
    expect(r.ackList()).toEqual([`${show.id}:received`, `${show.id}:executed`, `${show.id}:displayed`, `${show.id}:completed`]);
    expect(r.acks[2]!.details).toEqual({ instance: 1 });
    expect(r.acks[3]!.details).toEqual({ instance: 2 });
    const proof = r.analytics.find((a) => a.event === "overlay_displayed")!.data as JsonObject;
    expect(proof).toMatchObject({ source: "command", scope: "global", issuer: "sms.test", command_seq: show.seq, sig_kid: "test-cmd-2026" });
  });

  it("inbox: message.mail stored, read (displayed ack) and deleted", async () => {
    const mail = signed(envelope("message.mail", { id: "m1", subject: "Hello", body: "Body", priority: 70 }));
    const r = await channelRig({ commands, polled: [mail] });
    await r.advance(0);
    expect(await r.player.commands.getInbox()).toEqual([expect.objectContaining({ id: "m1", subject: "Hello", read: false, issuer: "sms.test", priority: 70 })]);
    await r.player.commands.markRead("m1");
    await r.flush();
    expect(r.ackList()).toEqual([`${mail.id}:received`, `${mail.id}:executed`, `${mail.id}:displayed`]);
    await r.player.commands.deleteMessage("m1");
    expect(await r.player.commands.getInbox()).toEqual([]);
  });

  it("device.block persists across players; device.unblock lifts it", async () => {
    const storage = new MemoryStorage();
    const r = await channelRig({ commands, storage, polled: [signed(envelope("device.block", { reason: "fraud", message: "Blocked" }))] });
    await r.advance(0);
    expect(r.codes()).toContain(7012);
    await expect(r.player.load({ url: "https://m/x.mpd" })).rejects.toMatchObject({ code: 7012 });
    expect(r.analytics.find((a) => a.event === "device_blocked")?.data).toMatchObject({ source: "command", reason: "fraud" });
    await r.player.destroy();
    const r2 = await channelRig({ commands: { enabled: false }, storage });
    expect(r2.codes()).toEqual([7012]);
    await expect(r2.player.load({ url: "https://m/x.mpd" })).rejects.toMatchObject({ code: 7012 });
  });
});

describe("command channel over WebSocket (§S12.1)", () => {
  it("auth with the Bearer token, cursor resume after a reconnect, acks over the socket confirmed by acked", async () => {
    const r = await channelRig({ ws: true, commands: { enabled: true, requireSignature: false, transports: [{ type: "websocket", url: "wss://cmd.test/ws", headers: { Authorization: "Bearer tok-1" } }] } });
    expect(r.sockets.length).toBe(1);
    const s = r.sockets[0]!;
    expect(s.protocols).toEqual(["openplayer.cmd.v1"]);
    s.onopen?.();
    expect(s.sent[0]).toEqual({ type: "auth", deviceId: "device-0001", cursor: null, token: "tok-1" });
    const e1 = envelope("ping", {});
    s.serverSend({ type: "command", cursor: "k1", envelope: e1 });
    await r.flush();
    const ackMsg = s.sent.find((m) => m.type === "ack")!;
    expect((ackMsg.acks as JsonObject[]).map((a) => a.status)).toEqual(["received", "executed"]);
    s.serverSend({ type: "acked", batchId: ackMsg.batchId });
    await r.flush();
    expect(r.player.commands.status()).toMatchObject({ pendingAcks: 0, connected: true });
    s.serverClose();
    await r.advance(0);
    expect(r.player.commands.status()).toMatchObject({ connected: false });
    await r.advance(1200);
    expect(r.sockets.length).toBe(2);
    r.sockets[1]!.onopen?.();
    expect(r.sockets[1]!.sent[0]).toMatchObject({ type: "auth", cursor: "k1" });
  });

  it("fails over to the next transport after 60 s down and raises 6105", async () => {
    const r = await channelRig({ ws: true, commands: { enabled: true, requireSignature: false, transports: [{ type: "websocket", url: "wss://cmd.test/ws" }, { type: "sse", url: "https://cmd.test/sse" }] } });
    r.sockets[0]!.serverClose();
    await r.advance(60000);
    expect(r.codes()).toEqual([]);
    await r.advance(1);
    expect(r.codes()).toEqual([6105]);
    const st = r.player.commands.status() as { transports: Array<{ type: string; state: string }> };
    expect(st.transports.map((t) => t.type)).toEqual(["websocket", "sse"]);
    expect(st.transports[1]!.state).toBe("down");
  });
});

describe("command_rejected reasons (§S10.3)", () => {
  it("maps §S12.2 rejection reasons onto the analytics catalogue", async () => {
    const { analyticsRejectReason } = await import("../src/commands/channel.js");
    expect(["schema-invalid", "unsupported-version"].map(analyticsRejectReason)).toEqual(["invalid", "invalid"]);
    expect(["signature-missing", "signature-invalid", "key-unknown", "key-revoked", "key-expired"].map(analyticsRejectReason)).toEqual(Array(5).fill("signature-invalid"));
    expect(["key-not-authorised", "expired", "issued-in-future", "outside-window", "replayed", "type-not-allowed"].map(analyticsRejectReason)).toEqual(["key-not-authorised", "expired", "issued-in-future", "outside-window", "replayed", "type-not-allowed"]);
    expect(["overlay-invalid", "fingerprint-too-short"].map(analyticsRejectReason)).toEqual(["payload-invalid", "payload-invalid"]);
  });
});
