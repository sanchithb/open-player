// Tests of the design-token pipeline (spec §S14.1, §S15.8). Run: pnpm --filter @openplayer/design-tokens test
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, check, OUTPUT_FILES } from "../src/build.mjs";
import * as color from "../src/color.mjs";
import { evaluate, KNOWN_DEVIATIONS } from "../src/contrast.mjs";
import { harmonyName } from "../src/formats.mjs";
import { buildModel, camel, kebab, loadModel, snake, SOURCE_PATH, words } from "../src/model.mjs";

const model = loadModel();
let out;
const read = (rel) => readFileSync(path.join(out, rel), "utf8");

beforeAll(async () => {
  out = mkdtempSync(path.join(os.tmpdir(), "op-tokens-test-"));
  await build({ outDir: out });
});
afterAll(() => rmSync(out, { recursive: true, force: true }));

/** Every token of the §S14.1 table with its default (theme dark, layout mobile). */
const TABLE = {
  "color.primary": "#3D7EFF", "color.onPrimary": "#000000",
  "color.surface": "#000000", "color.onSurface": "#FFFFFF", "color.onSurfaceMuted": "#FFFFFFB3",
  "color.progress.track": "#FFFFFF33", "color.progress.buffered": "#FFFFFF66", "color.progress.played": "#3D7EFF",
  "color.progress.ad": "#FFC107", "color.progress.heatmap": "#FFFFFF40",
  "color.live": "#E53935", "color.focus": "#FFFFFF", "color.error": "#FF5252", "color.scrim": "#000000",
  "opacity.controls": 1, "opacity.surface": 0.6, "opacity.scrim": 0.5, "opacity.disabled": 0.38,
  "size.icon": 24, "size.touchTarget": 48, "size.progress.height": 4, "size.progress.hover": 6, "size.progress.thumb": 12,
  "size.marker": 16, "size.thumbnail.width": 160, "radius.control": 8, "radius.menu": 12,
  "spacing.xs": 4, "spacing.sm": 8, "spacing.md": 12, "spacing.lg": 16, "spacing.xl": 24,
  "font.family.ui": "system", "font.size.body": 14, "font.size.caption": 12, "font.size.title": 18, "font.size.time": 14,
  "font.weight.regular": 400, "font.weight.bold": 700,
  "motion.duration.fast": 100, "motion.duration.normal": 200, "motion.duration.slow": 300, "motion.easing.standard": [0.2, 0, 0, 1],
  "focus.scale": 1.1, "focus.ringWidth": 3,
};

describe("token source", () => {
  it("contains every §S14.1 token with its default", () => {
    const values = JSON.parse(read("web/tokens.json")).values.dark.mobile;
    for (const [p, v] of Object.entries(TABLE)) expect(values[p], p).toEqual(v);
  });

  it("has the layout values of §S14.1 (TV fonts × 1.5)", () => {
    const v = (p, l) => model.byPath.get(p).values.dark[l];
    expect([v("size.icon", "mobile"), v("size.icon", "desktop"), v("size.icon", "tv")]).toEqual([24, 28, 40]);
    expect([v("size.progress.height", "tv"), v("size.progress.thumb", "tv"), v("size.marker", "tv"), v("size.thumbnail.width", "tv")]).toEqual([8, 16, 24, 320]);
    for (const p of ["font.size.body", "font.size.caption", "font.size.title", "font.size.time"]) expect(v(p, "tv")).toBe(v(p, "mobile") * 1.5);
  });

  it("resolves aliases per theme", () => {
    for (const theme of model.axes.theme) {
      expect(model.byPath.get("color.progress.played").values[theme].mobile).toEqual(model.byPath.get("color.primary").values[theme].mobile);
      expect(model.byPath.get("color.progress.thumb").values[theme].mobile).toEqual(model.byPath.get("color.primary").values[theme].mobile);
    }
  });

  it("rejects invalid sources with a clear message", () => {
    const doc = JSON.parse(readFileSync(SOURCE_PATH, "utf8"));
    const broken = (mutate) => { const d = structuredClone(doc); mutate(d); return () => buildModel(d); };
    expect(broken((d) => { d.color.progress.played.$value = "{color.nope}"; })).toThrow(/does not name a token/);
    expect(broken((d) => { delete d.color.primary.$description; })).toThrow(/needs a \$description/);
    expect(broken((d) => { d.size.icon.$extensions["dev.openplayer.modes"]["theme:light"] = { value: 1, unit: "px" }; })).toThrow(/one axis/);
    expect(broken((d) => { d.size.icon.$extensions["dev.openplayer.modes"]["layout:watch"] = { value: 1, unit: "px" }; })).toThrow(/unknown mode key/);
    expect(broken((d) => { d.size.icon.$value = { value: 1, unit: "rem" }; })).toThrow(/"px"/);
    expect(broken((d) => { d.color.progress.played.$extensions = { "dev.openplayer.modes": { "theme:light": d.color.primary.$value } }; })).toThrow(/alias token cannot declare mode values/);
    expect(broken((d) => { d.color.primary.$value = "{color.progress.thumb}"; delete d.color.primary.$extensions; })).toThrow(/cycle/);
    expect(broken((d) => { d.color.on = { surface: { $value: d.color.primary.$value, $description: "x" } }; })).toThrow(/name collision/);
  });
});

