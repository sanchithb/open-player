/**
 * The command channel (§S12): transports, the verification order of §S12.2, acknowledgements (§S12.4), the built-in
 * handlers of §S12.3, the inbox and the device block. One envelope is processed at a time, in delivery order.
 *
 * Verification (normative order, §S12.2): 1 schema and v (6107) → 2 signature (6101) → 3 key authorisation (6101
 * key-not-authorised) → 4 time (6102; notBefore later than now + skew holds the command) → 5 per-issuer ledger
 * (6103 replayed, 6102 outside-window) → 6 target (rejected not-targeted, silently) → 7 allowedTypes (6104) →
 * 8 dispatch (6106 unsupported-type / handler-failed, or a type-specific reason).
 *
 * Exact rules chosen here (proposed spec text in the WEB-3 report):
 *  - A signature that is present is always verified, also when commands.requireSignature is false.
 *  - Transports: the first entry is primary; a poll entry after it runs alongside from connect() (safety net); every
 *    other entry is a fallback started when all running transports have been down for more than 60 s and stopped
 *    when the primary is up again. 6105 is raised once per outage when every running transport has been down for
 *    more than 60 s.
 *  - Positive acks (received, executed, displayed, completed) only when ack.required and the level is listed;
 *    executed is sent for every type once the handler finished (for overlays: accepted by the scheduler); displayed
 *    and completed once per command with details.instance; negative acks (rejected, expired, failed) always.
 *  - Types whose module does not exist in this package (markers.*, ads.break, diagnostics.set, analytics.*,
 *    parental.update, config.patch, player.tune) are verified like every type and then acked failed with reason
 *    unsupported-type (6106), as for any allowed type without a handler.
 *  - message.forced and emergency.alert use payload.id as the overlay id, else the envelope id. emergency.alert with
 *    tuneTo.url loads that URL and, with returnAfterSec, reloads the previous source afterwards; tuneTo.channelId
 *    needs a channel lineup (LiveTvApi, WEB-8) and is ignored with a log record.
 *  - device.block persists {reason, message, until} (openplayer.device.block), stops playback, raises 7012 and makes
 *    load() and play() reject with 7012 until device.unblock or `until`; a stored block applies again at create().
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import type { HttpService, NetworkStreams, StorageService } from "../platform/services.js";
import type { RandomSource } from "../random/reference-generator.js";
import type { JsonObject, JsonValue } from "../types.js";
import { isoMillis } from "../util/uuid.js";
import { deepClone, isPlainObject } from "../util/json.js";
import { codePointLength } from "../util/encoding.js";
import { parseUtc, validateOverlay, mergePatch, normaliseTarget } from "../overlay/validate.js";
import type { ItemEvent, ItemOrigin, OverlayScheduler } from "../overlay/scheduler.js";
import { isPrivilegedType, keyAuthorises, signedPayloadOf, allowedTypeMatches, type KeyStore } from "../security/keyset.js";
import { targetMismatch, type TargetFacts } from "../policy/target.js";
import { AckQueue, type Ack, type AckBatch, type AckStatus, type SendOutcome } from "./acks.js";
import { checkEnvelope, parseableHeader, type EnvelopeHeader } from "./envelope.js";
import { BlockStore, HeldStore, Inbox, Ledger, type DeviceBlock, type InboxMessage } from "./stores.js";
import { createTransport, type Transport, type TransportConfig, type TransportHost, type TransportType } from "./transports.js";

const DOWN_LIMIT_MS = 60000;

/**
 * The reason of a command_rejected analytics event (§S10.3, CommandRejectedData.reason) for a rejection reason of
 * §S12.2 / §S7.4: the analytics catalogue groups the signature failures under signature-invalid, the schema failures
 * under invalid and the type-specific payload failures under payload-invalid.
 */
