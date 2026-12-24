---
status: superseded by ADR 0012
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0010: Licensing"
sidebar_label: "0010 Licensing"
---

# ADR 0010: Licensing

**Status:** Superseded by [ADR 0012](0012-licence-mitnc.md) on 2026-12-24 (the licence choice; the rules on third-party licences, contributions and codecs still apply) · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

OpenPlayer is open source and is meant to be shipped inside commercial apps on app stores and TV stores, on operator set-top boxes and in enterprise backends. Video is a patent-heavy field, and the packages depend on platform frameworks and open-source components under many licences. The specification is meant to be implemented by others too. Which licences apply to the code, the specification and the documentation, how do contributions come in, and which third-party licences are acceptable in the packages?

## Decision Drivers

- An explicit patent grant for users and contributors.
- Enterprise friendliness: operators, device makers and app publishers must be able to ship the packages inside proprietary apps.
- Compatibility with app-store and TV-store distribution, including static linking on platforms that require it.
- Low friction for contributors.
- Free reuse of the specification text, with attribution, by other implementers.
- No licence contamination of the packages (risk table, plan Part VI.7).

## Considered Options

1. **Code Apache-2.0 with DCO sign-off (no CLA); specification and documentation CC-BY-4.0; no GPL or AGPL code linked into packages; LGPL only as dynamically linked system libraries such as GStreamer.**
2. **MIT or BSD for the code.**
3. **A copyleft licence for the code** (GPL, LGPL or MPL-2.0).
4. **Apache-2.0 with a Contributor Licence Agreement** instead of the DCO.

## Decision Outcome

Chosen option: **1**, because Apache-2.0 gives an explicit patent licence and is accepted by enterprises and stores, the DCO keeps contributing simple, and CC-BY-4.0 lets anyone reuse the specification with attribution.

- **Code** is Apache-2.0. **Specification and documentation** (Markdown, including `plan.md`, `spec/` and `rfcs/`) are CC-BY-4.0. `REUSE.toml` at the repository root records the licence of every path, and the licence texts are in `LICENSE` and `LICENSES/` (G0.1).
- **Contributions** carry a DCO sign-off (`Signed-off-by`, checked by a DCO bot); there is no CLA. For AI-assisted contributions the human contributor certifies the DCO for the whole change, including licence provenance (plan Part VI.6).
- **Third-party code in packages**: permissive licences only. GPL and AGPL code is never linked into packages. LGPL is acceptable only as a dynamically linked system library, such as GStreamer on Linux.
- **Tools outside the packages** may use other licences when they are run as separate programs and never linked or redistributed with the packages (for example Mahimahi, GPL-3.0, for network emulation, [§S19.5](../../spec/S19-conformance-suite.md#s195-network-traces-and-shaping)). Code under non-commercial terms never ships (the ITU-T P.1203 reference code, [§S10.4](../../spec/S10-analytics.md#s104-metric-definitions-normative)).
- **Codecs**: packages use platform decoders only and bundle no codecs (codec-patent posture statement, G4.6).

### Consequences

- Good, because integrators can embed the packages in closed-source apps and ship them through every store.
- Good, because contributors and users get the Apache-2.0 patent grant and its defensive termination clause.
- Good, because the specification can be copied, translated and implemented elsewhere with attribution.
- Bad, because two licences live in one repository; `REUSE.toml` and the licence files must stay accurate, and code samples inside Markdown files fall under CC-BY-4.0 like the rest of the file.
- Bad, because some useful components are excluded: libVLC, mpv and Kodi are not used (GPL exposure and bundled codecs), and GPL tools are only ever run externally (plan Part VII, R3).
- Bad, because every commit needs a sign-off, which new contributors sometimes forget; the DCO bot reports it on the pull request.

### Confirmation

- Pull-request CI runs a licence scan, and `reuse lint` checks that every file has licence information (`.github/workflows/repo-hygiene.yml`).
- The DCO check runs on every pull request.
- Before 1.0, the licence audit (ScanCode/ORT) produces the NOTICE files and the codec-patent posture statement (G4.6).
- Every release ships CycloneDX SBOMs that list the licence of each component ([§S16.9](../../spec/S16-security.md#s169-supply-chain-and-vulnerability-handling)).

## Pros and Cons of the Options

### Apache-2.0 + DCO, CC-BY-4.0 for specification and docs (chosen)

- Good, because of the patent grant, broad acceptance and low contribution friction.
- Bad, because the project must police third-party licences.

### MIT or BSD

- Good, because they are short and maximally permissive.
- Bad, because they contain no explicit patent licence, which matters in video.

### A copyleft licence

- Good, because improvements would have to be shared.
- Bad, because integrators shipping proprietary apps (and static linking on some platforms) would face obligations that conflict with store distribution and operator practice; adoption would suffer. MPL-2.0's file-level copyleft is milder but still adds review work for every integrator.

### Apache-2.0 with a CLA

- Good, because the project could relicense later.
- Bad, because CLAs deter contributors and need signature tracking; the DCO gives sufficient provenance. The plan aims to move the project to a neutral foundation after 1.0 (Part VI.6).

## More Information

- Plan: [§3 Decisions](../../spec/plan-context.md#3-decisions-adr-summary); G0.1 and G4.6 in Part IV, governance in Part VI.6 and the open-source component licences in Part VII (R3) of `plan.md`.
- Specification: [§S16.9 Supply chain and vulnerability handling](../../spec/S16-security.md#s169-supply-chain-and-vulnerability-handling), [§S19.5 Network traces and shaping](../../spec/S19-conformance-suite.md#s195-network-traces-and-shaping).
- Repository: `LICENSE`, `LICENSES/`, `REUSE.toml`, `CONTRIBUTING.md`, `TRADEMARKS.md`.
- Related: [ADR 0004](0004-drm-via-platform-cdms.md).
