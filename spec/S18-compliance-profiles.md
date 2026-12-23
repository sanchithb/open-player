---
id: "S18-compliance-profiles"
title: "S18. Compliance profiles"
sidebar_label: "S18. Compliance profiles"
sidebar_position: 18
slug: "/s18-compliance-profiles"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S18. Compliance profiles") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S18. Compliance profiles

## S18.0 Profile model

A profile is a versioned bundle in `schemas/profiles/<id>.json`:

```jsonc
{ "$schema": "https://openplayer.dev/schemas/compliance-profile/v1.json",
  "id": "in-trai-sch3", "version": "2026.1",
  "title": "India — TRAI Interconnection (Addressable Systems) Regulations 2017, Schedule III",
  "binds": ["dpo", "cas", "stb"],          // dpo | cas | drm | stb | publisher | broadcaster | app
  "platforms": ["linux", "rdk", "androidtv"],   // where the profile is meaningful
  "preset": { /* config values, precedence layer 3 (§S4.2) */ },
  "locks": ["/overlays/fingerprint/enabled", "/overlays/fingerprint/schedule"],
  "guards": [
    { "id": "fp-enabled", "target": "config", "message": "Fingerprinting must stay enabled (Sch III (D)(13))",
      "rule": { "eq": [{ "ptr": "/overlays/fingerprint/enabled" }, true] } },
    { "id": "fp-max-gap", "target": "config", "message": "Largest gap between fingerprints ≤ 600 s",
      "rule": { "lte": [{ "add": [{ "ptr": "/overlays/fingerprint/schedule/intervalSec" },
                                  { "ptr": "/overlays/fingerprint/schedule/jitterSec" }] }, 600] } },
    { "id": "system-scope", "target": "runtime", "platforms": ["linux", "rdk", "androidtv"],
      "message": "Fingerprints must draw above every screen (Sch III (D)(7))",
      "rule": { "eq": [{ "ptr": "/overlayScope" }, "system"] } },
    { "id": "scroll-lower-third", "target": "overlay", "message": "Scroll messages only in the lower part of the screen (Sch III (D)(12))",
      "when": { "in": [{ "ptr": "/command/kind" }, ["ticker", "marquee"]] },
      "rule": { "gte": [{ "ptr": "/placed/y" }, 0.66] } }
  ],
  "tests": ["conformance/vectors/compliance/in-trai-sch3/*"],
  "evidence": ["proofs", "schedule-report", "config-dump", "screenshots"] }
```

