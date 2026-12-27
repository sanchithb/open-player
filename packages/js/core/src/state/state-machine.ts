/**
 * Playback state machine (§S3, Appendix C4): the single writer of `statechange` (rule 8).
 *
 * Inputs are the public API calls (load, play, pause, seek, unload, destroy), normalised engine events (§S5)
 * tagged with the generation of the load() that produced them (rule 14), and timers on an injected clock
 * (debounce, rule 2; stall watchdog, rule 3).
 *
 * Event order for one transition (chosen so that event sequences are identical on every platform): first
 * the events that describe what ended (`firstframe`, `bufferingend`, `seeked`, `stall:recovered`), then
 * `statechange`, then the events that describe what began (`loadstart`, `loaded`, `buffering`, `playing`,
 * `pause`, `seeking`, `ended`, `unloaded`, `destroyed`, `error`). `play {intent}` is emitted when a play
 * intent is registered (play() call, or autoplay at load()), before any resulting transition.
 *
 * Further rules made exact here (proposed spec text in conformance/README.md "Spec decisions"):
 *  - With playback.autoplay the play intent is registered at load() (intent "auto"), so isStarting is true
 *    from load() and startup time includes manifest loading (§S10.4 waterfall).
 *  - loading → ready needs both `manifestloaded` and `tracks` of the current generation.
 *  - Startup ends at the engine's `firstframe`; a position advance during startup buffering counts as the
 *    first frame when the engine did not report one.
 *  - Leaving `buffering` (cause rebuffer or seek) needs a position advance (rule 2); the engine `playing`
 *    event alone only clears the waiting flag.
 *  - paused → play(): `buffering` (startup when the first frame has not been shown, otherwise rebuffer)
 *    when the engine reported `waiting` after the last position advance, otherwise `playing` at once.
 *  - pause() while a play() is pending rejects that play() with 9009 (the intent was superseded).
 *  - Stall ladder (rule 3): each watchdog expiry without progress performs the next step — gap-jump, nudge,
 *    reload-segment, reset-pipeline (repeated if more recoveries are allowed) — reported as
 *    `stall:recovery {step, attempt}`; progress reports `stall:recovered {step, attempts}`; the expiry after
 *    stallMaxRecoveries steps raises fatal 3005. With the defaults (2000 ms, 3) a stall that starts at t
 *    is detected at t+2000 and becomes fatal at t+8000.
 *  - play() in `ended` restarts from 0: engine seek(0) + play(), state `buffering` with cause "seek", left at
 *    the first position advance; no seeking/seeked events are emitted for the implicit seek.
 *  - A fatal error stops the engine (unload), rejects pending promises with the error and discards later
 *    events of that generation.
 *  - The analytics session ends with reason "zap" when the new source and the current one both carry a
 *    channelId and they differ, otherwise "unload" (rule 10).
 *  - API rejections (9009, 9010) are reported only through the rejected promise or thrown error, never as
 *    `warning`/`error` events.
 */
import type { Clock, TimerHandle } from "../clock/virtual-clock.js";
import type { ErrorExtras, OpenPlayerError } from "../errors/error.js";
import type { JsonObject, JsonValue, PlayerState } from "../types.js";
import { deepClone, isPlainObject } from "../util/json.js";

export type BufferingCause = "startup" | "seek" | "rebuffer";
export type RecoveryStep = "gap-jump" | "nudge" | "reload-segment" | "reset-pipeline";
export const RECOVERY_LADDER: readonly RecoveryStep[] = ["gap-jump", "nudge", "reload-segment", "reset-pipeline"];
export type SessionEndReason = "unload" | "zap" | "destroy" | "error" | "ended";

/** Commands the state machine sends to the engine adapter (§S5). */
export interface EngineControl {
  load(req: { source: unknown; startPosition: number | null; generation: number }): void;
  play(): void;
  pause(): void;
  seek(position: number, mode: "accurate" | "fast"): void;
  recover(step: RecoveryStep, attempt: number): void;
  unload(): void;
}

export interface StateMachineSettings {
  autoplay: boolean;
  stallWatchdogMs: number;
  stallMaxRecoveries: number;
  /** playback.startPosition (overridden by Source.startPosition and by seek() before ready). */
  startPosition: number | null;
}

