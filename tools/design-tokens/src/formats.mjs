// Output formats of the design-token build (spec §S14.1). Each renderer takes the token
// model (model.mjs) plus the Style Dictionary token list (for platform names and order)
// and returns the file content. Rules: schemas/tokens/README.md.
//
// Every output is ASCII-only except the JSON files (UTF-8 by definition), so no
// toolchain needs a source-encoding flag (MSVC, BrightScript, CSS without @charset).

import * as color from "./color.mjs";
import { camel, kebab, pascal, snake } from "./model.mjs";

export const HEADER = Object.freeze([
  "Generated from schemas/tokens/openplayer.tokens.json - do not edit.",
  "Regenerate with: pnpm --filter @openplayer/design-tokens build (spec S14.1).",
]);

// ---------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------

const ASCII_MAP = Object.freeze({
  "§": "", "—": "-", "–": "-", "×": "x", "…": "...", "’": "'", "‘": "'", "“": '"', "”": '"',
  "≥": ">=", "≤": "<=", "→": "->", "\u00a0": " ",
});

/** Transliterates the characters used in token descriptions to ASCII; throws on others. */
export function ascii(text) {
  let out = "";
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) out += ch;
    else if (ch in ASCII_MAP) out += ASCII_MAP[ch];
    else throw new Error(`no ASCII transliteration for ${JSON.stringify(ch)} in ${JSON.stringify(text)}`);
  }
  return out;
}

/** Shortest decimal form without exponent. */
export function num(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) throw new Error(`finite number expected, got ${n}`);
  const s = String(n);
  if (!/e/i.test(s)) return s;
  return n.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
}
/** Decimal with a fraction part ("1" → "1.0"), for languages that need one. */
const dec = (n) => (num(n).includes(".") ? num(n) : `${num(n)}.0`);

