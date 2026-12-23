---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0005: Signed, layered JSON configuration"
sidebar_label: "0005 Signed, layered JSON configuration"
---

# ADR 0005: Signed, layered JSON configuration

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

The project owner asked for one configuration file for every platform, in which every endpoint (license servers, log and analytics sinks, the OSD and fingerprint command channel, ad servers) is a URL ([§1](../../spec/plan-context.md#1-context)). Operators must change that configuration without app releases, regulators require some settings (such as fingerprinting) to be impossible to switch off, and the client is open source and therefore untrusted. Which format, structure and trust model does the configuration use?

## Decision Drivers

- One file, one schema, identical on every platform; every endpoint a URL.
- Tamper resistance: a hostile network or remote config must not be able to disable compliance features or redirect traffic ([§S16.1](../../spec/S16-security.md#s161-threat-model)).
- Secrets must never live in configuration files, which ship inside apps and are cached on devices.
- Small, fast parsers on 2017-era TVs and STBs.
- Machine-readable definitions from which every language gets generated types and defaults (Part III introduction).
- Changes take effect predictably: immediately, on the next load, or on restart.

## Considered Options

1. **Strict JSON validated by JSON Schema 2020-12, layered, optionally fetched from a URL and signed with JWS (Ed25519); safe macro templating for URLs; secrets from host token providers.**
2. **Per-platform configuration in code** (builder objects in each language).
3. **A richer runtime format** (YAML, JSONC or TOML) parsed on devices.
4. **Unsigned remote JSON over TLS.**

## Decision Outcome

Chosen option: **1**, because it is the only option that gives one portable file, schema validation and generated types, and tamper resistance without putting secrets on devices. The specification fixes the details in [§S4](../../spec/S04-configuration.md):

- **Format** ([§S4.1](../../spec/S04-configuration.md#s41-format)): UTF-8 JSON, at most 256 KB, `version: 1`. `op-cli` also accepts YAML and JSONC and compiles them to JSON; packages parse strict JSON only.
- **Layers** ([§S4.2](../../spec/S04-configuration.md#s42-precedence-lowest--highest)): nine layers from built-in defaults to runtime `configure()` calls, with deep merge, keyed arrays merged by `id`, locked keys, and compliance-profile guards that bound the merged result.
- **Remote config and signatures** ([§S4.3](../../spec/S04-configuration.md#s43-remote-config-and-signatures)): a JWS with a detached, unencoded payload over the exact response bytes, `EdDSA` (Ed25519) or `ES256`, with a `kid` from `security.trustedKeys` or the verified keyset; a failed verification keeps the cached or bundled configuration.
- **Keys** ([§S16.2](../../spec/S16-security.md#s162-signing-keys)): an offline root key signs a keyset of operational keys, so keys rotate without app releases.
- **Macros** ([§S4.5](../../spec/S04-configuration.md#s45-macros-endpoint-templating)): `${ns.key}` templating for URLs and headers; macros never execute code; identifiers never appear in URLs unless hashed; `${token:<name>}` awaits a token provider supplied by the host app.
- **Apply semantics** ([§S4.6](../../spec/S04-configuration.md#s46-apply-semantics)): every schema property declares `x-apply` (`hot`, `next-load` or `restart`); a layer that fails validation is rejected as a whole.
- Plugins are referenced by name and bundled by the host; packages never download and execute remote code.

### Consequences

- Good, because operators get one file for all platforms, remote updates and staged rollouts (`overrides` with stable percentage buckets, [§S4.4](../../spec/S04-configuration.md#s44-device-overrides-and-rollouts)).
- Good, because compliance settings can be locked and guarded, and unsigned layers cannot change locked keys.
- Good, because secrets stay with the host app: tokens are fetched fresh per request and never stored.
- Bad, because operators need signing infrastructure: KMS or HSM, key ceremonies (G0.10) and the `config-svc` reference service (BE-1).
- Bad, because the runtime format allows no comments and has a size limit; authoring conveniences live in `op-cli`.
- Bad, because a missing token or macro value stops the request (`7004 CONFIG_MACRO_UNRESOLVED`, `7009 TOKEN_PROVIDER_FAILED`) instead of sending a partial URL; this is intended, but integrators must implement token providers.

### Confirmation

- `schemas/config.schema.json` (G0.7) defines every key with its default and `x-apply`; generated types are round-trip tested in four languages.
- Conformance vectors cover layering, locks, macros, signature failures and fallbacks; config layering and macros are among the first vectors (G0.9).
- `op-cli config validate`, `lint` and `sign` enforce the rules before deployment; the linter reports identifier macros in URLs as errors ([§S17.5](../../spec/S17-privacy.md#s175-minimisation-retention-and-rights)).
- Errors `7001`–`7009` make every failure observable ([§S13.3](../../spec/S13-errors.md#s133-catalogue)).

## Pros and Cons of the Options

### Signed, layered JSON (chosen)

- Good, because it is portable, schema-validated and tamper-resistant.
- Bad, because signing and key management add operational work.

### Per-platform configuration in code

- Good, because it is idiomatic in each language and type-checked by the compiler.
- Bad, because there is no single file, remote updates need app releases, and configurations drift between platforms.

### A richer runtime format

- Good, because comments and anchors make files easier to write.
- Bad, because YAML parsers are large and ambiguous on small TV bundles; `op-cli` already compiles YAML and JSONC to JSON, so authors keep the convenience.

### Unsigned remote JSON over TLS

- Good, because it is simple to host.
- Bad, because anyone who controls the endpoint or a TLS-intercepting proxy can disable fingerprinting or redirect license and analytics traffic; locks would be meaningless.

## More Information

- Specification: [§S4 Configuration](../../spec/S04-configuration.md), [§S16.2 Signing keys](../../spec/S16-security.md#s162-signing-keys), [§S16.3 Transport security](../../spec/S16-security.md#s163-transport-security), [§S18.0 Profile model](../../spec/S18-compliance-profiles.md#s180-profile-model).
- Plan: [§8 Runtime flows](../../spec/plan-context.md#8-runtime-flows) (F1 create and load, F8 config refresh); BE-1 `config-svc` and `op-cli` in Part IV of `plan.md`.
- Related: [ADR 0006](0006-one-overlay-protocol.md) (commands and overlays use the same keys), [ADR 0008](0008-reference-backend-go.md).
