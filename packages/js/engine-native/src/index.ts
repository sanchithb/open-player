/**
 * @openplayer/engine-native — the HTML media element as an OpenPlayer engine (§S5): Safari HLS and progressive
 * files. Register it with OpenPlayer.registerPlugin(nativeEngine()).
 */
export { NativeEngine, NATIVE_ENGINE_ID, nativeCanPlay, nativeCapabilities, nativeEngine, nativeEngineFactory } from "./native-engine.js";
export { audioTracksOf, metadataFromCue, metadataFromCues, rangesOf, resolveStart, textTracksOf, type AudioTrackLike, type DataCueLike, type TextTrackLike } from "./media.js";
