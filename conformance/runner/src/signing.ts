/**
 * Test signing for vectors (§S12.2 "Signature profile", §S16.2, §S7.4 rule 9) with the published test keys of
 * conformance/fixtures/keys (TEST ONLY), and the value transforms vectors use to build signed or encoded payloads:
 *
 *   {"$signed": <object>, "kid": "test-ovl-2026"}   the object plus sig: a detached, unencoded JWS over JCS(object)
 *   {"$base64": <value>}       base64 of the UTF-8 text of the value (a string as it is, anything else as JSON)
 *   {"$base64url": <value>}    the same in base64url without padding (HLS X-OP-PAYLOAD)
 *   {"$json": <value>}         the JSON text of the value (an ID3 TXXX frame's text)
 *   {"$cbor64": <value>}       base64 of the CBOR encoding (RFC 8949: definite lengths, shortest integers, float64)
 *
 * Transforms apply innermost first, anywhere in a step (emit payloads, call arguments, command envelopes).
 */
import { createPrivateKey, sign as edSign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** RFC 8785 canonical JSON (members sorted by UTF-16 code units, ES number serialisation, no whitespace). */
export function canonicalize(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("JCS: non-finite number");
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalize(v === undefined ? null : v)).join(",")}]`;
  if (isObj(value)) {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(",")}}`;
  }
  throw new Error(`JCS: unsupported ${typeof value}`);
}

export const b64url = (b: Buffer | Uint8Array): string => Buffer.from(b).toString("base64url");

export class TestKeys {
  private readonly cache = new Map<string, { priv: KeyObject; pub: Record<string, string> }>();
  constructor(private readonly dir: string) {}

  static forRepo(repoRoot: string): TestKeys {
    return new TestKeys(path.join(repoRoot, "conformance", "fixtures", "keys"));
  }

  key(kid: string): { priv: KeyObject; pub: Record<string, string> } {
    let k = this.cache.get(kid);
    if (!k) {
      if (!/^test-[a-z]+-2026$/.test(kid)) throw new Error(`unknown test key ${kid}`);
      const file = path.join(this.dir, `${kid}.private.jwk.json`);
      if (!existsSync(file)) throw new Error(`test key ${kid} not found in ${this.dir}`);
      const jwk = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
      const pub = JSON.parse(readFileSync(path.join(this.dir, `${kid}.public.jwk.json`), "utf8")) as Record<string, string>;
      k = { priv: createPrivateKey({ key: jwk, format: "jwk" }), pub };
      this.cache.set(kid, k);
    }
    return k;
  }

  /** Detached, unencoded JWS (RFC 7797) over JCS(obj without sig). corrupt: the last signature byte flipped. */
  signDetached(obj: Record<string, unknown>, kid: string, corrupt = false): string {
    const rest: Record<string, unknown> = { ...obj };
    delete rest.sig;
    const header = b64url(Buffer.from(JSON.stringify({ alg: "EdDSA", kid, b64: false, crit: ["b64"] })));
    const input = Buffer.concat([Buffer.from(`${header}.`), Buffer.from(canonicalize(rest), "utf8")]);
    const sig = edSign(null, input, this.key(kid).priv);
    if (corrupt) sig[sig.length - 1] = sig[sig.length - 1]! ^ 0x01;
    return `${header}..${b64url(sig)}`;
  }

