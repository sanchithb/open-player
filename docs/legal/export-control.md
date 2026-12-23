# Export control review

Plan reference: task G0.15. **This is an engineering summary for counsel, not legal advice.** Counsel confirms it during G4.6 and the conclusion is recorded in [docs/project/decisions.md](../project/decisions.md).

## What the project contains

- **Cryptography used:** Ed25519 and ECDSA P-256 signatures with SHA-256 (verifying signed configuration, commands and overlays — §S4.3, §S12.2, §S16.2); AES-GCM through platform APIs for data at rest (§S16.5); AES-CTR/CBC decryption for ClearKey content in the web, Apple sample-buffer and Linux engines (§S6.9); TLS only through platform network stacks. All of it is standard, published cryptography, implemented by platform libraries or well-known open-source libraries.
- **No non-standard cryptography** and no proprietary DRM modules: Widevine, PlayReady and FairPlay are used through the platforms' own CDMs; vendor CDMs (OpenCDM on STBs, ChinaDRM, Marlin) are supplied by device makers and partners as plugins, outside this repository.
- **Availability:** the source code is published openly on GitHub, and binaries are published on public registries without restriction.

## United States (EAR)

- Publicly available encryption source code, and object code built from it, is generally not subject to the EAR once published (15 CFR §734.3(b)(3), §734.7, §740.13(e)).
- Since the BIS rule of 29 March 2021 (86 FR 16482), the email notification to BIS and the ENC Encryption Request Coordinator under §742.15(b) is no longer required for publicly available encryption source code that implements only standard cryptography; it remains required for "non-standard cryptography".
- **Questions for counsel:** confirm that no notification is needed for OpenPlayer as described above; confirm the treatment of compiled packages on npm, Maven Central, NuGet and the app stores; confirm that adding a partner's vendor DRM plugin to the repository later would change nothing (plugins are expected to stay outside the repository).

## European Union

- Regulation (EU) 2021/821, Annex I: the General Software Note excludes software "in the public domain" (generally available without restriction) from control; Category 5 Part 2 Note 3 (mass-market) also applies to many uses.
- **Question for counsel:** confirm that publishing on public registries meets "in the public domain" for the packages and the reference backend containers.

## Other jurisdictions to check

India (SCOMET list, Category 8), China (Cryptography Law 2020 and rules on commercial cryptography; Chinese licensees use locally certified CDMs, §S18.8), South Korea, and any country where the project's foundation will be incorporated.

## Triggers for a new review

Adding any cryptographic algorithm outside the list above, adding a vendor DRM or CAS implementation to the repository, distributing hardware, or offering a hosted service from the project itself.
