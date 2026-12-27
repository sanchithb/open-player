/**
 * In-band (ECM-class) overlay carriage (§S7.5): engine `metadata` events (§S5) that carry overlay commands.
 *
 * | carriage | metadata event | overlay command |
 * |---|---|---|
 * | DASH emsg / EventStream | source emsg/eventstream, scheme ∈ overlays.inband.dashSchemes, value json or cbor | payload = base64 of the message data |
 * | HLS EXT-X-DATERANGE | source daterange, scheme (CLASS) ∈ overlays.inband.hlsDateRangeClasses | attribute X-OP-PAYLOAD = base64url of the JSON |
 * | ID3 TXXX | source id3, scheme TXXX, value (description) ∈ overlays.inband.id3Owners | payload = the frame text (JSON) |
 * | ID3 PRIV | source id3, scheme PRIV, value (owner) ∈ overlays.inband.id3Owners | payload = base64 of the CBOR data |
 *
 * Rules (proposed spec text in the WEB-3 report): the command is timed by `pts:` — timing.start absent or now
 * becomes `pts:<event startTime>` (the carriage time, §S7.4 "Timing"); other starts are kept. Scope defaults to
 * content; the overlay's target is ignored. One event is used once per content: events are de-duplicated by
 * carriage + scheme + value + event id (ID3 frames, which have no id, by scheme, description, start time and
 * payload). The signature (§S7.4 rule 9) is checked when overlays.inband.requireSignature is true (default) with a
 * key authorised for purpose overlay and the app's tenant. MPEG-TS private sections and SCTE-35 private commands
 * are not reachable through web engines.
 */
import type { JsonObject, JsonValue } from "../types.js";
import { base64Decode } from "../util/encoding.js";
import { utf8Decode } from "../config/jws.js";
import { decodeCbor } from "../util/cbor.js";
import { isPlainObject } from "../util/json.js";
import type { OverlaySource } from "./model.js";

export const OVERLAY_SCHEME = "https://openplayer.dev/scheme/overlay/v1";
export const OVERLAY_CLASS = "dev.openplayer.overlay";
export const OVERLAY_ID3_OWNER = "dev.openplayer.overlay";

export interface MetadataLike {
  source: string;
  scheme: string;
  value?: string;
  id?: string;
  startTime: number;
  endTime?: number;
  payload?: JsonValue;
}

export type InbandResult =
  | { kind: "none" }
  | { kind: "duplicate"; key: string }
  | { kind: "invalid"; key: string; source: OverlaySource; reason: string; message: string }
  | { kind: "overlay"; key: string; source: OverlaySource; command: JsonObject; carriageTime: number };

const strings = (v: unknown, fallback: string[]): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : fallback);

/** DATERANGE attributes: an object of strings, or Shaka's list of {key, data}. */
function dateRangeAttributes(payload: JsonValue | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (isPlainObject(payload)) {
    for (const [k, v] of Object.entries(payload)) if (typeof v === "string") out[k] = v;
  } else if (Array.isArray(payload)) {
    for (const e of payload) if (isPlainObject(e) && typeof e.key === "string" && typeof e.data === "string") out[e.key] = e.data;
  }
  return out;
}

function bytesOf(payload: JsonValue | undefined): Uint8Array | null {
  if (typeof payload !== "string") return null;
  try {
    return base64Decode(payload);
  } catch {
    return null;
  }
}

/** Decodes a JSON text into an object command. */
function jsonCommand(text: string): JsonObject | null {
  try {
    const v = JSON.parse(text) as unknown;
    return isPlainObject(v) ? (v as JsonObject) : null;
  } catch {
    return null;
  }
}

export class InbandOverlayMapper {
  private readonly seen = new Set<string>();

  /** A new content starts: events of the previous one may be seen again. */
  reset(): void {
    this.seen.clear();
  }