/** One-line description for comments: ASCII, no comment terminators. */
const doc = (t) => ascii(t.description).replace(/\*\//g, "* /").replace(/--/g, "- -").replace(/\s+/g, " ").trim();

const SYSTEM_FONT = "system";
const CSS_SYSTEM_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif';

/** First family name of a fontFamily value. */
const firstFamily = (v) => (Array.isArray(v) ? v[0] : v);

/**
 * Pairs Style Dictionary tokens (platform names, source order) with model entries and
 * checks that both agree on the token set.
 */
export function entries(model, sdTokens) {
  const out = sdTokens.map((t) => {
    const p = t.path.join(".");
    const info = model.byPath.get(p);
    if (!info) throw new Error(`Style Dictionary token ${p} is not in the model`);
    return { info, name: t.name };
  });
  if (out.length !== model.tokens.length) throw new Error(`Style Dictionary produced ${out.length} tokens, the model has ${model.tokens.length}`);
  return out;
}

const D = (model) => model.defaults;
const base = (model, info) => info.values[D(model).theme][D(model).layout];
/** Modes along a token's axis with the value of each (other axis at its default). */
function modeValues(model, info) {
  const { theme: dt, layout: dl } = D(model);
  if (info.axis === "theme") return model.axes.theme.map((m) => ({ mode: m, value: info.values[m][dl] }));
  if (info.axis === "layout") return model.axes.layout.map((m) => ({ mode: m, value: info.values[dt][m] }));
  return [];
}
const layoutTokens = (list) => list.filter((e) => e.info.axis === "layout");
const isFontSize = (info) => info.path.startsWith("font.size.");

// ---------------------------------------------------------------------------------------
// Web: CSS custom properties
// ---------------------------------------------------------------------------------------

export function cssValue(info, v) {
  switch (info.type) {
    case "color": return color.toHex(v);
    case "dimension": return `${num(v)}px`;
    case "duration": return `${num(v)}ms`;
    case "number": return num(v);
    case "fontWeight": return num(v);
    case "cubicBezier": return `cubic-bezier(${v.map(num).join(", ")})`;
    case "fontFamily": {
      const list = Array.isArray(v) ? v : [v];
      return list.map((f) => (f === SYSTEM_FONT ? CSS_SYSTEM_STACK : /^[a-z-]+$/i.test(f) ? f : JSON.stringify(f))).join(", ");
    }
    default: throw new Error(`no CSS value for $type ${info.type}`);
  }
}

export function renderCss(model, sdTokens) {
  const list = entries(model, sdTokens);
  const varName = (p) => `--op-${kebab(p)}`;
  const decl = (e, v) => `  ${varName(e.info.path)}: ${e.info.ref ? `var(${varName(e.info.ref)})` : cssValue(e.info, v)};`;
  const block = (selector, comment, lines) => (lines.length ? [`/* ${comment} */`, `${selector} {`, ...lines, "}", ""] : []);
  const { theme: dt, layout: dl } = D(model);
  const out = [...HEADER.map((l) => `/* ${l} */`), "", "/*", " * OpenPlayer design tokens as CSS custom properties (--op-<path in kebab-case>).",
    " * The default UI sets data-op-theme and data-op-layout on its root element and applies runtime",
    " * overrides (ui.theme.tokens, ui.setTheme) as inline custom properties on that same element.",
    " * Every selector is wrapped in :where() (specificity 0), so any host rule overrides it.",
    " */", ""];
  out.push(...block(":where(:root)", `Defaults: theme ${dt}, layout ${dl}. Every token.`, list.map((e) => `  /* ${e.info.path}: ${doc(e.info)} */\n${decl(e, base(model, e.info))}`)));
  for (const theme of model.axes.theme) {
    const lines = list.filter((e) => e.info.ref === null && e.info.axis === "theme").map((e) => decl(e, e.info.values[theme][dl]));
    out.push(...block(`:where([data-op-theme="${theme}"])`, `Theme ${theme}: theme-dependent tokens.`, lines));
  }
  for (const layout of model.axes.layout) {
    const lines = list.filter((e) => e.info.ref === null && e.info.axis === "layout").map((e) => decl(e, e.info.values[dt][layout]));
    out.push(...block(`:where([data-op-layout="${layout}"])`, `Layout ${layout}: layout-dependent tokens.`, lines));
  }
  const aliases = list.filter((e) => e.info.ref !== null).map((e) => decl(e, null));
  out.push(...block(":where([data-op-theme], [data-op-layout])",
    "Aliases, re-declared on the themed element so they follow overrides of the tokens they reference.", aliases));
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------
// Web: flat JSON (runtime validation of ui.theme.tokens / ui.setTheme input)
// ---------------------------------------------------------------------------------------

/** Canonical JSON value: colours #RRGGBB(AA), dimensions px, durations ms. */
export function jsonValue(info, v) {
  return info.type === "color" ? color.toHex(v) : v;
}

export function renderJson(model, sdTokens) {
  const list = entries(model, sdTokens);
  const tokens = {};
  for (const e of list) {
    tokens[e.info.path] = {
      type: e.info.type,
      unit: e.info.unit,
      axis: e.info.axis,
      ref: e.info.ref,
      cssVar: `--op-${kebab(e.info.path)}`,
      description: e.info.description,
    };
  }
  const values = {};
  for (const theme of model.axes.theme) {
    values[theme] = {};
    for (const layout of model.axes.layout) {
      values[theme][layout] = Object.fromEntries(list.map((e) => [e.info.path, jsonValue(e.info, e.info.values[theme][layout])]));
    }
  }
  const doc = {
    $comment: `${HEADER.join(" ")} Runtime overrides use these paths, optionally suffixed @<layout> (spec S14.1); see schemas/tokens/README.md.`,
    defaults: model.defaults,
    themes: model.axes.theme,
    layouts: model.axes.layout,
    tokens,
    values,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------
// Android Views: res/values/op_tokens.xml (default theme and layout)
// ---------------------------------------------------------------------------------------

const xmlText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function renderAndroidXml(model, sdTokens) {
  const list = entries(model, sdTokens);
  const { theme: dt, layout: dl } = D(model);
  const out = ['<?xml version="1.0" encoding="utf-8"?>', "<!--", ...HEADER.map((l) => `  ${l}`),
    `  Values of theme "${dt}" and layout "${dl}". The other themes and layouts are applied at runtime`,
    "  from OpTokens.kt (dev.openplayer.ui.tokens.OpTokens.resolve(theme, layout)), because ui.theme and",
    "  ui.layout are configuration, not Android resource qualifiers. See schemas/tokens/README.md.",
    "-->", '<resources xmlns:tools="http://schemas.android.com/tools" tools:ignore="UnusedResources">'];
  for (const e of list) {
    const { info, name } = e;
    const v = base(model, info);
    out.push(`    <!-- ${info.path}: ${doc(info)} -->`);
    if (info.ref !== null) {
      const target = `op_${snake(info.ref)}`;
      const kind = { color: "color", dimension: "dimen" }[info.type];
      if (!kind) throw new Error(`Android alias of $type ${info.type} is not supported`);
      out.push(`    <${kind === "dimen" ? "dimen" : "color"} name="op_${name}">@${kind}/${target}</${kind === "dimen" ? "dimen" : "color"}>`);
      continue;
    }
    switch (info.type) {
      case "color": out.push(`    <color name="op_${name}">${color.toArgbResource(v)}</color>`); break;
      case "dimension": out.push(`    <dimen name="op_${name}">${num(v)}${isFontSize(info) ? "sp" : "dp"}</dimen>`); break;
      case "number": out.push(`    <item name="op_${name}" type="dimen" format="float">${num(v)}</item>`); break;
      case "duration": case "fontWeight": out.push(`    <integer name="op_${name}">${Math.round(v)}</integer>`); break;
      case "fontFamily": out.push(`    <string name="op_${name}" translatable="false">${xmlText(firstFamily(v) === SYSTEM_FONT ? "sans-serif" : firstFamily(v))}</string>`); break;
      case "cubicBezier":
        ["x1", "y1", "x2", "y2"].forEach((s, i) => out.push(`    <item name="op_${name}_${s}" type="dimen" format="float">${num(v[i])}</item>`));
        break;
      default: throw new Error(`no Android resource for $type ${info.type}`);
    }
  }
  out.push("</resources>", "");
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------
// Jetpack Compose: OpTokens.kt
// ---------------------------------------------------------------------------------------

const COMPOSE_FAMILIES = Object.freeze({ system: "FontFamily.Default", "sans-serif": "FontFamily.SansSerif", serif: "FontFamily.Serif", monospace: "FontFamily.Monospace", cursive: "FontFamily.Cursive" });

function kotlinType(info) {
  switch (info.type) {
    case "color": return "Color";
    case "dimension": return isFontSize(info) ? "TextUnit" : "Dp";
    case "number": return "Float";
    case "duration": return "Int";
    case "fontWeight": return "FontWeight";
    case "fontFamily": return "FontFamily";
    case "cubicBezier": return "CubicBezierEasing";
    default: throw new Error(`no Kotlin type for $type ${info.type}`);
  }
}

function kotlinValue(info, v) {
  switch (info.type) {
    case "color": return `Color(${color.toComposeLiteral(v)})`;
    case "dimension": return `${num(v)}.${isFontSize(info) ? "sp" : "dp"}`;
    case "number": return `${num(v)}f`;
    case "duration": return String(Math.round(v));
    case "fontWeight": return `FontWeight(${v})`;
    case "fontFamily": {
      const f = COMPOSE_FAMILIES[firstFamily(v)];
      if (!f) throw new Error(`${info.path}: Compose output supports the families ${Object.keys(COMPOSE_FAMILIES).join(", ")}`);
      return f;
    }
    case "cubicBezier": return `CubicBezierEasing(${v.map((n) => `${num(n)}f`).join(", ")})`;
    default: throw new Error(`no Kotlin value for $type ${info.type}`);
  }
}

const kotlinUnit = (info) => (info.type === "duration" ? " Milliseconds." : info.type === "dimension" ? (isFontSize(info) ? " sp." : " dp.") : "");

export function renderCompose(model, sdTokens) {
  const list = entries(model, sdTokens);
  const lay = layoutTokens(list);
  const { theme: dt, layout: dl } = D(model);
  const out = [...HEADER.map((l) => `// ${l}`), '@file:Suppress("MagicNumber", "LongParameterList", "unused")', "", "package dev.openplayer.ui.tokens", "",
    "import androidx.compose.animation.core.CubicBezierEasing", "import androidx.compose.runtime.Immutable", "import androidx.compose.ui.graphics.Color",
    "import androidx.compose.ui.text.font.FontFamily", "import androidx.compose.ui.text.font.FontWeight", "import androidx.compose.ui.unit.Dp",
    "import androidx.compose.ui.unit.TextUnit", "import androidx.compose.ui.unit.dp", "import androidx.compose.ui.unit.sp", "",
    "/**", " * Every OpenPlayer design token resolved for one theme and one layout (spec S14.1).", " * Property names are the token paths in camelCase (color.onSurface -> colorOnSurface).", " */",
    "@Immutable", "public data class OpTokenSet("];
  for (const e of list) out.push(`    /** \`${e.info.path}\`: ${doc(e.info)}${kotlinUnit(e.info)} */`, `    public val ${e.name}: ${kotlinType(e.info)},`);
  out.push(")", "", "/** The layout-dependent tokens of one layout (sizes and font sizes). */", "@Immutable", "public data class OpLayoutTokens(");
  for (const e of lay) out.push(`    /** \`${e.info.path}\`${kotlinUnit(e.info)} */`, `    public val ${e.name}: ${kotlinType(e.info)},`);
  out.push(")", "", "/** Built-in themes and layouts. */", "public object OpTokens {",
    `    public const val DEFAULT_THEME: String = "${dt}"`, `    public const val DEFAULT_LAYOUT: String = "${dl}"`,
    `    public val THEMES: List<String> = listOf(${model.axes.theme.map((t) => `"${t}"`).join(", ")})`,
    `    public val LAYOUTS: List<String> = listOf(${model.axes.layout.map((t) => `"${t}"`).join(", ")})`, "");
  for (const theme of model.axes.theme) {
    out.push(`    /** Theme "${theme}" with layout "${dl}". */`, `    public val ${pascal(theme)}: OpTokenSet = OpTokenSet(`);
    for (const e of list) out.push(`        ${e.name} = ${kotlinValue(e.info, e.info.values[theme][dl])},`);
    out.push("    )", "");
  }
  for (const layout of model.axes.layout) {
    out.push(`    /** Layout "${layout}". */`, `    public val ${pascal(layout)}: OpLayoutTokens = OpLayoutTokens(`);
    for (const e of lay) out.push(`        ${e.name} = ${kotlinValue(e.info, e.info.values[dt][layout])},`);
    out.push("    )", "");
  }
  out.push("    /** Alias tokens: path -> path of the referenced token. Overriding a referenced token also overrides its aliases. */",
    "    public val REFERENCES: Map<String, String> = mapOf(",
    ...list.filter((e) => e.info.ref).map((e) => `        "${e.info.path}" to "${e.info.ref}",`), "    )", "",
    "    /** The tokens of a built-in theme (layout \"" + dl + "\"), or null for an unknown name. */",
    "    public fun theme(name: String): OpTokenSet? = when (name) {",
    ...model.axes.theme.map((t) => `        "${t}" -> ${pascal(t)}`), "        else -> null", "    }", "",
    "    /** The tokens of a built-in layout, or null for an unknown name. */",
    "    public fun layout(name: String): OpLayoutTokens? = when (name) {",
    ...model.axes.layout.map((l) => `        "${l}" -> ${pascal(l)}`), "        else -> null", "    }", "",
    "    /** The tokens of a theme and a layout, or null when either name is unknown. */",
    "    public fun resolve(theme: String, layout: String): OpTokenSet? {",
    "        val tokens = this.theme(theme) ?: return null", "        val sizes = this.layout(layout) ?: return null", "        return tokens.withLayout(sizes)", "    }", "}", "",
    "/** Returns a copy of these tokens with the layout-dependent values of [layout]. */",
    "public fun OpTokenSet.withLayout(layout: OpLayoutTokens): OpTokenSet = copy(",
    ...lay.map((e) => `    ${e.name} = layout.${e.name},`), ")", "");
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------
// Apple: OPTokens.swift
// ---------------------------------------------------------------------------------------

function swiftType(info) {
  switch (info.type) {
    case "color": return "OPColor";
    case "dimension": return "CGFloat";
    case "number": return "Double";
    case "duration": return "TimeInterval";
    case "fontWeight": return "Int";
    case "fontFamily": return "String?";
    case "cubicBezier": return "OPCubicBezier";
    default: throw new Error(`no Swift type for $type ${info.type}`);
  }
}

function swiftValue(info, v) {
  switch (info.type) {
    case "color": return `OPColor(rgba: 0x${color.toHex8(v).slice(1)})`;
    case "dimension": return num(v);
    case "number": return num(v);
    case "duration": return num(v / 1000);
    case "fontWeight": return String(v);
    case "fontFamily": return firstFamily(v) === SYSTEM_FONT ? "nil" : JSON.stringify(ascii(firstFamily(v)));
    case "cubicBezier": return `OPCubicBezier(${v.map(num).join(", ")})`;
    default: throw new Error(`no Swift value for $type ${info.type}`);
  }
}

const swiftUnit = (info) => (info.type === "duration" ? " Seconds (token value in ms / 1000)." : info.type === "dimension" ? " Points." : info.type === "fontFamily" ? " nil selects the system font." : info.type === "fontWeight" ? " Numeric weight 1-1000; see OPTokens.fontWeight(_:)." : "");

export function renderSwift(model, sdTokens) {
  const list = entries(model, sdTokens);
  const lay = layoutTokens(list);
  const { theme: dt, layout: dl } = D(model);
  const out = [...HEADER.map((l) => `// ${l}`), "", "import CoreGraphics", "import Foundation", "#if canImport(SwiftUI)", "import SwiftUI", "#endif",
    "#if canImport(UIKit)", "import UIKit", "#elseif canImport(AppKit)", "import AppKit", "#endif", "",
    "/// An sRGB colour with 8-bit channels, stored as 0xRRGGBBAA (spec S14.1).",
    "public struct OPColor: Hashable, Sendable {",
    "    public var rgba: UInt32", "", "    public init(rgba: UInt32) {", "        self.rgba = rgba", "    }", "",
    "    public var red: Double { Double((rgba >> 24) & 0xFF) / 255 }", "    public var green: Double { Double((rgba >> 16) & 0xFF) / 255 }",
    "    public var blue: Double { Double((rgba >> 8) & 0xFF) / 255 }", "    public var alpha: Double { Double(rgba & 0xFF) / 255 }",
    "#if canImport(SwiftUI)", "", "    public var color: Color { Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha) }", "#endif",
    "#if canImport(UIKit)", "", "    public var uiColor: UIColor { UIColor(red: CGFloat(red), green: CGFloat(green), blue: CGFloat(blue), alpha: CGFloat(alpha)) }",
    "#elseif canImport(AppKit)", "", "    public var nsColor: NSColor { NSColor(srgbRed: CGFloat(red), green: CGFloat(green), blue: CGFloat(blue), alpha: CGFloat(alpha)) }", "#endif", "}", "",
    "/// A cubic Bezier easing curve, as CSS cubic-bezier(x1, y1, x2, y2).", "public struct OPCubicBezier: Hashable, Sendable {",
    "    public var x1: Double", "    public var y1: Double", "    public var x2: Double", "    public var y2: Double", "",
    "    public init(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) {", "        self.x1 = x1", "        self.y1 = y1", "        self.x2 = x2", "        self.y2 = y2", "    }",
    "#if canImport(SwiftUI)", "", "    /// A SwiftUI animation with this curve.", "    public func animation(duration: TimeInterval) -> Animation {",
    "        .timingCurve(x1, y1, x2, y2, duration: duration)", "    }", "#endif", "}", "",
    "/// Every OpenPlayer design token resolved for one theme and one layout (spec S14.1).",
    "/// Property names are the token paths in camelCase (color.onSurface -> colorOnSurface).", "public struct OPTokens: Hashable, Sendable {"];
  for (const e of list) out.push(`    /// \`${e.info.path}\`: ${doc(e.info)}${swiftUnit(e.info)}`, `    public var ${e.name}: ${swiftType(e.info)}`);
  out.push("", "    /// The layout-dependent tokens of one layout (sizes and font sizes).", "    public struct Layout: Hashable, Sendable {");
  for (const e of lay) out.push(`        /// \`${e.info.path}\``, `        public var ${e.name}: ${swiftType(e.info)}`);
  out.push("    }", "", `    public static let defaultTheme = "${dt}"`, `    public static let defaultLayout = "${dl}"`,
    `    public static let themes = [${model.axes.theme.map((t) => `"${t}"`).join(", ")}]`, `    public static let layouts = [${model.axes.layout.map((t) => `"${t}"`).join(", ")}]`, "");
  for (const theme of model.axes.theme) {
    out.push(`    /// Theme "${theme}" with layout "${dl}".`, `    public static let ${camel(theme)} = OPTokens(`);
    out.push(list.map((e) => `        ${e.name}: ${swiftValue(e.info, e.info.values[theme][dl])}`).join(",\n"), "    )", "");
  }
  out.push("    /// Alias tokens: path -> path of the referenced token. Overriding a referenced token also overrides its aliases.",
    "    public static let references: [String: String] = [", list.filter((e) => e.info.ref).map((e) => `        "${e.info.path}": "${e.info.ref}"`).join(",\n"), "    ]", "",
    `    /// The tokens of a built-in theme (layout "${dl}"), or nil for an unknown name.`, "    public static func theme(named name: String) -> OPTokens? {", "        switch name {",
    ...model.axes.theme.map((t) => `        case "${t}": return .${camel(t)}`), "        default: return nil", "        }", "    }", "",
    "    /// The tokens of a built-in layout, or nil for an unknown name.", "    public static func layout(named name: String) -> Layout? {", "        switch name {",
    ...model.axes.layout.map((l) => `        case "${l}": return .${camel(l)}`), "        default: return nil", "        }", "    }", "",
    "    /// The tokens of a theme and a layout, or nil when either name is unknown.", "    public static func resolve(theme: String, layout: String) -> OPTokens? {",
    "        guard let tokens = Self.theme(named: theme), let sizes = Self.layout(named: layout) else { return nil }", "        return tokens.with(layout: sizes)", "    }", "",
    "    /// A copy of these tokens with the layout-dependent values of `layout`.", "    public func with(layout: Layout) -> OPTokens {", "        var copy = self",
    ...lay.map((e) => `        copy.${e.name} = layout.${e.name}`), "        return copy", "    }", "}", "", "extension OPTokens.Layout {");
  for (const layout of model.axes.layout) {
    out.push(`    /// Layout "${layout}".`, `    public static let ${camel(layout)} = OPTokens.Layout(`);
    out.push(lay.map((e) => `        ${e.name}: ${swiftValue(e.info, e.info.values[dt][layout])}`).join(",\n"), "    )");
  }
  out.push("}", "", "#if canImport(SwiftUI)", "extension OPTokens {", "    /// The SwiftUI weight nearest to a numeric font weight (1-1000).",
    "    public static func fontWeight(_ value: Int) -> Font.Weight {", "        switch value {", "        case ..<150: return .ultraLight", "        case ..<250: return .thin",
    "        case ..<350: return .light", "        case ..<450: return .regular", "        case ..<550: return .medium", "        case ..<650: return .semibold",
    "        case ..<750: return .bold", "        case ..<850: return .heavy", "        default: return .black", "        }", "    }", "}", "#endif", "");
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------
// C++: op_tokens.hpp
// ---------------------------------------------------------------------------------------

function cppType(info) {
  switch (info.type) {
    case "color": return "Color";
    case "dimension": return "float";
    case "number": return "float";
    case "duration": return "std::chrono::milliseconds";
    case "fontWeight": return "int";
    case "fontFamily": return "std::string_view";
    case "cubicBezier": return "CubicBezier";
    default: throw new Error(`no C++ type for $type ${info.type}`);
  }
}

function cppValue(info, v) {
  switch (info.type) {
    case "color": return color.toCppLiteral(v);
    case "dimension": case "number": return `${dec(v)}f`;
    case "duration": return `std::chrono::milliseconds{${Math.round(v)}}`;
    case "fontWeight": return String(v);
    case "fontFamily": return firstFamily(v) === SYSTEM_FONT ? '""' : JSON.stringify(ascii(firstFamily(v)));
    case "cubicBezier": return `CubicBezier{${v.map((n) => `${dec(n)}f`).join(", ")}}`;
    default: throw new Error(`no C++ value for $type ${info.type}`);
  }
}

const cppUnit = (info) => (info.type === "dimension" ? " Logical px." : info.type === "fontFamily" ? ' Empty = platform UI font.' : "");

export function renderCpp(model, sdTokens) {
  const list = entries(model, sdTokens);
  const lay = layoutTokens(list);
  const { theme: dt, layout: dl } = D(model);
  const out = [...HEADER.map((l) => `// ${l}`), "//", "// OpenPlayer design tokens for C++20 UIs (spec S14.1). Colours are 0xRRGGBBAA.", "", "#pragma once", "",
    "#include <chrono>", "#include <cstdint>", "#include <optional>", "#include <string_view>", "", "namespace openplayer::tokens {", "",
    "/// sRGB colour as 0xRRGGBBAA.", "using Color = std::uint32_t;", "", "/// Cubic Bezier easing curve, as CSS cubic-bezier(x1, y1, x2, y2).",
    "struct CubicBezier {", "  float x1;", "  float y1;", "  float x2;", "  float y2;", "};", "",
    "/// Every token resolved for one theme and one layout. Member names are the token paths in snake_case.", "struct Tokens {"];
  for (const e of list) out.push(`  ${cppType(e.info)} ${e.name};  ///< ${e.info.path}: ${doc(e.info)}${cppUnit(e.info)}`);
  out.push("};", "", "/// The layout-dependent tokens of one layout (sizes and font sizes).", "struct LayoutTokens {");
  for (const e of lay) out.push(`  ${cppType(e.info)} ${e.name};  ///< ${e.info.path}`);
  out.push("};", "");
  for (const theme of model.axes.theme) {
    out.push(`/// Theme "${theme}" with layout "${dl}".`, `inline constexpr Tokens k${pascal(theme)}{`);
    for (const e of list) out.push(`    .${e.name} = ${cppValue(e.info, e.info.values[theme][dl])},`);
    out.push("};", "");
  }
  for (const layout of model.axes.layout) {
    out.push(`/// Layout "${layout}".`, `inline constexpr LayoutTokens k${pascal(layout)}{`);
    for (const e of lay) out.push(`    .${e.name} = ${cppValue(e.info, e.info.values[dt][layout])},`);
    out.push("};", "");
  }
  out.push(`inline constexpr std::string_view kDefaultTheme = "${dt}";`, `inline constexpr std::string_view kDefaultLayout = "${dl}";`, "",
    "/// A copy of `tokens` with the layout-dependent values of `layout`.", "constexpr Tokens with_layout(Tokens tokens, const LayoutTokens& layout) noexcept {",
    ...lay.map((e) => `  tokens.${e.name} = layout.${e.name};`), "  return tokens;", "}", "",
    "/// The tokens of a built-in theme (layout \"" + dl + "\"), or std::nullopt for an unknown name.", "constexpr std::optional<Tokens> theme(std::string_view name) noexcept {",
    ...model.axes.theme.map((t) => `  if (name == "${t}") return k${pascal(t)};`), "  return std::nullopt;", "}", "",
    "/// The tokens of a built-in layout, or std::nullopt for an unknown name.", "constexpr std::optional<LayoutTokens> layout(std::string_view name) noexcept {",
    ...model.axes.layout.map((l) => `  if (name == "${l}") return k${pascal(l)};`), "  return std::nullopt;", "}", "",
    "/// The tokens of a theme and a layout, or std::nullopt when either name is unknown.", "constexpr std::optional<Tokens> resolve(std::string_view theme_name, std::string_view layout_name) noexcept {",
    "  const auto t = theme(theme_name);", "  const auto l = layout(layout_name);", "  if (!t || !l) return std::nullopt;", "  return with_layout(*t, *l);", "}", "",
    "/// Alias token: overriding `target` at runtime also overrides `path`.", "struct Reference {", "  std::string_view path;", "  std::string_view target;", "};", "",
    "inline constexpr Reference kReferences[] = {", ...list.filter((e) => e.info.ref).map((e) => `    {"${e.info.path}", "${e.info.ref}"},`), "};", "",
    "}  // namespace openplayer::tokens", "");
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------
// Roku: OpTokens.brs
// ---------------------------------------------------------------------------------------

function brsValue(info, v) {
  switch (info.type) {
    case "color": return `"${color.toRokuString(v)}"`;
    case "dimension": return num(v);
    case "number": return dec(v);
    case "duration": case "fontWeight": return String(Math.round(v));
    case "fontFamily": return firstFamily(v) === SYSTEM_FONT ? '"font:SystemFontFile"' : JSON.stringify(ascii(firstFamily(v)));
    case "cubicBezier": return `[${v.map(dec).join(", ")}]`;
    default: throw new Error(`no BrightScript value for $type ${info.type}`);
  }
}

export function renderRoku(model, sdTokens) {
  const list = entries(model, sdTokens);
  const { theme: dt, layout: dl } = D(model);
  const aa = (fn, comment, rows) => [`' ${comment}`, `function ${fn}() as Object`, "    return {", ...rows, "    }", "end function", ""];
  const out = [...HEADER.map((l) => `' ${l}`), "'", "' OpenPlayer design tokens for Roku SceneGraph UIs (spec S14.1). Keys are token paths",
    "' (associative-array keys are case-insensitive; every path is unique ignoring case). Colours are",
    "' 0xRRGGBBAA strings, sizes FHD (1920x1080) pixels, durations milliseconds.", "",
    "' Returns the tokens of a theme and a layout as a flat associative array keyed by token path.",
    `' theme: ${model.axes.theme.map((t) => `"${t}"`).join(" | ")}; layout: ${model.axes.layout.map((t) => `"${t}"`).join(" | ")}.`,
    `' Unknown names fall back to theme "${dt}" and layout "${dl}"; Roku UIs pass layout "tv".`,
    `function OpTokens(theme = "${dt}" as String, layout = "tv" as String) as Object`, "    tokens = OpTokensBase()"];
  const themes = model.axes.theme.filter((t) => t !== dt);
  const layouts = model.axes.layout.filter((l) => l !== dl);
  themes.forEach((t, i) => out.push(`    ${i === 0 ? "if" : "else if"} theme = "${t}" then`, `        tokens.Append(OpTokensTheme${pascal(t)}())`));
  if (themes.length) out.push("    end if");
  layouts.forEach((l, i) => out.push(`    ${i === 0 ? "if" : "else if"} layout = "${l}" then`, `        tokens.Append(OpTokensLayout${pascal(l)}())`));
  if (layouts.length) out.push("    end if");
  out.push("    return tokens", "end function", "");
  out.push(...aa("OpTokensBase", `Every token for theme "${dt}" and layout "${dl}".`,
    list.map((e) => `        "${e.info.path}": ${brsValue(e.info, base(model, e.info))}`)));
  for (const t of themes) {
    out.push(...aa(`OpTokensTheme${pascal(t)}`, `Theme "${t}": theme-dependent tokens.`,
      list.filter((e) => e.info.axis === "theme").map((e) => `        "${e.info.path}": ${brsValue(e.info, e.info.values[t][dl])}`)));
  }
  for (const l of layouts) {
    out.push(...aa(`OpTokensLayout${pascal(l)}`, `Layout "${l}": layout-dependent tokens.`,
      list.filter((e) => e.info.axis === "layout").map((e) => `        "${e.info.path}": ${brsValue(e.info, e.info.values[dt][l])}`)));
  }
  out.push(...aa("OpTokensReferences", "Alias tokens: path -> path of the referenced token. Overriding a referenced token also overrides its aliases.",
    list.filter((e) => e.info.ref).map((e) => `        "${e.info.path}": "${e.info.ref}"`)));
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------
// HarmonyOS: resources/base/element/{color,float,integer,string}.json
// ---------------------------------------------------------------------------------------

/** HarmonyOS resource file that holds a token's values. */
export function harmonyResource(info) {
  switch (info.type) {
    case "color": return "color";
    case "dimension": case "number": return "float";
    case "duration": case "fontWeight": return "integer";
    case "fontFamily": case "cubicBezier": return "string";
    default: throw new Error(`no HarmonyOS resource for $type ${info.type}`);
  }
}

function harmonyValue(info, v) {
  switch (info.type) {
    case "color": return color.toArgbResource(v);
    case "dimension": return `${num(v)}${isFontSize(info) ? "fp" : "vp"}`;
    case "number": return num(v);
    case "duration": case "fontWeight": return Math.round(v);
    case "fontFamily": return firstFamily(v) === SYSTEM_FONT ? "HarmonyOS Sans" : firstFamily(v);
    case "cubicBezier": return `cubic-bezier(${v.map(num).join(", ")})`;
    default: throw new Error(`no HarmonyOS value for $type ${info.type}`);
  }
}

/** HarmonyOS name of a token for a mode: op_<token> (default) or op_<axis>_<mode>_<token>. */
export const harmonyName = (p, axis = null, mode = null) => (axis ? `op_${axis}_${snake(mode)}_${snake(p)}` : `op_${snake(p)}`);

export function renderHarmony(model, sdTokens, resource) {
  const list = entries(model, sdTokens).filter((e) => harmonyResource(e.info) === resource);
  const items = [];
  const push = (e, name, axis, mode, v) => {
    if (e.info.ref !== null && resource === "color") items.push({ name, value: `$color:${harmonyName(e.info.ref, axis, mode)}` });
    else if (e.info.ref !== null) throw new Error(`HarmonyOS alias of $type ${e.info.type} is not supported`);
    else items.push({ name, value: harmonyValue(e.info, v) });
  };
  for (const e of list) push(e, harmonyName(e.info.path), null, null, base(model, e.info));
  for (const e of list) for (const { mode, value } of modeValues(model, e.info)) push(e, harmonyName(e.info.path, e.info.axis, mode), e.info.axis, mode, value);
  return `${JSON.stringify({ [resource]: items }, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------
// Index of the generated folder
// ---------------------------------------------------------------------------------------

export function renderIndex(model) {
  const t = model.tokens.length;
  return [`<!-- ${HEADER[0]} -->`, `<!-- ${HEADER[1]} -->`, "", "# Generated design tokens", "",
    `${t} tokens, themes ${model.axes.theme.join(", ")} (default ${model.defaults.theme}), layouts ${model.axes.layout.join(", ")} (default ${model.defaults.layout}).`,
    "Source, rules and the platform mapping: [../README.md](../README.md).", "",
    "| File | Platform | Content |", "|---|---|---|",
    "| `web/tokens.css` | web, TV web | CSS custom properties `--op-<kebab-path>`; `data-op-theme` / `data-op-layout` blocks |",
    "| `web/tokens.json` | all (runtime validation) | token metadata and the value of every token for every theme and layout |",
    "| `android/values/op_tokens.xml` | Android Views | default theme and layout as resources `op_<snake_path>` |",
    "| `compose/OpTokens.kt` | Jetpack Compose | `OpTokenSet` per theme, `OpLayoutTokens` per layout |",
    "| `apple/OPTokens.swift` | SwiftUI, UIKit, AppKit | `OPTokens` per theme, `OPTokens.Layout` per layout |",
    "| `cpp/op_tokens.hpp` | C++20 | `constexpr` `Tokens` per theme, `LayoutTokens` per layout |",
    "| `roku/OpTokens.brs` | Roku SceneGraph | `OpTokens(theme, layout)` returns a flat associative array |",
    "| `harmony/resources/base/element/*.json` | HarmonyOS | `op_<snake_path>` (default) and `op_<axis>_<mode>_<snake_path>` |", "",
    "The HarmonyOS element files carry no header because JSON has no comments and the resource",
    "compiler accepts only resource-type keys; they are generated all the same.", ""].join("\n");
}
