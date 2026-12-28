#!/usr/bin/env node
// Synthetic reference streams for the conformance suite (plan.md §S19.3; minimal BE-7 for G1).
//
//   node tools/test-streams/generate.mjs [--force] [--only <id>[,<id>…]] [--out <dir>] [--quiet]
//
// Encodes 30 s of licence-free content once (FFmpeg testsrc2 with a burned-in timecode and frame counter,
// sine tones with a beep every second) into a mezzanine, then packages it into
// conformance/streams/generated/<id>/ and writes conformance/streams/generated/manifest.json with the
// facts measured on the output (ffprobe and an ISO-BMFF reader). FFmpeg only packages clear media; the
// ClearKey streams are encrypted afterwards by lib/cenc.mjs, so they do not depend on the FFmpeg version.
// Up-to-date streams are skipped unless --force is given. Details: tools/test-streams/README.md.
//
// Exit codes: 0 success, 1 generation failed, 2 usage error or missing ffmpeg/ffprobe/libx264.
import { createCipheriv } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encryptInit, encryptSegment } from "./lib/cenc.mjs";
import { loadKeys, keyForStream } from "./lib/keys.mjs";
import { COMMON_PSSH_SYSTEM_ID, DASHIF_CLEARKEY_SYSTEM_ID, buildPssh, describeTracks, readPssh, readSenc, topLevelTypes } from "./lib/mp4.mjs";
import {
  DASH_INBAND_EVENT_STREAMS,
  DASH_OVERLAY_EVENTS,
  EMSG_TIMESCALE,
  HLS_OVERLAY_DATERANGES,
  HLS_PROGRAM_DATE_TIME,
  ID3_NO_DURATION,
  OVERLAY_SIGNING_KEY_FILE,
  OVERLAY_SIGNING_KID,
  dateRangeTag,
  emsgV1,
  eventMessageData,
  insertBeforeFirstMoof,
  mpdEventStreams,
  overlaySigningKey,
  segmentIndexAt,
} from "./lib/overlay-events.mjs";
import {
  DEFAULT_KEYS_FILE,
  DEFAULT_STREAMS_DIR,
  LOCAL_URL_PREFIX,
  PACKAGE_DIR,
  REPO_ROOT,
  ffmpegVersion,
  ffprobe,
  hasTool,
  hashJson,
  hexToUuid,
  listFiles,
  parseRate,
  readJson,
  run,
  sha256,
  sleep,
  vttTime,
} from "./lib/util.mjs";

/** Bump when the output of a recipe changes in a way the source hash below does not capture. */
export const RECIPE_VERSION = 1;

/** Content timing shared by every stream. */
export const CONTENT = Object.freeze({ durationSec: 30, frameRate: 30, segmentSec: 2, audioSampleRate: 48000, aacFrameSamples: 1024 });
const GOP = CONTENT.frameRate * CONTENT.segmentSec;
const SEGMENTS = CONTENT.durationSec / CONTENT.segmentSec;
// Audio ends one AAC frame before the video: with the encoder's priming frame the last audio packet then
// still starts before 30 s, so packagers do not emit a 16th, 21 ms audio segment.
const AUDIO_SAMPLES = CONTENT.durationSec * CONTENT.audioSampleRate - CONTENT.aacFrameSamples;

/**
 * H.264 ladder (constant bit rate with filler data, closed 2 s GOPs, no B-frames). Every rendition has
 * a 16:9 display aspect ratio, so 854×480 carries the sample aspect ratio 1280:1281 (DASH requires one
 * picture aspect ratio per AdaptationSet, and FFmpeg's DASH muxer enforces it).
 */
export const LADDER = Object.freeze([
  { name: "720p", width: 1280, height: 720, kbps: 2500, profile: "high", level: "3.1" },
  { name: "480p", width: 854, height: 480, kbps: 1200, profile: "main", level: "3.1" },
  { name: "360p", width: 640, height: 360, kbps: 600, profile: "baseline", level: "3.0" },
]);

/** AAC-LC 128 kbit/s stereo tracks; the carrier pitch tells the languages apart by ear. */
export const AUDIO = Object.freeze([
  { lang: "en", iso: "eng", name: "English", role: "main", frequency: 440, beepFactor: 4 },
  { lang: "hi", iso: "hin", name: "Hindi", role: "dub", frequency: 660, beepFactor: 3 },
]);

const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
/** WebVTT text tracks: full English subtitles and forced-narrative tracks for both audio languages. */
export const TEXT = Object.freeze([
  {
    id: "subtitles-en", lang: "en", name: "English", forced: false,
    cues: Array.from({ length: SEGMENTS }, (_, k) => ({
      start: k * CONTENT.segmentSec, end: (k + 1) * CONTENT.segmentSec,
      text: `English subtitle ${k + 1} (${clock(k * CONTENT.segmentSec)} to ${clock((k + 1) * CONTENT.segmentSec)})`,
    })),
  },
  {
    id: "forced-en", lang: "en", name: "English (forced)", forced: true,
    cues: [4, 14, 24].map((t, i) => ({ start: t, end: t + CONTENT.segmentSec, text: `Forced narrative (English) ${i + 1}` })),
  },
  {
    id: "forced-hi", lang: "hi", name: "Hindi (forced)", forced: true,
    cues: [4, 14, 24].map((t, i) => ({ start: t, end: t + CONTENT.segmentSec, text: `अनिवार्य उपशीर्षक (हिन्दी) ${i + 1}` })),
  },
]);

/** Thumbnail sprite: one tile per segment. */
export const THUMBNAILS = Object.freeze({ intervalSec: 2, width: 160, height: 90, cols: 5, rows: 3 });

const CLEARKEY_LICENSE_PATH = "/license/clearkey";
const SERVER_PLACEHOLDER = "{{server}}"; // replaced by the media server with the base URL the client used

