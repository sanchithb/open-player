/**
 * Durable state of the command channel (§S12.2 step 5, §S12.3, §S16.5): the per-issuer ledger, commands held until
 * notBefore, the inbox and the device block. Everything lives in PlatformServices.secureStorage when the platform
 * has one (web: AES-GCM with a non-extractable key, §S16.5), else in PlatformServices.storage.
 *
 * Ledger (normative, §S12.2 step 5): per issuer `high` (highest accepted seq) and the accepted seq values in
 * (high − 1024, high]. A seq at or below high − 1024 is outside the window; a seq in the set is a replay. The seq is
 * written before the command's side effects run (at-most-once execution).
 */
import type { StorageService } from "../platform/services.js";
import { isPlainObject } from "../util/json.js";

export const LEDGER_KEY = "openplayer.commands.ledger";
export const HELD_KEY = "openplayer.commands.held";
export const INBOX_KEY = "openplayer.commands.inbox";
export const BLOCK_KEY = "openplayer.device.block";
export const ACKS_KEY = "openplayer.commands.acks";
export const CURSOR_KEY_PREFIX = "openplayer.commands.cursor:";
const WINDOW = 1024;

async function readJson(storage: StorageService, key: string): Promise<unknown> {
  try {
    const t = await storage.get(key);
    return t ? (JSON.parse(t) as unknown) : null;
  } catch {
    return null;
  }
}

async function writeJson(storage: StorageService, key: string, value: unknown): Promise<void> {
  try {
    await storage.set(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable: the state lives in memory for this session
  }
}

export class Ledger {
  private doc: Record<string, { high: number; seqs: number[] }> = {};
  private loaded = false;

  constructor(private readonly storage: StorageService) {}

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const d = await readJson(this.storage, LEDGER_KEY);
    if (isPlainObject(d)) {
      for (const [k, v] of Object.entries(d)) {
        if (isPlainObject(v) && typeof v.high === "number" && Array.isArray(v.seqs)) this.doc[k] = { high: v.high, seqs: v.seqs.filter((x): x is number => typeof x === "number") };
      }
    }
  }

  /** ok, replayed (6103) or outside-window (6102). */
  async check(issuer: string, seq: number): Promise<"ok" | "replayed" | "outside-window"> {
    await this.load();
    const e = this.doc[issuer];
    if (!e) return "ok";
    if (seq <= e.high - WINDOW) return "outside-window";
    if (e.seqs.includes(seq)) return "replayed";
    return "ok";
  }

  /** Records an accepted seq durably (before any side effect). */
  async record(issuer: string, seq: number): Promise<void> {
    await this.load();
    const e = this.doc[issuer] ?? { high: seq, seqs: [] };
    e.high = Math.max(e.high, seq);
    e.seqs = [...e.seqs.filter((s) => s > e.high - WINDOW), seq].filter((s, i, a) => a.indexOf(s) === i).sort((a, b) => a - b);
    this.doc[issuer] = e;
    await writeJson(this.storage, LEDGER_KEY, this.doc);
  }
}

export interface HeldCommand {
  envelope: Record<string, unknown>;
  transport: string;
  sigKid: string | null;
  notBefore: number;
}

export class HeldStore {
  private list: HeldCommand[] = [];
  private loaded = false;

  constructor(private readonly storage: StorageService) {}

  async all(): Promise<HeldCommand[]> {
    if (!this.loaded) {
      this.loaded = true;
      const d = await readJson(this.storage, HELD_KEY);
      if (Array.isArray(d)) this.list = d.filter((x): x is HeldCommand => isPlainObject(x) && isPlainObject(x.envelope) && typeof x.notBefore === "number");
    }
    return [...this.list];
  }

  async add(h: HeldCommand): Promise<boolean> {
    await this.all();
    const same = (x: HeldCommand): boolean => x.envelope.issuer === h.envelope.issuer && x.envelope.seq === h.envelope.seq;
    if (this.list.some(same)) return false;
    this.list.push(h);
    await writeJson(this.storage, HELD_KEY, this.list);
    return true;
  }

