/**
 * StorageService on IndexedDB (database "openplayer", object store "kv"), with an in-memory fallback when
 * IndexedDB is missing, blocked (private modes, sandboxed iframes, storage partitioning failures) or slower than
 * 1 s to open. The fallback is chosen once, at the first operation; `persistent` then tells which one is used.
 */
import { MemoryStorage, type StorageService } from "@openplayer/core";

const DB_NAME = "openplayer";
const STORE = "kv";

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB request failed"));
  });
}

function openDb(factory: IDBFactory, timeoutMs: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        reject(new Error("IndexedDB open timed out"));
      }
    }, timeoutMs);
    let r: IDBOpenDBRequest;
    try {
      r = factory.open(DB_NAME, 1);
    } catch (e) {
      clearTimeout(timer);
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
    };
    r.onsuccess = () => {
      clearTimeout(timer);
      if (done) {
        r.result.close();
        return;
      }
      done = true;
      resolve(r.result);
    };
    r.onerror = () => {
      clearTimeout(timer);
      if (!done) {
        done = true;
        reject(r.error ?? new Error("IndexedDB open failed"));
      }
    };
    r.onblocked = () => undefined;
  });
}

export class WebStorage implements StorageService {
  private backend: Promise<{ db: IDBDatabase | null; mem: MemoryStorage }> | null = null;
  private usesIdb = false;

  constructor(private readonly factory: IDBFactory | null = typeof indexedDB !== "undefined" ? indexedDB : null, private readonly openTimeoutMs = 1000) {}

  get persistent(): boolean {
    return this.usesIdb;
  }

  private ready(): Promise<{ db: IDBDatabase | null; mem: MemoryStorage }> {
    if (!this.backend) {
      const mem = new MemoryStorage();
      this.backend = (this.factory ? openDb(this.factory, this.openTimeoutMs) : Promise.reject(new Error("no IndexedDB")))
        .then((db) => {
          this.usesIdb = true;
          return { db, mem };
        })
        .catch(() => ({ db: null, mem }));
    }
    return this.backend;
  }

  async get(key: string): Promise<string | null> {
    const b = await this.ready();
    if (!b.db) return b.mem.get(key);
    const v = await req(b.db.transaction(STORE, "readonly").objectStore(STORE).get(key));
    return typeof v === "string" ? v : null;
  }

  async set(key: string, value: string): Promise<void> {
    const b = await this.ready();
    if (!b.db) return b.mem.set(key, value);
    await req(b.db.transaction(STORE, "readwrite").objectStore(STORE).put(value, key));
  }

  async remove(key: string): Promise<void> {
    const b = await this.ready();
    if (!b.db) return b.mem.remove(key);
    await req(b.db.transaction(STORE, "readwrite").objectStore(STORE).delete(key));
  }

  async keys(prefix = ""): Promise<string[]> {
    const b = await this.ready();
    if (!b.db) return b.mem.keys(prefix);
    const all = await req(b.db.transaction(STORE, "readonly").objectStore(STORE).getAllKeys());
    return all.map(String).filter((k) => k.startsWith(prefix)).sort();
  }
}
