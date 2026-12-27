import { describe, expect, it } from "vitest";
import { MemoryStorage, encodeQr } from "@openplayer/core";
import { codePoints, cssFont, evaluateCheck, parseColor, parseRating, qrSvg, rgba, samplePoints, spritePosition, unrotatedSize, wrapText, type CheckFacts } from "../src/overlay/dom-helpers.js";
import { createWebStreams } from "../src/platform/streams.js";
import { SECURE_KEY_NAME, SecureStorage } from "../src/platform/secure-storage.js";

describe("colours and alpha (§S7.10 opacity rules)", () => {
  it("multiplies the colour's own alpha by the opacity, clamped to 0–1", () => {
    expect(parseColor("#FF8000")).toEqual({ r: 255, g: 128, b: 0, a: 1 });
    expect(parseColor("#00000080").a).toBeCloseTo(128 / 255, 9);
    expect(parseColor("red")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(rgba("#FFFFFF", 0.9)).toEqual({ css: "rgba(255, 255, 255, 0.9)", alpha: 0.9 });
    expect(rgba("#00000080", 0.5).alpha).toBeCloseTo(0.251, 3);
    expect(rgba("#123456", 2).alpha).toBe(1);
    expect(rgba("#123456", -1).alpha).toBe(0);
  });
});

describe("text wrapping (§S7.8 greedy at U+0020)", () => {
  const w10 = (s: string): number => codePoints(s) * 10;
  it("moves words to the next line and breaks over-long words between code points", () => {
    expect(wrapText("aaa bbb ccc", 75, w10)).toEqual({ lines: ["aaa bbb", "ccc"], width: 70 });
    expect(wrapText("abcdefghij kl", 40, w10).lines).toEqual(["abcd", "efgh", "ij", "kl"]);
    expect(wrapText("one\ntwo three", 1000, w10).lines).toEqual(["one", "two three"]);
    expect(wrapText("😀😀😀", 25, w10).lines).toEqual(["😀😀", "😀"]);
  });
  it("canvas font shorthand and code points", () => {
    expect(cssFont({ family: "system-ui", sizePx: 34.56, weight: 700, italic: true })).toBe("italic 700 34.56px system-ui");
    expect(codePoints("a😀b")).toBe(3);
  });
});

describe("QR SVG (§S7.10)", () => {
  it("draws runs of dark modules offset by the quiet zone", () => {
    const sym = { size: 3, get: (x: number, y: number) => (y === 0 ? x < 2 : y === 2 && x === 2) };
    expect(qrSvg(sym, 2)).toEqual({ d: "M2 2h2v1h-2zM4 4h1v1h-1z", side: 7 });
    const real = encodeQr("HELLO WORLD", "q")!;
    const p = qrSvg(real, 4);
    expect(p.side).toBe(real.size + 8);
    const area = [...p.d.matchAll(/h(\d+)v1/g)].reduce((n, m) => n + Number(m[1]), 0);
    let dark = 0;
    for (let y = 0; y < real.size; y++) for (let x = 0; x < real.size; x++) if (real.get(x, y)) dark++;
    expect(area).toBe(dark);
  });
});

describe("sprites, rotation, rating cards", () => {
  it("frame index and background position (§S7.10)", () => {
    const s = { fps: 12, frames: 24, loop: true, columns: 6, frameWidth: 128, frameHeight: 128 };
    expect(spritePosition(2100, s, 0.5)).toEqual({ frame: 1, sx: 128, sy: 0, x: -64, y: -0 });
    expect(spritePosition(1000, s, 1)).toMatchObject({ frame: 12, sx: 0, sy: 256 });
    expect(spritePosition(5000, { ...s, loop: false }, 1).frame).toBe(23);
  });
  it("recovers the unrotated box from its rotation-bounding box, with a fallback near 45°", () => {
    expect(unrotatedSize(200, 50, 0, { w: 1, h: 1 })).toEqual({ w: 200, h: 50 });
    const r90 = unrotatedSize(50, 200, 90, { w: 1, h: 1 });
    expect(r90.w).toBeCloseTo(200, 6);
    expect(r90.h).toBeCloseTo(50, 6);
    const a = (30 * Math.PI) / 180;
    const W = 200 * Math.cos(a) + 50 * Math.sin(a);
    const H = 200 * Math.sin(a) + 50 * Math.cos(a);
    const r30 = unrotatedSize(W, H, 30, { w: 1, h: 1 });
    expect(r30.w).toBeCloseTo(200, 6);
    expect(r30.h).toBeCloseTo(50, 6);
    expect(unrotatedSize(100, 100, 45, { w: 7, h: 3 })).toEqual({ w: 7, h: 3 });
  });
  it("parses value|descriptors", () => {
    expect(parseRating("15|violence, language")).toEqual({ value: "15", descriptors: ["violence", "language"] });
    expect(parseRating("U")).toEqual({ value: "U", descriptors: [] });
    expect(parseRating(null)).toEqual({ value: "", descriptors: [] });
  });
});

describe("tamper check evaluation (§S7.12)", () => {
  const ok: CheckFacts = { attached: true, rect: { x: 100, y: 100, w: 200, h: 50 }, placed: { w: 200, h: 50 }, viewport: { w: 1280, h: 720 }, opacity: 1, topmostSamples: [true, true, true, true, true] };
  it("five sample points: the centre and 20 % in from the corners", () => {
    expect(samplePoints({ x: 0, y: 0, w: 100, h: 50 })).toEqual([{ x: 50, y: 25 }, { x: 20, y: 10 }, { x: 80, y: 10 }, { x: 20, y: 40 }, { x: 80, y: 40 }]);
  });
  it("first failure wins: detached, size, viewport, transform, opacity, not-topmost", () => {
    expect(evaluateCheck(ok)).toEqual({ ok: true, check: "ok", topmost: true });
    expect(evaluateCheck({ ...ok, attached: false })).toEqual({ ok: false, check: "detached", topmost: false });
    expect(evaluateCheck({ ...ok, rect: { ...ok.rect, w: 1 } }).check).toBe("size");
    expect(evaluateCheck({ ...ok, rect: { x: 2000, y: 100, w: 200, h: 50 } }).check).toBe("viewport");
    expect(evaluateCheck({ ...ok, rect: { x: 100, y: 100, w: 20, h: 5 } }).check).toBe("transform");
    expect(evaluateCheck({ ...ok, rect: { x: 100, y: 100, w: 290, h: 70 } }).check).toBe("ok");
    expect(evaluateCheck({ ...ok, opacity: 0.89 }).check).toBe("opacity");
    expect(evaluateCheck({ ...ok, opacity: 0.9 }).check).toBe("ok");
    expect(evaluateCheck({ ...ok, topmostSamples: [true, true, false, true, true] })).toEqual({ ok: false, check: "not-topmost", topmost: false });
    expect(evaluateCheck({ ...ok, topmostSamples: [] }).check).toBe("not-topmost");
  });
});

describe("command-channel streams (§S12.1)", () => {
  it("streams fetch bodies as text, keeping split UTF-8 sequences, and cancels with an abort", async () => {
    const bytes = new TextEncoder().encode("id: c1\ndata: é😀\n\n");
    const chunks = [bytes.slice(0, 13), bytes.slice(13, 16), bytes.slice(16)];
    let signal: AbortSignal | undefined;
    let seen: RequestInit | undefined;
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      seen = init;
      signal = init?.signal ?? undefined;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          for (const ch of chunks) c.enqueue(ch);
          c.close();
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream", "X-Test": "1" } });
    }) as typeof fetch;
    const s = createWebStreams({ fetchFn });
    expect(s.webSocketHeaders).toBe(false);
    const res = await s.stream!({ url: "https://cmd.test/sse", headers: { "Last-Event-ID": "c0" } });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/event-stream");
    expect((seen?.headers as Record<string, string>)["Last-Event-ID"]).toBe("c0");
    let text = "";
    for (let c = await res.read(); c !== null; c = await res.read()) text += c;
    expect(text).toBe("id: c1\ndata: é😀\n\n");
    res.cancel();
    expect(signal?.aborted).toBe(true);
  });
  it("wraps WebSocket: subprotocols, text frames only, close codes a script may use", () => {
    const made: FakeWs[] = [];
    class FakeWs {
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((e: { code: number; reason: string }) => void) | null = null;
      sent: string[] = [];
      closed: Array<[number | undefined, string | undefined]> = [];
      constructor(readonly url: string, readonly protocols?: string | string[]) {
        made.push(this);
      }
      send(t: string): void {
        this.sent.push(t);
      }
      close(code?: number, reason?: string): void {
        this.closed.push([code, reason]);
      }
    }
    const s = createWebStreams({ WebSocketCtor: FakeWs as unknown as new (u: string, p?: string | string[]) => WebSocket });
    const sock = s.webSocket!("wss://cmd.test/ws", ["openplayer.cmd.v1"], { Authorization: "Bearer x" });
    const ws = made[0]!;
    expect(ws.protocols).toEqual(["openplayer.cmd.v1"]);
    const got: string[] = [];
    sock.onmessage = (t) => got.push(t);
    let opened = false;
    sock.onopen = () => {
      opened = true;
    };
    let closed: [number, string] | null = null;
    sock.onclose = (c, r) => {
      closed = [c, r];
    };
    ws.onopen?.();
    ws.onmessage?.({ data: "{\"type\":\"pong\"}" });
    ws.onmessage?.({ data: new ArrayBuffer(2) });
    sock.send("hello");
    sock.close(4000, "pong timeout");
    sock.close(1006, "x");
    ws.onclose?.({ code: 1006, reason: "gone" });
    expect(opened).toBe(true);
    expect(got).toEqual(["{\"type\":\"pong\"}"]);
    expect(ws.sent).toEqual(["hello"]);
    expect(ws.closed).toEqual([[4000, "pong timeout"], [1000, "x"]]);
    expect(closed).toEqual([1006, "gone"]);
  });
});

