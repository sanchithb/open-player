---
id: "S06-drm"
title: "S6. DRM"
sidebar_label: "S6. DRM"
sidebar_position: 6
slug: "/s06-drm"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S6. DRM") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S6. DRM

## S6.1 Key systems

Config uses stable names; each package maps them to platform strings from `schemas/drm/keysystems.json` (generated into every package). `drm.keySystemsMapping` adds aliases (e.g. `{"com.microsoft.playready": "com.microsoft.playready.recommendation"}`).

| Config name | Key-system string(s) | DASH system ID (`urn:uuid:…`) | Available on | Tracks |
|---|---|---|---|---|
| `widevine` | `com.widevine.alpha` | `edef8ba9-79d6-4ace-a3c8-27dcd51d21ed` | Chrome/Edge/Firefox (software L3 on desktop); Android `MediaDrm` (L1/L3); Android TV, Google TV, Fire OS; Chromecast; Tizen and webOS (EME; Tizen AVPlay too); Roku; RDK/Thunder STBs through OpenCDM (CDM licensed to the device maker); Electron only via castLabs ECS (VMP-signed, no Linux VMP) | WEB, TIZEN, WEBOS, TVWEB, ANDROID, ANDROIDTV, LINUX, ROKU, XPF |
| `playready` | `com.microsoft.playready.recommendation` (SL2000), `com.microsoft.playready.recommendation.3000` (SL3000 hardware), `com.microsoft.playready.recommendation.3000.clearlead` (Firefox), legacy `com.microsoft.playready` (deprecated), `com.chromecast.playready` (deprecated on Cast) | `9a04f079-9840-4286-ab92-e65be0885f95` | Edge (SL2000; SL3000 on capable hardware); Firefox 132+ on Windows (SL2000 disabled on Windows 10); Chrome on Windows 11 (recent versions; SL3000 only with hardware-secure decryption enabled); Windows/Xbox apps (WinRT, Media Foundation); Tizen (Samsung no longer recommends it for new models); webOS; Fire TV and Vega OS (secure path covers video only); Android TV only where the OEM ships the plugin; Roku; PlayStation; RDK via OpenCDM | WEB, TIZEN, WEBOS, TVWEB, ANDROIDTV, LINUX, WINDOWS, ROKU |
| `fairplay` | `com.apple.fps` (standard EME), `com.apple.fps.1_0` (legacy `WebKitMediaKeys`) | `94ce86fb-07ff-4f43-adb8-93d2fa968ca2` | Safari (macOS, iOS, iPadOS, visionOS); AVFoundation on every Apple OS; AirPlay to Apple TV | WEB (Safari), APPLE, XPF |
| `clearkey` | `org.w3.clearkey` | `e2719d58-a985-b3c9-781a-b030af78d30e` (DASH-IF ClearKey); `1077efec-c0b2-4d02-ace3-3c1e52e2fb4b` (W3C common PSSH) | Chrome, Edge, Firefox; Android (`C.CLEARKEY_UUID`); WPE/WebKitGTK via Thunder; HarmonyOS reference plugin (`com.clearplay.drm`); Safari through software decryption (WebCrypto) in the OpenPlayer MSE engine; Apple native in the APPLE-8 sample-buffer engine (DASH) | all |
| `hls-aes-128` | not a key system: HLS `METHOD=AES-128` / `SAMPLE-AES` with `KEYFORMAT="identity"` or no `KEYFORMAT` | — | every HLS engine; key URIs are fetched through the license pipeline as request type `key` ([§S6.4](#s64-license-exchange-normative)), so tokens and filters apply | all HLS-capable tracks; tracked separately from ClearKey in vectors and capability reports (signalling and key exchange differ: RFC 8216 section 4.3.2.4 versus the W3C Clear Key protocol) |
| `opencdm` | delegates to the systems installed in Thunder's OCDM plugin | of the delegated system | RDK-V and other Thunder/WPE STBs | LINUX |
| `wiseplay` | HarmonyOS DRM Kit name `com.wiseplay.drm`; EME `com.huawei.wiseplay` where a browser exposes it | `3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c` (the ChinaDRM system ID; WisePlay is ChinaDRM-based — the DASH-IF registry lists this UUID only as ChinaDRM, so WisePlay's use of it is confirmed against Huawei documentation in HARMONY-2) | HarmonyOS NEXT (DRM Kit); Huawei Android devices (`MediaDrm`) | HARMONY, ANDROID |
| `omadrm` | — (no EME) | `644fe7b5-260f-4fad-949a-0762ffb054b4` (registered as "CMLA (OMA DRM)") | legacy devices with an OMA DRM 2.x agent | plugin |
| `wmdrm` | — (no EME) | — | Windows only, legacy protected ASF (WMV/WMA) | WINDOWS plugin |
| `marlin` | — | `5e629af5-38da-4063-8977-97ffbd9902d4` | some Japanese/European TVs and STBs | plugin |
| `chinadrm` | vendor CDM | `3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c` (GY/T 277-2019; integration GY/T 334-2020; compliance testing GY/T 335-2020) | Chinese TVs/STBs certified by the ChinaDRM Lab | plugin |
| CAS | vendor | vendor `CA_system_id` | operator STBs | LINUX, ANDROIDTV (via `drm.casBridge`, [§S6.10](#s610-cas-bridge-operator-stbs)) |

**HLS AES-128 keys** (`EXT-X-KEY METHOD=AES-128`) are fetched through the license pipeline as request type `key`, with the settings of `drm.keySystems["hls-aes-128"]` (headers and token providers, the generic key-system shape), the request and response filters, and the transport rules of [§S6.4](#s64-license-exchange-normative) step 5 with `drm.retry` and no failover list; they leave `streaming.retry`. A failed key request is `4004` (4xx) or `4003` (network error, 5xx). Engines that fetch keys themselves (native HLS in Safari) cannot apply this.

## S6.2 Protection signalling

| Source | What every engine reads |
|---|---|
| DASH MPD | `ContentProtection@schemeIdUri="urn:mpeg:dash:mp4protection:2011"` (`@value` `cenc`/`cbcs`, `cenc:default_KID`); per-system `ContentProtection@schemeIdUri="urn:uuid:<id>"` with `cenc:pssh`, PlayReady `mspr:pro`, license URL `dashif:Laurl` (also legacy `ms:laurl`, `clearkey:Laurl`) |
| ISO-BMFF | `pssh` in `moov`/`moof`; `tenc` (default KID, IV size, pattern); `senc`/`saiz`/`saio`; `sgpd`+`sbgp` (`seig`) for key rotation |
| HLS | `EXT-X-KEY` / `EXT-X-SESSION-KEY`: `METHOD=AES-128 \| SAMPLE-AES \| SAMPLE-AES-CTR`; `KEYFORMAT="com.apple.streamingkeydelivery"` (FairPlay, `skd://` URI), `"urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"` (Widevine, `data:` URI with PSSH), `"com.microsoft.playready"` (PlayReady Object), `"identity"` (AES-128). `EXT-X-SESSION-KEY` allows license requests before media playlists load. |
| MPEG-TS | HLS SAMPLE-AES; DVB-CSA scrambling only through the CAS bridge |

- **Packaging recommendation** (produced by BE-7): CMAF `cbcs` (AES-CBC, 1:9 pattern), one encryption for FairPlay, Widevine and PlayReady, referenced by both DASH and HLS manifests; separate keys for audio, SD, HD and UHD; `cenc` variants only for clients that predate `cbcs`: TV models whose PlayReady client predates it (the per-model list is produced in TIZEN-2/WEBOS-2) and Android 7.0 (API 24), where Widevine supports only `cenc` (Media3 lists Widevine `cbcs` from API 25). ClearKey on Android uses DASH `cenc`. Vectors that need `cbcs` declare it as a required capability, so devices without it report them as not applicable instead of failing ([§S19.1](S19-conformance-suite.md#s191-layout-and-vector-format)).
- **License URL precedence:** `Source.drm` › `drm.keySystems` › manifest (`dashif:Laurl`, PlayReady Object `LA_URL`); none → `4009 DRM_LICENSE_URL_MISSING`. Renewals use `drm.renewal.url` first; provisioning and individualisation use `drm.provisioningUrl`, else the URL the engine gives (none → `4007`). Inline ClearKey keys (`drm.keySystems.clearkey.keys`) are answered locally.

## S6.3 Key-system selection (normative)

```
selectKeySystem(content, cfg, platform):
  M ← systems signalled by the content (ContentProtection / KEYFORMAT / PSSH system IDs);
      generic cenc/cbcs without per-system signalling ⇒ every configured system
  C ← systems configured in drm.keySystems ∪ Source.drm
  P ← drm.preferred resolved with the device key chain (§S1 "Per-platform maps"; e.g. "web-edge" → "edge" → "web" → "default")
  order ← (P ∩ M ∩ C) in P order, then ((M ∩ C) \ P) in manifest order
  for ks in order:
    for cand in candidates(ks, cfg[ks]):          // strongest first, see below
      for scheme in encryption schemes of the playable variants (cbcs before cenc unless the compat table says otherwise):
        if platform.probe(cand.keySystemString, codecs of those variants, cand.videoRobustness, cand.audioRobustness,
                          scheme, sessionTypes, persistentState):
          return { keySystem: ks, keySystemString, videoRobustness, audioRobustness, encryptionScheme: scheme,
                   securityLevel: hardware | hardware-crypto | software | unknown }
  raise 4001 DRM_NO_SUPPORTED_KEY_SYSTEM
```

**Candidates** (normative), in order:
- **Widevine:** every pair (video level, audio level) from `robustness.video` × `robustness.audio`, video-major, each list strongest first. A missing list contributes one empty string (no robustness requested).
- **PlayReady:** one candidate per entry of `robustness` (`3000`, `2000`; `150` is rejected under any compliance profile), each mapped to its key-system string on web (below) with empty robustness; native platforms map the level to their own API.
- **FairPlay, ClearKey, OpenCDM, WisePlay and plugins:** one candidate with empty robustness (WisePlay maps `drm.keySystems.wiseplay.securityLevel` — `sw-crypto`, `hw-crypto` or `enhanced-hw-crypto` — when set, to the DRM Kit level).
- `sessionTypes` is `["temporary"]`, or `["persistent-license"]` for offline playback ([§S6.8](#s68-offline-licenses)); `persistentState` is `"optional"`, or `"required"` for persistent licenses.

| Platform | Probe |
|---|---|
| Web / TV web | `navigator.requestMediaKeySystemAccess(ks, [{initDataTypes, videoCapabilities:[{contentType, robustness}], audioCapabilities, persistentState, sessionTypes}])`; plus `navigator.mediaCapabilities.decodingInfo({type:'media-source', video, keySystemConfiguration})` where available (Chromium 80+, Firefox 129+, not Safari) for `smooth`/`powerEfficient` |
| Android | `MediaDrm.isCryptoSchemeSupported(uuid, mime, securityLevel)` (API 29+) else `isCryptoSchemeSupported(uuid)`; `getMaxSecurityLevel()`; property `securityLevel` |
| Apple | FairPlay is available on devices (not in the Simulator) |
| Windows | `PlayReadyStatics.CheckSupportedHardware(PlayReadyHardwareDRMFeatures.HardwareDRM \| HEVC \| Aes128Cbc)` (check `UniversalApiContract` v5 before `Aes128Cbc`) |
| Tizen / webOS | EME probe in the web runtime; AVPlay support from the model capability table (TIZEN-2) |
| RDK / Linux | `opencdm_is_type_supported(keySystem, mimeType)` |
| HarmonyOS | `drm.isMediaKeySystemSupported(name, mime, level)` |
| Roku | `roDeviceInfo.GetDrmInfoEx()` |

Probe results are cached for the process per (key-system string, video codec, audio codec, video robustness, audio robustness, encryption scheme, session type, persistent state) and reported once in `capability_report`. Security levels are reported uniformly: Widevine L1/`HW_SECURE_ALL`/`HW_SECURE_DECODE` → `hardware`; `HW_SECURE_CRYPTO` and Widevine L2 → `hardware-crypto`; an empty Widevine robustness → `unknown`; L3/`SW_SECURE_*` → `software`; PlayReady SL3000 → `hardware`, SL2000 → `software`; FairPlay on device → `hardware`; HarmonyOS `ENHANCED_HW`/`HW_CRYPTO` → `hardware`, `SW_CRYPTO` → `software`.

**Web probe** (EME): one configuration per candidate and encryption scheme; a baseline `avc1.42E01E` type when the codecs are unknown; `encryptionScheme` only when the content names one; `distinctiveIdentifier: optional`. Without a platform probe (scripted runs) every candidate counts as supported. PlayReady level `150` means `com.microsoft.playready.recommendation` with robustness `150` and is dropped under any compliance profile. ClearKey reports `software`.

- **PlayReady levels on web** are selected by the key-system string, not by robustness: level `3000` → `com.microsoft.playready.recommendation.3000` (empty robustness); `2000` → `com.microsoft.playready.recommendation`; `150` is development-only and rejected by every compliance profile.
- **Encryption scheme:** each probed capability carries `encryptionScheme` (`cenc`, `cbcs`, `cbcs-1-9`). Some browsers ignore the field, so the result is cross-checked against the platform capability table (browser/OS version → schemes) before `cbcs` variants are kept.
- The license URL used is always the one configured for the key system actually selected; a PlayReady challenge sent to a Widevine URL fails.

## S6.4 License exchange (normative)

1. **Messages** from the CDM are normalised to `{type: license-request | license-renewal | license-release | individualization-request | provisioning, keySystem, sessionId, kids[], message}`.
2. **Server certificate**: if `certificateUrl` is set, fetch once per key system and cache 24 h (memory + storage). Mandatory for FairPlay; recommended for Widevine (privacy mode).
3. **Build the request**: `POST` to the templated `licenseUrl`; body = raw message (`request.format: raw`) or JSON from `request.template` (`${challenge.base64|base64url|hex}`, `${content.id}`, `${token:…}`); headers = config headers + token providers. Per system:
   - Widevine: `Content-Type: application/octet-stream`.
   - PlayReady: the EME message is UTF-16 XML (`PlayReadyKeyMessage`): base64-decode `<Challenge>` as the body and apply its `<HttpHeaders>` (`Content-Type: text/xml; charset=utf-8`, `SOAPAction`). `customData` is passed where the platform supports it (Tizen AVPlay `SetProperties` → `CustomData`; WinRT `PlayReadyLicenseAcquisitionServiceRequest.ChallengeCustomData`), otherwise as the header/query the license server expects.
   - FairPlay: SPC raw or JSON (`spc`, `assetId`); content ID from `contentIdFrom` (default `skd-host`).
   - ClearKey: `{"kids":["<base64url>"],"type":"temporary"}` → JWK Set `{"keys":[{"kty":"oct","kid":"…","k":"…"}],"type":"temporary"}` (base64url, no padding).
4. **Filters**: request filters (plugins, `drm.setRequestFilter`) run last before sending; response filters first after receiving.
5. **Transport**: timeout `drm.retry.timeoutMs` (10 s); network errors, 408, 429, 5xx retried up to `maxAttempts` (3) with `500 ms·2ⁿ ± 20 %`, honouring `Retry-After` (≤ 30 s); 401/403 → refresh the token provider once and retry once; then the next `drm.failoverLicenseUrls` entry (one list, used for whichever key system was selected); then fail.
6. **Unwrap**: `response.format: raw`, or `json` with `path` (dot path) + `encoding` (`base64 | base64url | hex | raw`). JSON responses MAY carry `op.overlays` (license piggyback, [§S7.5](S07-overlays.md#s75-delivery-channels); the location is `response.overlaysPath`, default `op.overlays`), `op.policy` (`maxHeight`, `expiresAt`, `renewAfterSec`) and `op.fingerprintToken` ([§S6.11](#s611-forensic-watermarking-hooks)).
7. **Apply**: `session.update(license)`; `latency_ms` = message → update resolved; emit `drm_license_received`.
8. **Errors**: 4xx after retries → `4004 DRM_LICENSE_REJECTED`; network/5xx after failover → `4003 DRM_LICENSE_NETWORK`; CDM rejects the license → `4005 DRM_LICENSE_INVALID`. Falling back to the next key system from [§S6.3](#s63-key-system-selection-normative) is allowed only before the first frame.
9. **Provisioning / individualisation** (Android provisioning, PlayReady individualisation) use the same pipeline against the platform default URL unless `drm.provisioningUrl` is set.
10. **Vendor presets** (`drm.vendor`) set only request/response formats and header names; secrets always come from token providers:

| Preset | Authentication carried by the player |
|---|---|
| `drmtoday` (castLabs) | `x-dt-custom-data` (base64 custom data) or an upfront JWT; FairPlay body `spc=<urlencoded base64>` |
| `axinom` | `X-AxDRM-Message` (HS256 JWT signed by the operator backend) |
| `doverunner` (PallyCon) | `pallycon-customdata-v2` (base64 JSON token) |
| `ezdrm` | account `pX` parameter in the URL; authorisation via the operator's callback |
| `buydrm` (KeyOS) | `customdata` (base64 authentication XML) |
| `irdeto`, `verimatrix` | vendor token fields (pinned in G1 against vendor test accounts) |
| `custom` (default) | whatever `headers`, `request.template` and `response` describe |

**Pipeline details** (normative). Step 2: certificates are cached per key system and URL template; a failure is fatal `4002` for FairPlay and a recoverable `4002` otherwise (playback continues without the certificate). Step 3: ClearKey requests use `Content-Type: application/json`; in a JSON `request.template` every string value is a macro template inserted as a JSON string, other values and member names are copied. Step 4: request filters run plugins first, then the API filter; response filters run the API filter first, then plugins, on every response before its status is evaluated; a filter that throws gives `4003` (`4002` for certificates). Step 5: `Retry-After` (seconds or HTTP date) replaces the backoff, capped at 30 s; a 401/403 triggers one token refresh (`TokenProvider` `refresh: true`) and one immediate retry per message, not counted against `maxAttempts`; failover follows only failures that stay retryable, for licences and renewals; any other status fails at once. Step 6: a response that cannot be unwrapped is `4005`. Step 7: where the engine applies the licence itself, latency ends at the hand-over. Step 8: 408 or 429 that exhaust the attempts give `4004`. Backoff jitter comes from the CSPRNG, never from the seeded test generator.

## S6.5 Key status and output policy

- Normalised statuses: `usable`, `usable-in-future`, `status-pending`, `output-restricted`, `output-downscaled`, `expired`, `released`, `internal-error`.
- `output-restricted` on a video key → remove variants using that KID from ABR; if none remain, apply `drm.outputPolicy.onOutputRestricted`: `downgrade` (keep variants whose keys are usable) or `error` (`4010 DRM_OUTPUT_RESTRICTED`, fatal).
- `expired` → renewal ([§S6.6](#s66-sessions-preloading-and-renewal)); live → new license; otherwise `4011 DRM_KEY_EXPIRED`. `internal-error` → recreate the session once, then `4012`.
- **Proactive caps** (prevent black screens instead of reacting): `maxHeightBySecurity` caps ABR by the achieved security level; `hdcpByHeight` removes variants whose HDCP requirement the current output cannot meet. HDCP comes from `MediaKeys.getStatusForPolicy({minHdcpVersion})` (Chromium 73+, Firefox 128+), `MediaDrm.getConnectedHdcpLevel()` (Android API 28+), Apple `isOutputObscuredDueToInsufficientExternalProtection` (observe → downgrade), PlayReady output-protection errors on Windows (HDCP is enforced against the least capable connected monitor) and platform enforcement on TVs/STBs. Re-evaluate on display changes (HDMI hot-plug, external monitor, AirPlay).
- The license server stays the authority (principle 3); client caps only improve the experience.
- Cap details: the `maxHeightBySecurity` entry of the achieved level applies (`hardware-crypto` counts as `hardware`); the `hdcpByHeight` cap is the lowest `minHeight` the output's HDCP cannot meet, minus 1; `op.policy.maxHeight` of the last licence also caps. `output-restricted` under `onOutputRestricted: error` is fatal `4010`, under `downgrade` a recoverable `4010` once per load. `expired` is fatal `4011` on VOD and a warning `4011` on live. A second `internal-error` for the same key gives `4012`.

## S6.6 Sessions, preloading and renewal

- One session per KID set; `multiSession` when tracks use different keys or keys rotate.
- **Session pool** (`drm.sessionPool`): up to `maxSessions` sessions kept for `ttlSec` after use and reused by (key system, KID set) for zapping, `preload()`, ad breaks sharing keys, and restarts. With `liveTv.zapping.prefetchLicenses`, licenses for adjacent channels are requested ahead from `EXT-X-SESSION-KEY` / MPD PSSH.
- **MediaKeys lifetime**: reused across loads by default; per-device compat flags (`drm.compat.recreateMediaKeysOnLoad`, `singleSessionPerKey`, `closeSessionsOnUnload`, `disableMediaKeysAttachmentLock`) come from each platform's compat table (one file per workaround, [§S19.6](S19-conformance-suite.md#s196-compatibility-tables-device-workarounds)).
- **Key rotation**: a new PSSH (in `moof`, `emsg` or the manifest) opens a new session; old sessions close after `drm.rotationGraceSec` (30).
- **Renewal**: CDM-initiated `license-renewal` messages go to `drm.renewal.url` (default: the license URL); policy-driven renewal at `expiration − renewal.beforeExpirySec`.
- **Release**: `close()` on unload; persistent-usage sessions call `remove()`; close errors are ignored on devices flagged in compat tables (`drm.compat.ignoreCloseErrors`).
- **Session loss**: when a session closes with reason `hardware-context-reset` (sleep, HDMI change) or `resource-evicted`, MediaKeys and sessions are rebuilt and playback resumes at the current position without an error screen (logged as `drm_session_rebuilt`).
- **`prefetchLicense(source)`**: a full licence prefetch happens only for ClearKey (kept in the session pool); for other systems it selects the key system and fetches the server certificate, and the licence waits for `load()`, because it needs a CDM session.
- **Fresh license per channel change**: when `drm.sessionPool.reuseAcrossChannels` is false (forced by the TRAI IPTV profile, [§S18.2](S18-compliance-profiles.md#s182-india--trai-schedule-x-iptv-with-drm-in-trai-sch10)), the pool may pre-create sessions and pre-fetch *new* licenses for adjacent channels, but a license is never reused after a channel change.

## S6.7 Concurrency and entitlement heartbeat

When `drm.concurrency.heartbeatUrl` is set: `POST {session_id, device_id, user_id (hashed per §S10.6), content_id, state, position_s, ts}` every `intervalSec` while playing or paused, authenticated through the `drm` token provider. Response `{"allow": true, "ttlSec": 120, "message": null, "fingerprintToken": null}`. `allow: false` → `onDenied`: `stop-with-message` (default) / `pause` / `log`, event `concurrency_denied`, error `4020 DRM_CONCURRENCY_LIMIT`. If the network is down, playback continues for `offlineGraceSec` (300), then stops. For premium live, prefer short license durations with renewal, which the license server enforces. The schedule starts when playback starts and again at later `playing`, and stops at unload, end of media and fatal errors; requests carry `Authorization: Bearer <token>` from the `drm` token provider when one is registered; a network error, a non-2xx status or an unparsable answer counts as a failed heartbeat. `4020` is fatal under `stop-with-message`, recoverable (the player pauses) under `pause`, and a warning under `log`. Request details: `state` ∈ `playing` \| `paused` \| `buffering` \| `seeking`; `user_id`, `content_id` and `position_s` are required and may be null; an optional `device_mac` is sent only under `in-trai-sch10` ([§S18.2](S18-compliance-profiles.md#s182-india--trai-schedule-x-iptv-with-drm-in-trai-sch10)). The next heartbeat is sent after `min(intervalSec, ttlSec)`; the offline grace counts from the first failed heartbeat, then `4021`; a null `message` means the localised `error.concurrency` text; a null `fingerprintToken` keeps the previous token. Schemas: `schemas/drm/drm-heartbeat-*.schema.json`.

## S6.8 Offline licenses

| Platform | Mechanism |
|---|---|
| Web | EME `persistent-license` sessions only where the browser still issues them. Desktop Chrome's Widevine (and therefore Electron) stopped issuing persistent licenses in Chrome 140 (Sep 2025), so desktop web offline is effectively unavailable (`9002`); the Android and Apple packages are the offline path |
| Android | Media3 `OfflineLicenseHelper` + `DownloadService` (+ `WorkManagerScheduler`); key set ID stored with the download |
| Apple | persistable keys (`respondByRequestingPersistableContentKeyRequestAndReturnError()`, `persistableContentKey(fromKeyVendorResponse:options:)`); downloads via `AVAssetDownloadURLSession` (not on tvOS) |
| Windows | persistent PlayReady licenses (bound to the graphics card: re-acquire after `4040`) |
| HarmonyOS | DRM Kit offline keys (`MEDIA_KEY_TYPE_OFFLINE`) |
| Tizen, webOS, Roku, Linux/RDK | not in v1 (`9002`) |

Stored record `{downloadId, contentId, keySystem, keySetId, kids, licenseExpiresAt, playbackWindowSec, licenseUrl}`; renewed `offline.licenseRenewBeforeSec` before expiry when online; deleting sends `license-release`, then `remove()`.

## S6.9 Per-system notes

- **Widevine**: L1 (`HW_SECURE_ALL`) needs a secure surface (Android `SurfaceView`, never `TextureView`); desktop browsers are L3 and capped by `maxHeightBySecurity.software`.
- **PlayReady**: SL3000 on Windows needs a license with minimum security level 3000 and HDCP on every connected monitor; Firefox on Windows 10 accepts only SL3000; Chrome on Windows 11 offers `…recommendation` and, with hardware-secure decryption enabled, `….3000`. Several hardware paths (Windows SL3000, Fire TV, Vega OS) decrypt only video in the secure path, so audio uses its own key under a lower-security license. Clear audio is allowed only with `drm.audioProtection: "clear-allowed"` for devices that cannot decrypt audio at all; encrypted audio is the default because clear audio is a documented extraction route (R1 #14).
- **FairPlay** (Apple native): `AVContentKeySession(keySystem: .fairPlayStreaming)` + `addContentKeyRecipient(asset)` → delegate `contentKeySession(_:didProvide:)` → `makeStreamingContentKeyRequestData(forApp:contentIdentifier:options:)` (SPC) → license server → `processContentKeyResponse(AVContentKeyResponse(fairPlayStreamingKeyResponseData:))` (CKC); prefetch with `processContentKeyRequest(withIdentifier:initializationData:options:)`. FairPlay recipients are only `AVURLAsset`/`AVFragmentedAsset`, so **protected content on Apple always plays through AVPlayer from HLS**; the APPLE-8 sample-buffer engine handles clear and ClearKey content only. Safari: standard EME `com.apple.fps`; legacy `WebKitMediaKeys` (`com.apple.fps.1_0`) for old Safari.
- **ClearKey**: tests, CI and non-premium content. Inline keys (`drm.keySystems.clearkey.keys`) fail validation when any compliance profile is active.
- **OpenCDM**: RDK OCDM API (`opencdm_create_system`, `opencdm_construct_session`, `opencdm_session_update`, `opencdm_gstreamer_session_decrypt`) behind GStreamer decryptor elements chosen by registry rank; WPE WebKit EME also routes to OCDM; the CDMs are licensed to the STB vendor.
- **WisePlay**: HarmonyOS DRM Kit: `drm.createMediaKeySystem(name)` → key session → request/response → on the player's `mediaKeySystemInfoUpdate`, `getMediaKeySystemInfos()` → `setDecryptionConfig(session, secureVideoPath)` (names pinned in HARMONY-2).
- **OMA DRM** (legacy plugin): integrator-supplied agent behind `DrmSystemPlugin`; reference integration only where a device still ships an OMA agent (Android `android.drm.DrmManagerClient`, deprecated since API 30).
- **Windows Media DRM** (legacy plugin, Windows only): Microsoft documents WMDRM as deprecated in favour of PlayReady and retired its legacy DRM services in 2024. The `wmdrm` plugin detects WMDRM-protected ASF (WMV/WMA), tries playback through whatever system components remain (a WINDOWS-2 spike establishes what still plays on Windows 10/11 with existing licences), and otherwise fails with `9002` and a link to the migration guide (re-encode from masters to CMAF + PlayReady).
- **Marlin, ChinaDRM**: `DrmSystemPlugin` interface only, shipped when a partner supplies an implementation.

```ts
interface DrmSystemPlugin {                      // registered via OpenPlayer.registerPlugin
  readonly id: string;                           // 'marlin' | 'chinadrm' | 'omadrm' | 'wmdrm' | vendor id
  readonly systemIds: string[];                  // DASH system UUIDs handled
  isSupported(ctx: PlatformContext): Promise<boolean>;
  createSession(init: { initData: Uint8Array; initDataType: string; kids: string[] }): Promise<DrmPluginSession>;
}
interface DrmPluginSession { onMessage(cb: (m: LicenseMessage) => void): void; update(license: Uint8Array): Promise<void>; close(): Promise<void>; }
```

## S6.10 CAS bridge (operator STBs)

```ts
interface CasBridge {
  readonly vendor: 'nagra' | 'irdeto' | 'verimatrix' | 'conax' | 'synamedia' | 'custom';
  init(ctx: { deviceId: string; options: object }): Promise<CasInfo>;  // options = drm.casBridge.options; returns chip/card ID, CA_system_ids, versions
  canDescramble(service: { caSystemIds: number[]; url: string }): boolean;
  attach(engine: EngineHandle, service: ServiceInfo): Promise<void>;   // route ECM/EMM PIDs, set descrambler
  onEvent(cb: (e: CasEvent) => void): void;      // fingerprint | osd | mail | forced-message | blacklist | entitlement | error
  getEntitlements?(): Promise<Entitlement[]>;
  detach(): Promise<void>;
}
```

| CAS event | OpenPlayer action |
|---|---|
| fingerprint (ECM- or EMM-based) | overlay command `kind: fingerprint`, `scope: content` (ECM) / `global` (EMM), `source: cas` |
| OSD / scroll / forced message / mail | `osd` / `ticker` / `forced-message` / `message.mail` |
| blacklist / unblacklist | `device.block` / `device.unblock` |
| entitlement error | `4030 CAS_NOT_ENTITLED` with the vendor code in `platformCode` |

Rendering, proof logging and tamper checks are therefore identical for CAS-driven and OTT-driven fingerprints.

## S6.11 Forensic watermarking hooks

- **A/B segment watermarking** (server-side, studio grade). Two invisibly different variants (A/B) of each segment exist; the per-session sequence of choices encodes the payload.
  - `edge` mode (default; ETSI TS 104 002, DASH-IF forensic A/B watermarking): the CDN edge picks A or B per segment from a CBOR watermark token (WMT; CWT claims `wmver` … `wmkeyver`) that the operator's backend issues per session. `streaming.watermarkAB.placement`: `path` (default — the manifest URL carries `/wmt:<token>/`, relative segment URLs inherit it, so it works with every engine and needs no request hooks), `header` (`Authorization`; needs `networkHooks`) or `query` (`?wmt=`).
  - Payload capacity: with one A/B bit per 2 s segment, a single leaker is identified within minutes, while collusion-resistant (Tardos) codes against a few colluders need on the order of an hour of segments; live sport therefore also needs dynamic tracing on the pirate feed (R1 #12).
  - `client` mode: the manifest lists both variants; managed engines choose per segment via a vendor plugin `WatermarkSequencer.variantFor(segmentNumber, representationId) → 'A' | 'B'`.
  - Vendors (Irdeto TraceMark, NAGRA NexGuard, Synamedia ContentArmor, Verimatrix Streamkeeper, Viaccess-Orca, castLabs) integrate through config + plugins; no proprietary code in the repository.
  - P2P delivery MUST be disabled when watermarking is enabled.
- **Client-side watermark SDKs** (e.g. NexGuard QuickMark push/pull): plugin `ClientWatermarkProvider { start(ctx), setToken(token), stop() }` rendering in the fingerprint layer (`visibility: covert`, `method: vendor`). The provider registers under plugin ID `client-watermark`, which runtime guards test with `{"contains": [{"ptr": "/plugins"}, "client-watermark"]}` ([§S18.2](S18-compliance-profiles.md#s182-india--trai-schedule-x-iptv-with-drm-in-trai-sch10)).
- **Token delivery**: the concurrency heartbeat or a JSON license response may return `fingerprintToken`; it is passed to the provider and exposed as macro `${wm.token}` for fingerprint templates.
- **CDN access tokens:** CTA-5007-B Common Access Tokens are carried like any URL token (`streaming.urlTokens`); when the CDN returns a renewed token, the player uses it for the following requests.

## S6.12 DRM conformance vectors

ClearKey vectors run everywhere against the project's own license server (BE-6; in G1 the licence fixture of `tools/test-streams`, which returns the keys it holds — a subset when some KIDs are unknown — 403 when none is known, 400 for a malformed request, and 401 with `WWW-Authenticate: Bearer` when a required token is missing or wrong). In G1 they use `dash-clearkey-cenc` and `dash-clearkey-cbcs` (one published test key each); `cbcs` vectors require `encryptionScheme:clearkey.cbcs`, so platforms whose ClearKey decrypts `cenc` only (Android) report them as not applicable ([§S6.2](#s62-protection-signalling)). PlayReady runs against Microsoft's public test server (`https://test.playready.microsoft.com/service/rightsmanager.asmx?cfg=(kid:…,sl:3000)`; keys derive from the published test key seed). Widevine runs against a partner's or multi-DRM vendor's test service: Google's UAT server needs a provider account, and Google's hosted Widevine Cloud License Service closes on 13 Apr 2027, so nothing in the project may depend on it. FairPlay credentials are granted only to teams running a consumer streaming service, so FairPlay vectors run in a DRM partner's or operator's lab. Vectors cover multi-key, key rotation, output-restricted (license demanding HDCP 2.2 on a lab display without it), renewal and expiry, concurrency denial, license failover, `429 Retry-After`, session reuse on zapping, and offline license expiry.
