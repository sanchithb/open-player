<!-- Generated from schemas/tokens/openplayer.tokens.json - do not edit. -->
<!-- Regenerate with: pnpm --filter @openplayer/design-tokens build (spec S14.1). -->

# Generated design tokens

52 tokens, themes dark, light, high-contrast (default dark), layouts mobile, desktop, tv (default mobile).
Source, rules and the platform mapping: [../README.md](../README.md).

| File | Platform | Content |
|---|---|---|
| `web/tokens.css` | web, TV web | CSS custom properties `--op-<kebab-path>`; `data-op-theme` / `data-op-layout` blocks |
| `web/tokens.json` | all (runtime validation) | token metadata and the value of every token for every theme and layout |
| `android/values/op_tokens.xml` | Android Views | default theme and layout as resources `op_<snake_path>` |
| `compose/OpTokens.kt` | Jetpack Compose | `OpTokenSet` per theme, `OpLayoutTokens` per layout |
| `apple/OPTokens.swift` | SwiftUI, UIKit, AppKit | `OPTokens` per theme, `OPTokens.Layout` per layout |
| `cpp/op_tokens.hpp` | C++20 | `constexpr` `Tokens` per theme, `LayoutTokens` per layout |
| `roku/OpTokens.brs` | Roku SceneGraph | `OpTokens(theme, layout)` returns a flat associative array |
| `harmony/resources/base/element/*.json` | HarmonyOS | `op_<snake_path>` (default) and `op_<axis>_<mode>_<snake_path>` |

The HarmonyOS element files carry no header because JSON has no comments and the resource
compiler accepts only resource-type keys; they are generated all the same.
