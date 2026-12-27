import { describe, expect, it } from "vitest";
import { mergePatch, parseUtc, validateOverlay } from "../src/overlay/validate.js";
import { decodeCbor, encodeCbor } from "../src/util/cbor.js";
import { InbandOverlayMapper, OVERLAY_SCHEME, withCarriageStart } from "../src/overlay/inband.js";
import { base64, base64url, utf8Encode } from "../src/util/encoding.js";
import { bounceOffset, blinkVisible, colorCycleIndex, fadeFactor, marqueeOffset, paginate, scrollDurationMs, scrollOffset, slideInOffset, spriteFrame, spriteSourceRect } from "../src/overlay/motion.js";
import { inPercent, targetMismatch, type TargetFacts } from "../src/policy/target.js";
import { normaliseTarget } from "../src/overlay/validate.js";
import { isPrivilegedType, typePatternMatches, allowedTypeMatches, KeyStore, signedPayloadOf, keyAuthorises } from "../src/security/keyset.js";
import { inWindow, zonedDayMinutes } from "../src/overlay/scheduler.js";
import { VirtualClock } from "../src/clock/virtual-clock.js";
import { MemoryStorage } from "../src/platform/services.js";
import { MockHttp } from "../src/testing/mock-http.js";
import { nodeCrypto } from "./player-helpers.js";
import { sha256SyncHex } from "../src/util/sha256.js";
import { keysetJws, ROOT_TRUSTED, signDetached, testKeyset } from "./signing.js";

const CFG = { defaults: { font: { size: "3.2%" }, background: { padding: "0.4%" }, safeArea: "graphics" } };
const ok = (cmd: unknown, defaultScope: "content" | "global" = "content") => validateOverlay(cmd, { defaultScope, overlaysConfig: CFG });
const base = { id: "o1", kind: "osd", content: { text: "Hello" } };

