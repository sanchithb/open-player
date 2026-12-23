---
id: "S15-accessibility"
title: "S15. Accessibility"
sidebar_label: "S15. Accessibility"
sidebar_position: 15
slug: "/s15-accessibility"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S15. Accessibility") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S15. Accessibility

## S15.1 Captions and subtitles

| Format | Source | Support |
|---|---|---|
| WebVTT (positioning, regions) | HLS subtitle renditions, DASH `text/vtt`, sideload | all packages |
| TTML: IMSC 1.0.1, 1.1, 1.2, IMSC Text 1.3 (2026); EBU-TT-D; SMPTE-TT (ST 2052-1) | DASH/CMAF `stpp`, sideload | all packages (Roku: native renderer where supported, else converted server-side by BE-7 tooling) |
| CEA-608/708 | H.264/HEVC SEI; HLS `CLOSED-CAPTIONS`; DASH `Accessibility` `urn:scte:dash:cc:cea-608:2015` / `…cea-708:2015` | all packages |
| DVB bitmap subtitles, DVB/EBU Teletext subtitles | MPEG-TS (multicast IPTV) | LINUX, ANDROIDTV operator builds |
| ARIB STD-B24 (with DRCS glyphs), ARIB-TTML | Japanese broadcast/IPTV | plugin ([§S18.7](S18-compliance-profiles.md#s187-japan-jp-arib-jp-iptvfj)) |
| SRT, SSA/ASS (text only) | sideload | converted to WebVTT at load |
| IMSC Image profile | DASH | WEB, ANDROID, LINUX |

- Forced-narrative tracks (HLS `FORCED=YES`, DASH Role `forced-subtitle`) are selected automatically to match the active audio language unless the user chose another text track.
- OpenPlayer renders text itself on web and C++ (consistent styling and [§S15.2](#s152-caption-display-settings-fcc-79103c-mapping) settings); Android uses Media3 `SubtitleView`; Apple uses AVFoundation's renderer (system settings apply automatically; app overrides via `AVPlayerItem.textStyleRules`); Roku uses its native renderer.
- CEA-608/708 cues render with the frame that carries them; sideloaded tracks honour `addTextTrack` offsets.

## S15.2 Caption display settings (FCC §79.103(c) mapping)

| §79.103(c) | Requirement | `accessibility.captions.style` / UI |
|---|---|---|
| (1) Presentation | pop-on, roll-up, paint-on as authored | renderer honours CEA-608/708 modes and IMSC timing |
| (2) Character colour | at least white, black, red, green, blue, yellow, magenta, cyan | `fontColor` (UI offers the 8) |
| (3) Character opacity | opaque and semi-transparent | `fontOpacity` |
| (4) Character size | 50 %–200 % of default | `fontSize` (UI steps 50/75/100/150/200 %) |
| (5) Fonts | CEA-708 styles: mono/proportional serif and sans-serif, casual, cursive, small capitals | `fontFamily`: `default`, `mono-serif`, `prop-serif`, `mono-sans`, `prop-sans`, `casual`, `cursive`, `small-caps` |
| (6) Background colour and opacity | 8 colours; opaque, semi-transparent, transparent | `backgroundColor`, `backgroundOpacity` |
| (7) Character edges | none, raised, depressed, uniform, drop shadow | `edgeStyle`, `edgeColor` |
| (8) Window colour and opacity | 8 colours; opaque, semi-transparent, transparent | `windowColor`, `windowOpacity` |
| (9) Language | choose among available caption languages | captions menu |
| (10) Preview and retention | preview while changing; persist until changed | live preview over the playing video; persisted (`persistUserStyle`) |
| (11) Safe harbour | SMPTE-TT support | TTML/SMPTE-TT renderer |

Beyond FCC: `position` (`auto`, `top`, `bottom`) and `lineSpacing` (Korean IPTV caption settings). **"Readily accessible"** (FCC; devices manufactured from 17 Aug 2026; factors: proximity, discoverability, previewability, consistency and persistence): the `captions` control is first-level, "Caption style" is one step from the captions menu, preview is live, settings persist and follow the OS when `followSystemStyle` is on. EN 301 549 clauses 7.1 (playback, synchronisation, preservation, characteristics) and 7.3 (caption/AD controls at the same level as play) are met by the same design.

## S15.3 Following system caption settings

| Platform | Source | Change signal |
|---|---|---|
| Android, Android TV, Fire TV | `CaptioningManager.isEnabled()`, `getUserStyle()`, `getFontScale()`, `getLocale()` | `CaptioningChangeListener` |
| Apple | MediaAccessibility `MACaptionAppearanceCopy…`, `MACaptionAppearanceGetDisplayType` | `kMACaptionAppearanceSettingsChangedNotification` |
| Windows | `Windows.Media.ClosedCaptioning.ClosedCaptionProperties` | re-read on resume |
| Tizen | `webapis.tvinfo` caption values (key list pinned in TIZEN-5) | `tvinfo` caption change listener |
| webOS | system caption settings via Luna (service pinned in WEBOS-5) | re-read on `visibilitychange` |
| Roku | `roDeviceInfo.GetCaptionsMode()`, `GetCaptionsOption()`; the Video node renders with system styles | `roDeviceInfoEvent` |
| Vizio | `VIZIO.getClosedCaptionStyles()`, `setClosedCaptionHandler()` | handler |
| HarmonyOS | `accessibility.getCaptionsManager()` (`enabled`, `style`) | style change event (pinned in HARMONY-5) |
| Web, Linux, other TV web | none — OpenPlayer settings UI and persisted style | — |

System settings are the default; a change made in the player overrides them for that app until reset.

## S15.4 Audio description and dialogue

- Signalling: DASH `Accessibility@schemeIdUri="urn:tva:metadata:cs:AudioPurposeCS:2007" value="1"` and/or `Role value="description"`; HLS `CHARACTERISTICS="public.accessibility.describes-video"`.
- Selection: when the OS signals a preference (Android `AccessibilityManager.isAudioDescriptionRequested()`, API 33+; Apple `MAAudibleMediaCopyPreferredCharacteristics()` contains describes-video) or `accessibility.audioDescription.preferred` is true, the AD track in the preferred language is chosen at load; otherwise the first-level `audioDescription` control toggles it.
- Dialogue: DASH Role `enhanced-audio-intelligibility` tracks are listed; next-generation-audio (AC-4, MPEG-H) dialogue enhancement is exposed where the decoder allows.
- `CC`, `AD` and `SL` badges on titles and on trailers ([§S14.4](S14-ui-and-theming.md#s144-playback-bar), [§S18.4](S18-compliance-profiles.md#s184-india--mib-ott-accessibility-guidelines-6-feb-2026-in-mib-ott-a11y-2026)).

## S15.5 Sign language

- Signalling: DASH adaptation set with `Role value="sign"`; HLS has no standard tag, so `Source.accessibility.signLanguageUrl` (a separate stream) or a pre-composited variant flagged in metadata.
- Rendering: a second, synchronised video window (capability `multiInstance`) that the viewer can show/hide, move (four corners) and resize (S/M/L = 20/25/33 % of the width) — matching Korea's "smart sign-language broadcasting" and India's ISL picture-in-picture. The secondary follows the primary clock: drift > 80 ms → rate ± 2 %; > 500 ms → seek.
- Without two decoders: the pre-composited variant if available, otherwise the `signLanguage` control is hidden.

## S15.6 Spoken subtitles

Optional (`accessibility.spokenSubtitles`): cues are read by text-to-speech (Web Speech API, Android `TextToSpeech`, `AVSpeechSynthesizer`, TV platform TTS where available) with programme audio ducked 6 dB while speaking (EN 301 549 clause 7.1.5).

## S15.7 Assistive technology

| Platform | Mechanism |
|---|---|
| Web / TV web | native buttons; progress bar `role="slider"` with `aria-valuetext` ("12 minutes 5 seconds of 45 minutes"); toggles with `aria-pressed`; menus with `role="menu"`; live regions (`polite` for status, `assertive` for emergencies) |
| Tizen | Voice Guide reads the focused element and honours ARIA; an element is focused at launch; state read via `webapis.tvinfo.getMenuValue(VOICE_GUIDE_KEY)` |
| webOS | Audio Guidance reads ARIA (webOS 3.0+) |
| Android | `contentDescription`, `stateDescription`, custom `AccessibilityAction`s (seek ± 10 s) on the progress bar; TalkBack and Switch Access tested |
| Apple | `accessibilityLabel/Value/Traits`, `accessibilityIncrement/Decrement` on the scrubber; VoiceOver and Switch Control tested |
| Roku | native nodes speak through Audio Guide; custom nodes announce through the platform TTS API (pinned in ROKU-5) |
| Vizio / Titan OS | `VIZIO.Chromevox.play(text)` / Titan SDK `accessibility.startSpeaking()` |
| Windows / Xbox | UI Automation names and patterns; Narrator |
| HarmonyOS | `accessibilityText`, `accessibilityDescription` |

Announced: play/pause, seek results, track changes ("Captions on: English"), ad countdown (polite, at most every 5 s), errors, emergency alerts (assertive). Fingerprints are never announced ([§S7.14](S07-overlays.md#s714-accessibility-of-overlays)).

## S15.8 Default UI conformance (WCAG 2.2 AA)

| Criterion | How |
|---|---|
| 1.1.1, 4.1.2 | every control has a name, role and state |
| 1.2.2, 1.2.5 | captions and AD selectable |
| 1.4.3, 1.4.11 | text 4.5:1, controls and focus ring 3:1 against the scrim (tested over the darkest and brightest reference frames); controls, text and badges sit on the control surface (`color.surface` at `opacity.surface`) above the scrim, and the default UIs always draw it, because the scrim alone does not reach 4.5:1 over bright frames |
| 1.4.13 | tooltips dismissible (Esc/Back), hoverable, persistent |
| 2.1.1, 2.1.2 | all functions by keyboard/D-pad; no focus traps |
| 2.2.1 | auto-hide and "Still watching?" timings adjustable |
| 2.2.2 | operator OSD/tickers can be paused or hidden unless compliance-locked (then documented as essential in the ACR) |
| 2.3.1 | flash limit ([§S7.4](S07-overlays.md#s74-validation-rules-normative) rule 6) |
| 2.4.3, 2.4.7, 2.4.11 | logical focus order; visible focus; overlays never cover the focused control (layout `avoid: controls`) |
| 2.5.7, 2.5.8 | seeking without dragging; targets ≥ 24 × 24 px |
| 3.3.8 | parental PIN entry allows paste; no cognitive test |
| 4.1.3 | status messages through live regions |

## S15.9 Motion, contrast and text size

- Reduced motion: `prefers-reduced-motion`, Android `ValueAnimator.areAnimatorsEnabled()`, iOS `UIAccessibility.isReduceMotionEnabled`, TV settings where exposed → `motion.duration.*` = 0 and the [§S7.9](S07-overlays.md#s79-motion) reduced-motion rules.
- Contrast: `forced-colors` (web, Windows high contrast) switches to system colours; iOS Increase Contrast or `accessibility.highContrast` selects the `high-contrast` theme.
- Text size: UI text follows the OS font scale (Android `fontScale`, iOS Dynamic Type) from 100 % to 200 % without clipping.

## S15.10 Reporting

An accessibility conformance report (VPAT 2.5 INT edition: WCAG 2.2, Section 508, EN 301 549) is produced per minor release (each track's P9). Analytics #17 (CC/AD/SL usage) feeds regulator reports such as the quarterly reports under India's 2026 OTT accessibility guidelines (BE-5).
