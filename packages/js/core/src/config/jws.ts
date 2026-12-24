/**
 * Detached JWS verification for remote configuration (§S4.3): compact serialisation with a detached, unencoded
 * payload (RFC 7515 Appendix F, RFC 7797 `"b64": false, "crit": ["b64"]`) over the exact response bytes;
 * `alg` EdDSA (Ed25519) or ES256; `kid` in security.trustedKeys and not in security.revokedKids. The signature
 * check itself is PlatformServices.crypto.verify.
 *
 * Rules made exact here: a header with b64 true (or absent) signs BASE64URL(payload) as RFC 7515 does; a header
 * with b64 false must list "b64" in crit (RFC 7797 §6), otherwise the JWS is rejected. Keys are matched by `kid`
 * (the member `kid`, else `id`, of a trusted key).
 */
import type { CryptoService, PublicJwk, SignatureAlgorithm } from "../platform/services.js";
import { base64Decode, base64url, utf8Encode } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";

export interface JwsHeader {
  alg?: unknown;
  kid?: unknown;
  b64?: unknown;
  crit?: unknown;
  [k: string]: unknown;
}

export interface ParsedDetachedJws {
  header: JwsHeader;
  protectedB64: string;
  signature: Uint8Array;
}

/** Parses `<protected>..<signature>` (detached). Returns null when malformed. */
export function parseDetachedJws(compact: string): ParsedDetachedJws | null {
  const parts = compact.trim().split(".");
  if (parts.length !== 3 || parts[1] !== "" || !parts[0] || !parts[2]) return null;
  try {
    const json = new TextDecoderLite().decode(base64Decode(parts[0]));
    const header = JSON.parse(json) as unknown;
    if (!isPlainObject(header)) return null;
    return { header: header as JwsHeader, protectedB64: parts[0], signature: base64Decode(parts[2]) };
  } catch {
    return null;
  }
}

/** JWS signing input for a detached payload. */
export function jwsSigningInput(protectedB64: string, payload: Uint8Array, b64: boolean): Uint8Array {
  const prefix = utf8Encode(protectedB64 + ".");
  const body = b64 ? utf8Encode(base64url(payload)) : payload;
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix);
  out.set(body, prefix.length);
  return out;
}

export interface TrustedKey extends PublicJwk {
  id?: string;
}

export interface JwsVerification {
  ok: boolean;
  kid?: string;
  /** missing, malformed, alg, crit, unknown-kid, revoked-kid, bad-signature, unsupported */
  reason?: string;
}

export async function verifyDetachedJws(
  compact: string | null | undefined,
  payload: Uint8Array,
  trustedKeys: readonly unknown[],
  revokedKids: readonly unknown[],
  crypto: Pick<CryptoService, "verify">,
): Promise<JwsVerification> {
  if (!compact) return { ok: false, reason: "missing" };
  const jws = parseDetachedJws(compact);
  if (!jws) return { ok: false, reason: "malformed" };
  const { header } = jws;
  const alg = header.alg;
  if (alg !== "EdDSA" && alg !== "ES256") return { ok: false, reason: "alg" };
  const b64 = header.b64 !== false;
  if (!b64 && !(Array.isArray(header.crit) && header.crit.includes("b64"))) return { ok: false, reason: "crit" };
  const kid = typeof header.kid === "string" ? header.kid : undefined;
  if (!kid) return { ok: false, reason: "unknown-kid" };
  if (revokedKids.includes(kid)) return { ok: false, kid, reason: "revoked-kid" };
  const key = trustedKeys.find((k) => isPlainObject(k) && (k.kid === kid || (k.kid === undefined && k.id === kid))) as TrustedKey | undefined;
  if (!key) return { ok: false, kid, reason: "unknown-kid" };
  const jwk: PublicJwk = { kty: key.kty ?? (key.crv === "P-256" ? "EC" : "OKP"), crv: key.crv, x: key.x };
  if (key.y !== undefined) jwk.y = key.y;
  try {
    const ok = await crypto.verify(alg as SignatureAlgorithm, jwk, jwsSigningInput(jws.protectedB64, payload, b64), jws.signature);
    return ok ? { ok: true, kid } : { ok: false, kid, reason: "bad-signature" };
  } catch {
    return { ok: false, kid, reason: "unsupported" };
  }
}

/** Minimal UTF-8 decoder (the core does not assume TextDecoder). */
export class TextDecoderLite {
  decode(bytes: Uint8Array): string {
    let out = "";
    for (let i = 0; i < bytes.length; ) {
      const b = bytes[i]!;
      let cp: number;
      let n: number;
      if (b < 0x80) {
        cp = b;
        n = 1;
      } else if (b >= 0xc2 && b < 0xe0) {
        cp = b & 0x1f;
        n = 2;
      } else if (b >= 0xe0 && b < 0xf0) {
        cp = b & 0x0f;
        n = 3;
      } else if (b >= 0xf0 && b < 0xf5) {
        cp = b & 0x07;
        n = 4;
      } else {
        out += "\ufffd";
        i++;
        continue;
      }
      if (i + n > bytes.length) {
        out += "\ufffd";
        break;
      }
      let ok = true;
      for (let k = 1; k < n; k++) {
        const c = bytes[i + k]!;
        if ((c & 0xc0) !== 0x80) {
          ok = false;
          break;
        }
        cp = (cp << 6) | (c & 0x3f);
      }
      if (!ok) {
        out += "\ufffd";
        i++;
        continue;
      }
      out += String.fromCodePoint(cp);
      i += n;
    }
    return out;
  }
}

export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoderLite().decode(bytes);
}
