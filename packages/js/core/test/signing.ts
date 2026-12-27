/** Test signing with the conformance test keys (conformance/fixtures/keys, TEST ONLY): JWS profiles of §S12.2. */
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { base64url, utf8Encode } from "../src/util/encoding.js";
import { canonicalize } from "../src/util/json.js";

const KEYS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../conformance/fixtures/keys");

export function privateJwk(kid: string): Record<string, string> {
  return JSON.parse(readFileSync(path.join(KEYS, `${kid}.private.jwk.json`), "utf8")) as Record<string, string>;
}

export function publicJwk(kid: string): Record<string, string> {
  return JSON.parse(readFileSync(path.join(KEYS, `${kid}.public.jwk.json`), "utf8")) as Record<string, string>;
}

const enc = (o: unknown): string => base64url(utf8Encode(JSON.stringify(o)));

/** Detached, unencoded JWS (RFC 7797) over JCS(obj without sig). */
export function signDetached(obj: Record<string, unknown>, kid: string): string {
  const rest = { ...obj };
  delete rest.sig;
  const header = enc({ alg: "EdDSA", kid, b64: false, crit: ["b64"] });
  const input = Buffer.concat([Buffer.from(`${header}.`), Buffer.from(utf8Encode(canonicalize(rest)))]);
  const s = sign(null, input, createPrivateKey({ key: privateJwk(kid), format: "jwk" }));
  return `${header}..${base64url(new Uint8Array(s))}`;
}

export function withSig<T extends Record<string, unknown>>(obj: T, kid: string): T & { sig: string } {
  return { ...obj, sig: signDetached(obj, kid) };
}

/** keyset.jws: attached payload signed by a root key (§S16.2). */
export function keysetJws(payload: unknown, rootKid = "test-root-2026"): string {
  const header = enc({ alg: "EdDSA", kid: rootKid });
  const body = enc(payload);
  const s = sign(null, Buffer.from(`${header}.${body}`), createPrivateKey({ key: privateJwk(rootKid), format: "jwk" }));
  return `${header}.${body}.${base64url(new Uint8Array(s))}`;
}

/** The default test keyset: test-cmd-2026 (commands, every type) and test-ovl-2026 (overlays), tenant conformance. */
export function testKeyset(over: { cmdTypes?: string[]; issuers?: string[]; nbf?: number; exp?: number } = {}): unknown {
  const pub = (kid: string): Record<string, string> => {
    const j = publicJwk(kid);
    return { kty: j.kty!, crv: j.crv!, x: j.x!, kid, alg: "EdDSA", use: "sig" };
  };
  return {
    keys: [
      { ...pub("test-cmd-2026"), nbf: over.nbf ?? 0, exp: over.exp ?? 4102444800, op: { purposes: ["command"], tenants: ["conformance"], issuers: over.issuers ?? ["sms.test"], types: over.cmdTypes ?? ["*", "player.*", "device.*", "config.*", "logs.*", "emergency.*"] } },
      { ...pub("test-ovl-2026"), nbf: 0, exp: 4102444800, op: { purposes: ["overlay"], tenants: ["conformance"] } },
    ],
    iat: 1,
  };
}

export const ROOT_TRUSTED = (() => {
  const j = publicJwk("test-root-2026");
  return { id: "test-root-2026", kid: "test-root-2026", alg: "EdDSA", crv: "Ed25519", x: j.x };
})();
