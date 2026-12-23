// Generated from schemas/tokens/openplayer.tokens.json - do not edit.
// Regenerate with: pnpm --filter @openplayer/design-tokens build (spec S14.1).

import CoreGraphics
import Foundation
#if canImport(SwiftUI)
import SwiftUI
#endif
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// An sRGB colour with 8-bit channels, stored as 0xRRGGBBAA (spec S14.1).
public struct OPColor: Hashable, Sendable {
    public var rgba: UInt32

    public init(rgba: UInt32) {
        self.rgba = rgba
    }

    public var red: Double { Double((rgba >> 24) & 0xFF) / 255 }
    public var green: Double { Double((rgba >> 16) & 0xFF) / 255 }
    public var blue: Double { Double((rgba >> 8) & 0xFF) / 255 }
    public var alpha: Double { Double(rgba & 0xFF) / 255 }
#if canImport(SwiftUI)

    public var color: Color { Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha) }
#endif
#if canImport(UIKit)

    public var uiColor: UIColor { UIColor(red: CGFloat(red), green: CGFloat(green), blue: CGFloat(blue), alpha: CGFloat(alpha)) }
#elseif canImport(AppKit)

    public var nsColor: NSColor { NSColor(srgbRed: CGFloat(red), green: CGFloat(green), blue: CGFloat(blue), alpha: CGFloat(alpha)) }
#endif
}

/// A cubic Bezier easing curve, as CSS cubic-bezier(x1, y1, x2, y2).
public struct OPCubicBezier: Hashable, Sendable {
    public var x1: Double
    public var y1: Double
    public var x2: Double
    public var y2: Double

    public init(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) {
        self.x1 = x1
        self.y1 = y1
        self.x2 = x2
        self.y2 = y2
    }
#if canImport(SwiftUI)

    /// A SwiftUI animation with this curve.
    public func animation(duration: TimeInterval) -> Animation {
        .timingCurve(x1, y1, x2, y2, duration: duration)
    }
#endif
}