export interface StateMachineOptions {
  clock: Clock;
  engine: EngineControl;
  emit: (type: string, data: JsonObject) => void;
  settings: () => StateMachineSettings;
  /**
   * Builds an error. `callSession` is given when the error rejects an API call: the session that was current when
   * the call was made (for load(), the session it started), which the error carries instead of the current one (§S13.1).
   */
  makeError: (code: number, extras?: ErrorExtras, callSession?: string | null) => OpenPlayerError;
  /** The session current now; captured when load(), play() and seek() are called. */
  callSession?: () => string | null;
  /** Called once per generation at the first `firstframe` (or synthesised first frame). */
  onFirstFrame?: (generation: number) => void;
  onSourceEnd?: (reason: SessionEndReason, generation: number) => void;
  log?: (message: string, data?: JsonObject) => void;
  /** Rule 2 debounce, 200 ms. */
  debounceMs?: number;
}

export interface StateSnapshot {
  state: PlayerState;
  context: "content" | "ad";
  isStarting: boolean;
  position: number;
  generation: number;
}

class Deferred {
  readonly promise: Promise<void>;
  resolve!: () => void;
  reject!: (e: unknown) => void;
  /** Session current when the call was made (undefined when the host gives no session supplier). */
  readonly session: string | null | undefined;
  constructor(session?: string | null) {
    this.session = session;
    this.promise = new Promise<void>((res, rej) => {
      this.resolve = res;
      this.reject = rej;
    });
    this.promise.catch(() => undefined);
  }
}

const num = (v: unknown, fallback = NaN): number => (typeof v === "number" ? v : fallback);

export class PlaybackStateMachine {
  private st: PlayerState = "idle";
  private ctx: "content" | "ad" = "content";
  private starting = false;
  private gen = 0;
  private accepting = false;
  private channelId: string | null = null;
  private playIntent = false;
  private playIntentAt = 0;
  private engineWaiting = false;
  private pos = 0;
  private duration = NaN;
  private live = false;
  private lastAdvanceAt = 0;
  private manifest: Record<string, unknown> | null = null;
  private tracks: Record<string, unknown> | null = null;
  private startPosition: number | null = null;
  private engineStartPosition: number | null = null;
  private bufferingCause: BufferingCause | null = null;
  private bufferingSince = 0;
  private seekStartAt = 0;
  private pendingLoad: Deferred | null = null;
  private pendingPlays: Deferred[] = [];
  private pendingSeek: Deferred | null = null;
  private debounceTimer: TimerHandle | null = null;
  private watchdogTimer: TimerHandle | null = null;
  private recoveryAttempts = 0;
  private recovering = false;
  private lastStep: RecoveryStep | null = null;
  private firstFrameSeen = false;
  private readonly debounceMs: number;

  constructor(private readonly o: StateMachineOptions) {
    this.debounceMs = o.debounceMs ?? 200;
  }

  // ------------------------------------------------------------------ accessors

  get state(): PlayerState {
    return this.st;
  }
  get generation(): number {
    return this.gen;
  }
  get position(): number {
    return this.pos;
  }
  get isStarting(): boolean {
    return this.starting;
  }
  get firstFrameShown(): boolean {
    return this.firstFrameSeen;
  }
  getDuration(): number {
    return this.live ? Infinity : this.duration;
  }
  isLive(): boolean {
    return this.live;
  }
  snapshot(): StateSnapshot {
    return { state: this.st, context: this.ctx, isStarting: this.starting, position: this.pos, generation: this.gen };
  }

  // ------------------------------------------------------------------ helpers

  private now(): number {
    return this.o.clock.now();
  }

  private emit(type: string, data: JsonObject = {}): void {
    this.o.emit(type, data);
  }

  private setState(to: PlayerState): void {
    if (to === this.st) return;
    const from = this.st;
    this.st = to;
    this.emit("statechange", { from, to });
  }

  private err(code: number, message: string, callSession?: string | null): OpenPlayerError {
    return this.o.makeError(code, { message, position: this.pos }, callSession);
  }

  private isActive(): boolean {
    return this.st !== "idle" && this.st !== "stopped" && this.st !== "error" && this.st !== "destroyed";
  }

  private settings(): StateMachineSettings {
    return this.o.settings();
  }

  private cancelDebounce(): void {
    if (this.debounceTimer !== null) this.o.clock.clearTimer(this.debounceTimer);
    this.debounceTimer = null;
  }

  private cancelWatchdog(): void {
    if (this.watchdogTimer !== null) this.o.clock.clearTimer(this.watchdogTimer);
    this.watchdogTimer = null;
  }

  private cancelTimers(): void {
    this.cancelDebounce();
    this.cancelWatchdog();
    this.recovering = false;
  }

