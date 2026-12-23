---
id: "S14-ui-and-theming"
title: "S14. UI and theming"
sidebar_label: "S14. UI and theming"
sidebar_position: 14
slug: "/s14-ui-and-theming"
---

<!--
  GENERATED FILE: DO NOT EDIT BY HAND.
  Generated from plan.md (Part III, "S14. UI and theming") by tools/spec-tools/extract-spec.mjs.
  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run
  "node tools/spec-tools/extract-spec.mjs" from the repository root and commit both.
  At 1.0-beta the generator is retired, spec/ becomes the source and every normative
  change goes through an RFC (rfcs/README.md).
-->

# S14. UI and theming

## S14.1 Design tokens

Source of truth: `schemas/tokens/openplayer.tokens.json` in W3C Design Tokens (DTCG) format (`$value`, `$type`). Built-in themes: `dark` (default), `light`, `high-contrast`. Runtime overrides (`ui.theme.tokens`, `ui.setTheme()`) use flat dot paths, optionally per layout (`"size.icon@tv": 40`).

| Token | Default (dark) | Notes |
|---|---|---|
| `color.primary`, `color.onPrimary` | `#3D7EFF`, `#000000` | played bar, focus, selection; text on the accent is black, because white on `#3D7EFF` reaches only 3.7:1 ([§S15.8](S15-accessibility.md#s158-default-ui-conformance-wcag-22-aa)) |
| `color.surface`, `color.onSurface`, `color.onSurfaceMuted` | `#000000`, `#FFFFFF`, `#FFFFFFB3` | control backgrounds, icons, text |
| `color.progress.track` / `.buffered` / `.played` / `.ad` / `.heatmap` | `#FFFFFF33` / `#FFFFFF66` / `{color.primary}` / `#FFC107` / `#FFFFFF40` | playback bar layers |
| `color.live`, `color.focus`, `color.error`, `color.scrim` | `#E53935`, `#FFFFFF`, `#FF5252`, `#000000` | |
| `opacity.controls`, `opacity.surface`, `opacity.scrim`, `opacity.disabled` | 1.0, 0.6, 0.5, 0.38 | `opacity.controls` multiplies the whole control layer ("transparency") |
| `size.icon` | 24 mobile · 28 desktop · 40 TV | logical px (dp/pt/CSS px/FHD px on Roku) |
| `size.touchTarget` | 48 (minimum 24 for WCAG 2.5.8) | |
| `size.progress.height` / `.hover` / `.thumb` | 4 / 6 / 12 (TV 8 / — / 16) | |
| `size.marker`, `size.thumbnail.width` | 16 (TV 24), 160 (TV 320) | |
| `radius.control`, `radius.menu` | 8, 12 | |
| `spacing.xs … xl` | 4, 8, 12, 16, 24 | |
| `font.family.ui`, `font.size.body/caption/title/time`, `font.weight.regular/bold` | system, 14/12/18/14 (TV × 1.5), 400/700 | |
| `motion.duration.fast/normal/slow`, `motion.easing.standard` | 100/200/300 ms, `cubic-bezier(0.2,0,0,1)` | zero under reduced motion |
| `focus.scale`, `focus.ringWidth` | 1.1, 3 | TV focus style (`ui.tv.focusStyle`: `scale`, `ring`, `both`) |

Style Dictionary (`task tokens`) generates: CSS custom properties (`--op-color-primary`) for web/TV web; `OpTokens.kt` (Compose) and `values/op_tokens.xml` (Views); `OPTokens.swift` (SwiftUI/UIKit); `op_tokens.hpp` (C++); `OpTokens.brs` (Roku); `resources/base/element/{color,float}.json` (HarmonyOS).

## S14.2 Controls, regions and slots

Control IDs, usable in `ui.controls.*` arrays: `play` (toggle), `rewind`, `forward`, `previous`, `next`, `volume` (mute + slider), `time` (`elapsed / duration`), `timeRemaining`, `live` (badge and go-to-live), `progress`, `captions`, `audioDescription`, `signLanguage`, `audio`, `quality`, `speed`, `settings`, `chapters`, `keyMoments`, `pip`, `cast`, `airplay`, `fullscreen`, `aspect` (fit/fill/zoom), `lock` (mobile touch lock), `title`, `close`, `channelUp`, `channelDown`, `epg`, `info`, `startOver`, `stats`, `report`, `custom:<id>`. Unknown or unavailable controls (e.g. `airplay` off Apple) are skipped. `captions` and `audioDescription` stay at the first level whenever such tracks exist (EN 301 549 clause 7.3).

Regions: `top`, `center`, `bottomLeft`, `bottomCenter`, `bottomRight`, plus the progress row. Slots let hosts insert their own views: `top:after`, `bottom:before`, `progress:above` (e.g. a live score bug), `settings:<section>`, `companion:<id>`, `pause-screen`, `end-card`, `error-screen`, `poster`, `loading`. `ui.addSlot(slot, view)` takes a platform view (DOM node, `View`/composable, `UIView`/SwiftUI view, Roku node).

**Headless use:** with `ui.enabled: false` the integrator builds its own UI from the API, the events and a derived UI state (`player.ui.state`: progress, buffered ranges, seekable range, markers, chapters, live status, menu contents, available controls), so custom UIs never re-derive player logic. Web ships custom elements (`<op-player>`, `<op-play-button>`, `<op-progress>`, …); Android ships Compose components and a View-based `OpenPlayerView`; Apple ships SwiftUI and UIKit views, plus a mode that keeps the system `AVPlayerViewController` UI (recommended on tvOS/visionOS) with OpenPlayer overlays in `contentOverlayView`, markers via navigation marker groups, and skip buttons via contextual actions (APPLE-5).

## S14.3 Icons

Keys: `icon.play`, `icon.pause`, `icon.replay`, `icon.rewind`, `icon.forward`, `icon.previous`, `icon.next`, `icon.volume.high|low|muted`, `icon.captions.on|off`, `icon.audioDescription`, `icon.signLanguage`, `icon.audio`, `icon.quality`, `icon.speed`, `icon.settings`, `icon.chapters`, `icon.pip.enter|exit`, `icon.cast|cast.connected`, `icon.airplay`, `icon.fullscreen.enter|exit`, `icon.live`, `icon.lock`, `icon.close`, `icon.back`, `icon.check`, `icon.chevron`, `icon.spinner`, `icon.error`, `icon.info`, `icon.ad.info`, `icon.ad.skip`, `icon.keyMoments`, `icon.aspect`, `icon.channel.up`, `icon.channel.down`, `icon.epg`, `icon.startOver`, `icon.stats`, `icon.report`, and `marker.<type>` for timeline artifacts. Override keys `marker.<type>` name marker *types*: a marker type takes its icon from the override `marker.<type>`, else from `markers.types[type].icon`, where `builtin:<name>` means the built-in marker icon `<name>` of the active icon set ([§S8.1](S08-timeline-markers-and-thumbnails.md#s81-marker-object)).

- Overrides: `ui.theme.icons.overrides` maps keys to files under `baseUrl` (or `bundle://`). Icon colour follows `color.onSurface` unless the icon file is marked multicolour (`#mc` suffix).
- Formats: SVG on web and wherever a renderer is bundled (Android via AndroidSVG, C++ via lunasvg, both permissive licences); PNG/WebP everywhere. `op-cli icons build` converts one SVG set into an SVG sprite (web), VectorDrawables (Android), PDF template images (Apple), PNG at HD/FHD sizes (Roku) and C++ resources.
- Remote SVGs are sanitised: no `<script>`, `<foreignObject>`, event attributes, external references or CSS `url()`; ≤ 16 KB; otherwise rejected and the default icon is kept.

## S14.4 Playback bar

Layers, bottom → top: track · seekable window (live DVR) · buffered ranges · played · heatmap (above the bar) · chapter gaps · ad-break markers · timeline artifacts ([§S8.3](S08-timeline-markers-and-thumbnails.md#s83-rendering-on-the-playback-bar)) · scrubber · hover/focus tooltip with time, chapter title and thumbnail.

- **Live:** red `LIVE` badge when within `max(3 × segment duration, targetLatency + 2 s)` of the live edge, otherwise grey `GO LIVE` (activates `seekToLive`); time shown as negative offset (`−05:23`) or wall-clock time when `ui.progressBar.liveClock: true`; start-over shown when the EPG provides programme boundaries.
- **Badges** next to the title or settings, derived from tracks: `4K`, `HD`, `HDR10`, `HDR10+`, `Dolby Vision`, `HLG`, `Dolby Atmos`, `5.1`, `CC`, `AD`, `SL`, `LIVE`, `DVR`.
- **Seeking input:** click/tap on the bar, drag, keyboard arrows, D-pad scrubbing with acceleration (`ui.tv.seekAcceleration`), marker jumps — so seeking never *requires* dragging (WCAG 2.5.7).
- **Bar artifacts** are markers ([§S8](S08-timeline-markers-and-thumbnails.md)); hosts can also attach any view to `progress:above`.

## S14.5 Layouts and input

`ui.layout: auto` picks `tv` on TV/STB platforms, `mobile` on touch phones/tablets, else `desktop`.

- **Mobile:** tap toggles controls; double-tap left/right third seeks ∓10 s (repeat taps accumulate); pinch toggles fill/fit; optional vertical swipes for brightness/volume (`ui.gestures`); lock button; landscape fullscreen on rotate (`ui.rotateToFullscreen`).
- **Desktop keyboard** (when the player has focus): Space/K play-pause, J/L ∓10 s, ←/→ ∓5 s, ↑/↓ volume ±5 %, M mute, F fullscreen, C captions, I picture-in-picture, 0–9 jump to 0–90 %, Home/End, `,`/`.` frame step while paused, `<`/`>` speed, `?` shortcut list, Esc closes menus/fullscreen. Remappable via `ui.keyboard.map`.
- **TV and STB remote keys:**

| Action | Tizen `keyCode` | webOS `keyCode` | Android TV / Fire TV | tvOS | Roku |
|---|---|---|---|---|---|
| Back | 10009 (long press = Exit 10182) | 461 | `KEYCODE_BACK` | `.menu` | `back` |
| OK / arrows | 13 / 37–40 | 13 / 37–40 | `DPAD_CENTER`, `DPAD_*` | `.select`, arrows, touch surface | `OK`, `up`/`down`/`left`/`right` |
| Play-pause / play / pause | 10252 / 415 / 19 | — / 415 / 19 | `MEDIA_PLAY_PAUSE` / `MEDIA_PLAY` / `MEDIA_PAUSE` | `.playPause` | `play` |
| Stop | 413 | 413 | `MEDIA_STOP` | — | — |
| Rewind / fast-forward | 412 / 417 | 412 / 417 | `MEDIA_REWIND` / `MEDIA_FAST_FORWARD` | — | `rewind` / `fastforward` |
| Previous / next | 10232 / 10233 | — | `MEDIA_PREVIOUS` / `MEDIA_NEXT` | — | `replay` (instant replay) |
| Channel up / down | 427 / 428 | not delivered to apps | `CHANNEL_UP` / `CHANNEL_DOWN` | `.pageUp` / `.pageDown` (tvOS 14.3+) | — |
| Info / guide | 457 / 458 | 457 / — | `INFO` / `GUIDE` | — | `options` |
| Colour keys | 403–406 | 403–406 | `PROG_RED/GREEN/YELLOW/BLUE` | — | — |
| Digits / captions | 48–57 / 10221 | 48–57 / — | `KEYCODE_0…9` / `CAPTIONS` | — | — |

Tizen keys other than arrows, OK and Back MUST be registered with `tizen.tvinputdevice.registerKey()` (or `registerKeyBatch`); webOS magic-remote pointer mode is tracked through `cursorStateChange`. Each platform's P5 verifies these codes on real devices.

- **Focus:** web TVs use `@openplayer/focus` (geometry-based spatial navigation with focus groups and remembered focus); `ui.focus.mode: host` hands key handling to the app's own focus manager through `player.ui.handleKey(event) → boolean`. Android TV uses the platform focus system (Compose for TV); tvOS the system focus engine (`preferredFocusEnvironments`, `UIFocusGuide`); Roku `setFocus` and `onKeyEvent`; C++ UIs use the shared focus engine.
- **Auto-hide:** controls hide after `ui.controls.autoHideMs` without input while playing; never while paused, a menu is open, a screen reader is active, or an ad requires interaction. On TV, the first non-media key press only reveals the controls; media keys act immediately and show brief feedback.

## S14.6 Built-in screens

| Screen | Trigger | Content |
|---|---|---|
| Poster / loading | before first frame; buffering > 500 ms | poster, spinner |
| Pause screen (TV) | paused > 3 s | title, description, `pause-screen` slot (pause ads) |
| Still watching? | no input for `ui.stillWatching.afterMin` (240) or N autoplayed episodes | continue / stop; timeout pauses and ends the session |
| Up next | host set `ui.setNext(source)`; credits chapter or T − `ui.upNext.countdownSec` | countdown, cancel |
| Skip intro / recap / credits | range markers `intro`, `recap`, `credits`; HLS `X-SKIP-CONTROL-*` | per `ui.skipButtons` |
| Channel banner | zap, Info key | logo, number, name, now/next with progress |
| Settings | settings control | quality, audio, subtitles, caption style (with live preview, [§S15](S15-accessibility.md)), speed, audio description, sign language, stats, report a problem |
| Parental PIN | [§S18](S18-compliance-profiles.md) | PIN pad, verified at `parental.pin.verifyUrl`: POST `{pin, purpose, contentId?, rating?, profileId?}` → `{ok, retriesLeft, lockedUntil}` for every processed attempt, anything else fails closed. The PIN travels as entered over TLS and is not hashed on the client (4–8 digits are trivially enumerable, so a client hash would only become a replayable password); protection comes from TLS, server-side lockout and a salted slow hash on the server. |
| Blocked / error | 7012, fatal errors | [§S13.5](S13-errors.md#s135-end-user-messages) |
| Inbox | `message.mail` | list, read, delete |
| Audio-only | audio-only source | artwork, title, now playing |
| Device info | settings → About | device and subscriber/VC IDs, distributor name and logo, date and time, versions (TRAI Sch IX A(12)(a)) |

Keys used above that are not in the [§S4.7](S04-configuration.md#s47-complete-reference-configuration-jsonc-for-documentation-the-real-file-is-strict-json) example (`ui.stillWatching`, `ui.upNext`, `ui.skipButtons`, `ui.gestures`, `ui.keyboard`, `ui.focus`, `ui.rotateToFullscreen`, `ui.progressBar.liveClock`) are defined with defaults in `schemas/config.schema.json` in G0.

## S14.7 Internationalisation

- Strings use ICU MessageFormat (`{count, plural, one {# ad} other {# ads}}`) in `i18n/<locale>.json`, with fallback chains (`pt-BR → pt → en`) and operator overrides in `ui.i18n.strings`.
- Bundled at 1.0: en, hi, bn, ta, te, mr, kn, ml, gu, pa, or, ur, ko, ja, zh-Hans, zh-Hant, ar, he, fr, de, es, pt-BR, it, nl, pl, tr, ru, id, th, vi.
- Time codes `H:MM:SS`; screen readers get spoken durations ("1 hour 5 minutes"); EPG dates through platform formatters (Intl, ICU4J/`java.time`, Foundation, ICU in C++).
- RTL (ar, he, fa, ur): layout and menus mirror; the progress bar direction, transport icons and time codes **do not** mirror.
- TV web runtimes lacking Indic, Hangul or CJK glyphs load Noto WOFF2 subsets on demand via `unicode-range`.