/** The recipes, in generation order. Each writes into an empty directory and returns its facts. */
export const STREAMS = Object.freeze([
  {
    id: "dash-clear-vod",
    entry: "manifest.mpd",
    format: "dash",
    container: "cmaf",
    title: "DASH CMAF, SegmentTemplate $Number$, H.264 720p/480p/360p, AAC en + hi, WebVTT sidecars (subtitles en, forced en/hi), clear",
    build: (ctx, dir) => buildDash(ctx, dir, { video: LADDER.map((r) => r.name), audio: ["en", "hi"], text: TEXT, protection: null }),
  },
  {
    id: "hls-clear-vod",
    entry: "master.m3u8",
    format: "hls",
    container: "fmp4",
    title: "HLS fMP4, H.264 720p/480p/360p, AAC en + hi audio group, segmented WebVTT subtitle group (en, forced en/hi), clear",
    build: (ctx, dir) => buildHlsFmp4(ctx, dir),
  },
  {
    id: "hls-ts-vod",
    entry: "master.m3u8",
    format: "hls",
    container: "ts",
    title: "HLS MPEG-TS, H.264 720p and 360p with muxed AAC en, clear",
    build: (ctx, dir) => buildHlsTs(ctx, dir, { video: ["720p", "360p"], aes: null }),
  },
  {
    id: "progressive-mp4",
    entry: "progressive.mp4",
    format: "progressive",
    container: "mp4",
    title: "Progressive MP4 (faststart), H.264 720p, AAC en",
    build: (ctx, dir) => buildProgressive(ctx, dir),
  },
  {
    id: "dash-clearkey-cenc",
    entry: "manifest.mpd",
    format: "dash",
    container: "cmaf",
    title: "DASH CMAF, ClearKey cenc (AES-CTR), one key for audio and video, H.264 720p/480p/360p, AAC en",
    build: (ctx, dir) => buildDash(ctx, dir, { video: LADDER.map((r) => r.name), audio: ["en"], text: [], protection: { ...ctx.keyFor("dash-clearkey-cenc", "clearkey"), scheme: "cenc" } }),
  },
  {
    id: "dash-clearkey-cbcs",
    entry: "manifest.mpd",
    format: "dash",
    container: "cmaf",
    title: "DASH CMAF, ClearKey cbcs (AES-CBC, 1:9 pattern for video, constant IV), one key for audio and video, H.264 720p/480p/360p, AAC en",
    build: (ctx, dir) => buildDash(ctx, dir, { video: LADDER.map((r) => r.name), audio: ["en"], text: [], protection: { ...ctx.keyFor("dash-clearkey-cbcs", "clearkey"), scheme: "cbcs" } }),
  },
  {
    id: "hls-aes128",
    entry: "master.m3u8",
    format: "hls",
    container: "ts",
    title: "HLS MPEG-TS with METHOD=AES-128 segment encryption (IV = media sequence number), H.264 720p and 360p, AAC en",
    build: (ctx, dir) => buildHlsTs(ctx, dir, { video: ["720p", "360p"], aes: ctx.keyFor("hls-aes128", "aes128") }),
  },
  {
    id: "dash-overlay-events",
    entry: "manifest.mpd",
    format: "dash",
    container: "cmaf",
    title: "DASH CMAF, H.264 360p, AAC en, in-band overlay commands (§S7.5): an MPD EventStream event and emsg v1 boxes (JSON, CBOR, ID3 TXXX and PRIV), signed with test-ovl-2026, plus an unsigned and a foreign-scheme event",
    build: (ctx, dir) => buildDash(ctx, dir, { video: ["360p"], audio: ["en"], text: [], protection: null, events: DASH_OVERLAY_EVENTS }),
  },
  {
    id: "hls-overlay-daterange",
    entry: "master.m3u8",
    format: "hls",
    container: "fmp4",
    title: "HLS fMP4, H.264 360p, AAC en, EXT-X-PROGRAM-DATE-TIME and EXT-X-DATERANGE overlay commands (§S7.5: CLASS dev.openplayer.overlay, X-OP-PAYLOAD), signed with test-ovl-2026, plus a foreign-class and an unsigned range",
    build: (ctx, dir) => buildHlsFmp4(ctx, dir, { video: ["360p"], audio: ["en"], text: [], dateRanges: HLS_OVERLAY_DATERANGES }),
  },
  {
    id: "thumbnails",
    entry: "thumbnails.vtt",
    format: "thumbnails",
    container: "jpeg",
    title: "WebVTT thumbnail track (sprite.jpg#xywh=…) and JSON sprite map for dash-clear-vod, one 160×90 tile per 2 s",
    build: (ctx, dir) => buildThumbnails(ctx, dir),
  },
]);

export const STREAM_IDS = Object.freeze(STREAMS.map((s) => s.id));

// ------------------------------------------------------------------------------------------ helpers

const ff = (args, cwd) => run("ffmpeg", ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args], { cwd });
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
/** Sample aspect ratio "n/d" that gives a w×h picture a 16:9 display aspect ratio. */
export function sar16x9(w, h) {
  const g = gcd(16 * h, 9 * w);
  return `${(16 * h) / g}/${(9 * w) / g}`;
}
const localUrl = (id, rel) => `${LOCAL_URL_PREFIX}/streams/${id}/${rel}`;
const round3 = (n) => Math.round(n * 1000) / 1000;

const FONT_CANDIDATES = () =>
  [
    process.env.OP_TEST_STREAMS_FONT,
    `${process.env.WINDIR ?? "C:/Windows"}/Fonts/consola.ttf`,
    `${process.env.WINDIR ?? "C:/Windows"}/Fonts/arial.ttf`,
    "/System/Library/Fonts/Menlo.ttc",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/Library/Fonts/Arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "/usr/share/fonts/dejavu/DejaVuSansMono.ttf",
    "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
    "/usr/share/fonts/liberation-mono/LiberationMono-Regular.ttf",
    "/usr/share/fonts/truetype/freefont/FreeMono.ttf",
  ].filter(Boolean);

/** First readable font file for drawtext, or null (then only testsrc2's own small timestamp is visible). */
async function findFont() {
  for (const f of FONT_CANDIDATES()) {
    try {
      const s = await stat(f);
      if (s.isFile()) return { file: f, size: s.size };
    } catch {
      /* next */
    }
  }
  return null;
}

/** Hash of this tool's own sources and key fixture: any change regenerates everything. */
async function sourceHash(keysFile) {
  const files = [fileURLToPath(import.meta.url), ...["mp4.mjs", "util.mjs", "keys.mjs", "cenc.mjs", "overlay-events.mjs"].map((f) => path.join(PACKAGE_DIR, "lib", f)), keysFile, OVERLAY_SIGNING_KEY_FILE];
  const parts = [];
  for (const f of files) parts.push(sha256(await readFile(f)));
  return sha256(parts.join(","));
}

/** Byte sizes of every file of a directory: {relPath: size}. */
async function fileSizes(dir) {
  const out = {};
  for (const rel of await listFiles(dir)) out[rel] = (await stat(path.join(dir, rel))).size;
  return out;
}

