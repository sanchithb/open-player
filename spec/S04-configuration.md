---
id: "S04-configuration"
title: "S4. Configuration"
sidebar_label: "S4. Configuration"
sidebar_position: 4
slug: "/s04-configuration"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S4. Configuration") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S4. Configuration

## S4.1 Format

UTF-8 JSON, root object, maximum 256 KB, `version: 1` required, `$schema` optional. `op-cli` also accepts YAML/JSONC and compiles to JSON; packages parse strict JSON only (keeps TV bundles small).

## S4.2 Precedence (lowest → highest)

1. Built-in defaults (the `default` values of `schemas/config.schema.json`).
2. Platform defaults (e.g. smaller buffers on TVs; set in each package).
3. Compliance-profile defaults (`compliance.profiles`, [§S18](S18-compliance-profiles.md)).
4. `extends` documents, in order (`bundle://` or `https://`).
5. The main config document passed to `create()`.
6. Remote config (`remote.url`), refreshed periodically.
7. `overrides[]` entries whose `when` matches the device, in array order.
8. `configOverrides` passed to `create()`.
9. Runtime `player.config.configure(patch)`.

Merge rules: objects deep-merge; scalars and arrays replace, **except** arrays documented as *keyed* (`analytics.sinks`, `overrides`, `plugins`, `ads.schedule.breaks`, `security.trustedKeys`), which merge by `id`; an element `{ "id": "x", "$delete": true }` removes an entry. Each layer is merged onto the configuration built so far, and the merged result is validated against `schemas/config.schema.json`; `$delete` markers are consumed by the merge and never reach validation, and patch-shaped values (`overrides[].set`, `config.patch`, profile presets) are validated only in that merged form.

**Locks.** JSON Pointers in `security.lockedKeys`, plus keys locked by active compliance profiles, cannot be changed by layers 8–9 or by an unsigned remote layer. Attempts are ignored with warning `7006 CONFIG_KEY_LOCKED`; the warnings of one layer come in [§S1](S01-conventions.md) member order of their pointers. A lock on an object pointer locks every key below it. `/compliance/profiles`, `/compliance/strict` and `/security/lockedKeys` are always locked.

