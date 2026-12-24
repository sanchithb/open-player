/**
 * Sub-APIs whose phase has not been reached (§S2.1 table): they exist with their full shape so applications
 * compile against the final API, and every method rejects (asynchronous methods) or throws (synchronous ones)
 * OpenPlayerError 9002 FEATURE_UNSUPPORTED with a message naming the phase that brings it.
 */
import type { OpenPlayerError } from "../errors/error.js";
import type { AdsApi, AnalyticsApi, CaptionsApi, CommandApi, DrmApi, LiveTvApi, OfflineApi, ThumbnailApi, TimelineApi } from "./api.js";

/** Phase (blueprint V.0) and WEB task that bring each sub-API. */
export const SUBAPI_PHASES = {
  drm: "P2 (WEB-2)",
  overlaysUpdate: "P3 (WEB-3)",
  commands: "P3 (WEB-3)",
  analytics: "P4 (WEB-4)",
  statsOverlay: "P4/P5 (WEB-4, WEB-5)",
  timeline: "P5 (WEB-5)",
  thumbnails: "P5 (WEB-5)",
  captions: "P5 (WEB-5)",
  ui: "P5 (WEB-5)",
  ads: "P6 (WEB-6)",
  liveTv: "P8 (WEB-8)",
  offline: "P8 (offline downloads; browsers offer none)",
} as const;

type Raise = (message: string) => OpenPlayerError;

function sync(raise: Raise, api: string, method: string, phase: string): () => never {
  return () => {
    throw raise(`${api}.${method}() is not available yet: ${phase}`);
  };
}

function async(raise: Raise, api: string, method: string, phase: string): () => Promise<never> {
  return () => Promise.reject(raise(`${api}.${method}() is not available yet: ${phase}`));
}

/** Builds the not-yet-available sub-APIs. `raise` creates the 9002 error (and may check destroyed → 9010 first). */
export function unsupportedApis(raise: Raise): {
  drm: DrmApi; commands: CommandApi; timeline: TimelineApi; thumbnails: ThumbnailApi; ads: AdsApi; analytics: AnalyticsApi;
  captions: CaptionsApi; liveTv: LiveTvApi; offline: OfflineApi;
} {
  const P = SUBAPI_PHASES;
  return {
    drm: {
      getKeySystem: sync(raise, "drm", "getKeySystem", P.drm),
      getSecurityLevel: sync(raise, "drm", "getSecurityLevel", P.drm),
      getHdcpLevel: async(raise, "drm", "getHdcpLevel", P.drm),
      prefetchLicense: async(raise, "drm", "prefetchLicense", P.drm),
      setRequestFilter: sync(raise, "drm", "setRequestFilter", P.drm),
      setResponseFilter: sync(raise, "drm", "setResponseFilter", P.drm),
      listOfflineLicenses: async(raise, "drm", "listOfflineLicenses", P.drm),
      removeOfflineLicense: async(raise, "drm", "removeOfflineLicense", P.drm),
    },
    commands: {
      connect: async(raise, "commands", "connect", P.commands),
      disconnect: async(raise, "commands", "disconnect", P.commands),
      status: sync(raise, "commands", "status", P.commands),
      registerHandler: sync(raise, "commands", "registerHandler", P.commands),
      getInbox: async(raise, "commands", "getInbox", P.commands),
      markRead: async(raise, "commands", "markRead", P.commands),
      deleteMessage: async(raise, "commands", "deleteMessage", P.commands),
    },
    timeline: {
      addMarker: sync(raise, "timeline", "addMarker", P.timeline),
      addMarkers: sync(raise, "timeline", "addMarkers", P.timeline),
      removeMarker: sync(raise, "timeline", "removeMarker", P.timeline),
      getMarkers: sync(raise, "timeline", "getMarkers", P.timeline),
      getChapters: sync(raise, "timeline", "getChapters", P.timeline),
      setSpoilerFree: sync(raise, "timeline", "setSpoilerFree", P.timeline),
      setHeatmap: sync(raise, "timeline", "setHeatmap", P.timeline),
    },
    thumbnails: {
      get: async(raise, "thumbnails", "get", P.thumbnails),
      preload: async(raise, "thumbnails", "preload", P.thumbnails),
    },
    ads: {
      setEnabled: sync(raise, "ads", "setEnabled", P.ads),
      scheduleBreak: sync(raise, "ads", "scheduleBreak", P.ads),
      getBreaks: sync(raise, "ads", "getBreaks", P.ads),
      skip: async(raise, "ads", "skip", P.ads),
      clickThrough: async(raise, "ads", "clickThrough", P.ads),
      showPauseAd: async(raise, "ads", "showPauseAd", P.ads),
    },
    analytics: {
      track: sync(raise, "analytics", "track", P.analytics),
      setUser: sync(raise, "analytics", "setUser", P.analytics),
      setGroups: sync(raise, "analytics", "setGroups", P.analytics),
      setConsent: sync(raise, "analytics", "setConsent", P.analytics),
      flush: async(raise, "analytics", "flush", P.analytics),
    },
    captions: {
      getStyle: sync(raise, "captions", "getStyle", P.captions),
      setStyle: sync(raise, "captions", "setStyle", P.captions),
      resetStyle: sync(raise, "captions", "resetStyle", P.captions),
      getSystemStyle: async(raise, "captions", "getSystemStyle", P.captions),
    },
    liveTv: {
      setChannels: sync(raise, "liveTv", "setChannels", P.liveTv),
      zap: async(raise, "liveTv", "zap", P.liveTv),
      getEpg: async(raise, "liveTv", "getEpg", P.liveTv),
      startOver: async(raise, "liveTv", "startOver", P.liveTv),
    },
    offline: {
      download: async(raise, "offline", "download", P.offline),
      list: async(raise, "offline", "list", P.offline),
      pause: async(raise, "offline", "pause", P.offline),
      resume: async(raise, "offline", "resume", P.offline),
      remove: async(raise, "offline", "remove", P.offline),
      renewLicense: async(raise, "offline", "renewLicense", P.offline),
    },
  };
}
