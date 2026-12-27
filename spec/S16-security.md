---
id: "S16-security"
title: "S16. Security"
sidebar_label: "S16. Security"
sidebar_position: 16
slug: "/s16-security"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S16. Security") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S16. Security

## S16.1 Threat model

| Asset | Threat | Mitigation |
|---|---|---|
| Content keys | extraction on the client | platform CDMs only; hardware levels for HD and above ([§S6.5](S06-drm.md#s65-key-status-and-output-policy)); separate keys per track; encrypted audio by default ([§S6.9](S06-drm.md#s69-per-system-notes)) |
| Licenses and entitlements | token theft, replay, sharing | short-lived single-use tokens from host providers; server-side concurrency ([§S6.7](S06-drm.md#s67-concurrency-and-entitlement-heartbeat)) and attestation ([§S16.7](#s167-attestation)) |
| Configuration | tampering in transit or at rest; hostile remote config | TLS; JWS ([§S4.3](S04-configuration.md#s43-remote-config-and-signatures)); locks; `security.allowedHosts` |
| Commands and overlays | forged OSD or fingerprints, replay, phishing text | JWS + expiry + sequence ([§S12.2](S12-command-channel.md#s122-envelope-and-verification)); text never rendered as markup; `player.*`, `device.*`, `config.*` always signed |
| Fingerprint integrity | hiding or removing the overlay (devtools, other overlays, CSS) | tamper detection ([§S7.12](S07-overlays.md#s712-tamper-detection)), proof records, server-side coverage checks (BE-4) |
| Analytics integrity | spoofed events, inflated views | server-side validation, per-session sequence checks, rate limits, optional heartbeat HMAC with a session key from the license/heartbeat response |
| Privacy | identifier leaks, PII in URLs | [§S17](S17-privacy.md); config linter; log redaction |
| Ad creatives | hostile JavaScript (SIMID, verification scripts) | sandboxed iframes without same-origin on web; never executed on TVs or natively |
| Plugins | hostile or vulnerable plugins | host-bundled only (no remote code); scoped plugin API |
| Supply chain | compromised dependency or build | [§S16.9](#s169-supply-chain-and-vulnerability-handling) |
| Device | rooted, jailbroken or emulated devices; screen capture | attestation ([§S16.7](#s167-attestation)); capture protection ([§S16.6](#s166-screen-capture-protection-securityscreencapture-block--detect--allow)); hardware DRM |

## S16.2 Signing keys

- Algorithms: Ed25519 (`EdDSA`); `ES256` where the operator's KMS lacks Ed25519.
- Two levels: an offline **root key** (public half bundled in `security.trustedKeys`) signs `keyset.jws`, a JWKS of operational keys with `nbf`/`exp`, served at `security.keysetUrl`. Operational keys sign configs (`cfg-*`), commands (`cmd-*`) and in-band overlays (`ovl-*`). Rotation needs no app release; revocation removes a key from the keyset or lists its `kid` in `security.revokedKids`.
- **Key authorisation.** Every operational key in the keyset carries an `op` member that limits what it may sign: `{"op": {"purposes": ["command"], "tenants": ["example-in"], "issuers": ["sms.example.com"], "types": ["overlay.*", "message.*", "markers.*", "ping"]}}`. `purposes` ⊆ {`config`, `command`, `overlay`}; `tenants` and `issuers` list exact values; `types` lists command-type patterns (`*` matches one dot-separated segment or, at the end, the rest of the type). A signature is accepted only when the key's claims cover the document: a config needs purpose `config` and the app's tenant; a command needs purpose `command`, its issuer, the tenant and its type ([§S12.2](S12-command-channel.md#s122-envelope-and-verification) step 3, including the privileged-type rule); an in-band overlay needs purpose `overlay` and the tenant. Root keys in `security.trustedKeys` sign only the keyset and, when the keyset is unavailable, configs. The project's test root key and the conformance keyset are documented in `docs/security/key-ceremony.md` (G0.10). In a type pattern, `*` matches one segment and a trailing `*` matches one or more segments; a privileged type matches only a pattern whose first segment is literally its own, and patterns that start with `*` never grant one.
- **Keyset rules.** `keyset.jws` has an attached payload signed by a root key. An optional `iat` gives rollback protection: a keyset older than the one already accepted is ignored. `kty` and `use: "sig"` are required, a keyset holds at most 64 keys, and a duplicate `kid` voids the whole keyset. A key is valid while `nbf` ≤ now < `exp` (clock offset corrected). Failures raise `6101` (commands), `6001` (overlays) or `7002` (configurations). The payload is the JCS (RFC 8785) of the keyset, although verifiers accept any JSON; ES256 signatures may be deterministic (RFC 6979). Schema: `schemas/security/keyset.schema.json`.
- Operational keys live in an HSM/KMS; only BE-1, BE-2 and `op-cli` sign; key ceremonies are documented in G0.10.

## S16.3 Transport security

- HTTPS/WSS only (TLS 1.2+, 1.3 preferred). `http:` only for multicast/local addresses on STBs or with `security.allowInsecure` in development builds (rejected by every compliance profile).
- Optional SPKI pinning (`security.tls.pins`: SHA-256, at least one backup pin, `expiresAt`); not possible on web (logged once).
- Android Network Security Config denies cleartext; Apple ATS stays on; root stores of 2016–2018 TVs may lack newer CAs, so the device lab tests every CDN and license host.
- `security.allowedHosts` (glob list): when set, every request — config, license, manifest, segment, beacon, command — must match or it is not sent (closed IPTV networks, Chinese OTT licensees).

## S16.4 Device identity

| Platform | `device.id` source | Notes |
|---|---|---|
| Web / generic TV web | random UUID in IndexedDB | lost when storage is cleared; Safari may evict script-written storage after 7 days without interaction |
| Android, Android TV, Fire TV | app-scoped random UUID; optional `Settings.Secure.ANDROID_ID` (`identity.deviceId.source: android-id`); operator STBs: platform or CAS ID | never linked to the advertising ID |
| Apple | `identifierForVendor`, persisted in the Keychain | |
| Tizen | `webapis.productinfo.getDuid()` | Samsung TIFA (ad ID) must never be associated with it |
| webOS | LGUDID via `luna://com.webos.service.sm` `deviceid/getIDs` (`idType: ["LGUDID"]`, user consent, webOS 3.0+), else random UUID | |
| Roku | `roDeviceInfo.GetChannelClientId()` | `GetDeviceUniqueId()` returns zeros since Roku OS 9.1; RIDA only for ads |
| Windows / Xbox | `SystemIdentification.GetSystemIdForPublisher()`, else random UUID | |
| HarmonyOS | ODID (developer-scoped; API pinned in HARMONY-1), else random UUID | |
| Vizio / Titan OS | `VIZIO.getDeviceId()` / Titan SDK `deviceInfo` `Product.deviceID` | |
| Linux/RDK STB | platform ID (Thunder `DeviceIdentification`), CAS chip ID, or MAC per operator policy | TRAI Sch X binds devices by MAC |

`identity.deviceId.source` selects the source: `auto` (the platform default in this table), `random`, `platform`, `android-id`, `cas` or `mac`. A source the platform does not offer falls back to `auto` with warning `9002`.

## S16.5 Secure storage

| Platform | Mechanism |
|---|---|
| Web / TV web | AES-GCM with a non-extractable WebCrypto key kept in IndexedDB (stops casual reading, not same-origin script) |
| Android | Android Keystore AES-GCM key (StrongBox when available) encrypting DataStore files (Jetpack `security-crypto` is deprecated) |
| Apple | Keychain (`…AfterFirstUnlockThisDeviceOnly`) + CryptoKit AES-GCM |
| Windows | DPAPI (`DataProtectionProvider`) |
| HarmonyOS | HUKS |
| Linux/RDK | platform secure storage (Thunder/Firebolt `SecureStorage`), else a file encrypted with a TEE-backed key |
| Roku | registry with HMAC integrity only (no secrets) |

Stored: persisted EMM-class commands and inbox, the config cache, critical analytics queues, offline-license metadata. Never stored: provider tokens.

## S16.6 Screen-capture protection (`security.screenCapture`: `block` | `detect` | `allow`)

| Platform | `block` | `detect` |
|---|---|---|
| Android | `FLAG_SECURE` on the window, `SurfaceView.setSecure(true)`; hardware DRM shows black in captures | API 34 `registerScreenCaptureCallback` (screenshots); API 35 `addScreenRecordingCallback` (recording); Play Integrity `appAccessRiskVerdict` (capturing/overlay apps) |
| iOS / iPadOS | FairPlay video is excluded from recordings, mirroring and AirPlay mirroring | `sceneCaptureState` (iOS 17+; `UIScreen.isCaptured` before) — reported unreliable, so it only triggers the configured response; `userDidTakeScreenshotNotification` |
| macOS | no public API prevents capture; `NSWindow.sharingType = .none` is ignored by ScreenCaptureKit from macOS 15.4 (best effort only) | — |
| Windows | `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` (Windows 10 2004+; not DRM); PlayReady hardware DRM | — |
| Web | no API; only hardware-robustness DRM blacks out video | — |
| TVs / STBs | HDCP on outputs; apps cannot capture | — |

On detection, `security.onCapture` (`pause` | `blackout` | `log`) applies and `7011` is raised.

## S16.7 Attestation

`security.attestation.provider: auto` uses Play Integrity (Standard requests: `MEETS_BASIC/DEVICE/STRONG_INTEGRITY`, `appRecognitionVerdict`, `appAccessRiskVerdict`) on Android and App Attest (`DCAppAttestService`) on Apple; other platforms report `unsupported`. The token goes to `security.attestation.url`, and the operator's backend decides (e.g. no HD licenses without device integrity). The client never enforces verdicts itself (principle 3).

## S16.8 Graduated anti-piracy response (server-driven)

Detection (BE-4/BE-5): concurrency anomalies, many networks per account, hosting-provider IPs, token sharing, watermark extraction from pirate streams. Escalating responses, all through existing mechanisms: warning OSD → lower quality via license policy (`op.policy.maxHeight`) → visible fingerprint or QR session code → `player.stop` → `device.block` → credential revocation. Every step is logged as compliance evidence.

## S16.9 Supply chain and vulnerability handling

- SLSA Build L3 provenance (GitHub artifact attestations); npm trusted publishing with provenance; Sigstore-signed containers and binaries; Maven Central and NuGet signatures.
- CycloneDX SBOM per package and release; VEX statements for non-exploitable CVEs.
- OSS-Fuzz for every parser (MPD, M3U8, ISO-BMFF, MPEG-TS/PES/sections, SCTE-35, ID3, emsg, VAST/VMAP, WebVTT, TTML, CEA-608/708, overlay/command JSON, config, thumbnail maps, BIF) with libFuzzer (C++), Jazzer (JVM), Jazzer.js and Swift `-sanitize=fuzzer`.
- Static analysis for every language: CodeQL for JavaScript/TypeScript, Java/Kotlin, Swift, C/C++, C# and Go; BrightScript and ArkTS have no CodeQL support, so they get their linters (bslint, ArkTS linter) with security rules enabled plus a mandatory second-reviewer security checklist on every pull request that touches them (`docs/security/static-analysis.md`); OpenSSF Scorecard ≥ 8; Renovate with lockfiles and a 7-day cool-down; hardware-key 2FA for maintainers; protected branches with required reviews.
- `SECURITY.md`: GitHub private vulnerability reporting, 90-day disclosure, CVEs through the GitHub CNA.
- EU Cyber Resilience Act: the licence is source-available (ADR 012), so whether the project qualifies as an open-source software steward needs counsel's review (G4.6); integrators who place products on the EU market are manufacturers and use the SBOMs, VEX and LTS periods ([§S20](S20-versioning.md)) for their duties (vulnerability reporting from 11 Sep 2026; main obligations from 11 Dec 2027).

## S16.10 Secure coding rules

- No `eval`/`new Function`; the web package works under a strict CSP and Trusted Types (text inserted with `textContent`; styles via constructable stylesheets or a host nonce).
- Operator text is never interpreted as markup anywhere (rich text only through `spans`).
- Allowed URL schemes: `https`, `wss`, `bundle`, `blob`, `data` (images within limits).
- C++: `-fstack-protector-strong`, `_FORTIFY_SOURCE=3`, ASan/UBSan in CI, no owning raw pointers, bounds-checked readers for every parser.
- Secrets are never logged ([§S11](S11-logging-and-diagnostics.md)) and appear in URLs only when a server requires URL tokens.
