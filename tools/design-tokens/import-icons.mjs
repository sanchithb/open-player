#!/usr/bin/env node
// Imports the default OpenPlayer icon set (spec §S14.3, §S8.1) into schemas/icons/.
//
//   node import-icons.mjs           copy the Material Symbols glyphs and write icons.json
//   node import-icons.mjs --check   verify files and manifest without writing (exit 1 if stale)
//
// Material Symbols (Apache-2.0, Google) glyphs are copied byte for byte from the npm package
// @material-symbols/svg-400 (style "outlined", weight 400, grade 0, optical size 48; FILL 0 or
// 1 per icon). Keys without a suitable glyph use original artwork, which lives in
// schemas/icons/default/ and is never written by this script. File names are the key in
// kebab-case (icon.volume.high -> icon-volume-high.svg).

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatJson } from "./src/json-format.mjs";
import { kebab } from "./src/model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "../..");
export const ICONS_DIR = path.join(ROOT, "schemas/icons");
export const SET_DIR = path.join(ICONS_DIR, "default");
export const MANIFEST = path.join(ICONS_DIR, "icons.json");
const PACKAGE = "@material-symbols/svg-400";
const STYLE = "outlined";

const ORIGINAL = { kind: "original", author: "OpenPlayer contributors", license: "LicenseRef-MITNC-1.0" };

/**
 * key → [material name, FILL axis, description, options] or ["original", note, description, options].
 * Filled glyphs (FILL 1) are used for transport controls and markers: they stay legible on
 * video and at the 16 px marker size; outlined glyphs where the filled form adds nothing.
 */
