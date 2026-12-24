---
title: Getting started
sidebar_label: Getting started
sidebar_position: 1
---

# Getting started

OpenPlayer is a source-available video player project for broadcasters, IPTV, DTH and cable operators and OTT services. It is built around one normative specification, one JSON configuration format and one conformance suite. Each platform gets a native package in its own language, built on that platform's strongest media engine, and the shared conformance vectors prove that the packages behave the same.

## Current status

The project is in phase G0 (foundation). No player package exists yet, and the specification is a draft. The working name "OpenPlayer" is subject to name clearance (task G0.2) and may change before the first release.

## Where to start

| If you want to… | Read |
|---|---|
| know what every package must do | the [specification](../../spec/index.md), starting with [§S1 Conventions](../../spec/S01-conventions.md) and [§S2 Public API](../../spec/S02-public-api.md) |
| understand why the project is built this way | the [architecture decision records](../adr/README.md) (ADR 001–011) |
| propose a change to the specification | the [RFC process](../../rfcs/README.md) |
| see the goals, principles and architecture behind the specification | the [plan context](../../spec/plan-context.md) (Parts I–II of the plan), including the [repository layout](../../spec/plan-context.md#9-repository-layout-and-toolchains) |

The complete plan, with the phases of every platform track, is `plan.md` at the root of the repository.

## How the specification is published

Until spec 1.0-beta (phase G1.5) the specification is written as Part III of `plan.md`. The pages under [Spec](../../spec/index.md) are generated from it by `tools/spec-tools/extract-spec.mjs`, so to change the specification you edit `plan.md` and regenerate. From 1.0-beta on, the `spec/` folder becomes the source and every normative change goes through an RFC.

## Building this site

The site lives in `docs/` and uses Docusaurus. From the repository root, after `pnpm install --frozen-lockfile`:

```bash
pnpm --filter @openplayer/docs-site start   # local server with live reload
pnpm --filter @openplayer/docs-site build   # static site in docs/build
node tools/spec-tools/extract-spec.mjs      # regenerate spec/ only
```

`start` and `build` regenerate `spec/` first, so the site never shows stale specification text. The same commands are available as the `spec:extract`, `build` and `start` tasks of `docs/Taskfile.yml`. Broken links and anchors fail the build.

## Licences

The code, the specification and the documentation are licensed under the MIT + NO CLAUDE License, version 1.0 (MITNC-1.0): MIT terms for everyone except Anthropic, PBC and its affiliates, products and automated systems. It is source-available, not an OSI-approved open-source licence; third-party files keep their own licences ([ADR 0012](../adr/0012-licence-mitnc.md)).
