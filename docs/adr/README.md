---
title: Architecture decision records
sidebar_label: Overview
sidebar_position: 0
---

# Architecture decision records

An architecture decision record (ADR) captures one significant decision about how OpenPlayer is built: the problem, the options that were considered, the decision, its consequences and how compliance with it is checked. ADRs use the [MADR 4.0](https://adr.github.io/madr/) structure; start from the [template](0000-template.md).

ADR 0001–0011 record the decisions taken with the project owner on 2026-12-18 and summarised in [§3 of the plan](../../spec/plan-context.md#3-decisions-adr-summary).

## Index

| ADR | Title | Status | Date |
|---|---|---|---|
| [0001](0001-spec-first-native-packages.md) | Spec-first, native packages | Accepted | 2026-12-18 |
| [0002](0002-four-main-implementations.md) | Four main implementations | Accepted | 2026-12-18 |
| [0003](0003-engine-strategy.md) | Engine strategy | Accepted | 2026-12-18 |
| [0004](0004-drm-via-platform-cdms.md) | DRM via platform CDMs only | Accepted | 2026-12-18 |
| [0005](0005-signed-layered-json-configuration.md) | Signed, layered JSON configuration | Accepted | 2026-12-18 |
| [0006](0006-one-overlay-protocol.md) | One overlay protocol | Accepted | 2026-12-18 |
| [0007](0007-event-sourced-analytics.md) | Event-sourced analytics | Accepted | 2026-12-18 |
| [0008](0008-reference-backend-go.md) | Reference backend in Go, admin console in TypeScript/React | Accepted | 2026-12-18 |
| [0009](0009-design-tokens.md) | Design tokens in W3C DTCG format, compiled by Style Dictionary | Accepted | 2026-12-18 |
| [0010](0010-licensing.md) | Licensing | Superseded by 0012 | 2026-12-18 |
| [0011](0011-shared-conformance-testing.md) | Shared conformance testing | Accepted | 2026-12-18 |
| [0012](0012-licence-mitnc.md) | Licence MIT + NO CLAUDE (MITNC-1.0) | Accepted | 2026-12-24 |

## ADR or RFC?

| | ADR | RFC |
|---|---|---|
| Records | an architecture decision: how the project is built | a change to the normative specification: what every package does |
| Examples | languages and toolchains, engine strategy, repository structure, backend technology, licensing, test strategy | public API, configuration keys, events, error codes, wire formats, schemas, compliance profiles, capability flags |
| Lives in | `docs/adr/NNNN-title.md` | `rfcs/NNNN-title.md` ([process](../../rfcs/README.md)) |
| Decided by | review in the pull request; the TSC when an accepted ADR is superseded | the TSC, after a 14-day final comment period |

When a decision is both (for example a new engine that adds a capability flag), write the ADR for the architecture and an RFC for the normative change, and link them to each other.

## Proposing an ADR

1. Copy [`0000-template.md`](0000-template.md) to `docs/adr/NNNN-short-title.md`. `NNNN` is the next free number, four digits; `short-title` is lowercase words joined by hyphens.
2. Fill in every section. List at least two real options with their pros and cons, and say how compliance will be checked (conformance vectors, CI jobs, review rules).
3. Set `status: proposed` and the date, and open a pull request. Add the ADR to the index above.
4. The maintainers of the affected areas review it (`.github/CODEOWNERS`). Like other everyday work, it is accepted by lazy consensus: approved by the required reviewers with no open objection from a maintainer of the area (`GOVERNANCE.md`). Before merging, set `status: accepted`, the decision date and the `decision-makers`.
5. A rejected proposal is merged with `status: rejected` when the reasoning is worth keeping; otherwise the pull request is closed.

## Changing an accepted ADR

Accepted ADRs are not rewritten. To change a decision, write a new ADR that states which ADR it supersedes and why; superseding an accepted ADR needs TSC approval (`GOVERNANCE.md`; until the TSC is formed, the project owner acts as the TSC). When it is accepted, change the old ADR's status to `superseded by ADR NNNN` and update the index. Typos, broken links and added cross-references may be fixed in place.

## Statuses

| Status | Meaning |
|---|---|
| `proposed` | under review in a pull request |
| `accepted` | in force |
| `rejected` | considered and declined; kept for the record |
| `deprecated` | no longer applies, without a replacement |
| `superseded by ADR NNNN` | replaced by a later ADR |
