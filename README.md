# OpenPlayer

OpenPlayer is a source-available video player project: **one specification, one configuration file and one analytics schema, implemented as a native package for every platform** — web browsers, Samsung Tizen, LG webOS and other web TVs, Android and Android TV, Apple platforms, Linux and RDK set-top boxes, Windows and Xbox, Roku, HarmonyOS, and the common cross-platform frameworks.

It targets operators and streaming services that need the same behaviour on every screen: multi-DRM (Widevine, PlayReady, FairPlay, OpenCDM, ClearKey), operator on-screen messages and ECM/EMM-class fingerprinting, regulatory compliance profiles (India TRAI, US FCC, Korea, EU and others), detailed analytics sent to any URL, client- and server-side ads, and a fully themeable UI.

> **Status: phase G1 (reference implementation), not usable in production yet.** The web player (`@openplayer/web` with the Shaka and native-video engines) plays DASH, HLS and MP4 in Chromium, Firefox and WebKit, including ClearKey (`cenc` and `cbcs`) and HLS AES-128 protected streams through its licence pipeline. It also draws operator overlays (on-screen messages, fingerprints, tickers, forced messages, emergency banners) and accepts signed commands over WebSocket, SSE or polling; analytics, ads and the UI arrive in later phases. The Kotlin player facade matches the TypeScript reference on every shared conformance vector, and the Android package's Media3 engine passes every applicable conformance vector on an Android emulator (real devices are not tested yet). The Swift port of the player core passes the same shared vectors as the Kotlin one, on Windows and macOS; its AVPlayer engine compiles on macOS but has not played real media yet. The repository also holds the specification, 44 JSON Schemas with typed code for TypeScript, Kotlin, Swift and C++, design tokens and icons, the conformance runner with 206 vectors and its agents (Node, JVM, Swift, browser, Android), synthetic test streams with a local media server, minimal reference services (signed configuration hosting and an event collector), `op-cli`, and the project's governance. Progress: [G0](docs/project/g0-status.md), [G1](docs/project/g1-status.md). The working name "OpenPlayer" is subject to name clearance (task G0.2) and may change before the first release.

## Where things are

| Path | What it is |
|---|---|
| [`plan.md`](plan.md) | Master plan and specification (Draft 1.1). Part III is the normative specification. |
| [`spec/`](spec/) | Part III published as versioned Markdown (generated from plan.md until spec 1.0-beta). |
| [`schemas/`](schemas/) | JSON Schemas for configuration, overlays, commands, analytics, errors and more, with examples. |
| [`conformance/`](conformance/) | Conformance runner, test vectors and agents that prove every package behaves the same. |
| [`packages/`](packages/) | Platform packages: `js/` (TypeScript), `android/` (Kotlin), `apple/` (Swift), `cpp/` (C++), and later `windows/`, `roku/`, `harmony/` and framework bindings. |
| [`tools/`](tools/) | `op-cli` (Go), the test-stream generator and local media server, and the schema, design-token and spec tooling. |
| [`docs/`](docs/) | Documentation site (Docusaurus), architecture decision records, project, security and legal documents. |
| [`rfcs/`](rfcs/) | Proposals for changes to the specification. |

## Getting started (contributors)

Requirements: Node.js 22.12 or newer, pnpm 9.15, Go 1.26, JDK 17, CMake 3.25+ with Ninja and a C++20 compiler. Xcode 26 is needed for the Swift package. [go-task](https://taskfile.dev) is optional but recommended.

```sh
pnpm install --frozen-lockfile
task --list            # every build, test and generation task
task schemas:validate  # validate the schemas, examples and data files
task check             # generated files up to date, plan references valid
task test              # unit tests, round trips and the conformance suite against the reference agent
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request: every commit needs a DCO sign-off, and changes to the specification go through an RFC.

## Governance, security and licences

- [GOVERNANCE.md](GOVERNANCE.md) — roles, decisions, RFCs, releases.
- [SECURITY.md](SECURITY.md) — how to report a vulnerability privately.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — Contributor Covenant 2.1.
- [TRADEMARKS.md](TRADEMARKS.md) — use of the project name and logo.
- Licence: the [MIT + NO CLAUDE License, version 1.0](LICENSE) (MITNC-1.0, SPDX `LicenseRef-MITNC-1.0`) for OpenPlayer's code, specification and documentation: MIT terms for everyone except Anthropic, PBC and its affiliates, products and automated systems. It is source-available, not an OSI-approved open-source licence. Third-party files keep their own licences: [REUSE.toml](REUSE.toml) records the licence of every path and [NOTICE](NOTICE) lists third-party material. [ADR 0012](docs/adr/0012-licence-mitnc.md) records the choice.