describe("naming", () => {
  it("derives every platform name from the dot path", () => {
    expect(words("color.onSurfaceMuted")).toEqual(["color", "on", "surface", "muted"]);
    expect(kebab("size.progress.chapterGap")).toBe("size-progress-chapter-gap");
    expect(snake("color.onPrimary")).toBe("color_on_primary");
    expect(camel("font.family.ui")).toBe("fontFamilyUi");
  });
});

describe("colour parsing", () => {
  it("parses #RRGGBB and #RRGGBBAA", () => {
    expect(color.parseHex("#3D7EFF")).toEqual({ r: 0x3d, g: 0x7e, b: 0xff, a: 255 });
    expect(color.parseHex("#ffffffb3")).toEqual({ r: 255, g: 255, b: 255, a: 0xb3 });
    for (const bad of ["3D7EFF", "#3D7EF", "#3D7EFFF", "#GGGGGG", "#3D7EFF0"]) expect(() => color.parseHex(bad), bad).toThrow();
  });

  it("round-trips DTCG colour objects and checks hex against components", () => {
    for (const hex of ["#3D7EFF", "#FFFFFFB3", "#00000000", "#1F1F1F40", "#FFC107"]) expect(color.toHex(color.fromDtcg(color.toDtcg(color.parseHex(hex))))).toBe(hex);
    expect(() => color.fromDtcg({ colorSpace: "display-p3", components: [1, 0, 0] })).toThrow(/srgb/);
    expect(() => color.fromDtcg({ colorSpace: "srgb", components: [1, 0, 0], hex: "#00FF00" })).toThrow(/does not match/);
    expect(() => color.fromDtcg({ colorSpace: "srgb", components: [1.2, 0, 0] })).toThrow(/\[0, 1\]/);
  });

  it("formats every platform notation", () => {
    const c = color.parseHex("#FFFFFFB3");
    expect(color.toArgbResource(c)).toBe("#B3FFFFFF");
    expect(color.toArgbResource(color.parseHex("#3D7EFF"))).toBe("#3D7EFF");
    expect(color.toComposeLiteral(c)).toBe("0xB3FFFFFF");
    expect(color.toCppLiteral(c)).toBe("0xFFFFFFB3u");
    expect(color.toRokuString(c)).toBe("0xFFFFFFB3");
    expect(color.toRgbaUint32(c)).toBe(0xffffffb3);
  });

  it("computes WCAG contrast ratios", () => {
    expect(color.contrastRatio(color.parseHex("#000000"), color.parseHex("#FFFFFF"))).toBeCloseTo(21, 5);
    expect(color.contrastRatio(color.parseHex("#FFFFFF"), color.parseHex("#3D7EFF"))).toBeCloseTo(3.73, 2);
    expect(color.over(color.parseHex("#00000080"), color.parseHex("#FFFFFF")).r).toBeCloseTo(127, 0);
  });
});

describe("contrast (§S15.8)", () => {
  const rows = evaluate(model);
  it("meets every required pair in every theme over the darkest and brightest frames", () => {
    const failures = rows.filter((r) => r.required && !r.ok && !r.deviation).map((r) => `${r.key} ${r.ratio.toFixed(2)} < ${r.min}`);
    expect(failures).toEqual([]);
  });
  it("keeps the known plan-default deviations accurate", () => {
    for (const key of Object.keys(KNOWN_DEVIATIONS)) {
      const row = rows.find((r) => r.key === key);
      expect(row, key).toBeDefined();
      expect(row.ok, `${key} now passes: remove it from KNOWN_DEVIATIONS`).toBe(false);
    }
  });
  it("leaves the light and high-contrast themes without deviations", () => {
    expect(rows.filter((r) => r.theme !== "dark" && r.required && !r.ok)).toEqual([]);
  });
});

