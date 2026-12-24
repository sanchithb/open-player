/**
 * Shaka Player error codes → OpenPlayer codes (§S13.2), in the row format of schemas/errors/platform-mappings.json
 * so the same evaluation applies (EngineServices.mapError: the shared common rules first, then these rows in
 * order, then the fallback 3003). Proposed as source `shaka` for platform-mappings.json (WEB-1 report).
 *
 * Platform code: `shaka:<shaka.util.Error.code>` (decimal), e.g. shaka:1001. Exception: shaka:3016 VIDEO_ERROR
 * carries a MediaError code in data[0]; it is reported as `mediaerror:<code>` and mapped with the web-mediaerror
 * source, the message naming shaka 3016.
 *
 * Context the adapter extracts from shaka.util.Error.data: httpStatus (1001 data[1]; 6007 data[0] is the network
 * error and is read recursively), requestType (data[4] of 1001, data[2] of 1002, data[1] of 1003, translated from
 * NetworkingEngine.RequestType: MANIFEST → manifest, SEGMENT → segment (init for INIT_SEGMENT), LICENSE → license,
 * SERVER_CERTIFICATE → certificate, KEY → key, others → other), online (navigator.onLine), fatal (severity
 * CRITICAL). Shaka errors with severity RECOVERABLE become warnings; CRITICAL ones are fatal.
 *
 * Rows are evaluated in array order; wildcards are written only where no longer code shares the prefix (codes of
 * category 10, ADS, are listed one by one because "shaka:10*" would also match 1000–1011).
 */
import type { MapInput, MappingRule, MappingSource, NetRequestType } from "@openplayer/core";

export const SHAKA_SOURCE: MappingSource & { title: string; codeFormat: string; platforms: string[] } = {
  id: "shaka",
  title: "Shaka Player shaka.util.Error",
  namespaces: ["shaka"],
  codeFormat: "shaka.util.Error.code as a decimal integer: shaka:1001. VIDEO_ERROR (3016) is reported as mediaerror:<MediaError.code> (source web-mediaerror).",
  platforms: ["web", "tizen", "webos", "vidaa", "titan", "vizio", "whale", "foxxum", "hbbtv", "opapp", "cast", "playstation", "kaios", "xbox"],
  fallbackCode: 3003,
};

type Row = MappingRule & { platformName: string; notes?: string };

const r = (id: string, platformCode: string, platformName: string, code: number | null, conditions?: MappingRule["conditions"], notes?: string): Row => {
  const row: Row = { id: `shaka-${id}`, source: "shaka", platformCode, platformName, code };
  if (conditions) row.conditions = conditions;
  if (notes) row.notes = notes;
  return row;
};

