---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0002: Four main implementations"
sidebar_label: "0002 Four main implementations"
---

# ADR 0002: Four main implementations

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

[ADR 0001](0001-spec-first-native-packages.md) gives every platform a native package that implements one specification. The plan has twelve platform tracks (WEB, TIZEN, WEBOS, TVWEB, ANDROID, ANDROIDTV, APPLE, LINUX, WINDOWS, ROKU, HARMONY, XPF) plus the backend. Writing a separate implementation per track would multiply the work and the room for drift. How many implementations do we write, in which languages, and which platforms share each one?

## Decision Drivers

- Cover every platform with the fewest codebases.
- Each package must be idiomatic for its ecosystem and use that ecosystem's build tools ([§9](../../spec/plan-context.md#9-repository-layout-and-toolchains)).
- Hard platform constraints: Roku channels are written in BrightScript/SceneGraph; the HarmonyOS UI layer is ArkTS; web TVs run JavaScript, down to Chromium 38 on 2017–2018 models.
- Media engines and DRM are reached through each platform's native API (Media3, AVFoundation, GStreamer, WinRT), so the engine adapters live in those languages anyway.
- Team size: about 30 people for twelve tracks (plan Part VI.2); scope versus team size is a top risk (Part VI.7).

## Considered Options

1. **Four main implementations sharing everything within their language** (TypeScript, Kotlin, Swift, C++20 with a C ABI), plus BrightScript for Roku and ArkTS for the HarmonyOS UI layer.
2. **One implementation per platform track.**
3. **Two main implementations**: TypeScript for web and web TVs, and one C++ core for every native platform (JNI on Android, Swift/C++ interop on Apple).
4. **Kotlin Multiplatform** for Android and Apple, TypeScript for the web, C++ for the remaining native platforms.

## Decision Outcome

Chosen option: **"Four main implementations"**, because it covers every platform with the fewest codebases while every package stays idiomatic:

| Implementation | Platforms |
|---|---|
| TypeScript | web, Tizen, webOS, other web TVs, Chromecast, consoles' web runtimes, Electron, Vega OS via React Native |
| Kotlin | Android phones and tablets, Android TV, Google TV, Fire OS, Automotive, operator STBs |
| Swift | iOS, iPadOS, tvOS, macOS, visionOS |
| C++20 with a stable C ABI (`openplayer.h`) | Linux desktop, RDK and Linux STBs, Windows and Xbox, Tizen/webOS native, HarmonyOS via NAPI, Unity, Unreal, Qt |
| BrightScript (BrighterScript source) | Roku |
| ArkTS | HarmonyOS UI layer (optionally calling `libopenplayer` through NAPI) |

Windows ships `OpenPlayer.Windows`, a C#/CsWinRT projection over `libopenplayer`. Framework bindings (XPF: React, Vue, Angular, Svelte, React Native, Flutter, KMP, .NET MAUI, Capacitor, Electron, Unity, Unreal, Lightning, Qt) delegate to the native packages instead of re-implementing the player ([§6.1](../../spec/plan-context.md#61-packages)).

### Consequences

- Good, because logic is shared within a language: `@openplayer/core` holds the platform-neutral spec logic for every TypeScript target, and TIZEN, WEBOS and TVWEB extend WEB; the Kotlin core serves phones, TVs and operator STBs; `libopenplayer` serves Linux, Windows, HarmonyOS native and the game engines.
- Good, because each package is built and published with its ecosystem's own tools (npm, Maven Central, SwiftPM, NuGet, Conan/vcpkg/Yocto, ohpm, GitHub release zip).
- Good, because the language mapping is fixed once in [§S2.3](../../spec/S02-public-api.md#s23-language-mapping) and validated early: ANDROID P1 and APPLE P1 run in parallel with the web reference in G1.2.
- Bad, because BrightScript and ArkTS are extra implementations with little reuse.
- Bad, because the C ABI carries configuration and other complex types as UTF-8 JSON strings and events as JSON payloads ([§S2.3](../../spec/S02-public-api.md#s23-language-mapping)): ABI-stable, but hosts parse JSON.
- Bad, because the repository needs several toolchains (Node and pnpm, Gradle, Xcode, CMake, BrighterScript, DevEco/hvigor, plus Go for the backend, [ADR 0008](0008-reference-backend-go.md)).

### Confirmation

- Every package ships a conformance agent and runs the same vectors ([§S19.2](../../spec/S19-conformance-suite.md#s192-harness-protocol-conformance-agent), [ADR 0011](0011-shared-conformance-testing.md)).
- Generated types for TypeScript, Kotlin, Swift and C++ come from the same JSON Schemas, with round-trip tests in every language (G0.7).
- New platforms are added to one of the existing implementations unless a new ADR records why that is impossible.

## Pros and Cons of the Options

### Four main implementations

- Good, because six codebases cover twelve tracks.
- Good, because each one matches the language of its platform's media and DRM APIs.
- Bad, because Roku and HarmonyOS still need their own code.

### One implementation per platform track

- Good, because each package can be tuned freely to its platform.
- Bad, because Tizen, webOS and other web TVs would duplicate the web logic, and Android TV would duplicate Android; more code to test and more drift.

### Two main implementations (TypeScript + C++ core)

- Good, because less player logic is written twice.
- Bad, because Media3 is a JVM library and AVFoundation a Swift/Objective-C framework: the engine adapters, UI and platform services must be written in Kotlin and Swift anyway, and JNI or Swift/C++ interop would sit between them and the core.
- Bad, because Android and Apple developers would get a less idiomatic API.

### Kotlin Multiplatform for Android and Apple

- Good, because mobile logic is shared.
- Bad, because the Swift API would be generated from Kotlin/Native instead of being written for Swift 6 concurrency, and Apple builds would depend on the Kotlin toolchain.
- Bad, because web, Roku, HarmonyOS and the C++ platforms still need their own implementations, so the count barely drops.

## More Information

- Plan: [§6.1 Packages](../../spec/plan-context.md#61-packages), [§6.2 Support tiers](../../spec/plan-context.md#62-support-tiers), [§9 Repository layout and toolchains](../../spec/plan-context.md#9-repository-layout-and-toolchains).
- Specification: [§S2 Public API](../../spec/S02-public-api.md), [§S2.3 Language mapping](../../spec/S02-public-api.md#s23-language-mapping).
- Related: [ADR 0001](0001-spec-first-native-packages.md), [ADR 0003](0003-engine-strategy.md).
