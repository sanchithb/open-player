---
id: "index"
title: "OpenPlayer Specification"
sidebar_label: "Overview"
sidebar_position: 0
slug: "/"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (header, "Keywords" paragraph and the introduction to Part III) by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# OpenPlayer Specification

This is the normative OpenPlayer specification: Part III ("Shared Specification") of the plan "OpenPlayer — Master Plan & Technical Specification" (`plan.md`), published as one page per section. Every OpenPlayer package MUST implement it. The platform tracks (Part V of the plan) describe *how* each platform realises it; this specification says *what* every package does.

| Item | Value |
|---|---|
| Document status | Draft 1.1 |
| Date | 2026-12-20 — Draft 1.0 (approved 2026-12-18) plus the G0 clarifications listed in Appendix C |
| Licence | Licence: MIT + NO CLAUDE License 1.0 (MITNC-1.0, `LicenseRef-MITNC-1.0`) for this document and the code, ADR 012 |
| Specification version | Pre-release draft. Spec 1.0-beta is frozen at G1.5 and tagged `spec-1.0-beta` at the end of G1; `specVersion` is MAJOR.MINOR ([§S20](S20-versioning.md)). |
| Source of truth | `plan.md`, Part III, until spec 1.0-beta; see [How this specification changes](#how-this-specification-changes). |

> **Working name:** "OpenPlayer" (matches the `open-player` folder). An unrelated MIT project called *OpenPlayerJS* already exists, so name clearance is task **G0.2**; if it fails, rename with one find/replace before the first publish.

## Scope

From the introduction to Part III of the plan:

> Every package MUST implement Part III. Platform tracks (Part V) say *how*; this part says *what*. The machine-readable versions (JSON Schemas, error catalogue, design tokens) are produced in G0 under `schemas/` and are the source from which TypeScript, Kotlin, Swift and C++ types are generated (quicktype or an in-repo generator), so field names are identical everywhere.

## How to read this specification

- **One page per section.** S1–S20 are the sections of Part III; appendices follow. `§S7.5` means subsection S7.5 of section S7; every `§S…` reference is a link.
- **Normative text.** Part III is normative as a whole: every package MUST implement it. Some subsection titles repeat the label "(normative)". `jsonc` blocks are documentation (JSON with comments); the files themselves are strict JSON ([§S4.1](S04-configuration.md#s41-format)).
- **Machine-readable versions.** JSON Schemas, the error catalogue and design tokens live in `schemas/`; TypeScript, Kotlin, Swift and C++ types are generated from them, so field names are identical everywhere.
- **Interfaces.** APIs are written once in a language-neutral IDL using TypeScript notation ([§S2.1](S02-public-api.md#s21-language-neutral-idl-typescript-notation)). [§S2.3](S02-public-api.md#s23-language-mapping) maps async calls, events, errors, complex types and threading to Kotlin, Swift, the C ABI, BrightScript and ArkTS.
- **Conventions.** Time bases, units, naming, colours, lengths, IDs, randomness and platform keys follow [§S1](S01-conventions.md).
- **Conformance.** Conformance vectors in `conformance/` list the sections they test (for example `"spec": ["S7.8", "S7.13"]`) and the spec version that introduced them ([§S19.1](S19-conformance-suite.md#s191-layout-and-vector-format), [§S20](S20-versioning.md)).
- **References outside this specification.** Phase IDs (G0.7, G1.5, BE-4, WEB-8, TIZEN-2, …), research items (R1 #4, Appendix R5) and Parts IV–VII refer to sections of `plan.md` that are not reproduced here. References to Parts I–II ([§2](plan-context.md#2-goals-non-goals-and-success-metrics), [§6.3](plan-context.md#63-engine-strategy), …) link to [Plan context: Parts I–II (informative)](plan-context.md). Legal citations such as 47 CFR §79.103 keep their own numbering.

## Keywords

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY" and "OPTIONAL" in this specification are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

From the plan:

> **Keywords.** MUST / SHOULD / MAY follow RFC 2119. "ECM-class" and "EMM-class" are defined in [§S7.2](S07-overlays.md#s72-ecm-class-and-emm-class--how-cas-semantics-map-to-openplayer).

## ECM-class and EMM-class

Two terms come from conditional-access systems (CAS), where ECMs travel with a service and EMMs are addressed to receivers. [§S7.2](S07-overlays.md#s72-ecm-class-and-emm-class--how-cas-semantics-map-to-openplayer) defines them for OpenPlayer:

- **ECM-class** (`scope: "content"`): an overlay command carried in-band in the stream (DASH event, HLS `EXT-X-DATERANGE`, ID3, MPEG-TS private section) or scheduled against a channel; every viewer of that content sees it at that media time.
- **EMM-class** (`scope: "global"`): an overlay or other command delivered out-of-band over the command channel ([§S12](S12-command-channel.md)) to devices, users, subscribers, households, groups, regions or everyone, regardless of the content being played.

## Contents

- [S1. Conventions](S01-conventions.md)
- [S2. Public API](S02-public-api.md)
  - [S2.1 Language-neutral IDL (TypeScript notation)](S02-public-api.md#s21-language-neutral-idl-typescript-notation)
  - [S2.2 Events (`PlayerEvents`)](S02-public-api.md#s22-events-playerevents)
  - [S2.3 Language mapping](S02-public-api.md#s23-language-mapping)
- [S3. Playback state machine](S03-playback-state-machine.md)
- [S4. Configuration](S04-configuration.md)
  - [S4.1 Format](S04-configuration.md#s41-format)
  - [S4.2 Precedence (lowest → highest)](S04-configuration.md#s42-precedence-lowest--highest)
  - [S4.3 Remote config and signatures](S04-configuration.md#s43-remote-config-and-signatures)
  - [S4.4 Device overrides and rollouts](S04-configuration.md#s44-device-overrides-and-rollouts)
  - [S4.5 Macros (endpoint templating)](S04-configuration.md#s45-macros-endpoint-templating)
  - [S4.6 Apply semantics](S04-configuration.md#s46-apply-semantics)
  - [S4.7 Complete reference configuration (JSONC for documentation; the real file is strict JSON)](S04-configuration.md#s47-complete-reference-configuration-jsonc-for-documentation-the-real-file-is-strict-json)
- [S5. Engine adapter contract](S05-engine-adapter-contract.md)
  - [S5.1 Adaptive bitrate (ABR)](S05-engine-adapter-contract.md#s51-adaptive-bitrate-abr)
- [S6. DRM](S06-drm.md)
  - [S6.1 Key systems](S06-drm.md#s61-key-systems)
  - [S6.2 Protection signalling](S06-drm.md#s62-protection-signalling)
  - [S6.3 Key-system selection (normative)](S06-drm.md#s63-key-system-selection-normative)
  - [S6.4 License exchange (normative)](S06-drm.md#s64-license-exchange-normative)
  - [S6.5 Key status and output policy](S06-drm.md#s65-key-status-and-output-policy)
  - [S6.6 Sessions, preloading and renewal](S06-drm.md#s66-sessions-preloading-and-renewal)
  - [S6.7 Concurrency and entitlement heartbeat](S06-drm.md#s67-concurrency-and-entitlement-heartbeat)
  - [S6.8 Offline licenses](S06-drm.md#s68-offline-licenses)
  - [S6.9 Per-system notes](S06-drm.md#s69-per-system-notes)
  - [S6.10 CAS bridge (operator STBs)](S06-drm.md#s610-cas-bridge-operator-stbs)
  - [S6.11 Forensic watermarking hooks](S06-drm.md#s611-forensic-watermarking-hooks)
  - [S6.12 DRM conformance vectors](S06-drm.md#s612-drm-conformance-vectors)
- [S7. Overlays: OSD, ECM/EMM fingerprinting, sprites](S07-overlays.md)
  - [S7.1 Overlay kinds](S07-overlays.md#s71-overlay-kinds)
  - [S7.2 ECM-class and EMM-class — how CAS semantics map to OpenPlayer](S07-overlays.md#s72-ecm-class-and-emm-class--how-cas-semantics-map-to-openplayer)
  - [S7.3 Overlay command — wire format](S07-overlays.md#s73-overlay-command--wire-format)
  - [S7.4 Validation rules (normative)](S07-overlays.md#s74-validation-rules-normative)
  - [S7.5 Delivery channels](S07-overlays.md#s75-delivery-channels)
  - [S7.6 Overlay host scopes and z-order](S07-overlays.md#s76-overlay-host-scopes-and-z-order)
  - [S7.7 Scheduler](S07-overlays.md#s77-scheduler)
  - [S7.8 Layout algorithm (normative)](S07-overlays.md#s78-layout-algorithm-normative)
  - [S7.9 Motion](S07-overlays.md#s79-motion)
  - [S7.10 Rendering rules per kind](S07-overlays.md#s710-rendering-rules-per-kind)
  - [S7.11 Covert fingerprinting (client-side)](S07-overlays.md#s711-covert-fingerprinting-client-side)
  - [S7.12 Tamper detection](S07-overlays.md#s712-tamper-detection)
  - [S7.13 Proof-of-display record](S07-overlays.md#s713-proof-of-display-record)
  - [S7.14 Accessibility of overlays](S07-overlays.md#s714-accessibility-of-overlays)
  - [S7.15 Surfaces where overlays cannot be drawn](S07-overlays.md#s715-surfaces-where-overlays-cannot-be-drawn)
- [S8. Timeline markers and thumbnails](S08-timeline-markers-and-thumbnails.md)
  - [S8.1 Marker object](S08-timeline-markers-and-thumbnails.md#s81-marker-object)
  - [S8.2 Marker sources](S08-timeline-markers-and-thumbnails.md#s82-marker-sources)
  - [S8.3 Rendering on the playback bar](S08-timeline-markers-and-thumbnails.md#s83-rendering-on-the-playback-bar)
  - [S8.4 Thumbnails ("sprite control" for scrubbing)](S08-timeline-markers-and-thumbnails.md#s84-thumbnails-sprite-control-for-scrubbing)
- [S9. Ads](S09-ads.md)
  - [S9.1 Modes and the ad timeline](S09-ads.md#s91-modes-and-the-ad-timeline)
  - [S9.2 Client-side insertion (CSAI)](S09-ads.md#s92-client-side-insertion-csai)
  - [S9.3 Server-side insertion (SSAI)](S09-ads.md#s93-server-side-insertion-ssai)
  - [S9.4 Server-guided insertion (SGAI)](S09-ads.md#s94-server-guided-insertion-sgai)
  - [S9.5 CTV ad formats (IAB CTV Ad Portfolio)](S09-ads.md#s95-ctv-ad-formats-iab-ctv-ad-portfolio)
  - [S9.6 Ad UI and measurement](S09-ads.md#s96-ad-ui-and-measurement)
  - [S9.7 Loudness](S09-ads.md#s97-loudness)
  - [S9.8 Privacy in ads](S09-ads.md#s98-privacy-in-ads)
- [S10. Analytics](S10-analytics.md)
  - [S10.1 Model](S10-analytics.md#s101-model)
  - [S10.2 Batch format (JSON sink)](S10-analytics.md#s102-batch-format-json-sink)
  - [S10.3 Event catalogue](S10-analytics.md#s103-event-catalogue)
  - [S10.4 Metric definitions (normative)](S10-analytics.md#s104-metric-definitions-normative)
  - [S10.5 Heartbeat](S10-analytics.md#s105-heartbeat)
  - [S10.6 Sessions, identity and groups](S10-analytics.md#s106-sessions-identity-and-groups)
  - [S10.7 Transport (normative)](S10-analytics.md#s107-transport-normative)
  - [S10.8 Clock synchronisation](S10-analytics.md#s108-clock-synchronisation)
  - [S10.9 Sampling](S10-analytics.md#s109-sampling)
  - [S10.10 Consent gating](S10-analytics.md#s1010-consent-gating)
  - [S10.11 Unconventional analytics (catalogue)](S10-analytics.md#s1011-unconventional-analytics-catalogue)
  - [S10.12 Adapters](S10-analytics.md#s1012-adapters)
  - [S10.13 CMCD and CMSD](S10-analytics.md#s1013-cmcd-and-cmsd)
- [S11. Logging and diagnostics](S11-logging-and-diagnostics.md)
- [S12. Command channel (EMM-class delivery)](S12-command-channel.md)
  - [S12.1 Transports](S12-command-channel.md#s121-transports)
  - [S12.2 Envelope and verification](S12-command-channel.md#s122-envelope-and-verification)
  - [S12.3 Command catalogue](S12-command-channel.md#s123-command-catalogue)
  - [S12.4 Acknowledgements](S12-command-channel.md#s124-acknowledgements)
- [S13. Errors](S13-errors.md)
  - [S13.1 Error object](S13-errors.md#s131-error-object)
  - [S13.2 Platform error mapping (normative examples; each platform's P1 owns the complete table)](S13-errors.md#s132-platform-error-mapping-normative-examples-each-platforms-p1-owns-the-complete-table)
  - [S13.3 Catalogue](S13-errors.md#s133-catalogue)
  - [S13.4 Automatic retry](S13-errors.md#s134-automatic-retry)
  - [S13.5 End-user messages](S13-errors.md#s135-end-user-messages)
- [S14. UI and theming](S14-ui-and-theming.md)
  - [S14.1 Design tokens](S14-ui-and-theming.md#s141-design-tokens)
  - [S14.2 Controls, regions and slots](S14-ui-and-theming.md#s142-controls-regions-and-slots)
  - [S14.3 Icons](S14-ui-and-theming.md#s143-icons)
  - [S14.4 Playback bar](S14-ui-and-theming.md#s144-playback-bar)
  - [S14.5 Layouts and input](S14-ui-and-theming.md#s145-layouts-and-input)
  - [S14.6 Built-in screens](S14-ui-and-theming.md#s146-built-in-screens)
  - [S14.7 Internationalisation](S14-ui-and-theming.md#s147-internationalisation)
- [S15. Accessibility](S15-accessibility.md)
  - [S15.1 Captions and subtitles](S15-accessibility.md#s151-captions-and-subtitles)
  - [S15.2 Caption display settings (FCC §79.103(c) mapping)](S15-accessibility.md#s152-caption-display-settings-fcc-79103c-mapping)
  - [S15.3 Following system caption settings](S15-accessibility.md#s153-following-system-caption-settings)
  - [S15.4 Audio description and dialogue](S15-accessibility.md#s154-audio-description-and-dialogue)
  - [S15.5 Sign language](S15-accessibility.md#s155-sign-language)
  - [S15.6 Spoken subtitles](S15-accessibility.md#s156-spoken-subtitles)
  - [S15.7 Assistive technology](S15-accessibility.md#s157-assistive-technology)
  - [S15.8 Default UI conformance (WCAG 2.2 AA)](S15-accessibility.md#s158-default-ui-conformance-wcag-22-aa)
  - [S15.9 Motion, contrast and text size](S15-accessibility.md#s159-motion-contrast-and-text-size)
  - [S15.10 Reporting](S15-accessibility.md#s1510-reporting)
- [S16. Security](S16-security.md)
  - [S16.1 Threat model](S16-security.md#s161-threat-model)
  - [S16.2 Signing keys](S16-security.md#s162-signing-keys)
  - [S16.3 Transport security](S16-security.md#s163-transport-security)
  - [S16.4 Device identity](S16-security.md#s164-device-identity)
  - [S16.5 Secure storage](S16-security.md#s165-secure-storage)
  - [S16.6 Screen-capture protection (`security.screenCapture`: `block` | `detect` | `allow`)](S16-security.md#s166-screen-capture-protection-securityscreencapture-block--detect--allow)
  - [S16.7 Attestation](S16-security.md#s167-attestation)
  - [S16.8 Graduated anti-piracy response (server-driven)](S16-security.md#s168-graduated-anti-piracy-response-server-driven)
  - [S16.9 Supply chain and vulnerability handling](S16-security.md#s169-supply-chain-and-vulnerability-handling)
  - [S16.10 Secure coding rules](S16-security.md#s1610-secure-coding-rules)
- [S17. Privacy](S17-privacy.md)
  - [S17.1 Consent categories](S17-privacy.md#s171-consent-categories)
  - [S17.2 Identifiers](S17-privacy.md#s172-identifiers)
  - [S17.3 Video privacy (US VPPA)](S17-privacy.md#s173-video-privacy-us-vppa)
  - [S17.4 Children](S17-privacy.md#s174-children)
  - [S17.5 Minimisation, retention and rights](S17-privacy.md#s175-minimisation-retention-and-rights)
  - [S17.6 Privacy-preserving telemetry](S17-privacy.md#s176-privacy-preserving-telemetry)
  - [S17.7 Laws mapped to defaults](S17-privacy.md#s177-laws-mapped-to-defaults)
- [S18. Compliance profiles](S18-compliance-profiles.md)
  - [S18.0 Profile model](S18-compliance-profiles.md#s180-profile-model)
  - [S18.1 India — TRAI Schedule III (`in-trai-sch3`)](S18-compliance-profiles.md#s181-india--trai-schedule-iii-in-trai-sch3)
  - [S18.2 India — TRAI Schedule X, IPTV with DRM (`in-trai-sch10`)](S18-compliance-profiles.md#s182-india--trai-schedule-x-iptv-with-drm-in-trai-sch10)
  - [S18.3 India — IT Rules 2021, digital media code (`in-it-rules-2021`)](S18-compliance-profiles.md#s183-india--it-rules-2021-digital-media-code-in-it-rules-2021)
  - [S18.4 India — MIB OTT accessibility guidelines, 6 Feb 2026 (`in-mib-ott-a11y-2026`)](S18-compliance-profiles.md#s184-india--mib-ott-accessibility-guidelines-6-feb-2026-in-mib-ott-a11y-2026)
  - [S18.5 India — DPDP and audience measurement (`in-dpdp`)](S18-compliance-profiles.md#s185-india--dpdp-and-audience-measurement-in-dpdp)
  - [S18.6 South Korea (`kr-broadcast`, `kr-ott`)](S18-compliance-profiles.md#s186-south-korea-kr-broadcast-kr-ott)
  - [S18.7 Japan (`jp-arib`, `jp-iptvfj`)](S18-compliance-profiles.md#s187-japan-jp-arib-jp-iptvfj)
  - [S18.8 China (`cn-nrta-iptv`, `cn-ott-licensee`, `cn-minor-mode`)](S18-compliance-profiles.md#s188-china-cn-nrta-iptv-cn-ott-licensee-cn-minor-mode)
  - [S18.9 United States](S18-compliance-profiles.md#s189-united-states)
  - [S18.10 Europe and UK](S18-compliance-profiles.md#s1810-europe-and-uk)
  - [S18.11 Industry and other regions](S18-compliance-profiles.md#s1811-industry-and-other-regions)
- [S19. Conformance suite](S19-conformance-suite.md)
  - [S19.1 Layout and vector format](S19-conformance-suite.md#s191-layout-and-vector-format)
  - [S19.2 Harness protocol (conformance agent)](S19-conformance-suite.md#s192-harness-protocol-conformance-agent)
  - [S19.3 Reference streams](S19-conformance-suite.md#s193-reference-streams)
  - [S19.4 Golden screenshots](S19-conformance-suite.md#s194-golden-screenshots)
  - [S19.5 Network traces and shaping](S19-conformance-suite.md#s195-network-traces-and-shaping)
  - [S19.6 Compatibility tables (device workarounds)](S19-conformance-suite.md#s196-compatibility-tables-device-workarounds)
  - [S19.7 ABR regression and trace replay](S19-conformance-suite.md#s197-abr-regression-and-trace-replay)
  - [S19.8 External test suites](S19-conformance-suite.md#s198-external-test-suites)
  - [S19.9 Performance budgets](S19-conformance-suite.md#s199-performance-budgets)
- [S20. Versioning, deprecation and support](S20-versioning.md)

Appendices and context:

- [Appendix C — G0 clarifications (2026-12-20)](appendix-c-g0-clarifications.md)
- [Appendix G — Glossary](appendix-g-glossary.md)
- [Plan context: Parts I–II (informative)](plan-context.md): Parts I–II of the plan (context, goals, decisions, architecture)

## How this specification changes

- Until spec 1.0-beta (G1.5) these pages are generated from Part III of `plan.md` by `node tools/spec-tools/extract-spec.mjs`. To change the specification, edit `plan.md` and re-run the generator; a change lands together with the conformance vectors that check it.
- From spec 1.0-beta on, `spec/` is the source and every normative change goes through an RFC: see the [RFC process](../rfcs/README.md). Architecture decisions are recorded as [ADRs](../docs/adr/README.md).
- Versioning, deprecation and support rules are in [§S20](S20-versioning.md).