/** True when dir/.stamp.json records `hash` and every file it lists exists with its size. */
async function readStamp(dir, hash) {
  try {
    const stamp = await readJson(path.join(dir, ".stamp.json"));
    if (stamp.hash !== hash) return null;
    for (const [rel, size] of Object.entries(stamp.files ?? {})) {
      const s = await stat(path.join(dir, rel)).catch(() => null);
      if (!s || s.size !== size) return null;
    }
    return stamp;
  } catch {
    return null;
  }
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

/** Runs fn while holding a directory lock, so concurrent generate() calls (parallel test files, two shells) wait in turn. */
async function withLock(lockDir, log, fn) {
  const deadline = Date.now() + 20 * 60 * 1000;
  let announced = false;
  for (;;) {
    try {
      await mkdir(lockDir);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const owner = await readJson(path.join(lockDir, "owner.json")).catch(() => null);
      const since = owner?.ts ?? (await stat(lockDir).then((st) => st.mtimeMs, () => Date.now()));
      const stale = (owner && !isAlive(owner.pid)) || Date.now() - since > (owner ? 30 * 60 * 1000 : 60 * 1000);
      if (stale) {
        await rm(lockDir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the generate lock ${lockDir}`);
      if (!announced) log(`waiting for another generate run (pid ${owner?.pid ?? "?"}) to finish`);
      announced = true;
      await sleep(250);
    }
  }
  await writeFile(path.join(lockDir, "owner.json"), JSON.stringify({ pid: process.pid, ts: Date.now() }));
  try {
    return await fn();
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
}

async function replaceDir(tmp, dest) {
  await rm(dest, { recursive: true, force: true });
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, dest);
      return;
    } catch (e) {
      if (attempt >= 5) throw new Error(`cannot move ${tmp} to ${dest} (is the server holding a file open?): ${e.message}`);
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
}

/** Minimal HLS media playlist reader. */
function parseMediaPlaylist(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = { version: null, targetDuration: null, mediaSequence: 0, map: null, keys: [], segments: [], endList: false };
  let pending = null;
  for (const l of lines) {
    if (l.startsWith("#EXT-X-VERSION:")) out.version = Number(l.slice(15));
    else if (l.startsWith("#EXT-X-TARGETDURATION:")) out.targetDuration = Number(l.slice(22));
    else if (l.startsWith("#EXT-X-MEDIA-SEQUENCE:")) out.mediaSequence = Number(l.slice(22));
    else if (l.startsWith("#EXT-X-MAP:")) out.map = /URI="([^"]+)"/.exec(l)?.[1] ?? null;
    else if (l.startsWith("#EXT-X-KEY:")) out.keys.push(l.slice(11));
    else if (l.startsWith("#EXTINF:")) pending = Number(l.slice(8).split(",")[0]);
    else if (l === "#EXT-X-ENDLIST") out.endList = true;
    else if (!l.startsWith("#") && pending !== null) {
      out.segments.push({ uri: l, duration: pending });
      pending = null;
    }
  }
  return out;
}

/** Segment statistics of a media playlist directory: counts, duration, average and peak bit rate. */
async function playlistStats(dir, playlistName = "index.m3u8") {
  const pl = parseMediaPlaylist(await readFile(path.join(dir, playlistName), "utf8"));
  let bytes = 0;
  let peak = 0;
  let duration = 0;
  for (const seg of pl.segments) {
    const size = (await stat(path.join(dir, seg.uri))).size;
    bytes += size;
    duration += seg.duration;
    if (seg.duration > 0.5) peak = Math.max(peak, (size * 8) / seg.duration); // a short tail segment would overstate the peak
  }
  return { playlist: pl, segments: pl.segments.length, durationSec: round3(duration), averageBitrate: Math.round((bytes * 8) / duration), peakBitrate: Math.ceil(peak) };
}

/** Facts of one ffprobe stream: {codecName, profile, level, width, height, sampleAspectRatio, frameRate} or {codecName, profile, sampleRate, channels}, plus language. */
function streamFacts(s) {
  const f = { codecName: s.codec_name, profile: s.profile ?? null };
  if (s.codec_type === "video") {
    Object.assign(f, { level: s.level ?? null, width: s.width, height: s.height, sampleAspectRatio: s.sample_aspect_ratio ?? null, frameRate: parseRate(s.avg_frame_rate) ?? parseRate(s.r_frame_rate) });
  }
  if (s.codec_type === "audio") Object.assign(f, { sampleRate: Number(s.sample_rate), channels: s.channels });
  if (s.tags?.language && s.tags.language !== "und") f.language = s.tags.language;
  return f;
}

function writeVtt(cues, { timestampMap } = {}) {
  const head = ["WEBVTT", ...(timestampMap ? [timestampMap] : []), ""];
  const body = cues.flatMap((c, i) => [String(c.index ?? i + 1), `${vttTime(c.start)} --> ${vttTime(c.end)}`, c.text, ""]);
  return [...head, ...body].join("\n");
}

const vttBandwidth = (bytes) => Math.max(1, Math.ceil((bytes * 8) / CONTENT.durationSec));

// ------------------------------------------------------------------------------------------ mezzanine

/** drawtext filters: rendition label (top right) and the presentation timecode + frame number (centre). */
function overlayFilters(r) {
  const s = r.height / 720;
  const px = (n) => Math.max(2, Math.round(n * s));
  const common = "fontfile=font.ttf:fontcolor=white:box=1:boxcolor=black@0.6";
  return [
    `drawtext=${common}:fontsize=${px(36)}:boxborderw=${px(8)}:x=w-text_w-${px(24)}:y=${px(24)}:text='${r.name}  ${r.kbps} kb/s'`,
    `drawtext=${common}:fontsize=${px(64)}:boxborderw=${px(12)}:x=(w-text_w)/2:y=(h-text_h)/2:text='%{pts\\:hms}  frame %{eif\\:n\\:d\\:4}'`,
  ];
}

async function buildMezzanine(dir, font) {
  if (font) await copyFile(font.file, path.join(dir, "font.ttf"));
  const { durationSec: dur, frameRate: fps, audioSampleRate: rate } = CONTENT;
  const graph = [`[0:v]format=yuv420p,split=${LADDER.length}${LADDER.map((_, i) => `[s${i}]`).join("")}`];
  LADDER.forEach((r, i) => graph.push(`[s${i}]scale=${r.width}:${r.height}:flags=bicubic,setsar=sar=${sar16x9(r.width, r.height)}:max=10000${font ? "," + overlayFilters(r).join(",") : ""}[v${i}]`));
  AUDIO.forEach((a, i) => graph.push(`[${i + 1}:a]atrim=end_sample=${AUDIO_SAMPLES}[a${i}]`));
  const args = ["-f", "lavfi", "-i", `testsrc2=size=1280x720:rate=${fps}:duration=${dur}`];
  for (const a of AUDIO) args.push("-f", "lavfi", "-i", `sine=frequency=${a.frequency}:beep_factor=${a.beepFactor}:sample_rate=${rate}:duration=${dur}`);
  args.push("-filter_complex", graph.join(";"));
  LADDER.forEach((r, i) =>
    args.push(
      "-map", `[v${i}]`, "-an",
      "-c:v", "libx264", "-preset", "veryfast", "-profile:v", r.profile, "-level:v", r.level, "-pix_fmt", "yuv420p", "-r", String(fps),
      "-b:v", `${r.kbps}k`, "-minrate", `${r.kbps}k`, "-maxrate", `${r.kbps}k`, "-bufsize", `${r.kbps}k`,
      "-x264-params", `nal-hrd=cbr:force-cfr=1:keyint=${GOP}:min-keyint=${GOP}:scenecut=0:bframes=0:open-gop=0`,
      "-flags:v", "+bitexact", "-fflags", "+bitexact", "-map_metadata", "-1", `video-${r.name}.mp4`,
    ),
  );
  AUDIO.forEach((a, i) =>
    args.push(
      "-map", `[a${i}]`, "-vn", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", String(rate),
      "-metadata:s:a:0", `language=${a.iso}`, "-flags:a", "+bitexact", "-fflags", "+bitexact", "-map_metadata", "-1", `audio-${a.lang}.mp4`,
    ),
  );
  await ff(args, dir);

  const codecs = {};
  const facts = { video: {}, audio: {} };
  for (const r of LADDER) {
    const file = `video-${r.name}.mp4`;
    codecs[r.name] = describeTracks(await readFile(path.join(dir, file)))[0].codec;
    const p = await ffprobe(file, { cwd: dir });
    facts.video[r.name] = { codec: codecs[r.name], ...streamFacts(p.streams[0]), bitrate: Number(p.format.bit_rate), durationSec: round3(Number(p.format.duration)) };
  }
  for (const a of AUDIO) {
    const file = `audio-${a.lang}.mp4`;
    codecs[a.lang] = describeTracks(await readFile(path.join(dir, file)))[0].codec;
    const p = await ffprobe(file, { cwd: dir });
    facts.audio[a.lang] = { codec: codecs[a.lang], ...streamFacts(p.streams[0]), bitrate: Number(p.format.bit_rate), durationSec: round3(Number(p.format.duration)) };
  }
  return { codecs, facts, overlay: Boolean(font) };
}

// ------------------------------------------------------------------------------------------ DASH

const mpdAttrs = (s) => Object.fromEntries([...s.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

/** Representations of an MPD: [{set: {AdaptationSet attributes}, ...Representation attributes}]. */
export function mpdRepresentations(xml) {
  const reps = [];
  for (const m of xml.matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)) {
    const set = mpdAttrs(m[1]);
    for (const r of m[2].matchAll(/<Representation\b([^>]*?)\/?>/g)) reps.push({ set, ...mpdAttrs(r[1]) });
  }
  return reps;
}

/** ContentProtection descriptors of §S6.2 for one ClearKey key: mp4protection (scheme), DASH-IF ClearKey (Laurl), W3C common PSSH. */
function clearKeyDescriptors(key, indent) {
  const pssh = buildPssh([key.kid]).toString("base64");
  return [
    `<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="${key.scheme}" cenc:default_KID="${key.kidUuid}"/>`,
    `<ContentProtection schemeIdUri="urn:uuid:${hexToUuid(DASHIF_CLEARKEY_SYSTEM_ID)}" value="ClearKey1.0">`,
    `\t<dashif:Laurl Lic_type="EME-1.0">${SERVER_PLACEHOLDER}${CLEARKEY_LICENSE_PATH}</dashif:Laurl>`,
    `</ContentProtection>`,
    `<ContentProtection schemeIdUri="urn:uuid:${hexToUuid(COMMON_PSSH_SYSTEM_ID)}">`,
    `\t<cenc:pssh>${pssh}</cenc:pssh>`,
    `</ContentProtection>`,
  ].map((l) => indent + l);
}

/**
 * Rewrites FFmpeg's MPD: programme title; no bitstreamSwitching (each rendition has its own SPS/PPS);
 * BCP 47 audio languages with Label and Role; ContentProtection when encrypted; text AdaptationSets
 * for the WebVTT sidecars (FFmpeg's DASH muxer has no text support).
 */
function patchMpd(xml, { title, audio, text, protection, eventStreams = [], inband = [] }) {
  let out = xml.replace(/ bitstreamSwitching="true"/g, "");
  out = out.replace(/<ProgramInformation>\s*<\/ProgramInformation>/, `<ProgramInformation>\n\t\t<Title>${title}</Title>\n\t</ProgramInformation>`);
  if (protection) out = out.replace(/<MPD\b/, '<MPD xmlns:cenc="urn:mpeg:cenc:2013" xmlns:dashif="https://dashif.org/CPS"');
  let sets = 0;
  out = out.replace(/<AdaptationSet\b([^>]*)>/g, (_, attrsText) => {
    sets++;
    const type = /contentType="(\w+)"/.exec(attrsText)?.[1];
    let a = attrsText;
    const children = protection ? clearKeyDescriptors(protection, "\t\t\t") : [];
    if (type === "video") {
      a = a.replace(/ lang="und"/, "");
      // InbandEventStream precedes Representation (DASH RepresentationBase order); Shaka parses emsg of declared schemes only.
      for (const s of inband) children.push(`\t\t\t<InbandEventStream schemeIdUri="${s.schemeIdUri}" value="${s.value}"/>`);
    }
    if (type === "audio") {
      const iso = /lang="([^"]*)"/.exec(a)?.[1];
      const spec = AUDIO.find((x) => x.iso === iso || x.lang === iso);
      if (!spec || !audio.includes(spec.lang)) throw new Error(`MPD audio AdaptationSet with unexpected lang ${iso}`);
      a = a.replace(/ lang="[^"]*"/, ` lang="${spec.lang}"`);
      children.push(`\t\t\t<Label>${spec.name}</Label>`, `\t\t\t<Role schemeIdUri="urn:mpeg:dash:role:2011" value="${spec.role}"/>`);
    }
    return `<AdaptationSet${a}>${children.map((c) => `\n${c}`).join("")}`;
  });
  if (sets !== 1 + audio.length) throw new Error(`expected ${1 + audio.length} AdaptationSets from FFmpeg, found ${sets}`);
  const textSets = text.map((t, i) =>
    [
      `<AdaptationSet id="${sets + i}" contentType="text" mimeType="text/vtt" lang="${t.lang}">`,
      `\t<Label>${t.name}</Label>`,
      `\t<Role schemeIdUri="urn:mpeg:dash:role:2011" value="${t.forced ? "forced-subtitle" : "subtitle"}"/>`,
      `\t<Representation id="${t.id}" bandwidth="${t.bandwidth}">`,
      `\t\t<BaseURL>${t.id}.vtt</BaseURL>`,
      `\t</Representation>`,
      `</AdaptationSet>`,
    ]
      .map((l) => `\t\t${l}`)
      .join("\n"),
  );
  if (eventStreams.length) {
    // EventStream elements come before the AdaptationSets of the Period (DASH Period element order).
    const lines = eventStreams.flat().map((l) => `\t\t${l}`).join("\n");
    if (!/<Period\b[^>]*>/.test(out)) throw new Error("MPD has no <Period>");
    out = out.replace(/(<Period\b[^>]*>)/, `$1\n${lines}`);
  }
  if (textSets.length) {
    if (!out.includes("</Period>")) throw new Error("MPD has no </Period>");
    out = out.replace(/[ \t]*<\/Period>/, `${textSets.join("\n")}\n\t</Period>`);
  }
  return out;
}

/**
 * Encrypts every representation of a clear DASH output in place (lib/cenc.mjs): init-<rep>.mp4 gets encv/enca with
 * sinf and the W3C common pssh (so EME "encrypted" events carry the KID); every seg-<rep>-*.m4s gets senc/saiz/saio
 * and encrypted samples. One key for all representations, one IV seed per representation (unique cenc IVs).
 */
async function encryptRepresentations(dir, protection, streamId) {
  const files = await listFiles(dir);
  const pssh = buildPssh([protection.kid]);
  const inits = files.filter((f) => /^init-[^/]+\.mp4$/.test(f));
  if (!inits.length) throw new Error(`${streamId}: no init segments to encrypt`);
  for (const init of inits) {
    const rep = /^init-(.+)\.mp4$/.exec(init)[1];
    const { data, tracks } = encryptInit(await readFile(path.join(dir, init)), { scheme: protection.scheme, kid: protection.kid, pssh: [pssh] });
    await writeFile(path.join(dir, init), data);
    const segs = files.filter((f) => f.startsWith(`seg-${rep}-`) && f.endsWith(".m4s"));
    if (!segs.length) throw new Error(`${streamId}: representation ${rep} has no media segments`);
    for (const seg of segs) {
      const p = path.join(dir, seg);
      await writeFile(p, encryptSegment(await readFile(p), { tracks, key: protection.key, ivSeed: `${streamId}/${rep}` }).data);
    }
  }
}

/**
 * Writes the emsg events of a DASH stream into the media segments of every video representation, immediately before
 * the first moof (lib/overlay-events.mjs insertBeforeFirstMoof keeps the sidx correct). Segment k (file number k + 1)
 * covers [k·segmentSec, (k + 1)·segmentSec). Returns the event facts for manifest.json.
 */
async function insertDashEvents(dir, mpd, events) {
  const key = overlaySigningKey();
  const videoReps = mpdRepresentations(mpd).filter((r) => r.set.contentType === "video").map((r) => r.id);
  if (!videoReps.length) throw new Error("no video representation for emsg events");
  const bySegment = new Map();
  const facts = [];
  for (const e of events) {
    const fact = {
      carriage: e.carriage, id: String(e.id), scheme: e.schemeIdUri, value: e.value, timeSec: e.timeMs / 1000,
      durationSec: e.durationMs === ID3_NO_DURATION ? null : e.durationMs / 1000, encoding: e.encoding,
      overlayId: e.overlayId ?? null, signed: e.signed, ...(e.overlayId ? { text: e.text, preset: e.preset } : {}),
    };
    if (e.carriage === "emsg") {
      const k = segmentIndexAt(e.timeMs / 1000, CONTENT.segmentSec);
      if (!(k >= 0 && k < SEGMENTS)) throw new Error(`event ${e.id} at ${e.timeMs} ms is outside the segments`);
      const box = emsgV1({ timescale: EMSG_TIMESCALE, presentationTime: e.timeMs, eventDuration: e.durationMs, id: e.id, schemeIdUri: e.schemeIdUri, value: e.value, messageData: eventMessageData(e, key) });
      if (!bySegment.has(k)) bySegment.set(k, []);
      bySegment.get(k).push(box);
      Object.assign(fact, { segment: k, files: videoReps.map((rep) => `seg-${rep}-${String(k + 1).padStart(5, "0")}.m4s`), emsgVersion: 1, emsgTimescale: EMSG_TIMESCALE });
    }
    facts.push(fact);
  }
  for (const rep of videoReps) {
    for (const [k, boxes] of bySegment) {
      const p = path.join(dir, `seg-${rep}-${String(k + 1).padStart(5, "0")}.m4s`);
      await writeFile(p, insertBeforeFirstMoof(await readFile(p), boxes).data);
    }
  }
  return facts;
}

async function buildDash(ctx, dir, { video, audio, text, protection, events = null }) {
  const inputs = [...video.map((n) => ctx.mez.files.video[n]), ...audio.map((l) => ctx.mez.files.audio[l])];
  const args = inputs.flatMap((f) => ["-i", f]);
  inputs.forEach((_, i) => args.push("-map", `${i}:0`));
  const sets = [`id=0,streams=${video.map((_, i) => i).join(",")}`, ...audio.map((_, j) => `id=${j + 1},streams=${video.length + j}`)];
  // Always clear: protected streams are encrypted below by lib/cenc.mjs, not by FFmpeg (whose CENC output differs
  // between versions; FFmpeg 8.0.1 writes video subsample sizes that do not add up to the sample size).
  const formatOptions = ["movflags=+cmaf"];
  args.push(
    "-c", "copy", "-f", "dash", "-seg_duration", String(CONTENT.segmentSec), "-use_template", "1", "-use_timeline", "0",
    "-adaptation_sets", sets.join(" "),
    "-init_seg_name", "init-$RepresentationID$.mp4", "-media_seg_name", "seg-$RepresentationID$-$Number%05d$.m4s",
    "-format_options", formatOptions.join(":"), "-fflags", "+bitexact", "manifest.mpd",
  );
  await ff(args, dir);

  if (protection) await encryptRepresentations(dir, protection, ctx.stream.id);
  const textFacts = [];
  const textTracks = [];
  for (const t of text) {
    const vtt = writeVtt(t.cues);
    await writeFile(path.join(dir, `${t.id}.vtt`), vtt);
    textTracks.push({ ...t, bandwidth: vttBandwidth(Buffer.byteLength(vtt)) });
    textFacts.push({ id: t.id, file: `${t.id}.vtt`, format: "wvtt", mimeType: "text/vtt", language: t.lang, label: t.name, forced: t.forced, cues: t.cues.length });
  }
  const mpdFile = path.join(dir, "manifest.mpd");
  const eventOptions = events ? { eventStreams: mpdEventStreams(events, overlaySigningKey()), inband: DASH_INBAND_EVENT_STREAMS } : {};
  const mpd = patchMpd(await readFile(mpdFile, "utf8"), { title: `OpenPlayer test stream (synthetic): ${ctx.stream.id}`, audio, text: textTracks, protection, ...eventOptions });
  await writeFile(mpdFile, mpd);
  const eventFacts = events ? await insertDashEvents(dir, mpd, events) : null;

  const durationSec = Number(/mediaPresentationDuration="PT([\d.]+)S"/.exec(mpd)?.[1]);
  const reps = mpdRepresentations(mpd).filter((r) => r.set.contentType === "video" || r.set.contentType === "audio");
  const out = { durationSec, segmentDurationSec: CONTENT.segmentSec, video: [], audio: [], text: textFacts };
  if (eventFacts) {
    out.events = eventFacts;
    out.inbandEventStreams = DASH_INBAND_EVENT_STREAMS.map((s) => ({ ...s }));
    out.signingKid = OVERLAY_SIGNING_KID;
  }
  for (const r of reps) {
    const init = `init-${r.id}.mp4`;
    const segs = (await listFiles(dir)).filter((f) => f.startsWith(`seg-${r.id}-`) && f.endsWith(".m4s"));
    const initBuf = await readFile(path.join(dir, init));
    const track = describeTracks(initBuf)[0];
    const probe = await ffprobe(`concat:${[init, ...segs].join("|")}`, { cwd: dir, decryptionKey: protection?.key });
    let bytes = 0;
    let peak = 0;
    for (const s of segs) {
      const size = (await stat(path.join(dir, s))).size;
      bytes += size;
      peak = Math.max(peak, (size * 8) / CONTENT.segmentSec);
    }
    const fact = {
      representationId: r.id,
      codec: track.codec,
      mpdCodecs: r.codecs,
      ...streamFacts(probe.streams[0]),
      bandwidth: Number(r.bandwidth),
      averageBitrate: Math.round((bytes * 8) / Number(probe.format.duration)),
      peakBitrate: Math.ceil(peak),
      durationSec: round3(Number(probe.format.duration)),
      segments: segs.length,
      init,
    };
    if (r.set.contentType === "audio") fact.language = r.set.lang;
    if (protection) {
      const t = track.tenc ?? {};
      const senc = readSenc(await readFile(path.join(dir, segs[0])));
      fact.encryption = {
        scheme: track.scheme,
        kid: t.kid ?? null,
        perSampleIvSize: t.perSampleIvSize ?? null,
        pattern: t.cryptByteBlock === undefined ? null : `${t.cryptByteBlock}:${t.skipByteBlock}`,
        constantIv: t.constantIv ?? null,
        senc: senc.length > 0,
        subsamples: senc.some((x) => x.subsamples),
        pssh: readPssh(initBuf),
      };
    }
    out[r.set.contentType].push(fact);
  }
  if (protection) {
    out.protection = {
      system: "clearkey",
      scheme: protection.scheme,
      encryptedBy: "tools/test-streams/lib/cenc.mjs",
      kids: [protection.kid],
      defaultKid: protection.kidUuid,
      contentProtection: ["urn:mpeg:dash:mp4protection:2011", `urn:uuid:${hexToUuid(DASHIF_CLEARKEY_SYSTEM_ID)}`, `urn:uuid:${hexToUuid(COMMON_PSSH_SYSTEM_ID)}`],
      manifestLicenseUrl: `${SERVER_PLACEHOLDER}${CLEARKEY_LICENSE_PATH}`,
      licenseUrl: `${LOCAL_URL_PREFIX}${CLEARKEY_LICENSE_PATH}`,
    };
  }
  return out;
}

// ------------------------------------------------------------------------------------------ HLS

async function hlsMedia(inputs, outDir, segmentType) {
  await mkdir(outDir, { recursive: true });
  const args = inputs.flatMap((f) => ["-i", f]);
  inputs.forEach((_, i) => args.push("-map", `${i}:0`));
  const ext = segmentType === "fmp4" ? "m4s" : "ts";
  args.push(
    "-c", "copy", "-f", "hls", "-hls_time", String(CONTENT.segmentSec), "-hls_playlist_type", "vod",
    "-hls_segment_type", segmentType, "-hls_segment_filename", `seg-%05d.${ext}`, "-hls_flags", "independent_segments",
    ...(segmentType === "fmp4" ? ["-hls_fmp4_init_filename", "init.mp4"] : []),
    "-fflags", "+bitexact", "index.m3u8",
  );
  await ff(args, outDir);
  return playlistStats(outDir);
}

/** Splits a text track into one WebVTT segment per media segment, with an HLS media playlist. */
async function hlsSubtitles(t, outDir, mpegts) {
  await mkdir(outDir, { recursive: true });
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${CONTENT.segmentSec}`, "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-PLAYLIST-TYPE:VOD"];
  for (let k = 0; k < SEGMENTS; k++) {
    const from = k * CONTENT.segmentSec;
    const to = from + CONTENT.segmentSec;
    const cues = t.cues.map((c, i) => ({ ...c, index: i + 1 })).filter((c) => c.start < to && c.end > from);
    const name = `seg-${String(k).padStart(5, "0")}.vtt`;
    await writeFile(path.join(outDir, name), writeVtt(cues, { timestampMap: `X-TIMESTAMP-MAP=MPEGTS:${mpegts},LOCAL:00:00:00.000` }));
    lines.push(`#EXTINF:${CONTENT.segmentSec.toFixed(6)},`, name);
  }
  lines.push("#EXT-X-ENDLIST", "");
  await writeFile(path.join(outDir, "index.m3u8"), lines.join("\n"));
  return playlistStats(outDir);
}

const attrList = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}=${v}`).join(",");
const q = (s) => `"${s}"`;

/**
 * Adds EXT-X-PROGRAM-DATE-TIME (position 0 = HLS_PROGRAM_DATE_TIME) before the first segment of a media playlist and,
 * when given, EXT-X-DATERANGE tags, each before the EXTINF of the segment its START-DATE falls in.
 */
async function addHlsTimedTags(file, dateRanges) {
  const lines = (await readFile(file, "utf8")).split("\n");
  let k = 0;
  const out = [];
  for (const l of lines) {
    if (l.startsWith("#EXTINF:")) {
      if (k === 0) out.push(`#EXT-X-PROGRAM-DATE-TIME:${HLS_PROGRAM_DATE_TIME}`);
      for (const d of dateRanges.filter((x) => segmentIndexAt(x.startSec, CONTENT.segmentSec) === k)) out.push(dateRangeTag(d, overlaySigningKey()));
      k++;
    }
    out.push(l);
  }
  if (k === 0) throw new Error(`${file} has no segments`);
  for (const d of dateRanges) if (segmentIndexAt(d.startSec, CONTENT.segmentSec) >= k) throw new Error(`DATERANGE ${d.id} starts after the last segment`);
  await writeFile(file, out.join("\n"));
}

