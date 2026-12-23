# Record of processing — reference backend (design)

Plan reference: Part IV BE-1…BE-9, §S10, §S17, task G0.15. This records how the reference backend services are designed to process personal data, so operators can complete their own records of processing (GDPR Art. 30) and DPIAs ([dpia-template.md](dpia-template.md)). The services are built in phases G1–G3; this page is updated in each BE phase. Operators who deploy the services are the controllers; the project ships software and processes no one's data itself.

| Service | Personal data | Purpose | Storage and retention (defaults) | Recipients |
|---|---|---|---|---|
| BE-1 `config-svc` | none in configurations (secrets and user data are forbidden in config, §S4); audit log of operator staff actions | signed configuration delivery | PostgreSQL; audit log ≥ 3 years | operator staff (RBAC) |
| BE-2 `command-svc` | device IDs, user/subscriber hashes, group memberships used for targeting; acknowledgements | delivering operator commands and messages (EMM-class overlays) | PostgreSQL, Redis presence; acks 13 months; compliance acks per profile | operator staff; compliance evidence to BE-4 |
| BE-3 `collector` | analytics events (pseudonymous IDs, content IDs, QoE), logs, crash reports; IP addresses used for geolocation then truncated (IPv4 /24, IPv6 /48) or dropped | analytics, diagnostics | Kafka-compatible log → ClickHouse; raw events 13 months, aggregates 5 years | BE-5 dashboards; optional adapters (§S10.12) only for consented categories |
| BE-4 `compliance-svc` | proof-of-display and policy records (device ID, hashed subscriber ID, channel, timestamps) | regulatory evidence | append-only, hash-chained, WORM object storage; ≥ 3 years for TRAI profiles | operator compliance staff, auditors |
| BE-5 analytics | aggregates derived from BE-3 | reporting, QoE, regulator reports (e.g. accessibility usage) | ClickHouse materialised views; 5 years | operator staff |
| BE-6 licence and token reference | device IDs and session IDs in heartbeats; attestation tokens | entitlement, concurrency limits, device integrity | PostgreSQL/Redis; heartbeat state ≤ session length + 1 day | licence servers |
| BE-8 admin console | operator staff accounts and actions | administration | audit log ≥ 3 years | operator staff |

## Security measures (all services)

TLS 1.2+ (1.3 preferred) on every endpoint; signed configuration and commands with authorised keys (§S16.2); RBAC with least privilege and audit logs; encryption at rest; per-region deployment for data residency (§S17.5); backups encrypted and retention-bound; breach runbook with a detailed report within 72 hours where the DPDP Rules or GDPR require it.

## Data-subject requests

BE-3 offers export and deletion by user ID, analytics ID or device ID; deletions reach ClickHouse within 30 days. Compliance evidence is retained for its legal period and excluded from deletion only where the law requires it; the response to the person says so.
