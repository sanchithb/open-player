/**
 * Concurrency and entitlement heartbeat (§S6.7, schemas/drm/drm-heartbeat-*.schema.json).
 *
 * When drm.concurrency.heartbeatUrl is set, the first heartbeat is sent when playback starts (the first `playing`
 * of a load), then after min(intervalSec, ttlSec of the last answer) while the player is playing, paused, buffering
 * or seeking; it stops at unload, at the end of the media and on fatal errors.
 *
 * Request: POST JSON `{session_id, device_id, user_id, content_id, state, position_s, ts}` (+ `device_mac` only
 * under in-trai-sch10, which browsers cannot read), `Authorization: Bearer <token>` from the `drm` token provider
 * when the host registered one (purpose `heartbeat`). user_id follows identity.hash: client → sha256 hex of
 * `salt:id` (or of the id without a salt), server and none → the raw id (config.schema.json identity.hash).
 *
 * Answers: `allow: true` schedules the next heartbeat; a non-null fingerprintToken replaces ${wm.token};
 * `allow: false` applies onDenied — stop-with-message: fatal 4020; pause: the player pauses and 4020 is raised
 * recoverable; log: 4020 is raised as a warning — and emits concurrency_denied (compliance class). A network error,
 * a non-2xx status or an answer that does not parse is a failed heartbeat: heartbeats continue at intervalSec, and
 * when offlineGraceSec has passed since the first failure of a run of failures, fatal 4021 stops playback. A
 * successful heartbeat ends the run.
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import type { JsonObject } from "../types.js";
import { utf8Encode } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";
import { utf8 } from "./formats.js";

export interface HeartbeatDeps {
  clock: Clock;
  /** drm.concurrency (merged with Source.drm), read at start(). */
  settings(): Record<string, unknown>;
  /** Fields of the request that come from the player. */
  facts(): { sessionId: string | null; deviceId: string; userId: string | null; contentId: string | null; state: string; positionSec: number | null; ts: string };
  /** Expands the URL template (§S4.5) and calls the drm token provider; throws for 7004/7009. */
  build(urlTemplate: string): Promise<{ url: string; authorization: string | null }>;
  send(r: { url: string; headers: Record<string, string>; body: Uint8Array; timeoutMs: number }): Promise<{ status: number; body: Uint8Array }>;
  onToken(token: string): void;
  /** allow: false with the action taken and the server message (null → the localised error.concurrency text). */
  onDenied(action: "stop-with-message" | "pause" | "log", message: string | null): void;
  /** The offline grace expired (4021). */
  onLost(sinceFirstFailureMs: number): void;
  log(level: "debug" | "info" | "warn", message: string, data?: JsonObject): void;
}

const HEARTBEAT_TIMEOUT_MS = 10000;

export class ConcurrencyHeartbeat {
  private timer: TimerHandle | null = null;
  private running = false;
  private firstFailure: number | null = null;
  private generation = 0;

  constructor(private readonly d: HeartbeatDeps) {}

  get active(): boolean {
    return this.running;
  }

  /** Starts the schedule (first heartbeat now) when a heartbeat URL is configured. */
  start(): void {
    const s = this.d.settings();
    if (this.running || typeof s.heartbeatUrl !== "string" || s.heartbeatUrl.length === 0) return;
    this.running = true;
    this.firstFailure = null;
    const gen = ++this.generation;
    this.schedule(0, gen);
  }

  stop(): void {
    this.running = false;
    this.generation++;
    if (this.timer !== null) this.d.clock.clearTimer(this.timer);
    this.timer = null;
  }

  private schedule(ms: number, gen: number): void {
    if (this.timer !== null) this.d.clock.clearTimer(this.timer);
    this.timer = this.d.clock.setTimer(() => {
      this.timer = null;
      void this.beat(gen);
    }, ms);
  }

  private async beat(gen: number): Promise<void> {
    if (!this.running || gen !== this.generation) return;
    const s = this.d.settings();
    const interval = (typeof s.intervalSec === "number" && s.intervalSec > 0 ? s.intervalSec : 60) * 1000;
    const grace = (typeof s.offlineGraceSec === "number" && s.offlineGraceSec >= 0 ? s.offlineGraceSec : 300) * 1000;
    const onDenied = s.onDenied === "pause" || s.onDenied === "log" ? s.onDenied : "stop-with-message";
    const f = this.d.facts();
    const body: JsonObject = { session_id: f.sessionId, device_id: f.deviceId, user_id: f.userId, content_id: f.contentId, state: f.state, position_s: f.positionSec, ts: f.ts };
    let answer: { allow: boolean; ttlSec: number; message: string | null; fingerprintToken: string | null } | null = null;
    try {
      const b = await this.d.build(String(s.heartbeatUrl));
      if (!this.running || gen !== this.generation) return;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (b.authorization) headers.Authorization = b.authorization;
      const r = await this.d.send({ url: b.url, headers, body: utf8Encode(JSON.stringify(body)), timeoutMs: HEARTBEAT_TIMEOUT_MS });
      if (r.status >= 200 && r.status <= 299) {
        const doc = JSON.parse(utf8(r.body)) as unknown;
        if (isPlainObject(doc) && typeof doc.allow === "boolean") {
          answer = {
            allow: doc.allow,
            ttlSec: typeof doc.ttlSec === "number" && doc.ttlSec >= 1 ? doc.ttlSec : interval / 1000,
            message: typeof doc.message === "string" ? doc.message : null,
            fingerprintToken: typeof doc.fingerprintToken === "string" ? doc.fingerprintToken : null,
          };
        }
      } else {
        this.d.log("warn", `heartbeat answered ${r.status}`, { status: r.status });
      }
    } catch (e) {
      this.d.log("warn", `heartbeat failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!this.running || gen !== this.generation) return;
    const now = this.d.clock.now();
    if (!answer) {
      if (this.firstFailure === null) this.firstFailure = now;
      const since = now - this.firstFailure;
      if (since >= grace) {
        this.stop();
        this.d.onLost(since);
        return;
      }
      this.schedule(Math.min(interval, grace - since), gen);
      return;
    }
    this.firstFailure = null;
    if (answer.fingerprintToken !== null) this.d.onToken(answer.fingerprintToken);
    if (!answer.allow) {
      if (onDenied !== "log") this.stop();
      this.d.onDenied(onDenied, answer.message);
      if (onDenied === "log") this.schedule(Math.min(interval, answer.ttlSec * 1000), gen);
      return;
    }
    this.schedule(Math.min(interval, answer.ttlSec * 1000), gen);
  }
}
