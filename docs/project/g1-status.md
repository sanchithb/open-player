# G1 status (2026-12-24)

Phase G1 ("Spec 1.0-beta and reference implementation", plan.md Part IV) as built in this repository so far. G0 is summarised in [g0-status.md](g0-status.md).

## Tasks

| Task | Status | Where |
|---|---|---|
| G1.1 WEB-1: core player facade, browser services, Shaka and native-video engines | done: DASH, HLS (fMP4 and TS) and progressive MP4 play in Chromium, Firefox and WebKit; DRM, overlays, analytics, ads and the UI raise `9002` naming the phase that adds them | `packages/js/core`, `packages/js/web`, `packages/js/engine-shaka`, `packages/js/engine-native` |
| G1.1 WEB-2: DRM (ClearKey through the licence fixture first) | not started | — |
| G1.1 WEB-3: overlays and commands in the page | not started (the overlay scheduler and layout from G0 run in every agent; the DOM host does not exist yet) | — |
| G1.2 ANDROID-1 | started: the Kotlin reference core and a plain-JVM conformance agent match the TypeScript reference on every vector both can run; the Media3 engine and the Android app agent are not started | `packages/android/core`, `packages/android/conformance-agent-jvm` |
| G1.2 APPLE-1 | not started | — |
| G1.3 DRM vendor presets | not started (needs the sandbox accounts of G0.14) | [issues/g0.14-drm-and-store-accounts.md](issues/g0.14-drm-and-store-accounts.md) |
| G1.4 BE-7 test streams | partly done: synthetic, licence-free streams (DASH, HLS fMP4 and TS, progressive, ClearKey `cenc`, HLS AES-128, thumbnails) and a local media server with fault injection, request log, ClearKey licence and key fixtures | `tools/test-streams` |
| G1.4 BE-1, BE-3 | not started | — |
| G1.5 Spec 1.0-beta freeze | not started; the specification decisions taken so far are plan.md Appendix C rows C24–C28 | `plan.md` |

## Conformance

77 vectors. A vector is `not-applicable` when the agent lacks a capability its matrix marks optional (§S19.1).

| Agent | Passed | Failed | Not applicable | Notes |
|---|---|---|---|---|
| Node reference agent (`conformance/agents/stub-node`) | 53 | 0 | 24 | scripted engine only: real-playback vectors do not apply |
| JVM reference agent (Kotlin core) | 53 | 0 | 24 | same vectors as the Node agent; its harness messages match the Node agent's |
| Web agent, Chromium 161 | 77 | 0 | 0 | |
| Web agent, Firefox 162 | 76 | 0 | 1 | no native HLS |
| Web agent, WebKit 27 (Playwright, Windows) | 57 | 0 | 20 | Playwright's WebKit on Windows has no MediaSource and no native HLS |

Run them with `task conformance:e2e`, `task android:e2e:jvm` and `task conformance:e2e:web`; `conformance/README.md` in the repository explains each run.

Exit criteria of G1 (plan.md Part IV): at least 300 vectors (77 now); WEB passes all of them (met for the current set); ANDROID and APPLE pass the P1 vectors (not yet); `spec-1.0-beta` tagged (not yet).

## Specification decisions taken in G1

| Row | Subject |
|---|---|
| C24 | Synthetic test streams, `local:` catalogue URLs, fault injection, the ClearKey licence fixture |
| C25 | WEB-1: engine contract details, format detection, track selection, auto-retry and muted autoplay, logger and remote-config details, the `shaka:` error namespace, web device detection |
| C26 | Kotlin parity: JSON member order carries no meaning (JCS order), `format` is an annotation in packages, a rejected call carries its own session, harness rules |
| C27 | Browser agent: real-media vector rules, capability names, `$result` and `$sameAs`, track and end-of-media behaviour, retry statuses, `device.model` on desktop browsers |
| C28 | Fixes found by the browser vectors: track IDs and labels, change events, `constraint` switches, Shaka retry and start position, one media URL space per vector |

## Known gaps

- Browsers carry no configuration schema validator yet (WEB-9 compiles one): layers are merged and guarded but not schema-validated there.
- `Retry-After` is not honoured through Shaka; `streaming.abr.capToViewport` and `minSwitchIntervalSec` take effect at the next `load()` although they are `hot` (plan.md C28).
- The Shaka error-mapping rows live in `@openplayer/engine-shaka` and are not yet in `schemas/errors/platform-mappings.json` (plan.md C25).
- The web agent does not implement `input.key`, `net.profile` and `capture.acks`.
- The CI job `web-agent` (Linux, three browsers) and the Swift build have not run yet: the repository is not on GitHub.
