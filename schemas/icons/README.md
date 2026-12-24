# schemas/icons/

The default OpenPlayer icon set (spec [§S14.3](../../plan.md), built-in marker icons §S8.1).

| Path | What |
|---|---|
| [`default/`](default/) | one SVG per icon, named after the key in kebab-case (`icon.volume.high` → `icon-volume-high.svg`) |
| [`icons.json`](icons.json) | manifest: key → file, description, `multicolor`, `rtlMirror`, `sha256`, source (schema [`icon-manifest.schema.json`](icon-manifest.schema.json), `$id` `https://openplayer.dev/schemas/icon-manifest/v1.json`) |
| [`NOTICE`](NOTICE) | attribution (Material Symbols, Apache-2.0) |

## Keys

- **`icon.*`**: every key of §S14.3, plus one key per §S14.2 control that §S14.3 does not name yet (proposed additions, marked so in `icons.json`): `icon.keyMoments`, `icon.aspect`, `icon.channel.up`, `icon.channel.down`, `icon.epg`, `icon.startOver`, `icon.stats`, `icon.report`. Text-only controls (`time`, `timeRemaining`, `title`, `progress`) and `custom:<id>` have no icon.
- **`marker.<name>`**: the built-in marker icons of §S8.1, referenced from markers as `"icon": "builtin:<name>"`. Note that `ui.theme.icons.overrides` keys of the form `marker.<type>` (e.g. `marker.goal` in §S4.7) name marker *types*; a marker type resolves its icon as: override `marker.<type>`, else `markers.types[type].icon` (`builtin:<name>` → `marker.<name>` of the active set).

## Sources and choices

- **Material Symbols** (Google, Apache-2.0), npm `@material-symbols/svg-400`, style *outlined*, weight 400, grade 0, optical size 48, copied byte for byte. `source.fill` records the FILL axis: filled glyphs (FILL 1) for transport controls and markers (legible on video and at the 16 px marker size), outlined glyphs where the filled form adds nothing.
- `icon.rewind` / `icon.forward` use the number-free `fast_rewind` / `fast_forward`, because `ui.controls.skipSeconds` is configurable; UIs show the seconds in the accessible name and tooltip.
- `icon.captions.on` / `.off`: filled CC box / outlined CC box with a slash, so the states differ in shape, not only in fill.
- `icon.live`: a dot, tinted `color.live` at the live edge and `color.onSurfaceMuted` otherwise (§S14.4).
- **Original artwork** (OpenPlayer contributors, `LicenseRef-MITNC-1.0`, the project licence), where Material Symbols has nothing suitable: `icon.airplay` (a generic screen with a triangle; Material's `airplay` glyph imitates Apple's trademarked AirPlay icon, and Apple platforms show the system `AVRoutePickerView` glyph anyway), `marker.goal-net`, `marker.card-yellow`, `marker.card-red` (multicolour: the colour is the meaning; a dark outline keeps them visible on light surfaces).
- **Multicolour** (`"multicolor": true`, the `#mc` suffix of `ui.theme.icons.overrides`): the icon keeps its colours. All other icons are monochrome masks tinted with `color.onSurface` (or the marker colour).
- **RTL** (`"rtlMirror": true`): `icon.back` and `icon.chevron` mirror in right-to-left layouts; transport icons never mirror (§S14.7).

Re-import (after upgrading the npm package or changing the mapping in `tools/design-tokens/import-icons.mjs`): `pnpm --filter @openplayer/design-tokens icons`. `… check` fails when a file or `icons.json` is stale. Original files are edited by hand; re-run the import to refresh their `sha256`.

## Sanitising rules (§S14.3)

Packages apply these to remote icons and keep the default icon on failure; `op-cli icons lint` applies the same rules (rule IDs in brackets):

1. Well-formed XML in UTF-8, one root element `<svg>`; no DTD or entity declarations, no processing instructions other than the XML declaration [`xml`].
2. At most 16 384 bytes [`size`].
3. No `<script>` (any namespace, any case) [`script`] and no `<foreignObject>` [`foreign-object`].
4. No event attributes (`on*`, any case), and no animation element (`animate`, `set`, …) whose `attributeName` is an event attribute [`event-attribute`].
5. `href` / `xlink:href` only as same-document references (`#id`): no `http(s):`, `data:`, `javascript:` or relative file; no `<?xml-stylesheet?>`, no CSS `@import`, no animation of `href` [`external-reference`].
6. CSS (`style` attributes, `<style>`, presentation attributes): `url()` only as `url(#id)`; no `image-set()`, `image()`, `cross-fade()`, `element()`; no CSS escapes (`\`), which could hide the above [`css-url`].
7. The root has a `viewBox` of four numbers with a positive width and height [`viewbox`].

## Renderable subset (`op-cli icons build`, `icons lint --strict`)

Elements `svg` (root), `g`, `path`, `rect`, `circle`, `ellipse`, `polygon`, `polyline`, `title`, `desc`. Attributes: `fill` (`none`, `currentColor`, `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, basic colour names), `fill-rule`, `fill-opacity`, `opacity` (on a `g` only when it contains one shape), `transform` (`matrix`, `translate`, `scale`, `rotate`, `skewX`, `skewY`), geometry, `id`, `class`, `aria-*`, `data-*`. `stroke` must be absent or `none` (convert strokes to outlines); gradients, patterns, `use`, `defs`, `clipPath`, `mask`, `filter`, `text`, `image`, `style` and nested `svg` are rejected with a message instead of being rendered wrongly. Path data supports every SVG command; arcs become cubic Béziers. Under `fill-rule="evenodd"`, the Roku PNG renderer rejects self-intersecting subpaths.

## Build outputs

`op-cli icons build --src schemas/icons/default --manifest schemas/icons/icons.json --out <dir>`:

| Target | Output | Name of `icon.audioDescription` | Notes |
|---|---|---|---|
| `web` | `web/icons.svg` | `<symbol id="op-icon-audio-description">` | monochrome fills `currentColor` |
| `android` | `android/drawable/*.xml` | `op_ic_icon_audio_description` | VectorDrawable, 24 dp, fill `#FFFFFFFF` tinted by the UI, viewBox origin as `<group translateX/Y>`, `autoMirrored` for RTL icons |
| `apple` | `apple/OpenPlayerIcons.xcassets/*.imageset` | `op-icon-audio-description` | single-page vector PDF (24 pt), `template` rendering (multicolour: `original`), `preserves-vector-representation`, RTL icons mirror (`language-direction`) |
| `roku` | `roku/fhd/*.png` (40 px), `roku/hd/*.png` (27 px) | `op-icon-audio-description.png` | white on transparent, tinted with `blendColor`; multicolour icons in colour |
| `cpp` | `cpp/op_icons.hpp` | key `"icon.audioDescription"` | `constexpr` sanitised SVG documents for lunasvg, white fills |
