---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0009: Design tokens in W3C DTCG format, compiled by Style Dictionary"
sidebar_label: "0009 Design tokens"
---

# ADR 0009: Design tokens in W3C DTCG format, compiled by Style Dictionary

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

Every package ships an optional default UI, and operators need total customisation: theme tokens for colour, size, transparency, typography and motion, replaceable icons and a configurable control layout (goal 5, [§2](../../spec/plan-context.md#2-goals-non-goals-and-success-metrics)). The UIs are written in CSS and web components, Jetpack Compose and Android Views, SwiftUI and UIKit, C++, Roku SceneGraph and ArkTS. How does one theme drive all of them, so a brand colour or a high-contrast theme looks the same on every screen?

## Decision Drivers

- One theme drives every default UI; defaults identical on every platform.
- Operators override tokens at runtime from the configuration, without code (`ui.theme.tokens`, `ui.setTheme()`).
- Accessibility: a high-contrast theme, contrast ratios, motion that drops to zero under reduced motion ([§S15.8](../../spec/S15-accessibility.md#s158-default-ui-conformance-wcag-22-aa), [§S15.9](../../spec/S15-accessibility.md#s159-motion-contrast-and-text-size)).
- Typed constants in every UI language, not strings looked up at runtime.
- A source format that design tools can exchange.

## Considered Options

1. **W3C Design Tokens Community Group (DTCG) format as the single source, compiled by Style Dictionary** into CSS variables and Kotlin, Swift, C++ and BrightScript constants, with runtime overrides by flat dot paths.
2. **Hand-maintained theme files per platform** (CSS, Android XML, Swift, and so on).
3. **A proprietary or tool-specific token format** as the source.
4. **Runtime theming only**: every package parses a JSON theme at startup, with no generated constants.

## Decision Outcome

Chosen option: **1**, because one standard source compiled to every platform keeps the defaults identical, gives typed constants per language, and still allows runtime overrides from the configuration ([§S14.1](../../spec/S14-ui-and-theming.md#s141-design-tokens)):

- Source of truth: `schemas/tokens/openplayer.tokens.json` in DTCG format (`$value`, `$type`), with built-in themes `dark` (default), `light` and `high-contrast`.
- Style Dictionary (`task tokens`) generates CSS custom properties (`--op-color-primary`) for web and TV web, `OpTokens.kt` (Compose) and `values/op_tokens.xml` (Views), `OPTokens.swift`, `op_tokens.hpp`, `OpTokens.brs` for Roku, and `resources/base/element/{color,float}.json` for HarmonyOS.
- Runtime overrides (`ui.theme.tokens`, `ui.setTheme()`) use flat dot paths, optionally per layout (`"size.icon@tv": 40`).
- Icons follow the same idea: one SVG set converted per platform by `op-cli icons build` ([§S14.3](../../spec/S14-ui-and-theming.md#s143-icons)).

### Consequences

- Good, because a change to a default (for example `color.primary` or `motion.duration.normal`) reaches every platform from one edit.
- Good, because operators restyle the default UI from configuration, per layout and at runtime.
- Good, because the high-contrast theme and reduced-motion rules are defined once.
- Bad, because a build step (the Style Dictionary pipeline, G0.8) and generated files must be kept in sync with the source.
- Bad, because token names become a public contract: operators reference them in configuration, so renaming one is a breaking change under the deprecation rules of [§S20](../../spec/S20-versioning.md).
- Bad, because some targets have fewer types than the source (for example, Roku constants), so the generators must map each token type explicitly.

### Confirmation

- Every output is regenerated from the token source with `task tokens` (G0.8) and checked in pull requests with the other code-generation checks (plan Part VI.4).
- UI conformance vectors and golden screenshots ([§S19.4](../../spec/S19-conformance-suite.md#s194-golden-screenshots)) check rendered defaults per platform.
- Contrast is tested over the darkest and brightest reference frames: text 4.5:1, controls and focus ring 3:1 ([§S15.8](../../spec/S15-accessibility.md#s158-default-ui-conformance-wcag-22-aa)).

## Pros and Cons of the Options

### DTCG source compiled by Style Dictionary (chosen)

- Good, because it is a community standard with tool support and one source for every platform.
- Bad, because it adds a generator to the build.

### Hand-maintained theme files per platform

- Good, because there is no build step.
- Bad, because values drift between platforms, and every change is made five or more times.

### Proprietary or tool-specific token format

- Good, because a design tool can export it directly.
- Bad, because it ties the project to one tool's format and versioning; DTCG is the shared exchange format.

### Runtime theming only

- Good, because themes can change without a rebuild.
- Bad, because there are no typed constants, every package parses and validates the theme at startup, and defaults could differ if a platform parses differently. OpenPlayer keeps runtime overrides on top of compiled defaults.

## More Information

- Specification: [§S14.1 Design tokens](../../spec/S14-ui-and-theming.md#s141-design-tokens), [§S14.3 Icons](../../spec/S14-ui-and-theming.md#s143-icons), [§S15.8 Default UI conformance](../../spec/S15-accessibility.md#s158-default-ui-conformance-wcag-22-aa), [§S15.9 Motion, contrast and text size](../../spec/S15-accessibility.md#s159-motion-contrast-and-text-size).
- Plan: G0.8 (design-token source, Style Dictionary pipeline, default icon set) in Part IV of `plan.md`; the pipeline lives in `tools/design-tokens`.
- Related: [ADR 0001](0001-spec-first-native-packages.md), [ADR 0002](0002-four-main-implementations.md).
