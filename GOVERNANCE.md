# Governance

This document says who decides what in OpenPlayer and how. It implements plan.md Part VI.6.

## Roles

| Role | Who | Rights and duties |
|---|---|---|
| **User** | anyone using the specification or a package | Report bugs and ask questions; follow the Code of Conduct. |
| **Contributor** | anyone with a merged pull request | Propose changes and RFCs; review others' work (non-binding). |
| **Maintainer** | contributors named in [`.github/CODEOWNERS`](.github/CODEOWNERS) for an area (a track such as WEB or ANDROID, the spec, schemas, conformance, backend, docs) | Review and merge in their area; triage issues; keep their area's conformance vectors and compat tables current; respond to security reports in their area. |
| **Technical Steering Committee (TSC)** | 5–7 maintainers | Decides RFCs, the release train and go/no-go, the support tiers, the toolchain pins, governance changes, and disputes between areas. |
| **Project owner** | the person who started the project | Acts as the TSC until it is formed. |

### Becoming a maintainer
A maintainer of the area proposes the contributor after sustained, high-quality contributions (as a guide: ten or more merged pull requests and regular reviews over three months). Existing maintainers of the area decide by lazy consensus over seven days; the TSC confirms. Maintainers inactive for six months move to emeritus status and can return on request.

### The TSC
- Until the TSC exists (target: before spec 1.0-beta, phase G1.5), the project owner holds its powers and records every decision in the same way.
- Seats: 5–7. At most two seats may be held by people employed by, or contracted to, the same organisation, so no single vendor controls the specification.
- Terms are one year; elections are held by the maintainers each January, by approval voting.
- Decisions need a quorum of a majority of seats. Ordinary decisions pass by simple majority of votes cast; changes to this document, licences or the trademark policy need two thirds of all seats.
- Members declare conflicts of interest (for example, a commercial interest in a vendor preset or a competing product) and abstain on the affected vote.

## How decisions are made

1. **Lazy consensus** for everyday work: a pull request approved by the required reviewers (`CODEOWNERS`) and without an open objection from a maintainer of the area is merged.
2. **RFCs** for normative changes ([`rfcs/README.md`](rfcs/README.md)): discussion, a 14-day final comment period, then a recorded TSC decision. Accepted RFCs land together with their conformance vectors.
3. **ADRs** ([`docs/adr/`](docs/adr/)) record architecture decisions; a new ADR that supersedes an accepted one needs TSC approval.
4. **Votes** happen in a pull request or issue labelled `tsc-vote`, open for at least seven days (48 hours for security releases). Results are recorded in the issue and in `docs/project/decisions.md`.

## Releases

The release train, versioning, LTS and deprecation rules are those of §S20 and plan.md VI.5: a minor release every six weeks across every platform package, one LTS minor per year with 24 months of security fixes, and a TSC go/no-go on each release checklist. Security releases follow [SECURITY.md](SECURITY.md).

## Neutral home

The project intends to move its trademarks, domains and accounts to a neutral open-source foundation after 1.0. Until then the project owner holds them in trust for the project and transfers them on the TSC's request.

## Contacts

Project mailboxes (security, conduct, TSC) are created once the project domain is registered (task G0.2). Until then:
- **Security reports:** GitHub private vulnerability reporting on the repository ([SECURITY.md](SECURITY.md)).
- **Code of Conduct reports:** a private message to the project owner or any maintainer listed in `CODEOWNERS`; the report is handled by people not involved in the incident.

This document is changed only by a TSC decision with a two-thirds majority.