With `compliance.strict: true`, a guard violation at `create()` is fatal (`7001`); otherwise it is a warning. Guards are re-checked on every configuration change ([§S4.2](S04-configuration.md#s42-precedence-lowest--highest)).

**Guard language** (normative). A guard is `{ id, target, rule, when?, platforms?, message }`. `target` selects the document the rule reads:
- `config` — the merged configuration, checked at `create()` and after every change ([§S4.2](S04-configuration.md#s42-precedence-lowest--highest)).
- `runtime` — `{ "config": <merged config>, "platform", "family", "formFactor", "overlayScope": <scope actually achieved>, "capabilities": [<capability flags present, §S5>], "plugins": [<registered plugin IDs>] }`, checked at `create()` after the capability probe and whenever one of these values changes.
- `overlay` — `{ "command": <overlay command>, "placed": <its placed rectangle, normalised as in §S7.8> }`, checked for every instance after placement. A failing overlay guard rejects the instance with `6004 OVERLAY_INVALID` (reason = guard `id`) under `strict`, or logs a warning otherwise.

A guard applies only on the listed `platforms` (all when absent) and, for `overlay`, only when `when` evaluates to true. Expressions are JSON: literals (numbers, strings, booleans, `null`, arrays of literals); `{"ptr": "<JSON Pointer>"}` reads the target document (a missing value is `undefined`); `{"exists": "<JSON Pointer>"}`; arithmetic `add`, `sub`, `mul`, `min`, `max` (arrays of numbers); comparisons `eq`, `ne` (deep JSON equality) and `lt`, `lte`, `gt`, `gte` (numbers only); logic `and`, `or` (arrays), `not` (one operand); sets `in` (`[value, array]`), `contains` (`[array, value]`), `subset` (`[array, array]`); `count` (`[array or object]` → number of elements or members). Any operand that is `undefined` or of the wrong type makes the comparison false, so a guard over a missing or mistyped value fails closed. Implementations evaluate the language with a small interpreter; no other expression syntax exists. Precisely: `and` is true only when every operand is `true`; `or` is true when at least one operand is `true` (other operands are ignored); `not` of anything other than a boolean is false; arithmetic over a non-number, and `count` over something that is not an array or object, yield `undefined`; `exists` is true for a present `null`. Version 1 has no quantifier over arrays, so a guard addresses array elements by index (`/drm/outputPolicy/hdcpByHeight/0/hdcp`); `any`/`all` operators may come in a later minor version. Profiles never relax each other's locks; conflicting presets resolve to the stricter value and are reported in `capability_report`. Each profile names who carries the legal duty — most rules bind operators, CAS/DRM vendors or broadcasters, not app publishers — and the platforms where it is achievable.

| Profile ID | Scope |
|---|---|
| `in-trai-sch3` | India cable/DTH/HITS/IPTV with CAS ([§S18.1](#s181-india--trai-schedule-iii-in-trai-sch3)) |
| `in-trai-sch10` | India IPTV with DRM ([§S18.2](#s182-india--trai-schedule-x-iptv-with-drm-in-trai-sch10)) |
| `in-it-rules-2021` | India OTT publishers ([§S18.3](#s183-india--it-rules-2021-digital-media-code-in-it-rules-2021)) |
| `in-mib-ott-a11y-2026` | India OTT accessibility ([§S18.4](#s184-india--mib-ott-accessibility-guidelines-6-feb-2026-in-mib-ott-a11y-2026)) |
| `in-dpdp` | India personal data, plus the TV Ratings Policy 2026 analytics flags ([§S18.5](#s185-india--dpdp-and-audience-measurement-in-dpdp)) |
| `kr-broadcast`, `kr-ott` | South Korea ([§S18.6](#s186-south-korea-kr-broadcast-kr-ott)) |
| `jp-arib`, `jp-iptvfj` | Japan ([§S18.7](#s187-japan-jp-arib-jp-iptvfj)) |
| `cn-nrta-iptv`, `cn-ott-licensee`, `cn-minor-mode` | China ([§S18.8](#s188-china-cn-nrta-iptv-cn-ott-licensee-cn-minor-mode)) |
| `us-fcc-captions`, `us-cvaa-ui`, `us-eas`, `us-calm`, `us-vppa`, `us-coppa`, `us-ada-508` | United States ([§S18.9](#s189-united-states)) |
| `eu-eaa`, `eu-avmsd`, `eu-gdpr`, `eu-cra`, `uk-ofcom` | Europe and UK ([§S18.10](#s1810-europe-and-uk)) |
| `movielabs-ecp`, `hbbtv`, `br-tv3` | Industry and other ([§S18.11](#s1811-industry-and-other-regions)) |

## S18.1 India — TRAI Schedule III (`in-trai-sch3`)

Binds distributors and their CAS/SMS/STBs. Meaningful on operator STB builds (LINUX, ANDROIDTV). Clause numbers follow the consolidated 2017 Regulations as amended in 2019; G4 re-checks them against the Gazette, including the 2026 Seventh Amendment.

| Clause | Requirement (paraphrased) | Implementation | Test / evidence |
|---|---|---|---|
| (C)(2), (3), (14), (21) | CAS and SMS log every command; unedited data kept ≥ 2 years | proofs + command acks to the compliance sink; hash-chained storage in BE-4, kept 3 years | `trai3-log-*`; export |
| (C)(4), (5), (9) | activation/deactivation only through the SMS | no local entitlement; `device.block`/`unblock` only by signed command | `trai3-activation` |
| (C)(13), (15) | blacklisted STB/VC cannot be redeployed | persistent `device.block` surviving reboot and reinstall; hardware-bound device ID | `trai3-blacklist` |
| (D)(1), (10); (E)(7) | fingerprinting at regular intervals; global and per-STB; messaging global/group/individual | local schedule + EMM-class targeting (`all`, `groups`, `devices`) | `trai3-targeting` |
| (D)(2) | visible and covert fingerprinting (STBs deployed after the 2019 amendment) | `visibility: overt` and `covert` (`dot-pattern` or vendor) | `trai3-covert` + `op-cli fingerprint detect` |
| (C)(7), (D)(3) | fingerprinting cannot be invalidated by any device or software | system-scope overlay plane, tamper detection, capture detection | `trai3-tamper` |
| (D)(4), (5), (13) | not removable by any remote key; on the top-most layer; never disabled | fingerprint layer on top ([§S7.6](S07-overlays.md#s76-overlay-host-scopes-and-z-order)); key events never dismiss it; `/overlays/fingerprint/enabled` locked true | `trai3-keys` (every key pressed, as auditors do), `trai3-zorder` |
| (D)(6), (9) | identifies the unique STB/VC number with enough characters | template `${device.idShort}` or `${subscriber.vc}`; `minChars` ≥ 8 | `trai3-payload` |
| (D)(7) | shown in all scenarios: menu, EPG, settings, blank screen, games | `overlays.host.scope: system` (RDKShell `setTopmost`; privileged Android overlay); `persistAcrossUi`; host reports screens via `setAppScreen` | `trai3-allscreens` with a screenshot per screen |
| (D)(8) | location, font colour and background colour changeable from the head end; random positions | command fields `layout.*`, `style.color`, `style.background.color`; `mode: random` | `trai3-headend-style` |
| (D)(11) | overt fingerprint displayed without altering time, location, duration or frequency | [§S7.7](S07-overlays.md#s77-scheduler) rule 6; no client throttling; timestamped proofs with rects | `trai3-fidelity` |
| (D)(12) | scroll messages only in the lower part of the screen | guard: `ticker`/`marquee` regions start at y ≥ 66 % | `trai3-scroll-region` |
| (D)(14); 7th Amendment 2026 | network logo inserted at the encoder only; a seeker operator's logo via STB/middleware, preferably ≤ 2 logos on screen | `image` overlay "network-logo" (position, opacity); warning when more than 2 logo overlays are active | `trai3-logo` |
| (E)(3) | ECM-based and EMM-based fingerprinting | in-band (`scope: content`) and command (`scope: global`), or the CAS bridge | `trai3-ecm`, `trai3-emm` |
| (E)(5), (6), (8) | head-end messages of ≥ 120 characters; forced messaging including forced fingerprint display | OSD up to 512 characters with Indic shaping; `forced-message`; immediate fingerprints via `overlay.show` | `trai3-osd-120`, `trai3-forced` |
| (E)(10), (11); (C)(6) | OTA upgrade; copy protection on recording STBs | platform OTA (outside the player); encrypted recordings (LINUX-8) | — |
| Sch IX A(4) | deactivated subscribers still receive messages about pending dues | command channel and OSD work without entitlement and while blocked | `trai9-dues` |
| Sch IX A(7) | the OTT app gets no access to linear channels | operator builds separate the linear CAS path from OTT apps; per-app `security.allowedHosts` | operator test |
| Sch IX A(12)(a) | STB/VC information with date, time and distributor name/logo | "Device info" screen ([§S14.6](S14-ui-and-theming.md#s146-built-in-screens)) | screenshot |
| Audit Manual (10 Mar 2026); annual audits (7th Amendment) | auditors trigger fingerprints and press every key | **audit mode** (`diagnostics.set {auditMode: true}`): on-demand test fingerprint/OSD, export of render logs, screenshots and config dump | evidence bundle |

Preset: fingerprint enabled and locked; `intervalSec` 600 with `jitterSec` 0 (guard: `intervalSec + jitterSec ≤ 600`); `minChars` 8; `tamperPolicy.action: blackout`; `overlays.host.scope: system` (guard on STB platforms); `unrenderableSurface: prevent`; `security.screenCapture: block`. The 600-second ceiling is a project choice: Schedule III requires fingerprinting "at regular intervals" without a number, while Schedule X Table 3 #14 sets at least one fingerprint every ten minutes; the profile applies the Schedule X figure to Schedule III as well, and an operator who needs a different interval forks the profile.

Operator STB configuration (a fixture; it passes every guard — both boundary values 600 + 0 and, in the OTT example of [§S4.7](S04-configuration.md#s47-complete-reference-configuration-jsonc-for-documentation-the-real-file-is-strict-json), 540 + 60 are tested, as is a rejected runtime override):

```jsonc
{
  "$schema": "https://openplayer.dev/schemas/config/v1.json",
  "version": 1,
  "app": { "id": "in.example.dpo.stb", "name": "Example DPO", "version": "1.0.0", "tenantId": "example-dpo" },
  "identity": { "deviceId": { "source": "platform", "persist": true }, "hash": "server" },
  "security": {
    "trustedKeys": [{ "id": "root-2026", "kid": "root-2026", "alg": "EdDSA", "crv": "Ed25519", "x": "<base64url public key>" }],
    "keysetUrl": "https://config.example-dpo.in/v1/keyset.jws",
    "lockedKeys": ["/overlays/host/scope", "/commands/requireSignature"],
    "screenCapture": "block", "onCapture": "blackout", "allowedHosts": ["*.example-dpo.in"]
  },
  "overlays": {
    "host": { "scope": "system" },
    "fingerprint": { "enabled": true, "template": "${subscriber.vc}", "minChars": 8,
                     "schedule": { "intervalSec": 600, "durationSec": 10, "jitterSec": 0, "initialDelaySec": 0 },
                     "layout": { "mode": "random", "hopIntervalSec": 0 },
                     "covert": { "enabled": true, "method": "dot-pattern", "alpha": 0.05 },
                     "tamperPolicy": { "action": "blackout", "graceMs": 2000 } },
    "unrenderableSurface": "prevent"
  },
  "commands": { "enabled": true, "requireSignature": true,
                "transports": [{ "type": "websocket", "url": "wss://cmd.example-dpo.in/v1/connect", "headers": { "Authorization": "Bearer ${token:cmd}" } },
                               { "type": "poll", "url": "https://cmd.example-dpo.in/v1/poll", "headers": { "Authorization": "Bearer ${token:cmd}" }, "intervalSec": 60 }],
                "ackUrl": "https://cmd.example-dpo.in/v1/acks" },
  "drm": { "preferred": { "default": ["opencdm"] },
           "keySystems": { "opencdm": { "keySystem": "com.widevine.alpha", "licenseUrl": "https://license.example-dpo.in/widevine" } },
           "casBridge": { "enabled": true, "vendor": "custom" } },
  "analytics": { "sinks": [{ "id": "compliance", "type": "http", "purpose": "compliance", "url": "https://compliance.example-dpo.in/v1/proofs",
                             "events": ["*"], "critical": true, "headers": { "Authorization": "Bearer ${token:compliance}" } }] },
  "ads": { "enabled": false },
  "liveTv": { "multicast": { "enabled": true, "igmpVersion": 3, "fec": true } },
  "compliance": { "profiles": ["in-trai-sch3"], "strict": true }
}
```

## S18.2 India — TRAI Schedule X, IPTV with DRM (`in-trai-sch10`)

All of [§S18.1](#s181-india--trai-schedule-iii-in-trai-sch3) applies to the "STB/unique consumer subscription", plus:

| Item | Requirement (paraphrased) | Implementation |
|---|---|---|
| Table 3 #13 | DRM enables forensic watermarking per STB/subscription | A/B edge watermarking or a client watermark plugin (plugin ID `client-watermark`, [§S6.11](S06-drm.md#s611-forensic-watermarking-hooks)) required; guard fails without one |
| Table 3 #14 | at least one fingerprint every 10 minutes, 24×7×365; schedule report for broadcasters | the local schedule is a floor even when no commands arrive; BE-4 schedule report |
| Table 2 #18 | OTT apps and browsers get no access to linear channels | linear sources only on the managed network (`security.allowedHosts`) |
| Table 2 #26–27 | unique license keys with rotation; fresh encrypted keys on every channel change | `drm.sessionPool.reuseAcrossChannels: false` ([§S6.6](S06-drm.md#s66-sessions-preloading-and-renewal)); key rotation in packaging (BE-7) |
| Table 2 #31 and related | no editing, sharing or mirroring; screenshots and recording blocked where feasible; geo-blocking; recordings expire | `security.screenCapture: block`; casting, AirPlay and mirroring disabled; geo checks server-side |
| Table 2 #35 | DRM must not interfere with fingerprinting | overlays tested above the secure video plane on every STB model |
| Table 2 #38 | devices verifiably in India (IP + service address); single-device lock by MAC; proxies and anonymisers blocked | client reports MAC (STB) and network info to license/heartbeat servers; enforcement server-side |
| Table 2 #41–42 | no inserted content, ads included, except consumer ticker messages; copyright and trademark information never removed | `ads.enabled` locked false on linear; non-fingerprint overlays avoid `overlays.protectedRegions` (channel-logo areas) |
| Table 4 #16, 18, 20, 21 | no app downloads or Play Store on the IPTV network; unalterable logs; no linear channels over the internet | operator "closed IPTV" build profiles (ANDROIDTV-7, LINUX-7); append-only logs |
| Logs | retained ≥ 3 years | BE-4 retention |

The DRM-based DAS audit manual (draft Oct 2026) is tracked in G4; its procedures become `trai10-*` vectors when final.

## S18.3 India — IT Rules 2021, digital media code (`in-it-rules-2021`)

- Ratings `U`, `U/A 7+`, `U/A 13+`, `U/A 16+`, `A` (rating system `in-itr-2021`, values `U`, `UA7`, `UA13`, `UA16`, `A`) with content descriptors and viewer advisory shown at the beginning of every programme → `rating-card` at start.
- Access control: parental PIN for `U/A 13+` and above; "reliable age verification" for `A` via the host (`parental.ageVerification: host`); kids profiles.
- MIB advisories (2024; 19 Feb 2025): ratings also on trailers, teasers and autoplay previews → rating badge on preview players.

## S18.4 India — MIB OTT accessibility guidelines, 6 Feb 2026 (`in-mib-ott-a11y-2026`)

New content within 36 months needs at least one hearing feature (closed or open captions, or Indian Sign Language) and audio description; CC/AD/ISL indicators including on trailers; apps compatible with assistive technologies; an accessibility conformance report, then quarterly reports. Exempt: live and deferred-live, audio-only, standalone content ≤ 10 minutes. Player support: [§S15.1](S15-accessibility.md#s151-captions-and-subtitles)–[S15.5](S15-accessibility.md#s155-sign-language) (ISL as synchronised picture-in-picture), badges, ACR ([§S15.10](S15-accessibility.md#s1510-reporting)), usage reports (BE-5).

## S18.5 India — DPDP and audience measurement (`in-dpdp`)

- DPDP: notice and consent (host CMP or registered consent managers); kids mode under 18; security safeguards and logs kept ≥ 1 year; breach runbook (detailed report within 72 h); erasure when the purpose ends.
- MIB TV Ratings Policy 2026: landing-page/auto-tune viewing is excluded from ratings → `zap.method` values `boot` and `landing` and `heartbeat.auto_tuned: true`; anonymised return-path exports (BE-5).

## S18.6 South Korea (`kr-broadcast`, `kr-ott`)

Regulator: Korea Media and Communications Commission (KMCC, since 1 Oct 2025). No regulatory fingerprinting mandate was found; obligations cover ratings, disability access and disaster broadcasting.

| Area | Rule | Implementation |
|---|---|---|
| Rating symbol (Broadcasting Act art. 33; rating display rules art. 5; IPTV Act art. 21) | white-bordered yellow circle with a black numeral in an upper corner; ≥ 1/20 of the screen diagonal; semi-transparent; ≥ 30 s at programme start, every 10 min, and after a mid-programme ad break; 19+ shown continuously; no symbol for "All" | `ratingCard`: `style: kr-circle`, `durationSec: 30`, `repeatEveryMin: 10`, `afterAdBreak: true`, `continuousRatings: ["19"]`, `sizeDiagonalFraction: 0.05`, `position: top-right` (for VOD, catch-up and platform-inserted overlays; linear broadcasters burn it in) |
| OTT self-rating (Film & Video Products Act art. 50-2, 2023) | designated OTT operators rate their own content | rating metadata and display; 19+ needs identity/age check by the host |
| Disability broadcasting (Broadcasting Act art. 69; KMCC notice 2026-19) | CC/AD/KSL quotas for broadcasters; OTT "effort" duty from 2026 | caption styling incl. line spacing and position; AD selection; **smart KSL**: sign video resizable, movable, removable ([§S15.5](S15-accessibility.md#s155-sign-language)) |
| Disaster broadcasting (Framework Act art. 40) | immediate disaster information; English captions; on IPTV, disaster captions must not overlap other captions; KSL (2026 amendment) | `emergency` overlay with captions moved clear of the banner; multilingual text; optional KSL window |
| Privacy (IPTV Act art. 16; PIPA) | protect viewing data; guardian consent under 14 | [§S17](S17-privacy.md) |
| Accessibility (KWCAG 2.2; mobile app guideline 2.0) | mandatory for public bodies; Disability Discrimination Act more widely | [§S15.8](S15-accessibility.md#s158-default-ui-conformance-wcag-22-aa) |
| CAS (TTA XCAS TTAK.KO-07.0079; DCAS) | exchangeable/downloadable CAS clients | CAS bridge ([§S6.10](S06-drm.md#s610-cas-bridge-operator-stbs)) |

## S18.7 Japan (`jp-arib`, `jp-iptvfj`)

No regulatory fingerprinting or OSD mandates; obligations sit with broadcasters (MIC accessibility targets to FY2027: captions on all target programmes, AD ≥ 15 %, sign language ≥ 15 min/week on average). Player support: ARIB STD-B24 captions (with DRCS glyphs) and ARIB-TTML (STD-B62) through a plugin; AD as secondary audio; IPTV Forum Japan specifications for IP re-broadcast (STD-0005 v1.6: service identical to terrestrial) with Marlin DRM (`marlin` plugin); Hybridcast HTML5 (STD-0013) through TVWEB; emergency warnings (EWBS) mapped to `emergency.alert` where an operator relays them; viewing history consent-gated per MIC's viewer-data guideline.

## S18.8 China (`cn-nrta-iptv`, `cn-ott-licensee`, `cn-minor-mode`)

Only licensed integrated-control platforms and OTT licensees may operate; the project supplies an SDK that licensees integrate.

| Area | Rule | Implementation |
|---|---|---|
| DRM | ChinaDRM GY/T 277-2019: SM2/SM3/SM4; CENC scheme types `sm4c`, `sm4s`; PSSH system ID `3d5e6d35-…`; descriptor in the TS PMT; client levels software, hardware, enhanced hardware (with forensic watermarking) | `chinadrm` plugin with a certified vendor CDM; parsers accept `sm4c`/`sm4s` and the PMT descriptor |
| IPTV operation (NRTA provisions in force 27 Nov 2026; terminal standards 2023) | boot straight to full-screen live; no boot ads; user can choose the boot mode; one-key switch to live; clear fee labels; short boot time | `liveTv.bootToLive: true`; `ads.rules.noBootPreroll: true`; live-key mapping; fee badges from EPG metadata; first frame ≤ 1.5 s after app start |
| OTT licensees (2011 Doc 181) | the platform links only approved content platforms; each terminal bound to one licensee with a client number | `security.allowedHosts`; no free URL entry in samples; licensee ID in `app.tenantId` |
| Minors (CAC minor-mode guidelines 2024) | device-level time limits, age tiers, parental verification to exit | `cn-minor-mode`: daily limit, kids mode, PIN to exit (catalogue filtering by the host) |
| Data | PIPL, local storage | in-country BE deployment; sinks restricted to Chinese endpoints |

## S18.9 United States

| Profile | Rule | Implementation |
|---|---|---|
| `us-fcc-captions` | IP closed captioning (47 CFR §79.4); apparatus caption display (§79.103(c)(1)–(11)); "readily accessible" caption settings for devices from 17 Aug 2026 | [§S15.1](S15-accessibility.md#s151-captions-and-subtitles)–[S15.3](S15-accessibility.md#s153-following-system-caption-settings); captions passed through from every source; one vector per (c) item |
| `us-cvaa-ui` | §79.107–79.109: accessible user interfaces and navigation devices; captions and video description activated by a mechanism comparable to a button | first-level CC/AD controls; screen-reader support; remote `CAPTIONS` key mapped |
| `us-eas` | EAS for MVPDs (§11.51), binding cable/IPTV operators | `emergency.alert` (crawl, tone, optional force-tune); CAP relay from the operator's EAS equipment to the command channel (BE-2) |
| `us-calm` | CALM Act (§76.607, ATSC A/85) for commercials | ad loudness attenuation ([§S9.7](S09-ads.md#s97-loudness)); loud-ad detector ([§S10.11](S10-analytics.md#s1011-unconventional-analytics-catalogue) #6) |
| `us-vppa`, `us-coppa` | [§S17.3](S17-privacy.md#s173-video-privacy-us-vppa), [§S17.4](S17-privacy.md#s174-children) | |
| `us-ada-508` | ADA Title II web rule (WCAG 2.1 AA; compliance dates per the current DOJ schedule, re-checked in G4); Section 508 (WCAG 2.0 AA) | [§S15.8](S15-accessibility.md#s158-default-ui-conformance-wcag-22-aa) (WCAG 2.2 AA exceeds both) |

## S18.10 Europe and UK

| Profile | Rule | Implementation |
|---|---|---|
| `eu-eaa` | European Accessibility Act (since 28 Jun 2025) for audiovisual access services and their players; EN 301 549 V3.2.1 (V4.1.1 from 2026) clause 7 | [§S15](S15-accessibility.md); ACR per release |
| `eu-avmsd` | AVMSD art. 7 (accessibility), art. 6a/28b (minors: ratings, parental controls) | rating cards, parental PIN, kids mode |
| `eu-gdpr` | GDPR, ePrivacy art. 5(3) | [§S17](S17-privacy.md) |
| `eu-cra` | Cyber Resilience Act | [§S16.9](S16-security.md#s169-supply-chain-and-vulnerability-handling) |
| `uk-ofcom` | Media Act 2024 (on-demand accessibility duties phased in by Ofcom; PSB prominence) | captions/AD/signing; analytics #17 reports |

EMFA art. 20 gives users the right to change device defaults: operator launcher builds must not lock settings beyond what an active profile requires.

## S18.11 Industry and other regions

- `movielabs-ecp` (Enhanced Content Protection v1.4, UHD/HDR and early-window titles): hardware root of trust (Widevine L1, PlayReady SL3000, FairPlay), HDCP 2.2+ for UHD, forensic watermarking, revocation, separate keys per track and resolution → DRM caps ([§S6.5](S06-drm.md#s65-key-status-and-output-policy)), watermarking and attestation required.
- `hbbtv`: HbbTV 2.0.x conformance for the TVWEB HbbTV/OpApp profiles (HbbTV test suite).
- `br-tv3`: Brazil TV 3.0 (app-oriented broadcast, VVC video, MPEG-H audio): capability flags and codec preferences; full support in G6.
