---
id: "S13-errors"
title: "S13. Errors"
sidebar_label: "S13. Errors"
sidebar_position: 13
slug: "/s13-errors"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S13. Errors") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S13. Errors

## S13.1 Error object

```ts
interface OpenPlayerError {
  code: number;                  // §S13.3
  name: string;                  // e.g. 'DRM_LICENSE_REJECTED'
  category: 'network' | 'manifest' | 'media' | 'drm' | 'ads' | 'overlay' | 'command' | 'config' | 'security' | 'analytics' | 'storage' | 'platform';
  severity: 'fatal' | 'recoverable' | 'warning';
  message: string;               // English, for developers; never shown to end users
  platformCode?: string;         // always namespaced: 'media3:6004', 'mediaerror:3', 'coremedia:-12938', 'hresult:0x…',
                                 // 'gst:stream/decrypt-nokey', 'avplay:PLAYER_ERROR_CONNECTION_FAILED', 'roku:drm', 'ohos:<code>'
  httpStatus?: number;  url?: string /* redacted per logging.redact */;  vastCode?: number;  keySystem?: string;
  retryable: boolean;  attempts: number;
  sessionId: string | null;  position: number | null;  ts: string;
  supportCode: string;           // shown to users, e.g. "OP-4004-7KQ2" (rule below)
  userMessageKey: string;        // i18n key of the end-user message (§S13.5)
  cause?: OpenPlayerError | { message: string };
}
```

`sessionId` is the session the error belongs to. An error that rejects an API call (for example `9009` when a later call supersedes it) carries the session that was current when the call was made — for `load()`, the session that `load()` started, so a superseded `load()` names its own session, not its successor's. Any other error carries the session current when it is raised; outside a session it is `null`. `supportCode` is derived from the same session.

`fatal` → state `error`, engine stopped ([§S3](S03-playback-state-machine.md) rule 7). `recoverable` → handled internally (retry, failover, skip, downgrade) and emitted as a `warning` event + log record. `warning` → informational. Every error, whatever its severity, produces one log record ([§S11](S11-logging-and-diagnostics.md)) and, unless sampled out, one `error` analytics event. Media3 uses similar thousands ranges for its own codes, which is why `platformCode` is always namespaced.

**Support code:** `OP-<code>-` followed by the first 4 characters of base32 (RFC 4648, upper case, no padding) of the SHA-256 of the lower-case session ID; without a session, of the player ID; before the player exists, `OP-<code>` alone. (The session ID itself would not do: the first characters of a UUIDv7 encode the time and repeat for days.) Each error is logged at level `fatal` (fatal), `error` (recoverable) or `warn` (warning). Platform codes use the namespaces defined in `schemas/errors/platform-mappings.json` (`sources[].codeFormat`), which adds `mse:`, `eme:` (`<method>/<DOMException name>`), `avfoundation:`, `winrt:` and `cas:<vendor>/<code>` to those above; the Shaka engine reports `shaka:<code>` (VIDEO_ERROR 3016 as `mediaerror:<code>`), mapped by the documented table in `@openplayer/engine-shaka`. Errors that reject an API call (`9009`, `9010` and other rejections) are reported through the rejection and a log record only, not as `error` or `warning` events. A guard failure without `compliance.strict` is `7001` with severity recoverable; an unknown profile ID is a fatal `7001`; an `extends` document that cannot be loaded is skipped with a recoverable `7003`.

## S13.2 Platform error mapping (normative examples; each platform's P1 owns the complete table)

