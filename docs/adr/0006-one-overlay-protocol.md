---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0006: One overlay protocol"
sidebar_label: "0006 One overlay protocol"
---

# ADR 0006: One overlay protocol

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

Operators draw many things over video: OSD message boxes, scrolling tickers and marquees, subscriber fingerprints (overt and covert), sprite animations, images and logos, QR codes, age-rating cards, countdowns and emergency alerts. In conditional-access systems (CAS) fingerprints and messages arrive two ways: ECMs travel with a service, so everyone watching that channel sees them; EMMs are addressed to a card or STB, a group or everyone, independent of what is watched ([§S7.2](../../spec/S07-overlays.md#s72-ecm-class-and-emm-class--how-cas-semantics-map-to-openplayer)). Regulators such as TRAI (India, Schedule III) require fingerprints on every screen, on the top-most layer, at random positions, changeable from the head end, never removable, with logs kept for audits ([§S18.1](../../spec/S18-compliance-profiles.md#s181-india--trai-schedule-iii-in-trai-sch3)). OTT apps have no CAS, and STBs often have one. How do all these overlays reach the screen, and how is their display proven?

## Decision Drivers

- Mirror CAS semantics in OTT and IPTV, so operators keep the model they know.
- Auditability for regulators: every display must leave a verifiable record.
- One renderer, one validation path and one proof path, whatever the source (stream, command, license response, API, local schedule, CAS).
- Security: forged OSD text, phishing messages or replayed commands must be rejected ([§S16.1](../../spec/S16-security.md#s161-threat-model)).
- Deterministic tests: the same seed must place overlays identically on every platform.

## Considered Options

1. **One overlay command format for every overlay kind**, delivered in-band (ECM-class) or out-of-band (EMM-class), JWS-signed, with proof-of-display records.
2. **Separate mechanisms per feature** (an OSD API, a fingerprint API, a ticker API, an emergency API), each with its own transport.
3. **CAS and watermarking vendor SDKs only**, on the platforms that have them.
4. **Server-side burn-in only**: overlays drawn into the video at the encoder or packager.

## Decision Outcome

Chosen option: **1**, because one format, one scheduler and one renderer make every overlay behave and prove itself the same way on every platform and from every source.

- **Kinds** ([§S7.1](../../spec/S07-overlays.md#s71-overlay-kinds)): `fingerprint`, `osd`, `ticker`, `marquee`, `forced-message`, `mail`, `emergency`, `sprite`, `image`, `qr`, `rating-card`, `countdown`.
- **Wire format** ([§S7.3](../../spec/S07-overlays.md#s73-overlay-command--wire-format)): camelCase JSON; signatures are JWS over the JSON Canonicalization Scheme (RFC 8785) form of the command without `sig`.
- **Delivery** ([§S7.5](../../spec/S07-overlays.md#s75-delivery-channels)): ECM-class (`scope: "content"`) in-band through DASH events, HLS `EXT-X-DATERANGE`, ID3, MPEG-TS private sections and SCTE-35; EMM-class (`scope: "global"`) through the command channel ([§S12](../../spec/S12-command-channel.md)); also license-response piggyback, the API, a local schedule and the CAS bridge, which converts vendor callbacks into the same commands.
- **Placement and display**: one scheduler and layer order with the fingerprint always on top ([§S7.6](../../spec/S07-overlays.md#s76-overlay-host-scopes-and-z-order), [§S7.7](../../spec/S07-overlays.md#s77-scheduler)); a seeded layout algorithm ([§S7.8](../../spec/S07-overlays.md#s78-layout-algorithm-normative)); tamper detection ([§S7.12](../../spec/S07-overlays.md#s712-tamper-detection)); one proof-of-display record per instance, sent to the compliance sink ([§S7.13](../../spec/S07-overlays.md#s713-proof-of-display-record)).

### Consequences

- Good, because CAS-driven and OTT-driven fingerprints share rendering, proof logging and compliance checks ([§S6.10](../../spec/S06-drm.md#s610-cas-bridge-operator-stbs)).
- Good, because one admin console and one command service (BE-2, BE-8) can drive every platform.
- Good, because seeded placement makes expected rectangles identical on every platform, so overlay vectors are portable.
- Bad, because every package must implement JCS, JWS verification, the command ledger and the full layout and motion rules.
- Bad, because some surfaces cannot draw app overlays (iPhone native fullscreen, system picture-in-picture, AirPlay and Cast receivers); the specification therefore defines `overlays.unrenderableSurface` ([§S7.15](../../spec/S07-overlays.md#s715-surfaces-where-overlays-cannot-be-drawn)).
- Bad, because client-side marks are deterrents, not studio-grade traceability; forensic A/B watermarking is a separate, server-side mechanism ([§S6.11](../../spec/S06-drm.md#s611-forensic-watermarking-hooks)).
- Bad, because identifiers must be registered: the MPEG-TS `format_identifier` `OPOV` (G0.5) and the DASH scheme URIs (G0.6).

### Confirmation

- Overlay, command and compliance conformance vectors check validation, scheduling, seeded rectangles, tamper reactions and proof records ([§S19.1](../../spec/S19-conformance-suite.md#s191-layout-and-vector-format)).
- The TRAI Schedule III checklist must pass at 100 % on operator STB builds (v1.0 success metric, [§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)).
- Commands and overlays are verified in a fixed order (schema, signature and key authorisation, time window, per-issuer ledger, target, allowed type) ([§S12.2](../../spec/S12-command-channel.md#s122-envelope-and-verification)); `player.*`, `device.*` and `config.*` commands always require a valid signature.
- The compliance service (BE-4) checks proof coverage per device and channel against the active profile.

## Pros and Cons of the Options

### One overlay protocol (chosen)

- Good, because behaviour, security and evidence are uniform across kinds, sources and platforms.
- Bad, because the format is large and its full implementation is a substantial part of every package (phase P3 of each track).

### Separate mechanisms per feature

- Good, because each API is small.
- Bad, because priorities, z-order, signing, persistence and proofs would be specified and tested once per mechanism, and interactions (a ticker covering a fingerprint) would be undefined.

### CAS and watermarking vendor SDKs only

- Good, because vendors carry the integration work.
- Bad, because OTT apps and devices without a CAS would have no fingerprinting or OSD, and each vendor behaves differently; vendors still plug in through the CAS bridge and watermark plugins.

### Server-side burn-in only

- Good, because nothing on the client can remove it.
- Bad, because per-subscriber or per-device marks would need per-session encodes, and messages could not be targeted, acknowledged or shown over menus and the EPG.

## More Information

- Specification: [§S7 Overlays](../../spec/S07-overlays.md), [§S12 Command channel](../../spec/S12-command-channel.md), [§S16.2 Signing keys](../../spec/S16-security.md#s162-signing-keys), [§S18.1 TRAI Schedule III](../../spec/S18-compliance-profiles.md#s181-india--trai-schedule-iii-in-trai-sch3).
- Plan: [§8 Runtime flows](../../spec/plan-context.md#8-runtime-flows) (F3 in-band overlay, F4 out-of-band command); BE-2, BE-4 and BE-8 in Part IV of `plan.md`.
- Related: [ADR 0005](0005-signed-layered-json-configuration.md), [ADR 0007](0007-event-sourced-analytics.md).
