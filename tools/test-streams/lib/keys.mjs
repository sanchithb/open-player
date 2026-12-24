// Test key fixture (fixtures/keys.json): ClearKey KID/key pairs and HLS AES-128 keys. TEST ONLY.
import { readFileSync } from "node:fs";
import { DEFAULT_KEYS_FILE, hexToUuid, toB64url } from "./util.mjs";

const HEX16 = /^[0-9a-f]{32}$/;

/**
 * Loads and checks a key file. Returns
 *   { file, clearkey: [{label, kid, key, kidB64, keyB64, kidUuid, streams}], aes128: [{name, label, key, streams}],
 *     findClearKey(kidHex), findAes128(name) }.
 * Hex values are lower case; base64url values have no padding (W3C Clear Key format).
 */
export function loadKeys(file = DEFAULT_KEYS_FILE) {
  const doc = JSON.parse(readFileSync(file, "utf8"));
  const check = (v, what) => {
    const h = String(v ?? "").toLowerCase();
    if (!HEX16.test(h)) throw new Error(`${file}: ${what} must be 32 hex digits`);
    return h;
  };
  const clearkey = (doc.clearkey ?? []).map((e, i) => {
    const kid = check(e.kid, `clearkey[${i}].kid`);
    const key = check(e.key, `clearkey[${i}].key`);
    return {
      label: e.label ?? kid,
      kid,
      key,
      kidB64: toB64url(Buffer.from(kid, "hex")),
      keyB64: toB64url(Buffer.from(key, "hex")),
      kidUuid: hexToUuid(kid),
      streams: e.streams ?? [],
    };
  });
  const aes128 = (doc.aes128 ?? []).map((e, i) => {
    if (typeof e.name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(e.name)) throw new Error(`${file}: aes128[${i}].name must be kebab-case`);
    return { name: e.name, label: e.label ?? e.name, key: check(e.key, `aes128[${i}].key`), streams: e.streams ?? [] };
  });
  const byKid = new Map(clearkey.map((k) => [k.kid, k]));
  const byName = new Map(aes128.map((k) => [k.name, k]));
  return {
    file,
    clearkey,
    aes128,
    findClearKey: (kidHex) => byKid.get(String(kidHex).toLowerCase()) ?? null,
    findAes128: (name) => byName.get(name) ?? null,
  };
}

/** The key of a stream, by stream id: {kind: "clearkey" | "aes128", ...entry} or null. */
export function keyForStream(keys, streamId) {
  const ck = keys.clearkey.find((k) => k.streams.includes(streamId));
  if (ck) return { kind: "clearkey", ...ck };
  const aes = keys.aes128.find((k) => k.streams.includes(streamId));
  return aes ? { kind: "aes128", ...aes } : null;
}