  private rejectPlays(e: (d: Deferred) => unknown): void {
    const plays = this.pendingPlays;
    this.pendingPlays = [];
    for (const d of plays) d.reject(e(d));
  }

  private rejectAll(e: (what: string, d: Deferred) => unknown): void {
    if (this.pendingLoad) {
      this.pendingLoad.reject(e("load", this.pendingLoad));
      this.pendingLoad = null;
    }
    this.rejectPlays((d) => e("play", d));
    if (this.pendingSeek) {
      this.pendingSeek.reject(e("seek", this.pendingSeek));
      this.pendingSeek = null;
    }
  }

  private registerIntent(intent: "auto" | "api" | "user"): void {
    this.playIntent = true;
    this.playIntentAt = this.now();
    this.starting = !this.firstFrameSeen;
    this.emit("play", { intent });
  }

  private clearIntent(rejectPending: boolean): void {
    this.playIntent = false;
    if (rejectPending) this.rejectPlays((d) => this.err(9009, "play() superseded by pause()", d.session));
  }

  private enterBuffering(cause: BufferingCause): void {
    this.bufferingCause = cause;
    this.bufferingSince = this.now();
    this.setState("buffering");
    this.emit("buffering", { cause });
  }

  private leaveBuffering(): void {
    if (this.bufferingCause === null) return;
    const cause = this.bufferingCause;
    this.bufferingCause = null;
    this.emit("bufferingend", { durationMs: this.now() - this.bufferingSince, cause });
  }

  private enterPlaying(): void {
    this.leaveBuffering();
    this.setState("playing");
    this.emit("playing", {});
    const plays = this.pendingPlays;
    this.pendingPlays = [];
    for (const d of plays) d.resolve();
    this.lastAdvanceAt = this.now();
    this.armWatchdog();
  }

  private resetSourceState(): void {
    this.cancelTimers();
    this.playIntent = false;
    this.starting = false;
    this.engineWaiting = false;
    this.pos = 0;
    this.duration = NaN;
    this.live = false;
    this.manifest = null;
    this.tracks = null;
    this.startPosition = null;
    this.engineStartPosition = null;
    this.bufferingCause = null;
    this.recoveryAttempts = 0;
    this.lastStep = null;
    this.firstFrameSeen = false;
    this.ctx = "content";
  }

  private doUnload(reason: SessionEndReason): void {
    const wasError = this.st === "error";
    this.cancelTimers();
    this.accepting = false;
    this.rejectAll((what, d) => this.err(9009, `${what} superseded by ${reason === "destroy" ? "destroy()" : reason === "zap" || reason === "unload" ? "unload()/load()" : "unload()"}`, d.session));
    if (!wasError) this.o.engine.unload();
    const gen = this.gen;
    this.resetSourceState();
    this.setState("stopped");
    this.emit("unloaded", {});
    if (!wasError) this.o.onSourceEnd?.(reason, gen);
  }

  private enterError(error: OpenPlayerError): void {
    const gen = this.gen;
    this.cancelTimers();
    this.accepting = false;
    this.o.engine.unload();
    this.rejectAll(() => error);
    this.playIntent = false;
    this.starting = false;
    this.bufferingCause = null;
    this.setState("error");
    this.emit("error", error.toJSON());
    this.o.onSourceEnd?.("error", gen);
  }

  // ------------------------------------------------------------------ API (§S2.1, §S3 rules 9–13)

  load(source: unknown): Promise<void> {
    if (this.st === "destroyed") return Promise.reject(this.err(9010, "load() on a destroyed player"));
    const src = isPlainObject(source) ? source : {};
    const newChannel = typeof src.channelId === "string" ? src.channelId : null;
    if (this.isActive()) this.doUnload(newChannel !== null && this.channelId !== null && newChannel !== this.channelId ? "zap" : "unload");
    this.resetSourceState();
    this.gen++;
    this.accepting = true;
    this.channelId = newChannel;
    const s = this.settings();
    const sp = typeof src.startPosition === "number" ? src.startPosition : s.startPosition;
    this.startPosition = typeof sp === "number" ? sp : null;
    this.engineStartPosition = this.startPosition;
    if (this.startPosition !== null) this.pos = this.startPosition;
    const d = new Deferred(this.o.callSession?.());
    this.pendingLoad = d;
    this.setState("loading");
    this.emit("loadstart", { source: deepClone(src) as JsonValue });
    if (s.autoplay) this.registerIntent("auto");
    this.o.engine.load({ source, startPosition: this.startPosition, generation: this.gen });
    return d.promise;
  }

