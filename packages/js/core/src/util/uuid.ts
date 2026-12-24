/**
 * UUIDs (§S1 IDs): version 7 for players, sessions, events and batches; version 4 for the `${uuid}` generator.
 * Random bits always come from the platform CSPRNG, never from the seeded reference generator.
 */
import { toHex } from "./encoding.js";

function format(b: Uint8Array): string {
  const h = toHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Lower-case UUID version 7 (RFC 9562) from a wall-clock time in epoch ms and CSPRNG bits. */
export function uuidv7(ms: number, randomBytes: (n: number) => Uint8Array): string {
  const b = new Uint8Array(16);
  const rnd = randomBytes(10);
  let t = Math.max(0, Math.floor(ms));
  for (let i = 5; i >= 0; i--) {
    b[i] = t % 256;
    t = Math.floor(t / 256);
  }
  b[6] = 0x70 | (rnd[0]! & 0x0f);
  b[7] = rnd[1]!;
  b[8] = 0x80 | (rnd[2]! & 0x3f);
  for (let i = 0; i < 7; i++) b[9 + i] = rnd[3 + i]!;
  return format(b);
}

/** Lower-case UUID version 4 (RFC 9562). */
export function uuidv4(randomBytes: (n: number) => Uint8Array): string {
  const b = Uint8Array.from(randomBytes(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return format(b);
}

/** ISO-8601 UTC with milliseconds (§S1 wall clock). */
export function isoMillis(ms: number): string {
  return new Date(ms).toISOString();
}
