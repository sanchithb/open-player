// Generated from schemas/tokens/openplayer.tokens.json - do not edit.
// Regenerate with: pnpm --filter @openplayer/design-tokens build (spec S14.1).
@file:Suppress("MagicNumber", "LongParameterList", "unused")

package dev.openplayer.ui.tokens

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Every OpenPlayer design token resolved for one theme and one layout (spec S14.1).
 * Property names are the token paths in camelCase (color.onSurface -> colorOnSurface).
 */
@Immutable
public data class OpTokenSet(
    /** `color.primary`: Accent colour: played part of the playback bar, selected menu items, primary buttons (S14.1, S14.4). */
    public val colorPrimary: Color,
    /** `color.onPrimary`: Text and icons drawn on color.primary (S14.1). Black on the dark theme's bright accent (5.6:1; white would give 3.7:1, below WCAG 1.4.3), white on the light theme's darker accent. */
    public val colorOnPrimary: Color,
    /** `color.surface`: Control surfaces: control bars, buttons, menus, tooltips and badges sit on this colour at opacity.surface, above the scrim (S14.1, S15.8). */
    public val colorSurface: Color,
    /** `color.onSurface`: Icons and primary text on control surfaces; the tint of monochrome icons (S14.1, S14.3). */
    public val colorOnSurface: Color,
    /** `color.onSurfaceMuted`: Secondary text on control surfaces: durations, descriptions, the inactive GO LIVE badge (S14.1, S14.4). */
    public val colorOnSurfaceMuted: Color,
    /** `color.progress.track`: Playback bar: full-length track, the bottom layer (S14.4). */
    public val colorProgressTrack: Color,
    /** `color.progress.seekable`: Playback bar: seekable window of a live DVR stream, above the track (S14.4). */
    public val colorProgressSeekable: Color,
    /** `color.progress.buffered`: Playback bar: buffered ranges (S14.4). */
    public val colorProgressBuffered: Color,
    /** `color.progress.played`: Playback bar: played part, from the start of the range to the playhead (S14.4). */
    public val colorProgressPlayed: Color,
    /** `color.progress.thumb`: Playback bar: scrubber thumb, sized by size.progress.thumb (S14.4). */
    public val colorProgressThumb: Color,
    /** `color.progress.ad`: Playback bar: ad-break markers from AdsManager (S8.3, S14.4). */
    public val colorProgressAd: Color,
    /** `color.progress.heatmap`: Playback bar: "most replayed" heatmap area drawn above the bar (S8.3). */
    public val colorProgressHeatmap: Color,
    /** `color.live`: Dot of the LIVE badge while the playhead is at the live edge (S14.4). Supplementary: the LIVE text carries the meaning; away from the edge the GO LIVE badge uses color.onSurfaceMuted. */
    public val colorLive: Color,
    /** `color.focus`: Focus ring of the focused control, focus.ringWidth wide (S14.5, WCAG 2.4.7). */
    public val colorFocus: Color,
    /** `color.error`: Error icon and accents on the error screen and in error messages (S13.5, S14.6). */
    public val colorError: Color,
    /** `color.scrim`: Layer between the video and the control surfaces while controls are visible, drawn at opacity.scrim (S14.1). */
    public val colorScrim: Color,
    /** `color.badge.background`: Badge background, drawn on the control surface (S14.4). */
    public val colorBadgeBackground: Color,
    /** `color.badge.text`: Badge text (S14.4). */
    public val colorBadgeText: Color,
    /** `color.badge.border`: Badge outline; transparent unless the theme needs one (S14.4). */
    public val colorBadgeBorder: Color,
    /** `color.marker.default`: Marker icon colour when markers.types[type].color is not set (S8.1, S8.3). */
    public val colorMarkerDefault: Color,
    /** `opacity.controls`: Multiplies the opacity of the whole control layer ("transparency"). Below 1 the built-in themes no longer guarantee their contrast (S14.1, S15.8). */
    public val opacityControls: Float,
    /** `opacity.surface`: Opacity of color.surface behind controls, menus, tooltips and badges (S14.1). */
    public val opacitySurface: Float,
    /** `opacity.scrim`: Opacity of color.scrim over the video while controls are visible (S14.1). */
    public val opacityScrim: Float,
    /** `opacity.disabled`: Opacity of disabled controls (S14.1). Disabled controls are exempt from the contrast requirements (WCAG 1.4.3, 1.4.11). */
    public val opacityDisabled: Float,
    /** `size.icon`: Icon size (S14.1, S14.3). dp. */
    public val sizeIcon: Dp,
    /** `size.touchTarget`: Minimum size of an interactive target; never below 24 (WCAG 2.5.8) (S14.1, S15.8). dp. */
    public val sizeTouchTarget: Dp,
    /** `size.progress.height`: Height of the playback bar at rest (S14.4). dp. */
    public val sizeProgressHeight: Dp,
    /** `size.progress.hover`: Height of the playback bar while hovered or scrubbed. On TV the bar does not grow (the table's "-"), so the value equals size.progress.height (S14.4). dp. */
    public val sizeProgressHover: Dp,
    /** `size.progress.thumb`: Diameter of the scrubber thumb (S14.4). dp. */
    public val sizeProgressThumb: Dp,
    /** `size.progress.chapterGap`: Gap that separates chapters on the playback bar (S8.3). dp. */
    public val sizeProgressChapterGap: Dp,
    /** `size.marker`: Size of timeline marker icons on the playback bar (S8.3). dp. */
    public val sizeMarker: Dp,
    /** `size.thumbnail.width`: Width of the scrubbing thumbnail preview; the height follows the aspect ratio of the tile (S8.4). dp. */
    public val sizeThumbnailWidth: Dp,
    /** `radius.control`: Corner radius of buttons, badges and tooltips (S14.1). dp. */
    public val radiusControl: Dp,
    /** `radius.menu`: Corner radius of menus and panels (S14.1). dp. */
    public val radiusMenu: Dp,
    /** `spacing.xs`: Spacing step xs (S14.1). dp. */
    public val spacingXs: Dp,
    /** `spacing.sm`: Spacing step sm (S14.1). dp. */
    public val spacingSm: Dp,
    /** `spacing.md`: Spacing step md (S14.1). dp. */
    public val spacingMd: Dp,
    /** `spacing.lg`: Spacing step lg (S14.1). dp. */
    public val spacingLg: Dp,
    /** `spacing.xl`: Spacing step xl (S14.1). dp. */
    public val spacingXl: Dp,
    /** `font.family.ui`: UI font family. "system" selects the platform UI font: the system-ui stack on web, sans-serif (Roboto) on Android, the system font on Apple, HarmonyOS Sans, the Roku system font (S14.1). */
    public val fontFamilyUi: FontFamily,
    /** `font.size.body`: Body text: menus, buttons, tooltips (S14.1). sp. */
    public val fontSizeBody: TextUnit,
    /** `font.size.caption`: Small text: badges, secondary labels (S14.1). sp. */
    public val fontSizeCaption: TextUnit,
    /** `font.size.title`: Titles: content title, screen headings (S14.1). sp. */
    public val fontSizeTitle: TextUnit,
    /** `font.size.time`: Elapsed, remaining and duration time display (S14.1). sp. */
    public val fontSizeTime: TextUnit,
    /** `font.weight.regular`: Regular text weight (S14.1). */
    public val fontWeightRegular: FontWeight,
    /** `font.weight.bold`: Bold text weight: titles, badges, emphasis (S14.1). */
    public val fontWeightBold: FontWeight,
    /** `motion.duration.fast`: Short transitions: focus changes, toggles, tooltips (S14.1). Milliseconds. */
    public val motionDurationFast: Int,
    /** `motion.duration.normal`: Default transitions: showing and hiding controls, menus (S14.1). Milliseconds. */
    public val motionDurationNormal: Int,
    /** `motion.duration.slow`: Large transitions: screens and panels (S14.1). Milliseconds. */
    public val motionDurationSlow: Int,
    /** `motion.easing.standard`: Standard easing curve of UI transitions, cubic-bezier(0.2, 0, 0, 1) (S14.1). */
    public val motionEasingStandard: CubicBezierEasing,
    /** `focus.scale`: Scale of the focused control when ui.tv.focusStyle is scale or both (S14.1, S14.5). */
    public val focusScale: Float,
    /** `focus.ringWidth`: Width of the focus ring when ui.tv.focusStyle is ring or both, and on non-TV layouts (S14.1, S14.5). dp. */
    public val focusRingWidth: Dp,
)

