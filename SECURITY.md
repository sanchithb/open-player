# Security policy

OpenPlayer handles content protection, signed operator commands and personal data, so we take reports seriously and handle them privately.

## Reporting a vulnerability

**Do not open a public issue, discussion or pull request for a security problem.**

- Use **GitHub private vulnerability reporting**: on the repository, open *Security → Report a vulnerability*. Only the maintainers responsible for security can read the report.
- A security mailbox at the project domain will be added once the domain is registered (task G0.2); this file will then list it and an OpenPGP key.

Please include: the affected package(s) and version or commit, the platform and device, a description of the problem and its impact, steps or a proof of concept to reproduce it, and whether it is already public. Redact real licence-server URLs, tokens and personal data.

## What happens next

| Step | Target |
|---|---|
| Acknowledgement of your report | within 3 working days |
| First assessment (severity, affected versions) | within 10 working days |
| Fix released — critical severity | within 7 days of confirmation |
| Fix released — high severity | within 30 days of confirmation |
| Public disclosure | coordinated with you, at the latest 90 days after the report |

Severity uses CVSS v4.0. CVE identifiers are assigned through GitHub's CNA, and advisories are published as GitHub Security Advisories together with VEX statements for affected and unaffected packages (§S16.9). We credit reporters who wish to be named.

## Supported versions

No version has been released yet. From 1.0 onward, security fixes go to the latest minor release, to the previous minor for three months after a new minor, and to the current LTS line for 24 months (§S20).

## Scope

In scope: every package in this repository (`packages/**`), the reference backend services (`services/**`), `op-cli` and the other tools, the conformance agents, the JSON Schemas and the specification itself (a protocol design flaw is a vulnerability). Particularly important: signature and replay checks on configuration and commands (§S4.3, §S12.2), overlay tamper detection (§S7.12), parsers of untrusted input (manifests, segments, captions, VAST, commands), and privacy leaks (identifiers in URLs, consent bypass).

Out of scope: vulnerabilities in platform DRM modules (CDMs), operating systems, browsers or third-party SDKs — report those to their vendors (we will help coordinate if OpenPlayer is affected); attacks that require a rooted device or physical access to unlock content, except where OpenPlayer's own defences (signed configuration, tamper detection) are bypassed; findings from automated scanners without a demonstrated impact.

## Safe harbour

We will not pursue legal action against good-faith research that respects this policy: test only against your own devices, accounts and installations, do not access other people's data, do not degrade services for others, and give us reasonable time to fix the problem before disclosure.

## How the project protects its supply chain

Signed releases with build provenance, SBOMs, dependency review with a seven-day cool-down, fuzzing of every parser, static analysis for every language and hardware-key two-factor authentication for maintainers — see §S16.9 and [docs/security/](docs/security/).
