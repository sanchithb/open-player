// Colour utilities for the OpenPlayer design-token build (spec §S14.1, §S15.8).
//
// Internal representation: { r, g, b, a } with 8-bit integer channels (0–255) in sRGB.
// Sources use DTCG 2025.10 colour objects; outputs use the platform notations below.

/** @typedef {{ r: number, g: number, b: number, a: number }} Rgba8 */

const HEX_RE = /^#([0-9A-Fa-f]{6})([0-9A-Fa-f]{2})?$/;

/** Rounds a 0–1 fraction to an 8-bit channel value. */
const to8 = (f) => Math.round(f * 255);

/** Formats an 8-bit channel as two upper-case hex digits. */
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, "0");

/**
 * Parses `#RRGGBB` or `#RRGGBBAA` (the §S1 Color notation).
 * @param {string} text
 * @returns {Rgba8}
 */
export function parseHex(text) {
  const m = HEX_RE.exec(text);
  if (!m) throw new Error(`not a #RRGGBB or #RRGGBBAA colour: ${JSON.stringify(text)}`);
  const v = parseInt(m[1], 16);
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255, a: m[2] ? parseInt(m[2], 16) : 255 };
}

/**
 * Converts a DTCG 2025.10 colour value to 8-bit RGBA. Only the `srgb` colour space is
 * accepted (every OpenPlayer platform renders sRGB UI colours). Components and alpha
 * must lie in [0, 1]. When `hex` is present it must agree with the components.
 * @param {unknown} value
 * @returns {Rgba8}
 */
export function fromDtcg(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`colour must be a DTCG colour object, got ${JSON.stringify(value)}`);
  }
  const allowed = new Set(["colorSpace", "components", "alpha", "hex"]);
  for (const k of Object.keys(value)) if (!allowed.has(k)) throw new Error(`unknown colour property "${k}"`);
  const { colorSpace, components, alpha = 1, hex } = /** @type {any} */ (value);
  if (colorSpace !== "srgb") throw new Error(`colorSpace must be "srgb", got ${JSON.stringify(colorSpace)}`);
  if (!Array.isArray(components) || components.length !== 3) throw new Error("components must be an array of 3 numbers");
  for (const c of [...components, alpha]) {
    if (typeof c !== "number" || !Number.isFinite(c) || c < 0 || c > 1) {
      throw new Error(`colour components and alpha must be numbers in [0, 1], got ${JSON.stringify(c)}`);
    }
  }
  const rgba = { r: to8(components[0]), g: to8(components[1]), b: to8(components[2]), a: to8(alpha) };
  if (hex !== undefined) {
    if (typeof hex !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(hex)) throw new Error(`hex must be #RRGGBB, got ${JSON.stringify(hex)}`);
    const h = parseHex(hex);
    if (h.r !== rgba.r || h.g !== rgba.g || h.b !== rgba.b) {
      throw new Error(`hex ${hex} does not match components ${JSON.stringify(components)} (${toHex({ ...rgba, a: 255 })})`);
    }
  }
  return rgba;
}

/**
 * Builds the DTCG 2025.10 colour object for an 8-bit colour: components rounded to four
 * decimals (exact for 8-bit round trips), `alpha` only when below 1, upper-case `hex`.
 * @param {Rgba8} c
 */
export function toDtcg(c) {
  const f = (n) => Math.round((n / 255) * 10000) / 10000;
  /** @type {{colorSpace: string, components: number[], alpha?: number, hex: string}} */
  const o = { colorSpace: "srgb", components: [f(c.r), f(c.g), f(c.b)], hex: `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}` };
  if (c.a !== 255) {
    const { hex, ...rest } = o;
    return { ...rest, alpha: f(c.a), hex };
  }
  return o;
}

/** `#RRGGBB` when opaque, else `#RRGGBBAA` (§S1, CSS, tokens.json). */
export const toHex = (c) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${c.a === 255 ? "" : hex2(c.a)}`;

/** Always `#RRGGBBAA`. */
export const toHex8 = (c) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${hex2(c.a)}`;

/** Android and HarmonyOS resource notation: `#RRGGBB` when opaque, else `#AARRGGBB`. */
export const toArgbResource = (c) => (c.a === 255 ? `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}` : `#${hex2(c.a)}${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`);

/** Jetpack Compose literal for `Color(…)`: `0xAARRGGBB`. */
export const toComposeLiteral = (c) => `0x${hex2(c.a)}${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;

/** C++ literal: `0xRRGGBBAAu` (std::uint32_t). */
export const toCppLiteral = (c) => `0x${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${hex2(c.a)}u`;

/** Roku string form `0xRRGGBBAA` (SceneGraph color fields). */
export const toRokuString = (c) => `0x${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${hex2(c.a)}`;

/** 32-bit unsigned 0xRRGGBBAA. */
export const toRgbaUint32 = (c) => ((c.r << 24) | (c.g << 16) | (c.b << 8) | c.a) >>> 0;

// ---------------------------------------------------------------------------------------
// WCAG 2.2 contrast (§S15.8)
// ---------------------------------------------------------------------------------------

/** sRGB channel (0–255) → linear light (WCAG 2.x definition). */
function linear(channel) {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of an opaque colour (alpha is ignored). */
export function relativeLuminance(c) {
  return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
}

/** WCAG contrast ratio between two opaque colours, 1–21. */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Source-over compositing of `top` (with its alpha multiplied by `opacity`) on an opaque
 * `bottom`, in gamma-encoded sRGB as browsers and platform compositors blend by default.
 * Channels are kept as fractional 0–255 values so chained composites do not accumulate
 * rounding error; the result is opaque.
 * @param {Rgba8} top
 * @param {Rgba8} bottom opaque
 * @param {number} [opacity=1]
 * @returns {Rgba8}
 */
export function over(top, bottom, opacity = 1) {
  const a = (top.a / 255) * opacity;
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 255,
  };
}