export const ICONS = [
  // §S14.3 keys
  ["icon.play", "play_arrow", 1, "Play (control play, §S14.2)."],
  ["icon.pause", "pause", 1, "Pause (control play while playing)."],
  ["icon.replay", "replay", 0, "Replay from the start after the end of playback."],
  ["icon.rewind", "fast_rewind", 1, "Skip back by ui.controls.skipSeconds.back (control rewind). Number-free, because the skip amount is configurable."],
  ["icon.forward", "fast_forward", 1, "Skip forward by ui.controls.skipSeconds.forward (control forward). Number-free, because the skip amount is configurable."],
  ["icon.previous", "skip_previous", 1, "Previous item or chapter (control previous)."],
  ["icon.next", "skip_next", 1, "Next item (control next)."],
  ["icon.volume.high", "volume_up", 1, "Volume above half (control volume)."],
  ["icon.volume.low", "volume_down", 1, "Volume at or below half (control volume)."],
  ["icon.volume.muted", "volume_off", 1, "Muted (control volume)."],
  ["icon.captions.on", "closed_caption", 1, "Captions on (control captions, §S15.1)."],
  ["icon.captions.off", "closed_caption_disabled", 0, "Captions off (control captions)."],
  ["icon.audioDescription", "audio_description", 0, "Audio description (control audioDescription, §S15.4)."],
  ["icon.signLanguage", "sign_language", 1, "Sign-language window (control signLanguage, §S15.5)."],
  ["icon.audio", "record_voice_over", 1, "Audio track and language menu (control audio)."],
  ["icon.quality", "high_quality", 1, "Video quality menu (control quality)."],
  ["icon.speed", "speed", 1, "Playback speed menu (control speed)."],
  ["icon.settings", "settings", 1, "Settings (control settings, §S14.6)."],
  ["icon.chapters", "list", 0, "Chapter list (control chapters)."],
  ["icon.pip.enter", "pip", 0, "Enter picture-in-picture (control pip)."],
  ["icon.pip.exit", "pip_exit", 0, "Leave picture-in-picture (control pip)."],
  ["icon.cast", "cast", 0, "Cast to a receiver (control cast)."],
  ["icon.cast.connected", "cast_connected", 1, "Casting to a receiver (control cast)."],
  ["icon.airplay", "original", "Material Symbols' airplay glyph imitates Apple's AirPlay icon (a trademark); a generic screen with a triangle is drawn instead. Apple platforms show the system AVRoutePickerView glyph.", "AirPlay route picker (control airplay; Apple platforms and Safari)."],
  ["icon.fullscreen.enter", "fullscreen", 0, "Enter full screen (control fullscreen)."],
  ["icon.fullscreen.exit", "fullscreen_exit", 0, "Leave full screen (control fullscreen)."],
  ["icon.live", "fiber_manual_record", 1, "Dot of the LIVE / GO LIVE badge (control live, §S14.4); tinted color.live at the live edge, else color.onSurfaceMuted."],
  ["icon.lock", "lock", 1, "Touch lock (control lock, mobile)."],
  ["icon.close", "close", 0, "Close (control close, dialogs, menus)."],
  ["icon.back", "arrow_back", 0, "Back navigation in menus and screens.", { rtlMirror: true }],
  ["icon.check", "check", 0, "Selected menu item."],
  ["icon.chevron", "chevron_right", 0, "Submenu indicator, pointing in the reading direction.", { rtlMirror: true }],
  ["icon.spinner", "progress_activity", 0, "Loading spinner (§S14.6); the UI rotates it (no rotation under reduced motion, §S15.9)."],
  ["icon.error", "error", 1, "Error screen and error messages (§S13.5)."],
  ["icon.info", "info", 1, "Information (control info, channel banner)."],
  ["icon.ad.info", "info_i", 0, "Ad information button (§S9.6)."],
  ["icon.ad.skip", "skip_next", 1, "Skip ad (§S9.6)."],
  // Controls of §S14.2 that have no §S14.3 key yet (proposed additions).
  ["icon.keyMoments", "bookmarks", 0, "Key moments row (control keyMoments, §S8.3). Proposed addition to §S14.3."],
  ["icon.aspect", "aspect_ratio", 0, "Aspect: fit, fill, zoom (control aspect). Proposed addition to §S14.3."],
  ["icon.channel.up", "keyboard_arrow_up", 0, "Channel up (control channelUp). Proposed addition to §S14.3."],
  ["icon.channel.down", "keyboard_arrow_down", 0, "Channel down (control channelDown). Proposed addition to §S14.3."],
  ["icon.epg", "tv_guide", 0, "Programme guide (control epg). Proposed addition to §S14.3."],
  ["icon.startOver", "restart_alt", 0, "Start over from the programme start (control startOver). Proposed addition to §S14.3."],
  ["icon.stats", "monitoring", 0, "Playback statistics overlay (control stats, §S11). Proposed addition to §S14.3."],
  ["icon.report", "feedback", 0, "Report a problem (control report). Proposed addition to §S14.3."],
  // Built-in marker icons of §S8.1 (icon "builtin:<name>").
  ["marker.football", "sports_soccer", 0, "Built-in marker icon football (§S8.1)."],
  ["marker.cricket", "sports_cricket", 1, "Built-in marker icon cricket (§S8.1)."],
  ["marker.basketball", "sports_basketball", 1, "Built-in marker icon basketball (§S8.1)."],
  ["marker.tennis", "sports_tennis", 1, "Built-in marker icon tennis (§S8.1)."],
  ["marker.hockey", "sports_hockey", 0, "Built-in marker icon hockey (§S8.1)."],
  ["marker.goal-net", "original", "Material Symbols has no goal-net glyph.", "Built-in marker icon goal-net (§S8.1)."],
  ["marker.card-yellow", "original", "Material Symbols has no referee-card glyph; the colour is the meaning, so the icon is multicolour.", "Built-in marker icon card-yellow (§S8.1).", { multicolor: true }],
  ["marker.card-red", "original", "Material Symbols has no referee-card glyph; the colour is the meaning, so the icon is multicolour.", "Built-in marker icon card-red (§S8.1).", { multicolor: true }],
  ["marker.trophy", "trophy", 1, "Built-in marker icon trophy (§S8.1)."],
  ["marker.star", "star", 1, "Built-in marker icon star (§S8.1)."],
  ["marker.flag", "flag", 1, "Built-in marker icon flag (§S8.1)."],
  ["marker.clock", "schedule", 1, "Built-in marker icon clock (§S8.1)."],
  ["marker.chapter", "bookmark", 1, "Built-in marker icon chapter (§S8.1)."],
  ["marker.ad", "ad", 0, "Built-in marker icon ad (§S8.1)."],
  ["marker.info", "info", 1, "Built-in marker icon info (§S8.1)."],
  ["marker.warning", "warning", 1, "Built-in marker icon warning (§S8.1)."],
  ["marker.live", "sensors", 1, "Built-in marker icon live (§S8.1)."],
  ["marker.replay", "replay", 0, "Built-in marker icon replay (§S8.1)."],
  ["marker.highlight", "whatshot", 1, "Built-in marker icon highlight (§S8.1)."],
];

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function materialDir() {
  const pkgJson = createRequire(import.meta.url).resolve(`${PACKAGE}/package.json`);
  const version = JSON.parse(readFileSync(pkgJson, "utf8")).version;
  return { dir: path.join(path.dirname(pkgJson), STYLE), version };
}

