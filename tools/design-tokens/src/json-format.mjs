// Canonical JSON layout for hand-maintained files written by the design-token tools
// (schemas/tokens/openplayer.tokens.json, schemas/icons/icons.json).
//
// Two-space indentation; arrays of scalars and small objects whose values are scalars or
// arrays of scalars stay on one line when the result is at most `width` characters, so a
// DTCG colour or dimension value reads as one line. Ends with a newline.

const isScalar = (v) => v === null || typeof v !== "object";
const isFlat = (v) => isScalar(v) || (Array.isArray(v) && v.every(isScalar));

function inline(v) {
  if (isScalar(v)) return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(inline).join(", ")}]`;
  const entries = Object.entries(v);
  return entries.length === 0 ? "{}" : `{ ${entries.map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(", ")} }`;
}

function format(v, indent, keyPrefix, width) {
  const pad = "  ".repeat(indent);
  if (isScalar(v)) return JSON.stringify(v);
  const canInline = Array.isArray(v) ? v.every(isScalar) : Object.values(v).every(isFlat);
  if (canInline) {
    const s = inline(v);
    if (pad.length + keyPrefix.length + s.length + 1 <= width) return s;
  }
  const inner = "  ".repeat(indent + 1);
  if (Array.isArray(v)) {
    if (v.length === 0) return "[]";
    return `[\n${v.map((x) => inner + format(x, indent + 1, "", width)).join(",\n")}\n${pad}]`;
  }
  const entries = Object.entries(v);
  if (entries.length === 0) return "{}";
  return `{\n${entries
    .map(([k, x]) => {
      const prefix = `${JSON.stringify(k)}: `;
      return inner + prefix + format(x, indent + 1, prefix, width);
    })
    .join(",\n")}\n${pad}}`;
}

/**
 * @param {unknown} value
 * @param {{ width?: number }} [options]
 * @returns {string}
 */
export function formatJson(value, { width = 120 } = {}) {
  return `${format(value, 0, "", width)}\n`;
}
