import { describe, expect, it } from "vitest";
import type { DrmBridge, KeySystemSelection } from "@openplayer/core";
import { EmeSession, clearReusedMediaKeys, legacyFairPlayInitData, signalsOf, skdUri } from "../src/eme.js";

const PSSH = Uint8Array.from(atob("AAAANHBzc2gBAAAAEHfv7MCyTQKs4zweUuL7SwAAAAFvcGVucGxheWVyLWtpZDAxAAAAAA=="), (c) => c.charCodeAt(0));
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

class FakeSession extends EventTarget {
  sessionId = "sess-1";
  generated: Array<[string, Uint8Array]> = [];
  updates: Uint8Array[] = [];
  closed = false;
  keyStatuses = new Map<ArrayBuffer, string>();
  async generateRequest(type: string, init: Uint8Array): Promise<void> {
    this.generated.push([type, init]);
  }
  async update(d: Uint8Array): Promise<void> {
    this.updates.push(d);
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  message(type: string, bytes: number[]): void {
    this.dispatchEvent(Object.assign(new Event("message"), { messageType: type, message: new Uint8Array(bytes).buffer }));
  }
}

class FakeKeys {
  sessions: FakeSession[] = [];
  cert: Uint8Array | null = null;
  createSession(): FakeSession {
    const s = new FakeSession();
    s.sessionId = `sess-${this.sessions.length + 1}`;
    this.sessions.push(s);
    return s;
  }
  async setServerCertificate(c: Uint8Array): Promise<boolean> {
    this.cert = c;
    return true;
  }
}

class FakeVideo extends EventTarget {
  mediaKeys: FakeKeys | null = null;
  async setMediaKeys(k: FakeKeys | null): Promise<void> {
    this.mediaKeys = k;
  }
  encrypted(type: string, data: Uint8Array): void {
    this.dispatchEvent(Object.assign(new Event("encrypted"), { initDataType: type, initData: data.buffer }));
  }
}

function setup(over: Partial<DrmBridge> = {}, drm: Record<string, unknown> = {}) {
  clearReusedMediaKeys();
  const keys = new FakeKeys();
  const out: string[] = [];
  const exchanged: unknown[] = [];
  const timers: Array<() => void> = [];
  const bridge: DrmBridge = {
    selectKeySystem: async (sigs) => (out.push(`select:${sigs.map((s) => s.systemId ?? s.keyFormat ?? s.keySystem).join(",")}`), { keySystem: "clearkey", cdmId: "org.w3.clearkey", access: { createMediaKeys: async () => keys } } as KeySystemSelection),
    getServerCertificate: async () => null,
    exchange: async (m) => (exchanged.push(m), new Uint8Array([7])),
    onKeyStatuses: () => undefined,
    ...over,
  };
  const eme = new EmeSession({
    bridge: () => bridge,
    drm: () => drm,
    media: () => ({ videoTypes: ['video/mp4; codecs="avc1.42E01E"'], audioTypes: [] }),
    keyStatus: (kid, status) => out.push(`status:${kid}:${status}`),
    fail: (code, message) => out.push(`fail:${code}:${message}`),
    log: () => undefined,
    setTimer: (fn) => (timers.push(fn), timers.length),
    clearTimer: () => undefined,
  });
  const video = new FakeVideo();
  eme.attach(video as unknown as HTMLMediaElement);
  eme.begin();
  return { eme, video, keys, out, exchanged, timers };
}

describe("native EME (WEB-2)", () => {
  it("signals of encrypted events: pssh system IDs and KIDs, keyids, FairPlay skd", () => {
    expect(signalsOf("cenc", PSSH)).toEqual([{ systemId: "1077efec-c0b2-4d02-ace3-3c1e52e2fb4b", initDataType: "cenc", initData: PSSH, kids: ["6f70656e706c617965722d6b69643031"], scheme: "cenc" }]);
    const keyids = new TextEncoder().encode('{"kids":["b3BlbnBsYXllci1raWQwMQ"]}');
    expect(signalsOf("keyids", keyids)[0]).toMatchObject({ keySystem: "clearkey", kids: ["6f70656e706c617965722d6b69643031"] });
    const skd = new Uint8Array([...new TextEncoder().encode("skd://asset-7")].flatMap((b) => [b, 0]));
    expect(skdUri(skd)).toBe("skd://asset-7");
    expect(signalsOf("skd", skd)[0]).toMatchObject({ keyFormat: "com.apple.streamingkeydelivery", licenseUrl: "skd://asset-7" });
  });

  it("legacy FairPlay init data concatenates init data, content ID (UTF-16) and certificate with 32-bit LE lengths", () => {
    const d = legacyFairPlayInitData(new Uint8Array([1, 2]), "ab", new Uint8Array([9]));
    expect([...d]).toEqual([2, 0, 0, 0, 1, 2, 4, 0, 0, 0, 97, 0, 98, 0, 1, 0, 0, 0, 9]);
  });

  it("encrypted → selection → MediaKeys → session → message → exchange → update; key statuses; release on end", async () => {
    const { eme, video, keys, out, exchanged } = setup();
    video.encrypted("cenc", PSSH);
    await tick();
    expect(out).toEqual(["select:1077efec-c0b2-4d02-ace3-3c1e52e2fb4b"]);
    expect(video.mediaKeys).toBe(keys);
    const s = keys.sessions[0]!;
    expect(s.generated[0]![0]).toBe("cenc");
    s.message("license-request", [1, 2, 3]);
    await tick();
    expect(exchanged[0]).toMatchObject({ kind: "license", keySystem: "clearkey", sessionId: "sess-1", kids: ["6f70656e706c617965722d6b69643031"] });
    expect([...s.updates[0]!]).toEqual([7]);
    s.message("license-renewal", [4]);
    await tick();
    expect((exchanged[1] as { kind: string }).kind).toBe("renewal");
    const kid = new Uint8Array([0xab, 0xcd]).buffer;
    s.keyStatuses.set(kid, "usable");
    s.dispatchEvent(new Event("keystatuseschange"));
    expect(out).toContain("status:abcd:usable");
    video.encrypted("cenc", PSSH);
    await tick();
    expect(keys.sessions).toHaveLength(1);
    await eme.end();
    expect(s.closed).toBe(true);
  });

  it("key rotation: a session for new init data; the older one closes after rotationGraceSec", async () => {
    const { video, keys, timers } = setup({}, { rotationGraceSec: 30 });
    video.encrypted("cenc", PSSH);
    await tick();
    video.encrypted("keyids", new TextEncoder().encode('{"kids":["AAAAAAAAAAAAAAAAAAAAAA"]}'));
    await tick();
    expect(keys.sessions).toHaveLength(2);
    expect(timers).toHaveLength(1);
    timers[0]!();
    await tick();
    expect(keys.sessions[0]!.closed).toBe(true);
    expect(keys.sessions[1]!.closed).toBe(false);
  });

  it("errors keep the bridge's code; a rejected update is 4005", async () => {
    const failing = setup({ exchange: async () => Promise.reject(Object.assign(new Error("license server answered 403"), { code: 4004, httpStatus: 403 })) });
    failing.video.encrypted("cenc", PSSH);
    await tick();
    failing.keys.sessions[0]!.message("license-request", [1]);
    await tick();
    expect(failing.out).toContain("fail:4004:license server answered 403");
    const sel = setup({ selectKeySystem: async () => Promise.reject(Object.assign(new Error("no supported key system"), { code: 4001 })) });
    sel.video.encrypted("cenc", PSSH);
    await tick();
    expect(sel.out).toEqual(["fail:4001:no supported key system"]);
    const upd = setup();
    upd.video.encrypted("cenc", PSSH);
    await tick();
    const s = upd.keys.sessions[0]!;
    s.update = async () => Promise.reject(new Error("bad license"));
    s.message("license-request", [1]);
    await tick();
    await tick();
    expect(upd.out.some((x) => x.startsWith("fail:4005:"))).toBe(true);
  });
});