/// Every OpenPlayer design token resolved for one theme and one layout (spec S14.1).
/// Property names are the token paths in camelCase (color.onSurface -> colorOnSurface).
public struct OPTokens: Hashable, Sendable {
    /// `color.primary`: Accent colour: played part of the playback bar, selected menu items, primary buttons (S14.1, S14.4).
    public var colorPrimary: OPColor
    /// `color.onPrimary`: Text and icons drawn on color.primary (S14.1). Black on the dark theme's bright accent (5.6:1; white would give 3.7:1, below WCAG 1.4.3), white on the light theme's darker accent.
    public var colorOnPrimary: OPColor
    /// `color.surface`: Control surfaces: control bars, buttons, menus, tooltips and badges sit on this colour at opacity.surface, above the scrim (S14.1, S15.8).
    public var colorSurface: OPColor
    /// `color.onSurface`: Icons and primary text on control surfaces; the tint of monochrome icons (S14.1, S14.3).
    public var colorOnSurface: OPColor
    /// `color.onSurfaceMuted`: Secondary text on control surfaces: durations, descriptions, the inactive GO LIVE badge (S14.1, S14.4).
    public var colorOnSurfaceMuted: OPColor
    /// `color.progress.track`: Playback bar: full-length track, the bottom layer (S14.4).
    public var colorProgressTrack: OPColor
    /// `color.progress.seekable`: Playback bar: seekable window of a live DVR stream, above the track (S14.4).
    public var colorProgressSeekable: OPColor
    /// `color.progress.buffered`: Playback bar: buffered ranges (S14.4).
    public var colorProgressBuffered: OPColor
    /// `color.progress.played`: Playback bar: played part, from the start of the range to the playhead (S14.4).
    public var colorProgressPlayed: OPColor
    /// `color.progress.thumb`: Playback bar: scrubber thumb, sized by size.progress.thumb (S14.4).
    public var colorProgressThumb: OPColor
    /// `color.progress.ad`: Playback bar: ad-break markers from AdsManager (S8.3, S14.4).
    public var colorProgressAd: OPColor
    /// `color.progress.heatmap`: Playback bar: "most replayed" heatmap area drawn above the bar (S8.3).
    public var colorProgressHeatmap: OPColor
    /// `color.live`: Dot of the LIVE badge while the playhead is at the live edge (S14.4). Supplementary: the LIVE text carries the meaning; away from the edge the GO LIVE badge uses color.onSurfaceMuted.
    public var colorLive: OPColor
    /// `color.focus`: Focus ring of the focused control, focus.ringWidth wide (S14.5, WCAG 2.4.7).
    public var colorFocus: OPColor
    /// `color.error`: Error icon and accents on the error screen and in error messages (S13.5, S14.6).
    public var colorError: OPColor
    /// `color.scrim`: Layer between the video and the control surfaces while controls are visible, drawn at opacity.scrim (S14.1).
    public var colorScrim: OPColor
    /// `color.badge.background`: Badge background, drawn on the control surface (S14.4).
    public var colorBadgeBackground: OPColor
    /// `color.badge.text`: Badge text (S14.4).
    public var colorBadgeText: OPColor
    /// `color.badge.border`: Badge outline; transparent unless the theme needs one (S14.4).
    public var colorBadgeBorder: OPColor
    /// `color.marker.default`: Marker icon colour when markers.types[type].color is not set (S8.1, S8.3).
    public var colorMarkerDefault: OPColor
    /// `opacity.controls`: Multiplies the opacity of the whole control layer ("transparency"). Below 1 the built-in themes no longer guarantee their contrast (S14.1, S15.8).
    public var opacityControls: Double
    /// `opacity.surface`: Opacity of color.surface behind controls, menus, tooltips and badges (S14.1).
    public var opacitySurface: Double
    /// `opacity.scrim`: Opacity of color.scrim over the video while controls are visible (S14.1).
    public var opacityScrim: Double
    /// `opacity.disabled`: Opacity of disabled controls (S14.1). Disabled controls are exempt from the contrast requirements (WCAG 1.4.3, 1.4.11).
    public var opacityDisabled: Double
    /// `size.icon`: Icon size (S14.1, S14.3). Points.
    public var sizeIcon: CGFloat
    /// `size.touchTarget`: Minimum size of an interactive target; never below 24 (WCAG 2.5.8) (S14.1, S15.8). Points.
    public var sizeTouchTarget: CGFloat
    /// `size.progress.height`: Height of the playback bar at rest (S14.4). Points.
    public var sizeProgressHeight: CGFloat
    /// `size.progress.hover`: Height of the playback bar while hovered or scrubbed. On TV the bar does not grow (the table's "-"), so the value equals size.progress.height (S14.4). Points.
    public var sizeProgressHover: CGFloat
    /// `size.progress.thumb`: Diameter of the scrubber thumb (S14.4). Points.
    public var sizeProgressThumb: CGFloat
    /// `size.progress.chapterGap`: Gap that separates chapters on the playback bar (S8.3). Points.
    public var sizeProgressChapterGap: CGFloat
    /// `size.marker`: Size of timeline marker icons on the playback bar (S8.3). Points.
    public var sizeMarker: CGFloat
    /// `size.thumbnail.width`: Width of the scrubbing thumbnail preview; the height follows the aspect ratio of the tile (S8.4). Points.
    public var sizeThumbnailWidth: CGFloat
    /// `radius.control`: Corner radius of buttons, badges and tooltips (S14.1). Points.
    public var radiusControl: CGFloat
    /// `radius.menu`: Corner radius of menus and panels (S14.1). Points.
    public var radiusMenu: CGFloat
    /// `spacing.xs`: Spacing step xs (S14.1). Points.
    public var spacingXs: CGFloat
    /// `spacing.sm`: Spacing step sm (S14.1). Points.
    public var spacingSm: CGFloat
    /// `spacing.md`: Spacing step md (S14.1). Points.
    public var spacingMd: CGFloat
    /// `spacing.lg`: Spacing step lg (S14.1). Points.
    public var spacingLg: CGFloat
    /// `spacing.xl`: Spacing step xl (S14.1). Points.
    public var spacingXl: CGFloat
    /// `font.family.ui`: UI font family. "system" selects the platform UI font: the system-ui stack on web, sans-serif (Roboto) on Android, the system font on Apple, HarmonyOS Sans, the Roku system font (S14.1). nil selects the system font.
    public var fontFamilyUi: String?
    /// `font.size.body`: Body text: menus, buttons, tooltips (S14.1). Points.
    public var fontSizeBody: CGFloat
    /// `font.size.caption`: Small text: badges, secondary labels (S14.1). Points.
    public var fontSizeCaption: CGFloat
    /// `font.size.title`: Titles: content title, screen headings (S14.1). Points.
    public var fontSizeTitle: CGFloat
    /// `font.size.time`: Elapsed, remaining and duration time display (S14.1). Points.
    public var fontSizeTime: CGFloat
    /// `font.weight.regular`: Regular text weight (S14.1). Numeric weight 1-1000; see OPTokens.fontWeight(_:).
    public var fontWeightRegular: Int
    /// `font.weight.bold`: Bold text weight: titles, badges, emphasis (S14.1). Numeric weight 1-1000; see OPTokens.fontWeight(_:).
    public var fontWeightBold: Int
    /// `motion.duration.fast`: Short transitions: focus changes, toggles, tooltips (S14.1). Seconds (token value in ms / 1000).
    public var motionDurationFast: TimeInterval
    /// `motion.duration.normal`: Default transitions: showing and hiding controls, menus (S14.1). Seconds (token value in ms / 1000).
    public var motionDurationNormal: TimeInterval
    /// `motion.duration.slow`: Large transitions: screens and panels (S14.1). Seconds (token value in ms / 1000).
    public var motionDurationSlow: TimeInterval
    /// `motion.easing.standard`: Standard easing curve of UI transitions, cubic-bezier(0.2, 0, 0, 1) (S14.1).
    public var motionEasingStandard: OPCubicBezier
    /// `focus.scale`: Scale of the focused control when ui.tv.focusStyle is scale or both (S14.1, S14.5).
    public var focusScale: Double
    /// `focus.ringWidth`: Width of the focus ring when ui.tv.focusStyle is ring or both, and on non-TV layouts (S14.1, S14.5). Points.
    public var focusRingWidth: CGFloat

