# Licence policy

Plan reference: ADR 010 (§3), §S16.9, task G4.6. This is an engineering policy, not legal advice; the TSC changes it, and counsel reviews it before 1.0 (G4.6).

## Outbound

| Material | Licence | Where recorded |
|---|---|---|
| Source code, build files, schemas, generated code | Apache-2.0 | `LICENSE`, `REUSE.toml` |
| Specification, plan, documentation, RFCs, ADRs (Markdown) | CC-BY-4.0 | `LICENSES/CC-BY-4.0.txt`, `REUSE.toml` |
| Third-party material shipped in the repository | its own licence | `NOTICE`, `REUSE.toml` |

Contributions come under these licences through the DCO sign-off ([CONTRIBUTING.md](../../CONTRIBUTING.md)); there is no CLA.

## Inbound: dependencies that packages link or bundle

| Status | Licences |
|---|---|
| **Allowed** | Apache-2.0, MIT, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, 0BSD, BSL-1.0, Unicode-3.0 (and Unicode-DFS-2016), CC0-1.0, MPL-2.0 (unmodified files only), CC-BY-4.0 for documentation and test media, OFL-1.1 for fonts |
| **Allowed only as a dynamically linked platform or system library**, never bundled or statically linked | LGPL-2.1, LGPL-3.0 (e.g. GStreamer on Linux, §6.1) |
| **Forbidden** in anything a package links or ships | GPL (any version), AGPL, SSPL, BUSL, Elastic License, Commons Clause, the JSON licence ("shall be used for Good, not Evil"), CC-BY-NC / CC-BY-ND for anything shipped, and proprietary SDKs (vendor SDKs integrate only as host-supplied plugins) |

**Tools** under GPL or other copyleft licences may be used as separate programs in development and CI (for example Mahimahi for network emulation, or an FFmpeg build in the BE-7 packaging recipes), as long as they are not linked into, or redistributed with, any package.

## Codecs and patents

Packages decode through platform decoders only and never bundle a video or audio codec implementation, so codec patent licences stay with device makers and platforms. Integrators remain responsible for the patent licences of the devices and services they ship.

## Test media and data

Reference streams come from openly licensed sources (the Blender Foundation films under CC BY, with the attribution stored in `conformance/streams.json`), DASH-IF test vectors and other public assets under their own terms, and network traces whose licences are listed with them (§S19.5).

## How it is enforced

1. `actions/dependency-review-action` blocks pull requests that add a dependency under a forbidden licence (`repo-hygiene.yml`).
2. `reuse lint` checks that every file has a licence (`repo-hygiene.yml`).
3. Before every minor release, and in full during G4.6, a licence audit with ScanCode or OSS Review Toolkit (ORT) produces the third-party notices that `NOTICE` and each package must carry.