/** The layout-dependent tokens of one layout (sizes and font sizes). */
@Immutable
public data class OpLayoutTokens(
    /** `size.icon` dp. */
    public val sizeIcon: Dp,
    /** `size.progress.height` dp. */
    public val sizeProgressHeight: Dp,
    /** `size.progress.hover` dp. */
    public val sizeProgressHover: Dp,
    /** `size.progress.thumb` dp. */
    public val sizeProgressThumb: Dp,
    /** `size.marker` dp. */
    public val sizeMarker: Dp,
    /** `size.thumbnail.width` dp. */
    public val sizeThumbnailWidth: Dp,
    /** `font.size.body` sp. */
    public val fontSizeBody: TextUnit,
    /** `font.size.caption` sp. */
    public val fontSizeCaption: TextUnit,
    /** `font.size.title` sp. */
    public val fontSizeTitle: TextUnit,
    /** `font.size.time` sp. */
    public val fontSizeTime: TextUnit,
)

/** Built-in themes and layouts. */
public object OpTokens {
    public const val DEFAULT_THEME: String = "dark"
    public const val DEFAULT_LAYOUT: String = "mobile"
    public val THEMES: List<String> = listOf("dark", "light", "high-contrast")
    public val LAYOUTS: List<String> = listOf("mobile", "desktop", "tv")