async function buildHlsFmp4(ctx, dir, { video: videoNames = LADDER.map((r) => r.name), audio: audioLangs = AUDIO.map((a) => a.lang), text: textTracks = TEXT, dateRanges = null } = {}) {
  const video = [];
  for (const r of LADDER.filter((x) => videoNames.includes(x.name))) video.push({ r, stats: await hlsMedia([ctx.mez.files.video[r.name]], path.join(dir, r.name), "fmp4") });
  const audio = [];
  for (const a of AUDIO.filter((x) => audioLangs.includes(x.lang))) audio.push({ a, stats: await hlsMedia([ctx.mez.files.audio[a.lang]], path.join(dir, `audio-${a.lang}`), "fmp4") });
  if (dateRanges) {
    // Every media playlist gets the program date time and the same date ranges (RFC 8216bis: the ranges of a
    // presentation appear in each of its media playlists). Shaka 5.3.10 loads media playlists lazily and reads date
    // ranges only from a playlist parsed after the program date time is known, which, with separate audio, is the
    // second playlist it loads (audio or video, whichever comes later); players de-duplicate ranges by ID.
    for (const { r } of video) await addHlsTimedTags(path.join(dir, r.name, "index.m3u8"), dateRanges);
    for (const { a } of audio) await addHlsTimedTags(path.join(dir, `audio-${a.lang}`, "index.m3u8"), dateRanges);
  }
  // X-TIMESTAMP-MAP: media time of WebVTT 00:00:00.000, in 90 kHz units (0 when the video starts at 0).
  const start = Number((await ffprobe("index.m3u8", { cwd: path.join(dir, video[0].r.name) })).format.start_time ?? 0);
  const mpegts = Math.round(start * 90000);
  const text = [];
  for (const t of textTracks) text.push({ t, stats: await hlsSubtitles(t, path.join(dir, t.id), mpegts) });

  const audioPeak = Math.max(...audio.map((x) => x.stats.peakBitrate));
  const audioAvg = Math.max(...audio.map((x) => x.stats.averageBitrate));
  const master = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS", `## OpenPlayer test stream (synthetic, tools/test-streams): ${ctx.stream.id}`, ""];
  for (const { a } of audio) {
    master.push(`#EXT-X-MEDIA:${attrList({ TYPE: "AUDIO", "GROUP-ID": q("aac"), LANGUAGE: q(a.lang), NAME: q(a.name), DEFAULT: a.role === "main" ? "YES" : "NO", AUTOSELECT: "YES", CHANNELS: q("2"), URI: q(`audio-${a.lang}/index.m3u8`) })}`);
  }
  for (const { t } of text) {
    master.push(`#EXT-X-MEDIA:${attrList({ TYPE: "SUBTITLES", "GROUP-ID": q("subs"), LANGUAGE: q(t.lang), NAME: q(t.name), DEFAULT: "NO", AUTOSELECT: "YES", FORCED: t.forced ? "YES" : "NO", URI: q(`${t.id}/index.m3u8`) })}`);
  }
  master.push("");
  for (const { r, stats } of video) {
    const codecs = `${ctx.mez.codecs[r.name]},${ctx.mez.codecs.en}`;
    master.push(
      `#EXT-X-STREAM-INF:${attrList({ BANDWIDTH: stats.peakBitrate + audioPeak, "AVERAGE-BANDWIDTH": stats.averageBitrate + audioAvg, CODECS: q(codecs), RESOLUTION: `${r.width}x${r.height}`, "FRAME-RATE": CONTENT.frameRate.toFixed(3), AUDIO: q("aac"), SUBTITLES: text.length ? q("subs") : undefined, "CLOSED-CAPTIONS": "NONE" })}`,
      `${r.name}/index.m3u8`,
    );
  }
  await writeFile(path.join(dir, "master.m3u8"), master.join("\n") + "\n");

  const facts = { durationSec: video[0].stats.durationSec, segmentDurationSec: CONTENT.segmentSec, video: [], audio: [], text: [] };
  for (const { r, stats } of video) {
    const probe = await ffprobe("index.m3u8", { cwd: path.join(dir, r.name) });
    facts.video.push({ playlist: `${r.name}/index.m3u8`, codec: ctx.mez.codecs[r.name], ...streamFacts(probe.streams[0]), bandwidth: stats.peakBitrate + audioPeak, averageBitrate: stats.averageBitrate, peakBitrate: stats.peakBitrate, durationSec: stats.durationSec, segments: stats.segments });
  }
  for (const { a, stats } of audio) {
    const probe = await ffprobe("index.m3u8", { cwd: path.join(dir, `audio-${a.lang}`) });
    facts.audio.push({ playlist: `audio-${a.lang}/index.m3u8`, codec: ctx.mez.codecs[a.lang], ...streamFacts(probe.streams[0]), language: a.lang, averageBitrate: stats.averageBitrate, peakBitrate: stats.peakBitrate, durationSec: stats.durationSec, segments: stats.segments });
  }
  for (const { t, stats } of text) {
    facts.text.push({ id: t.id, playlist: `${t.id}/index.m3u8`, format: "wvtt", language: t.lang, label: t.name, forced: t.forced, cues: t.cues.length, segments: stats.segments, timestampMap: `MPEGTS:${mpegts},LOCAL:00:00:00.000` });
  }
  if (dateRanges) {
    facts.programDateTime = HLS_PROGRAM_DATE_TIME;
    facts.signingKid = OVERLAY_SIGNING_KID;
    facts.events = dateRanges.map((d) => ({
      carriage: "daterange", id: d.id, scheme: d.class, value: null, timeSec: d.startSec, durationSec: d.durationSec, encoding: "x-op-payload-base64url-json",
      overlayId: d.overlayId, signed: d.signed, text: d.text, preset: d.preset, segment: segmentIndexAt(d.startSec, CONTENT.segmentSec),
      playlists: video.map(({ r }) => `${r.name}/index.m3u8`),
    }));
  }
  return facts;
}