/** The table, in evaluation order. `normative` is absent: §S13.2 has no Shaka examples, so every row is a WEB-1 proposal. */
export const SHAKA_ROWS: Row[] = [
  // NETWORK (1xxx); the common rules (451/403-geo → 1008, manifest 404/410 → 2009) are evaluated first.
  r("bad-status-license-4xx", "shaka:1001", "BAD_HTTP_STATUS", 4004, { requestType: ["license"], httpStatusRange: { min: 400, max: 499 } }, "License server refused the request (§S6.4)."),
  r("bad-status-license", "shaka:1001", "BAD_HTTP_STATUS", 4003, { requestType: ["license", "certificate"] }),
  r("bad-status", "shaka:1001", "BAD_HTTP_STATUS", 1002, undefined, "Fatal for manifests (1002–1004 escalation)."),
  r("http-error-offline", "shaka:1002", "HTTP_ERROR", 1001, { online: false }),
  r("http-error-license", "shaka:1002", "HTTP_ERROR", 4003, { requestType: ["license", "certificate"] }),
  r("http-error", "shaka:1002", "HTTP_ERROR", 1002, undefined, "No response (connection, DNS, CORS or mixed-content failure)."),
  r("timeout-license", "shaka:1003", "TIMEOUT", 4003, { requestType: ["license", "certificate"] }),
  r("timeout", "shaka:1003", "TIMEOUT", 1003),
  r("unsupported-scheme", "shaka:1000", "UNSUPPORTED_SCHEME", 2002),
  r("malformed-data-uri", "shaka:1004", "MALFORMED_DATA_URI", 2001),
  r("request-filter", "shaka:1006", "REQUEST_FILTER_ERROR", 3003),
  r("response-filter", "shaka:1007", "RESPONSE_FILTER_ERROR", 3003),
  r("attempts-exhausted", "shaka:1010", "ATTEMPTS_EXHAUSTED", 1007, undefined, "Every retry and base URL failed."),
  r("segment-missing", "shaka:1011", "SEGMENT_MISSING", 2005),
  // TEXT (2xxx)
  r("text", "shaka:2*", "TEXT category", 3008, undefined, "Text parse and sideload failures: the text track is disabled."),
  // MEDIA (3xxx)
  r("video-error", "shaka:3016", "VIDEO_ERROR", 3001, undefined, "Only when data[0] carries no MediaError code; otherwise mediaerror:<code> via web-mediaerror."),
  r("quota", "shaka:3017", "QUOTA_EXCEEDED_ERROR", 3009),
  r("mse-failed", "shaka:3014", "MEDIA_SOURCE_OPERATION_FAILED", 3003),
  r("mse-threw", "shaka:3015", "MEDIA_SOURCE_OPERATION_THREW", 3003),
  r("streaming-not-allowed", "shaka:3024", "STREAMING_NOT_ALLOWED", 3003, undefined, "ManagedMediaSource disallowed streaming."),
  // MANIFEST (4xxx)
  r("unknown-manifest", "shaka:4000", "UNABLE_TO_GUESS_MANIFEST_TYPE", 2002),
  r("dash-container", "shaka:4006", "DASH_UNSUPPORTED_CONTAINER", 2002),
  r("no-common-key-system", "shaka:4008", "DASH_NO_COMMON_KEY_SYSTEM", 4001),
  r("restrictions", "shaka:4012", "RESTRICTIONS_CANNOT_BE_MET", 2003),
  r("hls-keyformats", "shaka:4026", "HLS_KEYFORMATS_NOT_SUPPORTED", 4001),
  r("browser-unsupported", "shaka:4032", "CONTENT_UNSUPPORTED_BY_BROWSER", 3002),
  r("text-to-live", "shaka:4033", "CANNOT_ADD_EXTERNAL_TEXT_TO_LIVE_STREAM", 3008),
  r("no-variants", "shaka:4036", "NO_VARIANTS", 2003),
  r("inconsistent-drm", "shaka:4038", "INCONSISTENT_DRM_ACROSS_PERIODS", 2008),
  r("hls-encrypted-ts", "shaka:4040", "HLS_MSE_ENCRYPTED_MP2T_NOT_SUPPORTED", 2002, undefined, "2002 lets the native engine (Safari) take over."),
  r("hls-legacy-apple-keys", "shaka:4041", "HLS_MSE_ENCRYPTED_LEGACY_APPLE_MEDIA_KEYS_NOT_SUPPORTED", 2002),
  r("no-web-crypto", "shaka:4042", "NO_WEB_CRYPTO_API", 2002, undefined, "AES-128 needs WebCrypto (secure context)."),
  r("thumbnails-to-live", "shaka:4045", "CANNOT_ADD_EXTERNAL_THUMBNAILS_TO_LIVE_STREAM", 2008),
  r("aes-key-length", "shaka:4049", "AES_128_INVALID_KEY_LENGTH", 4005),
  r("dash-aes-conflict", "shaka:4050", "DASH_CONFLICTING_AES_128", 2008),
  r("dash-aes-unsupported", "shaka:4051", "DASH_UNSUPPORTED_AES_128", 2008),
  r("dash-legacy-apple-keys", "shaka:4054", "DASH_MSE_ENCRYPTED_LEGACY_APPLE_MEDIA_KEYS_NOT_SUPPORTED", 2002),
  r("chapters-to-live", "shaka:4055", "CANNOT_ADD_EXTERNAL_CHAPTERS_TO_LIVE_STREAM", 2008),
  r("webtransport-missing", "shaka:4056", "WEBTRANSPORT_NOT_AVAILABLE", 2002),
  r("webtransport-init", "shaka:4057", "WEBTRANSPORT_INITIALIZATION_FAILED", 1002),
  r("msf-vod", "shaka:4058", "MSF_VOD_CONTENT_NOT_SUPPORTED", 2002),
  r("gcm-segment", "shaka:4060", "HLS_INVALID_GCM_SEGMENT", 3001),
  r("dash-essential", "shaka:4063", "DASH_UNSUPPORTED_ESSENTIAL_PROPERTY", 2008),
  r("msf-catalog-timeout", "shaka:4064", "MSF_CATALOG_TIMEOUT", 1003),
  r("msf-closed", "shaka:4065", "MSF_CONNECTION_CLOSED", 1002),
  r("msf-subscribe", "shaka:4066", "MSF_SUBSCRIBE_FAILED", 1002),
  r("msf-compression", "shaka:4067", "MSF_UNSUPPORTED_COMPRESSION", 2002),
  r("msf-catalog-version", "shaka:4068", "MSF_UNSUPPORTED_CATALOG_VERSION", 2002),
  r("mkv-no-tracks", "shaka:4071", "MKV_NO_SUPPORTED_TRACKS", 2003),
  r("manifest", "shaka:4*", "MANIFEST category", 2001, undefined, "Every other manifest error is a parse error (invalid XML, missing tags or attributes …)."),
  // STREAMING (5xxx)
  r("streaming", "shaka:5*", "STREAMING category", 3003),
  // DRM (6xxx)
  r("no-key-systems", "shaka:6000", "NO_RECOGNIZED_KEY_SYSTEMS", 4001),
  r("key-system-config", "shaka:6001", "REQUESTED_KEY_SYSTEM_CONFIG_UNAVAILABLE", 4001),
  r("create-cdm", "shaka:6002", "FAILED_TO_CREATE_CDM", 4012),
  r("attach-cdm", "shaka:6003", "FAILED_TO_ATTACH_TO_VIDEO", 4012),
  r("server-certificate", "shaka:6004", "INVALID_SERVER_CERTIFICATE", 4002),
  r("create-session", "shaka:6005", "FAILED_TO_CREATE_SESSION", 4006),
  r("generate-request", "shaka:6006", "FAILED_TO_GENERATE_LICENSE_REQUEST", 4006),
  r("license-request-4xx", "shaka:6007", "LICENSE_REQUEST_FAILED", 4004, { httpStatusRange: { min: 400, max: 499 } }),
  r("license-request", "shaka:6007", "LICENSE_REQUEST_FAILED", 4003),
  r("license-rejected", "shaka:6008", "LICENSE_RESPONSE_REJECTED", 4005),
  r("no-drm-info", "shaka:6010", "ENCRYPTED_CONTENT_WITHOUT_DRM_INFO", 4001),
  r("no-license-server", "shaka:6012", "NO_LICENSE_SERVER_GIVEN", 4009),
  r("offline-session-removed", "shaka:6013", "OFFLINE_SESSION_REMOVED", 4040),
  r("expired", "shaka:6014", "EXPIRED", 4011),
  r("certificate-required", "shaka:6015", "SERVER_CERTIFICATE_REQUIRED", 4002),
  r("init-data", "shaka:6016", "INIT_DATA_TRANSFORM_ERROR", 4006),
  r("certificate-request", "shaka:6017", "SERVER_CERTIFICATE_REQUEST_FAILED", 4002),
  r("hdcp", "shaka:6018", "MIN_HDCP_VERSION_NOT_MATCH", 4010),
  r("hdcp-check", "shaka:6019", "ERROR_CHECKING_HDCP_VERSION", 4012),
  r("no-eme", "shaka:6020", "MISSING_EME_SUPPORT", 4001),
  r("drm", "shaka:6*", "DRM category", 4012),
  // PLAYER (7xxx): interruptions caused by our own unload()/load() raise nothing.
  r("load-interrupted", "shaka:7000", "LOAD_INTERRUPTED", null),
  r("operation-aborted", "shaka:7001", "OPERATION_ABORTED", null),
  r("no-video-element", "shaka:7002", "NO_VIDEO_ELEMENT", 3006),
  r("destroyed", "shaka:7003", "OBJECT_DESTROYED", null),
  r("not-loaded", "shaka:7004", "CONTENT_NOT_LOADED", null),
  r("preload-destroyed", "shaka:7006", "PRELOAD_DESTROYED", null),
  // ADS (10xxx): listed one by one.
  r("ads-vast-xml", "shaka:10007", "VAST_INVALID_XML", 5002),
  r("ads-mediatailor", "shaka:10010", "MEDIATAILOR_REQUEST_FAILED", 5009),
  r("ads-cs-sdk", "shaka:10000", "CS_IMA_SDK_MISSING", 5001),
  r("ads-ss-sdk", "shaka:10002", "SS_IMA_SDK_MISSING", 5009),
  r("ads-dai-pending", "shaka:10004", "CURRENT_DAI_REQUEST_NOT_FINISHED", 5009),
  r("ads-cs-container", "shaka:10008", "CS_AD_CONTAINER_MISSING", 5001),
  r("ads-ss-container", "shaka:10009", "SS_AD_CONTAINER_MISSING", 5009),
];