    /** Theme "dark" with layout "mobile". */
    public val Dark: OpTokenSet = OpTokenSet(
        colorPrimary = Color(0xFF3D7EFF),
        colorOnPrimary = Color(0xFF000000),
        colorSurface = Color(0xFF000000),
        colorOnSurface = Color(0xFFFFFFFF),
        colorOnSurfaceMuted = Color(0xB3FFFFFF),
        colorProgressTrack = Color(0x33FFFFFF),
        colorProgressSeekable = Color(0x4DFFFFFF),
        colorProgressBuffered = Color(0x66FFFFFF),
        colorProgressPlayed = Color(0xFF3D7EFF),
        colorProgressThumb = Color(0xFF3D7EFF),
        colorProgressAd = Color(0xFFFFC107),
        colorProgressHeatmap = Color(0x40FFFFFF),
        colorLive = Color(0xFFE53935),
        colorFocus = Color(0xFFFFFFFF),
        colorError = Color(0xFFFF5252),
        colorScrim = Color(0xFF000000),
        colorBadgeBackground = Color(0x26FFFFFF),
        colorBadgeText = Color(0xFFFFFFFF),
        colorBadgeBorder = Color(0x00FFFFFF),
        colorMarkerDefault = Color(0xFFFFFFFF),
        opacityControls = 1f,
        opacitySurface = 0.6f,
        opacityScrim = 0.5f,
        opacityDisabled = 0.38f,
        sizeIcon = 24.dp,
        sizeTouchTarget = 48.dp,
        sizeProgressHeight = 4.dp,
        sizeProgressHover = 6.dp,
        sizeProgressThumb = 12.dp,
        sizeProgressChapterGap = 2.dp,
        sizeMarker = 16.dp,
        sizeThumbnailWidth = 160.dp,
        radiusControl = 8.dp,
        radiusMenu = 12.dp,
        spacingXs = 4.dp,
        spacingSm = 8.dp,
        spacingMd = 12.dp,
        spacingLg = 16.dp,
        spacingXl = 24.dp,
        fontFamilyUi = FontFamily.Default,
        fontSizeBody = 14.sp,
        fontSizeCaption = 12.sp,
        fontSizeTitle = 18.sp,
        fontSizeTime = 14.sp,
        fontWeightRegular = FontWeight(400),
        fontWeightBold = FontWeight(700),
        motionDurationFast = 100,
        motionDurationNormal = 200,
        motionDurationSlow = 300,
        motionEasingStandard = CubicBezierEasing(0.2f, 0f, 0f, 1f),
        focusScale = 1.1f,
        focusRingWidth = 3.dp,
    )