    /// The layout-dependent tokens of one layout (sizes and font sizes).
    public struct Layout: Hashable, Sendable {
        /// `size.icon`
        public var sizeIcon: CGFloat
        /// `size.progress.height`
        public var sizeProgressHeight: CGFloat
        /// `size.progress.hover`
        public var sizeProgressHover: CGFloat
        /// `size.progress.thumb`
        public var sizeProgressThumb: CGFloat
        /// `size.marker`
        public var sizeMarker: CGFloat
        /// `size.thumbnail.width`
        public var sizeThumbnailWidth: CGFloat
        /// `font.size.body`
        public var fontSizeBody: CGFloat
        /// `font.size.caption`
        public var fontSizeCaption: CGFloat
        /// `font.size.title`
        public var fontSizeTitle: CGFloat
        /// `font.size.time`
        public var fontSizeTime: CGFloat
    }

    public static let defaultTheme = "dark"
    public static let defaultLayout = "mobile"
    public static let themes = ["dark", "light", "high-contrast"]
    public static let layouts = ["mobile", "desktop", "tv"]

    /// Theme "dark" with layout "mobile".
    public static let dark = OPTokens(
        colorPrimary: OPColor(rgba: 0x3D7EFFFF),
        colorOnPrimary: OPColor(rgba: 0x000000FF),
        colorSurface: OPColor(rgba: 0x000000FF),
        colorOnSurface: OPColor(rgba: 0xFFFFFFFF),
        colorOnSurfaceMuted: OPColor(rgba: 0xFFFFFFB3),
        colorProgressTrack: OPColor(rgba: 0xFFFFFF33),
        colorProgressSeekable: OPColor(rgba: 0xFFFFFF4D),
        colorProgressBuffered: OPColor(rgba: 0xFFFFFF66),
        colorProgressPlayed: OPColor(rgba: 0x3D7EFFFF),
        colorProgressThumb: OPColor(rgba: 0x3D7EFFFF),
        colorProgressAd: OPColor(rgba: 0xFFC107FF),
        colorProgressHeatmap: OPColor(rgba: 0xFFFFFF40),
        colorLive: OPColor(rgba: 0xE53935FF),
        colorFocus: OPColor(rgba: 0xFFFFFFFF),
        colorError: OPColor(rgba: 0xFF5252FF),
        colorScrim: OPColor(rgba: 0x000000FF),
        colorBadgeBackground: OPColor(rgba: 0xFFFFFF26),
        colorBadgeText: OPColor(rgba: 0xFFFFFFFF),
        colorBadgeBorder: OPColor(rgba: 0xFFFFFF00),
        colorMarkerDefault: OPColor(rgba: 0xFFFFFFFF),
        opacityControls: 1,
        opacitySurface: 0.6,
        opacityScrim: 0.5,
        opacityDisabled: 0.38,
        sizeIcon: 24,
        sizeTouchTarget: 48,
        sizeProgressHeight: 4,
        sizeProgressHover: 6,
        sizeProgressThumb: 12,
        sizeProgressChapterGap: 2,
        sizeMarker: 16,
        sizeThumbnailWidth: 160,
        radiusControl: 8,
        radiusMenu: 12,
        spacingXs: 4,
        spacingSm: 8,
        spacingMd: 12,
        spacingLg: 16,
        spacingXl: 24,
        fontFamilyUi: nil,
        fontSizeBody: 14,
        fontSizeCaption: 12,
        fontSizeTitle: 18,
        fontSizeTime: 14,
        fontWeightRegular: 400,
        fontWeightBold: 700,
        motionDurationFast: 0.1,
        motionDurationNormal: 0.2,
        motionDurationSlow: 0.3,
        motionEasingStandard: OPCubicBezier(0.2, 0, 0, 1),
        focusScale: 1.1,
        focusRingWidth: 3
    )

