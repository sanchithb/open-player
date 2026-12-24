---
status: accepted
date: 2026-12-24
decision-makers: Project owner
title: "ADR 0012: Licence MIT + NO CLAUDE (MITNC-1.0)"
sidebar_label: "0012 Licence MITNC-1.0"
---

# ADR 0012: Licence MIT + NO CLAUDE (MITNC-1.0)

**Status:** Accepted · **Date:** 2026-12-24 · **Decision-makers:** project owner · Supersedes the licence choice of [ADR 0010](0010-licensing.md)

## Context and Problem Statement

[ADR 0010](0010-licensing.md) licensed the code under Apache-2.0 and the specification and documentation under CC-BY-4.0. On 2026-12-24 the project owner chose the MIT + NO CLAUDE License, version 1.0 (MITNC-1.0), published at [github.com/the-shop/mitnc](https://github.com/the-shop/mitnc) as `versions/MITNC-1.0/LICENSE`: the MIT permissions, granted to everyone except Anthropic, PBC, its affiliates, their staff acting for them, and their products and automated systems (Section 2 of the licence). Which material does it cover, what keeps another licence, and what changes for contributors and users?

## Decision Drivers

- The owner's choice of licence (2026-12-24), including the copyright holder "OpenPlayer contributors".
- Third-party material keeps its licence and notices (Material Symbols icons, the Gradle wrapper).
- One licence for all of OpenPlayer's own work, so that `REUSE.toml` stays simple.
- Published packages must carry the licence text with them.

## Considered Options

1. **MITNC-1.0 for all of OpenPlayer's own work**: code, build files, schemas, generated code, the specification (`plan.md`, `spec/`), documentation, RFCs, ADRs and the original icons.
2. **MITNC-1.1 ("MIT + No Capture")**, the template's current version, which excludes developers by conduct instead of naming a company.
3. **Keep ADR 0010** (Apache-2.0 for code, CC-BY-4.0 for documentation).

## Decision Outcome

Chosen option: **1**, the owner's choice.

- `LICENSE` holds the MITNC-1.0 text with the copyright line `Copyright (c) 2026 OpenPlayer contributors`; `LICENSES/LicenseRef-MITNC-1.0.txt` holds the same text for REUSE. The SPDX identifier is `LicenseRef-MITNC-1.0`.
- **Third-party files keep their licences**, recorded in `REUSE.toml` and `NOTICE`: the Material Symbols icons in `schemas/icons/default/` (Apache-2.0, Google LLC) and the Gradle wrapper (Apache-2.0). Synthetic test media that `tools/test-streams` generates (they are not stored in the repository) stay CC0-1.0.
- **Package metadata**: every `package.json` declares `"license": "LicenseRef-MITNC-1.0"`, and every published package carries a copy of `LICENSE`, because npm ships only what is in the package folder. `task licence:check` keeps the copies identical to the root `LICENSE`.
- **Contributions** still come in with a DCO sign-off and no CLA; a contribution is licensed under the licence `REUSE.toml` records for its path (`CONTRIBUTING.md` §4).
- **Unchanged from ADR 0010**: no GPL or AGPL code is linked into packages; LGPL only as a dynamically linked system library; tools under other licences run only as separate programs; packages bundle no codecs; the licence policy for dependencies (`docs/legal/licence-policy.md`) stays.
- The project describes itself as **source-available**, not open source.

### Consequences

- Good, because the owner's work is available under MIT terms to everyone the licence admits, with one licence for code and documentation.
- Bad, because MITNC-1.0 is not an OSI-approved open-source licence: distributions, foundations and companies that accept only OSI licences may not use or host OpenPlayer.
- Bad, because MIT-style terms carry no explicit patent licence, which was a driver of ADR 0010.
- Bad, because whether the project can act as an "open-source software steward" under the EU Cyber Resilience Act needs counsel's review (G4.6; plan §S16.9 and the `eu-cra` profile).
- Neutral: licensees may use the work with tools and services of their own choosing for their own purposes; such use grants Anthropic, PBC no rights (Section 2(c) of the licence).

### Confirmation

- `task licence:check` (part of `task check`) verifies `LICENSE`, `LICENSES/LicenseRef-MITNC-1.0.txt`, the copies in published packages and every `package.json` licence field.
- `reuse lint` (`.github/workflows/repo-hygiene.yml`) checks that every path has licence information.
- The licence audit before 1.0 (G4.6) reviews the licence with counsel.

## More Information

- Licence text: [LICENSE](https://github.com/the-shop/mitnc/blob/main/versions/MITNC-1.0/LICENSE) in the-shop/mitnc.
- Plan: [§3 Decisions](../../spec/plan-context.md#3-decisions-adr-summary) and Appendix C row C29.
