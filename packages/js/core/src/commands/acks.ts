/**
 * Command acknowledgements (§S12.4, schemas/commands/command-ack-batch.schema.json): queued in order, persisted
 * (openplayer.commands.acks), sent in batches of up to 20 and retried until the server accepts them.
 *
 * Exact rules chosen here (proposed spec text in the WEB-3 report):
 *  - Delivery: HTTP POST commands.ackUrl when it is set (headers: those of the first transport, macros expanded);
 *    otherwise over the WebSocket transport while it is connected. One batch is in flight at a time; acks queued in
 *    the same turn of the event loop travel together; the next batch leaves when the previous one is accepted.
 *  - Accepted: HTTP 2xx, or the WebSocket `acked` message with the batch's batchId (UUIDv7, kept when resent).
 *  - Retry after a failure: min(300 s, 1 s · 2ⁿ) × U(0.8, 1.2) (n = failures so far, U from the channel's random
 *    source), at least Retry-After; a WebSocket batch is also resent when the connection comes back.
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import type { RandomSource } from "../random/reference-generator.js";
import type { StorageService } from "../platform/services.js";
import type { JsonObject } from "../types.js";
import { isPlainObject } from "../util/json.js";
import { ACKS_KEY } from "./stores.js";

export type AckStatus = "received" | "executed" | "displayed" | "completed" | "rejected" | "expired" | "failed";

export interface Ack {
  cmdId: string;
  issuer: string;
  seq: number;
  deviceId: string;
  status: AckStatus;
  reason: string | null;
  ts: string;
  details: JsonObject | null;
}

export interface AckBatch {
  batchId: string;
  acks: Ack[];
}

export type SendOutcome = { ok: true } | { ok: false; retryAfterMs?: number; reason: string };

export interface AckQueueDeps {
  storage: StorageService;
  clock: Clock;
  rng: RandomSource;
  newBatchId(): string;
  /** Sends a batch; resolves when the server accepted it or the attempt failed. null: no route now (wait). */
  send(batch: AckBatch): Promise<SendOutcome> | null;
  log(level: "debug" | "info" | "warn", message: string, data?: Record<string, unknown>): void;
}

export const ACK_BATCH_MAX = 20;

export class AckQueue {
  private pending: Ack[] = [];
  private inflight: AckBatch | null = null;
  private sending = false;
  private failures = 0;
  private retryTimer: TimerHandle | null = null;
  private scheduled = false;
  private loaded = false;
  private stopped = false;

  constructor(private readonly deps: AckQueueDeps) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const t = await this.deps.storage.get(ACKS_KEY);
      const d = t ? (JSON.parse(t) as unknown) : null;
      if (isPlainObject(d)) {
        if (Array.isArray(d.pending)) this.pending = [...(d.pending as Ack[]), ...this.pending];
        if (isPlainObject(d.inflight) && typeof d.inflight.batchId === "string" && Array.isArray(d.inflight.acks)) this.inflight = d.inflight as unknown as AckBatch;
      }
    } catch {
      // nothing stored
    }
  }

  private async save(): Promise<void> {
    try {
      if (this.pending.length === 0 && !this.inflight) await this.deps.storage.remove(ACKS_KEY);
      else await this.deps.storage.set(ACKS_KEY, JSON.stringify({ pending: this.pending, inflight: this.inflight }));
    } catch {
      // storage unavailable
    }
  }

  get size(): number {
    return this.pending.length + (this.inflight ? this.inflight.acks.length : 0);
  }

  async add(ack: Ack): Promise<void> {
    this.pending.push(ack);
    await this.save();
    this.kick();
  }

  /** Sends at the end of the current turn (acks queued together share a batch). */
  kick(): void {
    if (this.scheduled || this.stopped) return;
    this.scheduled = true;
    void Promise.resolve().then(() => {
      this.scheduled = false;
      void this.flush();
    });
  }

  private async flush(): Promise<void> {
    if (this.sending || this.retryTimer !== null || this.stopped) return;
    // One flush at a time: the flag is set before the first await so no second flush sends the same batch.
    this.sending = true;
    if (!this.inflight) {
      if (this.pending.length === 0) {
        this.sending = false;
        return;
      }
      this.inflight = { batchId: this.deps.newBatchId(), acks: this.pending.splice(0, ACK_BATCH_MAX) };
      await this.save();
    }
    const batch = this.inflight;
    const p = this.deps.send(batch);
    if (p === null) {
      this.sending = false;
      return; // no route now; resent when one appears (kick)
    }
    let out: SendOutcome;
    try {
      out = await p;
    } catch (e) {
      out = { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
    this.sending = false;
    if (this.stopped) return;
    if (out.ok) {
      this.failures = 0;
      if (this.inflight === batch) this.inflight = null;
      await this.save();
      this.deps.log("debug", `ack batch ${batch.batchId} accepted (${batch.acks.length})`);
      if (this.pending.length) this.kick();
      return;
    }
    const base = Math.min(300000, 1000 * 2 ** this.failures);
    this.failures++;
    const delay = Math.max(Math.round(base * (0.8 + 0.4 * this.deps.rng.rand())), out.retryAfterMs ?? 0);
    this.deps.log("warn", `ack batch ${batch.batchId} not accepted (${out.reason}); retry in ${delay} ms`);
    this.retryTimer = this.deps.clock.setTimer(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
  }

  /** A route appeared (WebSocket connected): resend at once. */
  routeAvailable(): void {
    if (this.retryTimer !== null) {
      this.deps.clock.clearTimer(this.retryTimer);
      this.retryTimer = null;
    }
    this.kick();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer !== null) this.deps.clock.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }
}