  unload(): Promise<void> {
    if (this.st === "destroyed") return Promise.reject(this.err(9010, "unload() on a destroyed player"));
    if (this.st === "idle" || this.st === "stopped") return Promise.resolve();
    this.doUnload("unload");
    return Promise.resolve();
  }

  destroy(): Promise<void> {
    if (this.st === "destroyed") return Promise.resolve();
    if (this.st !== "idle" && this.st !== "stopped") this.doUnload("destroy");
    this.cancelTimers();
    this.accepting = false;
    this.setState("destroyed");
    this.emit("destroyed", {});
    return Promise.resolve();
  }

  /** play(); `intent` is reported in the `play` event (§S2.2): api for API calls, auto for automatic restarts. */
  play(intent: "api" | "auto" | "user" = "api"): Promise<void> {
    switch (this.st) {
      case "destroyed":
      case "idle":
      case "stopped":
      case "error":
        return Promise.reject(this.err(9010, `play() in state ${this.st}`));
      case "playing":
        return Promise.resolve();
      default:
        break;
    }
    const d = new Deferred(this.o.callSession?.());
    this.pendingPlays.push(d);
    switch (this.st) {
      case "loading":
        if (!this.playIntent) this.registerIntent(intent);
        break;
      case "ready":
        if (!this.playIntent) this.registerIntent(intent);
        this.startPlayback();
        break;
      case "buffering":
        break;
      case "paused":
        this.registerIntent(intent);
        this.o.engine.play();
        if (this.starting) this.enterBuffering("startup");
        else if (this.engineWaiting) this.enterBuffering("rebuffer");
        else this.enterPlaying();
        break;
      case "seeking":
        if (!this.playIntent) this.registerIntent(intent);
        break;
      case "ended":
        this.registerIntent(intent);
        this.pos = 0;
        this.engineWaiting = true;
        this.o.engine.seek(0, "accurate");
        this.o.engine.play();
        this.enterBuffering("seek");
        break;
      default:
        break;
    }
    return d.promise;
  }

  /** pause(); `reason` is reported in the `pause` event (§S2.2): api for API calls, command or system for player-initiated pauses. */
  pause(reason: string = "api"): void {
    switch (this.st) {
      case "destroyed":
        throw this.err(9010, "pause() on a destroyed player");
      case "loading":
      case "ready":
        if (this.playIntent) {
          this.clearIntent(true);
          this.starting = false;
          this.emit("pause", { reason });
        }
        return;
      case "playing":
        this.clearIntent(true);
        this.cancelTimers();
        this.o.engine.pause();
        this.setState("paused");
        this.emit("pause", { reason });
        return;
      case "buffering":
        this.clearIntent(true);
        this.cancelTimers();
        this.o.engine.pause();
        this.leaveBuffering();
        this.setState("paused");
        this.emit("pause", { reason });
        return;
      case "seeking":
        if (this.playIntent) {
          this.clearIntent(true);
          this.o.engine.pause();
          this.emit("pause", { reason });
        }
        return;
      default:
        return;
    }
  }

  seek(position: number, opts: { mode?: "accurate" | "fast"; reason?: string } = {}): Promise<void> {
    switch (this.st) {
      case "destroyed":
      case "idle":
      case "stopped":
      case "error":
        return Promise.reject(this.err(9010, `seek() in state ${this.st}`));
      case "loading":
      case "ready":
        this.startPosition = position;
        this.pos = position;
        return Promise.resolve();
      default:
        break;
    }
    if (this.pendingSeek) {
      this.pendingSeek.reject(this.err(9009, "seek() superseded by a later seek()", this.pendingSeek.session));
      this.pendingSeek = null;
    }
    if (this.st === "buffering") this.leaveBuffering();
    this.cancelTimers();
    const from = this.pos;
    this.seekStartAt = this.now();
    const d = new Deferred(this.o.callSession?.());
    this.pendingSeek = d;
    this.setState("seeking");
    this.emit("seeking", { from, to: position, method: opts.reason ?? "api" });
    this.o.engine.seek(position, opts.mode ?? "accurate");
    return d.promise;
  }

  togglePlay(): void {
    if (this.st === "playing" || ((this.st === "buffering" || this.st === "seeking" || this.st === "loading" || this.st === "ready") && this.playIntent)) this.pause();
    else void this.play().catch(() => undefined);
  }

