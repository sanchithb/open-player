' Generated from schemas/tokens/openplayer.tokens.json - do not edit.
' Regenerate with: pnpm --filter @openplayer/design-tokens build (spec S14.1).
'
' OpenPlayer design tokens for Roku SceneGraph UIs (spec S14.1). Keys are token paths
' (associative-array keys are case-insensitive; every path is unique ignoring case). Colours are
' 0xRRGGBBAA strings, sizes FHD (1920x1080) pixels, durations milliseconds.

' Returns the tokens of a theme and a layout as a flat associative array keyed by token path.
' theme: "dark" | "light" | "high-contrast"; layout: "mobile" | "desktop" | "tv".
' Unknown names fall back to theme "dark" and layout "mobile"; Roku UIs pass layout "tv".
function OpTokens(theme = "dark" as String, layout = "tv" as String) as Object
    tokens = OpTokensBase()
    if theme = "light" then
        tokens.Append(OpTokensThemeLight())
    else if theme = "high-contrast" then
        tokens.Append(OpTokensThemeHighContrast())
    end if
    if layout = "desktop" then
        tokens.Append(OpTokensLayoutDesktop())
    else if layout = "tv" then
        tokens.Append(OpTokensLayoutTv())
    end if
    return tokens
end function

' Every token for theme "dark" and layout "mobile".
function OpTokensBase() as Object
    return {
        "color.primary": "0x3D7EFFFF"
        "color.onPrimary": "0x000000FF"
        "color.surface": "0x000000FF"
        "color.onSurface": "0xFFFFFFFF"
        "color.onSurfaceMuted": "0xFFFFFFB3"
        "color.progress.track": "0xFFFFFF33"
        "color.progress.seekable": "0xFFFFFF4D"
        "color.progress.buffered": "0xFFFFFF66"
        "color.progress.played": "0x3D7EFFFF"
        "color.progress.thumb": "0x3D7EFFFF"
        "color.progress.ad": "0xFFC107FF"
        "color.progress.heatmap": "0xFFFFFF40"
        "color.live": "0xE53935FF"
        "color.focus": "0xFFFFFFFF"
        "color.error": "0xFF5252FF"
        "color.scrim": "0x000000FF"
        "color.badge.background": "0xFFFFFF26"
        "color.badge.text": "0xFFFFFFFF"
        "color.badge.border": "0xFFFFFF00"
        "color.marker.default": "0xFFFFFFFF"
        "opacity.controls": 1.0
        "opacity.surface": 0.6
        "opacity.scrim": 0.5
        "opacity.disabled": 0.38
        "size.icon": 24
        "size.touchTarget": 48
        "size.progress.height": 4
        "size.progress.hover": 6
        "size.progress.thumb": 12
        "size.progress.chapterGap": 2
        "size.marker": 16
        "size.thumbnail.width": 160
        "radius.control": 8
        "radius.menu": 12
        "spacing.xs": 4
        "spacing.sm": 8
        "spacing.md": 12
        "spacing.lg": 16
        "spacing.xl": 24
        "font.family.ui": "font:SystemFontFile"
        "font.size.body": 14
        "font.size.caption": 12
        "font.size.title": 18
        "font.size.time": 14
        "font.weight.regular": 400
        "font.weight.bold": 700
        "motion.duration.fast": 100
        "motion.duration.normal": 200
        "motion.duration.slow": 300
        "motion.easing.standard": [0.2, 0.0, 0.0, 1.0]
        "focus.scale": 1.1
        "focus.ringWidth": 3
    }
end function

' Theme "light": theme-dependent tokens.
function OpTokensThemeLight() as Object
    return {
        "color.primary": "0x2563EBFF"
        "color.onPrimary": "0xFFFFFFFF"
        "color.surface": "0xFFFFFFFF"
        "color.onSurface": "0x1F1F1FFF"
        "color.onSurfaceMuted": "0x1F1F1FB3"
        "color.progress.track": "0x1F1F1F33"
        "color.progress.seekable": "0x1F1F1F4D"
        "color.progress.buffered": "0x1F1F1F66"
        "color.progress.played": "0x2563EBFF"
        "color.progress.thumb": "0x2563EBFF"
        "color.progress.ad": "0xB45309FF"
        "color.progress.heatmap": "0x1F1F1F40"
        "color.live": "0xD32F2FFF"
        "color.focus": "0x1F1F1FFF"
        "color.error": "0xC62828FF"
        "color.badge.background": "0x1F1F1F1F"
        "color.badge.text": "0x1F1F1FFF"
        "color.badge.border": "0x1F1F1F00"
        "color.marker.default": "0x1F1F1FFF"
        "opacity.surface": 0.9
        "opacity.scrim": 0.5
        "focus.ringWidth": 3
    }
end function

' Theme "high-contrast": theme-dependent tokens.
function OpTokensThemeHighContrast() as Object
    return {
        "color.primary": "0xFFD600FF"
        "color.onPrimary": "0x000000FF"
        "color.surface": "0x000000FF"
        "color.onSurface": "0xFFFFFFFF"
        "color.onSurfaceMuted": "0xFFFFFFFF"
        "color.progress.track": "0xFFFFFF66"
        "color.progress.seekable": "0xFFFFFF8C"
        "color.progress.buffered": "0xFFFFFFB3"
        "color.progress.played": "0xFFD600FF"
        "color.progress.thumb": "0xFFD600FF"
        "color.progress.ad": "0x00E5FFFF"
        "color.progress.heatmap": "0xFFFFFF66"
        "color.live": "0xFF5252FF"
        "color.focus": "0xFFFFFFFF"
        "color.error": "0xFF6E6EFF"
        "color.badge.background": "0x000000FF"
        "color.badge.text": "0xFFFFFFFF"
        "color.badge.border": "0xFFFFFFFF"
        "color.marker.default": "0xFFFFFFFF"
        "opacity.surface": 0.9
        "opacity.scrim": 0.7
        "focus.ringWidth": 4
    }
end function

' Layout "desktop": layout-dependent tokens.
function OpTokensLayoutDesktop() as Object
    return {
        "size.icon": 28
        "size.progress.height": 4
        "size.progress.hover": 6
        "size.progress.thumb": 12
        "size.marker": 16
        "size.thumbnail.width": 160
        "font.size.body": 14
        "font.size.caption": 12
        "font.size.title": 18
        "font.size.time": 14
    }
end function

' Layout "tv": layout-dependent tokens.
function OpTokensLayoutTv() as Object
    return {
        "size.icon": 40
        "size.progress.height": 8
        "size.progress.hover": 8
        "size.progress.thumb": 16
        "size.marker": 24
        "size.thumbnail.width": 320
        "font.size.body": 21
        "font.size.caption": 18
        "font.size.title": 27
        "font.size.time": 21
    }
end function

' Alias tokens: path -> path of the referenced token. Overriding a referenced token also overrides its aliases.
function OpTokensReferences() as Object
    return {
        "color.progress.played": "color.primary"
        "color.progress.thumb": "color.progress.played"
        "color.badge.text": "color.onSurface"
        "color.marker.default": "color.onSurface"
    }
end function