export const SHAKA_MAPPING_TABLE = { sources: [SHAKA_SOURCE], rows: SHAKA_ROWS };

/** shaka.net.NetworkingEngine.RequestType / AdvancedRequestType values (Shaka 5.3). */
export const RequestTypeCodes = { MANIFEST: 0, SEGMENT: 1, LICENSE: 2, APP: 3, TIMING: 4, SERVER_CERTIFICATE: 5, KEY: 6, ADS: 7, CONTENT_STEERING: 8, CMCD: 9, SESSION_DATA: 10, FINGERPRINT: 11, PLAYLIST: 12, EVENT_CALLBACK: 13 } as const;
export const AdvancedRequestTypeCodes = { INIT_SEGMENT: 0, MEDIA_SEGMENT: 1, MEDIA_PLAYLIST: 2, MASTER_PLAYLIST: 3, MPD: 4 } as const;

/** §S5 request type of a Shaka request. */
export function requestTypeOf(type: number | undefined, advanced?: number): NetRequestType {
  switch (type) {
    case RequestTypeCodes.MANIFEST:
    case RequestTypeCodes.PLAYLIST:
      return "manifest";
    case RequestTypeCodes.SEGMENT:
      return advanced === AdvancedRequestTypeCodes.INIT_SEGMENT ? "init" : "segment";
    case RequestTypeCodes.LICENSE:
      return "license";
    case RequestTypeCodes.SERVER_CERTIFICATE:
      return "certificate";
    case RequestTypeCodes.KEY:
      return "key";
    default:
      return "other";
  }
}

