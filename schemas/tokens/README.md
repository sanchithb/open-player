# schemas/tokens/

Design tokens of the OpenPlayer default UI (spec [§S14.1](../../plan.md), ADR 009). One source file drives every platform:

| Path | What |
|---|---|
| [`openplayer.tokens.json`](openplayer.tokens.json) | the source of truth, W3C Design Tokens Format Module 2025.10 (DTCG) |
| [`generated/`](generated/) | outputs for every platform, committed; never edit them |
| `../../tools/design-tokens/` | the build (Style Dictionary 5, custom formats), tests and the icon import |

```sh
pnpm --filter @openplayer/design-tokens build     # regenerate generated/
pnpm --filter @openplayer/design-tokens check     # fail if generated/ or schemas/icons/ is stale (CI)
pnpm --filter @openplayer/design-tokens test      # vitest: outputs, colours, contrast, C++ syntax, staleness
pnpm --filter @openplayer/design-tokens contrast  # print the WCAG contrast table
pnpm --filter @openplayer/design-tokens color "#3D7EFF80"   # DTCG colour object to paste into the source
```

## Source format

- **Groups and tokens.** A token is an object with `$value`; anything else is a group. Names are lower camelCase ASCII (`onSurfaceMuted`). The dot path of a token is its identity everywhere: `color.progress.played`.
- **Required members.** `$value`; `$type` on the token or an enclosing group; `$description` (one or two sentences, citing the spec section). Allowed besides: `$extensions` (only `dev.openplayer.modes`), `$deprecated`.
- **Types and value forms** (DTCG 2025.10):

  | `$type` | `$value` | Canonical unit in outputs |
  |---|---|---|
  | `color` | `{ "colorSpace": "srgb", "components": [r, g, b], "alpha": a, "hex": "#RRGGBB" }`; components and alpha 0–1, `alpha` omitted when 1, `hex` must equal the components rounded to 8 bits | 8-bit sRGB + alpha |
  | `dimension` | `{ "value": 24, "unit": "px" }` (logical pixels; `rem` is rejected) | logical px |
  | `duration` | `{ "value": 100, "unit": "ms" }` (`s` accepted, converted) | ms |
  | `number` | `1.1` | — |
  | `cubicBezier` | `[0.2, 0, 0, 1]` (x1, x2 in 0–1) | — |
  | `fontFamily` | `"system"` or a family name, or an array of names | — |
  | `fontWeight` | 1–1000 or a DTCG weight name (`bold` → 700) | numeric weight |

- **Aliases.** `"$value": "{color.primary}"` references another token of the same type. A token is an alias in every mode or a literal in every mode (an alias cannot declare mode values; its value follows its target in every mode). Cycles are errors.
- **Opacity** tokens (`opacity.*`) must lie in 0–1 in every mode.

## Modes: themes and layouts

The root group declares two axes in `$extensions["dev.openplayer.tokens"]`:

```json
{ "axes": { "theme": ["dark", "light", "high-contrast"], "layout": ["mobile", "desktop", "tv"] },
  "defaults": { "theme": "dark", "layout": "mobile" } }
```

`$value` is the value for the default theme **and** the default layout. Other modes are listed per token, keyed `<axis>:<mode>`, in the same value form as `$value`:

```json
"icon": { "$value": { "value": 24, "unit": "px" }, "$description": "Icon size (§S14.1, §S14.3).",
          "$extensions": { "dev.openplayer.modes": { "layout:desktop": { "value": 28, "unit": "px" }, "layout:tv": { "value": 40, "unit": "px" } } } }
```

Rules (the build fails otherwise): mode keys name declared modes other than the default; a token varies along **one axis only** (theme or layout), also after alias resolution; mode values are literals. The value of token *t* for theme *T* and layout *L* is: the `theme:T` value if declared, else the `layout:L` value if declared, else `$value`; aliases resolve in the same (*T*, *L*) context.

Themes: `dark` is §S14.1's table. `light` and `high-contrast` are defined here; `high-contrast` is selected by `accessibility.highContrast` or the OS setting (§S15.9). Layouts follow `ui.layout` (§S14.5): TV sizes come from §S14.1 (icon 40, bar 8/16, marker 24, thumbnail 320, fonts × 1.5); `desktop` changes only `size.icon` (28). On TV the bar does not grow on hover, so `size.progress.hover` equals `size.progress.height` (8).