  /** Maps one metadata event. `cfg` is overlays.inband. */
  map(ev: MetadataLike, cfg: Record<string, unknown>): InbandResult {
    const dashSchemes = strings(cfg.dashSchemes, [OVERLAY_SCHEME]);
    const classes = strings(cfg.hlsDateRangeClasses, [OVERLAY_CLASS]);
    const owners = strings(cfg.id3Owners, [OVERLAY_ID3_OWNER]);
    let source: OverlaySource;
    let key: string;
    let command: JsonObject | null = null;
    let why = "undecodable";
    if ((ev.source === "emsg" || ev.source === "eventstream") && dashSchemes.includes(ev.scheme)) {
      source = "inband-dash";
      key = `dash|${ev.scheme}|${ev.value ?? ""}|${ev.id ?? ev.startTime}`;
      if (this.seen.has(key)) return { kind: "duplicate", key };
      if (isPlainObject(ev.payload)) command = ev.payload as JsonObject;
      else {
        const bytes = bytesOf(ev.payload);
        if (!bytes) why = "message data is not base64";
        else if (ev.value === "cbor") {
          try {
            const v = decodeCbor(bytes);
            command = isPlainObject(v) ? (v as JsonObject) : null;
            if (!command) why = "CBOR is not a map";
          } catch (e) {
            why = e instanceof Error ? e.message : String(e);
          }
        } else if ((ev.value ?? "json") === "json") {
          command = jsonCommand(utf8Decode(bytes));
          if (!command) why = "message data is not a JSON object";
        } else why = `value ${String(ev.value)} is neither json nor cbor`;
      }
    } else if (ev.source === "daterange" && classes.includes(ev.scheme)) {
      source = "inband-hls";
      const attrs = dateRangeAttributes(ev.payload);
      key = `hls|${ev.scheme}|${attrs.ID ?? ev.id ?? ev.startTime}`;
      if (this.seen.has(key)) return { kind: "duplicate", key };
      const b64 = attrs["X-OP-PAYLOAD"];
      if (typeof b64 !== "string") why = "no X-OP-PAYLOAD attribute";
      else {
        try {
          command = jsonCommand(utf8Decode(base64Decode(b64)));
          if (!command) why = "X-OP-PAYLOAD is not a JSON object";
        } catch {
          why = "X-OP-PAYLOAD is not base64url";
        }
      }
    } else if (ev.source === "id3" && (ev.scheme === "TXXX" || ev.scheme === "PRIV") && typeof ev.value === "string" && owners.includes(ev.value)) {
      source = "inband-id3";
      const payloadKey = typeof ev.payload === "string" ? ev.payload : JSON.stringify(ev.payload ?? null);
      key = `id3|${ev.scheme}|${ev.value}|${ev.startTime.toFixed(3)}|${payloadKey}`;
      if (this.seen.has(key)) return { kind: "duplicate", key };
      if (ev.scheme === "TXXX") {
        const text = typeof ev.payload === "string" ? ev.payload : Array.isArray(ev.payload) && typeof ev.payload[0] === "string" ? ev.payload[0] : null;
        command = text !== null ? jsonCommand(text) : null;
        if (!command) why = "TXXX value is not a JSON object";
      } else {
        const bytes = bytesOf(ev.payload);
        try {
          const v = bytes ? decodeCbor(bytes) : null;
          command = isPlainObject(v) ? (v as JsonObject) : null;
          if (!command) why = "PRIV data is not a CBOR map";
        } catch (e) {
          why = e instanceof Error ? e.message : String(e);
        }
      }
    } else {
      return { kind: "none" };
    }
    this.seen.add(key);
    if (!command) return { kind: "invalid", key, source, reason: "undecodable", message: `in-band overlay (${source}, event ${key}): ${why}` };
    return { kind: "overlay", key, source, command, carriageTime: ev.startTime };
  }
}

/** timing.start absent or now → pts:<carriage time> (§S7.4 "Timing": in in-band carriage, now is the carriage time). */
export function withCarriageStart(cmd: JsonObject, carriageTime: number): JsonObject {
  const timing = isPlainObject(cmd.timing) ? { ...cmd.timing } : {};
  if (timing.start === undefined || timing.start === "now") timing.start = `pts:${Math.max(0, Math.round(carriageTime * 1000) / 1000)}`;
  return { ...cmd, timing };
}
