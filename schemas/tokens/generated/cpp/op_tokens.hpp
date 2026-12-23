// Generated from schemas/tokens/openplayer.tokens.json - do not edit.
// Regenerate with: pnpm --filter @openplayer/design-tokens build (spec S14.1).
//
// OpenPlayer design tokens for C++20 UIs (spec S14.1). Colours are 0xRRGGBBAA.

#pragma once

#include <chrono>
#include <cstdint>
#include <optional>
#include <string_view>

namespace openplayer::tokens {

/// sRGB colour as 0xRRGGBBAA.
using Color = std::uint32_t;

/// Cubic Bezier easing curve, as CSS cubic-bezier(x1, y1, x2, y2).
struct CubicBezier {
  float x1;
  float y1;
  float x2;
  float y2;
};

/// Every token resolved for one theme and one layout. Member names are the token paths in snake_case.
struct Tokens {
  Color color_primary;  ///< color.primary: Accent colour: played part of the playback bar, selected menu items, primary buttons (S14.1, S14.4).
  Color color_on_primary;  ///< color.onPrimary: Text and icons drawn on color.primary (S14.1). Black on the dark theme's bright accent (5.6:1; white would give 3.7:1, below WCAG 1.4.3), white on the light theme's darker accent.
  Color color_surface;  ///< color.surface: Control surfaces: control bars, buttons, menus, tooltips and badges sit on this colour at opacity.surface, above the scrim (S14.1, S15.8).
  Color color_on_surface;  ///< color.onSurface: Icons and primary text on control surfaces; the tint of monochrome icons (S14.1, S14.3).
  Color color_on_surface_muted;  ///< color.onSurfaceMuted: Secondary text on control surfaces: durations, descriptions, the inactive GO LIVE badge (S14.1, S14.4).
  Color color_progress_track;  ///< color.progress.track: Playback bar: full-length track, the bottom layer (S14.4).
  Color color_progress_seekable;  ///< color.progress.seekable: Playback bar: seekable window of a live DVR stream, above the track (S14.4).
  Color color_progress_buffered;  ///< color.progress.buffered: Playback bar: buffered ranges (S14.4).
  Color color_progress_played;  ///< color.progress.played: Playback bar: played part, from the start of the range to the playhead (S14.4).
  Color color_progress_thumb;  ///< color.progress.thumb: Playback bar: scrubber thumb, sized by size.progress.thumb (S14.4).
  Color color_progress_ad;  ///< color.progress.ad: Playback bar: ad-break markers from AdsManager (S8.3, S14.4).
  Color color_progress_heatmap;  ///< color.progress.heatmap: Playback bar: "most replayed" heatmap area drawn above the bar (S8.3).
  Color color_live;  ///< color.live: Dot of the LIVE badge while the playhead is at the live edge (S14.4). Supplementary: the LIVE text carries the meaning; away from the edge the GO LIVE badge uses color.onSurfaceMuted.
  Color color_focus;  ///< color.focus: Focus ring of the focused control, focus.ringWidth wide (S14.5, WCAG 2.4.7).
  Color color_error;  ///< color.error: Error icon and accents on the error screen and in error messages (S13.5, S14.6).
  Color color_scrim;  ///< color.scrim: Layer between the video and the control surfaces while controls are visible, drawn at opacity.scrim (S14.1).
  Color color_badge_background;  ///< color.badge.background: Badge background, drawn on the control surface (S14.4).
  Color color_badge_text;  ///< color.badge.text: Badge text (S14.4).
  Color color_badge_border;  ///< color.badge.border: Badge outline; transparent unless the theme needs one (S14.4).
  Color color_marker_default;  ///< color.marker.default: Marker icon colour when markers.types[type].color is not set (S8.1, S8.3).
  float opacity_controls;  ///< opacity.controls: Multiplies the opacity of the whole control layer ("transparency"). Below 1 the built-in themes no longer guarantee their contrast (S14.1, S15.8).
  float opacity_surface;  ///< opacity.surface: Opacity of color.surface behind controls, menus, tooltips and badges (S14.1).
  float opacity_scrim;  ///< opacity.scrim: Opacity of color.scrim over the video while controls are visible (S14.1).
  float opacity_disabled;  ///< opacity.disabled: Opacity of disabled controls (S14.1). Disabled controls are exempt from the contrast requirements (WCAG 1.4.3, 1.4.11).
  float size_icon;  ///< size.icon: Icon size (S14.1, S14.3). Logical px.
  float size_touch_target;  ///< size.touchTarget: Minimum size of an interactive target; never below 24 (WCAG 2.5.8) (S14.1, S15.8). Logical px.
  float size_progress_height;  ///< size.progress.height: Height of the playback bar at rest (S14.4). Logical px.
  float size_progress_hover;  ///< size.progress.hover: Height of the playback bar while hovered or scrubbed. On TV the bar does not grow (the table's "-"), so the value equals size.progress.height (S14.4). Logical px.
  float size_progress_thumb;  ///< size.progress.thumb: Diameter of the scrubber thumb (S14.4). Logical px.
  float size_progress_chapter_gap;  ///< size.progress.chapterGap: Gap that separates chapters on the playback bar (S8.3). Logical px.
  float size_marker;  ///< size.marker: Size of timeline marker icons on the playback bar (S8.3). Logical px.
  float size_thumbnail_width;  ///< size.thumbnail.width: Width of the scrubbing thumbnail preview; the height follows the aspect ratio of the tile (S8.4). Logical px.
  float radius_control;  ///< radius.control: Corner radius of buttons, badges and tooltips (S14.1). Logical px.
  float radius_menu;  ///< radius.menu: Corner radius of menus and panels (S14.1). Logical px.
  float spacing_xs;  ///< spacing.xs: Spacing step xs (S14.1). Logical px.
  float spacing_sm;  ///< spacing.sm: Spacing step sm (S14.1). Logical px.
  float spacing_md;  ///< spacing.md: Spacing step md (S14.1). Logical px.
  float spacing_lg;  ///< spacing.lg: Spacing step lg (S14.1). Logical px.
  float spacing_xl;  ///< spacing.xl: Spacing step xl (S14.1). Logical px.
  std::string_view font_family_ui;  ///< font.family.ui: UI font family. "system" selects the platform UI font: the system-ui stack on web, sans-serif (Roboto) on Android, the system font on Apple, HarmonyOS Sans, the Roku system font (S14.1). Empty = platform UI font.
  float font_size_body;  ///< font.size.body: Body text: menus, buttons, tooltips (S14.1). Logical px.
  float font_size_caption;  ///< font.size.caption: Small text: badges, secondary labels (S14.1). Logical px.
  float font_size_title;  ///< font.size.title: Titles: content title, screen headings (S14.1). Logical px.
  float font_size_time;  ///< font.size.time: Elapsed, remaining and duration time display (S14.1). Logical px.
  int font_weight_regular;  ///< font.weight.regular: Regular text weight (S14.1).
  int font_weight_bold;  ///< font.weight.bold: Bold text weight: titles, badges, emphasis (S14.1).
  std::chrono::milliseconds motion_duration_fast;  ///< motion.duration.fast: Short transitions: focus changes, toggles, tooltips (S14.1).
  std::chrono::milliseconds motion_duration_normal;  ///< motion.duration.normal: Default transitions: showing and hiding controls, menus (S14.1).
  std::chrono::milliseconds motion_duration_slow;  ///< motion.duration.slow: Large transitions: screens and panels (S14.1).
  CubicBezier motion_easing_standard;  ///< motion.easing.standard: Standard easing curve of UI transitions, cubic-bezier(0.2, 0, 0, 1) (S14.1).
  float focus_scale;  ///< focus.scale: Scale of the focused control when ui.tv.focusStyle is scale or both (S14.1, S14.5).
  float focus_ring_width;  ///< focus.ringWidth: Width of the focus ring when ui.tv.focusStyle is ring or both, and on non-TV layouts (S14.1, S14.5). Logical px.
};

/// The layout-dependent tokens of one layout (sizes and font sizes).
struct LayoutTokens {
  float size_icon;  ///< size.icon
  float size_progress_height;  ///< size.progress.height
  float size_progress_hover;  ///< size.progress.hover
  float size_progress_thumb;  ///< size.progress.thumb
  float size_marker;  ///< size.marker
  float size_thumbnail_width;  ///< size.thumbnail.width
  float font_size_body;  ///< font.size.body
  float font_size_caption;  ///< font.size.caption
  float font_size_title;  ///< font.size.title
  float font_size_time;  ///< font.size.time
};

/// Theme "dark" with layout "mobile".
inline constexpr Tokens kDark{
    .color_primary = 0x3D7EFFFFu,
    .color_on_primary = 0x000000FFu,
    .color_surface = 0x000000FFu,
    .color_on_surface = 0xFFFFFFFFu,
    .color_on_surface_muted = 0xFFFFFFB3u,
    .color_progress_track = 0xFFFFFF33u,
    .color_progress_seekable = 0xFFFFFF4Du,
    .color_progress_buffered = 0xFFFFFF66u,
    .color_progress_played = 0x3D7EFFFFu,
    .color_progress_thumb = 0x3D7EFFFFu,
    .color_progress_ad = 0xFFC107FFu,
    .color_progress_heatmap = 0xFFFFFF40u,
    .color_live = 0xE53935FFu,
    .color_focus = 0xFFFFFFFFu,
    .color_error = 0xFF5252FFu,
    .color_scrim = 0x000000FFu,
    .color_badge_background = 0xFFFFFF26u,
    .color_badge_text = 0xFFFFFFFFu,
    .color_badge_border = 0xFFFFFF00u,
    .color_marker_default = 0xFFFFFFFFu,
    .opacity_controls = 1.0f,
    .opacity_surface = 0.6f,
    .opacity_scrim = 0.5f,
    .opacity_disabled = 0.38f,
    .size_icon = 24.0f,
    .size_touch_target = 48.0f,
    .size_progress_height = 4.0f,
    .size_progress_hover = 6.0f,
    .size_progress_thumb = 12.0f,
    .size_progress_chapter_gap = 2.0f,
    .size_marker = 16.0f,
    .size_thumbnail_width = 160.0f,
    .radius_control = 8.0f,
    .radius_menu = 12.0f,
    .spacing_xs = 4.0f,
    .spacing_sm = 8.0f,
    .spacing_md = 12.0f,
    .spacing_lg = 16.0f,
    .spacing_xl = 24.0f,
    .font_family_ui = "",
    .font_size_body = 14.0f,
    .font_size_caption = 12.0f,
    .font_size_title = 18.0f,
    .font_size_time = 14.0f,
    .font_weight_regular = 400,
    .font_weight_bold = 700,
    .motion_duration_fast = std::chrono::milliseconds{100},
    .motion_duration_normal = std::chrono::milliseconds{200},
    .motion_duration_slow = std::chrono::milliseconds{300},
    .motion_easing_standard = CubicBezier{0.2f, 0.0f, 0.0f, 1.0f},
    .focus_scale = 1.1f,
    .focus_ring_width = 3.0f,
};

/// Theme "light" with layout "mobile".
inline constexpr Tokens kLight{
    .color_primary = 0x2563EBFFu,
    .color_on_primary = 0xFFFFFFFFu,
    .color_surface = 0xFFFFFFFFu,
    .color_on_surface = 0x1F1F1FFFu,
    .color_on_surface_muted = 0x1F1F1FB3u,
    .color_progress_track = 0x1F1F1F33u,
    .color_progress_seekable = 0x1F1F1F4Du,
    .color_progress_buffered = 0x1F1F1F66u,
    .color_progress_played = 0x2563EBFFu,
    .color_progress_thumb = 0x2563EBFFu,
    .color_progress_ad = 0xB45309FFu,
    .color_progress_heatmap = 0x1F1F1F40u,
    .color_live = 0xD32F2FFFu,
    .color_focus = 0x1F1F1FFFu,
    .color_error = 0xC62828FFu,
    .color_scrim = 0x000000FFu,
    .color_badge_background = 0x1F1F1F1Fu,
    .color_badge_text = 0x1F1F1FFFu,
    .color_badge_border = 0x1F1F1F00u,
    .color_marker_default = 0x1F1F1FFFu,
    .opacity_controls = 1.0f,
    .opacity_surface = 0.9f,
    .opacity_scrim = 0.5f,
    .opacity_disabled = 0.38f,
    .size_icon = 24.0f,
    .size_touch_target = 48.0f,
    .size_progress_height = 4.0f,
    .size_progress_hover = 6.0f,
    .size_progress_thumb = 12.0f,
    .size_progress_chapter_gap = 2.0f,
    .size_marker = 16.0f,
    .size_thumbnail_width = 160.0f,
    .radius_control = 8.0f,
    .radius_menu = 12.0f,
    .spacing_xs = 4.0f,
    .spacing_sm = 8.0f,
    .spacing_md = 12.0f,
    .spacing_lg = 16.0f,
    .spacing_xl = 24.0f,
    .font_family_ui = "",
    .font_size_body = 14.0f,
    .font_size_caption = 12.0f,
    .font_size_title = 18.0f,
    .font_size_time = 14.0f,
    .font_weight_regular = 400,
    .font_weight_bold = 700,
    .motion_duration_fast = std::chrono::milliseconds{100},
    .motion_duration_normal = std::chrono::milliseconds{200},
    .motion_duration_slow = std::chrono::milliseconds{300},
    .motion_easing_standard = CubicBezier{0.2f, 0.0f, 0.0f, 1.0f},
    .focus_scale = 1.1f,
    .focus_ring_width = 3.0f,
};

/// Theme "high-contrast" with layout "mobile".
inline constexpr Tokens kHighContrast{
    .color_primary = 0xFFD600FFu,
    .color_on_primary = 0x000000FFu,
    .color_surface = 0x000000FFu,
    .color_on_surface = 0xFFFFFFFFu,
    .color_on_surface_muted = 0xFFFFFFFFu,
    .color_progress_track = 0xFFFFFF66u,
    .color_progress_seekable = 0xFFFFFF8Cu,
    .color_progress_buffered = 0xFFFFFFB3u,
    .color_progress_played = 0xFFD600FFu,
    .color_progress_thumb = 0xFFD600FFu,
    .color_progress_ad = 0x00E5FFFFu,
    .color_progress_heatmap = 0xFFFFFF66u,
    .color_live = 0xFF5252FFu,
    .color_focus = 0xFFFFFFFFu,
    .color_error = 0xFF6E6EFFu,
    .color_scrim = 0x000000FFu,
    .color_badge_background = 0x000000FFu,
    .color_badge_text = 0xFFFFFFFFu,
    .color_badge_border = 0xFFFFFFFFu,
    .color_marker_default = 0xFFFFFFFFu,
    .opacity_controls = 1.0f,
    .opacity_surface = 0.9f,
    .opacity_scrim = 0.7f,
    .opacity_disabled = 0.38f,
    .size_icon = 24.0f,
    .size_touch_target = 48.0f,
    .size_progress_height = 4.0f,
    .size_progress_hover = 6.0f,
    .size_progress_thumb = 12.0f,
    .size_progress_chapter_gap = 2.0f,
    .size_marker = 16.0f,
    .size_thumbnail_width = 160.0f,
    .radius_control = 8.0f,
    .radius_menu = 12.0f,
    .spacing_xs = 4.0f,
    .spacing_sm = 8.0f,
    .spacing_md = 12.0f,
    .spacing_lg = 16.0f,
    .spacing_xl = 24.0f,
    .font_family_ui = "",
    .font_size_body = 14.0f,
    .font_size_caption = 12.0f,
    .font_size_title = 18.0f,
    .font_size_time = 14.0f,
    .font_weight_regular = 400,
    .font_weight_bold = 700,
    .motion_duration_fast = std::chrono::milliseconds{100},
    .motion_duration_normal = std::chrono::milliseconds{200},
    .motion_duration_slow = std::chrono::milliseconds{300},
    .motion_easing_standard = CubicBezier{0.2f, 0.0f, 0.0f, 1.0f},
    .focus_scale = 1.1f,
    .focus_ring_width = 4.0f,
};

/// Layout "mobile".
inline constexpr LayoutTokens kMobile{
    .size_icon = 24.0f,
    .size_progress_height = 4.0f,
    .size_progress_hover = 6.0f,
    .size_progress_thumb = 12.0f,
    .size_marker = 16.0f,
    .size_thumbnail_width = 160.0f,
    .font_size_body = 14.0f,
    .font_size_caption = 12.0f,
    .font_size_title = 18.0f,
    .font_size_time = 14.0f,
};

/// Layout "desktop".
inline constexpr LayoutTokens kDesktop{
    .size_icon = 28.0f,
    .size_progress_height = 4.0f,
    .size_progress_hover = 6.0f,
    .size_progress_thumb = 12.0f,
    .size_marker = 16.0f,
    .size_thumbnail_width = 160.0f,
    .font_size_body = 14.0f,
    .font_size_caption = 12.0f,
    .font_size_title = 18.0f,
    .font_size_time = 14.0f,
};

/// Layout "tv".
inline constexpr LayoutTokens kTv{
    .size_icon = 40.0f,
    .size_progress_height = 8.0f,
    .size_progress_hover = 8.0f,
    .size_progress_thumb = 16.0f,
    .size_marker = 24.0f,
    .size_thumbnail_width = 320.0f,
    .font_size_body = 21.0f,
    .font_size_caption = 18.0f,
    .font_size_title = 27.0f,
    .font_size_time = 21.0f,
};

inline constexpr std::string_view kDefaultTheme = "dark";
inline constexpr std::string_view kDefaultLayout = "mobile";

/// A copy of `tokens` with the layout-dependent values of `layout`.
constexpr Tokens with_layout(Tokens tokens, const LayoutTokens& layout) noexcept {
  tokens.size_icon = layout.size_icon;
  tokens.size_progress_height = layout.size_progress_height;
  tokens.size_progress_hover = layout.size_progress_hover;
  tokens.size_progress_thumb = layout.size_progress_thumb;
  tokens.size_marker = layout.size_marker;
  tokens.size_thumbnail_width = layout.size_thumbnail_width;
  tokens.font_size_body = layout.font_size_body;
  tokens.font_size_caption = layout.font_size_caption;
  tokens.font_size_title = layout.font_size_title;
  tokens.font_size_time = layout.font_size_time;
  return tokens;
}

/// The tokens of a built-in theme (layout "mobile"), or std::nullopt for an unknown name.
constexpr std::optional<Tokens> theme(std::string_view name) noexcept {
  if (name == "dark") return kDark;
  if (name == "light") return kLight;
  if (name == "high-contrast") return kHighContrast;
  return std::nullopt;
}

/// The tokens of a built-in layout, or std::nullopt for an unknown name.
constexpr std::optional<LayoutTokens> layout(std::string_view name) noexcept {
  if (name == "mobile") return kMobile;
  if (name == "desktop") return kDesktop;
  if (name == "tv") return kTv;
  return std::nullopt;
}

/// The tokens of a theme and a layout, or std::nullopt when either name is unknown.
constexpr std::optional<Tokens> resolve(std::string_view theme_name, std::string_view layout_name) noexcept {
  const auto t = theme(theme_name);
  const auto l = layout(layout_name);
  if (!t || !l) return std::nullopt;
  return with_layout(*t, *l);
}

/// Alias token: overriding `target` at runtime also overrides `path`.
struct Reference {
  std::string_view path;
  std::string_view target;
};

inline constexpr Reference kReferences[] = {
    {"color.progress.played", "color.primary"},
    {"color.progress.thumb", "color.progress.played"},
    {"color.badge.text", "color.onSurface"},
    {"color.marker.default", "color.onSurface"},
};

}  // namespace openplayer::tokens
