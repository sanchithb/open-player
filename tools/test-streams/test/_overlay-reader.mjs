// Independent readers for the overlay-event tests (not a test file): a small CBOR decoder (RFC 8949), emsg and ID3v2.4
// parsers, a JSON canonicaliser and the §S7.3 signature check. Written separately from lib/overlay-events.mjs so the
// tests do not check the generator against itself.
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../lib/util.mjs";

/** Decodes one CBOR data item (definite and indefinite lengths, integers, floats, strings, arrays, maps, simple values). */
export function cborDecode(input) {
  const buf = Buffer.from(input);
  let o = 0;
  const need = (n) => {
    if (o + n > buf.length) throw new Error("CBOR: truncated");
  };
  const uint = (ai) => {
    if (ai < 24) return ai;
    const sizes = { 24: 1, 25: 2, 26: 4, 27: 8 };
    const n = sizes[ai];
    if (!n) throw new Error(`CBOR: bad additional info ${ai}`);
    need(n);
    let v;
    if (n === 1) v = buf[o];
    else if (n === 2) v = buf.readUInt16BE(o);
    else if (n === 4) v = buf.readUInt32BE(o);
    else {
      const big = buf.readBigUInt64BE(o);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("CBOR: integer beyond 2^53");
      v = Number(big);
    }
    o += n;
    return v;
  };
  const half = (h) => {
    const exp = (h >> 10) & 0x1f;
    const mant = h & 0x3ff;
    const sign = h & 0x8000 ? -1 : 1;
    if (exp === 0) return sign * 2 ** -14 * (mant / 1024);
    if (exp === 31) return mant ? NaN : sign * Infinity;
    return sign * 2 ** (exp - 15) * (1 + mant / 1024);
  };
  const item = () => {
    need(1);
    const ib = buf[o++];
    const major = ib >> 5;
    const ai = ib & 31;
    if (major === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22) return null;
      if (ai === 23) return undefined;
      if (ai === 25) {
        need(2);
        const v = half(buf.readUInt16BE(o));
        o += 2;
        return v;
      }
      if (ai === 26) {
        need(4);
        const v = buf.readFloatBE(o);
        o += 4;
        return v;
      }
      if (ai === 27) {
        need(8);
        const v = buf.readDoubleBE(o);
        o += 8;
        return v;
      }
      throw new Error(`CBOR: unsupported simple value ${ai}`);
    }
    const indefinite = ai === 31;
    if (indefinite && (major === 0 || major === 1 || major === 6)) throw new Error("CBOR: indefinite length on a non-container");
    const n = indefinite ? -1 : uint(ai);
    switch (major) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2:
      case 3: {
        let bytes;
        if (indefinite) {
          const parts = [];
          for (;;) {
            need(1);
            if (buf[o] === 0xff) {
              o++;
              break;
            }
            const chunk = item();
            parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
          }
          bytes = Buffer.concat(parts);
        } else {
          need(n);
          bytes = buf.subarray(o, o + n);
          o += n;
        }
        return major === 2 ? Buffer.from(bytes) : bytes.toString("utf8");
      }
      case 4: {
        const arr = [];
        if (indefinite) {
          for (;;) {
            need(1);
            if (buf[o] === 0xff) {
              o++;
              break;
            }
            arr.push(item());
          }
        } else for (let i = 0; i < n; i++) arr.push(item());
        return arr;
      }
      case 5: {
        const obj = {};
        const pair = () => {
          const k = item();
          if (typeof k !== "string") throw new Error("CBOR: non-text map key");
          obj[k] = item();
        };
        if (indefinite) {
          for (;;) {
            need(1);
            if (buf[o] === 0xff) {
              o++;
              break;
            }
            pair();
          }
        } else for (let i = 0; i < n; i++) pair();
        return obj;
      }
      case 6:
        return item(); // tag: the tagged value
      default:
        throw new Error(`CBOR: major type ${major}`);
    }
  };
  const v = item();
  if (o !== buf.length) throw new Error(`CBOR: ${buf.length - o} trailing bytes`);
  return v;
}

