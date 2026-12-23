# spec/: the OpenPlayer specification

This folder is the **normative OpenPlayer specification**: one Markdown file per section (`S01-conventions.md` … `S20-versioning.md`), an overview (`index.md`), the appendices of the plan that belong to the specification (`appendix-*.md`) and, for context, Parts I–II of the plan (`plan-context.md`, informative). Every OpenPlayer package MUST implement it. The same files are published on the documentation site under `/spec`; this README is not.

## Until spec 1.0-beta (phase G1.5): generated, do not edit

Until spec 1.0-beta the specification is written as Part III of [`plan.md`](../plan.md), and every file here except this README is **generated** from it by [`tools/spec-tools/extract-spec.mjs`](../tools/spec-tools/extract-spec.mjs). Each generated file carries a "do not edit by hand" banner right after its front matter; hand edits are overwritten and fail CI.

To change the specification:

1. Edit Part III (or an appendix) of `plan.md`.
2. Regenerate from the repository root: `node tools/spec-tools/extract-spec.mjs` (or `task docs:spec:extract`).
3. Commit `plan.md` and `spec/` together.

The generator detects sections from the headings (`## S<n>. …`, `### S<n>.<m> …`, `# Appendix <X> — …`), turns `§S…` references into links, escapes `|` inside inline code in table rows and deletes generated files that no longer correspond to a heading (never this README or other hand-written files). `node tools/spec-tools/extract-spec.mjs --check` reports whether `spec/` is up to date without writing; the `docs` workflow runs the generator and fails when the committed files differ. Normative changes still need an RFC before they land (`CONTRIBUTING.md`); the accepted text goes into `plan.md`.

## From spec 1.0-beta on: the source

At 1.0-beta the generator is retired and `spec/` becomes the source of the specification. From then on, every normative change is made here, through an RFC: see [`rfcs/README.md`](../rfcs/README.md) for when an RFC is required, its lifecycle and how the spec version changes (§S20).

## Licence

The specification is licensed under CC-BY-4.0 (`REUSE.toml`).
