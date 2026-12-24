/**
 * Helpers for engine adapters: an event emitter that tags every event with the generation of the current
 * load (§S3 rule 14), and EngineError, the rejection type of adapter methods.
 */
import type { EngineEvent, EngineEventInit, NetRequestType, Unsubscribe } from "./types.js";

/** Listener set plus the generation of the current load. Adapters call `begin(gen)` in load() and emit through it. */
export class EngineEventEmitter {
  private readonly listeners = new Set<(e: EngineEvent) => void>();
  private gen = 0;

  /** Generation of the current load (0 before the first). */
  get generation(): number {
    return this.gen;
  }

  /** Starts a load: later events carry this generation. */
  begin(generation: number): void {
    this.gen = generation;
  }

  on(fn: (e: EngineEvent) => void): Unsubscribe {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Emits an event; `generation` defaults to the current one. Listener exceptions are isolated. */
  emit(e: EngineEventInit): void {
    const ev = { ...e, generation: typeof e.generation === "number" ? e.generation : this.gen } as EngineEvent;
    for (const fn of [...this.listeners]) {
      try {
        fn(ev);
      } catch {
        // A failing listener must not break the engine or the other listeners.
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

/** Rejection of an adapter method: the OpenPlayer code is already mapped (§S13.2). */
export class EngineError extends Error {
  readonly code: number;
  readonly platformCode?: string;
  readonly httpStatus?: number;
  readonly url?: string;
  readonly requestType?: NetRequestType;
  /** Defaults to true: a failed load() or play() ends the attempt. */
  readonly fatal: boolean;

  constructor(
    code: number,
    message: string,
    extras: { platformCode?: string | undefined; httpStatus?: number | undefined; url?: string | undefined; requestType?: NetRequestType | undefined; fatal?: boolean | undefined; cause?: unknown } = {},
  ) {
    super(message);
    this.name = "EngineError";
    this.code = code;
    if (extras.platformCode !== undefined) this.platformCode = extras.platformCode;
    if (extras.httpStatus !== undefined) this.httpStatus = extras.httpStatus;
    if (extras.url !== undefined) this.url = extras.url;
    if (extras.requestType !== undefined) this.requestType = extras.requestType;
    this.fatal = extras.fatal ?? true;
    if (extras.cause !== undefined) (this as { cause?: unknown }).cause = extras.cause;
  }
}

export function isEngineError(e: unknown): e is EngineError {
  return e instanceof EngineError || (typeof e === "object" && e !== null && (e as { name?: unknown }).name === "EngineError" && typeof (e as { code?: unknown }).code === "number");
}
