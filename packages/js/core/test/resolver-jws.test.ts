import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { jwsSigningInput, verifyDetachedJws } from "../src/config/jws.js";
import { redactText } from "../src/player/logger.js";
import { detectFormat, engineChoice, formatFromMime, formatFromUrl } from "../src/player/source-resolver.js";
import { chooseAudio, chooseText, languageMatches, normaliseLanguage } from "../src/player/tracks.js";
import { setQueryParam } from "../src/player/player.js";
import { base64url, utf8Encode } from "../src/util/encoding.js";
import { sha256SyncHex } from "../src/util/sha256.js";
import { uuidv7 } from "../src/util/uuid.js";
import { nodeCrypto } from "./player-helpers.js";

describe("format detection (§S2.1 Source.type auto)", () => {
  it("reads scheme, extension and Content-Type in that order", async () => {
    expect(formatFromUrl("https://a/b/manifest.mpd?x=1#f")).toEqual({ format: "dash", mimeType: "application/dash+xml" });
    expect(formatFromUrl("https://a/live/index.M3U8")).toMatchObject({ format: "hls" });
    expect(formatFromUrl("https://a/v/movie.ism/Manifest")).toMatchObject({ format: "mss" });
    expect(formatFromUrl("udp://239.1.1.1:1234")).toMatchObject({ format: "mpegts-udp" });
    expect(formatFromUrl("rtsps://cam/stream")).toMatchObject({ format: "rtsp" });
    expect(formatFromUrl("https://a/clip.webm")).toEqual({ format: "progressive", mimeType: "video/webm" });
    expect(formatFromUrl("https://a/play?id=7")).toBeNull();
    expect(formatFromMime("application/vnd.apple.mpegurl; charset=utf-8")).toBe("hls");
    expect(await detectFormat({ url: "https://a/play?id=7" }, { probeContentType: async () => "application/dash+xml" })).toEqual({ format: "dash", mimeType: "application/dash+xml", via: "content-type" });
    expect(await detectFormat({ url: "https://a/play?id=7" })).toEqual({ format: "progressive", via: "default" });
    expect(await detectFormat({ url: "https://a/x.m3u8", type: "dash" })).toMatchObject({ format: "dash", via: "declared" });
  });

  it("engine choice: Source.engine wins, else playback.engine by key chain", () => {
    const chain = ["mid", "web-edge", "edge", "web", "desktop", "default"];
    expect(engineChoice({ engine: "native" }, { engine: { default: "auto" } }, chain)).toEqual(["native"]);
    expect(engineChoice({}, { engine: { default: "auto", edge: ["shaka", "native"] } }, chain)).toEqual(["shaka", "native"]);
    expect(engineChoice({}, {}, chain)).toEqual(["auto"]);
  });
});

describe("language preferences", () => {
  it("matches BCP-47 prefixes and ISO 639-2 codes", () => {
    expect(normaliseLanguage("EN_gb")).toBe("en-gb");
    expect(languageMatches("en", "en-GB")).toBe(true);
    expect(languageMatches("en", "eng")).toBe(true);
    expect(languageMatches("en-GB", "en")).toBe(false);
    expect(languageMatches("en", "enx")).toBe(false);
    expect(chooseAudio([{ id: "a", language: "fr" }, { id: "b", language: "de", default: true }], ["es"])?.id).toBe("b");
    expect(chooseText([{ id: "t", language: "en", forced: true }], "forced-only", [], "en-US", null)?.id).toBe("t");
    expect(chooseText([{ id: "t", language: "en" }], "on", [], null, "en-IN")?.id).toBe("t");
  });
});

describe("utilities", () => {
  it("sha256Sync equals node:crypto", () => {
    for (const s of ["", "abc", "x".repeat(1000), "naïve ✓"]) expect(sha256SyncHex(s)).toBe(createHash("sha256").update(s, "utf8").digest("hex"));
  });
  it("uuidv7 has version 7, variant 10 and the time prefix", () => {
    const u = uuidv7(Date.UTC(2026, 11, 18, 10), nodeCrypto.randomBytes);
    expect(u).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(u.slice(0, 8)).toBe((Date.UTC(2026, 11, 18, 10)).toString(16).padStart(12, "0").slice(0, 8));
  });
  it("redacts query parameters by name and sets query parameters", () => {
    expect(redactText("u=https://x/y?token=a&b=2 cookie=c", ["token", "cookie"])).toBe("u=https://x/y?token=[redacted]&b=2 cookie=[redacted]");
    expect(setQueryParam("https://a/b?x=1&hdnts=old#f", "hdnts", "n e w")).toBe("https://a/b?x=1&hdnts=n%20e%20w#f");
  });
});

