# OpenPlayer plan audit

Reviewed 20 December 2026 against [plan.md](plan.md), Draft 1.0, dated 18 December 2026. Line numbers refer to that draft.

**Decision — revise before approving implementation as written.** The architecture is a useful starting point. Keep the native adapters, shared schemas, conformance runner and real-device testing. The first work I would approve is a limited feasibility phase. The specification still allows different teams to produce incompatible behavior, and the schedule leaves required launch work unassigned.

## Five blockers to resolve first

### 1. The production example fails its own profile

[Lines 588, 632, 761](plan.md#L632) · [918](plan.md#L918) · [2243–2249](plan.md#L2243) · [2292](plan.md#L2292)

The example enables strict `in-trai-sch3`. Its 600-second fingerprint interval plus 60 seconds of jitter permits a 660-second gap. The profile caps the sum at 600 and treats a violation as fatal at creation. The example also offers PlayReady level `150`, which §S6.3 rejects under every profile. The preset and main config disagree about overlay scope and the tamper response. The lock rules at lines 454–468 leave the main document free to override the preset.

**Fix and test.** Supply separate, runnable web and operator examples. For the strict example use 600 seconds with zero jitter or 540 with 60, remove `150`, and validate the final merged config against the profile on creation and every later update. Test both boundary values, a permitted update and a rejected override. Label the 600-second limit as a project choice for Schedule III. The [TRAI consolidated regulations, Schedule III(D) and Schedule X Table 3](https://www.trai.gov.in/sites/default/files/2026-03/CR_16032026.pdf) distinguish regular intervals from the explicit ten-minute capability in Schedule X.

### 2. Command verification leaves ordering and authority ambiguous

[Lines 1623–1643](plan.md#L1623) · [1652–1657](plan.md#L1652) · [2104–2108](plan.md#L2104) · [2666–2667](plan.md#L2666)

The verifier accepts a higher sequence **or** an ID absent from a finite cache. An older, still-valid command can therefore execute after its ID is evicted. The envelope has `notBefore`, yet the time check omits it. Sequence checks are per issuer while resume and polling send a single cursor. Key names distinguish configuration, command and overlay signers, but the verification rules do not bind a key to a tenant, issuer, purpose and allowed actions.

**Fix and test.** Define a durable ordering rule per command stream, a separate transport cursor if needed, and how to recover gaps without repeating side effects. Enforce both time bounds and signer permissions before dispatch. Make force-tune, block, diagnostics uploads and policy changes require explicit authority. Test restarts, duplicate deliveries across transports, delayed commands, wrong-tenant signatures, revoked keys and early delivery. Enforce operator permissions at each backend endpoint as well as in the console. [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)

### 3. The privacy rules and outbound examples disagree

[Lines 549, 676, 697–714, 751](plan.md#L549) · [1287–1300](plan.md#L1287) · [1561](plan.md#L1561) · [2190–2225](plan.md#L2190)

Resume and lineup URLs put user and subscriber IDs in paths. The proposed linter only checks query strings. The ad request derives an identifier from the security device ID. A wildcard analytics sink can also receive compliance events containing device, subscriber and content fields. The draft permits some events without analytics consent, yet gives no field-level rule reconciling those proofs with the instruction to omit user identifiers. It also leaves queued data on consent withdrawal unspecified.

**Fix and test.** Use authenticated account endpoints without IDs in the path. Define a field allowlist per purpose and destination, isolate operator evidence from general analytics, and apply consent before capture, persistence and replay. Test denied consent, withdrawal while offline, account changes, kids mode and third-party sinks by inspecting requests, queues and redacted logs.

### 4. The release criteria lack scheduled prerequisites

[Lines 2595–2646](plan.md#L2595) · [2714–2721](plan.md#L2714) · [3022–3052](plan.md#L3022)

| Dependency | Conflict | Schedule correction |
|---|---|---|
| G1 web DRM | P2 requires ClearKey vectors against BE-6 (line 1044). BE-6 starts in G2. | Move a minimal license fixture into G1 and identify which tests require the partner lab. |
| G2 operator pilot | The staging pilot uses the Schedule III profile before the STB teams implement P7 profile enforcement and audit mode in G3. | Bring the pilot's required P7 controls forward or label this an integration rehearsal and schedule a later compliance pilot. |
| Production experience | G5 requires two production pilots running for 30 days. The schedule only identifies one staging pilot. | Assign both pilots, entry criteria, monitoring, rollback and owners. For 3 July 2028 GA, both must start by 3 June at the latest, with no contingency. |
| Release approval | The Gantt places GA on 3 July 2028 and the end of G4 on 30 August, 58 days later. G3 requires submissions while P9 includes certification. | Separate mandatory Tier-1 approvals, security, accessibility and legal reviews from later work. Link the launch milestone to completed prerequisites. |

### 5. The pass rate is ambiguous and the example test is incomplete

[Lines 67, 163–171](plan.md#L163) · [2403–2446](plan.md#L2403) · [2471](plan.md#L2471) · [2697–2704](plan.md#L2697) · [3111](plan.md#L3111)

Tier 1 must pass 100% of vectors. The runner skips tests when a device lacks a capability, and the lab can quarantine failures. There is no agreed denominator. The sample advances to 61 seconds, takes a screenshot and expects a completed ten-second display and a hide event. If the first display begins at 60 seconds, the final assertion needs at least 70 seconds. The first trigger and test random-number sequence are unspecified.

**Fix and test.** Publish a required capability matrix per platform, engine and profile. Missing required capabilities, skipped required tests and quarantined required failures should block release. Report optional coverage separately. Specify the first trigger, capture at 61 seconds, advance past 70 seconds and then check the proof. Supply deterministic test draws and layout inputs. Keep production randomness independent.

## Technical corrections before the relevant phase

| Area and plan lines | Finding and recommended change |
|---|---|
| Playback lifecycle, 207, 319–322, 409–446, 548 | The load flow reaches playing even with autoplay off. The diagram shows destruction only from idle and unload only from ended. Specify when `load()` resolves, what happens on replacement or cancellation, and how late engine events are discarded. Test load without play, unload during startup, destroy during playback and pause during buffering. |
| Analytics math, 424–425, 1513–1526, 1534 | A paused seek can complete without entering playing. Measure its completion separately from time to resume. Normal 2× playback exceeds the 1.5× discontinuity threshold. Adjust for playback rate. Define the QoE score for one bitrate rung, where the logarithmic denominator is zero. Report any unobserved tail after a lost heartbeat as unknown. |
| DRM selection, 584–604, 893–901, 916–919 | The loop assumes an iterable robustness list. Widevine supplies separate audio and video lists, while FairPlay and ClearKey supply none. The probe cache omits the encryption scheme and session type. Specify normalized candidates and test temporary versus persistent sessions and both encryption schemes. |
| Android packaging, 886, 2463, 2820–2833 | The recommendation reserves `cenc` alternatives for older PlayReady TVs, yet Android 7.0 is Tier 1. [Media3's DRM table](https://developer.android.com/media/media3/exoplayer/drm) puts Widevine `cbcs` at API 25 and ClearKey on DASH `cenc`. Include a Widevine `cenc` path on API 24 and scope ClearKey vectors by capability. |
| Apple protection, 868, 930, 1044, 2885, 2891 | The Apple P2 row counts HLS AES-128 as ClearKey. The [W3C Clear Key protocol](https://www.w3.org/TR/encrypted-media/#clear-key) and [HLS key delivery](https://www.rfc-editor.org/rfc/rfc8216.html#section-4.3.2.4) have different signaling and key exchanges. Track them separately and specify the later DASH engine's actual supported vectors. |
| Android command delivery, 655, 1626–1629, 2834 | The sample polls every 60 seconds. [Periodic WorkManager jobs](https://developer.android.com/reference/androidx/work/PeriodicWorkRequest) have a 15-minute minimum. Use an active connection or foreground timer during playback and define separate background delivery expectations. |
| Web analytics delivery, 697–700, 1287, 1544–1549, 2744 | [Beacon](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon) cannot set the required custom headers or report server acknowledgments. [Fetch keepalive](https://fetch.spec.whatwg.org/#http-network-or-cache-fetch) shares a 64 KiB in-flight limit. Persist first, send small batches, retain unacknowledged IDs and test deduplication after reload. Specify what happens when only critical records remain in a full queue or a proof gets HTTP 400. |
| Operator evidence, 1198–1213, 1287, 2277–2281, 2861–2865 | Generic scope fallback, relocation and background suspension conflict with strict operator requirements. [Android application overlays](https://developer.android.com/reference/android/view/WindowManager.LayoutParams#TYPE_APPLICATION_OVERLAY) can sit below system windows. Require verified privileged rendering on each supported firmware. Test menu, EPG, system UI, backgrounding and loss of privilege. Record failed coverage explicitly. |
| Backend contract, 657, 1667, 2667 | The client example posts to `/v1/ack` while BE-2 offers `/v1/acks`. Use the same default path and add an end-to-end acknowledgment test. |
| Tooling, 2172, 2952–2954, 3122 | “CodeQL for all languages” leaves BrightScript uncovered under [GitHub's supported languages](https://docs.github.com/en/code-security/concepts/code-scanning/codeql/codeql-code-scanning). Assign a supported analyzer or explicit review and test procedure to each uncovered language. |

## Document verification

- **Examples.** Both JSON blocks and seven of eight JSONC blocks parsed after stripping comments while preserving quoted URLs. The block at [479–487](plan.md#L479) is a property fragment. Wrap it in braces or explicitly label it as a fragment. Syntax validation does not establish schema validity. The schemas are G0 deliverables.
- **References.** The 119 distinct internal section IDs found after `§` resolve to headings. Statutory section numbers were excluded. The referenced R1 rows exist. The error catalog contains 96 unique numbers and 96 unique names. The example `WEB-3.4` on line 20 is implicit in the shared P3 task list. Give tasks explicit IDs if links are to be checked automatically.
- **Tables.** Sixteen rows have excess unescaped delimiters at lines 375, 385, 824, 827, 828, 830, 883, 1486–1488, 1494–1495, 1527, 1654, 1658 and 2444. Escape literal pipes even inside code spans. [GitHub Flavored Markdown](https://github.github.com/gfm/#tables-extension-) discards excess cells.
- **Diagrams.** Both Mermaid blocks passed a grammar check. The Gantt dates were evaluated. The local browser preview was unreachable, so visual rendering remains unverified.
- **Scope.** Only the plan was present at review time. No implementation, original requirements brief or separately approved plan was available for comparison. I spot-checked selected primary sources. Regulatory applicability, certification, hardware behavior, vendor access and staffing remain unverified.

## Recommended approval sequence

1. **Before freezing the schemas**, reconcile the strict examples, command rules, privacy rules, lifecycle and capability matrix. Make each example a positive or negative fixture with one expected outcome.
2. **Before expanding to all platforms**, prove one path on web with the proposed Shaka adapter and one operator device. Demonstrate protected playback, a signed targeted overlay, acknowledged evidence, recovery after disconnection and a denied-consent run. Include a device that lacks a required capability and verify the recorded outcome.
3. **Before committing to GA**, estimate the work for each team in lines 3054–3069, name pilot owners, budget for hardware and vendor access, and add launch dependencies to the Gantt. Treat the custom web engine's promotion as a separate decision after parity and performance tests. Keep the full platform roadmap available for later milestones.
