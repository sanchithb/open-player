---
status: accepted
date: 2026-12-18
decision-makers: Project owner
title: "ADR 0008: Reference backend in Go, admin console in TypeScript/React"
sidebar_label: "0008 Reference backend in Go"
---

# ADR 0008: Reference backend in Go, admin console in TypeScript/React

**Status:** Accepted · **Date:** 2026-12-18 · **Decision-makers:** project owner

## Context and Problem Statement

The players need servers that speak the wire formats of Part III: signed configuration hosting and keyset publication (BE-1), a command service with WebSocket, SSE, poll and MQTT gateways (BE-2), an analytics and log collector (BE-3), a compliance-proof store with evidence bundles (BE-4), analytics views and dashboards (BE-5), a ClearKey license, token, heartbeat and attestation reference (BE-6), packaging and test-stream tooling (BE-7), an admin console (BE-8) and deployment assets (BE-9), plus the `op-cli` tool. These services are a reference: operators may replace any of them, as long as they keep the wire formats of Part III. Which languages do we build them in?

## Decision Drivers

- Operators deploy the services themselves, often on premises or in closed IPTV networks: single static binaries and small containers are easiest to run.
- `op-cli` must run on Linux, macOS and Windows as one binary, and shares signing and validation logic with the services.
- Scale targets: 1 M connected devices per command cluster and 200 k events per second per collector cluster (BE-9).
- A healthy ecosystem for the integrations the services need: OpenTelemetry, PostgreSQL, Redis, Kafka-compatible logs, ClickHouse, MQTT, JOSE.
- One web stack for the admin console, which embeds `@openplayer/web` for live overlay previews.
- A small backend team (three people in the plan's team table, Part VI.2).

## Considered Options

1. **Go for the services and `op-cli`; TypeScript/React for the admin console.**
2. **TypeScript on Node.js for everything** (services, CLI and console).
3. **Kotlin or Java on the JVM** for the services.
4. **Rust** for the services and CLI.
5. **No reference backend**: publish the wire formats only.

## Decision Outcome

Chosen option: **1**, because Go produces single static binaries for operators and for `op-cli`, handles large numbers of long-lived connections well, and has mature libraries for every integration the services need, while the console shares the web stack and the player package.

All services are written in Go, run stateless behind a load balancer, are instrumented with OpenTelemetry, are configured by environment variables and YAML, and ship as containers with a Helm chart. The admin console (BE-8) is React and TypeScript with role-based access control and an audit log. `op-cli` is a single Go binary for Linux, macOS and Windows (Part IV of `plan.md`).

### Consequences

- Good, because deployment is simple: one binary or container per service, docker-compose for development, Helm and Terraform examples for production (BE-9).
- Good, because `op-cli` and the services share code for signing (`config sign`, `command sign`), validation and stream injection.
- Good, because the console reuses the web player and the TypeScript types generated from the schemas, so its overlay preview matches what devices render.
- Bad, because Go is one more language in the repository (Go 1.2x, golangci-lint, `go test`, [§9](../../spec/plan-context.md#9-repository-layout-and-toolchains)), next to the four package languages.
- Bad, because the schema code generation of G0.7 targets TypeScript, Kotlin, Swift and C++; the Go services stay in line with the wire formats by validating against the JSON Schemas in `schemas/` (BE-1 and BE-3 validate every document and batch they accept).
- Bad, because operators who standardise on another stack must either run Go services or re-implement them against the specification.

### Confirmation

- The services are exercised with the same wire formats as the players: the conformance runner and lab use the reference services (for example the ClearKey license server of BE-6 for DRM vectors, [§S6.12](../../spec/S06-drm.md#s612-drm-conformance-vectors)).
- BE-9 k6 load tests check the scale targets.
- Containers and binaries are signed and ship with SBOMs and provenance ([§S16.9](../../spec/S16-security.md#s169-supply-chain-and-vulnerability-handling)).
- Replacing a reference service is supported only through the wire formats of Part III; any change to those formats is a specification change ([RFC process](../../rfcs/README.md)).

## Pros and Cons of the Options

### Go services and CLI, TypeScript/React console (chosen)

- Good, because of static binaries, efficient concurrency and a broad library ecosystem.
- Bad, because it adds a language and toolchain.

### TypeScript on Node.js for everything

- Good, because one language with the web packages and the console.
- Bad, because operators would deploy a Node.js runtime with its dependency tree, and `op-cli` would need packaging per operating system.

### Kotlin or Java on the JVM

- Good, because the language matches the Android packages.
- Bad, because of a heavier runtime, larger images and JVM tuning for operators, and a CLI that needs a JVM or native-image builds.

### Rust

- Good, because of static binaries and high performance.
- Bad, because of a smaller contributor pool and slower iteration for a three-person backend team.

### No reference backend

- Good, because the project stays focused on players.
- Bad, because there would be no signed-config host, command service, ClearKey license server, compliance store or test-stream tooling for conformance testing, pilots and operator evaluation.

## More Information

- Plan: backend track (BE-1 to BE-9) and `op-cli` in Part IV of `plan.md`; [§5 System overview](../../spec/plan-context.md#5-system-overview); [§9 Repository layout and toolchains](../../spec/plan-context.md#9-repository-layout-and-toolchains).
- Specification: [§S4.3 Remote config and signatures](../../spec/S04-configuration.md#s43-remote-config-and-signatures), [§S12 Command channel](../../spec/S12-command-channel.md), [§S10.7 Transport](../../spec/S10-analytics.md#s107-transport-normative), [§S16.2 Signing keys](../../spec/S16-security.md#s162-signing-keys).
- Related: [ADR 0005](0005-signed-layered-json-configuration.md), [ADR 0006](0006-one-overlay-protocol.md), [ADR 0007](0007-event-sourced-analytics.md).
