# G0 status (2026-12-22)

Phase G0 ("Foundation", plan.md Part IV) as built in this repository. Tasks that need people, money or registrations outside the repository are tracked as issue drafts in [g0-external-actions.md](g0-external-actions.md).

## Tasks

| Task | Status | Where |
|---|---|---|
| G0.1 Monorepo, Taskfile, CODEOWNERS, templates, licences, DCO, Code of Conduct | done; branch protection is written as code and applies once the GitHub repository exists | `Taskfile.yml`, `.github/`, `LICENSE`, `LICENSES/`, `REUSE.toml`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `.github/settings.yml` |
| G0.2 Name clearance | **outside action**; automated lookups done (see the issue draft) | [issues/g0.2-name-clearance.md](issues/g0.2-name-clearance.md) |
| G0.3 ADRs, RFC process, spec site | done; site builds with broken links set to fail | `docs/adr/`, `rfcs/`, `spec/`, `docs/`, `docs/references.bib` |
| G0.4 DRM system-ID confirmation | done against the DASH-IF registry (2026-12-22); WisePlay's ID to confirm with Huawei in HARMONY-2 | `schemas/drm/keysystems.json` |
| G0.5 SMPTE `OPOV` registration | **outside action** | [issues/g0.5-smpte-opov.md](issues/g0.5-smpte-opov.md) |
| G0.6 DASH-IF scheme registration | **outside action** (needs the domain) | [issues/g0.6-dashif-identifiers.md](issues/g0.6-dashif-identifiers.md) |
| G0.7 JSON Schemas and code generation | done: 44 schemas, every one with valid and invalid examples; typed code for TypeScript, Kotlin, Swift and C++ with round-trip tests | `schemas/`, `tools/schema-tools/`, `packages/js/schemas`, `packages/android/schema`, `packages/apple`, `packages/cpp/schema` |
| G0.8 Design tokens, icons, `op-cli icons build` | done | `schemas/tokens/`, `schemas/icons/`, `tools/design-tokens/`, `tools/op-cli/` |
| G0.9 Conformance runner and first vectors | done: runner, Node reference agent, 52 vectors | `conformance/`, `packages/js/core/` |
| G0.10 Security baseline | done in the repository (policy, CodeQL, Scorecard, Renovate, release provenance skeleton, key ceremony, test keys); registry signing waits for G0.2 | `SECURITY.md`, `.github/workflows/`, `renovate.json`, `docs/security/`, `conformance/fixtures/keys/` |
| G0.11 Device lab | **outside action**; buying list written | [../lab/device-lab.md](../lab/device-lab.md) |
| G0.12 Trademark policy, contribution guide, AI-assisted contributions | done | `TRADEMARKS.md`, `CONTRIBUTING.md` |
| G0.13 IAB OM SDK registration | **outside action** | [issues/g0.13-iab-om-sdk.md](issues/g0.13-iab-om-sdk.md) |
| G0.14 DRM test access, developer accounts | **outside action** | [issues/g0.14-drm-and-store-accounts.md](issues/g0.14-drm-and-store-accounts.md) |
| G0.15 DPIA template, data-processing record, export-control review | done (export control needs counsel's confirmation in G4.6) | `docs/legal/` |

## Exit criteria (plan.md G0)

| Criterion | State |
|---|---|
| Schemas v1.0-alpha published, code generation green in all four languages | Schemas `1.0.0-alpha.1` are in the repository (publishing at `openplayer.dev` waits for G0.2). Code generation and round trips pass locally for TypeScript (537 tests), Kotlin (183) and C++ (184); **Swift is verified only by the macOS CI job**, which has not run yet because the repository is not on GitHub. |
| The runner executes vectors against a stub agent | Met: 52 of 52 vectors pass against the Node reference agent (`task conformance:e2e`). |
| The lab is online with at least one device per Tier-1 platform | **Not met**: needs the purchases in G0.11. |

## How to verify

```sh
pnpm install --frozen-lockfile
task check   # schemas, generated code, tokens, spec pages, plan references
task test    # every suite this machine can run
```

## Spec changes made during G0

plan.md is Draft 1.1; Appendix C lists the 23 clarifications (C1–C23) made while writing the schemas, tokens and vectors, including the review findings of `plan-audit.md` that fell inside G0.