    /// Theme "light" with layout "mobile".
    public static let light = OPTokens(
        colorPrimary: OPColor(rgba: 0x2563EBFF),
        colorOnPrimary: OPColor(rgba: 0xFFFFFFFF),
        colorSurface: OPColor(rgba: 0xFFFFFFFF),
        colorOnSurface: OPColor(rgba: 0x1F1F1FFF),
        colorOnSurfaceMuted: OPColor(rgba: 0x1F1F1FB3),
        colorProgressTrack: OPColor(rgba: 0x1F1F1F33),
        colorProgressSeekable: OPColor(rgba: 0x1F1F1F4D),
        colorProgressBuffered: OPColor(rgba: 0x1F1F1F66),
        colorProgressPlayed: OPColor(rgba: 0x2563EBFF),
        colorProgressThumb: OPColor(rgba: 0x2563EBFF),
        colorProgressAd: OPColor(rgba: 0xB45309FF),
        colorProgressHeatmap: OPColor(rgba: 0x1F1F1F40),
        colorLive: OPColor(rgba: 0xD32F2FFF),
        colorFocus: OPColor(rgba: 0x1F1F1FFF),
        colorError: OPColor(rgba: 0xC62828FF),
        colorScrim: OPColor(rgba: 0x000000FF),
        colorBadgeBackground: OPColor(rgba: 0x1F1F1F1F),
        colorBadgeText: OPColor(rgba: 0x1F1F1FFF),
        colorBadgeBorder: OPColor(rgba: 0x1F1F1F00),
        colorMarkerDefault: OPColor(rgba: 0x1F1F1FFF),
        opacityControls: 1,
        opacitySurface: 0.9,
        opacityScrim: 0.5,
        opacityDisabled: 0.38,
        sizeIcon: 24,
        sizeTouchTarget: 48,
        sizeProgressHeight: 4,
        sizeProgressHover: 6,
        sizeProgressThumb: 12,
        sizeProgressChapterGap: 2,
        sizeMarker: 16,
        sizeThumbnailWidth: 160,
        radiusControl: 8,
        radiusMenu: 12,
        spacingXs: 4,
        spacingSm: 8,
        spacingMd: 12,
        spacingLg: 16,
        spacingXl: 24,
        fontFamilyUi: nil,
        fontSizeBody: 14,
        fontSizeCaption: 12,
        fontSizeTitle: 18,
        fontSizeTime: 14,
        fontWeightRegular: 400,
        fontWeightBold: 700,
        motionDurationFast: 0.1,
        motionDurationNormal: 0.2,
        motionDurationSlow: 0.3,
        motionEasingStandard: OPCubicBezier(0.2, 0, 0, 1),
        focusScale: 1.1,
        focusRingWidth: 3
    )