  private startPlayback(): void {
    if (this.startPosition !== this.engineStartPosition && this.startPosition !== null) {
      this.o.engine.seek(this.startPosition, "accurate");
      this.engineStartPosition = this.startPosition;
    }
    this.o.engine.play();
    this.enterBuffering("startup");
  }

  // ------------------------------------------------------------------ engine events (§S5, rule 14)

  /** Feeds one normalised engine event. Returns false when the event was discarded (wrong generation). */
  handleEngineEvent(ev: Record<string, unknown>): boolean {
    const gen = typeof ev.generation === "number" ? ev.generation : this.gen;
    if (!this.accepting || gen !== this.gen) {
      this.o.log?.("engine event discarded", { type: String(ev.type), generation: gen, current: this.gen, accepting: this.accepting });
      return false;
    }
    switch (ev.type) {
      case "manifestloaded":
        this.manifest = ev;
        this.live = ev.isLive === true;
        this.duration = ev.durationSec === null || ev.durationSec === undefined ? (this.live ? Infinity : NaN) : num(ev.durationSec);
        this.maybeReady();
        break;
      case "tracks":
        this.tracks = ev;
        this.maybeReady();
        break;
      case "firstframe":
        this.onFirstFrame();
        break;
      case "timeupdate":
        this.onTimeUpdate(num(ev.position));
        break;
      case "waiting":
        this.onWaiting();
        break;
      case "playing":
        this.engineWaiting = false;
        this.cancelDebounce();
        break;
      case "paused":
        this.onEnginePaused();
        break;
      case "seeked":
        this.onSeeked(num(ev.position, this.pos));
        break;
      case "ended":
        this.onEnded();
        break;
      case "error":
        this.onEngineError(ev);
        break;
      default:
        break;
    }
    return true;
  }

  private maybeReady(): void {
    if (this.st !== "loading" || !this.manifest || !this.tracks) return;
    this.setState("ready");
    const t = this.tracks;
    const tracks: JsonObject = {
      video: (Array.isArray(t.video) ? deepClone(t.video) : []) as JsonValue,
      audio: (Array.isArray(t.audio) ? deepClone(t.audio) : []) as JsonValue,
      text: (Array.isArray(t.text) ? deepClone(t.text) : []) as JsonValue,
    };
    this.emit("loaded", { durationSec: this.live ? null : Number.isFinite(this.duration) ? this.duration : null, isLive: this.live, tracks });
    this.pendingLoad?.resolve();
    this.pendingLoad = null;
    if (this.playIntent && (this.st as PlayerState) === "ready") this.startPlayback();
  }

  private onFirstFrame(): void {
    if (this.firstFrameSeen) return;
    this.firstFrameSeen = true;
    this.engineWaiting = false;
    this.lastAdvanceAt = this.now();
    this.o.onFirstFrame?.(this.gen);
    if (!this.starting) return;
    this.starting = false;
    this.emit("firstframe", { startupMs: this.now() - this.playIntentAt });
    if (this.st === "buffering" && this.playIntent) this.enterPlaying();
  }

  private onTimeUpdate(p: number): void {
    if (!Number.isFinite(p)) return;
    const advanced = p > this.pos;
    this.pos = p;
    if (this.st !== "loading") this.emit("timeupdate", { position: p });
    if (!advanced) return;
    this.lastAdvanceAt = this.now();
    this.engineWaiting = false;
    this.cancelDebounce();
    if (this.st === "playing") {
      this.armWatchdog();
    } else if (this.st === "buffering") {
      if (this.starting) {
        this.onFirstFrame();
      } else if (this.recovering) {
        this.recovering = false;
        this.cancelWatchdog();
        this.emit("stall:recovered", { step: this.lastStep, attempts: this.recoveryAttempts });
        this.enterPlaying();
      } else {
        this.enterPlaying();
      }
    }
  }

  private onWaiting(): void {
    this.engineWaiting = true;
    if (this.st !== "playing") return;
    this.cancelDebounce();
    const elapsed = this.now() - this.lastAdvanceAt;
    if (elapsed >= this.debounceMs) {
      this.enterRebuffer();
      return;
    }
    this.debounceTimer = this.o.clock.setTimer(() => {
      this.debounceTimer = null;
      if (this.st === "playing" && this.engineWaiting && this.now() - this.lastAdvanceAt >= this.debounceMs) this.enterRebuffer();
    }, this.debounceMs - elapsed);
  }

