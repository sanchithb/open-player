---
# MADR 4.0 metadata. Copy this file to docs/adr/NNNN-short-title.md (next free number) and
# replace every {placeholder}. "consulted" and "informed" are optional.
status: proposed
date: YYYY-MM-DD
decision-makers: "{everyone who takes the decision}"
consulted: "{everyone whose opinion is sought (two-way communication)}"
informed: "{everyone kept up to date (one-way communication)}"
# Site metadata: the page title and the sidebar label.
title: "ADR template"
sidebar_label: "0000 ADR template"
---

# ADR NNNN: {short title, representative of the problem and the chosen solution}

**Status:** {Proposed | Accepted | Rejected | Deprecated | Superseded by ADR NNNN} · **Date:** {YYYY-MM-DD} · **Decision-makers:** {names or roles}

<!-- How to use this template: docs/adr/README.md. Keep the section order; delete the HTML comments. -->

## Context and Problem Statement

{Describe the context and the problem in two or three sentences, ending with the question the decision answers. Link the plan and specification sections involved, for example [§S5 Engine adapter contract](../../spec/S05-engine-adapter-contract.md) or the [plan context](../../spec/plan-context.md).}

## Decision Drivers

- {driver 1: a force, concern or requirement, e.g. a goal or principle of the plan}
- {driver 2}
- … <!-- numbers matter: budgets, platform limits, licences, team size -->

## Considered Options

1. {title of option 1}
2. {title of option 2}
3. {title of option 3}
<!-- At least two real alternatives, including "do nothing" when it is one. -->

## Decision Outcome

Chosen option: "{title of option}", because {justification: which drivers it meets best, which knock-out criteria the others fail}.

### Consequences

- Good, because {positive consequence, e.g. improves one or more desired qualities}
- Bad, because {negative consequence, e.g. compromises a quality, adds work or a dependency}
- …

### Confirmation

{How compliance with the decision is checked: conformance vectors and their areas (§S19), CI jobs, lint rules, review rules (CODEOWNERS), audits or measurements. Name the phase that builds the check if it does not exist yet.}

## Pros and Cons of the Options

### {title of option 1}

{example | description | pointer to more information}

- Good, because {argument a}
- Neutral, because {argument b}
- Bad, because {argument c}
- …

### {title of option 2}

- Good, because {argument a}
- Bad, because {argument b}

## More Information

{Links to the plan and specification sections, related ADRs and RFCs, issues and pull requests; when the decision should be revisited, and who agreed to it.}