/** A small in-memory IndexedDB with the semantics SecureStorage needs (one store, get/put, transaction complete). */
function fakeIdb(): IDBFactory {
  const data = new Map<string, unknown>();
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction: () => {
      const tx: { oncomplete: (() => void) | null; onerror: (() => void) | null; onabort: (() => void) | null; error: null; objectStore: () => unknown } = {
        oncomplete: null, onerror: null, onabort: null, error: null, objectStore: () => store,
      };
      const store = {
        get: (k: string) => {
          const r: { result: unknown; onsuccess: (() => void) | null } = { result: undefined, onsuccess: null };
          setTimeout(() => {
            r.result = data.get(k);
            r.onsuccess?.();
            setTimeout(() => tx.oncomplete?.(), 0);
          }, 0);
          return r;
        },
        put: (v: unknown, k: string) => {
          data.set(k, v);
          return {};
        },
      };
      return tx;
    },
  };
  return {
    open: () => {
      const r: { result: unknown; onsuccess: (() => void) | null; onupgradeneeded: (() => void) | null; onerror: null; onblocked: null } = { result: db, onsuccess: null, onupgradeneeded: null, onerror: null, onblocked: null };
      setTimeout(() => r.onsuccess?.(), 0);
      return r;
    },
  } as unknown as IDBFactory;
}

