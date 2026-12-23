import { describe, expect, it } from "vitest";
import { base32, base64, base64Decode, base64url, codePointLength, encodeUriComponentStrict, toHex, utf8Encode } from "../src/util/encoding.js";
import { canonicalize, deepEqual, getAtPointer, parsePointer, pointerCovers, setAtPointer } from "../src/util/json.js";
import { bucketOf, bucketWord, deviceIdShort, inBucket, sha256Hex } from "../src/util/stable-bucket.js";
import { compareVersions, versionMatches } from "../src/util/version.js";
import { keyChain, resolvePerPlatform } from "../src/platform/key-chain.js";
import { createHash } from "node:crypto";
import { sha256, sha256Async } from "./helpers.js";

describe("encodings", () => {
  it("UTF-8 matches Node's encoder, including astral and lone surrogates", () => {
    for (const s of ["", "abc", "é", "गोल", "😀", "a\uD800b", "\uDC00"]) {
      expect(Array.from(utf8Encode(s))).toEqual(Array.from(Buffer.from(s, "utf8")));
    }
  });
  it("counts code points", () => {
    expect(codePointLength("ABC")).toBe(3);
    expect(codePointLength("😀x")).toBe(2);
  });
  it("RFC 4648 test vectors: base64, base64url, base32", () => {
    const v: Array<[string, string, string]> = [
      ["", "", ""], ["f", "Zg==", "MY"], ["fo", "Zm8=", "MZXQ"], ["foo", "Zm9v", "MZXW6"],
      ["foob", "Zm9vYg==", "MZXW6YQ"], ["fooba", "Zm9vYmE=", "MZXW6YTB"], ["foobar", "Zm9vYmFy", "MZXW6YTBOI"],
    ];
    for (const [plain, b64, b32] of v) {
      expect(base64(utf8Encode(plain))).toBe(b64);
      expect(base64url(utf8Encode(plain))).toBe(b64.replace(/=+$/, ""));
      expect(base32(utf8Encode(plain))).toBe(b32);
      expect(Array.from(base64Decode(b64))).toEqual(Array.from(utf8Encode(plain)));
    }
    expect(base64url(Uint8Array.from([0xfb, 0xff]))).toBe("-_8");
  });
  it("percent-encodes as a URI component keeping only RFC 3986 unreserved characters", () => {
    expect(encodeUriComponentStrict("A-z_0.9~")).toBe("A-z_0.9~");
    expect(encodeUriComponentStrict("a b/c&d=e")).toBe("a%20b%2Fc%26d%3De");
    expect(encodeUriComponentStrict("!'()*")).toBe("%21%27%28%29%2A");
    expect(encodeUriComponentStrict("é")).toBe("%C3%A9");
  });
});