/** The members of shaka.util.Error the mapping reads. */
export interface ShakaErrorLike {
  code: number;
  severity?: number;
  category?: number;
  data?: unknown[];
  message?: string;
}

export function isShakaError(e: unknown): e is ShakaErrorLike {
  return typeof e === "object" && e !== null && typeof (e as { code?: unknown }).code === "number" && Array.isArray((e as { data?: unknown }).data ?? []) && ("category" in (e as object) || "severity" in (e as object));
}

function httpStatusOf(e: ShakaErrorLike, depth = 0): number | undefined {
  const d = e.data ?? [];
  if (e.code === 1001 && typeof d[1] === "number") return d[1];
  if (depth < 3) for (const x of d) if (isShakaError(x)) {
    const s = httpStatusOf(x, depth + 1);
    if (s !== undefined) return s;
  }
  return undefined;
}

function requestTypeFromData(e: ShakaErrorLike, depth = 0): NetRequestType | undefined {
  const d = e.data ?? [];
  const at = e.code === 1001 ? 4 : e.code === 1002 ? 2 : e.code === 1003 ? 1 : -1;
  if (at >= 0 && typeof d[at] === "number") return requestTypeOf(d[at] as number);
  if (e.code >= 6000 && e.code < 7000 && e.code !== 6004 && e.code !== 6015 && e.code !== 6017) {
    for (const x of d) if (isShakaError(x)) return requestTypeFromData(x, depth + 1) ?? "license";
  }
  if (depth < 3) for (const x of d) if (isShakaError(x)) {
    const t = requestTypeFromData(x, depth + 1);
    if (t) return t;
  }
  return undefined;
}

function urlOf(e: ShakaErrorLike): string | undefined {
  const d = e.data ?? [];
  if ((e.code === 1001 || e.code === 1002 || e.code === 1003) && typeof d[0] === "string") return d[0];
  for (const x of d) if (isShakaError(x)) return urlOf(x);
  return undefined;
}

/** Inputs of the §S13.2 evaluation for a Shaka error. */
export function shakaMapInput(e: ShakaErrorLike, online: boolean | null): MapInput & { url?: string } {
  const d = e.data ?? [];
  if (e.code === 3016 && typeof d[0] === "number") {
    return { source: "web-mediaerror", platformCode: `mediaerror:${d[0]}`, context: { fatal: e.severity === 2 } };
  }
  const input: MapInput & { url?: string } = { source: "shaka", platformCode: `shaka:${e.code}`, context: { fatal: e.severity === 2 } };
  const status = httpStatusOf(e);
  if (status !== undefined) input.httpStatus = status;
  const rt = requestTypeFromData(e);
  if (rt) input.context!.requestType = rt;
  if (online !== null) input.context!.online = online;
  const reason = e.code === 1001 && d[3] && typeof d[3] === "object" ? (d[3] as Record<string, string>)["x-openplayer-reason"] : undefined;
  if (typeof reason === "string") input.context!.reasonHeader = reason;
  const url = urlOf(e);
  if (url) input.url = url;
  return input;
}

/** A developer message for a Shaka error. */
export function shakaMessage(e: ShakaErrorLike): string {
  const name = SHAKA_ROWS.find((x) => x.platformCode === `shaka:${e.code}`)?.platformName;
  const detail = (e.data ?? []).filter((x) => typeof x === "string" || typeof x === "number").slice(0, 3).join(", ");
  return `shaka ${e.code}${name ? ` ${name}` : ""}${detail ? ` (${detail})` : ""}`;
}
