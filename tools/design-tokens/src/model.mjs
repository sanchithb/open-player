// Token model for the OpenPlayer design tokens (spec §S14.1).
//
// Reads schemas/tokens/openplayer.tokens.json (W3C DTCG 2025.10), validates it against the
// rules in schemas/tokens/README.md, resolves aliases for every theme × layout context and
// derives the platform names. Every output format is generated from this model, so every
// platform sees exactly the same values.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fromDtcg } from "./color.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../../..");
export const SOURCE_REL = "schemas/tokens/openplayer.tokens.json";
export const SOURCE_PATH = path.join(REPO_ROOT, SOURCE_REL);
export const OUTPUT_REL = "schemas/tokens/generated";

/** `$extensions` key on the root group: axes and defaults. */
export const SET_EXTENSION = "dev.openplayer.tokens";
/** `$extensions` key on a token: per-mode values, keyed `<axis>:<mode>`. */
export const MODES_EXTENSION = "dev.openplayer.modes";

/** Supported DTCG `$type`s and the unit of their canonical (output) value. */
export const TYPES = Object.freeze({
  color: null,
  dimension: "px",
  number: null,
  duration: "ms",
  cubicBezier: null,
  fontFamily: null,
  fontWeight: null,
});

const NAME_RE = /^[a-z][a-zA-Z0-9]*$/;
const MODE_NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const ALIAS_RE = /^\{([^{}]+)\}$/;

const FONT_WEIGHT_NAMES = Object.freeze({
  thin: 100, hairline: 100,
  "extra-light": 200, "ultra-light": 200,
  light: 300,
  normal: 400, regular: 400, book: 400,
  medium: 500,
  "semi-bold": 600, "demi-bold": 600,
  bold: 700,
  "extra-bold": 800, "ultra-bold": 800,
  black: 900, heavy: 900,
  "extra-black": 950, "ultra-black": 950,
});

// ---------------------------------------------------------------------------------------
// Naming (README "Naming"): a dot path becomes a list of lower-case words. Each path
// segment is split at lower→upper case boundaries and at "-":
//   color.onSurfaceMuted → [color, on, surface, muted]
// ---------------------------------------------------------------------------------------

/** @param {string} dotPath */
export function words(dotPath) {
  return dotPath
    .split(".")
    .flatMap((seg) => seg.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s-]+/))
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}
const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
/** color.onSurface → color-on-surface (CSS custom property suffix). */
export const kebab = (p) => words(p).join("-");
/** color.onSurface → color_on_surface (Android/HarmonyOS resources, C++ members). */
export const snake = (p) => words(p).join("_");
/** color.onSurface → colorOnSurface (Kotlin, Swift). */
export const camel = (p) => words(p).map((w, i) => (i === 0 ? w : cap(w))).join("");
/** high-contrast → HighContrast (Kotlin objects, C++ constants). */
export const pascal = (p) => words(p).map(cap).join("");

// ---------------------------------------------------------------------------------------
// Value parsing
// ---------------------------------------------------------------------------------------

/**
 * Parses a literal `$value` (or mode value) of the given type into its canonical form:
 * color → {r,g,b,a} (8-bit); dimension → px number; duration → ms number; number;
 * cubicBezier → [x1,y1,x2,y2]; fontFamily → string | string[]; fontWeight → 1–1000.
 */