## Tokens beyond the §S14.1 table

The default UI needs these; each is documented in the source:

| Token | Dark default | Why |
|---|---|---|
| `color.progress.seekable` | `#FFFFFF4D` | §S14.4 layer "seekable window (live DVR)" |
| `color.progress.thumb` | `{color.progress.played}` | scrubber colour (§S14.4 lists `size.progress.thumb`) |
| `color.badge.background` / `.text` / `.border` | `#FFFFFF26` / `{color.onSurface}` / transparent | §S14.4 badges and §S8.3 cluster counts |
| `color.marker.default` | `{color.onSurface}` | marker colour when `markers.types[type].color` is unset (§S8.1) |
| `size.progress.chapterGap` | 2 | §S8.3 "2 px gaps" |

The inactive GO LIVE badge uses `color.onSurfaceMuted`; no extra token.

## Contrast (§S15.8)

`tools/design-tokens/src/contrast.mjs` models the default UI as layers: video frame → scrim (`color.scrim` at `opacity.scrim`) → control surface (`color.surface` at `opacity.surface`) → content. **The default UIs draw every control, text and badge on a control surface** (a bar, button background, menu or tooltip, solid or as a gradient whose opacity behind the content is `opacity.surface`); focus rings are drawn on that surface. The darkest and brightest reference frames are modelled by their worst cases, `#000000` and `#FFFFFF`; compositing is source-over in gamma-encoded sRGB; `opacity.controls` is 1.

| Pair | Minimum |
|---|---|
| `color.onSurface`, `color.onSurfaceMuted` on the surface | 4.5:1 (text) |
| `color.onPrimary` on `color.primary` | 4.5:1 |
| `color.badge.text` on `color.badge.background` over the surface | 4.5:1 |
| icons (`color.onSurface`), `color.focus`, `color.primary`, `color.progress.thumb`, `color.progress.ad`, `color.marker.default`, `color.error` on the surface | 3:1 |
| `color.live` on the surface | reported only: the LIVE text carries the meaning |

`light` and `high-contrast` meet every pair over both frames. The `dark` theme meets every pair except `color.onPrimary` on `color.primary`: the §S14.1 defaults `#FFFFFF` on `#3D7EFF` give 3.7:1, enough for icons and large text (≥ 18.66 px bold or 24 px) but not for small text. The test lists this as a known deviation until plan.md decides (options: `color.onPrimary` `#000000` gives 5.6:1, or restrict text on `color.primary` to large text). Below `opacity.controls` 1, or without the surface layer, no theme guarantees these ratios: a 0.5 scrim alone over a white frame gives white text 3.9:1.

## Names on each platform

A dot path becomes lower-case words: each segment is split at lower→upper case boundaries and at `-` (`color.onSurfaceMuted` → `color on surface muted`). The build fails if two tokens produce the same name in any scheme (Roku keys compare case-insensitively).

| Output | File | Name of `color.onSurfaceMuted` | Values |
|---|---|---|---|
| CSS | `generated/web/tokens.css` | `--op-color-on-surface-muted` | `#FFFFFFB3`, `24px`, `100ms`, `cubic-bezier(…)` |
| JSON | `generated/web/tokens.json` | `"color.onSurfaceMuted"` | `#RRGGBB[AA]`, px numbers, ms numbers |
| Android Views | `generated/android/values/op_tokens.xml` | `@color/op_color_on_surface_muted` | `#AARRGGBB`; `dp`, font sizes `sp`; durations and weights `<integer>`; numbers `<item type="dimen" format="float">`; easing as four floats `_x1 _y1 _x2 _y2` |
| Compose | `generated/compose/OpTokens.kt` (`dev.openplayer.ui.tokens`) | `OpTokenSet.colorOnSurfaceMuted` | `Color`, `Dp`, `TextUnit` (sp), `Int` ms, `Float`, `FontWeight`, `CubicBezierEasing` |
| SwiftUI/UIKit | `generated/apple/OPTokens.swift` | `OPTokens.colorOnSurfaceMuted` | `OPColor` (`.color`, `.uiColor`/`.nsColor`), `CGFloat` pt, `TimeInterval` **seconds**, `Int` weight, `OPCubicBezier` |
| C++20 | `generated/cpp/op_tokens.hpp` (`openplayer::tokens`) | `Tokens::color_on_surface_muted` | `std::uint32_t` 0xRRGGBBAA, `float` px, `std::chrono::milliseconds`, `int`, `CubicBezier` |
| Roku | `generated/roku/OpTokens.brs` | key `"color.onSurfaceMuted"` | `"0xRRGGBBAA"`, FHD px, ms integers |
| HarmonyOS | `generated/harmony/resources/base/element/{color,float,integer,string}.json` | `op_color_on_surface_muted` | `#AARRGGBB`; `vp`, font sizes `fp`; ms and weights in `integer.json`; font family and easing in `string.json` |

