---
id: "S01-conventions"
title: "S1. Conventions"
sidebar_label: "S1. Conventions"
sidebar_position: 1
slug: "/s01-conventions"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S1. Conventions") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S1. Conventions

| Item | Rule |
|---|---|
| Media time | seconds, float64, on the presentation timeline (`position`, `startTime`). Live: same timeline as the engine's seekable range. |
| Durations | integer milliseconds, suffix `Ms` in API/config, `_ms` in analytics. |
| Wall clock | ISO-8601 UTC with milliseconds in JSON (`2026-12-18T10:00:00.000Z`); epoch ms in binary formats. |
| Interval measurement | always a monotonic clock (`performance.now()`, `SystemClock.elapsedRealtime()`, `ContinuousClock`/`mach_continuous_time`, `std::chrono::steady_clock`). Never subtract wall-clock times. |
| IDs | UUIDv7 for events, sessions, batches; command/overlay IDs are issuer-chosen strings ≤ 64 chars `[A-Za-z0-9._:-]`. |
| Naming | **Field names:** camelCase in config, API, overlay commands and command envelopes; snake_case in analytics events (warehouse-friendly), including event names (`session_end`). **Enum values:** kebab-case everywhere (`cached-then-bundled`, `random-hop`, `skip-button`). |
| Colours | `#RRGGBB` or `#RRGGBBAA`; a separate `opacity` (0–1) multiplies the alpha. |
| Lengths (overlay/UI) | `"12%"` of the reference box; `12` or `"12px"` = logical pixels on a 1920×1080 reference canvas, scaled by `min(W/1920, H/1080)`; `"3vh"`/`"3vw"`. |
| Text | UTF-8, BCP-47 language tags, Unicode bidi (`dir: auto`). Complex scripts (Devanagari, Tamil, Hangul, Arabic) MUST shape correctly — platform text engines or HarfBuzz on Linux. |
| Booleans/enums | JSON booleans; enums are lowercase strings; unknown enum values → validation error. |
| Randomness | security-relevant randomness (fingerprint positions, nonces) uses the platform CSPRNG. Conformance agents and unit tests may inject a seed; production builds never accept one. With a seed, `rand()` MUST be the reference test generator below, so seeded results are identical on every platform. |
| Reference test generator | `seed` is an unsigned 32-bit integer. **Seeding:** `x ← seed`; for `i` in 0..3: `x ← (x + 0x9E3779B9) mod 2³²`; `z ← x`; `z ← ((z ⊕ (z ≫ 16)) × 0x85EBCA6B) mod 2³²`; `z ← ((z ⊕ (z ≫ 13)) × 0xC2B2AE35) mod 2³²`; `s[i] ← z ⊕ (z ≫ 16)`; if all four words are 0, `s[0] ← 1`. **`next()`** (xoshiro128\*\*): `r ← (rotl((s[1] × 5) mod 2³², 7) × 9) mod 2³²`; `t ← (s[1] ≪ 9) mod 2³²`; `s[2] ⊕= s[0]`; `s[3] ⊕= s[1]`; `s[1] ⊕= s[2]`; `s[0] ⊕= s[3]`; `s[2] ⊕= t`; `s[3] ← rotl(s[3], 11)`; return `r`. **`rand()`** = `(next() ≫ 8) / 2²⁴` (a float in [0, 1), exact in float32 and float64). `≫` is a logical shift; `rotl(v, k) = ((v ≪ k) OR (v ≫ (32 − k))) mod 2³²` (bitwise OR). Check values for seed 42: `next()` = `0xA91E1CAC`, `0x207B36E9`, `0x1C987FFA`; `rand()` = 0.6606156826019287, 0.12688004970550537, 0.11170190572738647. One generator instance exists per player; every consumer draws from it in the order its section defines ([§S7.8](S07-overlays.md#s78-layout-algorithm-normative)). |
| Stable buckets | Percentage rollouts and targeting (`percent` in [§S4.4](S04-configuration.md#s44-device-overrides-and-rollouts) and [§S12.2](S12-command-channel.md#s122-envelope-and-verification)) read the first four bytes of the SHA-256 digest as an unsigned big-endian 32-bit integer `b`, and the item is in the bucket when `b mod 100 < percent`. |
| Platform IDs | `device.platform` is one of: `web`, `tizen`, `webos`, `vidaa`, `titan`, `vizio`, `whale`, `foxxum`, `hbbtv`, `opapp`, `cast`, `playstation`, `kaios`, `android`, `androidtv`, `fireos`, `vega`, `ios`, `ipados`, `tvos`, `macos`, `visionos`, `linux`, `rdk`, `windows`, `xbox`, `roku`, `harmony` (`schemas/common.schema.json` `PlatformId`). The platform **family** is the package's implementation: `web` (TypeScript), `android` (Kotlin), `apple` (Swift), `native` (C++/C ABI), `roku`, `harmony`. The **form factor** is `tv` (TVs and STBs), `mobile` or `desktop`. |
| Per-platform maps | Config maps keyed by platform (`drm.preferred`, `playback.engine`, `streaming.buffer.maxMemoryMB`) are resolved with the device's **key chain**, most specific first: device class (`low`/`mid`/`high`), `web-<browser>` and `<browser>` (browsers only: `chrome`, `edge`, `firefox`, `safari`, `samsung-internet`, `opera`), the platform ID, the platform family, the form factor, then `default`. Duplicates are dropped and the first key present in the map wins. Examples: Edge on Windows → `mid, web-edge, edge, web, desktop, default`; a low-end Tizen TV → `low, tizen, web, tv, default`; Fire TV → `low, fireos, android, tv, default`; an RDK STB running the native package → `low, rdk, native, tv, default`. |
| Member and string order | JSON member order carries no meaning. Wherever this specification takes object members, or JSON Pointers built from member names, one after another, or sorts other strings (such as overlay IDs), it uses JCS member-name order (RFC 8785 section 3.2.3: strings compared as sequences of UTF-16 code units — the default string order of JavaScript, Java and Kotlin; Swift and C++ compare UTF-16 code units explicitly, as JCS already requires). This covers experiment variants ([§S4.4](S04-configuration.md#s44-device-overrides-and-rollouts)), the arrays of `configure()`'s result and of `config:updated` ([§S2.1](S02-public-api.md#s21-language-neutral-idl-typescript-notation)), and the `7006` warnings of one layer ([§S4.2](S04-configuration.md#s42-precedence-lowest--highest)). |
| Schema validation | Packages validate documents against the schemas of `schemas/` under JSON Schema 2020-12 with `format` as an annotation only: no package asserts `format`, because format checks differ between validators on different platforms. Fields whose syntax matters carry a `pattern`. Tools (`op-cli`, the schema tooling) may also assert formats, as a lint. |