/** AES-128-CBC (PKCS#7) over whole segments; IV = media sequence number (RFC 8216 §5.2), no IV attribute. */
async function encryptAes128(outDir, keyHex, keyUri) {
  const file = path.join(outDir, "index.m3u8");
  const text = await readFile(file, "utf8");
  const pl = parseMediaPlaylist(text);
  if (pl.keys.length) throw new Error(`${file} already has EXT-X-KEY`);
  for (const [i, seg] of pl.segments.entries()) {
    const iv = Buffer.alloc(16);
    iv.writeBigUInt64BE(BigInt(pl.mediaSequence + i), 8);
    const p = path.join(outDir, seg.uri);
    const cipher = createCipheriv("aes-128-cbc", Buffer.from(keyHex, "hex"), iv);
    await writeFile(p, Buffer.concat([cipher.update(await readFile(p)), cipher.final()]));
  }
  const keyLine = `#EXT-X-KEY:METHOD=AES-128,URI="${keyUri}"`;
  const lines = text.split(/\r?\n/);
  lines.splice(lines.findIndex((l) => l.startsWith("#EXTINF:")), 0, keyLine);
  await writeFile(file, lines.join("\n"));
}

async function buildHlsTs(ctx, dir, { video, aes }) {
  const renditions = [];
  for (const name of video) {
    const r = LADDER.find((x) => x.name === name);
    const outDir = path.join(dir, name);
    const clearStats = await hlsMedia([ctx.mez.files.video[name], ctx.mez.files.audio.en], outDir, "mpegts");
    const probe = await ffprobe(`concat:${clearStats.playlist.segments.map((s) => s.uri).join("|")}`, { cwd: outDir });
    if (aes) await encryptAes128(outDir, aes.key, `../../../keys/${aes.name}.key`);
    renditions.push({ r, stats: aes ? await playlistStats(outDir) : clearStats, probe });
  }
  const master = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-INDEPENDENT-SEGMENTS", `## OpenPlayer test stream (synthetic, tools/test-streams): ${ctx.stream.id}`, ""];
  for (const { r, stats } of renditions) {
    master.push(
      `#EXT-X-STREAM-INF:${attrList({ BANDWIDTH: stats.peakBitrate, "AVERAGE-BANDWIDTH": stats.averageBitrate, CODECS: q(`${ctx.mez.codecs[r.name]},${ctx.mez.codecs.en}`), RESOLUTION: `${r.width}x${r.height}`, "FRAME-RATE": CONTENT.frameRate.toFixed(3), "CLOSED-CAPTIONS": "NONE" })}`,
      `${r.name}/index.m3u8`,
    );
  }
  await writeFile(path.join(dir, "master.m3u8"), master.join("\n") + "\n");
  const facts = { durationSec: renditions[0].stats.durationSec, segmentDurationSec: CONTENT.segmentSec, variants: [] };
  for (const { r, stats, probe } of renditions) {
    const v = probe.streams.find((s) => s.codec_type === "video");
    const a = probe.streams.find((s) => s.codec_type === "audio");
    facts.variants.push({
      playlist: `${r.name}/index.m3u8`,
      codecs: [ctx.mez.codecs[r.name], ctx.mez.codecs.en],
      video: streamFacts(v),
      audio: { ...streamFacts(a), language: "en" },
      bandwidth: stats.peakBitrate,
      averageBitrate: stats.averageBitrate,
      peakBitrate: stats.peakBitrate,
      durationSec: stats.durationSec,
      segments: stats.segments,
      startTimeSec: round3(Number(probe.format.start_time)),
    });
  }
  if (aes) {
    facts.protection = { method: "AES-128", keyFormat: "identity", keyUri: `../../../keys/${aes.name}.key`, keyUrl: `${LOCAL_URL_PREFIX}/keys/${aes.name}.key`, iv: "media-sequence-number", keyName: aes.name };
  }
  return facts;
}