    /** Theme "light" with layout "mobile". */
    public val Light: OpTokenSet = OpTokenSet(
        colorPrimary = Color(0xFF2563EB),
        colorOnPrimary = Color(0xFFFFFFFF),
        colorSurface = Color(0xFFFFFFFF),
        colorOnSurface = Color(0xFF1F1F1F),
        colorOnSurfaceMuted = Color(0xB31F1F1F),
        colorProgressTrack = Color(0x331F1F1F),
        colorProgressSeekable = Color(0x4D1F1F1F),
        colorProgressBuffered = Color(0x661F1F1F),
        colorProgressPlayed = Color(0xFF2563EB),
        colorProgressThumb = Color(0xFF2563EB),
        colorProgressAd = Color(0xFFB45309),
        colorProgressHeatmap = Color(0x401F1F1F),
        colorLive = Color(0xFFD32F2F),
        colorFocus = Color(0xFF1F1F1F),
        colorError = Color(0xFFC62828),
        colorScrim = Color(0xFF000000),
        colorBadgeBackground = Color(0x1F1F1F1F),
        colorBadgeText = Color(0xFF1F1F1F),
        colorBadgeBorder = Color(0x001F1F1F),
        colorMarkerDefault = Color(0xFF1F1F1F),
        opacityControls = 1f,
        opacitySurface = 0.9f,
        opacityScrim = 0.5f,
        opacityDisabled = 0.38f,
        sizeIcon = 24.dp,
        sizeTouchTarget = 48.dp,
        sizeProgressHeight = 4.dp,
        sizeProgressHover = 6.dp,
        sizeProgressThumb = 12.dp,
        sizeProgressChapterGap = 2.dp,
        sizeMarker = 16.dp,
        sizeThumbnailWidth = 160.dp,
        radiusControl = 8.dp,
        radiusMenu = 12.dp,
        spacingXs = 4.dp,
        spacingSm = 8.dp,
        spacingMd = 12.dp,
        spacingLg = 16.dp,
        spacingXl = 24.dp,
        fontFamilyUi = FontFamily.Default,
        fontSizeBody = 14.sp,
        fontSizeCaption = 12.sp,
        fontSizeTitle = 18.sp,
        fontSizeTime = 14.sp,
        fontWeightRegular = FontWeight(400),
        fontWeightBold = FontWeight(700),
        motionDurationFast = 100,
        motionDurationNormal = 200,
        motionDurationSlow = 300,
        motionEasingStandard = CubicBezierEasing(0.2f, 0f, 0f, 1f),
        focusScale = 1.1f,
        focusRingWidth = 3.dp,
    )

    /** Theme "high-contrast" with layout "mobile". */
    public val HighContrast: OpTokenSet = OpTokenSet(
        colorPrimary = Color(0xFFFFD600),
        colorOnPrimary = Color(0xFF000000),
        colorSurface = Color(0xFF000000),
        colorOnSurface = Color(0xFFFFFFFF),
        colorOnSurfaceMuted = Color(0xFFFFFFFF),
        colorProgressTrack = Color(0x66FFFFFF),
        colorProgressSeekable = Color(0x8CFFFFFF),
        colorProgressBuffered = Color(0xB3FFFFFF),
        colorProgressPlayed = Color(0xFFFFD600),
        colorProgressThumb = Color(0xFFFFD600),
        colorProgressAd = Color(0xFF00E5FF),
        colorProgressHeatmap = Color(0x66FFFFFF),
        colorLive = Color(0xFFFF5252),
        colorFocus = Color(0xFFFFFFFF),
        colorError = Color(0xFFFF6E6E),
        colorScrim = Color(0xFF000000),
        colorBadgeBackground = Color(0xFF000000),
        colorBadgeText = Color(0xFFFFFFFF),
        colorBadgeBorder = Color(0xFFFFFFFF),
        colorMarkerDefault = Color(0xFFFFFFFF),
        opacityControls = 1f,
        opacitySurface = 0.9f,
        opacityScrim = 0.7f,
        opacityDisabled = 0.38f,
        sizeIcon = 24.dp,
        sizeTouchTarget = 48.dp,
        sizeProgressHeight = 4.dp,
        sizeProgressHover = 6.dp,
        sizeProgressThumb = 12.dp,
        sizeProgressChapterGap = 2.dp,
        sizeMarker = 16.dp,
        sizeThumbnailWidth = 160.dp,
        radiusControl = 8.dp,
        radiusMenu = 12.dp,
        spacingXs = 4.dp,
        spacingSm = 8.dp,
        spacingMd = 12.dp,
        spacingLg = 16.dp,
        spacingXl = 24.dp,
        fontFamilyUi = FontFamily.Default,
        fontSizeBody = 14.sp,
        fontSizeCaption = 12.sp,
        fontSizeTitle = 18.sp,
        fontSizeTime = 14.sp,
        fontWeightRegular = FontWeight(400),
        fontWeightBold = FontWeight(700),
        motionDurationFast = 100,
        motionDurationNormal = 200,
        motionDurationSlow = 300,
        motionEasingStandard = CubicBezierEasing(0.2f, 0f, 0f, 1f),
        focusScale = 1.1f,
        focusRingWidth = 4.dp,
    )

