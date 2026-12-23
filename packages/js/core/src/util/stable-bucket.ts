/**
 * Stable buckets (§S1 "Stable buckets", §S4.4, §S12.2) and digest helpers.
 *
 * A percentage rollout reads the first four bytes of SHA-256(key) as an unsigned big-endian 32-bit integer b;
 * the item is in the bucket when b mod 100 < percent. Keys are UTF-8 encoded:
 *   overrides:   deviceId + ":" + override.id            (§S4.4)
 *   targeting:   deviceId + ":" + commandId              (§S12.2, Target.percent)
 *   experiments: unitId + ":" + experimentName           (unitId = device ID, or session ID when unit is session)
 */
import type { Sha256 } from "../types.js";
import { base32, toHex, utf8Encode } from "./encoding.js";

export async function sha256Bytes(sha256: Sha256, text: string): Promise<Uint8Array> {
  return await sha256(utf8Encode(text));
}

/** Lower-case hex SHA-256 of the UTF-8 bytes of `text` (§S4.5 |sha256). */
export async function sha256Hex(sha256: Sha256, text: string): Promise<string> {
  return toHex(await sha256Bytes(sha256, text));
}

/** The unsigned big-endian 32-bit integer formed by the first four digest bytes. */
export function bucketWord(digest: Uint8Array): number {
  if (digest.length < 4) throw new Error("digest shorter than 4 bytes");
  return ((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0;
}

/** b mod 100 for the key: a value in 0..99. */
export async function bucketOf(sha256: Sha256, key: string): Promise<number> {
  return bucketWord(await sha256Bytes(sha256, key)) % 100;
}

/** True when the key falls inside a `percent` rollout (0 never, 100 always). */
export async function inBucket(sha256: Sha256, key: string, percent: number): Promise<boolean> {
  if (percent >= 100) return true;
  if (percent <= 0) return false;
  return (await bucketOf(sha256, key)) < percent;
}

/** device.idShort: the first 12 characters of base32(sha256(id)) (§S4.5; RFC 4648 alphabet, upper case). */
export async function deviceIdShort(sha256: Sha256, deviceId: string): Promise<string> {
  return base32(await sha256Bytes(sha256, deviceId)).slice(0, 12);
}