describe("overlay validation (§S7.4)", () => {
  it("rule 1: id, kind and one content element are required; a covert fingerprint may use covertPoints", () => {
    expect(ok({ id: "o1", kind: "osd", content: {} })).toMatchObject({ ok: false, level: "schema", code: 6004 });
    expect(ok({ kind: "osd", content: { text: "x" } })).toMatchObject({ ok: false, level: "schema" });
    expect(ok({ id: "fp", kind: "fingerprint", visibility: "covert", content: { covertPoints: [{ x: 0.1, y: 0.2, bit: 1 }] } }).ok).toBe(true);
    expect(ok({ id: "o", kind: "osd", visibility: "covert", content: { text: "x" } }).ok).toBe(false);
    expect(ok({ ...base, extra: 1 })).toMatchObject({ ok: false, level: "schema" });
  });
  it("rules 2–4: forced values are set when absent and conflicting values are invalid", () => {
    const fp = ok({ id: "fp", kind: "fingerprint", content: { text: "ABCDEFGHIJ" } });
    expect(fp.ok && fp.overlay.behavior).toMatchObject({ layer: "fingerprint", dismissible: false, requireAck: false });
    expect(ok({ id: "fp", kind: "fingerprint", content: { text: "ABCDEFGHIJ" }, behavior: { dismissible: true } }).ok).toBe(false);
    expect(ok({ id: "f", kind: "forced-message", content: { text: "Pay" }, behavior: { requireAck: false } }).ok).toBe(false);
    const fm = ok({ id: "f", kind: "forced-message", content: { text: "Pay" } });
    expect(fm.ok && fm.overlay.behavior).toMatchObject({ requireAck: true, layer: "forced" });
    const em = ok({ id: "e", kind: "emergency", content: { text: "Flood" } });
    expect(em.ok && em.overlay.behavior).toMatchObject({ priority: 95, layer: "emergency", persistAcrossUi: true });
    expect(ok({ id: "e", kind: "emergency", content: { text: "Flood" }, behavior: { priority: 90 } }).ok).toBe(false);
    expect(ok({ ...base, behavior: { layer: "fingerprint" } }).ok).toBe(false);
  });
  it("rule 5: ticker needs scroll, marquee needs marquee/bounce and maxWidth", () => {
    expect(ok({ id: "t", kind: "ticker", content: { text: "x" } }).ok).toBe(false);
    expect(ok({ id: "t", kind: "ticker", content: { text: "x" }, motion: { type: "scroll" } }).ok).toBe(true);
    expect(ok({ id: "m", kind: "marquee", content: { text: "x" }, motion: { type: "marquee" } }).ok).toBe(false);
    expect(ok({ id: "m", kind: "marquee", content: { text: "x" }, motion: { type: "bounce" }, layout: { maxWidth: "40%" } }).ok).toBe(true);
  });
  it("rule 6: flash rates above maxFlashHz are clamped with 6007", () => {
    const v = ok({ ...base, style: { blink: { periodMs: 100 }, colorCycle: { palette: ["#FFFFFF", "#FF0000"], intervalMs: 200 } } });
    expect(v.ok && v.warnings.map((w) => w.code)).toEqual([6007, 6007]);
    expect(v.ok && v.overlay.style.blink).toEqual({ periodMs: 500, duty: 0.5 });
    expect(v.ok && v.overlay.style.colorCycle?.intervalMs).toBe(500);
    const v3 = validateOverlay({ ...base, style: { blink: { periodMs: 100 } } }, { defaultScope: "content", overlaysConfig: { seizureSafety: { maxFlashHz: 10 } } });
    expect(v3.ok && v3.overlay.style.blink?.periodMs).toBe(334);
  });
  it("rule 7 and further rules: 512 code points, jitter ≤ interval, mode needs its member", () => {
    expect(ok({ ...base, content: { text: "x".repeat(513) } }).ok).toBe(false);
    expect(ok({ ...base, content: { text: "😀".repeat(512) } }).ok).toBe(true);
    expect(ok({ ...base, timing: { repeat: { count: 2, intervalMs: 1000, jitterMs: 2000 } } })).toMatchObject({ ok: false, level: "rule", reason: "jitter-exceeds-interval" });
    expect(ok({ ...base, layout: { mode: "preset" } }).ok).toBe(false);
    expect(ok({ ...base, layout: { mode: "random-hop" } }).ok).toBe(false);
    expect(ok({ ...base, layout: { mode: "grid" } }).ok).toBe(false);
    expect(ok({ ...base, timing: { window: { from: "18:00", to: "23:00", tz: "Mars/Olympus" } } })).toMatchObject({ ok: false, level: "rule" });
  });
  it("defaults of §S7.4: scope by channel, fixed 50 %/50 %, avoid captions and controls, proof always for fingerprints", () => {
    const v = ok(base);
    expect(v.ok && v.overlay).toMatchObject({ scope: "content", layout: { mode: "fixed", position: { x: "50%", y: "50%" }, avoid: ["captions", "controls"], maxWidth: null }, behavior: { priority: 50, layer: "osd", persistAcrossContent: false } });
    const g = ok(base, "global");
    expect(g.ok && g.overlay.behavior.persistAcrossContent).toBe(true);
    const fp = ok({ id: "fp", kind: "fingerprint", content: { text: "ABCDEFGHIJ" }, compliance: { proof: false } });
    expect(fp.ok && fp.overlay.compliance.proof).toBe(true);
    expect(ok({ ...base, kind: "sprite", content: { sprite: { url: "https://x/s.png", frameWidth: 8, frameHeight: 8, frames: 4, columns: 2, fps: 10 } } }).ok && ok({ ...base, kind: "sprite", content: { sprite: { url: "https://x/s.png", frameWidth: 8, frameHeight: 8, frames: 4, columns: 2, fps: 10 } } })).toMatchObject({ overlay: { behavior: { layer: "sprite" } } });
  });
  it("parseUtc accepts 0–9 fractional digits; mergePatch is RFC 7396", () => {
    expect(parseUtc("2026-12-18T10:00:00Z")).toBe(Date.UTC(2026, 11, 18, 10));
    expect(parseUtc("2026-12-18T10:00:00.123456789Z")).toBe(Date.UTC(2026, 11, 18, 10) + 123);
    expect(Number.isNaN(parseUtc("2026-12-18 10:00"))).toBe(true);
    expect(mergePatch({ a: 1, b: { c: 2, d: 3 } }, { b: { c: null, e: 4 }, f: [1] })).toEqual({ a: 1, b: { d: 3, e: 4 }, f: [1] });
  });
});