// ------------------------------------------------------------------------------------------ progressive and thumbnails

async function buildProgressive(ctx, dir) {
  await ff(["-i", ctx.mez.files.video["720p"], "-i", ctx.mez.files.audio.en, "-map", "0:0", "-map", "1:0", "-c", "copy", "-movflags", "+faststart", "-fflags", "+bitexact", "progressive.mp4"], dir);
  const buf = await readFile(path.join(dir, "progressive.mp4"));
  const tracks = describeTracks(buf);
  const probe = await ffprobe("progressive.mp4", { cwd: dir });
  const top = topLevelTypes(buf);
  return {
    durationSec: round3(Number(probe.format.duration)),
    bitrate: Number(probe.format.bit_rate),
    bytes: buf.length,
    faststart: top.indexOf("moov") >= 0 && top.indexOf("moov") < top.indexOf("mdat"),
    topLevelBoxes: top,
    video: probe.streams.filter((s) => s.codec_type === "video").map((s) => ({ codec: tracks.find((t) => t.handler === "vide")?.codec, ...streamFacts(s), bitrate: Number(s.bit_rate) })),
    audio: probe.streams.filter((s) => s.codec_type === "audio").map((s) => ({ codec: tracks.find((t) => t.handler === "soun")?.codec, ...streamFacts(s), language: "en", bitrate: Number(s.bit_rate) })),
  };
}

