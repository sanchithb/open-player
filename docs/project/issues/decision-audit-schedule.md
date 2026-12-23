---
title: "Decision: schedule, pilots and a feasibility phase (audit blocker 4)"
labels: ["decision", "owner-action"]
---
The plan review of 2026-12-20 (`plan-audit.md`) found schedule dependencies that G0 did not change (plan.md Appendix C, "Left for the project owner"):

1. G1 web DRM needs a ClearKey licence server, but BE-6 starts in G2 → move a minimal licence fixture into G1.
2. The G2 operator pilot uses the Schedule III profile before the STB tracks implement P7 (profiles, audit mode) in G3 → bring those controls forward or call it an integration rehearsal.
3. G5 requires two production pilots running for 30 days, but the schedule names one staging pilot → assign both pilots, entry criteria and owners (for a 3 July 2028 GA both must start by 3 June 2028).
4. GA (3 July 2028) falls before the end of G4 (30 August 2028) → separate mandatory Tier-1 approvals from later work and link GA to completed prerequisites.

The review also recommends proving one complete path (web + one operator device: protected playback, signed targeted overlay, acknowledged evidence, reconnection, denied consent) before fanning out to every platform.

### Decide
- [ ] Accept the schedule corrections (and update Part VI.1 and the Gantt), or keep Draft 1.1.
- [ ] Run a feasibility phase before G2, or proceed as planned.

Record the outcome in docs/project/decisions.md.
