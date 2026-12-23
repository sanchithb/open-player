import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { expandRequest, expandTemplate, identifierViolations, MacroError, parseTemplate, type MacroRuntime, type MacroValues } from "../src/config/macros.js";
import { sha256 } from "./helpers.js";

const rt: MacroRuntime = {
  sha256,
  randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  wallNow: () => Date.UTC(2026, 11, 18, 10, 0, 0, 0),
};
const values: MacroValues = {
  device: { id: "dev-1", platform: "web", model: "Node Stub", screenWidth: 1920 },
  app: { id: "com.example.tv", version: "4.2.0" },
  user: { id: "user-42", groups: ["plan:premium", "region:IN-KA"] },
  host: { campaign: "a b/c&d", empty: "", flag: true },
  content: { id: "bbb", durationSec: 596.48 },
};
const url = (t: string) => expandTemplate(t, { kind: "url", values }, rt);
const text = (t: string) => expandTemplate(t, { kind: "text", values }, rt);

describe("macro grammar (§S4.5)", () => {
  it("parses filters left to right and the first non-filter segment as the fallback", () => {
    expect(parseTemplate("${user.id|lower|sha256|anon|ymous}")).toEqual([
      { kind: "macro", raw: "${user.id|lower|sha256|anon|ymous}", name: "user.id", filters: ["lower", "sha256"], fallback: "anon|ymous", valid: true },
    ]);
    expect(parseTemplate("$${x} ${host.ifa|}")).toEqual([
      { kind: "text", text: "${x} " },
      { kind: "macro", raw: "${host.ifa|}", name: "host.ifa", filters: [], fallback: "", valid: true },
    ]);
  });
  it("encodes in URLs, inserts verbatim elsewhere", async () => {
    expect(await url("https://x/${host.campaign}")).toBe("https://x/a%20b%2Fc%26d");
    expect(await text("${host.campaign}")).toBe("a b/c&d");
    expect(await url("https://x/${host.campaign|raw}")).toBe("https://x/a b/c&d");
    expect(await url("https://x/${host.campaign|urlencode}")).toBe("https://x/a%20b%2Fc%26d");
    expect(await text("${host.campaign|urlencode}")).toBe("a%20b%2Fc%26d");
  });
  it("applies filters before URL encoding", async () => {
    expect(await url("https://x/${device.model|upper}")).toBe("https://x/NODE%20STUB");
    expect(await text("${device.model|base64url}")).toBe("Tm9kZSBTdHVi");
    expect(await text("${app.id|sha256}")).toBe(createHash("sha256").update("com.example.tv").digest("hex"));
    expect(await text("${app.id|sha256|upper}")).toBe(createHash("sha256").update("com.example.tv").digest("hex").toUpperCase());
  });
  it("formats numbers, booleans and groups", async () => {
    expect(await text("${device.screenWidth}/${content.durationSec}/${host.flag}/${user.groups}")).toBe("1920/596.48/true/plan:premium,region:IN-KA");
  });
  it("uses the fallback verbatim when missing or empty", async () => {
    expect(await url("https://x/${user.profileId|sha256|anonymous}")).toBe("https://x/anonymous");
    expect(await url("https://x/?e=${host.empty|n a}")).toBe("https://x/?e=n a");
    expect(await text("[${host.missing|}]")).toBe("[]");
    expect(await text("[${host.empty}]")).toBe("[]");
  });
  it("raises 7004 for unresolved, invalid and context-restricted macros", async () => {
    await expect(text("${host.missing}")).rejects.toMatchObject({ code: 7004, reason: "unresolved" });
    await expect(text("${nope}")).rejects.toMatchObject({ code: 7004, reason: "invalid-macro" });
    await expect(text("abc${host.x")).rejects.toMatchObject({ code: 7004, reason: "invalid-macro" });
    await expect(text("${subscriber.id}")).rejects.toMatchObject({ code: 7004, reason: "namespace-not-allowed" });
    await expect(text("${challenge.base64}")).rejects.toMatchObject({ code: 7004, reason: "namespace-not-allowed" });
  });
  it("forbids identifier macros anywhere in a URL unless hashed", async () => {
    await expect(url("https://x/${user.id}")).rejects.toMatchObject({ code: 7004, reason: "identifier-in-url" });
    await expect(url("https://x/?u=${device.id|raw}")).rejects.toBeInstanceOf(MacroError);
    await expect(url("https://x/#${session.id|anon}")).rejects.toMatchObject({ reason: "identifier-in-url" });
    expect(await url("https://x/${user.id|sha256}")).toMatch(/^https:\/\/x\/[0-9a-f]{64}$/);
    expect(await text("${user.id}")).toBe("user-42");
    expect(identifierViolations("https://x/${device.id}/${device.idShort}")).toEqual(["${device.id}"]);
  });
  it("time and generator namespaces", async () => {
    expect(await text("${time.now}|${time.epochMs}|${time.date}")).toBe("2026-12-18T10:00:00.000Z|1797588000000|2026-12-18");
    expect(await text("${random}")).toBe(String(0x01020304));
    expect(await text("${nonce}")).toBe("AQIDBAUGBwgJCgsMDQ4PEA");
    expect(await text("${uuid}")).toBe("01020304-0506-4708-890a-0b0c0d0e0f10");
  });
});

describe("request expansion (§S4.5)", () => {
  it("calls each provider once with the URL expanded except tokens", async () => {
    const calls: unknown[] = [];
    const r = await expandRequest(
      { url: "https://cdn.example.com/${content.id}/m.mpd?t=${token:cdn}", headers: { Authorization: "Bearer ${token:cdn}", "X-C": "${host.campaign}" } },
      { purpose: "manifest", values, contentId: "bbb", tokenProviders: { cdn: async (ctx) => (calls.push(ctx), "tok en") } },
      rt,
    );
    expect(calls).toEqual([{ purpose: "manifest", url: "https://cdn.example.com/bbb/m.mpd?t=${token:cdn}", contentId: "bbb" }]);
    expect(r.url).toBe("https://cdn.example.com/bbb/m.mpd?t=tok%20en");
    expect(r.headers).toEqual({ Authorization: "Bearer tok en", "X-C": "a b/c&d" });
  });
  it("raises 7009 when a provider rejects, 7004 when a provider is missing", async () => {
    await expect(expandRequest({ url: "https://x/?t=${token:a}" }, { purpose: "p", values, tokenProviders: { a: async () => Promise.reject(new Error("denied")) } }, rt)).rejects.toMatchObject({ code: 7009 });
    await expect(expandRequest({ url: "https://x/?t=${token:a}" }, { purpose: "p", values }, rt)).rejects.toMatchObject({ code: 7004, reason: "unresolved" });
  });
  it("checks identifiers before calling any provider", async () => {
    let called = false;
    await expect(
      expandRequest({ url: "https://x/${user.id}?t=${token:a}" }, { purpose: "p", values, tokenProviders: { a: async () => ((called = true), "t") } }, rt),
    ).rejects.toMatchObject({ reason: "identifier-in-url" });
    expect(called).toBe(false);
  });
});