    /// Theme "high-contrast" with layout "mobile".
    public static let highContrast = OPTokens(
        colorPrimary: OPColor(rgba: 0xFFD600FF),
        colorOnPrimary: OPColor(rgba: 0x000000FF),
        colorSurface: OPColor(rgba: 0x000000FF),
        colorOnSurface: OPColor(rgba: 0xFFFFFFFF),
        colorOnSurfaceMuted: OPColor(rgba: 0xFFFFFFFF),
        colorProgressTrack: OPColor(rgba: 0xFFFFFF66),
        colorProgressSeekable: OPColor(rgba: 0xFFFFFF8C),
        colorProgressBuffered: OPColor(rgba: 0xFFFFFFB3),
        colorProgressPlayed: OPColor(rgba: 0xFFD600FF),
        colorProgressThumb: OPColor(rgba: 0xFFD600FF),
        colorProgressAd: OPColor(rgba: 0x00E5FFFF),
        colorProgressHeatmap: OPColor(rgba: 0xFFFFFF66),
        colorLive: OPColor(rgba: 0xFF5252FF),
        colorFocus: OPColor(rgba: 0xFFFFFFFF),
        colorError: OPColor(rgba: 0xFF6E6EFF),
        colorScrim: OPColor(rgba: 0x000000FF),
        colorBadgeBackground: OPColor(rgba: 0x000000FF),
        colorBadgeText: OPColor(rgba: 0xFFFFFFFF),
        colorBadgeBorder: OPColor(rgba: 0xFFFFFFFF),
        colorMarkerDefault: OPColor(rgba: 0xFFFFFFFF),
        opacityControls: 1,
        opacitySurface: 0.9,
        opacityScrim: 0.7,
        opacityDisabled: 0.38,
        sizeIcon: 24,
        sizeTouchTarget: 48,
        sizeProgressHeight: 4,
        sizeProgressHover: 6,
        sizeProgressThumb: 12,
        sizeProgressChapterGap: 2,
        sizeMarker: 16,
        sizeThumbnailWidth: 160,
        radiusControl: 8,
        radiusMenu: 12,
        spacingXs: 4,
        spacingSm: 8,
        spacingMd: 12,
        spacingLg: 16,
        spacingXl: 24,
        fontFamilyUi: nil,
        fontSizeBody: 14,
        fontSizeCaption: 12,
        fontSizeTitle: 18,
        fontSizeTime: 14,
        fontWeightRegular: 400,
        fontWeightBold: 700,
        motionDurationFast: 0.1,
        motionDurationNormal: 0.2,
        motionDurationSlow: 0.3,
        motionEasingStandard: OPCubicBezier(0.2, 0, 0, 1),
        focusScale: 1.1,
        focusRingWidth: 4
    )