describe("JSON helpers", () => {
  it("JSON Pointer get/set with escaping", () => {
    const doc: Record<string, unknown> = { a: { "b/c": [1, { "d~e": 2 }] } };
    expect(parsePointer("/a/b~1c/1/d~0e")).toEqual(["a", "b/c", "1", "d~e"]);
    expect(getAtPointer(doc, "/a/b~1c/1/d~0e")).toBe(2);
    expect(getAtPointer(doc, "/a/x")).toBeUndefined();
    setAtPointer(doc, "/x/y", 3);
    expect(doc.x).toEqual({ y: 3 });
    expect(pointerCovers("/a", "/a/b")).toBe(true);
    expect(pointerCovers("/a", "/ab")).toBe(false);
  });
  it("RFC 8785 canonical form sorts members by UTF-16 code units", () => {
    expect(canonicalize({ b: 1, a: [true, null, "x"], "\u20ac": 1, "\r": 2 })).toBe('{"\\r":2,"a":[true,null,"x"],"b":1,"€":1}');
    expect(canonicalize({ n: 1e21, m: 0.1, k: -0 })).toBe('{"k":0,"m":0.1,"n":1e+21}');
  });
  it("deep equality ignores member order", () => {
    expect(deepEqual({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
  });
});

describe("stable buckets (§S1)", () => {
  it("reads the first four digest bytes big-endian", () => {
    expect(bucketWord(Uint8Array.from([0x12, 0x34, 0x56, 0x78, 0xff]))).toBe(0x12345678);
    expect(bucketWord(Uint8Array.from([0xff, 0xff, 0xff, 0xff]))).toBe(4294967295);
  });
  it("hand-checked bucket: sha256('abc') starts ba7816bf → 3128432319 mod 100 = 19", async () => {
    expect(await sha256Hex(sha256, "abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(0xba7816bf).toBe(3128432319);
    expect(await bucketOf(sha256, "abc")).toBe(19);
    expect(await inBucket(sha256Async, "abc", 20)).toBe(true);
    expect(await inBucket(sha256Async, "abc", 19)).toBe(false);
    expect(await inBucket(sha256, "abc", 0)).toBe(false);
    expect(await inBucket(sha256, "abc", 100)).toBe(true);
  });
  it("device.idShort is the first 12 base32 characters of sha256(id)", async () => {
    const id = "conformance-device-0001";
    const expected = base32(new Uint8Array(createHash("sha256").update(id).digest())).slice(0, 12);
    expect(await deviceIdShort(sha256, id)).toBe(expected);
    expect(expected).toMatch(/^[A-Z2-7]{12}$/);
  });
});

describe("version comparison (§S4.4)", () => {
  it("compares numeric components with missing components as 0", () => {
    expect(compareVersions("5", "5.0.0")).toBe(0);
    expect(compareVersions("4.10", "4.9")).toBe(1);
    expect(compareVersions("4.0.0-beta.1", "4.0.0")).toBe(0);
    expect(compareVersions("6.0.1-beta", "6.0.1")).toBe(0);
    expect(compareVersions("v6", "6")).toBeNaN();
    expect(versionMatches("v6", { gte: "1" })).toBe(false);
    expect(compareVersions("1.2.3", "1.2.4")).toBe(-1);
  });
  it("ANDs the operators of one condition", () => {
    expect(versionMatches("4.5", { gte: "4.0", lt: "5.0" })).toBe(true);
    expect(versionMatches("5.0", { gte: "4.0", lt: "5.0" })).toBe(false);
    expect(versionMatches("4.0.0", { eq: "4" })).toBe(true);
    expect(versionMatches("4.0.0", {})).toBe(false);
  });
});

describe("key chains (§S1 per-platform maps)", () => {
  it("reproduces the four §S1 examples", () => {
    expect(keyChain({ deviceClass: "mid", browser: "edge", platform: "web", family: "web", formFactor: "desktop" })).toEqual(["mid", "web-edge", "edge", "web", "desktop", "default"]);
    expect(keyChain({ deviceClass: "low", platform: "tizen", family: "web", formFactor: "tv" })).toEqual(["low", "tizen", "web", "tv", "default"]);
    expect(keyChain({ deviceClass: "low", platform: "fireos", family: "android", formFactor: "tv" })).toEqual(["low", "fireos", "android", "tv", "default"]);
    expect(keyChain({ deviceClass: "low", platform: "rdk", family: "native", formFactor: "tv" })).toEqual(["low", "rdk", "native", "tv", "default"]);
  });
  it("resolves maps by the first key present", () => {
    const chain = keyChain({ deviceClass: "low", platform: "tizen", family: "web", formFactor: "tv" });
    expect(resolvePerPlatform({ default: 200, tv: 90, low: 60 }, chain)).toBe(60);
    expect(resolvePerPlatform({ default: ["widevine"], tizen: ["playready"] }, chain)).toEqual(["playready"]);
    expect(resolvePerPlatform(150, chain)).toBe(150);
    expect(resolvePerPlatform({ ios: 1 }, chain)).toBeUndefined();
  });
});
