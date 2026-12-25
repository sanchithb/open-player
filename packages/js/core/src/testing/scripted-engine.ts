/**
 * Scripted engine (§S19.2 harness option `engine: "scripted"`): an EngineAdapter that records the commands it
 * receives and emits the normalised events the harness injects with `engine.emit`. Shared by the Node reference
 * agent and the browser conformance agent.
 *
 * Rules (conformance/README.md "Scripted engine"):
 *  - inject() tags an event without `generation` with the generation the caller passes (the player's current
 *    one, PlayerInternals.generation), so stale events are discarded by the player (§S3 rule 14).
 *  - An injected `drm` event of kind `challenge` whose generation is the engine's current load makes the engine
 *    call DrmBridge.exchange() with the challenge bytes (kind license, the event's keySystem and sessionId); a
 *    rejection becomes a fatal `error` event carrying the error's code and httpStatus (§S6.4), except 9009 (the
 *    load was superseded), which is dropped.
 *  - load() resolves at once: the harness drives manifestloaded/tracks itself. Every other command resolves at
 *    once and changes nothing but the snapshot values it sets (rate, volume, muted, position after seek).
 */
import { EngineEventEmitter } from "../engine/emitter.js";
import {
  emptySnapshot, emptyStats, noCapabilities, type AbrConstraints, type DrmBridge, type EngineAdapter, type EngineCapabilities, type EngineEvent,
  type EngineFactory, type EngineLoadRequest, type EngineLoadResult, type EngineServices, type EngineSnapshot, type EngineStats,
  type PlatformView, type RequestFilter, type SideloadedTextTrack, type Unsubscribe,
} from "../engine/types.js";
import type { RecoveryStep } from "../state/state-machine.js";
import type { JsonValue } from "../types.js";
import { base64Decode } from "../util/encoding.js";
import { isPlainObject } from "../util/json.js";

export interface ScriptedCommand {
  cmd: string;
  args: JsonValue[];
  generation: number;
  /** Player clock (monotonic ms) when the command arrived. */
  mono: number;
}

const json = (v: unknown): JsonValue => {
  if (v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (Array.isArray(v)) return v.map(json);
  if (isPlainObject(v)) {
    const o: Record<string, JsonValue> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined && typeof x !== "function") o[k] = json(x);
    return o;
  }
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  return String(v);
};

export class ScriptedEngine implements EngineAdapter {
  readonly id: string;
  readonly capabilities: EngineCapabilities;
  readonly commands: ScriptedCommand[] = [];
  private readonly emitter = new EngineEventEmitter();
  private services: EngineServices | null = null;
  private bridge: DrmBridge | null = null;
  private loaded = false;
  private snap: EngineSnapshot = emptySnapshot();

  constructor(opts: { id?: string; capabilities?: Partial<EngineCapabilities> } = {}) {
    this.id = opts.id ?? "scripted";
    this.capabilities = { ...noCapabilities(), ...(opts.capabilities ?? {}) };
  }

  private record(cmd: string, args: unknown[] = []): void {
    const c: ScriptedCommand = { cmd, args: args.map(json), generation: this.emitter.generation, mono: this.services ? this.services.clock.now() : 0 };
    this.commands.push(c);
    this.services?.log("debug", `scripted engine ← ${cmd}`, { args: c.args, generation: c.generation });
  }

  /** Commands received, as `name(args)` strings (tests). */
  get log(): string[] {
    return this.commands.map((c) => `${c.cmd}(${c.args.map((a) => JSON.stringify(a)).join(",")})`);
  }

  async attach(_view: PlatformView, services: EngineServices): Promise<void> {
    this.services = services;
  }

  async load(req: EngineLoadRequest): Promise<EngineLoadResult> {
    this.emitter.begin(req.generation);
    this.loaded = true;
    this.snap = { ...emptySnapshot(), position: req.startPosition ?? 0, rate: req.playbackRate, volume: req.volume, muted: req.muted };
    this.record("load", [req.source, req.startPosition, req.generation]);
    return { format: req.format, isLive: false, durationSec: null };
  }

  async play(): Promise<void> {
    this.record("play");
    this.snap.paused = false;
  }

  pause(): void {
    this.record("pause");
    this.snap.paused = true;
  }

  async seek(t: number, mode: "accurate" | "fast"): Promise<void> {
    this.record("seek", [t, mode]);
  }

