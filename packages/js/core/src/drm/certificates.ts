/**
 * Server certificates (§S6.4 step 2): fetched once per key system and URL, cached 24 h in memory and in storage
 * (key `openplayer.drm.cert:` + SHA-256 hex of the expanded URL, value `{fetchedAt, certificate}` with the
 * certificate in base64 and fetchedAt in epoch ms on the wall clock). Concurrent requests for the same URL share one
 * fetch. A cached copy older than 24 h is fetched again; a fetch failure never evicts a cached copy that is still
 * valid.
 */
import type { StorageService } from "../platform/services.js";
import { base64, base64Decode, toHex, utf8Encode } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";
import { sha256Sync } from "../util/sha256.js";

export const CERTIFICATE_TTL_MS = 24 * 60 * 60 * 1000;
export const CERTIFICATE_STORAGE_PREFIX = "openplayer.drm.cert:";

export class CertificateCache {
  private readonly memory = new Map<string, { fetchedAt: number; certificate: Uint8Array }>();
  private readonly pending = new Map<string, Promise<Uint8Array>>();

  constructor(
    private readonly storage: StorageService | null,
    private readonly wallNow: () => number,
  ) {}

  private keyOf(url: string): string {
    return CERTIFICATE_STORAGE_PREFIX + toHex(sha256Sync(utf8Encode(url)));
  }

  /** A valid cached certificate for the URL, or null. */
  async cached(url: string): Promise<Uint8Array | null> {
    const now = this.wallNow();
    const m = this.memory.get(url);
    if (m && now - m.fetchedAt < CERTIFICATE_TTL_MS && now >= m.fetchedAt) return m.certificate;
    if (!this.storage) return null;
    try {
      const raw = await this.storage.get(this.keyOf(url));
      if (!raw) return null;
      const doc = JSON.parse(raw) as unknown;
      if (!isPlainObject(doc) || typeof doc.fetchedAt !== "number" || typeof doc.certificate !== "string") return null;
      if (now - doc.fetchedAt >= CERTIFICATE_TTL_MS || now < doc.fetchedAt) return null;
      const certificate = base64Decode(doc.certificate);
      this.memory.set(url, { fetchedAt: doc.fetchedAt, certificate });
      return certificate;
    } catch {
      return null;
    }
  }

  /** The certificate for the URL: from the cache, or fetched once (concurrent callers share the fetch). */
  async get(url: string, fetch: () => Promise<Uint8Array>): Promise<Uint8Array> {
    const hit = await this.cached(url);
    if (hit) return hit;
    let p = this.pending.get(url);
    if (!p) {
      p = (async () => {
        const certificate = await fetch();
        const fetchedAt = this.wallNow();
        this.memory.set(url, { fetchedAt, certificate });
        await this.storage?.set(this.keyOf(url), JSON.stringify({ fetchedAt, certificate: base64(certificate) })).catch(() => undefined);
        return certificate;
      })();
      this.pending.set(url, p);
      void p.then(
        () => this.pending.delete(url),
        () => this.pending.delete(url),
      );
    }
    return p;
  }
}
