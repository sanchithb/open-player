---
title: RFC process
sidebar_label: RFC process
sidebar_position: 0
---

# RFC process

An RFC (request for comments) proposes a change to the normative OpenPlayer [specification](../spec/index.md). This page says when an RFC is required, how it moves from draft to decision, how it is numbered, who does what, how decisions are recorded and how the specification version changes. It implements Part VI.6 of `plan.md` (an RFC for every spec change, a 14-day comment period, a recorded decision of the Technical Steering Committee, spec changes landing together with their conformance vectors) and the decision rules of `GOVERNANCE.md`.

## When an RFC is required

An RFC is required for every **normative** change: any change to what an implementation must, should or may do. In particular:

- any change to the normative text of the specification;
- a new or changed public API: methods, sub-APIs, player events or the language mapping ([§S2](../spec/S02-public-api.md));
- a new or changed configuration key, default value or apply class ([§S4](../spec/S04-configuration.md));
- a new or changed analytics event, event class or metric definition ([§S10](../spec/S10-analytics.md));
- a new or changed error code, severity or end-user message ([§S13](../spec/S13-errors.md));
- a new or changed wire format: signed configuration, overlay commands and their in-band carriage, command envelopes and acknowledgements, analytics batches, the conformance harness protocol ([§S4.3](../spec/S04-configuration.md#s43-remote-config-and-signatures), [§S7.3](../spec/S07-overlays.md#s73-overlay-command--wire-format), [§S7.5](../spec/S07-overlays.md#s75-delivery-channels), [§S12](../spec/S12-command-channel.md), [§S10.2](../spec/S10-analytics.md#s102-batch-format-json-sink), [§S19.2](../spec/S19-conformance-suite.md#s192-harness-protocol-conformance-agent));
- a new or changed JSON Schema in `schemas/`;
- a new or changed compliance profile, preset, lock or guard ([§S18](../spec/S18-compliance-profiles.md));
- a new or changed capability flag or its fallback ([§S5](../spec/S05-engine-adapter-contract.md));
- deprecating or removing any of the above ([§S20](../spec/S20-versioning.md)).

An RFC is **not** required for:

- a bug fix that makes an implementation match the specification, together with the conformance vector that catches the bug;
- an editorial change that leaves every requirement as it is: spelling, formatting, broken links, wording that keeps the meaning;
- conformance vectors and device workarounds (compat entries, [§S19.6](../spec/S19-conformance-suite.md#s196-compatibility-tables-device-workarounds)) that test existing text without changing it;
- an architecture decision that does not change the specification: write an [ADR](../docs/adr/README.md) instead.

When you are not sure whether something is normative, open an issue with the "Specification problem" form first, quoting the text and the readings that would behave differently.

## Where the normative text lives

| | Until spec 1.0-beta (phase G1.5) | From spec 1.0-beta on |
|---|---|---|
| Normative source | Part III of `plan.md`; `spec/` is generated from it by `node tools/spec-tools/extract-spec.mjs` (`task docs:spec:extract`) | `spec/`; the generator is retired |
| An accepted RFC changes | Part III of `plan.md`, and `spec/` is regenerated in the same pull request | `spec/` directly |

The clarifications made during phase G0, before this process ran, are logged in [Appendix C](../spec/appendix-c-g0-clarifications.md) of the specification.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Draft: pull request opened
  Draft --> Discussion: ready for review
  Discussion --> FinalCommentPeriod: TSC proposes a disposition
  FinalCommentPeriod --> Discussion: substantial new argument
  FinalCommentPeriod --> Accepted: TSC decision
  FinalCommentPeriod --> Rejected: TSC decision
  Draft --> Withdrawn: author
  Discussion --> Withdrawn: author
  Accepted --> Superseded: a later RFC replaces it
```

1. **Draft.** Copy [`0000-template.md`](0000-template.md) to `rfcs/0000-short-title.md`, fill it in and open a draft pull request labelled `rfc`. Then rename the file to its number (see [Numbering](#numbering)). Status: `Draft`.
2. **Discussion.** Mark the pull request ready for review. The discussion happens in the pull request; the author keeps the RFC file up to date with the outcome, so the file, not the comment thread, is the proposal. The roles below review it.
3. **Final comment period (FCP).** When the discussion has converged, a TSC member proposes a disposition, accept or reject, in a pull-request comment and adds the label `final-comment-period`. The FCP lasts **14 calendar days**. If a substantial new argument appears, the TSC returns the RFC to discussion and a later FCP starts again from day one.
4. **Decision.** After the FCP the TSC decides as `GOVERNANCE.md` describes (a vote in the pull request, labelled `tsc-vote`, open for at least seven days, which can run during the FCP). The TSC member who closes the vote fills in the [decision record](#how-decisions-are-recorded).
   - **Accepted:** status `Accepted`; the pull request is merged.
   - **Rejected:** status `Rejected`; the pull request is merged so that the reasoning stays on record.
   - **Withdrawn:** the author may withdraw the RFC at any time before the decision; the pull request is closed.
   - **Superseded:** when a later accepted RFC replaces an accepted one, the older RFC's status becomes `Superseded by RFC NNNN`.
5. **Implementation.** The normative change (specification text, schemas and the conformance vectors that check it) lands in the RFC's pull request or in a linked pull request that names the RFC. It never merges before the RFC is accepted, and specification text never lands without its vectors. Platform implementations follow in the tracks and phases named in the RFC's platform-impact table, each passing the new vectors.

Until the TSC is formed (target: before spec 1.0-beta), the project owner holds its powers and records every decision in the same way (`GOVERNANCE.md`).

## Numbering

The RFC number is the number of the pull request that proposes it, written with at least four digits (`0042`, `1234`, `12345`). The file name is `rfcs/NNNN-short-title.md`, where `short-title` is lowercase words joined by hyphens. Open the pull request with the file named `rfcs/0000-short-title.md`, then rename it to the pull-request number and fill in the header. Numbers never change and are never reused; gaps between RFC numbers are normal.

## Roles

| Role | Who | Duties |
|---|---|---|
| Author | anyone (`GOVERNANCE.md`: contributors propose changes and RFCs) | writes the RFC, answers the review, keeps the file current, may withdraw it |
| Spec editor | the spec editor (plan Part VI.2) | checks that the proposed text is exact, complete and consistent with the rest of the specification; checks the version impact; applies or reviews the accepted text |
| Conformance lead | the conformance lead (plan Part VI.2) | checks that the proposed vectors exist, are deterministic and distinguish the old behaviour from the new |
| Area maintainers | the owners of affected areas in `.github/CODEOWNERS` | confirm the platform-impact row of their track, or explain why it cannot be implemented there |
| TSC | 5–7 maintainers (the project owner until the TSC is formed) | starts the FCP, decides, records the decision |

## How decisions are recorded

Every RFC ends with a **Decision record** section, filled in by the TSC member who closes the vote: the status, the date, who decided, the vote (for, against, abstentions) or consensus, the rationale, the confirmed target spec version and links to the FCP comment, the vote and the implementing pull requests. The same decision is posted as a comment on the RFC's pull request, and TSC votes are also recorded in `docs/project/decisions.md` (`GOVERNANCE.md`).

## Versions

Every RFC states its compatibility impact under the rules of [§S20](../spec/S20-versioning.md); the decision record confirms the target version.

- **Specification:** `specVersion` is MAJOR.MINOR. A minor version adds optional fields, events, error codes, capabilities or vectors; only a major version may break compatibility. Vectors are tagged with the spec version that introduced them.
- **Packages:** all first-party packages share the specification's MAJOR.MINOR (release `x.y` on every platform implements spec `x.y`); a minor release ships every 6 weeks.
- **Configuration schema:** an integer `version`. Additive changes keep it; a breaking change bumps it and ships `op-cli config migrate`, and packages accept versions N and N−1 for at least 12 months.
- **Analytics schema:** `openplayer.analytics/1.x` is additive only; fields are never renamed; removal happens only in 2.0, after 12 months of dual-writing.
- **Error codes** are never reused; retired codes stay reserved.
- **Deprecation:** announced in a minor release (a warning logged once per session, `x-deprecated` in the schemas, a linter warning and a changelog entry); removal no earlier than the next major and at least 6 months later.

## Writing an RFC

Use [`0000-template.md`](0000-template.md) and keep every section. Where a section does not apply, write "None" and say why. The **Normative changes** section holds the exact proposed text, as a diff against the current specification or as complete replacement text, so that reviewers decide on words, not intentions. Every new behaviour needs at least one conformance vector that fails before the change and passes after it.

## Index

No RFC has been filed yet. Each RFC is listed here when its pull request is opened:

| RFC | Title | Status | Target spec version |
|---|---|---|---|
| — | — | — | — |