export function parseLiteral(type, value) {
  switch (type) {
    case "color":
      return fromDtcg(value);
    case "dimension": {
      expectKeys(value, ["value", "unit"], "dimension");
      if (value.unit !== "px") throw new Error(`dimension unit must be "px" (logical pixels), got ${JSON.stringify(value.unit)}`);
      return finiteNonNegative(value.value, "dimension value");
    }
    case "duration": {
      expectKeys(value, ["value", "unit"], "duration");
      const v = finiteNonNegative(value.value, "duration value");
      if (value.unit === "ms") return v;
      if (value.unit === "s") return Math.round(v * 1000 * 1e6) / 1e6;
      throw new Error(`duration unit must be "ms" or "s", got ${JSON.stringify(value.unit)}`);
    }
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`number expected, got ${JSON.stringify(value)}`);
      return value;
    case "cubicBezier": {
      if (!Array.isArray(value) || value.length !== 4 || !value.every((n) => typeof n === "number" && Number.isFinite(n))) {
        throw new Error(`cubicBezier must be [x1, y1, x2, y2], got ${JSON.stringify(value)}`);
      }
      if (value[0] < 0 || value[0] > 1 || value[2] < 0 || value[2] > 1) throw new Error("cubicBezier x1 and x2 must lie in [0, 1]");
      return [...value];
    }
    case "fontFamily":
      if (typeof value === "string" && value.trim() !== "") return value;
      if (Array.isArray(value) && value.length > 0 && value.every((s) => typeof s === "string" && s.trim() !== "")) return [...value];
      throw new Error(`fontFamily must be a non-empty string or array of strings, got ${JSON.stringify(value)}`);
    case "fontWeight": {
      if (typeof value === "string" && value in FONT_WEIGHT_NAMES) return FONT_WEIGHT_NAMES[value];
      if (Number.isInteger(value) && value >= 1 && value <= 1000) return value;
      throw new Error(`fontWeight must be an integer 1–1000 or a DTCG weight name, got ${JSON.stringify(value)}`);
    }
    default:
      throw new Error(`unsupported $type ${JSON.stringify(type)}`);
  }
}

function expectKeys(value, keys, what) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${what} must be an object {${keys.join(", ")}}, got ${JSON.stringify(value)}`);
  for (const k of Object.keys(value)) if (!keys.includes(k)) throw new Error(`unknown ${what} property "${k}"`);
  for (const k of keys) if (!(k in value)) throw new Error(`${what} is missing "${k}"`);
}

function finiteNonNegative(v, what) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${what} must be a non-negative number, got ${JSON.stringify(v)}`);
  return v;
}

/** Stable equality of canonical values. */
export const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------------------

/**
 * @typedef {object} TokenInfo
 * @property {string} path              dot path, e.g. "color.progress.played"
 * @property {string} type              DTCG $type
 * @property {string|null} unit         unit of canonical numbers ("px", "ms") or null
 * @property {string} description
 * @property {string|null} ref          alias target path (same in every mode) or null
 * @property {"theme"|"layout"|null} axis  the one axis along which the resolved value varies
 * @property {Record<string, Record<string, any>>} values  resolved canonical value per theme, per layout
 * @property {Record<string, any>} modeValues  literal per-mode values declared in the source (`<axis>:<mode>` → value)
 */

/**
 * @typedef {object} TokenModel
 * @property {{theme: string[], layout: string[]}} axes
 * @property {{theme: string, layout: string}} defaults
 * @property {TokenInfo[]} tokens       in source order
 * @property {Map<string, TokenInfo>} byPath
 */

/** Loads and validates the token source; throws an Error listing every problem. */
export function loadModel(sourcePath = SOURCE_PATH) {
  return buildModel(JSON.parse(readFileSync(sourcePath, "utf8")));
}

/**
 * Validates a parsed DTCG document and resolves it.
 * @param {any} doc
 * @returns {TokenModel}
 */
