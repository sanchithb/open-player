/**
 * Clocks (§S1 interval measurement, §S19.2 "Virtual clock").
 *
 * The core never reads a platform clock: it receives a {@link Clock}. Production wraps the platform's
 * monotonic clock and timers; the conformance harness uses {@link VirtualClock}, whose time moves only when
 * advance() is called. advance(ms) fires every timer due in (now, now + ms] in time order; timers due at the
 * same instant fire in the order they were scheduled; a timer scheduled by a callback fires in the same call
 * when it falls inside the span. While a callback runs, now() equals that timer's due time. The asynchronous
 * variant awaits `settle()` after every callback so that the promise chains it started (and the events they
 * emit) complete before the next timer fires, as §S19.2 requires ("returns after the resulting events have
 * been emitted").
 */

export type TimerHandle = number;

export interface Clock {
  /** Monotonic milliseconds (arbitrary origin). */
  now(): number;
  /** Wall-clock epoch milliseconds. */
  wallNow(): number;
  setTimer(fn: () => void, delayMs: number): TimerHandle;
  clearTimer(handle: TimerHandle): void;
}

interface Timer {
  id: number;
  due: number;
  seq: number;
  fn: () => void;
}

export class VirtualClock implements Clock {
  private mono: number;
  private readonly wallOrigin: number;
  private readonly monoOrigin: number;
  private readonly timers = new Map<number, Timer>();
  private nextId = 1;
  private seq = 0;

  /**
   * @param wallStartMs wall-clock epoch ms at virtual time `monoStart` (harness `now`).
   * @param monoStart initial monotonic value (default 0).
   */
  constructor(wallStartMs: number, monoStart = 0) {
    this.mono = monoStart;
    this.monoOrigin = monoStart;
    this.wallOrigin = wallStartMs;
  }

  now(): number {
    return this.mono;
  }

  wallNow(): number {
    return this.wallOrigin + (this.mono - this.monoOrigin);
  }

  setTimer(fn: () => void, delayMs: number): TimerHandle {
    const id = this.nextId++;
    const delay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
    this.timers.set(id, { id, due: this.mono + delay, seq: this.seq++, fn });
    return id;
  }

  clearTimer(handle: TimerHandle): void {
    this.timers.delete(handle);
  }

  /** Number of pending timers. */
  get pending(): number {
    return this.timers.size;
  }

  private nextDue(limit: number): Timer | undefined {
    let best: Timer | undefined;
    for (const t of this.timers.values()) {
      if (t.due > limit) continue;
      if (!best || t.due < best.due || (t.due === best.due && t.seq < best.seq)) best = t;
    }
    return best;
  }

  /** Synchronous advance: callbacks run back to back. */
  advance(ms: number): void {
    if (!(ms >= 0)) throw new RangeError("advance needs a non-negative duration");
    const target = this.mono + ms;
    for (let t = this.nextDue(target); t; t = this.nextDue(target)) {
      this.timers.delete(t.id);
      this.mono = t.due;
      t.fn();
    }
    this.mono = target;
  }

  /** Advance that awaits `settle()` after each callback (and once before returning). */
  async advanceAsync(ms: number, settle: () => Promise<void>): Promise<void> {
    if (!(ms >= 0)) throw new RangeError("advance needs a non-negative duration");
    const target = this.mono + ms;
    await settle();
    for (let t = this.nextDue(target); t; t = this.nextDue(target)) {
      this.timers.delete(t.id);
      this.mono = t.due;
      t.fn();
      await settle();
    }
    this.mono = target;
    await settle();
  }
}

/** Real clock built from injected platform primitives. */
export class RealClock implements Clock {
  constructor(
    private readonly mono: () => number,
    private readonly wall: () => number,
    private readonly set: (fn: () => void, ms: number) => unknown,
    private readonly clear: (h: unknown) => void,
  ) {}
  private readonly handles = new Map<number, unknown>();
  private next = 1;
  now(): number {
    return this.mono();
  }
  wallNow(): number {
    return this.wall();
  }
  setTimer(fn: () => void, delayMs: number): TimerHandle {
    const id = this.next++;
    this.handles.set(
      id,
      this.set(() => {
        this.handles.delete(id);
        fn();
      }, delayMs),
    );
    return id;
  }
  clearTimer(handle: TimerHandle): void {
    const h = this.handles.get(handle);
    if (h !== undefined) this.clear(h);
    this.handles.delete(handle);
  }
}
