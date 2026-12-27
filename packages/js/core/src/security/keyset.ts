/**
 * Signing keys (§S16.2): the root keys of security.trustedKeys, the operational keys of the verified keyset
 * (security.keysetUrl, schemas/security/keyset.schema.json) and their authorisation claims, and the detached JWS
 * profile shared by commands and overlays (§S12.2 "Signature profile").
 *
 * Exact rules chosen here (proposed spec text in the WEB-3 report):
 *  - The keyset is fetched with GET security.keysetUrl at create() (and kept in storage under openplayer.keyset);
 *    verification waits for that first attempt. It is a JWS with an attached payload signed by a root key whose kid is
 *    in security.trustedKeys and not revoked. A keyset that fails the signature, the shape checks (≤ 64 keys, kty, use
 *    sig, nbf < exp, op claims) or holds a duplicate kid is ignored and the last verified one stays; one with an iat
 *    older than the stored one is ignored (rollback protection; an absent iat counts as 0).
 *  - Step 2 of §S12.2 for one detached JWS: a malformed JWS, an alg other than EdDSA/ES256 or a b64:false header
 *    without crit [b64] → signature-invalid; a kid in neither the keyset nor trustedKeys → key-unknown; a kid in
 *    security.revokedKids → key-revoked; a signature that does not verify → signature-invalid; a keyset key outside
 *    nbf ≤ now < exp → key-expired. Root keys have no op claims, so they never authorise commands or overlays.
 *  - Type patterns: `*` matches one dot-separated segment, a final `*` one or more segments, `*` alone every
 *    non-privileged type; a privileged type matches only a pattern whose first segment is literally its own.
 */
import { parseDetachedJws, jwsSigningInput, utf8Decode, type JwsHeader } from "../config/jws.js";
import type { Clock } from "../clock/virtual-clock.js";
import type { CryptoService, HttpService, PublicJwk, SignatureAlgorithm, StorageService } from "../platform/services.js";
import { base64Decode, utf8Encode } from "../util/encoding.js";
import { canonicalize, isPlainObject } from "../util/json.js";

export type KeyPurpose = "config" | "command" | "overlay";

export interface KeyClaims {
  purposes: string[];
  tenants: string[];
  issuers: string[];
  types: string[];
}

export interface SigningKey {
  kid: string;
  jwk: PublicJwk;
  alg: SignatureAlgorithm;
  /** null for root keys (no validity window). */
  nbf: number | null;
  exp: number | null;
  /** null for root keys: they authorise nothing but the keyset (and configs). */
  op: KeyClaims | null;
  source: "keyset" | "root";
}

export const KEYSET_STORAGE_KEY = "openplayer.keyset";

/** Privileged command types (§S12.2 step 3); emergency.alert is privileged only with tuneTo. */
export function isPrivilegedType(type: string, payload?: unknown): boolean {
  if (/^(player|device|config)\./.test(type)) return true;
  if (["logs.upload", "diagnostics.set", "parental.update", "analytics.set"].includes(type)) return true;
  return type === "emergency.alert" && isPlainObject(payload) && payload.tuneTo !== undefined && payload.tuneTo !== null;
}

/** Command-type pattern matching (§S16.2, keyset CommandTypePattern). */
export function typePatternMatches(pattern: string, type: string, privileged: boolean): boolean {
  const p = pattern.split(".");
  const t = type.split(".");
  if (privileged && (p[0] === "*" || p[0] !== t[0])) return false;
  if (pattern === "*") return !privileged;
  for (let i = 0; i < p.length; i++) {
    const seg = p[i]!;
    if (seg === "*" && i === p.length - 1) return t.length >= p.length;
    if (i >= t.length) return false;
    if (seg !== "*" && seg !== t[i]) return false;
  }
  return p.length === t.length;
}

/** `commands.allowedTypes` matching (§S12.2 step 7): the same pattern grammar, no privileged rule. */
export function allowedTypeMatches(patterns: readonly unknown[], type: string): boolean {
  return patterns.some((p) => typeof p === "string" && typePatternMatches(p, type, false));
}

/** Key authorisation (§S16.2): purpose, tenant, and for commands the issuer and a type pattern. */
export function keyAuthorises(key: SigningKey, purpose: KeyPurpose, req: { tenant: string | null; issuer?: string; type?: string; privileged?: boolean }): boolean {
  const op = key.op;
  if (!op) return false;
  if (!op.purposes.includes(purpose)) return false;
  if (req.tenant === null || !op.tenants.includes(req.tenant)) return false;
  if (purpose === "command") {
    if (req.issuer === undefined || !op.issuers.includes(req.issuer)) return false;
    if (req.type === undefined || !op.types.some((p) => typePatternMatches(p, req.type!, req.privileged === true))) return false;
  }
  return true;
}

