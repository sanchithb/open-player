# Signing keys and key ceremonies

Plan reference: §S16.2 (signing keys and key authorisation), §S4.3 (signed configuration), §S12.2 (signed commands), §S7.4 rule 9 (signed overlays), task G0.10.

## Key hierarchy

| Level | Kid convention | Signs | Where it lives |
|---|---|---|---|
| Root key | `root-<year>` | the keyset (`keyset.jws`); configurations only when the keyset is unavailable | offline: an HSM that never exports it, or an air-gapped machine with Shamir-split backups |
| Operational keys | `cfg-<id>`, `cmd-<id>`, `ovl-<id>` | configurations, commands, in-band overlays — each limited by its `op` claims (purposes, tenants, issuers, types) | an online HSM or KMS used only by BE-1, BE-2 and `op-cli` |

The public half of each root key is bundled in the app's `security.trustedKeys`. Operational keys reach devices only inside the signed keyset (`security.keysetUrl`, JWKS format: `schemas/security/keyset.schema.json`), so they can be rotated without an app release. Revocation: remove the key from the keyset, or list its `kid` in `security.revokedKids` (signed configuration).

## The project's test keys

The conformance suite needs keys to test signed configurations, commands and overlays. They are **test keys only**:

- kids start with `test-` (`test-root-2026`, `test-cfg-2026`, `test-cmd-2026`, `test-ovl-2026`);
- they live in `conformance/fixtures/keys/`, private halves included, generated with `op-cli keys generate`;
- operators must never put them in `security.trustedKeys`; the `op-cli config lint` command (planned with config signing in G1/BE-1) will report any `test-` kid as an error.

## Ceremony for an operator's production root key

Roles: two **key custodians** (each holds one share or one HSM credential), one **witness** who reads out each step and records it, one **auditor** (may be the witness) who keeps the minutes. Nobody performs a step alone.

1. **Prepare.** A freshly installed machine without network access, or the HSM's admin station; a release of `op-cli` whose Sigstore signature and checksum are verified before the ceremony; a printed copy of this procedure; tamper-evident bags; a camera for the minutes.
2. **Generate the root key** inside the HSM as a non-exportable Ed25519 key (`EdDSA`), or ECDSA P-256 (`ES256`) if the HSM lacks Ed25519. Without an HSM: generate it offline with `op-cli keys generate --kid root-<year>` and split the private key with Shamir's secret sharing, 3 of 5 shares, each share on separate media.
3. **Record the public key**: export the public JWK, compute its RFC 7638 thumbprint, read it aloud, and write it in the minutes.
4. **Sign the first keyset** containing the operational keys and their `op` claims (purposes, tenants, issuers, command-type patterns — privileged types listed explicitly, §S12.2 step 3), with `nbf`/`exp` set (90 days recommended): `op-cli keys keyset --root root-<year>.private.jwk.json --out keyset.jws keyset.json` (format of `keyset.json`: `tools/op-cli/README.md`).
5. **Distribute the public key**: add it to the bundled configuration (`security.trustedKeys`) of every app build; confirm the thumbprint in the build pipeline.
6. **Store backups**: each Shamir share or HSM backup in a tamper-evident bag, in at least two separate secure locations; record bag serial numbers.
7. **Close**: wipe the offline machine, sign the minutes (all participants), store them with the backups' locations.

Rotation: operational keys every 90 days (overlap one week); root keys every three years or immediately after suspected compromise. A root-key compromise requires an app release with the new root key and the old `kid` in `security.revokedKids`.

All ceremonies and rotations are recorded in the operator's audit log (BE-1 keeps it for at least three years).
