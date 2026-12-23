---
id: "S20-versioning"
title: "S20. Versioning, deprecation and support"
sidebar_label: "S20. Versioning, deprecation and support"
sidebar_position: 20
slug: "/s20-versioning"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S20. Versioning, deprecation and support") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S20. Versioning, deprecation and support

| Item | Rule |
|---|---|
| Spec | `specVersion` is MAJOR.MINOR. A minor release adds optional fields, events, error codes, capabilities or vectors; a major release may break compatibility. Vectors are tagged with the spec version that introduced them. |
| Packages | SemVer. All first-party packages share the spec's MAJOR.MINOR (release train: `x.y` on every platform implements spec `x.y`). Patch numbers are independent per package. |
| Config schema | Integer `version`. Additive changes keep the version. A breaking change bumps it and ships `op-cli config migrate`; packages accept versions N and N−1 for at least 12 months. |
| Analytics schema | `openplayer.analytics/1.x` is additive only. Collectors accept unknown fields, and fields are never renamed. Removal happens only in 2.0, after 12 months of dual-writing. |
| Error codes | Never reused; retired codes stay reserved in the catalogue. |
| Deprecation | Announced in a minor release with a warning logged once per session, `x-deprecated` in the schemas, a linter warning and a changelog entry. Removal comes no earlier than the next major and at least 6 months later. |
| Cadence | A minor release every 6 weeks; patches as needed. Security fixes ship within 7 days for critical issues and 30 days for high. |
| LTS | One minor per year is LTS, with 24 months of security and critical fixes (TV apps certify slowly). Other minors are supported until the next minor plus 3 months. |
| Platform minimums | Raised only in a major release, or in a minor with 6 months' notice. Each track lists its minimums (Part V). |
| Changelogs | Conventional Commits; Changesets (JS) and release-please (other ecosystems); a `CHANGELOG.md` per package; a migration guide for every major. |
