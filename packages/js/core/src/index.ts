/**
 * @openplayer/core — platform-neutral spec logic shared by every TypeScript package and used by the
 * reference conformance agent. Pure TypeScript: no DOM and no Node APIs; platform services (digest, random
 * bytes, clocks, validation, logging) are injected.
 */
export * from "./types.js";
export * from "./random/reference-generator.js";
export * from "./util/encoding.js";
export * from "./util/json.js";
export * from "./util/stable-bucket.js";
export * from "./util/version.js";
export * from "./platform/key-chain.js";
export * from "./config/schema-walk.js";
export * from "./config/merge.js";
export * from "./config/overrides.js";
export * from "./config/locks.js";
export * from "./config/macros.js";
export * from "./config/config-manager.js";
export * from "./policy/guards.js";
export * from "./clock/virtual-clock.js";
export * from "./state/state-machine.js";
export * from "./overlay/geometry.js";
export * from "./overlay/layout.js";
export * from "./overlay/scheduler.js";
export * from "./overlay/model.js";
export * from "./overlay/validate.js";
export * from "./overlay/motion.js";
export * from "./overlay/render.js";
export * from "./overlay/inband.js";
export * from "./overlay/qr.js";
export * from "./security/keyset.js";
export * from "./policy/target.js";
export * from "./commands/envelope.js";
export * from "./commands/acks.js";
export * from "./commands/stores.js";
export * from "./commands/transports.js";
export * from "./commands/channel.js";
export * from "./util/cbor.js";
export * from "./errors/error.js";
export * from "./errors/mapping.js";
export * from "./util/sha256.js";
export * from "./util/uuid.js";
export * from "./config/jws.js";
export * from "./platform/services.js";
export * from "./engine/types.js";
export * from "./engine/emitter.js";
export * from "./drm/index.js";
export * from "./player/index.js";

export const CORE_VERSION = "0.0.0";
export const SPEC_VERSION = "1.0";