  async recover(step: RecoveryStep, attempt: number): Promise<void> {
    this.record("recover", [step, attempt]);
  }

  setPlaybackRate(r: number): void {
    this.record("setPlaybackRate", [r]);
    this.snap.rate = r;
  }

  setVolume(v: number): void {
    this.record("setVolume", [v]);
    this.snap.volume = v;
  }

  setMuted(m: boolean): void {
    this.record("setMuted", [m]);
    this.snap.muted = m;
  }

  selectVideo(id: string | "auto"): void {
    this.record("selectVideo", [id]);
  }

  selectAudio(id: string): void {
    this.record("selectAudio", [id]);
  }

  selectText(id: string | null): void {
    this.record("selectText", [id]);
  }

  setAbrConstraints(c: AbrConstraints): void {
    this.record("setAbrConstraints", [c]);
  }

  setRequestFilter(_f: RequestFilter | null): void {
    this.record("setRequestFilter");
  }

  setDrmBridge(b: DrmBridge): void {
    this.bridge = b;
  }

  async addTextTrack(t: SideloadedTextTrack): Promise<{ id: string; language: string; kind: string; sideloaded: boolean; label?: string; forced?: boolean }> {
    this.record("addTextTrack", [t]);
    const out: { id: string; language: string; kind: string; sideloaded: boolean; label?: string; forced?: boolean } = { id: `sideloaded-${this.commands.length}`, language: t.language, kind: t.kind ?? "subtitles", sideloaded: true };
    if (t.label !== undefined) out.label = t.label;
    if (t.forced !== undefined) out.forced = t.forced;
    return out;
  }

  snapshot(): EngineSnapshot {
    return { ...this.snap, buffered: [...this.snap.buffered] };
  }

  stats(): EngineStats {
    return emptyStats();
  }

  async unload(): Promise<void> {
    this.loaded = false;
    this.record("unload");
  }

  async destroy(): Promise<void> {
    this.loaded = false;
    this.record("destroy");
    this.emitter.clear();
  }

  on(fn: (e: EngineEvent) => void): Unsubscribe {
    return this.emitter.on(fn);
  }

  /** engine.emit: injects events in order; an event without generation gets `generation`. */
  inject(events: ReadonlyArray<Record<string, unknown>>, generation: number): void {
    for (const raw of events) {
      const ev = { ...raw };
      if (typeof ev.generation !== "number") ev.generation = generation;
      if (ev.type === "timeupdate" && typeof ev.position === "number") this.snap.position = ev.position;
      if (ev.type === "seeked" && typeof ev.position === "number") this.snap.position = ev.position;
      this.emitter.emit(ev as unknown as EngineEvent);
      if (ev.type === "drm" && ev.kind === "challenge" && this.loaded && ev.generation === this.emitter.generation) this.exchange(ev);
    }
  }

  private exchange(ev: Record<string, unknown>): void {
    const gen = ev.generation as number;
    const bridge = this.bridge;
    if (!bridge) return;
    let message: Uint8Array = new Uint8Array();
    try {
      if (typeof ev.challengeBase64 === "string") message = base64Decode(ev.challengeBase64);
    } catch {
      message = new Uint8Array();
    }
    const msg: Parameters<DrmBridge["exchange"]>[0] = { kind: "license", keySystem: typeof ev.keySystem === "string" ? ev.keySystem : "", message };
    if (typeof ev.sessionId === "string") msg.sessionId = ev.sessionId;
    bridge.exchange(msg).then(
      () => undefined,
      (e: unknown) => {
        if (!this.loaded || gen !== this.emitter.generation) return;
        const code = typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 4003;
        if (code === 9009) return;
        const err: Parameters<EngineEventEmitter["emit"]>[0] = { type: "error", code, fatal: true, message: e instanceof Error ? e.message : String(e), generation: gen };
        const status = (e as { httpStatus?: unknown }).httpStatus;
        if (typeof status === "number") (err as { httpStatus?: number }).httpStatus = status;
        this.emitter.emit(err);
      },
    );
  }
}

/** Factory registering a ScriptedEngine instance (the same instance for every load, so the harness can drive it). */
export function scriptedEngineFactory(engine: ScriptedEngine): EngineFactory {
  return { id: engine.id, capabilities: engine.capabilities, canPlay: () => 1, create: () => engine };
}
