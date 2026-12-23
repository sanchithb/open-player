---
title: "Decision: Node 24 LTS and pnpm 10+ before Node 22 end of life"
labels: ["decision", "tooling"]
---
G0 pinned Node.js ≥ 22.12 and pnpm 9.15.4 because they are installed on the development machine and plan.md §9 names Node 22 LTS. Node 22 reaches end of life on 30 April 2027; pnpm 10 and later add supply-chain protections (dependency build scripts disabled by default, `minimumReleaseAge` at install time).

### Decide
- [ ] Move development and CI to Node 24 LTS and the current pnpm major in G1 (update `package.json` `packageManager`/`engines`, CI workflows, CONTRIBUTING.md), or keep Node 22 until a later date before April 2027.
- [ ] Consumer support: the web packages still target browsers and TV runtimes, not Node, so this affects tooling only.

Record the outcome in docs/project/decisions.md.