**Guards** ([§S18.0](S18-compliance-profiles.md#s180-profile-model)) bound every layer, including the main document: after the layers are merged, the merged configuration is checked against the guards of every active profile — at `create()`, after every remote refresh and after every `configure()` call. With `compliance.strict: true`, a guard failure at `create()` is fatal (`7001 CONFIG_INVALID`, the player is not created); a later change that would fail a guard is rejected as a whole (the previous configuration stays active, `config:error` fires with `7001`). With `strict: false` guard failures are warnings and the configuration is applied. Every key a profile locks is covered by one of its guards; a locked key without a guard keeps the profile's preset value.

Layer details (normative): layer 1 is the document that a default-filling validator derives from `{}` (as Ajv `useDefaults` does): only properties that carry their own `default` are created, so optional objects without defaults (for example `drm.keySystems.clearkey.keys`) do not appear. The active profiles are the `/compliance/profiles` of layers 1, 2 and 4–7; their presets merge in that order as layer 3, may not set `/compliance`, `/overrides` or `/experiments`, and where presets conflict the last one wins while guards enforce the strictest requirement. The configuration merged up to the main document is validated (failure: fatal `7001`); each later layer is validated when it is added (failure: that layer is rejected). An unsigned layer 6 is stripped of the always-locked pointers, the `lockedKeys` of layers 1–5 and every profile lock before merging. A member at or below a locked pointer, or a non-object value above one, is dropped, and `7006` is raised once per dropped leaf, even when the value is unchanged.

## S4.3 Remote config and signatures

- `GET remote.url` (templated, [§S4.5](#s45-macros-endpoint-templating)) with `If-None-Match`; timeout `remote.timeoutMs` (3000); the last good copy is cached with its ETag; refresh every `remote.refreshIntervalSec` (900) ± 10 % jitter, on app foreground if stale, and on a `config.refresh` command.
- **Signature:** JWS compact serialisation with detached, unencoded payload (RFC 7515 Appendix F + RFC 7797 `"b64": false, "crit": ["b64"]`) over the exact response bytes, delivered in the `X-OpenPlayer-Signature` header or at `<url>.jws`. `alg` ∈ {`EdDSA` (Ed25519), `ES256`}; `kid` MUST be in `security.trustedKeys` or in the verified keyset ([§S16.2](S16-security.md#s162-signing-keys)) and not in `security.revokedKids`.
- If `remote.signature.required` and verification fails → reject the document, keep cached/bundled config, raise `7002 CONFIG_SIGNATURE_INVALID`.
- `remote.onFailure`: `cached-then-bundled` (default), `bundled`, or `fail` (raise `7003 CONFIG_FETCH_FAILED` and refuse to load).
- Details: the signature is fetched from `<url>.jws` only when `remote.signature.required` is true; a signature that is present but fails always rejects the document (`7002`); the cache key is `openplayer.config.remote:` + SHA-256 of the URL template, requests send `If-None-Match`, and a 304 reuses the cached copy; refresh jitter uses the secure random source. A main configuration given as a URL that cannot be loaded rejects `create()` with `7003` (or `7004`/`7009`). Servers send `X-OpenPlayer-Signature` with every 200 response, so a document and its signature never come from different versions. Clients append `.jws` to the whole URL, query string included, so selectors such as the tenant belong in the host or the path. Web deployments expose `ETag` and `X-OpenPlayer-Signature` through CORS and allow `If-None-Match` in preflight requests.

## S4.4 Device overrides and rollouts

```jsonc
"overrides": [
  { "id": "legacy-tizen",
    "when": { "platform": ["tizen"], "osVersion": { "lt": "5.0" }, "deviceClass": ["low"],
              "model": { "regex": "^UE..MU" }, "country": ["IN"], "appVersion": { "gte": "4.0.0" },
              "percent": 25, "experiment": "abr-v2:treatment" },
    "set": { "streaming": { "abr": { "maxHeight": 1080 } }, "ui": { "theme": { "tokens": { "motion.duration.normal": 0 } } } } }
]
```

`percent` uses a stable bucket over `sha256(deviceId + ":" + override.id)` ([§S1](S01-conventions.md) "Stable buckets"). Condition fields are AND-ed; inside one field, list entries are OR-ed. Version comparisons (`lt`, `lte`, `gt`, `gte`, `eq`) compare dot-separated numeric components, missing components counting as 0 (`"5"` = `"5.0.0"`); `model.regex` is tested with `RegExp.prototype.test` semantics — unanchored, so use `^` and `$` to anchor — and may use only syntax shared by ECMAScript, ICU, PCRE, RE2, java.util.regex and std::regex. A device version is read up to its first character that is not a digit or a dot. A condition on a device value that is unknown is false, and several comparison operators in one object are AND-ed. The same condition language is used by compat entries ([§S19.6](S19-conformance-suite.md#s196-compatibility-tables-device-workarounds); `schemas/compat/compat-entry.schema.json` `DeviceCondition`), where `percent` buckets on the entry id. `experiment` matches `experiments.<name>` assignments, which use the same bucketing (keyed by device ID, or by session ID when the experiment's `unit` is `session`) and are reported in every analytics event (`experiments` field). The bucket `b mod 100` selects the first variant whose cumulative weight exceeds it, taking variants in [§S1](S01-conventions.md) member order of their names (JSON member order carries no meaning); when the weights sum to less than 100, the remaining buckets get no variant, and a session-unit experiment has no assignment before the first `load()`.

## S4.5 Macros (endpoint templating)

Syntax `${ns.key}`, default `${ns.key|fallback}`, filters `|urlencode` (implicit inside URLs), `|raw`, `|sha256`, `|base64url`, `|lower`, `|upper`.

| Namespace | Keys |
|---|---|
| `device` | `id`, `idShort` (first 12 chars of base32(sha256(id))), `platform`, `os`, `osVersion`, `model` (unknown where the platform exposes none, as on desktop browsers, so templates that need it give a fallback: `${device.model\|unknown}`), `manufacturer`, `deviceClass` (`low`/`mid`/`high`), `screenWidth`, `screenHeight`, `locale`, `timezone` |
| `app` | `id`, `name`, `version`, `tenantId` |
| `user` | `id`, `profileId`, `subscriberId`, `householdId`, `groups` (comma-joined) |
| `host` | any `HostContext.attributes` key |
| `session` | `id`, `startedAt` |
| `content` | `id`, `channelId`, `type` (`vod`/`live`/`linear`/`event`/`ad`), `title`, `durationSec` |
| `player` | `version`, `specVersion`, `engine` |
| `geo` | `country`, `region` (only if the host provides them) |
| `time` | `now` (ISO), `epochMs`, `date` (YYYY-MM-DD in the device time zone) |
| generators | `random` (32-bit), `nonce` (128-bit base64url), `uuid` |
| `token` | `${token:<name>}` → awaits the host's token provider `<name>` |
| `challenge` | DRM request templates only: `base64`, `base64url`, `hex` |
| `subscriber` | overlay text only: `id` (= `user.subscriberId`), `vc` (viewing-card or CAS-chip number, from the CAS bridge or `HostContext.attributes.vc`) |
| `overlay` | overlay text only: `id`, `instance` (1…n, [§S7.7](S07-overlays.md#s77-scheduler)), `remaining` (countdown overlays only, re-evaluated every second) |
| `wm` | `token` — the latest `fingerprintToken` from the heartbeat or license response ([§S6.11](S06-drm.md#s611-forensic-watermarking-hooks)) |

Substitution happens when the request is built (tokens are always fresh). An unresolved macro without a fallback raises `7004 CONFIG_MACRO_UNRESOLVED` and the request is not sent. Macros never execute code and cannot read arbitrary globals.

Grammar and evaluation (normative):
- A macro is `${` name `}` or `${` name `|` fallback-or-filters `}`. Names are `<namespace>.<key>` (letters, digits, `_`), or `token:<provider>`. After the first `|`, segments that equal a filter name are filters, applied left to right; the first segment that is not a filter name is the fallback, used verbatim when the value is missing or empty (`${user.id|anonymous}`; an empty fallback `${host.ifa|}` yields an empty string). `$${` produces a literal `${`. Nested macros are not expanded.
- Inside a URL, every substituted value is percent-encoded as a URI component (RFC 3986 unreserved characters kept), unless `|raw` is given; outside URLs (headers, bodies, overlay text) values are inserted unchanged. `|sha256` yields lower-case hex; `|base64url` has no padding; filters apply before URL encoding.
- **Identifiers never appear in URLs.** `${user.id}`, `${user.profileId}`, `${user.subscriberId}`, `${user.householdId}`, `${device.id}` and `${session.id}` MUST NOT appear in any part of a URL — path, query or fragment — unless followed by `|sha256`. Endpoints identify the caller from the token provider's credentials, headers or request body instead. `op-cli config lint` reports violations as errors, and at runtime such a URL raises `7004` and the request is not sent. (Command-channel addressing uses the authenticated connection, [§S12.1](S12-command-channel.md#s121-transports).)
- **Details.** The fallback is the rest of the body after the first segment that is not a filter name (so it may contain `|`), and it is inserted verbatim: unfiltered and unencoded. A missing value without a fallback raises `7004`; an empty value counts as resolved, and filters apply to it. Inside URLs the final value is encoded once, unless `|raw` or an explicit `|urlencode` is given. Identifier macros in URLs raise `7004` whether or not they have a value, and this check runs before any token provider is called. `subscriber.*` and `overlay.*` resolve only in overlay text and `challenge.*` only in DRM request templates; an unterminated `${` or an invalid name raises `7004`. `random`, `nonce` and `uuid` (version 4) always use the CSPRNG, even when a test seed is injected. Each token provider is called once per request with `ctx.url` set to the URL with its other macros expanded; a provider that rejects or times out raises `7009`, and its fallback is not used. Numbers are written as ECMAScript `Number::toString` writes them.

## S4.6 Apply semantics

Every schema property carries `x-apply`: `hot` (applied immediately: `overlays.*`, `commands.allowedTypes`, `analytics.*`, `logging.*`, `ui.*`, `accessibility.captions.style`, `streaming.abr` caps, `parental.maxAllowedRating`), `next-load` (`drm.*`, `streaming.buffer.*`, `playback.engine`, `ads.*`, `liveTv.*`) or `restart` (`identity.*`, `security.trustedKeys`, `remote.url`). A layer that fails validation is rejected as a whole; the previous state stays active and `config:error` fires.

## S4.7 Complete reference configuration (JSONC for documentation; the real file is strict JSON)

This example is an OTT app in India (profiles `in-it-rules-2021` and `in-dpdp`, strict). It sets every key, so it is longer than a real configuration, and it passes the guards of its own profiles. The operator STB configuration with `in-trai-sch3` is in [§S18.1](S18-compliance-profiles.md#s181-india--trai-schedule-iii-in-trai-sch3). Both are conformance fixtures (`schemas/examples/config/`).

```jsonc
{
  "$schema": "https://openplayer.dev/schemas/config/v1.json",
  "version": 1,
  "profile": "production",
  "extends": ["bundle://openplayer/base.json"],
  "app": { "id": "com.example.tv", "name": "Example TV", "version": "4.2.0", "tenantId": "example-in" },

  "identity": { "deviceId": { "source": "auto", "persist": true }, "hash": "client" },   // hash: client | server | none (§S10.6)

  "remote": {
    "url": "https://config.example.com/v1/player/${device.platform}/${app.version}.json",
    "refreshIntervalSec": 900, "timeoutMs": 3000,
    "signature": { "required": true }, "onFailure": "cached-then-bundled"
  },

  "security": {
    "trustedKeys": [{ "id": "root-2026", "kid": "root-2026", "alg": "EdDSA", "crv": "Ed25519", "x": "<base64url public key>" }],
    "keysetUrl": "https://config.example.com/v1/keyset.jws",   // operational keys signed by the root key (§S16.2)
    "revokedKids": [],
    "lockedKeys": ["/overlays/fingerprint/enabled", "/compliance/profiles"],
    "screenCapture": "block",                       // block | detect | allow (§S16.6)
    "onCapture": "blackout",                        // pause | blackout | log
    "attestation": { "provider": "auto", "url": "https://api.example.com/v1/attest" },
    "tls": { "pins": [] },
    "allowedHosts": null,                           // e.g. ["*.example.com"] (§S16.3)
    "allowInsecure": false
  },

  "playback": {
    "autoplay": false, "muted": false, "loop": false, "startPosition": null,
    "resume": { "enabled": true, "minPositionSec": 30, "readUrl": "https://api.example.com/v1/resume/${content.id}", "writeUrl": "https://api.example.com/v1/resume", "writeIntervalSec": 15,
                "headers": { "Authorization": "Bearer ${token:api}" } },   // the user is identified by the token, never by the URL (§S4.5)
    "preferredAudioLanguages": ["hi", "en"], "preferredTextLanguages": ["en"],
    "textTrackDefault": "forced-only",              // off | forced-only | on
    "engine": { "web": "auto", "tizen": "auto", "webos": "auto", "linux": "gstreamer" },
    "keepScreenOn": true, "backgroundAudio": false, "pictureInPicture": "auto",
    "autoRetry": { "maxAttempts": 2, "delayMs": [2000, 8000] },   // §S13.4
    "offlineTimeoutSec": 60
  },

  "streaming": {
    "buffer": { "forwardGoalSec": 30, "rebufferGoalSec": 2, "backwardSec": 30,
                "maxMemoryMB": { "default": 200, "tv": 90, "low": 60 } },
    "abr": { "algorithm": "dynamic",               // dynamic | bola | throughput | bba | l2a | lolp | robust-mpc | soda | <plugin> (§S5.1)
             "startBitrateKbps": "auto", "minBitrateKbps": null, "maxBitrateKbps": null,
             "maxHeight": null, "capToViewport": true, "safetyFactor": 0.85, "minSwitchIntervalSec": 4,
             "dataSaver": "off", "eco": false },    // dataSaver: off | cellular | always
    "lowLatency": { "enabled": "auto", "targetLatencySec": 3.5, "maxCatchUpRate": 1.08, "minSlowDownRate": 0.95 },
    "stallWatchdogMs": 2000, "stallMaxRecoveries": 3,
    "retry": { "manifest": { "maxAttempts": 4, "baseDelayMs": 500, "maxDelayMs": 8000 },
               "segment":  { "maxAttempts": 4, "baseDelayMs": 250, "maxDelayMs": 4000 },
               "timeoutMs": { "manifest": 10000, "segment": 15000 } },
    "cdn": { "steering": true, "fallbackBaseUrls": ["https://cdn2.example.com/"], "failoverOn": [404, 410, 429, 500, 502, 503, 504] },
    "requestHeaders": { "X-Client": "openplayer/${player.version}" },
    "urlTokens": { "query": { "hdnts": "${token:cdn}" } },
    "cmcd": { "enabled": true, "version": 2, "transmission": "query", "keys": "all",
              "eventReporting": { "url": "https://cmcd.example.com/v1/report", "intervalSec": 30 } },
    "watermarkAB": { "enabled": false, "mode": "edge", "token": "${token:wm}", "placement": "path" }   // path | header | query (§S6.11)
  },

  "drm": {
    "keySystems": {
      "widevine": {
        "licenseUrl": "https://license.example.com/widevine?ct=${content.id}",
        "certificateUrl": "https://license.example.com/widevine/cert",
        "headers": { "Authorization": "Bearer ${token:drm}" },
        "robustness": { "video": ["HW_SECURE_ALL", "HW_SECURE_DECODE", "SW_SECURE_DECODE"], "audio": ["SW_SECURE_CRYPTO"] },
        "request":  { "format": "raw" },              // raw | json  (json uses "template")
        "response": { "format": "raw" }               // raw | json  (json uses "path" + "encoding")
      },
      "playready": { "licenseUrl": "https://license.example.com/playready", "robustness": ["3000", "2000"],   // "150" is development-only (§S6.3)
                     "customData": "${token:drm}", "headers": {} },
      "fairplay":  { "certificateUrl": "https://license.example.com/fairplay/cert",
                     "licenseUrl": "https://license.example.com/fairplay",
                     "request": { "format": "json", "template": { "spc": "${challenge.base64}", "assetId": "${content.id}" } },
                     "response": { "format": "json", "path": "ckc", "encoding": "base64" },
                     "contentIdFrom": "skd-host" },  // skd-host | skd-full | content.id
      "clearkey":  { "licenseUrl": "https://license.example.com/clearkey", "keys": {} },
      "opencdm":   { "keySystem": "com.widevine.alpha", "licenseUrl": "https://license.example.com/widevine" },
      "omadrm":    { "rightsIssuerUrl": "https://ri.example.com/roap" },
      "wmdrm":     { "licenseUrl": "https://license.example.com/wmdrm" },
      "wiseplay":  { "licenseUrl": "https://license.example.com/wiseplay" }
    },
    "preferred": { "default": ["widevine", "playready", "fairplay", "clearkey"],
                   "tizen": ["widevine", "playready"], "webos": ["playready", "widevine"], "cast": ["widevine", "clearkey"],
                   "edge": ["playready", "widevine"], "safari": ["fairplay"], "xbox": ["playready"],
                   "harmony": ["wiseplay"], "rdk": ["opencdm"] },
    "outputPolicy": { "maxHeightBySecurity": { "hardware": 2160, "software": 1080, "unknown": 720 },
                      "hdcpByHeight": [{ "minHeight": 2160, "hdcp": "2.2" }, { "minHeight": 1080, "hdcp": "1.4" }],
                      "onOutputRestricted": "downgrade" },   // downgrade | error
    "retry": { "maxAttempts": 3, "baseDelayMs": 500, "timeoutMs": 10000 },
    "failoverLicenseUrls": [],
    "vendor": "custom",                               // drmtoday | axinom | doverunner | ezdrm | buydrm | irdeto | verimatrix | custom (§S6.4)
    "audioProtection": "encrypted",                   // encrypted | clear-allowed (§S6.9)
    "keySystemsMapping": {},                          // aliases, e.g. {"com.microsoft.playready": "com.microsoft.playready.recommendation"}
    "provisioningUrl": null,                          // null = platform default (§S6.4)
    "sessionPool": { "enabled": true, "maxSessions": 4, "ttlSec": 600, "reuseAcrossChannels": true },   // false under in-trai-sch10 (§S18.2)
    "rotationGraceSec": 30,
    "renewal": { "url": null, "beforeExpirySec": 60 },
    "compat": {},                                     // per-device workarounds, normally set by platform defaults (§S6.6)
    "concurrency": { "heartbeatUrl": "https://license.example.com/v1/heartbeat", "intervalSec": 60, "onDenied": "stop-with-message",
                     "offlineGraceSec": 300 },
    "offline": { "allowPersistentLicenses": true },
    "casBridge": { "enabled": false, "vendor": "none" }   // none | nagra | irdeto | verimatrix | conax | synamedia | custom
  },

  "overlays": {
    "host": { "scope": "app", "zIndex": 2147483000 },   // player | app | system (§S7.6)
    "defaults": { "font": { "family": "system-ui, 'Noto Sans', sans-serif", "size": "3.2%", "weight": 600 },
                  "color": "#FFFFFF", "opacity": 0.9,
                  "background": { "color": "#000000", "opacity": 0.35, "padding": "0.4%", "radius": 4 },
                  "safeArea": "graphics" },
    "fingerprint": {
      "enabled": true, "template": "${device.idShort}", "idFormat": "base32", "obfuscate": "none", "minChars": 8,
      "schedule": { "intervalSec": 540, "durationSec": 10, "jitterSec": 60, "initialDelaySec": 0 },   // gap ≤ 600 s (§S7.7)
      "layout": { "mode": "random", "hopIntervalSec": 0 },
      "covert": { "enabled": false, "method": "low-alpha-text", "alpha": 0.03 },
      "tamperPolicy": { "action": "pause", "graceMs": 2000 }
    },
    "ticker": { "band": "bottom", "speedPxPerSec": 120, "loops": 3 },
    "ratingCard": { "enabled": true, "style": "default", "durationSec": 10, "position": "top-left", "repeatEveryMin": 0,
                    "afterAdBreak": false, "continuousRatings": [], "sizeDiagonalFraction": null },   // §S18.6
    "protectedRegions": [],                            // e.g. channel-logo areas avoided by non-fingerprint overlays (§S18.2)
    "emergency": { "enabled": true, "audioTone": true },
    "inband": { "dashSchemes": ["https://openplayer.dev/scheme/overlay/v1"], "hlsDateRangeClasses": ["dev.openplayer.overlay"],
                "id3Owners": ["dev.openplayer.overlay"], "tsPrivate": true, "requireSignature": true },
    "proofLog": { "enabled": true, "sink": "compliance" },
    "seizureSafety": { "maxFlashHz": 2 },
    "requireSignatureForApi": false,
    "unrenderableSurface": "prevent",                  // prevent | text-track | receiver | allow (§S7.15)
    "announce": "emergency"                            // never | emergency | all
  },

  "commands": {
    "enabled": true,
    "transports": [
      { "type": "websocket", "url": "wss://cmd.example.com/v1/connect", "headers": { "Authorization": "Bearer ${token:cmd}" } },
      { "type": "poll", "url": "https://cmd.example.com/v1/poll", "headers": { "Authorization": "Bearer ${token:cmd}" }, "intervalSec": 60 }
    ],                                                 // the device is identified by the token and the auth message (§S12.1)
    "ackUrl": "https://cmd.example.com/v1/acks",
    "requireSignature": true, "maxClockSkewSec": 300,
    "allowedTypes": ["overlay.*", "message.*", "emergency.alert", "player.stop", "player.tune", "device.block", "device.unblock",
                     "config.refresh", "logs.upload", "diagnostics.set", "markers.*", "analytics.flush", "ping"]
  },

  "markers": {
    "sources": [{ "type": "manifest" }, { "type": "sidecar", "url": "https://meta.example.com/v1/markers/${content.id}.json", "refreshSec": 10 }, { "type": "commands" }],
    "types": { "goal":    { "icon": "builtin:football", "color": "#00E676", "label": { "en": "Goal", "hi": "गोल" } },
               "wicket":  { "icon": "builtin:cricket",  "color": "#FF5252", "label": { "en": "Wicket" } },
               "chapter": { "icon": null, "color": "#FFFFFF" } },
    "clusterMinPx": 12, "seekOffsetSec": -5, "spoilerFreeDefault": false
  },

  "thumbnails": { "sources": ["manifest", "sidecar"], "url": "https://img.example.com/${content.id}/thumbs.vtt",
                  "preloadWindowSec": 120, "maxCacheMB": 8 },

  "ads": {
    "enabled": true, "mode": "auto",                    // auto | csai | ssai | sgai
    "schedule": { "vmapUrl": "https://ads.example.com/vmap?c=${content.id}&ifa=[IFA]&lat=[LIMITADTRACKING]&gdpr_consent=[GDPRCONSENT]&cb=${random}",   // IAB macros, consent-gated (§S9.2)
                  "breaks": [{ "id": "pre", "offset": "start", "vastUrl": "https://ads.example.com/vast?pos=pre&cb=${random}" },
                             { "id": "mid1", "offset": "00:10:00.000" }, { "id": "post", "offset": "end" }] },
    "vast": { "maxWrapperDepth": 5, "requestTimeoutMs": 4000, "totalTimeoutMs": 8000,
              "mediaPreferences": { "maxBitrateKbps": 6000, "preferStreaming": true } },
    "rules": { "snapback": "last", "noAdsForGroups": ["plan:premium"],   // snapback: last | all | none
               "frequencyCap": { "maxBreaksPerHour": 6, "perCreativePerDay": 3 },
               "minContentBetweenBreaksSec": 480, "allowSeekDuringAd": false, "maxPodDurationSec": 180, "noBootPreroll": false,
               "pauseAds": { "enabled": false, "afterSec": 5, "vastUrl": "https://ads.example.com/vast?pos=pause" } },
    "tracking": { "withCredentials": false },
    "ctv": { "clickBehaviour": "qr" },                 // qr | ignore
    "ssai": { "provider": "generic", "clientSideBeaconing": true,  // generic | mediatailor | google-dai | yospace | broadpeak
              "trackingUrl": null, "fallbackUrl": null },
    "sgai": { "hlsInterstitials": true, "dashAlternativeMpd": true },
    "ima": { "enabled": false }, "omid": { "enabled": false, "partnerName": "OpenPlayer" },
    "loudness": { "normalize": true, "targetLufs": -24 }
  },

  "analytics": {
    "enabled": true,
    "sinks": [
      { "id": "main", "type": "http", "purpose": "analytics", "url": "https://collector.example.com/v1/events", "format": "json", "events": ["*"],
        "batch": { "maxEvents": 50, "maxBytes": 60000, "intervalMs": 10000 }, "compression": "gzip",
        "headers": { "Authorization": "Bearer ${token:analytics}" },
        "queue": { "persist": true, "maxEvents": 5000, "maxBytes": 2097152 } },
      { "id": "compliance", "type": "http", "purpose": "compliance", "url": "https://compliance.example.com/v1/proofs",
        "events": ["*"], "critical": true, "headers": { "Authorization": "Bearer ${token:compliance}" } },
      { "id": "otel", "type": "otlp-http", "purpose": "diagnostics", "url": "https://otel.example.com/v1/logs", "events": ["error"] }
    ],                                                 // a sink receives only events of its purpose (§S10.7)
    "heartbeatIntervalSec": { "vod": 30, "live": 10 },
    "sampling": { "sessions": 1.0, "events": { "timeupdate": 0.0 } },
    "groups": { "static": ["tenant:${app.tenantId}"], "fromHost": true },
    "qoe": { "enabled": true, "model": "op-qoe-1" },
    "privacyMode": "standard",                         // standard | aggregate (§S17.6)
    "abrTrace": { "enabled": false, "sampleRate": 0.01 },
    "session": { "pauseTimeoutSec": 1800, "maxHours": 12 },
    "clock": { "url": null },
    "consent": { "required": true, "default": "denied", "categories": ["analytics", "advertising", "diagnostics"],
                 "necessaryEvents": ["overlay_displayed", "overlay_tamper", "command_rejected", "error"] }
  },

  "logging": { "level": "warn", "console": false, "ringBufferSize": 2000,
               "remote": { "url": "https://logs.example.com/v1/logs", "level": "error" },
               "crash": { "url": "https://crash.example.com/v1/reports" },
               "redact": ["authorization", "token", "hdnts", "spc", "ckc", "challenge"] },

  "ui": {
    "enabled": true, "layout": "auto",                 // auto | mobile | desktop | tv
    "theme": { "tokens": { "color.primary": "#E50914", "opacity.controls": 1.0, "size.icon": 28 },
               "icons": { "set": "default", "baseUrl": "https://cdn.example.com/icons/", "overrides": { "marker.goal": "goal.svg" } },
               "fonts": [] },
    "controls": { "bottomLeft": ["play", "rewind", "forward", "volume", "time"],
                  "bottomRight": ["live", "captions", "audio", "settings", "pip", "cast", "fullscreen"],
                  "center": ["play"], "top": ["title", "close"], "hidden": [],
                  "skipSeconds": { "back": 10, "forward": 10 }, "autoHideMs": 3000 },
    "progressBar": { "thumbnails": true, "chapters": true, "markers": true, "adMarkers": true,
                     "heatmap": { "enabled": false, "url": "https://meta.example.com/v1/heatmap/${content.id}" },
                     "liveDvr": true },
    "i18n": { "locale": "auto", "strings": {} },
    "tv": { "focusStyle": "scale", "seekAcceleration": [10, 30, 60, 120] }
  },

  "accessibility": {
    "captions": { "followSystemStyle": true, "persistUserStyle": true,
                  "style": { "fontFamily": "default", "fontSize": "100%", "fontColor": "#FFFFFF", "fontOpacity": 1,
                             "backgroundColor": "#000000", "backgroundOpacity": 0.75, "windowColor": "#000000", "windowOpacity": 0,
                             "edgeStyle": "none", "edgeColor": "#000000", "position": "auto", "lineSpacing": 1.0 } },
    "audioDescription": { "preferred": false },
    "signLanguage": { "enabled": true, "window": { "position": "bottom-right", "size": "25%" } },
    "reducedMotion": "system", "highContrast": "system", "spokenSubtitles": false
  },

  "parental": { "enabled": false, "ratingSystem": "in-itr-2021", "maxAllowedRating": "UA13", "ageVerification": "host",
                "pin": { "verifyUrl": "https://api.example.com/v1/pin/verify", "headers": { "Authorization": "Bearer ${token:api}" } }, "ratingCards": true },

  "liveTv": { "channelsUrl": "https://meta.example.com/v1/lineup", "epgUrl": "https://meta.example.com/v1/epg/${time.date}",
              "headers": { "Authorization": "Bearer ${token:api}" },   // the lineup is chosen from the token's subscriber
              "bootToLive": false,                     // §S18.8
              "zapping": { "preloadAdjacent": 1, "prefetchLicenses": true, "banner": true },
              "multicast": { "enabled": false, "igmpVersion": 3, "fec": true, "ret": { "enabled": false, "serverUrl": null } } },

  "offline": { "enabled": false, "maxStorageMB": 4096, "licenseRenewBeforeSec": 86400 },

  "privacy": { "consentProvider": "host", "kidsMode": false, "kidsAgeThreshold": 18, "respectDoNotTrack": true, "sendIp": false,
               "vppa": true },                         // §S17

  "compliance": { "profiles": ["in-it-rules-2021", "in-dpdp"], "strict": true },   // §S18; operator STB example: §S18.1

  "experiments": { "abr-v2": { "unit": "session", "variants": { "control": 50, "treatment": 50 } } },   // unit: device | session

  "overrides": [],

  "plugins": [{ "id": "drm-auth", "name": "drmtoday-auth", "options": { "merchant": "example" } }]
}
```

Plugins are referenced by **name** and must be bundled and registered by the host; packages never download and execute remote code (store policies forbid it, and it would defeat signed configuration).
