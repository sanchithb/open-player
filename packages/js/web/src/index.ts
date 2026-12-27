/**
 * @openplayer/web — OpenPlayer for web browsers (WEB track): the public `OpenPlayer` namespace (§S2.1), the
 * browser PlatformServices, the video host and the web error mapping. The player itself is @openplayer/core's
 * facade; engines are plugins (@openplayer/engine-shaka, @openplayer/engine-native).
 */
export { OpenPlayer, bindOverlayHost, create, isSupported, registerPlugin, registeredPlugins } from "./open-player.js";
export { VERSION as version, SPEC_VERSION as specVersion } from "./version.js";
export { createWebServices, createWebClock, browserDeviceInfo, createWebDevice, consoleSink, DEVICE_ID_KEY, type WebServicesOptions } from "./platform/web-services.js";
export { parseUserAgent, detectBrowser, deviceClassFor, type UaFacts, type UaHints } from "./platform/device.js";
export { WebStorage } from "./platform/storage.js";
export { createWebCrypto } from "./platform/crypto.js";
export { createFetchHttp } from "./platform/http.js";
export { createCapabilityProbe, PROBED_TYPES } from "./platform/capabilities.js";
export { EmePlatform, emeConfiguration, probeKeySystems, webDrmPlatform } from "./drm/eme-platform.js";
export { VideoHost, type VideoHostEvents } from "./view/video-host.js";
export { DomOverlayHost, HOST_ATTRIBUTE, isPseudoFullscreen, pseudoFullscreen, type DomOverlayHostOptions } from "./overlay/dom-host.js";
export { createWebStreams, type WebStreamsOptions } from "./platform/streams.js";
export { SecureStorage, SECURE_KEY_NAME, type SecureStorageOptions } from "./platform/secure-storage.js";
export { mediaErrorCode, mseCode, emeCode, exceptionName, mapWebError } from "./errors/web-errors.js";
export { webResources, bundledResources } from "./resources.js";
export type {
  AbrConstraints, AudioTrack, ConfigApi, CreateOptions, DiagnosticsApi, DrmApi, DrmRequest, DrmResponse, HostContext, OpenPlayerError, OverlayApi, PlaybackStats, Player,
  PlayerEvents, PlayerEventType, Plugin, PluginContext, SeekMethod, SideloadedTextTrack, Source, SupportReport, TextTrack, TimeRange,
  Unsubscribe, VideoTrack,
} from "@openplayer/core";
