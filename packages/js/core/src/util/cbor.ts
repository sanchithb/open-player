/**
 * Minimal CBOR decoder (RFC 8949) for in-band overlay commands carried as CBOR (§S7.5: DASH emsg/EventStream value
 * `cbor`, ID3 PRIV, MPEG-TS private sections). It decodes one data item into a JSON value: unsigned and negative
 * integers (up to 2^53), byte strings (as base64 text), text strings, arrays and maps with text keys (definite and
 * indefinite lengths), tags (the tag is dropped, the content kept), false, true, null, undefined (→ null) and
 * half, single and double floats. Anything else, a map key that is not a text string, a nesting deeper than 64 or
 * trailing bytes is an error.
 */
import type { JsonValue } from "../types.js";
import { base64 } from "./encoding.js";
import { utf8Decode } from "../config/jws.js";

export class CborError extends Error {}

const MAX_DEPTH = 64;

function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}

export function decodeCbor(bytes: Uint8Array): JsonValue {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const need = (n: number): void => {
    if (pos + n > bytes.length) throw new CborError("CBOR: unexpected end of data");
  };
  const readArg = (info: number): number | null => {
    if (info < 24) return info;
    if (info === 24) {
      need(1);
      return bytes[pos++]!;
    }
    if (info === 25) {
      need(2);
      const v = view.getUint16(pos);
      pos += 2;
      return v;
    }
    if (info === 26) {
      need(4);
      const v = view.getUint32(pos);
      pos += 4;
      return v;
    }
    if (info === 27) {
      need(8);
      const hi = view.getUint32(pos);
      const lo = view.getUint32(pos + 4);
      pos += 8;
      const v = hi * 2 ** 32 + lo;
      if (v > Number.MAX_SAFE_INTEGER) throw new CborError("CBOR: integer beyond 2^53");
      return v;
    }
    if (info === 31) return null;
    throw new CborError(`CBOR: reserved additional information ${info}`);
  };
  const readBytes = (major: number, info: number): Uint8Array => {
    const len = readArg(info);
    if (len === null) {
      const parts: Uint8Array[] = [];
      for (;;) {
        need(1);
        if (bytes[pos] === 0xff) {
          pos++;
          break;
        }
        const ib = bytes[pos++]!;
        if (ib >> 5 !== major) throw new CborError("CBOR: chunk of another type in an indefinite string");
        parts.push(readBytes(major, ib & 0x1f));
      }
      const total = parts.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(total);
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
      return out;
    }
    need(len);
    const out = bytes.subarray(pos, pos + len);
    pos += len;
    return out;
  };
  const item = (depth: number): JsonValue | typeof BREAK => {
    if (depth > MAX_DEPTH) throw new CborError("CBOR: nesting too deep");
    need(1);
    const ib = bytes[pos++]!;
    const major = ib >> 5;
    const info = ib & 0x1f;
    switch (major) {
      case 0: {
        const v = readArg(info);
        if (v === null) throw new CborError("CBOR: indefinite integer");
        return v;
      }
      case 1: {
        const v = readArg(info);
        if (v === null) throw new CborError("CBOR: indefinite integer");
        return -1 - v;
      }
      case 2:
        return base64(readBytes(2, info));
      case 3:
        return utf8Decode(readBytes(3, info));
      case 4: {
        const len = readArg(info);
        const out: JsonValue[] = [];
        if (len === null) {
          for (;;) {
            const v = item(depth + 1);
            if (v === BREAK) break;
            out.push(v);
          }
        } else {
          for (let i = 0; i < len; i++) {
            const v = item(depth + 1);
            if (v === BREAK) throw new CborError("CBOR: unexpected break");
            out.push(v);
          }
        }
        return out;
      }
      case 5: {
        const len = readArg(info);
        const out: Record<string, JsonValue> = {};
        const pair = (): boolean => {
          const k = item(depth + 1);
          if (k === BREAK) return false;
          if (typeof k !== "string") throw new CborError("CBOR: map keys must be text strings");
          const v = item(depth + 1);
          if (v === BREAK) throw new CborError("CBOR: unexpected break");
          out[k] = v;
          return true;
        };
        if (len === null) while (pair());
        else for (let i = 0; i < len; i++) if (!pair()) throw new CborError("CBOR: unexpected break");
        return out;
      }
      case 6: {
        if (readArg(info) === null) throw new CborError("CBOR: indefinite tag");
        const v = item(depth + 1);
        if (v === BREAK) throw new CborError("CBOR: unexpected break");
        return v;
      }
      default: {
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22 || info === 23) return null;
        if (info === 25) {
          need(2);
          const v = halfToFloat(view.getUint16(pos));
          pos += 2;
          return Number.isFinite(v) ? v : null;
        }
        if (info === 26) {
          need(4);
          const v = view.getFloat32(pos);
          pos += 4;
          return Number.isFinite(v) ? v : null;
        }
        if (info === 27) {
          need(8);
          const v = view.getFloat64(pos);
          pos += 8;
          return Number.isFinite(v) ? v : null;
        }
        if (info === 31) return BREAK;
        throw new CborError(`CBOR: unsupported simple value ${info}`);
      }
    }
  };
  const v = item(0);
  if (v === BREAK) throw new CborError("CBOR: unexpected break");
  if (pos !== bytes.length) throw new CborError("CBOR: trailing bytes after the data item");
  return v;
}

const BREAK = Symbol("break");

/** Minimal CBOR encoder (definite lengths, shortest integers, float64 for other numbers) — tests and tools. */
export function encodeCbor(value: JsonValue): Uint8Array {
  const out: number[] = [];
  const head = (major: number, n: number): void => {
    if (n < 24) out.push((major << 5) | n);
    else if (n < 0x100) out.push((major << 5) | 24, n);
    else if (n < 0x10000) out.push((major << 5) | 25, n >> 8, n & 0xff);
    else if (n < 0x100000000) out.push((major << 5) | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
    else {
      const hi = Math.floor(n / 2 ** 32);
      const lo = n >>> 0;
      out.push((major << 5) | 27, (hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff, (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);
    }
  };
  const enc = (v: JsonValue): void => {
    if (v === null) out.push(0xf6);
    else if (v === false) out.push(0xf4);
    else if (v === true) out.push(0xf5);
    else if (typeof v === "number") {
      if (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) {
        if (v >= 0) head(0, v);
        else head(1, -1 - v);
      } else {
        const b = new DataView(new ArrayBuffer(8));
        b.setFloat64(0, v);
        out.push(0xfb);
        for (let i = 0; i < 8; i++) out.push(b.getUint8(i));
      }
    } else if (typeof v === "string") {
      const bytes = utf8EncodeLocal(v);
      head(3, bytes.length);
      for (const x of bytes) out.push(x);
    } else if (Array.isArray(v)) {
      head(4, v.length);
      for (const x of v) enc(x);
    } else {
      const keys = Object.keys(v);
      head(5, keys.length);
      for (const k of keys) {
        enc(k);
        enc(v[k]!);
      }
    }
  };
  enc(value);
  return Uint8Array.from(out);
}

function utf8EncodeLocal(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return out;
}
