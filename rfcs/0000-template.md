---
# Copy to rfcs/0000-short-title.md, open the pull request, then rename the file to the pull-request
# number (rfcs/NNNN-short-title.md) and replace every {placeholder}. Process: rfcs/README.md.
title: "RFC template"
sidebar_label: "0000 RFC template"
---

# RFC NNNN: {title}

| Field | Value |
|---|---|
| RFC | NNNN (= pull-request number) |
| Title | {title} |
| Authors | {name (GitHub handle)} |
| Status | Draft <!-- Draft · Accepted · Rejected · Withdrawn · Superseded by RFC NNNN --> |
| Created | {YYYY-MM-DD} |
| Pull request | {link} |
| Affected sections | {e.g. §S7.3, §S12.2, §S13.3} |
| Change type | {minor (additive, optional) · major (breaking)}, per §S20 |
| Proposed target spec version | {MAJOR.MINOR} |
| Supersedes / superseded by | {RFC NNNN · none} |
| Related | {issues, ADRs, other RFCs} |

## Summary

{One paragraph: what changes, for whom, and the visible effect.}

## Motivation

{The problem, with evidence: the issue, the conformance vector or field report that exposed it, the platforms affected, why the current text is insufficient. Quote the current text when it is ambiguous and show the readings that behave differently.}

## Normative changes

{The exact proposed text, so that reviewers decide on words, not intentions. Use a diff against the current specification, or give the complete replacement text of each subsection. Use MUST, SHOULD and MAY as RFC 2119 defines them.}

```diff
- {current text}
+ {proposed text}
```

## Schema changes

{Every change to `schemas/` (configuration, command envelope, overlay, marker, thumbnail map, analytics events, error catalogue, compliance profiles, compat entries, harness protocol), as a JSON diff, including `default`, `x-apply` and `x-deprecated` where relevant. Write "None" if the schemas do not change.}

## Conformance vectors

| Vector ID | Area | Checks | Fails before / passes after |
|---|---|---|---|
| {area.feature.case.001} | {overlay} | {what exactly is asserted} | {yes / new behaviour} |

{Every new or changed behaviour needs at least one vector that distinguishes it. Name the required capabilities (`requires`) and the platforms or tiers when the vector is not universal.}

## Platform impact

| Track | Impact | Work (phase or task) | Notes |
|---|---|---|---|
| WEB | {none · small · large · not feasible} | {e.g. WEB-3} | |
| TIZEN | | | |
| WEBOS | | | |
| TVWEB | | | |
| ANDROID | | | |
| ANDROIDTV | | | |
| APPLE | | | |
| LINUX | | | |
| WINDOWS | | | |
| ROKU | | | |
| HARMONY | | | |
| XPF | | | |
| BE | | | {backend services, admin console, `op-cli`} |

{Explain every "not feasible": which capability flag or fallback applies there (§S5).}

## Compatibility and migration

{Classify the change under §S20: additive in a minor version, or breaking and therefore major. Cover the specification, packages, configuration `version` (and `op-cli config migrate` when it is bumped), analytics schema (additive only; removal only in 2.0 after 12 months of dual-writing), error codes (never reused) and deprecations (warning once per session, `x-deprecated`, linter warning, changelog; removal no earlier than the next major and at least 6 months later). Say what happens when a new package meets an old configuration, backend or stream, and the reverse.}

## Security, privacy and accessibility considerations

{Effects on the threat model (§S16), signatures and keys, identifiers and consent (§S17), compliance profiles (§S18) and accessibility (§S15). Write "None" only with a reason.}

## Alternatives considered

{Other designs, including doing nothing, and why they were not chosen.}

## Unresolved questions

{Open points to settle during the discussion, and points deliberately left to later RFCs.}

## Decision record

{Filled in by the TSC member who closes the vote.}

| Field | Value |
|---|---|
| Status | {Accepted · Rejected · Withdrawn · Superseded by RFC NNNN} |
| Date | {YYYY-MM-DD} |
| Decided by | {TSC members who voted, or the project owner acting as the TSC} |
| Vote | {for / against / abstentions, or consensus} |
| Rationale | {why} |
| Confirmed target spec version | {MAJOR.MINOR} |
| Links | {FCP comment · vote · implementing pull requests} |
