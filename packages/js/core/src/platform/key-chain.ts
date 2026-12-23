/**
 * Per-platform maps and key chains (§S1 "Per-platform maps", Appendix C1).
 *
 * A device resolves maps such as drm.preferred, playback.engine and streaming.buffer.maxMemoryMB with its key
 * chain, most specific first: device class, web-<browser> and <browser> (browsers only), platform ID, platform
 * family, form factor, then "default". Duplicates are dropped and the first key present in the map wins.
 */
import type { BrowserId, DeviceClass, FormFactor, PlatformFamily, PlatformId } from "../types.js";
import { isPlainObject } from "../util/json.js";

export interface KeyChainDevice {
  deviceClass?: DeviceClass | undefined;
  /** Set only when the package runs in one of the six named browsers. */
  browser?: BrowserId | undefined;
  platform: PlatformId;
  family: PlatformFamily;
  formFactor: FormFactor;
}

export function keyChain(device: KeyChainDevice): string[] {
  const keys: string[] = [];
  const add = (k: string | undefined): void => {
    if (k && !keys.includes(k)) keys.push(k);
  };
  add(device.deviceClass);
  if (device.browser) {
    add(`web-${device.browser}`);
    add(device.browser);
  }
  add(device.platform);
  add(device.family);
  add(device.formFactor);
  add("default");
  return keys;
}

/** Returns the entry of the first chain key present in the map, or undefined. */
export function resolvePlatformMap<T>(map: Readonly<Record<string, T>>, chain: readonly string[]): T | undefined {
  for (const k of chain) if (Object.prototype.hasOwnProperty.call(map, k)) return map[k];
  return undefined;
}

/**
 * Resolves a config value that may be either a plain value or a per-platform map: objects are resolved with
 * the chain, anything else is returned unchanged.
 */
export function resolvePerPlatform<T>(value: T | Readonly<Record<string, T>>, chain: readonly string[]): T | undefined {
  if (isPlainObject(value)) return resolvePlatformMap(value as Record<string, T>, chain);
  return value as T;
}