    /// Alias tokens: path -> path of the referenced token. Overriding a referenced token also overrides its aliases.
    public static let references: [String: String] = [
        "color.progress.played": "color.primary",
        "color.progress.thumb": "color.progress.played",
        "color.badge.text": "color.onSurface",
        "color.marker.default": "color.onSurface"
    ]

    /// The tokens of a built-in theme (layout "mobile"), or nil for an unknown name.
    public static func theme(named name: String) -> OPTokens? {
        switch name {
        case "dark": return .dark
        case "light": return .light
        case "high-contrast": return .highContrast
        default: return nil
        }
    }

    /// The tokens of a built-in layout, or nil for an unknown name.
    public static func layout(named name: String) -> Layout? {
        switch name {
        case "mobile": return .mobile
        case "desktop": return .desktop
        case "tv": return .tv
        default: return nil
        }
    }

    /// The tokens of a theme and a layout, or nil when either name is unknown.
    public static func resolve(theme: String, layout: String) -> OPTokens? {
        guard let tokens = Self.theme(named: theme), let sizes = Self.layout(named: layout) else { return nil }
        return tokens.with(layout: sizes)
    }

    /// A copy of these tokens with the layout-dependent values of `layout`.
    public func with(layout: Layout) -> OPTokens {
        var copy = self
        copy.sizeIcon = layout.sizeIcon
        copy.sizeProgressHeight = layout.sizeProgressHeight
        copy.sizeProgressHover = layout.sizeProgressHover
        copy.sizeProgressThumb = layout.sizeProgressThumb
        copy.sizeMarker = layout.sizeMarker
        copy.sizeThumbnailWidth = layout.sizeThumbnailWidth
        copy.fontSizeBody = layout.fontSizeBody
        copy.fontSizeCaption = layout.fontSizeCaption
        copy.fontSizeTitle = layout.fontSizeTitle
        copy.fontSizeTime = layout.fontSizeTime
        return copy
    }
}

extension OPTokens.Layout {
    /// Layout "mobile".
    public static let mobile = OPTokens.Layout(
        sizeIcon: 24,
        sizeProgressHeight: 4,
        sizeProgressHover: 6,
        sizeProgressThumb: 12,
        sizeMarker: 16,
        sizeThumbnailWidth: 160,
        fontSizeBody: 14,
        fontSizeCaption: 12,
        fontSizeTitle: 18,
        fontSizeTime: 14
    )
    /// Layout "desktop".
    public static let desktop = OPTokens.Layout(
        sizeIcon: 28,
        sizeProgressHeight: 4,
        sizeProgressHover: 6,
        sizeProgressThumb: 12,
        sizeMarker: 16,
        sizeThumbnailWidth: 160,
        fontSizeBody: 14,
        fontSizeCaption: 12,
        fontSizeTitle: 18,
        fontSizeTime: 14
    )
    /// Layout "tv".
    public static let tv = OPTokens.Layout(
        sizeIcon: 40,
        sizeProgressHeight: 8,
        sizeProgressHover: 8,
        sizeProgressThumb: 16,
        sizeMarker: 24,
        sizeThumbnailWidth: 320,
        fontSizeBody: 21,
        fontSizeCaption: 18,
        fontSizeTitle: 27,
        fontSizeTime: 21
    )
}

#if canImport(SwiftUI)
extension OPTokens {
    /// The SwiftUI weight nearest to a numeric font weight (1-1000).
    public static func fontWeight(_ value: Int) -> Font.Weight {
        switch value {
        case ..<150: return .ultraLight
        case ..<250: return .thin
        case ..<350: return .light
        case ..<450: return .regular
        case ..<550: return .medium
        case ..<650: return .semibold
        case ..<750: return .bold
        case ..<850: return .heavy
        default: return .black
        }
    }
}
#endif