`"system"` font family: CSS system-ui stack; Android `sans-serif` / `FontFamily.Default`; Apple `nil` (system font); C++ `""`; Roku `"font:SystemFontFile"`; HarmonyOS `"HarmonyOS Sans"`. (The Roku and HarmonyOS names are verified on devices in ROKU-5 and HARMONY-5.)

### Themes and layouts per platform

- **CSS.** `:where(:root)` declares every token (dark, mobile). `:where([data-op-theme="dark|light|high-contrast"])` blocks re-declare the theme-dependent literals, `:where([data-op-layout="mobile|desktop|tv"])` the layout-dependent ones, and `:where([data-op-theme], [data-op-layout])` re-declares every alias as `var(--op-<target>)`. The default UI sets both attributes on its root element. All selectors have specificity 0, so host CSS overrides them.
- **Compose / Swift / C++.** One value set per theme (`OpTokens.Dark`, `OPTokens.dark`, `kDark`, with the default layout) and one layout set per layout (`OpTokens.Tv`, `OPTokens.Layout.tv`, `kTv`); `withLayout` / `with(layout:)` / `with_layout` combine them, `resolve(theme, layout)` does both.
- **Android Views.** `op_tokens.xml` holds the default theme and layout only. Resource qualifiers cannot express `ui.theme` and `ui.layout` (they are configuration, not device state), so `OpenPlayerView` applies other themes and layouts at runtime from `OpTokens.resolve(theme, layout)`.
- **Roku.** `OpTokens(theme, layout)` returns one flat associative array; Roku UIs pass layout `"tv"`.
- **HarmonyOS.** Base names (`op_<token>`) hold the default theme and layout; every theme- or layout-dependent token is also emitted per mode as `op_<axis>_<mode>_<token>` (`op_theme_high_contrast_color_primary`, `op_layout_tv_size_icon`), looked up at runtime with `resourceManager.getColorByNameSync()` and friends. No qualifier folders are used, for the same reason as on Android. The element JSON files carry no "generated" header because JSON has no comments and the resource compiler accepts only resource-type keys.

## Runtime overrides (`ui.theme.tokens`, `ui.setTheme()`)

Keys are dot paths, optionally suffixed `@<layout>` to apply in one layout only: `{"color.primary": "#E50914", "size.icon@tv": 48, "motion.duration.normal": 0}`. Values use the canonical JSON forms of `generated/web/tokens.json`: colours `#RRGGBB`/`#RRGGBBAA`, dimensions numbers in logical px, durations numbers in ms, `cubicBezier` arrays, font weights numbers, font families strings. Validate keys and value types against `tokens.json` (`tokens[path].type`). Overriding a token also overrides its aliases (`tokens[path].ref`, `REFERENCES`/`references`/`kReferences`/`OpTokensReferences()`), e.g. `color.primary` moves `color.progress.played` and `color.progress.thumb`. On web, overrides are inline custom properties on the player root (`--op-<kebab path>`).

## Adding or changing a token

1. Edit `openplayer.tokens.json`: add the token in its group with `$value`, `$description` (cite the spec) and, if it varies, `dev.openplayer.modes` values for one axis. For colours, `pnpm --filter @openplayer/design-tokens color "#RRGGBBAA"` prints the value object.
2. Run `pnpm --filter @openplayer/design-tokens build`, then `test` (the contrast test covers new colour pairs only if you add them to `PAIRS` in `src/contrast.mjs`).
3. Commit the source and `generated/` together; CI runs `check`.
4. A new token needs no format change; a new `$type` needs a value mapping in every format of `tools/design-tokens/src/formats.mjs`.