describe("CBOR (RFC 8949) and in-band carriage (§S7.5)", () => {
  const overlay = { id: "ib", kind: "osd", content: { text: "Hi ü" }, timing: { durationMs: 3000 }, n: -5, f: 1.5, t: true, z: null };
  it("decodes what encodes, including indefinite lengths and half floats", () => {
    expect(decodeCbor(encodeCbor(overlay))).toEqual(overlay);
    expect(decodeCbor(Uint8Array.from([0x9f, 0x01, 0x02, 0xff]))).toEqual([1, 2]);
    expect(decodeCbor(Uint8Array.from([0xf9, 0x3c, 0x00]))).toBe(1);
    expect(decodeCbor(Uint8Array.from([0xc1, 0x1a, 0x51, 0x4b, 0x67, 0xb0]))).toBe(1363896240);
    expect(() => decodeCbor(Uint8Array.from([0xa1, 0x01, 0x02]))).toThrow(/map keys/);
    expect(() => decodeCbor(Uint8Array.from([0x01, 0x02]))).toThrow(/trailing/);
  });
  it("maps DASH emsg (json, cbor), HLS DATERANGE and ID3 TXXX/PRIV; de-duplicates by event id", () => {
    const m = new InbandOverlayMapper();
    const json = base64(utf8Encode(JSON.stringify(overlay)));
    const r1 = m.map({ source: "emsg", scheme: OVERLAY_SCHEME, value: "json", id: "102", startTime: 6.5, payload: json }, {});
    expect(r1).toMatchObject({ kind: "overlay", source: "inband-dash", carriageTime: 6.5, command: { id: "ib" } });
    expect(m.map({ source: "emsg", scheme: OVERLAY_SCHEME, value: "json", id: "102", startTime: 6.5, payload: json }, {})).toMatchObject({ kind: "duplicate" });
    expect(m.map({ source: "eventstream", scheme: OVERLAY_SCHEME, value: "cbor", id: "103", startTime: 2, payload: base64(encodeCbor(overlay)) }, {})).toMatchObject({ kind: "overlay", command: { content: { text: "Hi ü" } } });
    expect(m.map({ source: "daterange", scheme: "dev.openplayer.overlay", startTime: 2, payload: { ID: "101", CLASS: "dev.openplayer.overlay", "X-OP-PAYLOAD": base64url(utf8Encode(JSON.stringify(overlay))) } }, {})).toMatchObject({ kind: "overlay", source: "inband-hls" });
    expect(m.map({ source: "daterange", scheme: "dev.openplayer.overlay", startTime: 2, payload: [{ key: "ID", data: "105" }, { key: "X-OP-PAYLOAD", data: base64url(utf8Encode(JSON.stringify(overlay))) }] }, {})).toMatchObject({ kind: "overlay" });
    expect(m.map({ source: "id3", scheme: "TXXX", value: "dev.openplayer.overlay", startTime: 14.5, payload: JSON.stringify(overlay) }, {})).toMatchObject({ kind: "overlay", source: "inband-id3" });
    expect(m.map({ source: "id3", scheme: "PRIV", value: "dev.openplayer.overlay", startTime: 18.5, payload: base64(encodeCbor(overlay)) }, {})).toMatchObject({ kind: "overlay", source: "inband-id3" });
    expect(m.map({ source: "id3", scheme: "TXXX", value: "other", startTime: 1, payload: "{}" }, {})).toEqual({ kind: "none" });
    expect(m.map({ source: "daterange", scheme: "com.example.other", startTime: 1, payload: {} }, {})).toEqual({ kind: "none" });
    expect(m.map({ source: "emsg", scheme: OVERLAY_SCHEME, value: "xml", id: "9", startTime: 1, payload: json }, {})).toMatchObject({ kind: "invalid" });
    m.reset();
    expect(m.map({ source: "emsg", scheme: OVERLAY_SCHEME, value: "json", id: "102", startTime: 6.5, payload: json }, {})).toMatchObject({ kind: "overlay" });
  });
  it("now becomes pts:<carriage time>; explicit starts are kept", () => {
    expect(withCarriageStart({ id: "a" }, 6.5)).toEqual({ id: "a", timing: { start: "pts:6.5" } });
    expect(withCarriageStart({ id: "a", timing: { start: "now", durationMs: 1 } }, 2)).toEqual({ id: "a", timing: { start: "pts:2", durationMs: 1 } });
    expect(withCarriageStart({ id: "a", timing: { start: "utc:2026-12-18T10:00:00Z" } }, 2).timing).toEqual({ start: "utc:2026-12-18T10:00:00Z" });
  });
});