function jwkOf(k: Record<string, unknown>): PublicJwk | null {
  const crv = k.crv === "P-256" ? "P-256" : k.crv === "Ed25519" ? "Ed25519" : null;
  if (!crv || typeof k.x !== "string") return null;
  const jwk: PublicJwk = { kty: crv === "P-256" ? "EC" : "OKP", crv, x: k.x };
  if (typeof k.y === "string") jwk.y = k.y;
  return jwk;
}

/** Shape checks of one keyset key (keyset.schema.json KeysetKey); returns the key or null. */
function keysetKey(v: unknown): SigningKey | null {
  if (!isPlainObject(v)) return null;
  const k = v;
  if (k.use !== "sig" || (k.kty !== "OKP" && k.kty !== "EC") || typeof k.kid !== "string" || k.kid.length === 0) return null;
  if (k.kty === "OKP" && (k.crv !== "Ed25519" || k.alg !== "EdDSA" || k.y !== undefined)) return null;
  if (k.kty === "EC" && (k.crv !== "P-256" || k.alg !== "ES256" || typeof k.y !== "string")) return null;
  if (typeof k.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(k.x)) return null;
  if (typeof k.nbf !== "number" || typeof k.exp !== "number" || !(k.exp > k.nbf)) return null;
  const op = k.op;
  if (!isPlainObject(op) || !Array.isArray(op.purposes) || !Array.isArray(op.tenants) || op.purposes.length === 0 || op.tenants.length === 0) return null;
  const strs = (a: unknown): string[] => (Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []);
  const claims: KeyClaims = { purposes: strs(op.purposes), tenants: strs(op.tenants), issuers: strs(op.issuers), types: strs(op.types) };
  if (claims.purposes.includes("command") && (claims.issuers.length === 0 || claims.types.length === 0)) return null;
  const jwk = jwkOf(k);
  if (!jwk) return null;
  return { kid: k.kid, jwk, alg: k.alg as SignatureAlgorithm, nbf: k.nbf * 1000, exp: k.exp * 1000, op: claims, source: "keyset" };
}

export interface KeyStoreDeps {
  http: HttpService;
  storage: StorageService;
  crypto: Pick<CryptoService, "verify">;
  clock: Clock;
  /** The security section of the active configuration. */
  security: () => Record<string, unknown>;
  log: (level: "debug" | "info" | "warn", message: string, data?: Record<string, unknown>) => void;
}

export type SignatureFailure = "signature-missing" | "signature-invalid" | "key-unknown" | "key-revoked" | "key-expired";

export type SignatureCheck = { ok: true; kid: string; key: SigningKey } | { ok: false; reason: SignatureFailure; kid: string | null; message: string };

/** Trusted keys: root keys of the configuration plus the verified keyset. */
export class KeyStore {
  private keyset: SigningKey[] = [];
  private keysetIat = -1;
  private loading: Promise<void> | null = null;

  constructor(private readonly deps: KeyStoreDeps) {}

  private rootKeys(): SigningKey[] {
    const list = Array.isArray(this.deps.security().trustedKeys) ? (this.deps.security().trustedKeys as unknown[]) : [];
    const out: SigningKey[] = [];
    for (const v of list) {
      if (!isPlainObject(v)) continue;
      const kid = typeof v.kid === "string" ? v.kid : typeof v.id === "string" ? v.id : null;
      const jwk = jwkOf(v);
      if (!kid || !jwk) continue;
      out.push({ kid, jwk, alg: jwk.crv === "P-256" ? "ES256" : "EdDSA", nbf: null, exp: null, op: null, source: "root" });
    }
    return out;
  }

  private revoked(): string[] {
    const r = this.deps.security().revokedKids;
    return Array.isArray(r) ? r.filter((x): x is string => typeof x === "string") : [];
  }