async function buildThumbnails(ctx, dir) {
  const { intervalSec, width, height, cols, rows } = THUMBNAILS;
  const count = Math.ceil(CONTENT.durationSec / intervalSec);
  if (count > cols * rows) throw new Error("thumbnail grid too small");
  // fps=1/<interval>:round=up keeps, for tile j, the frame at exactly j·interval (frame 0, 60, 120 …), so the
  // burned-in timecode of a tile equals the start of its cue.
  await ff(["-i", ctx.mez.files.video["720p"], "-vf", `fps=1/${intervalSec}:round=up,scale=${width}:${height},tile=${cols}x${rows}`, "-frames:v", "1", "-update", "1", "-q:v", "3", "sprite.jpg"], dir);
  const cues = Array.from({ length: count }, (_, j) => ({
    start: j * intervalSec,
    end: Math.min((j + 1) * intervalSec, CONTENT.durationSec),
    text: `sprite.jpg#xywh=${(j % cols) * width},${Math.floor(j / cols) * height},${width},${height}`,
  }));
  await writeFile(path.join(dir, "thumbnails.vtt"), writeVtt(cues));
  const map = { version: 1, interval: intervalSec, sprites: [{ url: "sprite.jpg", cols, rows, width: cols * width, height: rows * height, start: 0 }] };
  await writeFile(path.join(dir, "thumbnails.json"), JSON.stringify(map, null, 2) + "\n");
  const probe = await ffprobe("sprite.jpg", { cwd: dir });
  return {
    for: "dash-clear-vod",
    intervalSec,
    tiles: count,
    tile: { width, height },
    grid: { cols, rows },
    sprite: { file: "sprite.jpg", codecName: probe.streams[0].codec_name, width: probe.streams[0].width, height: probe.streams[0].height },
    vtt: { file: "thumbnails.vtt", cues: cues.length },
    map: { file: "thumbnails.json", schema: "https://openplayer.dev/schemas/thumbnail-map/v1.json" },
  };
}

// ------------------------------------------------------------------------------------------ driver

/**
 * Generates the streams (all, or `only`) into outDir and writes outDir/manifest.json.
 * Returns the manifest. Throws when a tool is missing or a recipe fails.
 */
