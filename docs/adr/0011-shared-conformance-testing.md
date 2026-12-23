---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0011: Shared conformance testing"
sidebar_label: "0011 Shared conformance testing"
---

# ADR 0011: Shared conformance testing

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

With native packages in several languages ([ADR 0001](0001-spec-first-native-packages.md), [ADR 0002](0002-four-main-implementations.md)), parity cannot be assumed: two teams will read the same sentence differently, engines behave differently, and TV firmware changes every year. Many target devices (smart TVs, set-top boxes, Roku) cannot run a test framework next to the app, and protected video cannot be screenshotted. How do we prove that every package behaves as the specification says, on real devices?

## Decision Drivers

- Principle 1: one contract, many implementations; if two platforms behave differently for the same vector, it is a bug in one of them or in the specification ([§4](../../spec/plan-context.md#4-principles)).
- Expected behaviour must be written once, next to the specification, and traceable to its sections.
- TVs, STBs and Roku must be driven remotely in a device lab.
- Deterministic results despite randomness and time: seeded placement, virtual clocks, recorded network traces.
- Release gates: 100 % of conformance vectors on Tier-1 platforms and ≥ 95 % on Tier 2 ([§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)).

## Considered Options

1. **Shared vectors and expected outputs in `conformance/`, run by one runner through a conformance agent in every package**; TVs run the agent and are driven remotely.
2. **Independent test suites per package**, written in each language.
3. **Shared vectors compiled into native test code** for each package's own test framework.
4. **Manual QA and certification checklists** on devices.

## Decision Outcome

Chosen option: **1**, because it is the only option where the expected behaviour exists once and the same vectors run unchanged on browsers, emulators, simulators and lab devices.

- **Vectors** ([§S19.1](../../spec/S19-conformance-suite.md#s191-layout-and-vector-format)): JSON files under `conformance/vectors/<area>/` naming the spec sections they test, the spec version, the tiers and platforms, required capabilities, a seed, a virtual or real clock, a configuration, a source, a network trace, steps and expectations (events, analytics batches, screenshots, errors). Expected outputs live in `conformance/expected/`.
- **Results**: each run is `passed`, `failed`, `not-applicable` or `error`. Each platform publishes a capability matrix; a vector is `not-applicable` only when the agent lacks an optional capability, never a required one. The pass rate is `passed / (total − not-applicable)`, and a quarantined vector counts as failed for release decisions.
- **Harness** ([§S19.2](../../spec/S19-conformance-suite.md#s192-harness-protocol-conformance-agent)): every package ships a conformance agent, a minimal app that connects to the runner over WebSocket (JSON-RPC 2.0) and exposes player calls, events, captured analytics, logs and acks, screenshots, overlay rectangles, a virtual clock, key injection and network profiles. Agents run in browsers, emulators, simulators or on lab devices.
- **Supporting assets** ([§S19.3](../../spec/S19-conformance-suite.md#s193-reference-streams)–[S19.9](../../spec/S19-conformance-suite.md#s199-performance-budgets)): reference streams, golden screenshots (rectangle checks everywhere, SSIM where capture exists), network traces, device workarounds that each come with a vector that fails without them, ABR decision vectors with trace replay, external suites and performance budgets.

### Consequences

- Good, because a behaviour change is made once (spec text plus vectors) and every package is held to it; specification changes land together with their vectors.
- Good, because device workarounds and regressions are tied to vectors and reviewed, not folklore.
- Good, because conformance results are comparable across platforms and support tiers.
- Bad, because the runner and one agent per package must be built and maintained (runner skeleton in G0.9; an agent in every track's P1).
- Bad, because a device lab is needed: procurement, racks, IR blasters, network-controlled power and the `op-netem` router (G0.11, plan Part VI.3).
- Bad, because protected video renders black in screenshots by design, so DRM and overlay checks on protected content rely on rectangles, events and analytics instead.
- Bad, because flaky vectors must be managed: quarantined within 24 hours with an issue, fixed within two weeks (plan Part VI.3).

### Confirmation

- Pull-request CI runs the vectors on browsers, Android emulators, iOS and tvOS simulators and headless Linux GStreamer; Tier-1 devices run nightly and Tier-2 devices weekly (plan Part VI.3–VI.4).
- Phase exits are defined in vectors: G0 ends with the runner executing vectors against a stub agent; G1 needs at least 300 vectors with WEB passing all of them; GA needs every Tier-1 phase done with all vectors passing.
- Each phase's acceptance criteria are the vectors of its areas passing on every device in the track's support matrix (plan Part V.0).

## Pros and Cons of the Options

### Shared vectors with a runner and per-package agents (chosen)

- Good, because expected behaviour is written once and runs everywhere, including TVs.
- Bad, because it needs an agent per package and a lab.

### Independent test suites per package

- Good, because each team uses familiar tools.
- Bad, because nothing proves that the suites test the same behaviour; parity would be hoped for, not shown.

### Shared vectors compiled into native test code

- Good, because tests run inside each ecosystem's test runner.
- Bad, because TVs, STBs and Roku cannot run those frameworks in place, and every generator is one more thing per language that can interpret a vector differently.

### Manual QA and certification checklists

- Good, because they find usability problems automation misses (the plan keeps exploratory, accessibility and audit sessions).
- Bad, because they cannot cover thousands of cases per release on dozens of devices.

## More Information

- Specification: [§S19 Conformance suite](../../spec/S19-conformance-suite.md), [§S20 Versioning](../../spec/S20-versioning.md) (vectors are tagged with the spec version that introduced them).
- Plan: [§2 Success metrics](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics), [§4 Principles](../../spec/plan-context.md#4-principles); G0.9, G0.11 and the phase exits in Part IV; QA, device lab and CI in Part VI.3–VI.4 of `plan.md`.
- Related: [ADR 0001](0001-spec-first-native-packages.md), [ADR 0003](0003-engine-strategy.md), [RFC process](../../rfcs/README.md) (spec changes land with their vectors).