| Source | Examples → OpenPlayer code |
|---|---|
| Web `HTMLMediaElement.error` | `MEDIA_ERR_NETWORK` (2) → 1002 · `MEDIA_ERR_DECODE` (3) → 3001 · `MEDIA_ERR_SRC_NOT_SUPPORTED` (4) → 2002 or 3002 · `MEDIA_ERR_ABORTED` (1) → ignored |
| Web MSE / EME | `QuotaExceededError` from `appendBuffer` → 3009 · `requestMediaKeySystemAccess` rejected for every config → 4001 · `setServerCertificate` rejected → 4002 · `generateRequest` rejected → 4006 |
| Media3 `PlaybackException.errorCode` | `IO_NETWORK_CONNECTION_FAILED` (2001) → 1001/1002 · `IO_NETWORK_CONNECTION_TIMEOUT` (2002) → 1003 · `IO_BAD_HTTP_STATUS` (2004) → 1002 (2009 for a manifest 404) · `BEHIND_LIVE_WINDOW` (1002) → 2007 · `PARSING_MANIFEST_MALFORMED` (3002) → 2001 · `DECODER_INIT_FAILED` (4001) → 3004 · `DECODING_FAILED` (4003) → 3001 · `DECODING_FORMAT_EXCEEDS_CAPABILITIES` (4004) → 3002 · `AUDIO_TRACK_INIT_FAILED` (5001) → 3007 · `DRM_SCHEME_UNSUPPORTED` (6001) → 4001 · `DRM_PROVISIONING_FAILED` (6002) → 4007 · `DRM_LICENSE_ACQUISITION_FAILED` (6004) → 4003 or 4004 by HTTP status · `DRM_DISALLOWED_OPERATION` (6005) → 4010 · `DRM_SYSTEM_ERROR` (6006) → 4012 · `DRM_DEVICE_REVOKED` (6007) → 4008 · `DRM_LICENSE_EXPIRED` (6008) → 4011; the request type is that of the failed load (`manifest` while no manifest has loaded); `BEHIND_LIVE_WINDOW` is recovered by the engine (back to the live edge, prepare again) and reported as warning `2007` |
| AVFoundation | `AVPlayerItem.error` (domains `AVFoundationErrorDomain`, `CoreMediaErrorDomain`) and `errorLog()` events, e.g. CoreMedia −12938 (HTTP 404) → 1002/2009, −12660 (HTTP 403) → 1002, −12889 (no response for a segment) → 1003; `AVContentKeyRequest` failures → 4004/4005 |
| WinRT | `MediaPlayerFailedEventArgs.Error` (`NetworkError`, `DecodingError`, `SourceNotSupported`) + `ExtendedErrorCode` (HRESULT); PlayReady service-request HRESULTs → 4004/4007 |
| GStreamer | `GST_MESSAGE_ERROR`: `GST_RESOURCE_ERROR_*` → 1xxx · `GST_STREAM_ERROR_DECODE` → 3001 · `GST_STREAM_ERROR_CODEC_NOT_FOUND` → 3002 · `GST_STREAM_ERROR_DECRYPT` → 4012 · `GST_STREAM_ERROR_DECRYPT_NOKEY` → 4004 |
| Tizen AVPlay | `onerror` values: `PLAYER_ERROR_CONNECTION_FAILED` → 1002 · `PLAYER_ERROR_NOT_SUPPORTED_FILE` → 2002 · `PLAYER_ERROR_INVALID_URI` → 2009 · `PLAYER_ERROR_SEEK_FAILED` → 3003; DRM errors from `onevent`/`ondrmevent` → 4xxx |
| Roku | `Video.errorCode`, `errorMsg`, `errorInfo` (`category`, `drm_code`, `source`) → by category |
| HarmonyOS | `AVPlayer` `'error'` callback `BusinessError.code` (Media Kit, DRM Kit) → table in HARMONY-1 |

Common rules apply before the per-source rows: HTTP 451, or 403 with `X-OpenPlayer-Reason: geo`, → 1008; a manifest 404 or 410 → 2009. A native error that no row maps becomes 3003. The complete tables — including how the alternatives above are decided (e.g. `MEDIA_ERR_SRC_NOT_SUPPORTED` → 3002 when the codec is known to be undecodable, else 2002; Media3 2001 → 1001 when offline; Media3 6004 and failed `AVContentKeyRequest`s → 4004 on HTTP 4xx, otherwise 4003 or 4005) — are in `schemas/errors/platform-mappings.json`, where rows marked `normative` restate this section.

## S13.3 Catalogue

The machine-readable catalogue, `schemas/errors/catalogue.json`, also records for every code whether it is retryable (repeating can succeed without changing content, configuration or entitlement) and, where a severity depends on context, each case.

**1xxx — Network**

