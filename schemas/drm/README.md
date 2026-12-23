# schemas/drm/

DRM contracts and the normative key-system data ([plan.md](../../plan.md) §S6, G0 task G0.4).

| File | Title | What it is |
|---|---|---|
| [`keysystems.json`](keysystems.json) | data, schema `drm-key-systems` | Identifiers of every key system of §S6.1 and of HLS AES-128; generated into every package |
| [`drm-key-systems.schema.json`](drm-key-systems.schema.json) | `DrmKeySystems` | Schema of `keysystems.json` |
| [`drm-heartbeat-request.schema.json`](drm-heartbeat-request.schema.json) | `DrmHeartbeatRequest` | Body of the concurrency heartbeat `POST` (§S6.7) |
| [`drm-heartbeat-response.schema.json`](drm-heartbeat-response.schema.json) | `DrmHeartbeatResponse` | Its response (§S6.7) |
| [`license-response-extension.schema.json`](license-response-extension.schema.json) | `LicenseResponseExtension` | The `op` member of a JSON license response: piggybacked overlays, policy, watermark token (§S6.4 step 6) |

The heartbeat request uses snake_case field names, as §S6.7 specifies; the heartbeat response and the license extension use camelCase, as in §S6.7 and §S6.4.

## What `keysystems.json` contains

For each configuration name of §S6.1 (`widevine`, `playready`, `fairplay`, `clearkey`, `opencdm`, `wiseplay`, `omadrm`, `wmdrm`, `marlin`, `chinadrm`), in that order:

- `systemIds` — DASH system IDs in the lower-case `urn:uuid:` form used by `ContentProtection@schemeIdUri` and PSSH boxes, each with a `verification` record (status, name in the registry, source URL, date, note).
- `keySystemStrings` — the identifier per platform API: `eme` (W3C EME strings, including the PlayReady level strings and legacy names), `androidMediaDrm` (UUIDs without the `urn:uuid:` prefix), `apple` (AVFoundation), `windows` (Media Foundation / WinRT), `harmonyDrmKit` (HarmonyOS DRM Kit names), `ocdm` (RDK/Thunder OpenCDM), `roku` (`drmParams.keySystem`). An absent API means the system is not available there. Each string records its `status` (`current`, `legacy`, `deprecated`), its `source` and the platform phase (`pinnedIn`, the DRM phase P2 of the track) whose device tests confirm it.
- `hlsKeyFormats` — `KEYFORMAT` values and the form of their `URI` (§S6.2).
- `securityLevels` — native level values mapped to `hardware`, `hardware-crypto`, `software` or `unknown` (§S6.3). Values not listed report `unknown`; an empty `value` stands for an empty robustness string.
- `availability`, `tracks`, `delivery` (`built-in` or `plugin`) and `notes` from §S6.1 and §S6.9.

`protectionMethods` holds HLS AES-128 (`hls-aes-128`: `METHOD=AES-128` or `SAMPLE-AES` with `KEYFORMAT="identity"` or none), which is not a key system and is tracked separately from ClearKey in vectors and capability reports.

Not yet in the file (added when the platform phases pin them): Tizen AVPlay DRM type names (TIZEN-2), webOS media-option DRM names (WEBOS-2), PlayStation WebMAF names (TVWEB-2). Adding a platform API is an additive minor change of the schema.

## Confirmation status (G0.4)

Every system ID was compared character by character with the [DASH-IF content-protection identifier registry](https://dashif.org/identifiers/content_protection/) on **2026-12-22**. The page carries no last-updated date (footer: "Copyright DASH Industry Forum 2012-2024").

| Config name | System ID | Status | Name in the registry |
|---|---|---|---|
| `widevine` | `urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed` | confirmed | Widevine Content Protection |
| `playready` | `urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95` | confirmed | Microsoft PlayReady |
| `fairplay` | `urn:uuid:94ce86fb-07ff-4f43-adb8-93d2fa968ca2` | confirmed | Apple FairPlay |
| `clearkey` | `urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e` | confirmed | Clear Key DASH-IF |
| `clearkey` | `urn:uuid:1077efec-c0b2-4d02-ace3-3c1e52e2fb4b` | confirmed | W3C Common PSSH box (generic common PSSH format, not specific to Clear Key) |
| `wiseplay` | `urn:uuid:3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c` | registered-to-other-name | ChinaDRM — the registry does not mention Huawei or WisePlay; WisePlay's use of this ID comes from §S6.1 and is confirmed against Huawei documentation in HARMONY-2 |
| `chinadrm` | `urn:uuid:3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c` | confirmed | ChinaDRM |
| `marlin` | `urn:uuid:5e629af5-38da-4063-8977-97ffbd9902d4` | confirmed | Marlin Adaptive Streaming Simple Profile V1.0 |
| `omadrm` | `urn:uuid:644fe7b5-260f-4fad-949a-0762ffb054b4` | confirmed | CMLA (OMA DRM) — §S6.1 lists no ID; the registry writes the last group `0762ffb054B4`, normalised to lower case |
| `opencdm` | — | — | delegates to the configured system |
| `wmdrm` | — | — | no DASH system ID exists (legacy ASF) |
| (`hls-aes-128`, related) | `urn:uuid:3ea8778f-7742-4bf9-b18b-e834b2acbd47` | confirmed | Clear Key AES-128 — informational, not used by OpenPlayer 1.0 signalling |
| (`hls-aes-128`, related) | `urn:uuid:be58615b-19c4-4684-88b3-c8c57e99e957` | confirmed | Clear Key SAMPLE-AES — informational, not used by OpenPlayer 1.0 signalling |

Key-system strings are not part of the registry. They come from plan.md §S6.1/§S6.3/§S6.9 or from vendor documentation (named in each `source`) and are confirmed on devices in the platform phase given by `pinnedIn`. The values most in need of that confirmation are the Windows protection system ID `{F4637010-03C3-42CD-B932-B48ADF3A6A54}` (WINDOWS-2), the Roku `drmParams.keySystem` values (ROKU-2), the HarmonyOS DRM Kit level names (HARMONY-2) and the Media3 ClearKey UUID substitution below API 27 (ANDROID-2).

## Changing the data

Change `keysystems.json` only together with plan.md §S6.1 (a spec pull request), re-check the registry for every UUID you touch, update the `verification` records and the table above, and run `node tools/schema-tools/src/validate.mjs`. Each configuration name must appear once; system IDs are always lower case.