  private enterRebuffer(): void {
    this.cancelTimers();
    this.enterBuffering("rebuffer");
  }

  private armWatchdog(): void {
    this.cancelWatchdog();
    const w = this.settings().stallWatchdogMs;
    if (!(w > 0)) return;
    this.watchdogTimer = this.o.clock.setTimer(() => this.onWatchdog(), Math.max(0, this.lastAdvanceAt + w - this.now()));
  }

  private onWatchdog(): void {
    this.watchdogTimer = null;
    if (this.st !== "playing") return;
    const w = this.settings().stallWatchdogMs;
    if (this.engineWaiting || this.now() - this.lastAdvanceAt < w) {
      this.armWatchdog();
      return;
    }
    this.enterBuffering("rebuffer");
    this.recovering = true;
    this.recoveryAttempts = 0;
    this.nextRecovery();
  }

  private nextRecovery(): void {
    const s = this.settings();
    if (this.recoveryAttempts >= s.stallMaxRecoveries) {
      this.enterError(this.o.makeError(3005, { message: `no progress after ${this.recoveryAttempts} recovery steps`, position: this.pos }));
      return;
    }
    this.recoveryAttempts++;
    const step = RECOVERY_LADDER[Math.min(this.recoveryAttempts - 1, RECOVERY_LADDER.length - 1)]!;
    this.lastStep = step;
    this.emit("stall:recovery", { step, attempt: this.recoveryAttempts });
    this.o.engine.recover(step, this.recoveryAttempts);
    this.watchdogTimer = this.o.clock.setTimer(() => {
      this.watchdogTimer = null;
      if (this.st === "buffering" && this.recovering) this.nextRecovery();
    }, s.stallWatchdogMs);
  }

  private onEnginePaused(): void {
    if (this.st === "playing" || (this.st === "buffering" && this.playIntent)) {
      this.clearIntent(true);
      this.cancelTimers();
      this.leaveBuffering();
      this.setState("paused");
      this.emit("pause", { reason: "system" });
    }
  }

  private onSeeked(p: number): void {
    if (Number.isFinite(p)) this.pos = p;
    if (this.st !== "seeking") return;
    this.engineWaiting = false;
    this.lastAdvanceAt = this.now();
    this.emit("seeked", { position: this.pos, latencyMs: this.now() - this.seekStartAt });
    this.pendingSeek?.resolve();
    this.pendingSeek = null;
    if (!this.playIntent) this.setState("paused");
    else if (this.starting) this.enterBuffering("startup");
    else this.enterPlaying();
  }

  private onEnded(): void {
    if (this.st !== "playing" && this.st !== "buffering" && this.st !== "paused") return;
    if (this.live || this.starting) return;
    if (!(Number.isFinite(this.duration) && this.pos >= this.duration - 0.25)) {
      this.o.log?.("engine ended ignored: position before duration - 0.25 s", { position: this.pos, duration: this.duration });
      return;
    }
    const gen = this.gen;
    this.cancelTimers();
    this.leaveBuffering();
    this.playIntent = false;
    this.setState("ended");
    this.emit("ended", {});
    this.o.onSourceEnd?.("ended", gen);
  }

  private onEngineError(ev: Record<string, unknown>): void {
    const code = typeof ev.code === "number" ? ev.code : 3003;
    const fatal = ev.fatal === true;
    const extras: ErrorExtras = { position: this.pos };
    if (typeof ev.platformCode === "string") extras.platformCode = ev.platformCode;
    if (typeof ev.message === "string") extras.message = ev.message;
    if (typeof ev.httpStatus === "number") extras.httpStatus = ev.httpStatus;
    if (typeof ev.url === "string") extras.url = ev.url;
    let error = this.o.makeError(code, extras);
    if (fatal) {
      if (error.severity !== "fatal") error = this.o.makeError(code, { ...extras, severity: "fatal" });
      if (this.isActive()) this.enterError(error);
      return;
    }
    if (error.severity === "fatal") error = this.o.makeError(code, { ...extras, severity: "recoverable" });
    this.emit("warning", error.toJSON());
    if (code === 9005) {
      // Autoplay blocked (§S13.3): the start attempt failed, the player waits for a user gesture.
      this.rejectPlays(() => error);
      this.playIntent = false;
      if (this.st === "buffering") {
        this.cancelTimers();
        this.leaveBuffering();
        this.setState("paused");
        this.emit("pause", { reason: "system" });
      }
    }
  }
}