export async function generate({ outDir = DEFAULT_STREAMS_DIR, force = false, only = null, keysFile = DEFAULT_KEYS_FILE, log = console.log } = {}) {
  for (const tool of ["ffmpeg", "ffprobe"]) if (!(await hasTool(tool))) throw Object.assign(new Error(`${tool} not found on PATH`), { exitCode: 2 });
  const encoders = await run("ffmpeg", ["-hide_banner", "-encoders"]);
  if (!/\blibx264\b/.test(encoders.stdout)) throw Object.assign(new Error("ffmpeg has no libx264 encoder"), { exitCode: 2 });
  const unknown = (only ?? []).filter((id) => !STREAM_IDS.includes(id));
  if (unknown.length) throw Object.assign(new Error(`unknown stream id(s): ${unknown.join(", ")} (known: ${STREAM_IDS.join(", ")})`), { exitCode: 2 });

  const version = await ffmpegVersion();
  const keys = loadKeys(keysFile);
  // The overlay needs the drawtext filter, which FFmpeg builds without libfreetype lack (Homebrew's ffmpeg formula).
  const drawtext = /\bdrawtext\b/.test((await run("ffmpeg", ["-hide_banner", "-filters"])).stdout);
  const font = drawtext ? await findFont() : null;
  if (!drawtext) log("warning: ffmpeg has no drawtext filter (built without libfreetype); the video will show only testsrc2's own timestamp");
  else if (!font) log("warning: no font found for drawtext (set OP_TEST_STREAMS_FONT); the video will show only testsrc2's own timestamp");
  const src = await sourceHash(keysFile);
  const workDir = path.join(outDir, ".work");
  await mkdir(workDir, { recursive: true });
  return withLock(path.join(workDir, "lock"), log, () => generateLocked({ outDir, workDir, force, only, keysFile, keys, version, font, src, log }));
}

async function generateLocked({ outDir, workDir, force, only, keysFile, keys, version, font, src, log }) {
  // Mezzanine
  const mezDir = path.join(workDir, "mezzanine");
  const mezHash = hashJson({ RECIPE_VERSION, CONTENT, LADDER, AUDIO, version, font: font ? { name: path.basename(font.file), size: font.size } : null, src });
  // --force rebuilds the shared mezzanine only without --only: other streams were packaged from it.
  let mezStamp = force && !only ? null : await readStamp(mezDir, mezHash);
  if (!mezStamp) {
    const t0 = Date.now();
    const tmp = path.join(workDir, "tmp-mezzanine");
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    const info = await buildMezzanine(tmp, font);
    mezStamp = { hash: mezHash, ...info, files: await fileSizes(tmp) };
    await writeFile(path.join(tmp, ".stamp.json"), JSON.stringify(mezStamp, null, 2) + "\n");
    await replaceDir(tmp, mezDir);
    log(`mezzanine: encoded in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  const mez = {
    codecs: mezStamp.codecs,
    files: {
      video: Object.fromEntries(LADDER.map((r) => [r.name, path.join(mezDir, `video-${r.name}.mp4`)])),
      audio: Object.fromEntries(AUDIO.map((a) => [a.lang, path.join(mezDir, `audio-${a.lang}.mp4`)])),
    },
  };

  const results = {};
  for (const stream of STREAMS) {
    const dest = path.join(outDir, stream.id);
    const hash = hashJson({ id: stream.id, mezHash, src });
    const selected = !only || only.includes(stream.id);
    const stamp = await readStamp(dest, hash);
    if (stamp && !(force && selected)) {
      results[stream.id] = stamp.facts;
      if (selected) log(`${stream.id}: up to date`);
      continue;
    }
    if (!selected) {
      // Not requested with --only and not up to date: keep its last facts, marked stale.
      const old = await readJson(path.join(dest, ".stamp.json")).catch(() => null);
      if (old?.facts) {
        results[stream.id] = { ...old.facts, stale: true };
        log(`${stream.id}: out of date (not selected)`);
      }
      continue;
    }
    const t0 = Date.now();
    const tmp = path.join(workDir, `tmp-${stream.id}`);
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    const ctx = {
      stream,
      mez,
      keyFor(id, kind) {
        const k = keyForStream(keys, id);
        if (!k || k.kind !== kind) throw new Error(`${keys.file}: no ${kind} key for stream ${id}`);
        return k;
      },
    };
    const built = await stream.build(ctx, tmp);
    const files = await fileSizes(tmp);
    const facts = {
      id: stream.id,
      title: stream.title,
      format: stream.format,
      container: stream.container,
      entry: stream.entry,
      url: localUrl(stream.id, stream.entry),
      ...built,
      files: Object.keys(files).length,
      bytes: Object.values(files).reduce((a, b) => a + b, 0),
      generatedAt: new Date().toISOString(),
    };
    await writeFile(path.join(tmp, ".stamp.json"), JSON.stringify({ hash, facts, files }, null, 2) + "\n");
    await replaceDir(tmp, dest);
    results[stream.id] = facts;
    log(`${stream.id}: generated in ${((Date.now() - t0) / 1000).toFixed(1)} s (${facts.files} files, ${(facts.bytes / 1048576).toFixed(1)} MB)`);
  }

  const manifest = {
    $comment: "Generated by tools/test-streams/generate.mjs; do not edit. Facts are measured on the output with ffprobe and an ISO-BMFF reader. url values use the local: convention of conformance/streams.json (resolve against the media server, tools/test-streams/server.mjs).",
    generator: { package: "@openplayer/test-streams", recipeVersion: RECIPE_VERSION, ffmpeg: version, overlayFont: font ? path.basename(font.file) : null },
    content: {
      source: "FFmpeg lavfi testsrc2 (1280x720) with a burned-in rendition label, presentation timecode and frame number; sine tones with a beep every second (en 440 Hz, hi 660 Hz)",
      licence: "CC0-1.0",
      durationSec: CONTENT.durationSec,
      frameRate: CONTENT.frameRate,
      segmentDurationSec: CONTENT.segmentSec,
      gopFrames: GOP,
      bFrames: 0,
      audioDurationSec: round3(AUDIO_SAMPLES / CONTENT.audioSampleRate),
      mezzanine: mezStamp.facts,
    },
    keys: {
      file: path.relative(REPO_ROOT, keysFile).split(path.sep).join("/"),
      clearkey: keys.clearkey.map((k) => ({ kid: k.kid, kidUuid: k.kidUuid, kidB64: k.kidB64, streams: k.streams })),
      aes128: keys.aes128.map((k) => ({ name: k.name, url: `${LOCAL_URL_PREFIX}/keys/${k.name}.key`, streams: k.streams })),
    },
    streams: STREAMS.map((s) => results[s.id]).filter(Boolean),
  };
  await writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

// ------------------------------------------------------------------------------------------ CLI

function parseArgs(argv) {
  const opts = { force: false, only: null, outDir: DEFAULT_STREAMS_DIR, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") opts.force = true;
    else if (a === "--quiet") opts.quiet = true;
    else if (a === "--only") opts.only = (argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--out") opts.outDir = path.resolve(argv[++i] ?? "");
    else if (a === "--help" || a === "-h") opts.help = true;
    else throw Object.assign(new Error(`unknown argument ${a}`), { exitCode: 2 });
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`usage: node tools/test-streams/generate.mjs [--force] [--only <id>[,<id>…]] [--out <dir>] [--quiet]\nstreams: ${STREAM_IDS.join(", ")}`);
    return 0;
  }
  const t0 = Date.now();
  const manifest = await generate({ ...opts, log: opts.quiet ? () => {} : console.log });
  console.log(`manifest: ${path.join(opts.outDir, "manifest.json")} (${manifest.streams.length} streams, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`error: ${e.message}`);
      process.exit(e.exitCode ?? 1);
    },
  );
}
