/**
 * CryptoService on WebCrypto: SHA-256 (subtle.digest), the CSPRNG (getRandomValues) and JWS signature
 * verification (§S4.3, §S12.2, §S16.2): EdDSA with Ed25519 (Chrome 137+, Firefox 129+, Safari 17+) and ES256
 * (ECDSA P-256 with SHA-256; WebCrypto takes the raw R‖S form that JWS uses). Without SubtleCrypto (insecure
 * contexts) digest and verify reject; the core then falls back as §S4.3 says (signature cannot be verified →
 * 7002).
 */
import type { CryptoService, PublicJwk, SignatureAlgorithm } from "@openplayer/core";

const buf = (d: Uint8Array): Uint8Array<ArrayBuffer> => (d.buffer instanceof ArrayBuffer && d.byteOffset === 0 && d.byteLength === d.buffer.byteLength ? (d as Uint8Array<ArrayBuffer>) : new Uint8Array(d));

export function createWebCrypto(c: Crypto | undefined = typeof crypto !== "undefined" ? crypto : undefined): CryptoService {
  const subtle = c?.subtle;
  return {
    async sha256(data) {
      if (!subtle) throw new Error("SubtleCrypto is not available (insecure context)");
      return new Uint8Array(await subtle.digest("SHA-256", buf(data)));
    },
    randomBytes(n) {
      if (!c) throw new Error("crypto.getRandomValues is not available");
      const out = new Uint8Array(n);
      for (let i = 0; i < n; i += 65536) c.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
      return out;
    },
    async verify(alg: SignatureAlgorithm, key: PublicJwk, data: Uint8Array, signature: Uint8Array): Promise<boolean> {
      if (!subtle) throw new Error("SubtleCrypto is not available (insecure context)");
      if (alg === "EdDSA") {
        const k = await subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: key.x, ext: true }, { name: "Ed25519" }, false, ["verify"]);
        return subtle.verify({ name: "Ed25519" }, k, buf(signature), buf(data));
      }
      if (!key.y) throw new Error("ES256 key without y");
      const k = await subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: key.x, y: key.y, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      return subtle.verify({ name: "ECDSA", hash: "SHA-256" }, k, buf(signature), buf(data));
    },
  };
}