describe("secure storage (§S16.5)", () => {
  it("encrypts values with a key kept in IndexedDB; a second instance reads them; plain values pass through", async () => {
    const idb = fakeIdb();
    const inner = new MemoryStorage();
    const a = new SecureStorage(inner, { idb, subtle: globalThis.crypto.subtle });
    await a.set("openplayer.commands.inbox", "secret message");
    const raw = (await inner.get("openplayer.commands.inbox"))!;
    expect(raw.startsWith("enc1:")).toBe(true);
    expect(raw).not.toContain("secret");
    expect(await a.get("openplayer.commands.inbox")).toBe("secret message");
    expect(await a.encrypted()).toBe(true);
    const b = new SecureStorage(inner, { idb, subtle: globalThis.crypto.subtle });
    expect(await b.get("openplayer.commands.inbox")).toBe("secret message");
    await inner.set("legacy", "plain");
    expect(await b.get("legacy")).toBe("plain");
    await inner.set("broken", "enc1:AAAA");
    expect(await b.get("broken")).toBeNull();
    await inner.set(SECURE_KEY_NAME, "x");
    expect(await b.keys("")).not.toContain(SECURE_KEY_NAME);
    await b.remove("openplayer.commands.inbox");
    expect(await a.get("openplayer.commands.inbox")).toBeNull();
  });
  it("falls back to plain storage without IndexedDB or SubtleCrypto", async () => {
    const inner = new MemoryStorage();
    const s = new SecureStorage(inner, { idb: null, subtle: null });
    await s.set("k", "v");
    expect(await inner.get("k")).toBe("v");
    expect(await s.get("k")).toBe("v");
    expect(await s.encrypted()).toBe(false);
  });
});