/** emsg box at buf[start, end) (version 0 or 1). */
export function parseEmsg(buf, start, end) {
  const size = buf.readUInt32BE(start);
  if (buf.toString("latin1", start + 4, start + 8) !== "emsg" || start + size !== end) throw new Error("not an emsg box");
  let o = start + 8;
  const version = buf[o];
  const flags = buf.readUIntBE(o + 1, 3);
  o += 4;
  const cstr = () => {
    const z = buf.indexOf(0, o);
    if (z < 0 || z >= end) throw new Error("emsg: unterminated string");
    const s = buf.toString("utf8", o, z);
    o = z + 1;
    return s;
  };
  const r = { version, flags };
  if (version === 1) {
    r.timescale = buf.readUInt32BE(o);
    r.presentationTime = Number(buf.readBigUInt64BE(o + 4));
    r.eventDuration = buf.readUInt32BE(o + 12);
    r.id = buf.readUInt32BE(o + 16);
    o += 20;
    r.schemeIdUri = cstr();
    r.value = cstr();
  } else {
    r.schemeIdUri = cstr();
    r.value = cstr();
    r.timescale = buf.readUInt32BE(o);
    r.presentationTimeDelta = buf.readUInt32BE(o + 4);
    r.eventDuration = buf.readUInt32BE(o + 8);
    r.id = buf.readUInt32BE(o + 12);
    o += 16;
  }
  r.messageData = buf.subarray(o, end);
  return r;
}

const syncsafe = (b, o) => {
  if ((b[o] | b[o + 1] | b[o + 2] | b[o + 3]) & 0x80) throw new Error("ID3: size byte with the top bit set");
  return (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
};

/** ID3v2.4 tag → {version, flags, size, frames: [{id, size, flags, data}]}; checks that the frames fill the tag. */
export function parseId3(input) {
  const b = Buffer.from(input);
  if (b.toString("latin1", 0, 3) !== "ID3") throw new Error("ID3: no header");
  const version = [b[3], b[4]];
  const flags = b[5];
  const size = syncsafe(b, 6);
  if (10 + size !== b.length) throw new Error(`ID3: tag size ${size} + 10 != ${b.length}`);
  const frames = [];
  let o = 10;
  while (o < b.length) {
    const id = b.toString("latin1", o, o + 4);
    const fsize = syncsafe(b, o + 4);
    const fflags = b.readUInt16BE(o + 8);
    frames.push({ id, size: fsize, flags: fflags, data: b.subarray(o + 10, o + 10 + fsize) });
    o += 10 + fsize;
  }
  if (o !== b.length) throw new Error("ID3: frames overrun the tag");
  return { version, flags, size, frames };
}

/** TXXX frame data (encoding byte 0x03 = UTF-8) → {encoding, description, value}. */
export function parseTxxx(data) {
  const encoding = data[0];
  const z = data.indexOf(0, 1);
  return { encoding, description: data.toString("utf8", 1, z), value: data.toString("utf8", z + 1) };
}

/** PRIV frame data → {owner, data}. */
export function parsePriv(data) {
  const z = data.indexOf(0);
  return { owner: data.toString("latin1", 0, z), data: data.subarray(z + 1) };
}

/** Canonical JSON with sorted member names (equals JCS for the values of these tests: no unusual numbers). */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

const publicKeys = new Map();
/** Public key of a test kid from conformance/fixtures/keys. */
export function testPublicKey(kid) {
  if (!publicKeys.has(kid)) {
    const jwk = JSON.parse(readFileSync(path.join(REPO_ROOT, "conformance", "fixtures", "keys", `${kid}.public.jwk.json`), "utf8"));
    publicKeys.set(kid, createPublicKey({ key: jwk, format: "jwk" }));
  }
  return publicKeys.get(kid);
}

/**
 * Checks the §S7.3 signature of an overlay object: protected header {alg EdDSA, kid, b64 false, crit [b64]}, detached
 * payload = canonical JSON of the overlay without sig. Returns {ok, header}.
 */
export function verifyOverlaySig(overlay) {
  const { sig, ...rest } = overlay;
  const m = /^([A-Za-z0-9_-]+)\.\.([A-Za-z0-9_-]+)$/.exec(sig ?? "");
  if (!m) return { ok: false, header: null };
  const header = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
  if (header.alg !== "EdDSA" || header.b64 !== false || !Array.isArray(header.crit) || !header.crit.includes("b64")) return { ok: false, header };
  const input = Buffer.concat([Buffer.from(`${m[1]}.`, "ascii"), Buffer.from(canonical(rest), "utf8")]);
  return { ok: verify(null, input, testPublicKey(header.kid), Buffer.from(m[2], "base64url")), header };
}
