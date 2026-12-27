---
id: "S17-privacy"
title: "S17. Privacy"
sidebar_label: "S17. Privacy"
sidebar_position: 17
slug: "/s17-privacy"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S17. Privacy") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S17. Privacy

## S17.1 Consent categories

| Category | Covers | Without consent |
|---|---|---|
| `necessary` | playback, DRM, security, compliance proofs, fatal errors | always on (user identifiers dropped where the law allows) |
| `analytics` | QoE, engagement, per-user and group analytics | off when `analytics.consent.required` |
| `advertising` | IFA, ad personalisation, third-party verification | off |
| `diagnostics` | crash reports, log uploads | off |
| `personalisation` | resume points, heatmap contributions | off |

Consent comes from the host (`analytics.setConsent`) or, on web, from TCF v2.2 (`__tcfapi`) and IAB GPP (`__gpp`) CMPs. Global Privacy Control (`navigator.globalPrivacyControl`) is honoured as an opt-out of sale/sharing; Do-Not-Track when `privacy.respectDoNotTrack`.

## S17.2 Identifiers

- **Security device ID** ([§S16.4](S16-security.md#s164-device-identity)): entitlement, concurrency, fingerprints; first-party endpoints only.
- **Analytics ID**: random per install, rotatable with `privacy.resetIdentifiers()`; the only device identifier third-party adapters ([§S10.12](S10-analytics.md#s1012-adapters)) receive.
- **Advertising ID**: host-supplied, ads only ([§S9.8](S09-ads.md#s98-privacy-in-ads)).
- Hashing per `identity.hash` ([§S10.6](S10-analytics.md#s106-sessions-identity-and-groups)).

## S17.3 Video privacy (US VPPA)

With `privacy.vppa: true` (default), third-party sinks and ad beacons never receive a user identifier together with content titles or IDs unless the host sets `consent.vppa = true` (separate informed consent collected by the host). Courts are split on who is a "consumer" (*Salazar v. Paramount* pending), so the conservative default stays.

## S17.4 Children

- `privacy.kidsMode`: no persistent identifiers beyond the security device ID, session-scoped analytics ID, contextual ads only, no third-party verification scripts, no click-throughs (or behind a parental gate), no location, analytics limited to `necessary` + aggregate QoE.
- Triggers: host age bracket (`host.attributes.ageBracket`) from its own systems or OS age signals (Apple Declared Age Range; Google Play Age Signals; California AB 1043 OS age signals from 1 Jan 2027), compared with `privacy.kidsAgeThreshold` — 13 under US COPPA (amended rule, compliance from 22 Apr 2026), 18 under India's DPDP (no tracking, behavioural monitoring or targeted ads for children), 14 for Korea's PIPA guardian consent.
- China minor mode: [§S18.8](S18-compliance-profiles.md#s188-china-cn-nrta-iptv-cn-ott-licensee-cn-minor-mode).

## S17.5 Minimisation, retention and rights

- No PII in URLs: identifier macros are forbidden in every part of a URL — path, query and fragment — unless hashed ([§S4.5](S04-configuration.md#s45-macros-endpoint-templating)); `op-cli config lint` reports them as errors and the runtime refuses to send such a request. Query parameters are redacted in logs.
- IPs are never put in payloads (`privacy.sendIp: false`); the collector truncates them (IPv4 /24, IPv6 /48) after geo lookup, or drops them. The collector takes the address from the connection, and from `X-Forwarded-For` only when the request comes from a configured trusted proxy.
- Retention defaults (BE-3/BE-4): raw events 13 months; aggregates 5 years; compliance proofs per profile (TRAI ≥ 3 years); logs ≥ 1 year where the DPDP Rules require.
- Data-subject requests: export and delete by user, analytics or device ID (BE-3), completed in ClickHouse within 30 days.
- Data residency: BE services deploy per region (India, EU, in-country China); sinks are configured per region.

## S17.6 Privacy-preserving telemetry

`analytics.privacyMode: "aggregate"` sends no per-user events: QoE and engagement histograms are protected with local differential privacy (randomised response, ε per metric) or sent to a Prio-style split-aggregation endpoint (two non-colluding servers) (R1 #15). Used for opted-out populations and kids mode.

## S17.7 Laws mapped to defaults

GDPR and ePrivacy (device access needs consent unless strictly necessary); UK GDPR/PECR; CCPA/CPRA and other US state laws (via GPP); VPPA; COPPA; India DPDP Act 2023 + DPDP Rules 2025 (consent managers from 13 Nov 2026, substantive duties from 13 May 2027, breach report within 72 h, logs ≥ 1 year); Korea PIPA; Japan APPI and MIC's viewer-data guideline (viewing history needs consent); China PIPL (local storage, minors); Brazil LGPD; Quebec Law 25; Canada PIPEDA. Each maps to defaults in the [§S18](S18-compliance-profiles.md) profiles.
