# Decision log

Decisions of the project owner (acting as the TSC until it is formed, [GOVERNANCE.md](../../GOVERNANCE.md)) and their records. Newest last.

| Date | Decision | Record |
|---|---|---|
| 2026-12-18 | Master plan Draft 1.0 approved: native package per platform, OpenCDM and ClearKey as the "open DRM" priority, all listed platforms in scope, multi-phase plan with per-platform phases. | plan.md §1 |
| 2026-12-20 | Phase G0 started. | — |
| 2026-12-20 | Plan Draft 1.1: G0 clarifications C1–C16, including the audit findings that fall inside G0 (lifecycle, guards, URL privacy, sink purposes and consent, command verification, conformance pass rate, DRM candidates). | plan.md Appendix C |
| 2026-12-20 | G0 toolchain pins: Node.js ≥ 22.12, pnpm 9.15.4, TypeScript 5.9.3 (5.x per §9), JDK 17 with the Gradle 9.9.4 wrapper, CMake ≥ 3.25 (tested 4.5.2) with Ninja, Go 1.26. | CONTRIBUTING.md §2 |
| 2026-12-22 | Code generation uses an in-repo generator for all four languages instead of quicktype: quicktype could not serialise unions in Kotlin, lost date-time precision and renamed types between runs. | tools/schema-tools/README.md |
| 2026-12-22 | Dark theme: `color.onPrimary` is black on the `#3D7EFF` accent (5.6:1), because white reaches only 3.7:1 and a darker accent fails the progress bar's 3:1 over bright frames. | plan.md Appendix C (C21) |
| 2026-12-22 | Experiment variants are cumulated in code-point order of their names, not JSON member order. | plan.md Appendix C (C23) |
| 2026-12-22 | Test signing keys `test-*-2026` published in `conformance/fixtures/keys/` for conformance use only. | docs/security/key-ceremony.md |

## Open decisions (owner)

| Topic | Options | Tracking |
|---|---|---|
| Project name (G0.2) | keep "OpenPlayer" (name conflict risk with the MIT project OpenPlayerJS) or rename before the first publish | [issues/g0.2-name-clearance.md](issues/g0.2-name-clearance.md) |
| Audit blocker 4: schedule and pilots | fix the G1–G5 dependencies as proposed in the audit, or keep the Draft 1.1 schedule | [issues/decision-audit-schedule.md](issues/decision-audit-schedule.md) |
| Feasibility phase before the platform fan-out | run the audit's recommended single-path proof (web + one operator device) before G2, or proceed as planned | [issues/decision-audit-schedule.md](issues/decision-audit-schedule.md) |
| Node 24 LTS and pnpm ≥ 10 before Node 22 end of life (30 April 2027) | upgrade in G1, or later | [issues/decision-toolchain-upgrade.md](issues/decision-toolchain-upgrade.md) |