| Code | Name | Severity | Raised when | Recovery |
|---|---|---|---|---|
| 1001 | NETWORK_OFFLINE | recoverable → fatal after `playback.offlineTimeoutSec` (60) | the OS reports no connectivity | stop fetching, resume on reconnect |
| 1002 | HTTP_ERROR | recoverable (segment) / fatal (manifest) | non-2xx after retries; only network errors, timeouts, 408, 429 and 5xx are retried (`streaming.retry`), any other status fails at once | CDN failover (`streaming.cdn`) |
| 1003 | REQUEST_TIMEOUT | as 1002 | timeout after retries | failover, ABR down-switch |
| 1004 | DNS_FAILURE | as 1002 | name resolution failed | failover |
| 1005 | TLS_ERROR | fatal | handshake, certificate or pin failure | none (security) |
| 1006 | CORS_BLOCKED | fatal | web: opaque failure (status 0) while online | fix server CORS headers |
| 1007 | CDN_FAILOVER_EXHAUSTED | fatal | every base URL failed | auto-retry ([§S13.4](#s134-automatic-retry)) |
| 1008 | GEO_BLOCKED | fatal | HTTP 451, or 403 with header `X-OpenPlayer-Reason: geo` | none |

**2xxx — Manifest and source**

| Code | Name | Severity | Raised when | Recovery |
|---|---|---|---|---|
| 2001 | MANIFEST_PARSE_ERROR | fatal | malformed MPD/M3U8 | none |
| 2002 | FORMAT_UNSUPPORTED | fatal | no engine on this platform handles the format or protocol | next engine in `playback.engine` |
| 2003 | NO_PLAYABLE_VARIANTS | fatal | every variant filtered out (codec, DRM, HDCP, caps); `message` lists the reasons | none |
| 2004 | LIVE_MANIFEST_STALE | recoverable → fatal after 6 × target duration | live playlist/MPD stops updating | reload, then failover |
| 2005 | TIMELINE_INCONSISTENT | recoverable | discontinuity, period or PDT mismatch | resync, gap jump |
| 2006 | CONTENT_STEERING_FAILED | warning | steering manifest unavailable | keep current pathway |
| 2007 | BEHIND_LIVE_WINDOW | recoverable | position left the DVR window | seek to the live edge (start-over: window start) |
| 2008 | MANIFEST_FEATURE_UNSUPPORTED | recoverable | xlink, unknown addressing, unknown `EssentialProperty` | drop the element; if nothing remains → 2003 |
| 2009 | SOURCE_NOT_FOUND | fatal | manifest 404/410 | none |

**3xxx — Media pipeline**

| Code | Name | Severity | Raised when | Recovery |
|---|---|---|---|---|
| 3001 | DECODE_ERROR | recoverable once, then fatal | decoder failure | reset decoder at the position, then lower variant |
| 3002 | CODEC_UNSUPPORTED | fatal if no other variant | codec not decodable | filter variants (→ 2003) |
| 3003 | MEDIA_PIPELINE_ERROR | recoverable once | MSE append/SourceBuffer, demux or seek failure | recreate the pipeline at the position |
| 3004 | DECODER_INIT_FAILED | recoverable | no decoder available (resources) | release and retry; lower resolution |
| 3005 | STALL_UNRECOVERABLE | fatal | [§S3](S03-playback-state-machine.md) rule 3 exhausted | auto-retry |
| 3006 | VIDEO_SURFACE_ERROR | recoverable | surface lost or recreated | re-attach |
| 3007 | AUDIO_OUTPUT_ERROR | recoverable | audio sink/passthrough failure | fall back to PCM stereo |
| 3008 | TEXT_TRACK_ERROR | warning | subtitle fetch/parse failure | disable that track |
| 3009 | BUFFER_QUOTA_EXCEEDED | recoverable | memory quota reached | evict back buffer, reduce forward goal |

**4xxx — DRM and CAS**

| Code | Name | Severity | Raised when | Recovery |
|---|---|---|---|---|
| 4001 | DRM_NO_SUPPORTED_KEY_SYSTEM | fatal | [§S6.3](S06-drm.md#s63-key-system-selection-normative) found no usable system | none |
| 4002 | DRM_CERTIFICATE_FAILED | fatal (FairPlay) / recoverable (Widevine) | certificate fetch/parse failed | Widevine continues without privacy mode |
| 4003 | DRM_LICENSE_NETWORK | fatal | network/5xx after retries and failover | auto-retry |
| 4004 | DRM_LICENSE_REJECTED | fatal | 4xx from the license server | none; `message` carries the redacted server reason |
| 4005 | DRM_LICENSE_INVALID | fatal | CDM rejected the license | none |
| 4006 | DRM_SESSION_FAILED | fatal | session create/generateRequest/load failed | recreate MediaKeys once |
| 4007 | DRM_PROVISIONING_FAILED | fatal | provisioning/individualisation failed | retry once |
| 4008 | DRM_ACCESS_DENIED | fatal | protected playback disabled by user/OS, device revoked, CDM missing | user message explains the setting |
| 4009 | DRM_LICENSE_URL_MISSING | fatal | no license URL anywhere ([§S6.2](S06-drm.md#s62-protection-signalling)) | none |
| 4010 | DRM_OUTPUT_RESTRICTED | fatal / recoverable (downgrade) | [§S6.5](S06-drm.md#s65-key-status-and-output-policy) | downgrade |
| 4011 | DRM_KEY_EXPIRED | fatal | expired and not renewable | none |
| 4012 | DRM_CDM_ERROR | fatal | CDM internal error after one session recreation | none |
| 4013 | DRM_RENEWAL_FAILED | recoverable until expiry | renewal failed | backoff retries |
| 4014 | DRM_SECURE_DECODER_UNAVAILABLE | recoverable | secure decoder missing or busy | lower robustness if policy allows |
| 4020 | DRM_CONCURRENCY_LIMIT | fatal | heartbeat denied ([§S6.7](S06-drm.md#s67-concurrency-and-entitlement-heartbeat)) | none |
| 4021 | DRM_HEARTBEAT_LOST | fatal | heartbeat unreachable beyond `offlineGraceSec` | auto-retry |
| 4030 | CAS_NOT_ENTITLED | fatal | CAS reports no entitlement | none |
| 4031 | CAS_ERROR | fatal | CAS init, smart card or pairing error (vendor code in `platformCode`) | none |
| 4040 | DRM_OFFLINE_LICENSE_INVALID | recoverable online / fatal offline | offline license expired, revoked or bound to changed hardware | re-acquire when online |

**5xxx — Ads** (never fatal to content; `vastCode` is the IAB VAST error code fired to `Error` URLs)

| Code | Name | `vastCode` |
|---|---|---|
| 5001 | AD_REQUEST_FAILED | 301, 900 |
| 5002 | AD_PARSE_ERROR | 100, 101, 102 |
| 5003 | AD_WRAPPER_LIMIT | 302 |
| 5004 | AD_NO_FILL (warning) | 303 |
| 5005 | AD_MEDIA_UNSUPPORTED | 403, 406 |
| 5006 | AD_PLAYBACK_FAILED | 400, 401, 402, 405 |
| 5007 | AD_INTERACTIVE_OR_VERIFICATION_FAILED | 409, 410, 902 |
| 5008 | AD_NONLINEAR_OR_COMPANION_FAILED | 500–503, 600–604 |
| 5009 | AD_SSAI_SESSION_FAILED | — (play `ads.ssai.fallbackUrl` or the unstitched source) |

**6xxx — Overlays (60xx) and commands (61xx)**

| Code | Name | Severity | Raised when |
|---|---|---|---|
| 6001 | OVERLAY_SIGNATURE_INVALID | warning (rejected) | [§S7.4](S07-overlays.md#s74-validation-rules-normative) rule 9 |
| 6002 | OVERLAY_EXPIRED | warning | [§S7.4](S07-overlays.md#s74-validation-rules-normative) rule 8 |
| 6003 | OVERLAY_TAMPER_DETECTED | per `tamperAction` (`stop`/`blackout` are fatal) | [§S7.12](S07-overlays.md#s712-tamper-detection) |
| 6004 | OVERLAY_INVALID | warning (rejected) | schema or limits violated |
| 6005 | OVERLAY_ASSET_TIMEOUT | warning | [§S7.10](S07-overlays.md#s710-rendering-rules-per-kind) |
| 6006 | OVERLAY_FINGERPRINT_TOO_SHORT | warning (rejected) | [§S7.4](S07-overlays.md#s74-validation-rules-normative) rule 2 |
| 6007 | OVERLAY_FLASH_CLAMPED | warning | [§S7.4](S07-overlays.md#s74-validation-rules-normative) rule 6 |
| 6008 | OVERLAY_LAYOUT_FALLBACK | warning | [§S7.8](S07-overlays.md#s78-layout-algorithm-normative) grid fallback |
| 6009 | OVERLAY_UNRENDERABLE_SURFACE | warning | [§S7.15](S07-overlays.md#s715-surfaces-where-overlays-cannot-be-drawn) `allow` |
| 6101 | COMMAND_SIGNATURE_INVALID | warning (rejected) | [§S12.2](S12-command-channel.md#s122-envelope-and-verification) |
| 6102 | COMMAND_EXPIRED | warning | outside validity window or beyond clock skew |
| 6103 | COMMAND_REPLAYED | warning | `seq` already in the issuer's ledger ([§S12.2](S12-command-channel.md#s122-envelope-and-verification) step 5) |
| 6104 | COMMAND_TYPE_NOT_ALLOWED | warning | type not in `commands.allowedTypes` |
| 6105 | COMMAND_CHANNEL_DOWN | warning | all transports down > 60 s |
| 6106 | COMMAND_HANDLER_FAILED | warning | a handler threw |
| 6107 | COMMAND_INVALID | warning (rejected) | envelope fails schema validation or has an unsupported `v` ([§S12.2](S12-command-channel.md#s122-envelope-and-verification) step 1) |

**7xxx — Configuration, security and policy**

| Code | Name | Severity | Raised when |
|---|---|---|---|
| 7001 | CONFIG_INVALID | fatal for the bundled layer at `create()`; other layers are rejected | schema validation failed |
| 7002 | CONFIG_SIGNATURE_INVALID | recoverable (cached/bundled config stays) | [§S4.3](S04-configuration.md#s43-remote-config-and-signatures) |
| 7003 | CONFIG_FETCH_FAILED | per `remote.onFailure` | [§S4.3](S04-configuration.md#s43-remote-config-and-signatures) |
| 7004 | CONFIG_MACRO_UNRESOLVED | request not sent | [§S4.5](S04-configuration.md#s45-macros-endpoint-templating) |
| 7005 | CONFIG_VERSION_UNSUPPORTED | layer rejected | `version` newer than the package supports |
| 7006 | CONFIG_KEY_LOCKED | warning | [§S4.2](S04-configuration.md#s42-precedence-lowest--highest) locks |
| 7007 | PLUGIN_NOT_REGISTERED | layer rejected | config names a plugin the host did not register |
| 7008 | PLUGIN_FAILED | recoverable | plugin threw; it is disabled for the session |
| 7009 | TOKEN_PROVIDER_FAILED | fatal for the request that needed it | host token provider rejected or timed out (5 s) |
| 7010 | ATTESTATION_FAILED | per server policy | [§S16.7](S16-security.md#s167-attestation) |
| 7011 | SCREEN_CAPTURE_DETECTED | per `security.screenCapture` | [§S16.6](S16-security.md#s166-screen-capture-protection-securityscreencapture-block--detect--allow) |
| 7012 | DEVICE_BLOCKED | fatal | `device.block` command |
| 7013 | PARENTAL_PIN_REQUIRED | recoverable (PIN dialog) | rating above `parental.maxAllowedRating` |

**8xxx — Analytics and storage**

| Code | Name | Severity | Raised when |
|---|---|---|---|
| 8001 | ANALYTICS_QUEUE_OVERFLOW | warning | [§S10.7](S10-analytics.md#s107-transport-normative) rule 4 |
| 8002 | ANALYTICS_BATCH_REJECTED | warning | HTTP 400 from a sink |
| 8003 | ANALYTICS_SINK_UNREACHABLE | warning | 10 consecutive failed flushes |
| 8004 | STORAGE_QUOTA_EXCEEDED | warning | persistent storage full |
| 8005 | STORAGE_UNAVAILABLE | warning | private mode, eviction, permissions |
| 8006 | DOWNLOAD_FAILED | recoverable | offline download failed ([§S6.8](S06-drm.md#s68-offline-licenses)) |

**9xxx — Platform**

| Code | Name | Severity | Raised when |
|---|---|---|---|
| 9001 | PLATFORM_UNSUPPORTED | fatal | OS/runtime below the package minimum |
| 9002 | FEATURE_UNSUPPORTED | warning, or fatal when the feature is required | e.g. offline on TVs |
| 9003 | CAPABILITY_MISSING | warning (logged once per session) | engine lacks a capability ([§S5](S05-engine-adapter-contract.md)) |
| 9004 | OVERLAY_SCOPE_DOWNGRADED | warning | `system` scope unavailable ([§S7.6](S07-overlays.md#s76-overlay-host-scopes-and-z-order)) |
| 9005 | AUTOPLAY_BLOCKED | recoverable | browser autoplay policy; retried muted when `playback.autoplay: "muted-fallback"` |
| 9006 | BACKGROUND_PLAYBACK_RESTRICTED | warning | OS forbids starting or continuing in the background |
| 9007 | RESOURCE_CONFLICT | fatal or recoverable | decoder, tuner or audio focus taken by another app |
| 9008 | SYSTEM_RESOURCE_PRESSURE | warning | low-memory or thermal signal |
| 9009 | OPERATION_ABORTED | warning | a pending `load()`, `play()` or `seek()` was superseded by a later call, `unload()` or `destroy()` ([§S3](S03-playback-state-machine.md) rules 9–13) |
| 9010 | INVALID_STATE | warning (call rejected) | an API call is not allowed in the current state, or the player is destroyed ([§S3](S03-playback-state-machine.md) rules 12–13) |

## S13.4 Automatic retry

`playback.autoRetry` reloads the source at the last position (live: the live edge) after `delayMs[n]` for codes 1001, 1002, 1003, 1007, 2004, 3005, 4003 and 4021, up to `maxAttempts` per session. Retries are visible in analytics (`error.retried = true`, then `playing`). The error screen appears only after the last attempt. Details: the reload happens after `delayMs[n]` (the last entry repeats); VOD restarts at the last position and live without a start position; the session ID is kept and the error's `attempts` counts the retries already made; playback resumes with `play {intent: auto}` when the state before the error was `playing` or `buffering`; an explicit `load()`, `unload()` or `destroy()` cancels a pending retry, and an explicit `load()` resets the count. With `playback.autoplay: "muted-fallback"`, the first `9005` of a source becomes a warning, the player mutes (`volumechange`) and plays again; a second refusal goes to the state machine.

## S13.5 End-user messages

| Key | Codes | Default English text |
|---|---|---|
| `error.offline` | 1001 | "You're offline. Playback will continue when you're back online." |
| `error.network` | 1002–1004, 1007, 2004, 3005, 4003, 4021 | "We're having trouble playing this. Check your connection and try again." |
| `error.region` | 1008 | "This video isn't available in your region." |
| `error.unsupported` | 2002, 2003, 3002, 4001, 9001 | "This video can't be played on this device." |
| `error.output` | 4010 | "Playback is blocked on this display connection. Try another screen or cable." |
| `error.concurrency` | 4020 | "Too many screens are playing. Stop playback on another device to continue." |
| `error.entitlement` | 4030 | "Your subscription doesn't include this channel." |
| `error.protected-playback` | 4008 | "Protected playback is turned off on this device. Turn it on in the device or browser settings and try again." |
| `error.drm` | other 4xxx | "We couldn't verify access to this video." |
| `error.blocked` | 7012 | the operator's message from the command; without one, "This device has been blocked by your service provider." |
| `error.generic` | everything else | "Something went wrong." |

Each error screen shows the `supportCode`, a **Retry** button when `retryable`, and **Report a problem** (uploads diagnostics, [§S11](S11-logging-and-diagnostics.md)) when diagnostics consent allows. Operators replace any text through `ui.i18n.strings`.
