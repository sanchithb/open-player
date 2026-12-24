---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0004: DRM via platform CDMs only"
sidebar_label: "0004 DRM via platform CDMs only"
---

# ADR 0004: DRM via platform CDMs only

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

Operators need Widevine, PlayReady, FairPlay, OpenCDM, ClearKey, OMA DRM and, where the platform allows, legacy Windows Media DRM, plus a CAS bridge on set-top boxes (goal 2, [§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)). The project owner asked to support every interpretation of "open DRM", with OpenCDM and ClearKey first and OMA DRM as a legacy plugin. The decryption itself happens in a content decryption module (CDM). Where do the CDMs come from in an open-source player?

## Decision Drivers

- Licensing: Widevine and PlayReady CDMs and porting kits are licensed to device makers, not to open-source projects. Shipping proprietary CDMs or porting kits is a non-goal ([§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)).
- Security: studios require a hardware root of trust for premium content (for example MovieLabs ECP, [§S18.11](../../spec/S18-compliance-profiles.md#s1811-industry-and-other-regions)); content keys must not be extractable on the client ([§S16.1](../../spec/S16-security.md#s161-threat-model)).
- The repository must stay redistributable under the project licence ([ADR 0012](0012-licence-mitnc.md)).
- Operator STBs carry vendor CDMs and CAS that the player must use, not replace.
- Open CI needs protected playback that anyone can run.

## Considered Options

1. **Platform CDMs only**, with plugin interfaces for what platforms do not expose: OpenCDM for STB vendor CDMs, a CAS bridge, and `DrmSystemPlugin` for legacy and regional systems.
2. **Bundle CDMs or porting kits** in the packages.
3. **Our own software decryption** (ClearKey-style keys or a custom scheme) in OpenPlayer engines.
4. **A commercial multi-DRM client SDK** per platform.

## Decision Outcome

Chosen option: **"Platform CDMs only"**, because it is the only option the licensing allows, and it uses the hardware-backed security that studios and operators require.

- Packages reach CDMs through the platform: EME in browsers and web TVs, Android `MediaDrm`, `AVContentKeySession` on Apple, PlayReady on Windows, HarmonyOS DRM Kit, Roku's own DRM. Config uses stable key-system names mapped to platform strings from `schemas/drm/keysystems.json` ([§S6.1](../../spec/S06-drm.md#s61-key-systems)).
- STB vendors plug their CDMs in through **OpenCDM** (RDK/Thunder), or their CAS through the **CAS bridge** ([§S6.10](../../spec/S06-drm.md#s610-cas-bridge-operator-stbs)); the CDMs remain licensed to the STB vendor.
- **OMA DRM**, **Windows Media DRM**, **Marlin** and **ChinaDRM** are `DrmSystemPlugin` integrations; Marlin and ChinaDRM ship only when a partner supplies an implementation ([§S6.9](../../spec/S06-drm.md#s69-per-system-notes)).
- **ClearKey** serves tests, CI and non-premium content; inline keys fail validation when any compliance profile is active.
- The client selects a key system with one normative algorithm ([§S6.3](../../spec/S06-drm.md#s63-key-system-selection-normative)) and applies proactive output caps, but the license server remains the authority (principle 3, [§4](../../spec/plan-context.md#4-principles)).

### Consequences

- Good, because the repository contains no proprietary DRM code and stays redistributable.
- Good, because hardware security levels, CDM updates and revocation are handled by the platform vendors.
- Good, because CAS-driven and OTT-driven features (fingerprints, OSD, blacklisting) share one path through the CAS bridge.
- Bad, because capabilities differ per platform and must be capped or reported: desktop browsers are Widevine L3 and capped by `drm.outputPolicy.maxHeightBySecurity.software`; desktop Chrome stopped issuing persistent licenses in Chrome 140, so desktop web offline is unavailable ([§S6.8](../../spec/S06-drm.md#s68-offline-licenses)); protected content on Apple plays only through AVPlayer from HLS.
- Bad, because some systems exist only where a partner provides the CDM or plugin (Marlin, ChinaDRM, CAS vendors, OpenCDM backends).
- Bad, because testing protected playback needs agreements: Widevine and FairPlay vectors run through DRM partners, and Google's hosted Widevine Cloud License Service closes on 13 Apr 2027, so nothing may depend on it (G0.14; risk table, plan Part VI.7).

### Confirmation

- DRM conformance vectors ([§S6.12](../../spec/S06-drm.md#s612-drm-conformance-vectors)): ClearKey everywhere against the project's own license server (BE-6), PlayReady against Microsoft's public test server, Widevine against a partner's or multi-DRM vendor's test service, FairPlay in a partner's or operator's lab.
- Key-system strings and DASH system IDs are confirmed against the DASH-IF registry in G0.4.
- The licence audit before 1.0 (ScanCode/ORT, G4.6) and the licence scan in pull-request CI find any bundled proprietary DRM code.
- The security level actually achieved is reported in analytics (`drm_keysystem_selected`) and `capability_report`.

## Pros and Cons of the Options

### Platform CDMs only

- Good, because it is legal, secure and maintained by the platforms.
- Bad, because DRM behaviour varies by platform and model, which compat tables and vectors must cover.

### Bundle CDMs or porting kits

- Good, because the same CDM would run everywhere.
- Bad, because the licences do not allow it for an open-source project, and the result could not be redistributed.

### Our own software decryption

- Good, because it is fully under our control.
- Bad, because studios would not license premium content to it (no hardware root of trust, keys extractable), and multi-DRM license servers do not speak it.

### Commercial multi-DRM client SDK

- Good, because vendor support is included.
- Bad, because it is proprietary, adds licence costs for integrators and locks the project to one vendor; vendors are integrated through presets and plugins instead ([§S6.4](../../spec/S06-drm.md#s64-license-exchange-normative)).

## More Information

- Plan: [§1 Context](../../spec/plan-context.md#1-context) (owner decision on "open DRM"), [§2 Non-goals](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics).
- Specification: [§S6 DRM](../../spec/S06-drm.md), in particular [§S6.1](../../spec/S06-drm.md#s61-key-systems), [§S6.9](../../spec/S06-drm.md#s69-per-system-notes) and [§S6.12](../../spec/S06-drm.md#s612-drm-conformance-vectors); [§S16.1 Threat model](../../spec/S16-security.md#s161-threat-model).
- Related: [ADR 0003](0003-engine-strategy.md), [ADR 0010](0010-licensing.md).