/** Computes every file and the manifest without touching the disk. */
export function plan() {
  const { dir, version } = materialDir();
  const files = new Map(); // file name → Buffer (Material glyphs only)
  const icons = {};
  for (const row of ICONS) {
    const [key, name] = row;
    const file = `${kebab(key)}.svg`;
    if (name === "original") {
      const [, , note, description, opts = {}] = row;
      const p = path.join(SET_DIR, file);
      if (!existsSync(p)) throw new Error(`original artwork ${path.relative(ROOT, p)} is missing`);
      icons[key] = { file, description, multicolor: Boolean(opts.multicolor), rtlMirror: Boolean(opts.rtlMirror), sha256: sha256(readFileSync(p)), source: { ...ORIGINAL, note } };
      continue;
    }
    const [, , fill, description, opts = {}] = row;
    const src = path.join(dir, `${name}${fill === 1 ? "-fill" : ""}.svg`);
    if (!existsSync(src)) throw new Error(`${key}: ${PACKAGE}/${STYLE}/${path.basename(src)} does not exist`);
    const data = readFileSync(src);
    files.set(file, data);
    icons[key] = {
      file,
      description,
      multicolor: Boolean(opts.multicolor),
      rtlMirror: Boolean(opts.rtlMirror),
      sha256: sha256(data),
      source: { kind: "material-symbols", name, style: STYLE, fill, weight: 400, grade: 0, opticalSize: 48, package: PACKAGE, version },
    };
  }
  const manifest = {
    $schema: "https://openplayer.dev/schemas/icon-manifest/v1.json",
    set: "default",
    license: "Apache-2.0 AND LicenseRef-MITNC-1.0",
    attribution: "Material Symbols by Google LLC, Apache License 2.0 (see schemas/icons/NOTICE); original artwork by OpenPlayer contributors, MIT + NO CLAUDE License 1.0 (LICENSE).",
    icons,
  };
  return { files, manifest: formatJson(manifest), version };
}

function main(argv) {
  const checkOnly = argv.includes("--check");
  const { files, manifest, version } = plan();
  const problems = [];
  const expected = new Set([...files.keys(), ...ICONS.filter((r) => r[1] === "original").map((r) => `${kebab(r[0])}.svg`)]);
  for (const f of readdirSync(SET_DIR)) if (f.endsWith(".svg") && !expected.has(f)) problems.push(`unexpected file schemas/icons/default/${f} (not in the mapping)`);
  for (const [file, data] of files) {
    const target = path.join(SET_DIR, file);
    const same = existsSync(target) && readFileSync(target).equals(data);
    if (same) continue;
    if (checkOnly) problems.push(`schemas/icons/default/${file} differs from ${PACKAGE}@${version}`);
    else writeFileSync(target, data);
  }
  const current = existsSync(MANIFEST) ? readFileSync(MANIFEST, "utf8") : "";
  if (current !== manifest) {
    if (checkOnly) problems.push("schemas/icons/icons.json is out of date");
    else writeFileSync(MANIFEST, manifest);
  }
  if (problems.length) {
    console.error(`${problems.join("\n")}\nRun: pnpm --filter @openplayer/design-tokens icons`);
    return 1;
  }
  console.log(checkOnly ? `schemas/icons is up to date (${ICONS.length} icons).` : `${ICONS.length} icons (${files.size} from ${PACKAGE}@${version}) -> schemas/icons/`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