function signDetached(payload: Uint8Array, alg: "EdDSA" | "ES256", kid: string): { jws: string; jwk: Record<string, string> } {
  const header = base64url(utf8Encode(JSON.stringify({ alg, kid, b64: false, crit: ["b64"] })));
  const input = jwsSigningInput(header, payload, false);
  if (alg === "EdDSA") {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const sig = sign(null, input, privateKey);
    return { jws: `${header}..${base64url(new Uint8Array(sig))}`, jwk: publicKey.export({ format: "jwk" }) as Record<string, string> };
  }
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const sig = sign("sha256", input, { key: privateKey, dsaEncoding: "ieee-p1363" });
  return { jws: `${header}..${base64url(new Uint8Array(sig))}`, jwk: publicKey.export({ format: "jwk" }) as Record<string, string> };
}

describe("remote configuration signatures (§S4.3)", () => {
  const payload = utf8Encode('{"logging":{"level":"info"}}');
  it("verifies EdDSA and ES256 detached JWS and rejects tampering, unknown and revoked kids", async () => {
    for (const alg of ["EdDSA", "ES256"] as const) {
      const { jws, jwk } = signDetached(payload, alg, "root-2026");
      const keys = [{ id: "root-2026", kid: "root-2026", alg, ...jwk }];
      expect(await verifyDetachedJws(jws, payload, keys, [], nodeCrypto)).toEqual({ ok: true, kid: "root-2026" });
      expect((await verifyDetachedJws(jws, utf8Encode('{"logging":{"level":"warn"}}'), keys, [], nodeCrypto)).reason).toBe("bad-signature");
      expect((await verifyDetachedJws(jws, payload, [], [], nodeCrypto)).reason).toBe("unknown-kid");
      expect((await verifyDetachedJws(jws, payload, keys, ["root-2026"], nodeCrypto)).reason).toBe("revoked-kid");
    }
  });

  it("applies a signed remote document (locks do not bind a signed layer) and rejects an unsigned one when required", async () => {
    const doc = '{"security":{"lockedKeys":["/logging/level"]},"logging":{"level":"info"}}';
    const { jws, jwk } = signDetached(utf8Encode(doc), "EdDSA", "k1");
    const config = { remote: { url: "https://cfg.example.com/p.json" }, security: { trustedKeys: [{ id: "k1", kid: "k1", alg: "EdDSA", ...jwk }] } };
    const r = await (async () => {
      const { makeServices } = await import("./player-helpers.js");
      const { createPlayer } = await import("../src/player/player.js");
      const s = makeServices();
      s.http.addRoutes([{ match: { url: "https://cfg.example.com/p.json" }, respond: { body: doc, headers: { "X-OpenPlayer-Signature": jws, ETag: '"v1"' } } }]);
      const p = await createPlayer({ config: { version: 1, ...config } }, s.services, [], { hooks: { deviceId: "d" } });
      return { p, s };
    })();
    expect((r.p.config.get().logging as Record<string, unknown>).level).toBe("info");
    expect(await r.s.services.storage.keys("openplayer.config.remote:")).toHaveLength(1);
    const { makeServices } = await import("./player-helpers.js");
    const { createPlayer } = await import("../src/player/player.js");
    const s2 = makeServices();
    const warnings: number[] = [];
    s2.http.addRoutes([{ match: { url: "https://cfg.example.com/p.json" }, respond: { body: doc } }]);
    const p2 = await createPlayer({ config: { version: 1, ...config } }, s2.services, [], { hooks: { deviceId: "d", onEvent: (t, d) => t === "warning" && warnings.push(d.code as number) } });
    expect((p2.config.get().logging as Record<string, unknown> | undefined)?.level).not.toBe("info");
    expect(warnings).toEqual([7002]);
    expect(s2.http.captured.map((c) => c.url)).toEqual(["https://cfg.example.com/p.json", "https://cfg.example.com/p.json.jws"]);
  });
});
