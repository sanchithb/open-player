/**
 * Secure storage for the web (§S16.5): AES-GCM with a 256-bit non-extractable WebCrypto key generated once and kept as
 * a CryptoKey in IndexedDB (database "openplayer", store "kv", key "openplayer.secure-key"). Values are stored in the
 * underlying storage (WebStorage) under the same keys as `enc1:` + base64(iv(12) ‖ ciphertext). This stops casual
 * reading, not same-origin script (§S16.5 web row). Used for the persisted EMM-class overlays, held commands, the
 * command ledger, the inbox, pending acks and the device block.
 *
 * Without SubtleCrypto (insecure contexts) or IndexedDB the values are stored in plain text through the underlying
 * storage. A value without the `enc1:` prefix is returned as it is; one that no longer decrypts (key lost) reads as
 * absent. The key is created atomically: a candidate key is generated first, then one read-write transaction keeps the
 * stored key when another player created it first.
 */
import { base64, base64Decode, type StorageService } from "@openplayer/core";

const DB_NAME = "openplayer";
const STORE = "kv";
export const SECURE_KEY_NAME = "openplayer.secure-key";
const PREFIX = "enc1:";

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // No version: whatever version WebStorage (platform/storage.ts) has; a new database is created at version 1.
    const r = factory.open(DB_NAME);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB open failed"));
    r.onblocked = () => undefined;
  });
}

const isKey = (v: unknown): v is CryptoKey => typeof v === "object" && v !== null && "algorithm" in v && "usages" in v;

export interface SecureStorageOptions {
  idb?: IDBFactory | null;
  subtle?: SubtleCrypto | null;
  randomBytes?: (n: number) => Uint8Array;
}

export class SecureStorage implements StorageService {
  private key: Promise<CryptoKey | null> | null = null;
  private readonly idb: IDBFactory | null;
  private readonly subtle: SubtleCrypto | null;
  private readonly random: (n: number) => Uint8Array;

  constructor(private readonly inner: StorageService, o: SecureStorageOptions = {}) {
    this.idb = o.idb !== undefined ? o.idb : typeof indexedDB !== "undefined" ? indexedDB : null;
    this.subtle = o.subtle !== undefined ? o.subtle : typeof crypto !== "undefined" && crypto.subtle ? crypto.subtle : null;
    this.random = o.randomBytes ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
  }

  get persistent(): boolean {
    return this.inner.persistent;
  }

  /** True once a key is in use (false: plain-text fallback). */
  async encrypted(): Promise<boolean> {
    return (await this.cryptoKey()) !== null;
  }

  private cryptoKey(): Promise<CryptoKey | null> {
    this.key ??= this.loadKey();
    return this.key;
  }

  private async loadKey(): Promise<CryptoKey | null> {
    const subtle = this.subtle;
    const idb = this.idb;
    if (!subtle || !idb) return null;
    try {
      const candidate = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const db = await openDb(idb);
      try {
        return await new Promise<CryptoKey>((resolve, reject) => {
          const tx = db.transaction(STORE, "readwrite");
          const store = tx.objectStore(STORE);
          let chosen: CryptoKey = candidate;
          const get = store.get(SECURE_KEY_NAME);
          get.onsuccess = () => {
            if (isKey(get.result)) chosen = get.result;
            else store.put(candidate, SECURE_KEY_NAME);
          };
          tx.oncomplete = () => resolve(chosen);
          tx.onerror = () => reject(tx.error ?? new Error("key transaction failed"));
          tx.onabort = () => reject(tx.error ?? new Error("key transaction aborted"));
        });
      } finally {
        db.close();
      }
    } catch {
      return null;
    }
  }

  async get(key: string): Promise<string | null> {
    const raw = await this.inner.get(key);
    if (raw === null || !raw.startsWith(PREFIX)) return raw;
    const k = await this.cryptoKey();
    if (!k || !this.subtle) return null;
    try {
      const bytes = base64Decode(raw.slice(PREFIX.length));
      const iv = bytes.slice(0, 12);
      const plain = await this.subtle.decrypt({ name: "AES-GCM", iv }, k, bytes.slice(12));
      return new TextDecoder().decode(plain);
    } catch {
      return null;
    }
  }

  async set(key: string, value: string): Promise<void> {
    const k = await this.cryptoKey();
    if (!k || !this.subtle) {
      await this.inner.set(key, value);
      return;
    }
    const iv = this.random(12);
    const ct = new Uint8Array(await this.subtle.encrypt({ name: "AES-GCM", iv: iv as Uint8Array<ArrayBuffer> }, k, new TextEncoder().encode(value)));
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    await this.inner.set(key, PREFIX + base64(out));
  }

  remove(key: string): Promise<void> {
    return this.inner.remove(key);
  }

  async keys(prefix = ""): Promise<string[]> {
    return (await this.inner.keys(prefix)).filter((k) => k !== SECURE_KEY_NAME);
  }
}
