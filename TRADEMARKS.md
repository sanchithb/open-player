# Trademark and logo policy

The code and documentation of OpenPlayer are source-available under the MIT + NO CLAUDE License ([LICENSE](LICENSE)), but the project's name and logo identify the project and its conformance claims, so their use has rules. This policy implements plan.md task G0.12.

> **Name clearance is pending (task G0.2).** "OpenPlayer" is a working name: an unrelated MIT-licensed web player named OpenPlayerJS already exists. If the clearance fails, the project is renamed before its first release and this policy then applies to the new name. No trademark has been registered yet.

## The marks

- the name "OpenPlayer" (and the final name chosen in G0.2);
- the project logo, once one is adopted;
- the conformance mark "OpenPlayer Conformant" (below).

## Allowed without asking

- Referring to the project truthfully: "uses OpenPlayer", "built with the OpenPlayer Android package", "a plugin for OpenPlayer".
- Naming forks and modified builds descriptively, as long as the name does not suggest an official release: "ExampleCo player, based on OpenPlayer".
- Using the unmodified logo in articles, talks and documentation about the project.
- Publishing packages that integrate with OpenPlayer under names such as `openplayer-plugin-<name>` or `<name>-for-openplayer`, provided their description says they are not part of the project.

## Needs written permission from the TSC

- Using "OpenPlayer" as part of a product, company or domain name.
- Selling merchandise with the marks.
- Using the logo in a modified form or as part of another logo.

## Never allowed

- Implying endorsement, sponsorship or certification by the project that does not exist.
- Distributing a modified build under the plain name "OpenPlayer" or under the official package coordinates (`@openplayer/*`, `dev.openplayer:*` or their final equivalents).
- Using the marks for anything unlawful or misleading.

## "OpenPlayer Conformant"

A package, build or device may be called *OpenPlayer Conformant* for a spec version and platform only if:
1. it passes every vector that the platform's capability matrix marks as required for that spec version (§S19.1), with no required vector skipped, failing or quarantined;
2. the conformance report (runner output, agent identification, date, spec version) is published and linked from the claim;
3. the claim names the spec version and platform, e.g. "OpenPlayer Conformant — spec 1.0, Android TV".

A claim becomes invalid when a later run of the same version fails. The TSC may revoke a conformance claim that does not meet these rules.

## Reporting misuse

Report suspected misuse privately to the TSC through the contacts in [GOVERNANCE.md](GOVERNANCE.md#contacts).
