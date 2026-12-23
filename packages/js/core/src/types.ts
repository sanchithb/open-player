/**
 * Shared JSON and spec-level types used across the core modules.
 * Field names follow §S1 (camelCase in config and API, snake_case in analytics records).
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
export type JsonArray = JsonValue[];

/** Canonical platform identifiers (§S1, schemas/common.schema.json PlatformId). */
export const PLATFORM_IDS = [
  "web", "tizen", "webos", "vidaa", "titan", "vizio", "whale", "foxxum", "hbbtv", "opapp", "cast", "playstation", "kaios",
  "android", "androidtv", "fireos", "vega",
  "ios", "ipados", "tvos", "macos", "visionos",
  "linux", "rdk", "windows", "xbox",
  "roku", "harmony",
] as const;
export type PlatformId = (typeof PLATFORM_IDS)[number];

/** Implementation family of the running package (§S1). */
export type PlatformFamily = "web" | "android" | "apple" | "native" | "roku" | "harmony";
/** Form factor (§S1, §S14.5). */
export type FormFactor = "tv" | "mobile" | "desktop";
/** Device performance class (§S4.5). */
export type DeviceClass = "low" | "mid" | "high";
/** Browsers that contribute `web-<browser>` and `<browser>` keys to the key chain (§S1). */
export type BrowserId = "chrome" | "edge" | "firefox" | "safari" | "samsung-internet" | "opera";

/** Playback states (§S3). */
export type PlayerState =
  | "idle" | "loading" | "ready" | "playing" | "paused" | "buffering"
  | "seeking" | "ended" | "stopped" | "error" | "destroyed";

/** Error severity (§S13.1). */
export type ErrorSeverity = "fatal" | "recoverable" | "warning";
/** Error category (§S13.1). */
export type ErrorCategory =
  | "network" | "manifest" | "media" | "drm" | "ads" | "overlay" | "command" | "config"
  | "security" | "analytics" | "storage" | "platform";

/**
 * SHA-256 digest function injected by the platform (§S1 stable buckets, §S4.5 |sha256).
 * May be synchronous (Node `createHash`) or asynchronous (WebCrypto `subtle.digest`).
 */
export type Sha256 = (data: Uint8Array) => Uint8Array | Promise<Uint8Array>;

/** Logger injected by the platform; the core never writes to a console itself. */
export interface CoreLogger {
  log(level: "trace" | "debug" | "info" | "warn" | "error", category: string, message: string, data?: JsonObject): void;
}

export const NULL_LOGGER: CoreLogger = { log: () => undefined };
