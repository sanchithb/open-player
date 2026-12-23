import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ErrorCatalogue, errorFactory, OpenPlayerError, supportSuffixFromDigest } from "../src/errors/error.js";
import { PlatformErrorMapper } from "../src/errors/mapping.js";
import { sha256 } from "./helpers.js";
import { utf8Encode } from "../src/util/encoding.js";

const root = new URL("../../../../schemas/errors/", import.meta.url);
const load = (f: string): unknown => (existsSync(new URL(f, root)) ? JSON.parse(readFileSync(new URL(f, root), "utf8")) : null);
const catalogueDoc = load("catalogue.json");
const mappingsDoc = load("platform-mappings.json");

describe("error objects (§S13.1)", () => {
  it("builds the closed JSON form with a support code", () => {
    const sid = "0193d6a0-0000-7000-8000-000000000001";
    const suffix = supportSuffixFromDigest(sha256(utf8Encode(sid.toLowerCase())) as Uint8Array);
    const make = errorFactory(new ErrorCatalogue(), () => ({ ts: "2026-12-18T10:00:00.000Z", sessionId: sid, supportSuffix: suffix, position: 12.5 }));
    const e = make(7006, { message: "/compliance/profiles is locked", reason: "/compliance/profiles" });
    expect(e).toBeInstanceOf(OpenPlayerError);
    expect(e.toJSON()).toEqual({
      code: 7006, name: "CONFIG_KEY_LOCKED", category: "config", severity: "warning", message: "/compliance/profiles is locked",
      retryable: false, attempts: 0, sessionId: sid, position: 12.5, ts: "2026-12-18T10:00:00.000Z",
      supportCode: `OP-7006-${suffix}`, userMessageKey: "error.generic",
    });
    expect(suffix).toMatch(/^[A-Z2-7]{4}$/);
    expect(make(7001).supportCode).toMatch(/^OP-7001-[A-Z2-7]{4}$/);
    expect(new OpenPlayerError(new ErrorCatalogue().get(7001)).supportCode).toBe("OP-7001");
  });
});

describe.skipIf(!catalogueDoc || !mappingsDoc)("platform mappings (schemas/errors)", () => {
  const catalogue = ErrorCatalogue.fromDocument(catalogueDoc);
  const mapper = PlatformErrorMapper.fromDocument(mappingsDoc);
  const map = (input: Parameters<PlatformErrorMapper["map"]>[0]) => mapper.map(input, catalogue);

  it("reads every source and the 99-code catalogue", () => {
    expect(catalogue.complete).toBe(true);
    expect(catalogue.get(9010).name).toBe("INVALID_STATE");
    expect(mapper.sourceIds()).toEqual(expect.arrayContaining(["web-mediaerror", "web-mse-eme", "media3", "avfoundation", "winrt", "gstreamer", "tizen-avplay", "roku", "harmony"]));
  });
  it("condition-dependent: media3:2004 on a manifest 404 → 2009, otherwise 1002", () => {
    const a = map({ source: "media3", platformCode: "media3:2004", httpStatus: 404, context: { requestType: "manifest" } });
    expect([a.via, a.code, a.error?.name, a.error?.severity]).toEqual(["common", 2009, "SOURCE_NOT_FOUND", "fatal"]);
    const b = map({ source: "media3", platformCode: "media3:2004", httpStatus: 404, context: { requestType: "segment" } });
    expect([b.via, b.rule?.id, b.code, b.error?.severity]).toEqual(["row", "media3-bad-http-status", 1002, "recoverable"]);
    const c = map({ source: "media3", platformCode: "media3:2004", httpStatus: 503, context: { requestType: "manifest" } });
    expect([c.code, c.error?.severity]).toEqual([1002, "fatal"]);
  });
  it("ignored codes, prefixes and fallbacks", () => {
    expect(map({ source: "web-mediaerror", platformCode: "mediaerror:1" })).toMatchObject({ via: "row", code: null, error: null });
    expect(map({ source: "web-mse-eme", platformCode: "eme:generateRequest/NotSupportedError" }).code).toBe(4006);
    expect(map({ source: "media3", platformCode: "media3:9999" })).toMatchObject({ via: "fallback", code: 3003 });
    expect(map({ source: "media3", platformCode: "gst:stream/decode" })).toMatchObject({ via: "namespace-mismatch", code: null });
    expect(map({ source: "nope", platformCode: "x:1" })).toMatchObject({ via: "unknown-source" });
  });
  it("unknown inputs never hold", () => {
    expect(map({ source: "media3", platformCode: "media3:2001" }).code).toBe(1002);
    expect(map({ source: "media3", platformCode: "media3:2001", context: { online: false } }).code).toBe(1001);
    expect(map({ source: "web-mediaerror", platformCode: "mediaerror:4" }).code).toBe(2002);
    expect(map({ source: "web-mediaerror", platformCode: "mediaerror:4", context: { codecSupported: false } }).code).toBe(3002);
  });
});