export function buildModel(doc) {
  const problems = [];
  const fail = (where, msg) => problems.push(`${where || "(root)"}: ${msg}`);

  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) throw new Error("token source must be a JSON object");

  // Root metadata: axes and defaults.
  const meta = doc.$extensions?.[SET_EXTENSION];
  const axes = { theme: [], layout: [] };
  const defaults = { theme: "", layout: "" };
  if (!meta || typeof meta !== "object") {
    fail("", `$extensions["${SET_EXTENSION}"] with "axes" and "defaults" is required`);
  } else {
    for (const axis of ["theme", "layout"]) {
      const list = meta.axes?.[axis];
      if (!Array.isArray(list) || list.length === 0 || !list.every((m) => typeof m === "string" && MODE_NAME_RE.test(m))) {
        fail("", `$extensions["${SET_EXTENSION}"].axes.${axis} must be a non-empty array of kebab-case mode names`);
      } else if (new Set(list).size !== list.length) {
        fail("", `duplicate mode in axes.${axis}`);
      } else axes[axis] = [...list];
      const d = meta.defaults?.[axis];
      if (!axes[axis].includes(d)) fail("", `defaults.${axis} must be one of axes.${axis}`);
      else defaults[axis] = d;
    }
    for (const k of Object.keys(meta)) if (k !== "axes" && k !== "defaults") fail("", `unknown key "${k}" in $extensions["${SET_EXTENSION}"]`);
  }

  /** @type {{path: string, type: string, raw: any}[]} */
  const rawTokens = [];

  const walk = (node, segs, inheritedType) => {
    const where = segs.join(".");
    const isToken = Object.prototype.hasOwnProperty.call(node, "$value");
    const allowed = isToken
      ? ["$value", "$type", "$description", "$extensions", "$deprecated"]
      : segs.length === 0
        ? ["$description", "$extensions"]
        : ["$type", "$description", "$extensions"];
    for (const k of Object.keys(node)) {
      if (k.startsWith("$") && !allowed.includes(k)) fail(where, `property "${k}" is not allowed on a ${isToken ? "token" : "group"}`);
    }
    if (node.$description !== undefined && typeof node.$description !== "string") fail(where, "$description must be a string");
    let type = inheritedType;
    if (node.$type !== undefined) {
      if (!(node.$type in TYPES)) fail(where, `unsupported $type ${JSON.stringify(node.$type)} (supported: ${Object.keys(TYPES).join(", ")})`);
      else type = node.$type;
    }
    if (segs.length > 0 && !isToken && node.$extensions !== undefined) fail(where, "$extensions are not used on groups");
    if (isToken) {
      for (const k of Object.keys(node)) if (!k.startsWith("$")) fail(where, `a token cannot contain children ("${k}")`);
      if (!type) fail(where, "no $type on the token or an enclosing group");
      if (typeof node.$description !== "string" || node.$description.trim() === "") fail(where, "every token needs a $description");
      const ext = node.$extensions;
      if (ext !== undefined) {
        if (typeof ext !== "object" || ext === null) fail(where, "$extensions must be an object");
        else for (const k of Object.keys(ext)) if (k !== MODES_EXTENSION) fail(where, `unknown extension "${k}" (only "${MODES_EXTENSION}")`);
      }
      rawTokens.push({ path: where, type, raw: node });
      return;
    }
    for (const [k, child] of Object.entries(node)) {
      if (k.startsWith("$")) continue;
      if (!NAME_RE.test(k)) fail([...segs, k].join("."), `name "${k}" must match ${NAME_RE} (lower camelCase, ASCII)`);
      if (typeof child !== "object" || child === null || Array.isArray(child)) {
        fail([...segs, k].join("."), "must be a group or a token object");
        continue;
      }
      walk(child, [...segs, k], type);
    }
  };
  walk(doc, [], undefined);

  const rawByPath = new Map(rawTokens.map((t) => [t.path, t]));
  const aliasOf = (v) => (typeof v === "string" ? ALIAS_RE.exec(v)?.[1] ?? null : null);
  const modeKeys = new Set([
    ...axes.theme.filter((m) => m !== defaults.theme).map((m) => `theme:${m}`),
    ...axes.layout.filter((m) => m !== defaults.layout).map((m) => `layout:${m}`),
  ]);

  /** @type {Map<string, TokenInfo>} */
  const byPath = new Map();
  for (const t of rawTokens) {
    const { path: p, type, raw } = t;
    /** @type {TokenInfo} */
    const info = { path: p, type, unit: TYPES[type] ?? null, description: raw.$description ?? "", ref: null, axis: null, values: {}, modeValues: {}, base: undefined };
    const ref = aliasOf(raw.$value);
    if (ref !== null) {
      info.ref = ref;
      const target = rawByPath.get(ref);
      if (!target) fail(p, `alias {${ref}} does not name a token`);
      else if (target.type !== type) fail(p, `alias {${ref}} has $type ${target.type}, expected ${type}`);
    } else if (typeof raw.$value === "string" && raw.$value.includes("{")) {
      fail(p, `malformed alias ${JSON.stringify(raw.$value)} (use "{group.token}")`);
    } else if (type) {
      try { info.base = parseLiteral(type, raw.$value); } catch (e) { fail(p, `$value: ${e.message}`); }
    }
    const modes = raw.$extensions?.[MODES_EXTENSION];
    if (modes !== undefined) {
      if (typeof modes !== "object" || modes === null || Array.isArray(modes)) fail(p, `$extensions["${MODES_EXTENSION}"] must be an object`);
      else {
        if (info.ref !== null && Object.keys(modes).length > 0) fail(p, "an alias token cannot declare mode values (README rule: a token is an alias in every mode or in none)");
        let axisSeen = null;
        for (const [key, v] of Object.entries(modes)) {
          if (!modeKeys.has(key)) {
            fail(p, `unknown mode key "${key}" (allowed: ${[...modeKeys].join(", ")}; the default theme and layout use $value)`);
            continue;
          }
          const axis = key.split(":")[0];
          if (axisSeen && axisSeen !== axis) fail(p, "mode values may vary along one axis only (theme or layout)");
          axisSeen = axis;
          if (aliasOf(v) !== null) { fail(p, `${key}: mode values must be literals, not aliases`); continue; }
          try { info.modeValues[key] = parseLiteral(type, v); } catch (e) { fail(p, `${key}: ${e.message}`); }
        }
      }
    }
    byPath.set(p, info);
  }
  if (problems.length) throw new Error(`invalid token source:\n  ${problems.join("\n  ")}`);

  // Resolve every token in every context.
  const resolve = (p, theme, layout, stack) => {
    const info = byPath.get(p);
    if (stack.includes(p)) throw new Error(`alias cycle: ${[...stack, p].join(" → ")}`);
    if (info.ref !== null) return resolve(info.ref, theme, layout, [...stack, p]);
    const tk = `theme:${theme}`;
    const lk = `layout:${layout}`;
    if (tk in info.modeValues) return info.modeValues[tk];
    if (lk in info.modeValues) return info.modeValues[lk];
    return info.base;
  };
  for (const info of byPath.values()) {
    for (const theme of axes.theme) {
      info.values[theme] = {};
      for (const layout of axes.layout) info.values[theme][layout] = resolve(info.path, theme, layout, []);
    }
    const variesWithTheme = axes.layout.some((l) => axes.theme.some((t) => !sameValue(info.values[t][l], info.values[defaults.theme][l])));
    const variesWithLayout = axes.theme.some((t) => axes.layout.some((l) => !sameValue(info.values[t][l], info.values[t][defaults.layout])));
    if (variesWithTheme && variesWithLayout) problems.push(`${info.path}: resolved value varies with both theme and layout; split the token`);
    info.axis = variesWithTheme ? "theme" : variesWithLayout ? "layout" : null;
    if (info.path.startsWith("opacity.")) {
      for (const t of axes.theme) for (const l of axes.layout) {
        const v = info.values[t][l];
        if (v < 0 || v > 1) problems.push(`${info.path}: opacity must lie in [0, 1] (theme ${t}, layout ${l})`);
      }
    }
  }

  // Name collisions in every naming scheme used by an output.
  const schemes = {
    "CSS/kebab": kebab,
    "Android/HarmonyOS/C++ snake_case": snake,
    "Kotlin/Swift camelCase": camel,
    "Roku (case-insensitive keys)": (p) => p.toLowerCase(),
  };
  for (const [scheme, fn] of Object.entries(schemes)) {
    const seen = new Map();
    for (const p of byPath.keys()) {
      const n = fn(p);
      if (seen.has(n)) problems.push(`name collision in ${scheme}: ${seen.get(n)} and ${p} both become "${n}"`);
      else seen.set(n, p);
    }
  }
  if (problems.length) throw new Error(`invalid token source:\n  ${problems.join("\n  ")}`);

  return { axes, defaults, tokens: [...byPath.values()], byPath };
}

/** Every (theme, layout) pair, default first. */
export function contexts(model) {
  const out = [];
  for (const theme of model.axes.theme) for (const layout of model.axes.layout) out.push({ theme, layout });
  return out;
}

/** Tokens whose literal value varies along `axis` (aliases excluded). */
export const literalTokensOnAxis = (model, axis) => model.tokens.filter((t) => t.ref === null && t.axis === axis);

/** Value of a token for a context. */
export const valueOf = (model, p, theme, layout) => model.byPath.get(p).values[theme][layout];