describe("motion (§S7.9) and rendering math (§S7.10)", () => {
  const p = { extent: 1000, textExtent: 200, speedPx: 100, gapPx: 100, loops: 2 };
  it("scroll: x(t) = extent − v·t; one pass is extent + text; gap between passes; loops end", () => {
    expect(scrollOffset(0, p)).toMatchObject({ offset: 1000, visible: true, pass: 0 });
    expect(scrollOffset(5000, p).offset).toBeCloseTo(500, 9);
    expect(scrollOffset(12500, p)).toMatchObject({ visible: false, done: false });
    expect(scrollOffset(13000, p)).toMatchObject({ offset: 1000, pass: 1, visible: true });
    expect(scrollOffset(26000, p)).toMatchObject({ done: true });
    expect(scrollDurationMs(p)).toBe(25000);
    expect(scrollDurationMs({ ...p, loops: 0 })).toBe(Infinity);
  });
  it("marquee is static when the text fits; bounce ping-pongs", () => {
    expect(marqueeOffset(1234, { ...p, textExtent: 400 })).toMatchObject({ offset: 300, scrolling: false });
    expect(marqueeOffset(0, { ...p, extent: 100 })).toMatchObject({ scrolling: true });
    const b = { extent: 300, textExtent: 100, speedPx: 100, gapPx: 0, loops: 0 };
    expect(bounceOffset(1000, b).offset).toBeCloseTo(100, 9);
    expect(bounceOffset(3000, b).offset).toBeCloseTo(100, 9);
  });
  it("fade, slide-in, blink, colour cycle, sprite frames, pagination", () => {
    expect(fadeFactor(125, 250, 0)).toBe(0.5);
    expect(fadeFactor(9900, 250, 10000)).toBeCloseTo(0.4, 9);
    expect(slideInOffset(0, 250, { x: 10, y: 400, w: 100, h: 50 }, { width: 1920, height: 1080 })).toEqual({ dx: -110, dy: 0 });
    expect(slideInOffset(250, 250, { x: 10, y: 400, w: 100, h: 50 }, { width: 1920, height: 1080 })).toEqual({ dx: -0, dy: 0 });
    expect([blinkVisible(0, 1000, 0.5), blinkVisible(499, 1000, 0.5), blinkVisible(500, 1000, 0.5)]).toEqual([true, true, false]);
    expect(colorCycleIndex(7000, 3000, 3)).toBe(2);
    expect(spriteFrame(2100, 12, 24, true)).toBe(1);
    expect(spriteFrame(3000, 12, 24, false)).toBe(23);
    expect(spriteSourceRect(13, 6, 128, 128)).toEqual({ x: 128, y: 256, w: 128, h: 128 });
    expect(paginate("aa bb cc dd".split(" "), (l) => l.length <= 5)).toEqual(["aa bb", "cc dd"]);
  });
});