describe("outputs", () => {
  it("start with the generated-file header (JSON: $comment or exempt)", () => {
    for (const f of OUTPUT_FILES) {
      const text = read(f);
      if (f.startsWith("harmony/")) continue; // JSON resource files cannot carry comments (README)
      expect(text.slice(0, 400), f).toMatch(/Generated from schemas\/tokens\/openplayer\.tokens\.json - do not edit\./);
    }
  });

  it("are ASCII except the JSON files", () => {
    for (const f of OUTPUT_FILES.filter((x) => !x.endsWith(".json"))) expect(/^[\x00-\x7F]*$/.test(read(f)), f).toBe(true);
  });

  it("contain every source token", () => {
    const files = Object.fromEntries(OUTPUT_FILES.map((f) => [f, read(f)]));
    const harmony = ["color", "float", "integer", "string"].map((r) => read(`harmony/resources/base/element/${r}.json`)).join("\n");
    const json = JSON.parse(files["web/tokens.json"]);
    for (const t of model.tokens) {
      const p = t.path;
      expect(files["web/tokens.css"], p).toContain(`--op-${kebab(p)}:`);
      expect(Object.keys(json.tokens), p).toContain(p);
      for (const theme of model.axes.theme) for (const layout of model.axes.layout) expect(json.values[theme][layout], `${p} ${theme}/${layout}`).toHaveProperty([p]);
      expect(files["android/values/op_tokens.xml"], p).toContain(`name="op_${snake(p)}${t.type === "cubicBezier" ? "_x1" : ""}"`);
      expect(files["compose/OpTokens.kt"], p).toContain(`val ${camel(p)}:`);
      expect(files["apple/OPTokens.swift"], p).toContain(`var ${camel(p)}:`);
      expect(files["cpp/op_tokens.hpp"], p).toContain(` ${snake(p)};`);
      expect(files["roku/OpTokens.brs"], p).toContain(`"${p}":`);
      expect(harmony, p).toContain(`"${harmonyName(p)}"`);
      if (t.axis) for (const mode of model.axes[t.axis]) expect(harmony, `${p} ${mode}`).toContain(`"${harmonyName(p, t.axis, mode)}"`);
    }
  });

  it("emit valid JSON and XML-ish resources", () => {
    for (const f of OUTPUT_FILES.filter((x) => x.endsWith(".json"))) expect(() => JSON.parse(read(f)), f).not.toThrow();
    const xml = read("android/values/op_tokens.xml");
    expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>')).toBe(true);
    expect(xml.match(/<!--/g).length).toBe(xml.match(/-->/g).length);
  });

  it("compile as C++20 (g++ -fsyntax-only)", (ctx) => {
    const probe = spawnSync("g++", ["--version"], { encoding: "utf8" });
    if (probe.error || probe.status !== 0) ctx.skip();
    const dir = mkdtempSync(path.join(os.tmpdir(), "op-tokens-cpp-"));
    try {
      const tu = path.join(dir, "check.cpp");
      writeFileSync(tu, [
        '#include "op_tokens.hpp"',
        "namespace t = openplayer::tokens;",
        "static_assert(t::kDark.color_primary == 0x3D7EFFFFu);",
        "static_assert(t::kDark.color_on_surface_muted == 0xFFFFFFB3u);",
        'static_assert(t::resolve("dark", "tv")->size_icon == 40.0f);',
        'static_assert(t::resolve("light", "desktop")->size_icon == 28.0f);',
        "static_assert(t::kTv.font_size_title == 27.0f);",
        "static_assert(t::kDark.motion_duration_normal.count() == 200);",
        'static_assert(!t::theme("sepia").has_value());',
        "int main() { return 0; }",
        "",
      ].join("\n"));
      execFileSync("g++", ["-std=c++20", "-Wall", "-Wextra", "-pedantic", "-Werror", "-fsyntax-only", "-I", path.join(out, "cpp"), tu], { stdio: "pipe" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("committed outputs", () => {
  it("are up to date (schemas/tokens/generated)", async () => {
    expect(await check()).toEqual([]);
  }, 60_000);
});
