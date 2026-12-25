/**
 * DRM of the Shaka engine (WEB-2, §S5 DrmBridge, §S6): Shaka negotiates the key system with its own EME probes, but
 * every licence, server certificate and HLS AES-128 key request goes through OpenPlayer's license pipeline.
 *
 * How Shaka's requests reach the pipeline (Shaka Player 5.3.10):
 *  - Shaka picks a networking scheme plugin from the request URI *before* request filters run, so a filter cannot
 *    redirect a request to another plugin. The adapter therefore registers, in its NetworkingEngine request filter
 *    (which Shaka also copies into the NetworkingEngine of each load), a route for every LICENSE, SERVER_CERTIFICATE
 *    and KEY request object; the http/https scheme plugin that retry.ts installs once per shaka namespace looks the
 *    request object up and, when routed, answers with the pipeline's result instead of the network. The request
 *    object is the same from filter to plugin (Shaka mutates it in place).
 *  - Licence and certificate URIs Shaka sees are placeholders (`https://openplayer.invalid/license/<ks>`,
 *    `…/certificate/<ks>`) for systems whose URL the configuration gives, so the pipeline applies §S6.2 precedence;
 *    for the others Shaka keeps the manifest's URL, which the pipeline receives as the content's URL.
 *  - Shaka's own licence retries are off (drm.retryParameters: one attempt, no timeouts): §S6.4 step 5 is the
 *    pipeline's. A route that fails rejects with a CRITICAL shaka.util.Error so Shaka does not retry, and the adapter
 *    reports the pipeline's error code instead of Shaka's mapping.
 *
 * How Shaka's selection follows §S6.3: the plan of the DrmBridge becomes Shaka's configuration — preferredKeySystems
 * = the candidate strings of P ∩ C in P order; advanced.<string>.videoRobustness / audioRobustness = the candidate
 * lists (Shaka expands them video-major, as §S6.3 asks); every key-system string of a system that is not configured
 * is mapped (drm.keySystemsMapping) to an unsupported string, so Shaka's probe rejects it (set C); empty Widevine
 * robustness stays empty. Shaka then probes in its order (preferred first, then manifest order, systems with a
 * licence server first) and the adapter confirms the system it chose with DrmBridge.confirmKeySystem. Known limit:
 * Shaka maps a PlayReady system ID to one key-system string, so only the strongest configured PlayReady level is
 * probed (lab follow-up).
 */
import type { DrmPlan } from "@openplayer/core";

/** Placeholder licence URI of a system whose licence URL the configuration gives (never fetched). */
export const LICENSE_PLACEHOLDER = "https://openplayer.invalid/license/";
/** Placeholder server-certificate URI. */
export const CERTIFICATE_PLACEHOLDER = "https://openplayer.invalid/certificate/";
/** The key-system string non-configured systems are mapped to: no CDM supports it. */
export const EXCLUDED_KEY_SYSTEM = "org.openplayer.unconfigured";

/** Shaka's single-attempt retry parameters (the pipeline retries). */
export const NO_RETRY = { maxAttempts: 1, baseDelay: 0, backoffFactor: 1, fuzzFactor: 0, timeout: 0, connectionTimeout: 0, stallTimeout: 0 };

/** Shaka's `drm` configuration for a plan (§S6.3). */
export function shakaDrmConfig(plan: DrmPlan): Record<string, unknown> {
  const servers: Record<string, string> = {};
  const advanced: Record<string, Record<string, unknown>> = {};
  const preferred: string[] = [];
  const mapping: Record<string, string> = {};
  for (const s of plan.excluded) mapping[s] = EXCLUDED_KEY_SYSTEM;
  for (const sys of plan.systems) {
    const strings = [...new Set(sys.candidates.map((c) => c.keySystemString))];
    if (sys.keySystem === "playready" && strings.length) {
      // Shaka's parsers name PlayReady com.microsoft.playready: probe the strongest configured level's string.
      for (const s of ["com.microsoft.playready", "com.microsoft.playready.recommendation", "com.microsoft.playready.recommendation.3000"]) if (s !== strings[0]) mapping[s] = strings[0]!;
      delete mapping[strings[0]!];
    }
    for (const s of strings) {
      if (sys.licenseUrl) servers[s] = LICENSE_PLACEHOLDER + sys.keySystem;
      const own = sys.candidates.filter((c) => c.keySystemString === s);
      const a: Record<string, unknown> = {
        videoRobustness: [...new Set(own.map((c) => c.videoRobustness))],
        audioRobustness: [...new Set(own.map((c) => c.audioRobustness))],
        sessionType: sys.sessionType,
        persistentStateRequired: sys.persistentState === "required",
        distinctiveIdentifierRequired: false,
      };
      if (sys.certificateUrl) a.serverCertificateUri = CERTIFICATE_PLACEHOLDER + sys.keySystem;
      advanced[s] = a;
      if (sys.preferred && !preferred.includes(s)) preferred.push(s);
    }
  }
  for (const [from, to] of Object.entries(plan.mapping)) mapping[from] = to;
  return {
    servers,
    advanced,
    preferredKeySystems: preferred,
    keySystemsMapping: mapping,
    retryParameters: { ...NO_RETRY },
    defaultVideoRobustnessForWidevine: "",
    defaultAudioRobustnessForWidevine: "",
  };
}

/** The content's licence URL from a Shaka licence URI: null for a placeholder. */
export function contentLicenseUrl(uri: string | undefined | null): string | undefined {
  if (!uri || uri.startsWith(LICENSE_PLACEHOLDER) || uri.startsWith(CERTIFICATE_PLACEHOLDER)) return undefined;
  return uri;
}

/** shaka licenseRequestType → LicenseMessage kind. */
export function messageKind(t: string | null | undefined): "license" | "renewal" | "release" | "individualization" {
  if (t === "license-renewal") return "renewal";
  if (t === "license-release") return "release";
  if (t === "individualization-request") return "individualization";
  return "license";
}

// ---------------------------------------------------------------- request routes

/** What a route answers: the body (status 200) or a rejection. */
export type RouteHandler = (uri: string, requestType: number) => Promise<Uint8Array>;

const routes = new WeakMap<object, RouteHandler>();

/** Routes one Shaka request object through a handler (instead of the network). */
export function routeRequest(request: object, handler: RouteHandler): void {
  routes.set(request, handler);
}

/** The handler of a request object, if routed (the scheme-plugin wrapper of retry.ts asks). */
export function routeOf(request: unknown): RouteHandler | undefined {
  return request && typeof request === "object" ? routes.get(request) : undefined;
}