describe("targeting (§S12.2) and windows (§S7.7 rule 5)", () => {
  const facts: TargetFacts = { deviceId: "dev-1", platform: "web", userId: "u1", userSalt: null, subscriberId: "s1", householdId: null, groups: ["lco:A"], country: "IN", region: "IN-KA", channelId: "ch-101", contentId: null };
  it("identity selectors are OR-ed, constraints AND-ed; an empty identity selection matches", () => {
    expect(targetMismatch(normaliseTarget({}), facts, "c1")).toBeNull();
    expect(targetMismatch(normaliseTarget({ devices: ["x"], groups: ["lco:A"] }), facts, "c1")).toBeNull();
    expect(targetMismatch(normaliseTarget({ devices: ["x"] }), facts, "c1")).toBe("identity");
    expect(targetMismatch(normaliseTarget({ all: true, channels: ["ch-102"] }), facts, "c1")).toBe("channel");
    expect(targetMismatch(normaliseTarget({ all: true, regions: ["IN-KA"] }), facts, "c1")).toBeNull();
    expect(targetMismatch(normaliseTarget({ all: true, platforms: ["tizen"] }), facts, "c1")).toBe("platform");
    expect(targetMismatch(normaliseTarget({ users: [sha256SyncHex("abc")] }), { ...facts, userId: "abc" }, "c1")).toBeNull();
    expect(targetMismatch(normaliseTarget({ users: [sha256SyncHex("pepper:abc")] }), { ...facts, userId: "abc", userSalt: "pepper" }, "c1")).toBeNull();
    expect(targetMismatch(normaliseTarget({ all: true, percent: 0 }), facts, "c1")).toBe("percent");
    expect(inPercent("dev-1", "c1", 100)).toBe(true);
  });
  it("windows skip outside [from, to) in the zone, crossing midnight from the opening day", () => {
    const at = (iso: string): number => Date.parse(iso);
    expect(zonedDayMinutes(at("2026-12-18T12:30:00Z"), "Asia/Kolkata")).toEqual({ day: 4, minutes: 18 * 60 });
    const w = { from: 18 * 60, to: 23 * 60 + 30, tz: "Asia/Kolkata", days: [0, 1, 2, 3, 4] };
    expect(inWindow(w, at("2026-12-18T12:30:00Z"), "UTC")).toBe(true);
    expect(inWindow(w, at("2026-12-18T12:29:00Z"), "UTC")).toBe(false);
    const night = { from: 22 * 60, to: 2 * 60, tz: null, days: [4] };
    expect(inWindow(night, at("2026-12-18T23:00:00Z"), "UTC")).toBe(true);
    expect(inWindow(night, at("2026-12-19T01:59:00Z"), "UTC")).toBe(true);
    expect(inWindow(night, at("2026-12-19T23:00:00Z"), "UTC")).toBe(false);
  });
});

describe("keys (§S16.2)", () => {
  it("type patterns, privileged types and allowedTypes", () => {
    expect(typePatternMatches("overlay.*", "overlay.show", false)).toBe(true);
    expect(typePatternMatches("overlay.*", "overlay", false)).toBe(false);
    expect(typePatternMatches("*", "message.mail", false)).toBe(true);
    expect(typePatternMatches("*", "player.stop", true)).toBe(false);
    expect(typePatternMatches("*.stop", "player.stop", true)).toBe(false);
    expect(typePatternMatches("player.*", "player.stop", true)).toBe(true);
    expect(typePatternMatches("player.tune", "player.stop", true)).toBe(false);
    expect(typePatternMatches("a.*.c", "a.b.c", false)).toBe(true);
    expect(isPrivilegedType("emergency.alert", { tuneTo: { url: "x" } })).toBe(true);
    expect(isPrivilegedType("emergency.alert", {})).toBe(false);
    expect(allowedTypeMatches(["overlay.*", "ping"], "ping")).toBe(true);
    expect(allowedTypeMatches(["overlay.*"], "message.mail")).toBe(false);
  });
  it("verifies the keyset with a root key, then detached signatures with their claims", async () => {
    const clock = new VirtualClock(Date.UTC(2026, 11, 18, 10));
    const http = new MockHttp();
    http.setClock(clock);
    http.addRoutes(MockHttp.parseRoutes([{ match: { url: "https://keys.test/keyset.jws" }, respond: { status: 200, body: keysetJws(testKeyset()) } }]));
    const ks = new KeyStore({ http, storage: new MemoryStorage(), crypto: nodeCrypto, clock, security: () => ({ trustedKeys: [ROOT_TRUSTED], keysetUrl: "https://keys.test/keyset.jws" }), log: () => undefined });
    await ks.load();
    const env = { id: "c1", type: "ping" };
    const sig = signDetached(env, "test-cmd-2026");
    const r = await ks.verify(sig, signedPayloadOf(env));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(keyAuthorises(r.key, "command", { tenant: "conformance", issuer: "sms.test", type: "ping" })).toBe(true);
      expect(keyAuthorises(r.key, "command", { tenant: "other", issuer: "sms.test", type: "ping" })).toBe(false);
      expect(keyAuthorises(r.key, "overlay", { tenant: "conformance" })).toBe(false);
    }
    expect(await ks.verify(sig, signedPayloadOf({ ...env, id: "c2" }))).toMatchObject({ ok: false, reason: "signature-invalid" });
    expect(await ks.verify(null, signedPayloadOf(env))).toMatchObject({ ok: false, reason: "signature-missing" });
    expect(await ks.verify(signDetached(env, "test-cfg-2026"), signedPayloadOf(env))).toMatchObject({ ok: false, reason: "key-unknown" });
  });
});
