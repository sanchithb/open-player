/**
 * Logger (§S11): structured records in a ring buffer, mirrored to the platform console when logging.console is
 * on, with redaction by logging.redact.
 *
 * Rules made exact here:
 *  - A record is kept when its level is at or above the current threshold (logging.level, or the level set with
 *    diagnostics.setLogLevel()); the same threshold applies to the console.
 *  - The ring buffer keeps at most logging.ringBufferSize records and at most 512 KiB (UTF-16 length of the
 *    JSON form as the size estimate); the oldest records are dropped first.
 *  - Redaction: an object member whose name contains one of the logging.redact strings (case-insensitive) is
 *    replaced by "[redacted]"; in every string (msg included) the values of URL query parameters and of
 *    `name=value` pairs whose name contains one of them are replaced by "[redacted]". Binary values
 *    (Uint8Array: DRM challenges and licenses) are logged as {size, sha256}.
 *  - `seq` is per process: every player shares the counter (schemas/diagnostics/log-record.schema.json).
 */
import type { Clock } from "../clock/virtual-clock.js";
import { LOG_LEVELS, type LogCategory, type LogLevel, type LogRecord, type LogSink } from "../platform/services.js";
import type { JsonObject, JsonValue } from "../types.js";
import { isPlainObject } from "../util/json.js";
import { sha256SyncHex } from "../util/sha256.js";
import { isoMillis } from "../util/uuid.js";

export const DEFAULT_REDACT: readonly string[] = ["authorization", "cookie", "token", "hdnts", "spc", "ckc", "challenge", "pin", "x-dt-custom-data", "x-axdrm-message", "customdata"];
export const RING_BUFFER_MAX_BYTES = 512 * 1024;
export const REDACTED = "[redacted]";

let processSeq = 0;
/** Next per-process sequence number (§S11 seq). */
export function nextLogSeq(): number {
  return ++processSeq;
}

export function levelIndex(l: LogLevel): number {
  const i = LOG_LEVELS.indexOf(l);
  return i < 0 ? LOG_LEVELS.indexOf("warn") : i;
}

export function isLogLevel(v: unknown): v is LogLevel {
  return typeof v === "string" && (LOG_LEVELS as readonly string[]).includes(v);
}

function matches(name: string, patterns: readonly string[]): boolean {
  const n = name.toLowerCase();
  return patterns.some((p) => p.length > 0 && n.includes(p.toLowerCase()));
}

/** Redacts the values of `name=value` pairs (URL query parameters, cookies, form bodies) whose name matches. */
export function redactText(text: string, patterns: readonly string[]): string {
  if (patterns.length === 0 || text.indexOf("=") < 0) return text;
  return text.replace(/([?&;#\s,]|^)([^=&?#;\s,"'<>]+)=([^&?#;\s,"'<>]*)/g, (all, pre: string, name: string) => (matches(name, patterns) ? `${pre}${name}=${REDACTED}` : all));
}

/** Deep redaction of a log data value (see the module rules). */
export function redactValue(v: unknown, patterns: readonly string[], depth = 0): JsonValue {
  if (depth > 12) return "[depth]";
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return redactText(v, patterns);
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v;
  if (v instanceof Uint8Array) return { size: v.length, sha256: sha256SyncHex(v) };
  if (Array.isArray(v)) return v.map((x) => redactValue(x, patterns, depth + 1));
  if (v instanceof Error) return { name: v.name, message: redactText(v.message, patterns) };
  if (isPlainObject(v) || typeof v === "object") {
    const out: JsonObject = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (x === undefined || typeof x === "function") continue;
      out[k] = matches(k, patterns) ? REDACTED : redactValue(x, patterns, depth + 1);
    }
    return out;
  }
  return String(v);
}

export interface LoggerOptions {
  clock: Clock;
  /** Platform console. */
  sink: LogSink;
  /** Every stored record (harness log capture, crash reporting). */
  onRecord?: (r: LogRecord) => void;
  playerId?: () => string | undefined;
  sessionId?: () => string | null;
}

export class Logger {
  private level: LogLevel = "warn";
  private configuredLevel: LogLevel = "warn";
  private levelOverridden = false;
  private console = false;
  private capacity = 2000;
  private patterns: readonly string[] = DEFAULT_REDACT;
  private readonly buffer: Array<{ r: LogRecord; size: number }> = [];
  private bytes = 0;

  constructor(private readonly o: LoggerOptions) {}

  /** Applies the logging section (§S4.6 hot). */
  configure(section: Record<string, unknown>): void {
    if (isLogLevel(section.level)) this.configuredLevel = section.level;
    if (!this.levelOverridden) this.level = this.configuredLevel;
    this.console = section.console === true;
    if (typeof section.ringBufferSize === "number" && section.ringBufferSize > 0) this.capacity = Math.floor(section.ringBufferSize);
    if (Array.isArray(section.redact)) this.patterns = section.redact.filter((x): x is string => typeof x === "string");
    this.trim();
  }

  /** diagnostics.setLogLevel(): overrides logging.level until the player is destroyed. */
  setLevel(l: LogLevel): void {
    this.level = l;
    this.levelOverridden = true;
  }

  getLevel(): LogLevel {
    return this.level;
  }

  get redactPatterns(): readonly string[] {
    return this.patterns;
  }

  enabled(level: LogLevel): boolean {
    return levelIndex(level) >= levelIndex(this.level);
  }

  redactUrl(url: string): string {
    return redactText(url, this.patterns);
  }

  log(level: LogLevel, cat: LogCategory, msg: string, data?: unknown): LogRecord | null {
    if (!this.enabled(level)) return null;
    const d = data === undefined ? {} : redactValue(data, this.patterns);
    const rec: LogRecord = {
      ts: isoMillis(this.o.clock.wallNow()),
      mono_ms: Math.max(0, Math.floor(this.o.clock.now())),
      level,
      cat,
      msg: redactText(msg.length > 0 ? msg : "(empty)", this.patterns),
      data: isPlainObject(d) ? (d as JsonObject) : { value: d },
      session_id: this.o.sessionId?.() ?? null,
      seq: nextLogSeq(),
    };
    const pid = this.o.playerId?.();
    if (pid) rec.player_id = pid;
    const size = JSON.stringify(rec).length;
    this.buffer.push({ r: rec, size });
    this.bytes += size;
    this.trim();
    if (this.console) {
      try {
        this.o.sink.write(rec);
      } catch {
        // console failures are ignored
      }
    }
    this.o.onRecord?.(rec);
    return rec;
  }

  private trim(): void {
    while (this.buffer.length > 0 && (this.buffer.length > this.capacity || this.bytes > RING_BUFFER_MAX_BYTES)) {
      const first = this.buffer.shift()!;
      this.bytes -= first.size;
    }
  }

  /** The newest `n` records (all when n is absent), oldest first. */
  records(n?: number): LogRecord[] {
    const all = this.buffer.map((b) => b.r);
    if (n === undefined || !Number.isFinite(n)) return all;
    const k = Math.max(0, Math.floor(n));
    return k === 0 ? [] : all.slice(-k);
  }
}
