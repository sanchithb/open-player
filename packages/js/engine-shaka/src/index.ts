/**
 * @openplayer/engine-shaka — Shaka Player 5 as an OpenPlayer engine (§S5). Register it with
 * OpenPlayer.registerPlugin(shakaEngine()); Shaka itself is loaded on first use (dynamic import).
 */
export { ShakaEngine, SHAKA_ENGINE_ID, SHAKA_VERSION_PINNED, shakaCanPlay, shakaCapabilities, shakaEngine, shakaEngineFactory } from "./shaka-engine.js";
export { SHAKA_MAPPING_TABLE, SHAKA_ROWS, SHAKA_SOURCE, isShakaError, requestTypeOf, shakaMapInput, shakaMessage, type ShakaErrorLike } from "./error-map.js";
export { audioTrackId, audioTrackOf, meetsRestrictions, metadataFromEmsg, metadataFromId3, metadataFromRegion, restrictionsOf, retryParams, shakaConfigFor, statsOf, textTrackOf, videoTrackId, videoTrackOf, videoTracksOf } from "./convert.js";
export { installRetryPolicy, isRetryableStatus } from "./retry.js";
export { loadShaka, normaliseShakaModule } from "./shaka-lib.js";
export type * from "./shaka-types.js";
