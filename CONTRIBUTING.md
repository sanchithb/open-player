# Contributing to OpenPlayer

Thank you for helping. This guide says how to propose a change, what every pull request must contain, and the rules that keep a multi-platform project consistent. The project is in phase G0 (foundation); some tooling named here lands during G0 and G1.

## 1. Before you start

| You want to… | Do this first |
|---|---|
| Fix a bug in an implementation (it does not match the spec) | Open an issue with the "Bug report" form, or a pull request that links one. Add or fix the conformance vector that catches it. |
| Change behaviour that the specification defines (API, configuration key, event, error code, wire format, schema, compliance profile, capability flag) | Write an RFC: copy [`rfcs/0000-template.md`](rfcs/0000-template.md). Normative changes land only after the RFC is accepted. |
| Record an architecture decision (toolchain, engine strategy, repository structure) | Write an ADR from [`docs/adr/0000-template.md`](docs/adr/0000-template.md). |
| Add a device workaround | Use the "Device compatibility" issue form; the fix is a compat entry (§S19.6) plus a vector that fails without it. |
| Report a security problem | Do **not** open an issue. Follow [SECURITY.md](SECURITY.md). |

Until spec 1.0-beta (phase G1.5) the normative text lives in [`plan.md`](plan.md) Part III and `spec/` is generated from it (`task docs:spec:extract`). After 1.0-beta, `spec/` becomes the source and plan.md keeps only the delivery plan.

## 2. Development setup

| Ecosystem | Required | Notes |
|---|---|---|
| TypeScript | Node.js ≥ 22.12, pnpm 9.15.4 | `pnpm install --frozen-lockfile` at the repository root. TypeScript 5.9.3 is pinned in the root `package.json`. |
| Go | Go 1.26 | `tools/op-cli`. |
| Kotlin | JDK 17 | Gradle is used through the wrapper in `packages/android` (`./gradlew`); never use a system Gradle for builds. |
| Swift | Xcode 26 (Swift 6) | `packages/apple` (SwiftPM). Builds only on macOS. |
| C++ | CMake ≥ 3.25, Ninja, GCC ≥ 10 / Clang ≥ 14 / MSVC 2022 | `packages/cpp`. Dependencies come through CMake FetchContent pinned by hash. |
| Tasks | [go-task](https://taskfile.dev) v3 | `task --list` shows every entry point; each area keeps its own `Taskfile.yml`. |

## 3. Pull requests

1. **One concern per pull request.** Small, reviewable changes; a phase task (`TRACK-PHASE.TASK`, e.g. `WEB-3.4`) should fit one pull request.
2. **Commit messages** follow [Conventional Commits](https://www.conventionalcommits.org) (`feat(web): …`, `fix(android): …`, `docs(spec): …`, `chore(deps): …`). The scope is the track or area.
3. **Sign off every commit** (Developer Certificate of Origin, below): `git commit -s`.
4. **Definition of done** (plan.md V.0) — the pull-request template repeats it:
   - reviewed by a second maintainer (two maintainers for DRM, overlay/compliance and parser changes);
   - unit tests cover ≥ 80 % of new lines (≥ 60 % for BrightScript);
   - the conformance vectors of the affected areas pass; no new lint warnings;
   - public API documented (TypeDoc, Dokka, DocC or Doxygen); guide page and sample updated; changelog entry added;
   - performance budgets unchanged or better (§S19.9);
   - accessibility checks pass for UI work (§S15.8);
   - security review for any code that parses untrusted input (§S16.9).
5. **Generated files** (`*/generated/*`, `*/Generated/*`, `schemas/tokens/generated/`) are never edited by hand: change the schema or token source and run `task generate`. CI fails when generated files are stale.
6. **Schemas** follow [`schemas/README.md`](schemas/README.md); run `task schemas:validate` before pushing.
7. **No secrets, ever.** Keys, tokens and real licence-server credentials never enter the repository; test-only keys are clearly marked as such and live under `conformance/fixtures/keys/`.

## 4. Developer Certificate of Origin (DCO)

OpenPlayer uses the DCO instead of a contributor licence agreement. By adding a `Signed-off-by: Your Name <your.email@example.com>` line to each commit (`git commit -s` does it), you certify the following:

```
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

The sign-off must use your real name and an email address you control. The DCO check runs on every pull request; a missing sign-off can be fixed with `git commit --amend -s` or `git rebase --signoff`.

What you contribute is licensed under the licence [REUSE.toml](REUSE.toml) records for its path: for OpenPlayer's own files — code, specification and documentation — the project licence, the MIT + NO CLAUDE License 1.0 ([LICENSE](LICENSE), `LicenseRef-MITNC-1.0`; [ADR 0012](docs/adr/0012-licence-mitnc.md)). In the DCO above, "the open source license indicated in the file" means that licence. It is source-available rather than OSI open source: it grants MIT terms to everyone except Anthropic, PBC and its affiliates, products and automated systems. Do not copy code from projects under incompatible licences (GPL, AGPL, SSPL, "non-commercial" licences) — see [docs/legal/licence-policy.md](docs/legal/licence-policy.md).

## 5. AI-assisted contributions

AI coding assistants may be used, under these rules (plan.md VI.6):

1. **Disclose substantial assistance** in the pull-request template (what was generated, which tool). Routine autocompletion needs no disclosure.
2. **You certify the whole change under the DCO**, including that no generated part copies code under an incompatible licence. If you cannot vouch for a part, do not submit it.
3. **Tests and golden files are reviewed against the specification**, never regenerated just to make a failing test pass. A changed expected value needs a reason in the pull request.
4. Maintainers may ask for smaller pull requests or a design note before reviewing a large generated change.
5. DRM, overlay/compliance and parser changes always need two human reviewers.

## 6. Style

Each ecosystem uses its native tools (plan.md §9): ESLint and Prettier (TypeScript), ktlint and detekt (Kotlin), SwiftLint and swift-format (Swift), clang-format and clang-tidy (C++), gofmt and golangci-lint (Go), bslint (BrightScript), the ArkTS linter (ArkTS). Formatting is not discussed in review: run the formatter. Field names, enum values and units follow §S1 everywhere.

## 7. Conduct

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
