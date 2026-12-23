# Data protection impact assessment (DPIA) — template for OpenPlayer deployments

Plan reference: §S17 (privacy), §S10 (analytics), §S18 (compliance profiles), task G0.15. Use this template when you deploy OpenPlayer packages and the reference backend; it covers GDPR Art. 35, India's DPDP Act 2023 and Rules 2025, Korea's PIPA and similar laws. Text in *italics* is guidance; replace it. The pre-filled rows describe what OpenPlayer does by default — check them against your configuration. Not legal advice: your DPO or counsel signs it off.

## 1. Processing overview

| Item | Your answer |
|---|---|
| Controller (operator / streaming service) and DPO contact | |
| Apps and devices in scope (platform packages and versions) | |
| Configuration reviewed (attach the signed config and its hash) | |
| Compliance profiles active (`compliance.profiles`) | |
| Countries of users; data residency of the backend (§S17.5) | |

## 2. Data, purposes and legal bases

| Data class (sink `purpose`, §S10.7) | Data (defaults) | Purpose | Legal basis / consent category (§S17.1) | Retention (defaults, §S17.5) |
|---|---|---|---|---|
| Compliance evidence (`compliance`) | proof-of-display records, command and policy records: security device ID, hashed subscriber ID, channel/content IDs, timestamps, overlay rectangles (§S7.13) | meeting the operator's regulatory duties (e.g. TRAI fingerprinting) | legal obligation (`necessary`) — never consent-based | per profile, ≥ 3 years for TRAI |
| Playback analytics (`analytics`) | events of §S10.3 with pseudonymous user/device IDs (`identity.hash`), groups, content IDs, QoE | service quality, product analytics, per-user and group reports | consent (`analytics`) unless your law allows another basis | raw 13 months, aggregates 5 years |
| Diagnostics (`diagnostics`) | errors, logs (redacted), crash reports | fixing faults | consent (`diagnostics`) or legitimate interest where allowed | ≥ 1 year where the DPDP Rules require logs |
| Advertising (`advertising`) | ad events, host-supplied advertising IDs (only with consent), consent strings | ad delivery and measurement | consent (`advertising`) | *your ad partners' terms* |
| Entitlement and security | security device ID, licence and heartbeat requests, attestation tokens | content protection, concurrency limits | contract / legitimate interest | *your licence-server logs* |

*Add any data you collect through host attributes (`HostContext.attributes`) or custom events (`analytics.track`).*

## 3. Necessity and proportionality — OpenPlayer controls

| Control | Default | Your setting |
|---|---|---|
| Identifiers never in URLs (path, query, fragment) unless hashed (§S4.5) | enforced | |
| Consent applied at capture, persistence and replay; withdrawal purges queues (§S10.10) | `analytics.consent.required: true`, default denied | |
| Compliance evidence only to compliance sinks (§S10.7 rule 0) | enforced | |
| Hashing of user IDs (`identity.hash`) | `client` | |
| IP addresses never in payloads; truncated at the collector | `privacy.sendIp: false` | |
| Kids mode (§S17.4) and age threshold | off; threshold 13 | |
| VPPA protection for third-party sinks (§S17.3) | `privacy.vppa: true` | |
| Aggregate (differentially private) mode for opted-out users (§S17.6) | off | |
| Log redaction (`logging.redact`) | authorization, tokens, licence challenges | |

## 4. Risks to people

| Risk | Likelihood / severity | Measures | Residual risk |
|---|---|---|---|
| Re-identification from device or subscriber IDs in analytics | | hashing, separation of compliance and analytics sinks, access control in BE-5 | |
| Viewing history revealing sensitive information (religion, politics, health) | | consent, minimisation, retention limits, VPPA rule | |
| Children's data | | kids mode, contextual ads only, no third-party verification scripts | |
| Breach of the event store or proof store | | encryption at rest, WORM proof store (BE-4), breach runbook (72-hour report) | |
| Function creep (evidence reused for marketing) | | purpose-bound sinks, access policies, audit logs | |
| Cross-border transfers | | regional deployment (§S17.5) | |

## 5. Rights handling

Access, correction, deletion and portability requests are served by BE-3 export/delete by user, analytics or device ID, completed within 30 days (§S17.5). Describe your intake channel and verification here.

## 6. Consultation and sign-off

| Who | Date | Decision |
|---|---|---|
| DPO / privacy counsel | | |
| Security lead | | |
| Product owner | | |