  /** keyset.jws: attached payload signed by a root key (§S16.2). Keys name test kids; their public halves are filled in. */
  keysetJws(spec: Record<string, unknown> | undefined): string {
    const signedBy = typeof spec?.signedBy === "string" ? spec.signedBy : "test-root-2026";
    const keys = Array.isArray(spec?.keys)
      ? (spec!.keys as unknown[]).filter(isObj).map((k) => this.keysetEntry(String(k.kid), k))
      : [
          this.keysetEntry("test-cmd-2026", { op: { purposes: ["command"], tenants: ["conformance"], issuers: ["sms.test"], types: ["*", "player.*", "device.*", "config.*", "logs.*", "diagnostics.*", "parental.*", "analytics.*", "emergency.*"] } }),
          this.keysetEntry("test-ovl-2026", { op: { purposes: ["overlay"], tenants: ["conformance"] } }),
        ];
    const payload: Record<string, unknown> = { keys };
    payload.iat = typeof spec?.iat === "number" ? spec.iat : 1;
    const header = b64url(Buffer.from(JSON.stringify({ alg: "EdDSA", kid: signedBy })));
    const body = b64url(Buffer.from(JSON.stringify(payload)));
    const sig = edSign(null, Buffer.from(`${header}.${body}`), this.key(signedBy).priv);
    return `${header}.${body}.${b64url(sig)}`;
  }

  private keysetEntry(kid: string, k: Record<string, unknown>): Record<string, unknown> {
    const pub = this.key(kid).pub;
    return { kty: pub.kty, crv: pub.crv, x: pub.x, kid, alg: "EdDSA", use: "sig", nbf: typeof k.nbf === "number" ? k.nbf : 0, exp: typeof k.exp === "number" ? k.exp : 4102444800, op: k.op };
  }
}

// ---------------------------------------------------------------- CBOR encoder (test payloads)

export function encodeCbor(value: unknown): Buffer {
  const out: number[] = [];
  const head = (major: number, n: number): void => {
    if (n < 24) out.push((major << 5) | n);
    else if (n < 0x100) out.push((major << 5) | 24, n);
    else if (n < 0x10000) out.push((major << 5) | 25, n >> 8, n & 0xff);
    else if (n < 0x100000000) out.push((major << 5) | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
    else {
      const b = Buffer.alloc(8);
      b.writeBigUInt64BE(BigInt(n));
      out.push((major << 5) | 27, ...b);
    }
  };
  const enc = (v: unknown): void => {
    if (v === null || v === undefined) out.push(0xf6);
    else if (v === false) out.push(0xf4);
    else if (v === true) out.push(0xf5);
    else if (typeof v === "number") {
      if (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) {
        if (v >= 0) head(0, v);
        else head(1, -1 - v);
      } else {
        const b = Buffer.alloc(8);
        b.writeDoubleBE(v);
        out.push(0xfb, ...b);
      }
    } else if (typeof v === "string") {
      const b = Buffer.from(v, "utf8");
      head(3, b.length);
      out.push(...b);
    } else if (Array.isArray(v)) {
      head(4, v.length);
      for (const x of v) enc(x);
    } else if (isObj(v)) {
      const keys = Object.keys(v);
      head(5, keys.length);
      for (const k of keys) {
        enc(k);
        enc(v[k]);
      }
    } else throw new Error(`CBOR: unsupported ${typeof v}`);
  };
  enc(value);
  return Buffer.from(out);
}

const textOf = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

/** Applies the value transforms (innermost first). */
export function applyTransforms(v: unknown, keys: TestKeys): unknown {
  if (Array.isArray(v)) return v.map((x) => applyTransforms(x, keys));
  if (!isObj(v)) return v;
  const inner: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) inner[k] = applyTransforms(x, keys);
  const ks = Object.keys(inner);
  if (ks.includes("$signed") && ks.every((k) => k === "$signed" || k === "kid" || k === "corrupt")) {
    const obj = inner.$signed;
    if (!isObj(obj)) throw new Error("$signed needs an object");
    return { ...obj, sig: keys.signDetached(obj, typeof inner.kid === "string" ? inner.kid : "test-ovl-2026", inner.corrupt === true) };
  }
  if (ks.length === 1) {
    const [k] = ks;
    const x = inner[k!];
    if (k === "$base64") return Buffer.from(textOf(x), "utf8").toString("base64");
    if (k === "$base64url") return Buffer.from(textOf(x), "utf8").toString("base64url");
    if (k === "$json") return JSON.stringify(x);
    if (k === "$cbor64") return encodeCbor(x).toString("base64");
  }
  return inner;
}