  /** Loads the stored keyset, then fetches security.keysetUrl (once per call). */
  load(): Promise<void> {
    this.loading = (async () => {
      try {
        const cached = await this.deps.storage.get(KEYSET_STORAGE_KEY);
        if (cached) await this.accept(cached, "storage");
      } catch {
        // no cached keyset
      }
      const url = this.deps.security().keysetUrl;
      if (typeof url !== "string" || url.length === 0) return;
      try {
        const r = await this.deps.http.fetch({ url, method: "GET", headers: {}, purpose: "keyset", timeoutMs: 10000 });
        if (r.status < 200 || r.status > 299) {
          this.deps.log("warn", `keyset ${url} answered ${r.status}; the last verified keyset stays in use`);
          return;
        }
        if (await this.accept(r.text().trim(), "network")) await this.deps.storage.set(KEYSET_STORAGE_KEY, r.text().trim()).catch(() => undefined);
      } catch (e) {
        this.deps.log("warn", `keyset ${url} not fetched: ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
    return this.loading;
  }

  /** Resolves when the first load attempt finished. */
  ready(): Promise<void> {
    return this.loading ?? Promise.resolve();
  }

  /** Verifies and installs a keyset JWS; returns true when it was accepted. */
  private async accept(compact: string, from: string): Promise<boolean> {
    const parts = compact.split(".");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      this.deps.log("warn", `keyset from ${from} is not a JWS with an attached payload`);
      return false;
    }
    let header: JwsHeader;
    let payload: unknown;
    try {
      header = JSON.parse(utf8Decode(base64Decode(parts[0]))) as JwsHeader;
      payload = JSON.parse(utf8Decode(base64Decode(parts[1])));
    } catch {
      this.deps.log("warn", `keyset from ${from} does not decode`);
      return false;
    }
    const kid = typeof header.kid === "string" ? header.kid : null;
    const root = kid ? this.rootKeys().find((k) => k.kid === kid) : undefined;
    if (!root || this.revoked().includes(root.kid) || (header.alg !== "EdDSA" && header.alg !== "ES256")) {
      this.deps.log("warn", `keyset from ${from} is not signed by a trusted root key (kid ${String(kid)})`);
      return false;
    }
    let ok = false;
    try {
      ok = await this.deps.crypto.verify(header.alg as SignatureAlgorithm, root.jwk, utf8Encode(`${parts[0]}.${parts[1]}`), base64Decode(parts[2]));
    } catch {
      ok = false;
    }
    if (!ok) {
      this.deps.log("warn", `keyset from ${from}: signature does not verify`);
      return false;
    }
    if (!isPlainObject(payload) || !Array.isArray(payload.keys) || payload.keys.length === 0 || payload.keys.length > 64) {
      this.deps.log("warn", `keyset from ${from}: keys must hold 1–64 keys`);
      return false;
    }
    const keys: SigningKey[] = [];
    for (const raw of payload.keys) {
      const k = keysetKey(raw);
      if (!k) {
        this.deps.log("warn", `keyset from ${from}: a key fails the keyset rules; the keyset is ignored`);
        return false;
      }
      if (keys.some((x) => x.kid === k.kid)) {
        this.deps.log("warn", `keyset from ${from}: duplicate kid ${k.kid}; the keyset is ignored`);
        return false;
      }
      keys.push(k);
    }
    const iat = typeof payload.iat === "number" ? payload.iat : 0;
    if (iat < this.keysetIat) {
      this.deps.log("warn", `keyset from ${from} (iat ${iat}) is older than the one in use (iat ${this.keysetIat}); ignored`);
      return false;
    }
    this.keyset = keys;
    this.keysetIat = iat;
    this.deps.log("info", `keyset from ${from} accepted: ${keys.map((k) => k.kid).join(", ")}`);
    return true;
  }

  find(kid: string): SigningKey | null {
    return this.keyset.find((k) => k.kid === kid) ?? this.rootKeys().find((k) => k.kid === kid) ?? null;
  }

  /** §S12.2 step 2 for a detached JWS over `payload` (JCS bytes). */
  async verify(compact: string | null | undefined, payload: Uint8Array): Promise<SignatureCheck> {
    if (!compact) return { ok: false, reason: "signature-missing", kid: null, message: "no signature" };
    const jws = parseDetachedJws(compact);
    if (!jws) return { ok: false, reason: "signature-invalid", kid: null, message: "malformed JWS" };
    const h = jws.header;
    const kid = typeof h.kid === "string" ? h.kid : null;
    if (h.alg !== "EdDSA" && h.alg !== "ES256") return { ok: false, reason: "signature-invalid", kid, message: `alg ${String(h.alg)} is not EdDSA or ES256` };
    const b64 = h.b64 !== false;
    if (!b64 && !(Array.isArray(h.crit) && h.crit.includes("b64"))) return { ok: false, reason: "signature-invalid", kid, message: "b64:false without crit [b64]" };
    if (!kid) return { ok: false, reason: "key-unknown", kid: null, message: "JWS without kid" };
    const key = this.find(kid);
    if (!key) return { ok: false, reason: "key-unknown", kid, message: `kid ${kid} is neither in security.trustedKeys nor in the keyset` };
    if (this.revoked().includes(kid)) return { ok: false, reason: "key-revoked", kid, message: `kid ${kid} is in security.revokedKids` };
    let ok = false;
    try {
      ok = await this.deps.crypto.verify(h.alg, key.jwk, jwsSigningInput(jws.protectedB64, payload, b64), jws.signature);
    } catch {
      ok = false;
    }
    if (!ok) return { ok: false, reason: "signature-invalid", kid, message: `signature by ${kid} does not verify` };
    const now = this.deps.clock.wallNow();
    if ((key.nbf !== null && now < key.nbf) || (key.exp !== null && now >= key.exp)) return { ok: false, reason: "key-expired", kid, message: `kid ${kid} is not valid now (nbf/exp)` };
    return { ok: true, kid, key };
  }
}

/** The detached-JWS payload of a signed JSON object: UTF-8 of JCS(object without sig) (§S12.2, §S7.3). */
export function signedPayloadOf(obj: Record<string, unknown>): Uint8Array {
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (k !== "sig") rest[k] = v;
  return utf8Encode(canonicalize(rest));
}