    /** Layout "mobile". */
    public val Mobile: OpLayoutTokens = OpLayoutTokens(
        sizeIcon = 24.dp,
        sizeProgressHeight = 4.dp,
        sizeProgressHover = 6.dp,
        sizeProgressThumb = 12.dp,
        sizeMarker = 16.dp,
        sizeThumbnailWidth = 160.dp,
        fontSizeBody = 14.sp,
        fontSizeCaption = 12.sp,
        fontSizeTitle = 18.sp,
        fontSizeTime = 14.sp,
    )

    /** Layout "desktop". */
    public val Desktop: OpLayoutTokens = OpLayoutTokens(
        sizeIcon = 28.dp,
        sizeProgressHeight = 4.dp,
        sizeProgressHover = 6.dp,
        sizeProgressThumb = 12.dp,
        sizeMarker = 16.dp,
        sizeThumbnailWidth = 160.dp,
        fontSizeBody = 14.sp,
        fontSizeCaption = 12.sp,
        fontSizeTitle = 18.sp,
        fontSizeTime = 14.sp,
    )

    /** Layout "tv". */
    public val Tv: OpLayoutTokens = OpLayoutTokens(
        sizeIcon = 40.dp,
        sizeProgressHeight = 8.dp,
        sizeProgressHover = 8.dp,
        sizeProgressThumb = 16.dp,
        sizeMarker = 24.dp,
        sizeThumbnailWidth = 320.dp,
        fontSizeBody = 21.sp,
        fontSizeCaption = 18.sp,
        fontSizeTitle = 27.sp,
        fontSizeTime = 21.sp,
    )

    /** Alias tokens: path -> path of the referenced token. Overriding a referenced token also overrides its aliases. */
    public val REFERENCES: Map<String, String> = mapOf(
        "color.progress.played" to "color.primary",
        "color.progress.thumb" to "color.progress.played",
        "color.badge.text" to "color.onSurface",
        "color.marker.default" to "color.onSurface",
    )

    /** The tokens of a built-in theme (layout "mobile"), or null for an unknown name. */
    public fun theme(name: String): OpTokenSet? = when (name) {
        "dark" -> Dark
        "light" -> Light
        "high-contrast" -> HighContrast
        else -> null
    }

    /** The tokens of a built-in layout, or null for an unknown name. */
    public fun layout(name: String): OpLayoutTokens? = when (name) {
        "mobile" -> Mobile
        "desktop" -> Desktop
        "tv" -> Tv
        else -> null
    }

    /** The tokens of a theme and a layout, or null when either name is unknown. */
    public fun resolve(theme: String, layout: String): OpTokenSet? {
        val tokens = this.theme(theme) ?: return null
        val sizes = this.layout(layout) ?: return null
        return tokens.withLayout(sizes)
    }
}

/** Returns a copy of these tokens with the layout-dependent values of [layout]. */
public fun OpTokenSet.withLayout(layout: OpLayoutTokens): OpTokenSet = copy(
    sizeIcon = layout.sizeIcon,
    sizeProgressHeight = layout.sizeProgressHeight,
    sizeProgressHover = layout.sizeProgressHover,
    sizeProgressThumb = layout.sizeProgressThumb,
    sizeMarker = layout.sizeMarker,
    sizeThumbnailWidth = layout.sizeThumbnailWidth,
    fontSizeBody = layout.fontSizeBody,
    fontSizeCaption = layout.fontSizeCaption,
    fontSizeTitle = layout.fontSizeTitle,
    fontSizeTime = layout.fontSizeTime,
)
