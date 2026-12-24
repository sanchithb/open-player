---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0001: Spec-first, native packages"
sidebar_label: "0001 Spec-first, native packages"
---

# ADR 0001: Spec-first, native packages

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

OpenPlayer must put the same player features (multi-DRM, operator OSD and fingerprinting, analytics to any URL, ads, a branded UI) on browsers, Android phones and TVs, Samsung Tizen, LG webOS, Apple devices, Linux and RDK set-top boxes, Windows and Xbox, Roku, HarmonyOS and cross-platform frameworks ([Plan context §1](../../spec/plan-context.md#1-context)). The first goal is "same everywhere": one configuration schema, one API shape, one event and analytics schema and one overlay protocol on every platform, proven by a shared conformance suite ([§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)).

How do we get identical behaviour on platforms whose languages, media engines and store rules have nothing in common?

## Decision Drivers

- The project owner's choice (2026-12-18): every integrator gets a package in the language of their own stack.
- Idiomatic APIs per ecosystem (`suspend` functions in Kotlin, `async throws` in Swift, Promises in TypeScript, a C ABI for C++ hosts).
- No cross-language bridge on hot paths (decoding, decryption, rendering, overlay animation).
- Reach: Roku accepts only BrightScript; HarmonyOS UI is ArkTS; 2017 TVs run Chromium 38; the web bundle budget is ≤ 120 KB gzip without an engine ([§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)).
- "Native where it counts": decoding, decryption, rendering and accessibility use platform facilities (principle 2, [§4](../../spec/plan-context.md#4-principles)).
- Parity must be provable, not assumed (principle 1: if two platforms differ on the same vector, one of them or the spec has a bug).

## Considered Options

1. **Spec-first, native packages**: a normative specification (Part III) plus JSON Schemas define behaviour; each platform gets an idiomatic implementation; one conformance suite checks them all.
2. **One C++ core with language bindings**: a single engine-agnostic core compiled for every platform and wrapped through JNI, Swift/C++ interop, WebAssembly and N-API.
3. **Wrap a commercial player SDK per platform** behind an OpenPlayer facade.
4. **One TypeScript implementation everywhere**, embedded in web views or a JavaScript runtime on native platforms.

## Decision Outcome

Chosen option: **"Spec-first, native packages"**, because it is the only option that reaches every platform (including Roku and HarmonyOS) with idiomatic APIs and no bridge on hot paths, while the shared specification, the schemas and the conformance suite keep the implementations identical in behaviour. Every package MUST implement Part III; the platform tracks of the plan say how each platform realises it. Field names are identical everywhere because TypeScript, Kotlin, Swift and C++ types are generated from the JSON Schemas in `schemas/` ([Specification: Scope](../../spec/index.md#scope)).

### Consequences

- Good, because each integrator uses a native package with the platform's own conventions ([§S2.3](../../spec/S02-public-api.md#s23-language-mapping) maps async calls, events, errors, complex types and threading per language).
- Good, because each package runs on the platform's strongest media engine and DRM ([ADR 0003](0003-engine-strategy.md), [ADR 0004](0004-drm-via-platform-cdms.md)).
- Good, because the specification is the single place where behaviour is decided, and it is public (under the project licence, [ADR 0012](0012-licence-mitnc.md)).
- Bad, because several implementations must be built and maintained; [ADR 0002](0002-four-main-implementations.md) limits them to four main languages plus BrightScript and ArkTS, and the plan sizes the team at about 30 people.
- Bad, because behaviour can drift between implementations; drift is caught by the conformance suite ([ADR 0011](0011-shared-conformance-testing.md)) and every ambiguity becomes a spec change with a vector.
- Bad, because the specification must be precise enough that two teams cannot read it differently; this is why spec changes go through an [RFC](../../rfcs/README.md) after spec 1.0-beta.

### Confirmation

- Conformance vectors ([§S19](../../spec/S19-conformance-suite.md)) run against every package; the v1.0 target is 100 % passing on Tier-1 platforms and ≥ 95 % on Tier 2.
- Generated types are checked by schema round-trip tests in all four languages (G0.7).
- Each conformance agent reports its `specVersion` (`agent.hello`, [§S19.2](../../spec/S19-conformance-suite.md#s192-harness-protocol-conformance-agent)); packages implement spec MAJOR.MINOR as defined in [§S20](../../spec/S20-versioning.md).

## Pros and Cons of the Options

### Spec-first, native packages

- Good, because APIs are idiomatic and there is no foreign-function bridge.
- Good, because every platform, including BrightScript-only Roku, can be covered.
- Bad, because the same feature is written several times (mitigated by sharing within a language, [ADR 0002](0002-four-main-implementations.md)).

### One C++ core with language bindings

- Good, because the logic is written once.
- Bad, because Roku cannot run native code at all, and a WebAssembly core would not fit the web bundle budget or 2017 TV runtimes.
- Bad, because JNI, WebAssembly and N-API boundaries sit on hot paths and complicate debugging; the bindings still have to be written per language.

### Wrap a commercial player SDK

- Good, because playback works on day one on the SDK's platforms.
- Bad, because commercial SDKs are proprietary, which conflicts with a project whose source is public, and each has its own API and configuration.
- Bad, because none offers the operator features the project exists for (CAS-grade fingerprinting and OSD, compliance evidence) across browsers, TVs, STBs and mobile ([Plan context §1](../../spec/plan-context.md#1-context)).

### One TypeScript implementation everywhere

- Good, because one codebase and one language.
- Bad, because native platforms would run the player in a web view or JavaScript runtime, away from their native engines, DRM paths and accessibility services; Roku cannot host it.

## More Information

- Plan: [§1 Context](../../spec/plan-context.md#1-context), [§2 Goals](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics), [§3 Decisions](../../spec/plan-context.md#3-decisions-adr-summary), [§4 Principles](../../spec/plan-context.md#4-principles), [§6 Package family](../../spec/plan-context.md#6-package-family-tiers-and-engine-strategy).
- Specification: [overview](../../spec/index.md), [§S2.3 Language mapping](../../spec/S02-public-api.md#s23-language-mapping), [§S19 Conformance suite](../../spec/S19-conformance-suite.md), [§S20 Versioning](../../spec/S20-versioning.md).
- Related: [ADR 0002](0002-four-main-implementations.md), [ADR 0003](0003-engine-strategy.md), [ADR 0011](0011-shared-conformance-testing.md).
