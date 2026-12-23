# G0 actions that need people outside this repository

These G0 tasks need accounts, money, legal checks or third parties, so they cannot be completed by code. Each has an issue draft in [`issues/`](issues/) that can be filed on GitHub once the repository exists (`node tools/scripts/file-issues.mjs --apply`). They do not block the rest of G0 (plan.md "Execution after approval", item 3).

| Task | What is needed | Blocks | Draft |
|---|---|---|---|
| G0.2 | Name clearance: trademark searches, domain, GitHub organisation, npm scope, Maven namespace, NuGet prefix, ohpm and ropm names | publishing anything; G0.5, G0.6 (URIs use the domain); final package coordinates | [g0.2-name-clearance.md](issues/g0.2-name-clearance.md) |
| G0.5 | Register the MPEG-TS `format_identifier` `OPOV` with the SMPTE Registration Authority | in-band TS overlays in production streams (§S7.5) | [g0.5-smpte-opov.md](issues/g0.5-smpte-opov.md) |
| G0.6 | Register the DASH scheme URIs and HLS class names in the DASH-IF identifier registry | in-band overlay and marker signalling in production streams (§S7.5, §S8.2) | [g0.6-dashif-identifiers.md](issues/g0.6-dashif-identifiers.md) |
| G0.11 | Device lab: procurement, racks, IR control, power, lab router, Suitest | G0 exit ("lab online with one device per Tier-1 platform"); all device testing | [g0.11-device-lab.md](issues/g0.11-device-lab.md), [../lab/device-lab.md](../lab/device-lab.md) |
| G0.13 | IAB Tech Lab Open Measurement SDK partner registration | OMID builds (§S9.6), P6 of every track | [g0.13-iab-om-sdk.md](issues/g0.13-iab-om-sdk.md) |
| G0.14 | DRM test access and developer accounts (PlayReady test server, multi-DRM vendor sandboxes, FairPlay via a partner lab, Apple, Samsung, LG, Roku, Huawei, Amazon, Microsoft) | DRM vectors beyond ClearKey (§S6.12); store builds | [g0.14-drm-and-store-accounts.md](issues/g0.14-drm-and-store-accounts.md) |
| — | Owner decisions left open by the audit and toolchain review | G1 scheduling | [decision-audit-schedule.md](issues/decision-audit-schedule.md), [decision-toolchain-upgrade.md](issues/decision-toolchain-upgrade.md) |