export function analyticsRejectReason(reason: string): string {
  switch (reason) {
    case "schema-invalid":
    case "unsupported-version":
      return "invalid";
    case "signature-missing":
    case "signature-invalid":
    case "key-unknown":
    case "key-revoked":
    case "key-expired":
      return "signature-invalid";
    case "key-not-authorised":
    case "expired":
    case "issued-in-future":
    case "outside-window":
    case "replayed":
    case "type-not-allowed":
      return reason;
    default:
      return "payload-invalid";
  }
}
const DEFAULT_ALLOWED = ["overlay.*", "message.*", "emergency.alert", "markers.*", "analytics.flush", "ping"];
const VENDOR_RE = /^x-[a-z0-9]+(-[a-z0-9]+)*\.[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** Types this package executes; every other allowed type is acked failed unsupported-type. */
const BUILT_IN = new Set([
  "overlay.show", "overlay.update", "overlay.hide", "overlay.clear", "message.mail", "message.forced", "emergency.alert", "player.stop",
  "player.reload", "device.block", "device.unblock", "config.refresh", "logs.upload", "ping",
]);

export interface ChannelHost {
  clock: Clock;
  rng: RandomSource;
  storage: StorageService;
  http: HttpService;
  streams: NetworkStreams | null;
  deviceId: string;
  keys: KeyStore;
  scheduler: OverlayScheduler;
  commandsConfig(): Record<string, unknown>;
  overlaysConfig(): Record<string, unknown>;
  tenant(): string | null;
  targetFacts(): TargetFacts;
  subscriberIdHash(): string | null;
  emit(type: string, data: JsonObject): void;
  warn(code: number, message: string, reason?: string, severity?: "warning" | "recoverable" | "fatal"): void;
  analytics(name: string, data: JsonObject): void;
  log(level: "debug" | "info" | "warn", message: string, data?: Record<string, unknown>): void;
  /** Expands macros in request headers (token providers asked again with refresh). */
  expandHeaders(headers: Record<string, string>, purpose: string, refresh: boolean): Promise<Record<string, string>>;
  expandUrl(url: string, purpose: string): Promise<string>;
  resolveOverlayText(template: string, overlayId: string, instance: number): Promise<string>;
  newId(): string;
  /** Player actions of §S12.3. */
  stop(reason: string, message: string | null): Promise<void>;
  reload(): Promise<boolean>;
  tune(url: string, returnAfterSec: number | null): Promise<void>;
  refreshConfig(): Promise<{ updated: boolean }>;
  uploadLogs(opts: { since?: string; level?: string; ticket?: string; commandId?: string }): Promise<{ ticketId: string }>;
  applyBlock(b: DeviceBlock | null, fresh: boolean): void;
  /** Harness capture of every ack as it is queued. */
  onAck?(ack: JsonObject): void;
}

class HandlerFailure extends Error {
  constructor(readonly code: number, readonly reason: string, message: string, readonly status: "failed" | "expired" = "failed") {
    super(message);
  }
}

interface Verified {
  env: Record<string, unknown>;
  header: EnvelopeHeader;
  type: string;
  transport: TransportType;
  sigKid: string | null;
  receivedMono: number;
}

export type CommandHandler = (cmd: JsonObject) => unknown;

export class CommandChannel {
  private transports: Transport[] = [];
  private readonly ledger: Ledger;
  private readonly held: HeldStore;
  private readonly inbox: Inbox;
  private readonly blocks: BlockStore;
  private readonly acks: AckQueue;
  private chain: Promise<void> = Promise.resolve();
  private readonly handlers = new Map<string, CommandHandler>();
  private readonly heldTimers = new Map<string, TimerHandle>();
  private readonly wsPending = new Map<string, (o: SendOutcome) => void>();
  private readonly sentPositive = new Set<string>();
  private downTimer: TimerHandle | null = null;
  private outageReported = false;
  private connected = false;
  private destroyed = false;
  private unparseable = 0;
  private block: DeviceBlock | null = null;
  private blockTimer: TimerHandle | null = null;
  private readonly origins = new Map<string, { header: EnvelopeHeader; ack: { required: boolean; levels: string[] } | null }>();

  constructor(private readonly host: ChannelHost) {
    this.ledger = new Ledger(host.storage);
    this.held = new HeldStore(host.storage);
    this.inbox = new Inbox(host.storage, () => host.clock.wallNow());
    this.blocks = new BlockStore(host.storage);
    this.acks = new AckQueue({
      storage: host.storage,
      clock: host.clock,
      rng: host.rng,
      newBatchId: () => host.newId(),
      send: (b) => this.sendBatch(b),
      log: (l, m, d) => host.log(l, m, d),
    });
  }

  private cfg(): Record<string, unknown> {
    return this.host.commandsConfig();
  }

  // ------------------------------------------------------------------ lifecycle

  /** Restores acks, held commands and the device block; connects when commands.enabled. */
  async start(): Promise<void> {
    await this.acks.load();
    if (this.acks.size) this.acks.kick();
    const b = await this.blocks.get();
    if (b) {
      if (b.until !== null && parseUtc(b.until) <= this.host.clock.wallNow()) await this.blocks.set(null);
      else this.setBlock(b, false);
    }
    for (const h of await this.held.all()) this.armHeld(h.envelope, h.transport as TransportType, h.sigKid, h.notBefore);
    if (this.cfg().enabled === true) this.connect();
  }

  connect(): void {
    if (this.destroyed || this.connected) return;
    this.connected = true;
    const list = Array.isArray(this.cfg().transports) ? (this.cfg().transports as unknown[]).filter(isPlainObject) : [];
    this.transports = [];
    list.forEach((raw, i) => {
      const cfg: TransportConfig = {
        type: String(raw.type) as TransportType,
        url: typeof raw.url === "string" ? raw.url : "",
        headers: isPlainObject(raw.headers) ? (raw.headers as Record<string, string>) : {},
        intervalSec: typeof raw.intervalSec === "number" ? raw.intervalSec : 60,
      };
      const t = createTransport(cfg, this.transportHost());
      if (!t) {
        this.host.log("warn", `command transport ${cfg.type} is not available in this package (${cfg.type === "mqtt" ? "optional plugin" : "needs the host"}); skipped`);
        return;
      }
      t.fallback = i > 0 && cfg.type !== "poll";
      this.transports.push(t);
    });
    for (const [i, t] of this.transports.entries()) if (i === 0 || !t.fallback) t.start();
    this.evaluate();
  }

  disconnect(): void {
    this.connected = false;
    for (const t of this.transports) t.stop();
    this.transports = [];
    if (this.downTimer !== null) this.host.clock.clearTimer(this.downTimer);
    this.downTimer = null;
    for (const [, f] of this.wsPending) f({ ok: false, reason: "disconnected" });
    this.wsPending.clear();
  }

  destroy(): void {
    this.destroyed = true;
    this.disconnect();
    this.acks.stop();
    for (const t of this.heldTimers.values()) this.host.clock.clearTimer(t);
    this.heldTimers.clear();
    if (this.blockTimer !== null) this.host.clock.clearTimer(this.blockTimer);
  }

  idle(): Promise<void> {
    return this.chain;
  }

  get blocked(): DeviceBlock | null {
    return this.block;
  }

  private transportHost(): TransportHost {
    const h = this.host;
    return {
      clock: h.clock,
      rng: h.rng,
      deviceId: h.deviceId,
      http: h.http,
      streams: h.streams,
      storage: h.storage,
      log: (l, m, d) => h.log(l, m, d),
      deliver: (env, transport) => this.deliver(env, transport),
      headers: async (t, refresh) => {
        const out = await h.expandHeaders(t.headers, "command", refresh);
        return out;
      },
      stateChanged: () => this.evaluate(),
      acked: (batchId) => {
        const f = this.wsPending.get(batchId);
        this.wsPending.delete(batchId);
        f?.({ ok: true });
      },
      connected: () => this.acks.routeAvailable(),
    };
  }

  /** Failover and 6105 (§S12.1). */
  private evaluate(): void {
    if (!this.connected || this.destroyed) return;
    const now = this.host.clock.now();
    const running = this.transports.filter((t) => t.running);
    const primary = this.transports[0];
    if (primary && primary.state === "up") {
      for (const t of running) if (t.fallback) t.stop();
      this.outageReported = false;
    }
    const allDownSince = running.length && running.every((t) => t.state === "down" && t.downSince !== null) ? Math.max(...running.map((t) => t.downSince!)) : null;
    if (allDownSince === null) {
      if (running.some((t) => t.state === "up")) this.outageReported = false;
      if (this.downTimer !== null) this.host.clock.clearTimer(this.downTimer);
      this.downTimer = null;
      return;
    }
    const elapsed = now - allDownSince;
    if (elapsed > DOWN_LIMIT_MS) {
      if (!this.outageReported) {
        this.outageReported = true;
        this.host.warn(6105, `every command transport has been down for more than 60 s (${running.map((t) => `${t.type}: ${t.lastError ?? "down"}`).join(", ")})`);
      }
      const next = this.transports.find((t) => t.fallback && !t.running);
      if (next) {
        this.host.log("info", `command channel: ${next.type} takes over (fallback)`);
        next.start();
      }
    }
    if (this.downTimer !== null) this.host.clock.clearTimer(this.downTimer);
    this.downTimer = this.host.clock.setTimer(() => {
      this.downTimer = null;
      this.evaluate();
    }, Math.max(1, DOWN_LIMIT_MS + 1 - elapsed));
  }

  // ------------------------------------------------------------------ acks

  /** Sends one batch: HTTP ackUrl when set, else the connected WebSocket; null when no route exists now. */
  private sendBatch(batch: AckBatch): Promise<SendOutcome> | null {
    const cfg = this.cfg();
    if (typeof cfg.ackUrl === "string" && cfg.ackUrl.length > 0) return this.postAcks(batch, cfg.ackUrl);
    const ws = this.transports.find((t) => t.type === "websocket" && t.state === "up");
    if (!ws) return null;
    return new Promise<SendOutcome>((resolve) => {
      this.wsPending.set(batch.batchId, resolve);
      if (!ws.sendAcks(batch)) {
        this.wsPending.delete(batch.batchId);
        resolve({ ok: false, reason: "WebSocket not writable" });
      }
    });
  }

  private async postAcks(batch: AckBatch, ackUrl: string): Promise<SendOutcome> {
    const cfg = this.cfg();
    {
      const first = Array.isArray(cfg.transports) ? (cfg.transports as unknown[]).find(isPlainObject) : undefined;
      const headers = await this.host.expandHeaders(isPlainObject(first) && isPlainObject(first.headers) ? (first.headers as Record<string, string>) : {}, "command", false).catch(() => ({}));
      const url = await this.host.expandUrl(ackUrl, "command").catch(() => ackUrl);
      try {
        const r = await this.host.http.fetch({ url, method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ acks: batch.acks }), purpose: "ack", timeoutMs: 15000 });
        if (r.status >= 200 && r.status < 300) return { ok: true };
        const ra = Number(r.headers["retry-after"]);
        return { ok: false, reason: `HTTP ${r.status}`, ...(Number.isFinite(ra) && ra > 0 ? { retryAfterMs: ra * 1000 } : {}) };
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
      }
    }
  }

  private queueAck(h: EnvelopeHeader, status: AckStatus, reason: string | null, details: JsonObject | null, ackReq: { required: boolean; levels: string[] } | null): void {
    const negative = status === "rejected" || status === "expired" || status === "failed";
    if (!negative) {
      if (!ackReq?.required || !ackReq.levels.includes(status)) return;
      const k = `${h.issuer}|${h.seq}|${status}`;
      if ((status === "displayed" || status === "completed") && this.sentPositive.has(k)) return;
      this.sentPositive.add(k);
    }
    const ack: Ack = { cmdId: h.id, issuer: h.issuer, seq: h.seq, deviceId: this.host.deviceId, status, reason, ts: isoMillis(this.host.clock.wallNow()), details };
    this.host.onAck?.(deepClone(ack) as unknown as JsonObject);
    void this.acks.add(ack);
  }

  private ackRequest(env: Record<string, unknown>): { required: boolean; levels: string[] } {
    const a = isPlainObject(env.ack) ? env.ack : {};
    return { required: a.required === true, levels: Array.isArray(a.levels) ? a.levels.filter((x): x is string => typeof x === "string") : ["received"] };
  }

  /** Overlay lifecycle → displayed / completed / expired / failed acks of the command that created it. */
  itemEvent(origin: ItemOrigin, ev: ItemEvent): void {
    if (origin.commandId === null || origin.issuer === null || origin.commandSeq === null) return;
    const h: EnvelopeHeader = { id: origin.commandId, issuer: origin.issuer, seq: origin.commandSeq };
    switch (ev.type) {
      case "displayed":
        this.queueAck(h, "displayed", null, { instance: ev.instance }, origin.ack);
        return;
      case "completed":
        this.queueAck(h, "completed", null, { instance: ev.instance }, origin.ack);
        return;
      case "expired":
        this.queueAck(h, "expired", "expired", { code: 6002 }, origin.ack);
        return;
      case "failed":
        this.queueAck(h, "failed", ev.reason, { code: ev.code, message: ev.message }, origin.ack);
        return;
      default:
        return;
    }
  }

  // ------------------------------------------------------------------ verification (§S12.2)

  /** Processes one envelope from a transport (every step of §S12.2). */
  deliver(raw: unknown, transport: TransportType): Promise<void> {
    const p = this.chain.then(() => this.verify(raw, transport));
    this.chain = p.catch(() => undefined);
    return p;
  }

  private reject(h: EnvelopeHeader, env: Record<string, unknown> | null, transport: TransportType, code: number, reason: string, message: string): void {
    const type = env && typeof env.type === "string" ? env.type : null;
    this.host.warn(code, `command ${h.id} from ${h.issuer} (seq ${h.seq}) rejected: ${message}`, reason);
    this.host.emit("command:rejected", { reason, code, id: h.id, issuer: h.issuer, seq: h.seq, type, transport });
    this.host.analytics("command_rejected", { channel: "command", transport, command_id: h.id, issuer: h.issuer, seq: h.seq, type, code, reason: analyticsRejectReason(reason), subscriber_id_hash: this.host.subscriberIdHash() });
    this.queueAck(h, "rejected", reason, { code, message }, null);
  }

  private async verify(raw: unknown, transport: TransportType): Promise<void> {
    if (this.destroyed) return;
    const header = parseableHeader(raw);
    if (!header) {
      this.unparseable++;
      this.host.log("warn", `unparseable command message from ${transport} ignored (${this.unparseable} so far)`);
      return;
    }
    const env = raw as Record<string, unknown>;
    // Step 1: schema and version.
    const s1 = checkEnvelope(env, this.host.overlaysConfig());
    if (!s1.ok) {
      this.reject(header, env, transport, 6107, s1.reason, s1.message);
      return;
    }
    const type = env.type as string;
    const receivedMono = this.host.clock.now();
    this.host.emit("command:received", { id: header.id, issuer: header.issuer, seq: header.seq, type, transport });
    this.host.analytics("command_received", { command_id: header.id, issuer: header.issuer, seq: header.seq, type, transport, subscriber_id_hash: this.host.subscriberIdHash() });
    // Step 2: signature.
    const cfg = this.cfg();
    const mustSign = cfg.requireSignature !== false || /^(player|device|config)\./.test(type);
    let sigKid: string | null = null;
    if (typeof env.sig === "string") {
      await this.host.keys.ready();
      const chk = await this.host.keys.verify(env.sig, signedPayloadOf(env));
      if (!chk.ok) {
        this.reject(header, env, transport, 6101, chk.reason, chk.message);
        return;
      }
      // Step 3: key authorisation.
      const privileged = isPrivilegedType(type, env.payload);
      if (!keyAuthorises(chk.key, "command", { tenant: this.host.tenant(), issuer: header.issuer, type, privileged })) {
        this.reject(header, env, transport, 6101, "key-not-authorised", `kid ${chk.kid} does not authorise ${type} for issuer ${header.issuer} and tenant ${String(this.host.tenant())}`);
        return;
      }
      sigKid = chk.kid;
    } else if (mustSign) {
      this.reject(header, env, transport, 6101, "signature-missing", `${type} needs a signature`);
      return;
    }
    await this.fromStepFour({ env, header, type, transport, sigKid, receivedMono }, false);
  }

  /** Steps 4–8; `released` is true when a held command reaches notBefore. */
  private async fromStepFour(v: Verified, released: boolean): Promise<void> {
    const { env, header, type, transport } = v;
    const cfg = this.cfg();
    const skewMs = (typeof cfg.maxClockSkewSec === "number" ? cfg.maxClockSkewSec : 300) * 1000;
    const now = this.host.clock.wallNow();
    const ackReq = this.ackRequest(env);
    if (parseUtc(env.issuedAt as string) > now + skewMs) {
      this.reject(header, env, transport, 6102, "issued-in-future", `issuedAt ${String(env.issuedAt)} is later than now + ${skewMs / 1000} s`);
      return;
    }
    if (parseUtc(env.expiresAt as string) <= now) {
      if (released) {
        this.host.warn(6102, `held command ${header.id} expired before notBefore was reached`, "expired");
        this.queueAck(header, "expired", "expired", { code: 6102 }, ackReq);
      } else this.reject(header, env, transport, 6102, "expired", `expiresAt ${String(env.expiresAt)} has passed`);
      return;
    }
    const nb = typeof env.notBefore === "string" ? parseUtc(env.notBefore) : null;
    if (nb !== null && nb > now + skewMs) {
      if (await this.held.add({ envelope: env, transport, sigKid: v.sigKid, notBefore: nb })) {
        this.queueAck(header, "received", null, null, ackReq);
        this.armHeld(env, transport, v.sigKid, nb);
        this.host.log("info", `command ${header.id} held until ${String(env.notBefore)}`);
      }
      return;
    }
    // Step 5: per-issuer ordering.
    const led = await this.ledger.check(header.issuer, header.seq);
    if (led === "replayed") {
      this.reject(header, env, transport, 6103, "replayed", `seq ${header.seq} of ${header.issuer} was already accepted`);
      return;
    }
    if (led === "outside-window") {
      this.reject(header, env, transport, 6102, "outside-window", `seq ${header.seq} of ${header.issuer} is outside the 1024-command window`);
      return;
    }
    await this.ledger.record(header.issuer, header.seq);
    // Step 6: target (silent).
    const why = targetMismatch(normaliseTarget(env.target), this.host.targetFacts(), header.id);
    if (why) {
      this.host.log("debug", `command ${header.id} not targeted at this device (${why})`);
      this.queueAck(header, "rejected", "not-targeted", null, null);
      return;
    }
    // Step 7: allowed types.
    const allowed = Array.isArray(cfg.allowedTypes) ? (cfg.allowedTypes as unknown[]) : DEFAULT_ALLOWED;
    if (!allowedTypeMatches(allowed, type)) {
      this.reject(header, env, transport, 6104, "type-not-allowed", `${type} is not in commands.allowedTypes`);
      return;
    }
    // A held command was acked received when it was held (step 4).
    if (!released) this.queueAck(header, "received", null, null, ackReq);
    // Step 8: dispatch.
    await this.dispatch({ ...v, receivedMono: released ? this.host.clock.now() : v.receivedMono }, ackReq);
  }

  private armHeld(env: Record<string, unknown>, transport: TransportType, sigKid: string | null, notBefore: number): void {
    const h = parseableHeader(env);
    if (!h) return;
    const key = `${h.issuer}|${h.seq}`;
    if (this.heldTimers.has(key)) return;
    const t = this.host.clock.setTimer(() => {
      this.heldTimers.delete(key);
      const p = this.chain.then(async () => {
        await this.held.remove(h.issuer, h.seq);
        await this.fromStepFour({ env, header: h, type: String(env.type), transport, sigKid, receivedMono: this.host.clock.now() }, true);
      });
      this.chain = p.catch(() => undefined);
    }, Math.max(0, notBefore - this.host.clock.wallNow()));
    this.heldTimers.set(key, t);
  }

  private async dispatch(v: Verified, ackReq: { required: boolean; levels: string[] }): Promise<void> {
    const { env, header, type } = v;
    let details: JsonObject | null = null;
    try {
      const r = await this.run(v, ackReq);
      details = r ?? null;
    } catch (e) {
      const f = e instanceof HandlerFailure ? e : new HandlerFailure(6106, "handler-failed", e instanceof Error ? e.message : String(e));
      this.host.warn(f.code, `command ${header.id} (${type}) ${f.status}: ${f.message}`, f.reason);
      this.queueAck(header, f.status, f.reason, { code: f.code, message: f.message }, ackReq);
      this.host.analytics("command_executed", { command_id: header.id, issuer: header.issuer, seq: header.seq, type, status: "failed", code: f.code, latency_ms: Math.round(this.host.clock.now() - v.receivedMono), subscriber_id_hash: this.host.subscriberIdHash() });
      return;
    }
    this.queueAck(header, "executed", null, details, ackReq);
    this.host.analytics("command_executed", { command_id: header.id, issuer: header.issuer, seq: header.seq, type, status: "executed", latency_ms: Math.round(this.host.clock.now() - v.receivedMono), subscriber_id_hash: this.host.subscriberIdHash() });
    void env;
  }

  private origin(v: Verified, ackReq: { required: boolean; levels: string[] }): ItemOrigin {
    return { namespace: `command:${v.header.issuer}`, issuer: v.header.issuer, commandSeq: v.header.seq, commandId: v.header.id, commandType: v.type, sigKid: v.sigKid, ack: ackReq };
  }

  /** Validates and schedules an overlay for a command (overlay.show, message.forced, emergency.alert). */
  private async showOverlay(v: Verified, ackReq: { required: boolean; levels: string[] }, cmd: Record<string, unknown>): Promise<void> {
    const sched = this.host.scheduler;
    const val = validateOverlay(cmd, { defaultScope: "global", overlaysConfig: this.host.overlaysConfig() });
    if (!val.ok) throw new HandlerFailure(6004, "overlay-invalid", val.message);
    const ov = val.overlay;
    if (ov.kind === "fingerprint" && ov.content.text !== null) {
      const fp = isPlainObject(this.host.overlaysConfig().fingerprint) ? (this.host.overlaysConfig().fingerprint as Record<string, unknown>) : {};
      const min = typeof fp.minChars === "number" ? fp.minChars : 8;
      const text = await this.host.resolveOverlayText(ov.content.text, ov.id, 1).catch(() => null);
      if (text !== null && codePointLength(text) < min) throw new HandlerFailure(6006, "fingerprint-too-short", `fingerprint text has ${codePointLength(text)} characters, fewer than ${min}`);
    }
    if (ov.kind === "emergency" && isPlainObject(this.host.overlaysConfig().emergency) && (this.host.overlaysConfig().emergency as Record<string, unknown>).enabled === false) {
      throw new HandlerFailure(6004, "emergency-disabled", "overlays.emergency.enabled is false");
    }
    for (const w of val.warnings) this.host.warn(w.code, w.message, w.reason);
    const r = sched.accept(ov, "command", this.origin(v, ackReq));
    if (r === "expired") throw new HandlerFailure(6002, "expired", `overlay ${ov.id} has expired`, "expired");
  }

  private async run(v: Verified, ackReq: { required: boolean; levels: string[] }): Promise<JsonObject | null> {
    const { env, header, type } = v;
    const p = (isPlainObject(env.payload) ? env.payload : {}) as Record<string, unknown>;
    const ns = `command:${header.issuer}`;
    const sched = this.host.scheduler;
    if (VENDOR_RE.test(type)) {
      const fn = this.handlers.get(type);
      if (!fn) throw new HandlerFailure(6106, "unsupported-type", `no handler is registered for ${type}`);
      const out = await fn(Object.freeze(deepClone(env)) as JsonObject);
      return isPlainObject(out) ? (deepClone(out) as JsonObject) : null;
    }
    if (!BUILT_IN.has(type)) throw new HandlerFailure(6106, "unsupported-type", `${type} has no handler in this package`);
    switch (type) {
      case "overlay.show":
        await this.showOverlay(v, ackReq, p);
        return null;
      case "overlay.update": {
        const id = String(p.id);
        const cur = sched.current(ns, id);
        if (!cur) throw new HandlerFailure(6004, "overlay-not-found", `no overlay ${id} of ${header.issuer}`);
        const merged = mergePatch(cur.raw, p.patch) as Record<string, unknown>;
        const val = validateOverlay(merged, { defaultScope: "global", overlaysConfig: this.host.overlaysConfig() });
        if (!val.ok) throw new HandlerFailure(6004, "overlay-invalid", val.message);
        if (val.overlay.id !== cur.id || val.overlay.kind !== cur.kind) throw new HandlerFailure(6004, "overlay-invalid", "an update must keep id and kind");
        for (const w of val.warnings) this.host.warn(w.code, w.message, w.reason);
        sched.update(ns, val.overlay);
        return null;
      }
      case "overlay.hide":
        if (!sched.hide(String(p.id), ns, "removed")) throw new HandlerFailure(6004, "overlay-not-found", `no overlay ${String(p.id)} of ${header.issuer}`);
        return null;
      case "overlay.clear": {
        const filter: { layer?: string; kind?: string } = {};
        if (typeof p.layer === "string") filter.layer = p.layer;
        if (typeof p.kind === "string") filter.kind = p.kind;
        sched.clearNamespace(ns, filter, "removed");
        return null;
      }
      case "message.mail": {
        const m: InboxMessage = {
          id: String(p.id), issuer: header.issuer, subject: String(p.subject), body: String(p.body), lang: typeof p.lang === "string" ? p.lang : null,
          priority: typeof p.priority === "number" ? p.priority : 50, receivedAt: isoMillis(this.host.clock.wallNow()), expiresAt: typeof p.expiresAt === "string" ? p.expiresAt : null,
          read: false, command: { id: header.id, seq: header.seq, ack: ackReq, displayedSent: false },
        };
        if (m.expiresAt !== null && parseUtc(m.expiresAt) <= this.host.clock.wallNow()) throw new HandlerFailure(6102, "expired", `message ${m.id} has expired`, "expired");
        await this.inbox.store(m);
        return null;
      }
      case "message.forced": {
        const cmd: Record<string, unknown> = {
          id: typeof p.id === "string" ? p.id : header.id,
          kind: "forced-message",
          scope: "global",
          timing: { start: "now", ...(typeof p.expiresAt === "string" ? { expiresAt: p.expiresAt } : {}) },
          content: { text: p.text, ...(typeof p.lang === "string" ? { lang: p.lang } : {}), ...(typeof p.dir === "string" ? { dir: p.dir } : {}), ...(typeof p.ackLabel === "string" ? { ackLabel: p.ackLabel } : {}) },
          layout: { mode: "preset", preset: "center" },
          behavior: { layer: "forced", requireAck: true, modal: p.modal === "app" ? "app" : "player", pausePlayback: p.pausePlayback === true, persistAcrossUi: p.modal === "app" },
          meta: { issuer: header.issuer },
        };
        await this.showOverlay(v, ackReq, cmd);
        return null;
      }
      case "emergency.alert": {
        const cmd: Record<string, unknown> = {
          id: typeof p.id === "string" ? p.id : header.id,
          kind: "emergency",
          scope: "global",
          timing: { start: "now", expiresAt: p.expiresAt },
          content: { text: p.text, ...(typeof p.lang === "string" ? { lang: p.lang } : {}) },
          style: { color: "#FFFFFF", opacity: 1, background: { color: "#B00020", opacity: 1, fullWidth: true } },
          layout: { anchor: "screen", mode: "preset", preset: "top-center", safeArea: "action" },
          behavior: { layer: "emergency", priority: 100, preempt: true, persistAcrossContent: true, persistAcrossUi: true },
          meta: { issuer: header.issuer, severity: String(p.severity), area: String(p.area) },
        };
        await this.showOverlay(v, ackReq, cmd);
        const tune = isPlainObject(p.tuneTo) ? p.tuneTo : null;
        if (tune && typeof tune.url === "string") await this.host.tune(tune.url, typeof tune.returnAfterSec === "number" ? tune.returnAfterSec : null);
        else if (tune) this.host.log("warn", `emergency.alert tuneTo.channelId ${String(tune.channelId)} needs a channel lineup (LiveTvApi); not tuned`);
        return null;
      }
      case "player.stop":
        await this.host.stop(String(p.reason), typeof p.message === "string" ? p.message : null);
        return null;
      case "player.reload":
        if (!(await this.host.reload())) throw new HandlerFailure(6106, "no-source", "player.reload without a loaded source");
        return null;
      case "device.block": {
        const b: DeviceBlock = {
          reason: String(p.reason), message: String(p.message), lang: typeof p.lang === "string" ? p.lang : null,
          until: typeof p.until === "string" ? p.until : null, issuer: header.issuer, commandId: header.id, since: isoMillis(this.host.clock.wallNow()),
        };
        await this.blocks.set(b);
        this.setBlock(b, true);
        return null;
      }
      case "device.unblock":
        await this.blocks.set(null);
        this.setBlock(null, true);
        return null;
      case "config.refresh": {
        const r = await this.host.refreshConfig();
        return { updated: r.updated };
      }
      case "logs.upload": {
        const opts: { since?: string; level?: string; ticket?: string; commandId?: string } = { commandId: header.id };
        if (typeof p.since === "string") opts.since = p.since;
        if (typeof p.level === "string") opts.level = p.level;
        if (typeof p.ticket === "string") opts.ticket = p.ticket;
        try {
          const r = await this.host.uploadLogs(opts);
          return { ticket: r.ticketId };
        } catch (e) {
          const code = typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 6106;
          throw new HandlerFailure(code, "handler-failed", e instanceof Error ? e.message : String(e));
        }
      }
      case "ping":
        return null;
      default:
        throw new HandlerFailure(6106, "unsupported-type", `${type} has no handler in this package`);
    }
  }

  private setBlock(b: DeviceBlock | null, fresh: boolean): void {
    this.block = b;
    if (this.blockTimer !== null) this.host.clock.clearTimer(this.blockTimer);
    this.blockTimer = null;
    if (b && b.until !== null) {
      this.blockTimer = this.host.clock.setTimer(() => {
        this.blockTimer = null;
        void this.blocks.set(null).then(() => this.setBlock(null, true));
      }, Math.max(0, parseUtc(b.until) - this.host.clock.wallNow()));
    }
    this.host.applyBlock(b, fresh);
  }

  // ------------------------------------------------------------------ public API (CommandApi)

  registerHandler(type: string, fn: CommandHandler): () => void {
    if (!VENDOR_RE.test(type)) throw new Error(`registerHandler() takes vendor types x-<vendor>.<name>; ${type} is not one`);
    if (typeof fn !== "function") throw new Error("registerHandler() needs a function");
    this.handlers.set(type, fn);
    return () => {
      if (this.handlers.get(type) === fn) this.handlers.delete(type);
    };
  }

  async getInbox(): Promise<JsonObject[]> {
    return (await this.inbox.messages()).map((m) => ({
      id: m.id, issuer: m.issuer, subject: m.subject, body: m.body, lang: m.lang, priority: m.priority, receivedAt: m.receivedAt, expiresAt: m.expiresAt, read: m.read,
    }));
  }

  /** Marks a message read; the first time, a requested displayed ack is sent (the viewer opened it). */
  async markRead(id: string): Promise<boolean> {
    const m = await this.inbox.find(id);
    if (!m) return false;
    if (!m.read) {
      m.read = true;
      if (!m.command.displayedSent) {
        m.command.displayedSent = true;
        this.queueAck({ id: m.command.id, issuer: m.issuer, seq: m.command.seq }, "displayed", null, null, m.command.ack);
      }
      await this.inbox.update(m);
    }
    return true;
  }

  async deleteMessage(id: string): Promise<boolean> {
    return this.inbox.remove(id);
  }

  status(): JsonObject {
    return {
      enabled: this.cfg().enabled === true,
      connected: this.transports.some((t) => t.state === "up"),
      transports: this.transports.map((t) => t.describe()) as JsonValue,
      pendingAcks: this.acks.size,
      held: this.heldTimers.size,
      blocked: this.block ? { reason: this.block.reason, message: this.block.message, until: this.block.until } : null,
      unparseable: this.unparseable,
    };
  }
}
