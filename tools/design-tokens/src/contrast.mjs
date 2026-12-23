// WCAG 2.2 contrast model of the default UI (spec §S15.8; README "Contrast").
//
// Layers, bottom to top: video frame → scrim (color.scrim × opacity.scrim) → control
// surface (color.surface × opacity.surface) → content (text, icons, focus ring, bar).
// The default UIs draw every control, text and badge on a control surface, so the backdrop
// of a pair is the surface composited over the scrim over a reference frame. The darkest
// and brightest reference frames of §S15.8 are modelled by their worst cases, pure black
// and pure white. opacity.controls is assumed to be 1 (its default).

import { contrastRatio, over, parseHex } from "./color.mjs";

export const REFERENCE_FRAMES = Object.freeze({
  darkest: parseHex("#000000"),
  brightest: parseHex("#FFFFFF"),
});

/** Text needs 4.5:1 (WCAG 1.4.3); controls, focus ring and state indicators 3:1 (1.4.11). */
export const TEXT = 4.5;
export const GRAPHIC = 3;

/**
 * Pairs checked in every theme. `fg` is drawn on `bg`; `bg: "surface"` is the control
 * surface over the scrim over the frame; any other `bg` is a token composited onto that
 * backdrop first. `required: false` marks informational pairs (reported, not asserted).
 */
export const PAIRS = Object.freeze([
  { id: "text", fg: "color.onSurface", bg: "surface", min: TEXT, required: true, why: "titles, time, menu text" },
  { id: "text-muted", fg: "color.onSurfaceMuted", bg: "surface", min: TEXT, required: true, why: "secondary text" },
  { id: "text-on-primary", fg: "color.onPrimary", bg: "color.primary", min: TEXT, required: true, why: "text on primary buttons and selected items" },
  { id: "badge-text", fg: "color.badge.text", bg: "color.badge.background", min: TEXT, required: true, why: "track badges, cluster counts" },
  { id: "icon", fg: "color.onSurface", bg: "surface", min: GRAPHIC, required: true, why: "monochrome icons" },
  { id: "focus-ring", fg: "color.focus", bg: "surface", min: GRAPHIC, required: true, why: "focus indicator" },
  { id: "primary", fg: "color.primary", bg: "surface", min: GRAPHIC, required: true, why: "played bar, selection" },
  { id: "thumb", fg: "color.progress.thumb", bg: "surface", min: GRAPHIC, required: true, why: "scrubber thumb (current value)" },
  { id: "ad-marker", fg: "color.progress.ad", bg: "surface", min: GRAPHIC, required: true, why: "ad-break markers" },
  { id: "marker", fg: "color.marker.default", bg: "surface", min: GRAPHIC, required: true, why: "timeline marker icons" },
  { id: "error", fg: "color.error", bg: "surface", min: GRAPHIC, required: true, why: "error icon" },
  { id: "live-dot", fg: "color.live", bg: "surface", min: GRAPHIC, required: false, why: "LIVE dot (the LIVE text carries the meaning)" },
]);

/**
 * Plan defaults that miss a requirement, kept visible until plan.md decides. The test
 * fails when one of these starts to pass (remove it) or when any other pair fails.
 * Key: `<theme>/<frame>/<pair id>`.
 */
export const KNOWN_DEVIATIONS = Object.freeze({
  // none: plan.md Appendix C (C21) set the dark theme's color.onPrimary to #000000 (5.6:1 on #3D7EFF)
});

/**
 * Evaluates every pair for every theme (default layout) and reference frame.
 * @param {import("./model.mjs").TokenModel} model
 */
export function evaluate(model) {
  const layout = model.defaults.layout;
  const rows = [];
  for (const theme of model.axes.theme) {
    const v = (p) => {
      const info = model.byPath.get(p);
      if (!info) throw new Error(`contrast pair names unknown token ${p}`);
      return info.values[theme][layout];
    };
    for (const [frameName, frame] of Object.entries(REFERENCE_FRAMES)) {
      const scrim = over(v("color.scrim"), frame, v("opacity.scrim"));
      const surface = over(v("color.surface"), scrim, v("opacity.surface"));
      for (const pair of PAIRS) {
        const bg = pair.bg === "surface" ? surface : over(v(pair.bg), surface);
        const fg = over(v(pair.fg), bg);
        const ratio = contrastRatio(fg, bg);
        const key = `${theme}/${frameName}/${pair.id}`;
        rows.push({ key, theme, frame: frameName, ...pair, ratio, ok: ratio >= pair.min, deviation: KNOWN_DEVIATIONS[key] ?? null });
      }
    }
  }
  return rows;
}

/** Plain-text table of `evaluate()` rows. */
export function report(rows) {
  const lines = ["theme          frame      pair             ratio  min  result"];
  for (const r of rows) {
    const result = r.ok ? "pass" : !r.required ? "info" : r.deviation ? "KNOWN DEVIATION" : "FAIL";
    lines.push(`${r.theme.padEnd(14)} ${r.frame.padEnd(10)} ${r.id.padEnd(16)} ${r.ratio.toFixed(2).padStart(5)}  ${r.min.toFixed(1)}  ${result}`);
  }
  return lines.join("\n");
}
