/**
 * Templated requests (§S4.5) the player builds for its own endpoints (remote configuration, log upload). The
 * license pipeline itself (§S6.4) is the DrmManager in ../drm/.
 */
import type { OpenPlayerError } from "../errors/error.js";
import type { HttpResponseData } from "../platform/services.js";
import { KEY_SYSTEM_STRINGS } from "../drm/keysystems.js";

export interface TemplatedRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  /** Text body template (macros expanded). */
  body?: string;
  /** Binary body sent unchanged. */
  bodyBytes?: Uint8Array;
}

export interface TemplatedRequestOptions {
  purpose: string;
  contentId?: string;
  keySystem?: string;
  drmTemplate?: boolean;
  challenge?: Uint8Array;
  timeoutMs?: number;
  /** Errors are fatal when the request is needed (license), warnings otherwise (remote config). */
  needed: boolean;
}

export interface TemplatedResponse {
  response?: HttpResponseData;
  error?: OpenPlayerError;
  networkError?: string;
}

/** Default CDM identifier (EME key-system string) of each key system (§S6.1). */
export const CDM_IDS: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(KEY_SYSTEM_STRINGS).map(([k, v]) => [k, v[0]!]));