  async remove(issuer: string, seq: number): Promise<void> {
    await this.all();
    this.list = this.list.filter((x) => !(x.envelope.issuer === issuer && x.envelope.seq === seq));
    await writeJson(this.storage, HELD_KEY, this.list);
  }
}

export interface InboxMessage {
  id: string;
  issuer: string;
  subject: string;
  body: string;
  lang: string | null;
  priority: number;
  receivedAt: string;
  expiresAt: string | null;
  read: boolean;
  /** Envelope facts for the displayed acknowledgement when the viewer opens the message. */
  command: { id: string; seq: number; ack: { required: boolean; levels: string[] } | null; displayedSent: boolean };
}

export class Inbox {
  private list: InboxMessage[] = [];
  private loaded = false;

  constructor(private readonly storage: StorageService, private readonly now: () => number) {}

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const d = await readJson(this.storage, INBOX_KEY);
    if (Array.isArray(d)) this.list = d.filter((x): x is InboxMessage => isPlainObject(x) && typeof x.id === "string" && typeof x.issuer === "string");
  }

  private async save(): Promise<void> {
    await writeJson(this.storage, INBOX_KEY, this.list);
  }

  private async purge(): Promise<void> {
    const now = this.now();
    const before = this.list.length;
    this.list = this.list.filter((m) => m.expiresAt === null || Date.parse(m.expiresAt) > now);
    if (this.list.length !== before) await this.save();
  }

  /** Stores a message; a message with the same issuer and id replaces the stored one (§S12.3). */
  async store(m: InboxMessage): Promise<void> {
    await this.load();
    this.list = this.list.filter((x) => !(x.issuer === m.issuer && x.id === m.id));
    this.list.push(m);
    await this.purge();
    await this.save();
  }

  /** Unexpired messages: priority (high first), then newest first, then id. */
  async messages(): Promise<InboxMessage[]> {
    await this.load();
    await this.purge();
    return [...this.list].sort((a, b) => b.priority - a.priority || (a.receivedAt < b.receivedAt ? 1 : a.receivedAt > b.receivedAt ? -1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async find(id: string): Promise<InboxMessage | null> {
    return (await this.messages()).find((m) => m.id === id) ?? null;
  }

  async update(m: InboxMessage): Promise<void> {
    await this.load();
    const i = this.list.findIndex((x) => x.issuer === m.issuer && x.id === m.id);
    if (i >= 0) this.list[i] = m;
    await this.save();
  }

  async remove(id: string): Promise<boolean> {
    await this.load();
    const before = this.list.length;
    const victim = (await this.messages()).find((m) => m.id === id);
    if (!victim) return false;
    this.list = this.list.filter((x) => !(x.issuer === victim.issuer && x.id === victim.id));
    await this.save();
    return this.list.length !== before;
  }
}

export interface DeviceBlock {
  reason: string;
  message: string;
  lang: string | null;
  until: string | null;
  issuer: string;
  commandId: string;
  since: string;
}

export class BlockStore {
  constructor(private readonly storage: StorageService) {}

  async get(): Promise<DeviceBlock | null> {
    const d = await readJson(this.storage, BLOCK_KEY);
    return isPlainObject(d) && typeof d.reason === "string" ? (d as unknown as DeviceBlock) : null;
  }

  async set(b: DeviceBlock | null): Promise<void> {
    if (b === null) {
      try {
        await this.storage.remove(BLOCK_KEY);
      } catch {
        // ignore
      }
      return;
    }
    await writeJson(this.storage, BLOCK_KEY, b);
  }
}

export async function loadCursor(storage: StorageService, endpoint: string): Promise<string | null> {
  try {
    return await storage.get(CURSOR_KEY_PREFIX + endpoint);
  } catch {
    return null;
  }
}

export async function saveCursor(storage: StorageService, endpoint: string, cursor: string | null): Promise<void> {
  try {
    if (cursor === null) await storage.remove(CURSOR_KEY_PREFIX + endpoint);
    else await storage.set(CURSOR_KEY_PREFIX + endpoint, cursor);
  } catch {
    // ignore
  }
}
