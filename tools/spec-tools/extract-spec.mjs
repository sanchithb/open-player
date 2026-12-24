#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-MITNC-1.0
/**
 * extract-spec.mjs: generates spec/ (the normative OpenPlayer specification) from plan.md.
 *
 * Until spec 1.0-beta (G1.5) the specification is written as Part III of plan.md. This script
 * publishes that text as versioned Markdown in spec/, one file per section, so that the
 * Docusaurus site (docs/) and GitHub can render it. It has no dependencies (Node >= 22.12).
 *
 * Usage:
 *   node tools/spec-tools/extract-spec.mjs [options]
 *
 * Options:
 *   --plan <file>         plan to read (default: <repo>/plan.md)
 *   --out <dir>           output directory (default: <repo>/spec)
 *   --check               write nothing; exit 1 when spec/ differs from what would be generated
 *   --allow-unresolved    report unresolved § references as warnings instead of errors
 *   --quiet               print errors and warnings only
 *   -h, --help            show this help
 *
 * What it generates (all files carry the GENERATED_MARKER banner):
 *   spec/index.md                    overview: status, how to read, keywords, ECM/EMM note, contents
 *   spec/S01-conventions.md …        one file per "## S<n>. <title>" heading of Part III; the file
 *   spec/S20-versioning.md           name is S<nn>- plus the title slug up to the first ":", ",",
 *                                    ";", "(" or dash
 *   spec/appendix-<x>-<title>.md     one file per "# Appendix <X> — <title>" (or "##") heading of
 *                                    plan.md, except the appendices in EXCLUDED_APPENDICES
 *   spec/plan-context.md             Parts I–II of plan.md (informative), the target of bare
 *                                    references to Parts I–II such as §2 or §6.3
 *
 * Transformations, all outside fenced code blocks and inline code:
 *   - Heading levels: "## S7. …" becomes the page title (h1), "### S7.5 …" becomes h2, and so on.
 *   - Cross-references: §S7.5, §S7.7–S7.10, §S3, §C.1 (appendix subsections) and bare Part I–II
 *     references (§2, §6.3) become relative Markdown links. Anchors use the GitHub/Docusaurus
 *     heading-ID algorithm (github-slugger), so the links work on GitHub and on the site.
 *     Legal citations (47 CFR §79.103, §742.15(b), §11.51) never match and stay plain text.
 *     References in headings are left unlinked so that heading anchors stay stable.
 *   - GFM tables: an unescaped "|" inside inline code in a table row is escaped as "\|" (GFM
 *     would otherwise split the cell there; GFM renders "\|" inside code as "|").
 *   - Text that remark-directive (enabled by Docusaurus) would parse as a directive, such as
 *     "word:name[label]", gets its colon escaped.
 *
 * Output is deterministic (same input, same bytes) and files are rewritten only when their
 * content changes. Generated files that are no longer produced are deleted; hand-written files
 * (anything without the marker, e.g. spec/README.md) are never touched.
 *
 * Exit codes: 0 success; 1 errors (structure, unresolved references) or --check found
 * differences; 2 usage error.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..');

/** Every generated file contains this marker; only marked files are ever deleted. */
export const GENERATED_MARKER = 'GENERATED FILE: DO NOT EDIT BY HAND';
const GENERATOR_PATH = 'tools/spec-tools/extract-spec.mjs';

/** Appendices of plan.md that are not published in spec/, with the reason. */
export const EXCLUDED_APPENDICES = new Map([
  ['T', 'requirements traceability of the original request to plan phases (plan-level, not specification)'],
]);

/** Sidebar positions: index 0, sections 1–99, appendices 101–126 (A–Z), plan context 200. */
const POSITION_APPENDIX_BASE = 100;
const POSITION_PLAN_CONTEXT = 200;

const SECTION_HEADING_RE = /^S(\d+)\.\s+(.+)$/;
const APPENDIX_HEADING_RE = /^Appendix\s+([A-Z])\b\s*(?:[—–:.-]\s*)?(.*)$/;
const PART_HEADING_RE = /^Part\s+([IVX]+)\b/;
const TABLE_DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** Inline HTML that Docusaurus would interpret; these tags are accepted without a warning. */
const ALLOWED_INLINE_TAGS = new Set([
  'a', 'b', 'br', 'code', 'details', 'div', 'em', 'i', 'img', 'kbd', 'li', 'ol', 'p', 'span',
  'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
]);

// ---------------------------------------------------------------------------------------------
// Slugs (heading IDs)
// ---------------------------------------------------------------------------------------------

/**
 * Characters that github-slugger (used by GitHub and by Docusaurus for heading IDs) removes:
 * everything except letters and other alphabetic characters, combining marks, decimal digits,
 * connector punctuation (e.g. "_"), the space and the hyphen-minus. Verified against
 * github-slugger 1.5.0 for every code point assigned when its table was generated.
 */
const SLUG_STRIP_RE = /[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc} -]/gu;

/** github-slugger's slug of one heading text (without de-duplication). */
export function githubSlug(text) {
  return text.toLowerCase().replace(SLUG_STRIP_RE, '').replace(/ /g, '-');
}

/** A per-document slugger with github-slugger's de-duplication ("x", "x-1", "x-2", …). */
export class Slugger {
  #occurrences = new Map();

  slug(text) {
    const base = githubSlug(text);
    let slug = base;
    while (this.#occurrences.has(slug)) {
      const next = this.#occurrences.get(base) + 1;
      this.#occurrences.set(base, next);
      slug = `${base}-${next}`;
    }
    this.#occurrences.set(slug, 0);
    return slug;
  }
}

/** ASCII file-name slug: lowercase, every run of other characters becomes one hyphen. */
export function asciiSlug(text) {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** File-name slug of a section title: the title up to the first ":", ",", ";", "(" or dash. */
export function sectionFileSlug(title) {
  const head = title.split(/[:,;(]|\s[—–-]\s/)[0];
  return asciiSlug(head) || 'section';
}

// ---------------------------------------------------------------------------------------------
// Inline Markdown helpers
// ---------------------------------------------------------------------------------------------

/**
 * Splits one line into text and inline-code segments (CommonMark code spans: a run of N
 * backticks closed by the next run of exactly N backticks). Backslash escapes are honoured
 * outside code. An unmatched backtick run is literal text.
 * @returns {Array<{code: false, text: string} | {code: true, ticks: string, content: string}>}
 */
export function splitCodeSpans(line) {
  const segments = [];
  let textStart = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch !== '`') {
      i += 1;
      continue;
    }
    let j = i;
    while (j < line.length && line[j] === '`') j += 1;
    const run = j - i;
    let close = -1;
    let k = j;
    while (k < line.length) {
      if (line[k] !== '`') {
        k += 1;
        continue;
      }
      let m = k;
      while (m < line.length && line[m] === '`') m += 1;
      if (m - k === run) {
        close = k;
        break;
      }
      k = m;
    }
    if (close < 0) {
      i = j;
      continue;
    }
    if (i > textStart) segments.push({ code: false, text: line.slice(textStart, i) });
    segments.push({ code: true, ticks: line.slice(i, j), content: line.slice(j, close) });
    i = close + run;
    textStart = i;
  }
  if (textStart < line.length) segments.push({ code: false, text: line.slice(textStart) });
  return segments;
}

function joinSegments(segments) {
  return segments.map((s) => (s.code ? s.ticks + s.content + s.ticks : s.text)).join('');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/**
 * Plain text of inline Markdown, as mdast-util-to-string sees a heading: code content kept,
 * emphasis/link/image syntax removed, inline HTML dropped (Docusaurus ignores HTML nodes when it
 * computes heading IDs), escapes and entities decoded.
 */
export function inlineToText(markdown) {
  let out = '';
  for (const segment of splitCodeSpans(markdown)) {
    if (segment.code) {
      const c = segment.content;
      out += c.length > 2 && c.startsWith(' ') && c.endsWith(' ') && /[^ ]/.test(c) ? c.slice(1, -1) : c;
      continue;
    }
    const escaped = [];
    let t = segment.text.replace(/\\([!-/:-@[-`{-~])/g, (_, ch) => `\u0000${escaped.push(ch) - 1}\u0000`);
    t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    t = t.replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1');
    t = t.replace(/<\/?[A-Za-z][^>]*>/g, '');
    t = t.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2');
    t = t.replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, '$1$2');
    t = t.replace(/(^|\W)_(?=\S)([^_]*?\S)_(?!\w)/g, '$1$2');
    t = t.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1');
    t = t.replace(/\u0000(\d+)\u0000/g, (_, n) => escaped[Number(n)]);
    out += decodeEntities(t);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Block scanning
// ---------------------------------------------------------------------------------------------

/**
 * Classifies every line: inside/at a fenced code block, or an ATX heading.
 * @returns {Array<{fence: boolean, heading: null | {level: number, text: string}}>}
 */
export function scanLines(lines) {
  const info = [];
  let fence = null;
  for (const line of lines) {
    if (fence) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      info.push({ fence: true, heading: null });
      continue;
    }
    const open = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = { char: open[1][0], length: open[1].length };
      info.push({ fence: true, heading: null });
      continue;
    }
    const heading = /^(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    info.push({ fence: false, heading: heading ? { level: heading[1].length, text: heading[2].trim() } : null });
  }
  return info;
}

function isThematicBreak(line) {
  return /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line);
}

/**
 * Lines [start, end) of plan.md without leading blank lines and without trailing blank lines or
 * thematic breaks (the "---" separators between parts), plus their 1-based plan.md line numbers.
 */
function trimmedSlice(lines, start, end) {
  while (start < end && lines[start].trim() === '') start += 1;
  while (end > start && (lines[end - 1].trim() === '' || isThematicBreak(lines[end - 1]))) end -= 1;
  const src = [];
  for (let i = start; i < end; i += 1) src.push(i + 1);
  return { lines: lines.slice(start, end), src };
}

function shiftHeadings(lines, delta) {
  if (delta === 0) return lines.slice();
  const info = scanLines(lines);
  return lines.map((line, i) => {
    const h = info[i].heading;
    if (!h) return line;
    const level = Math.min(6, Math.max(1, h.level + delta));
    return `${'#'.repeat(level)} ${h.text}`;
  });
}

/** Marks table lines: 'header', 'delimiter' or 'row'; null elsewhere. */
function findTables(lines, info) {
  const mask = new Array(lines.length).fill(null);
  for (let i = 0; i + 1 < lines.length; i += 1) {
    if (info[i].fence || info[i + 1].fence || info[i].heading) continue;
    if (!lines[i].includes('|') || !lines[i + 1].includes('|')) continue;
    if (!TABLE_DELIMITER_RE.test(lines[i + 1])) continue;
    mask[i] = 'header';
    mask[i + 1] = 'delimiter';
    let j = i + 2;
    while (j < lines.length && !info[j].fence && lines[j].trim() !== '' && lines[j].includes('|')) {
      mask[j] = 'row';
      j += 1;
    }
    i = j - 1;
  }
  return mask;
}

/**
 * Number of cells GFM sees in a table line. GFM splits rows on every unescaped "|" before it
 * parses inline code, so pipes inside backticks count unless they are escaped.
 */
export function countCells(line) {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  let cells = 1;
  for (let i = 0; i < t.length; i += 1) {
    if (t[i] === '\\') i += 1;
    else if (t[i] === '|') cells += 1;
  }
  return cells;
}

/** Escapes every "|" not already preceded by a backslash. */
export function escapePipes(content) {
  let out = '';
  let count = 0;
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === '|' && content[i - 1] !== '\\') {
      out += '\\|';
      count += 1;
    } else {
      out += content[i];
    }
  }
  return { text: out, count };
}

// ---------------------------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------------------------

class Report {
  errors = [];
  warnings = [];
  stats = { sections: 0, subsections: 0, appendices: 0, links: 0, pipesEscaped: 0, directivesEscaped: 0 };

  error(message) {
    this.errors.push(message);
  }

  warn(message) {
    this.warnings.push(message);
  }
}

function frontMatter(fields) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    lines.push(`${key}: ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`);
  }
  lines.push('---');
  return lines.join('\n');
}

function banner(source) {
  return [
    '<!--',
    `  ${GENERATED_MARKER}.`,
    `  Generated from plan.md (${source}) by ${GENERATOR_PATH}.`,
    '  Until spec 1.0-beta (G1.5) plan.md is the source of truth: edit plan.md, then run',
    `  "node ${GENERATOR_PATH}" from the repository root and commit both.`,
    '  At 1.0-beta the generator is retired, spec/ becomes the source and every normative',
    '  change goes through an RFC (rfcs/README.md).',
    '-->',
  ].join('\n');
}

function locateStructure(lines, info, report) {
  const headings = [];
  info.forEach((x, index) => {
    if (x.heading) headings.push({ index, ...x.heading });
  });
  const h1 = headings.filter((h) => h.level === 1);

  const nextHeadingAtOrAbove = (afterIndex, level, limit = lines.length) => {
    const next = headings.find((h) => h.index > afterIndex && h.level <= level);
    return next ? Math.min(next.index, limit) : limit;
  };

  const parts = new Map();
  for (const h of h1) {
    const m = PART_HEADING_RE.exec(h.text);
    if (m && !parts.has(m[1])) parts.set(m[1], { heading: h, start: h.index, end: nextHeadingAtOrAbove(h.index, 1) });
  }
  for (const roman of ['I', 'II', 'III']) {
    if (!parts.has(roman)) report.error(`plan.md has no "# Part ${roman} …" heading`);
  }
  if (report.errors.length > 0) return null;

  const part3 = parts.get('III');
  const sections = [];
  const seen = new Map();
  for (const h of headings) {
    if (h.index <= part3.start || h.index >= part3.end || h.level !== 2) continue;
    const m = SECTION_HEADING_RE.exec(h.text);
    if (!m) {
      if (!APPENDIX_HEADING_RE.test(h.text)) {
        report.warn(`plan.md:${h.index + 1}: "## ${h.text}" in Part III is neither "S<n>. …" nor an appendix; its text is not published`);
      }
      continue;
    }
    const n = Number(m[1]);
    if (seen.has(n)) {
      report.error(`plan.md:${h.index + 1}: duplicate section S${n} (first at line ${seen.get(n) + 1})`);
      continue;
    }
    seen.set(n, h.index);
    sections.push({ n, heading: h, title: m[2].trim(), end: nextHeadingAtOrAbove(h.index, 2, part3.end) });
  }
  if (sections.length === 0) report.error('Part III of plan.md has no "## S<n>. <title>" headings');
  sections.sort((a, b) => a.n - b.n);
  sections.forEach((s, i) => {
    if (s.n !== i + 1) report.warn(`section numbers are not contiguous: expected S${i + 1}, found S${s.n}`);
  });

  const appendices = [];
  const appendixLetters = new Set();
  for (const h of headings) {
    if (h.level > 2) continue;
    const m = APPENDIX_HEADING_RE.exec(h.text);
    if (!m) continue;
    const letter = m[1];
    if (EXCLUDED_APPENDICES.has(letter)) continue;
    if (appendixLetters.has(letter)) {
      report.error(`plan.md:${h.index + 1}: duplicate Appendix ${letter}`);
      continue;
    }
    appendixLetters.add(letter);
    appendices.push({ letter, heading: h, title: m[2].trim(), end: nextHeadingAtOrAbove(h.index, h.level) });
  }
  appendices.sort((a, b) => a.letter.localeCompare(b.letter));

  const firstSection = sections[0]?.heading.index ?? part3.end;
  return {
    title: h1[0]?.text ?? 'OpenPlayer',
    part1: parts.get('I'),
    part2: parts.get('II'),
    part3,
    intro: { start: part3.start + 1, end: firstSection },
    sections,
    appendices,
  };
}

function readHeader(lines, report) {
  const statusLine = lines.find((l) => /^>\s*\*\*Document status:\*\*/.test(l));
  const nameLine = lines.find((l) => /^>\s*\*\*Working name:\*\*/.test(l));
  const keywordsIndex = lines.findIndex((l) => /^\*\*Keywords\.\*\*/.test(l));
  if (!statusLine) report.error('plan.md has no "> **Document status:** …" header line');
  const parts = (statusLine ?? '')
    .replace(/^>\s*\*\*Document status:\*\*\s*/, '')
    .split(/\s+·\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  // "Draft 1.1 · 2026-12-20 — Draft 1.0 (approved …) plus … · Proposed licence …: CC-BY-4.0 · Code licence: Apache-2.0"
  const dateIndex = parts.findIndex((p, i) => i > 0 && /^\d{4}-\d{2}-\d{2}\b/.test(p));
  const licenceParts = parts.filter((p, i) => i > 0 && i !== dateIndex && /licen[cs]e/i.test(p));
  const otherParts = parts.filter((p, i) => i > 0 && i !== dateIndex && !/licen[cs]e/i.test(p));
  const keywords = [];
  if (keywordsIndex >= 0) {
    for (let i = keywordsIndex; i < lines.length && lines[i].trim() !== ''; i += 1) keywords.push({ text: lines[i], src: i + 1 });
  } else {
    report.warn('plan.md has no "**Keywords.**" paragraph; spec/index.md omits it');
  }
  return {
    status: parts[0] ?? 'unknown',
    date: dateIndex >= 0 ? parts[dateIndex] : null,
    notes: otherParts.join(' · '),
    licence: licenceParts.join(' · '),
    workingName: nameLine ? { text: nameLine.replace(/^>\s*/, ''), src: lines.indexOf(nameLine) + 1 } : null,
    keywords,
  };
}

/** A document under construction: Markdown lines plus their plan.md line numbers (or null). */
function makeDoc(fields, lines, src) {
  return { ...fields, lines, src, headings: [] };
}

function computeHeadings(doc) {
  const info = scanLines(doc.lines);
  const slugger = new Slugger();
  doc.headings = [];
  info.forEach((x, i) => {
    if (!x.heading) return;
    const text = inlineToText(x.heading.text);
    doc.headings.push({ line: i, level: x.heading.level, markdown: x.heading.text, text, slug: slugger.slug(text) });
  });
}

function registerTargets(docs, report) {
  const registry = new Map();
  const register = (key, target, where) => {
    if (registry.has(key)) {
      report.warn(`${where}: duplicate heading ID ${key.replace(/^P:/, '')}; links go to the first one`);
      return;
    }
    registry.set(key, target);
  };
  for (const doc of docs) {
    for (const h of doc.headings) {
      const where = `${doc.file}: "${h.text}"`;
      if (doc.kind === 'section') {
        const m = /^(S\d+(?:\.\d+)*)\.?(?:\s|$)/.exec(h.text);
        if (m) register(m[1], { file: doc.file, anchor: h.level === 1 ? null : h.slug }, where);
      } else if (doc.kind === 'appendix') {
        const m = /^([A-Z]\.\d+(?:\.\d+)*)\.?(?:\s|$)/.exec(h.text);
        if (m) register(m[1], { file: doc.file, anchor: h.slug }, where);
      } else if (doc.kind === 'context') {
        const m = /^(\d+(?:\.\d+)*)\.?(?:\s|$)/.exec(h.text);
        if (m) register(`P:${m[1]}`, { file: doc.file, anchor: h.slug }, where);
      }
    }
  }
  return registry;
}

function hrefFor(target, fromFile) {
  if (target.file === fromFile) return target.anchor ? `#${target.anchor}` : target.file;
  return target.anchor ? `${target.file}#${target.anchor}` : target.file;
}

const REFERENCE_RE =
  /§(S\d+(?:\.\d+)*)(?:(\s*[–—-]\s*)(S\d+(?:\.\d+)*))?|§([A-Z]\.\d+(?:\.\d+)*)|§([1-9](?:\.\d+)?)(?![\d(]|\.\d)/g;

/** Links § references in a text segment (never inside existing links or autolinks). */
function linkReferences(text, ctx) {
  return text
    .split(/(!?\[[^\]]*\]\([^)]*\)|<[^<>\s]+>)/)
    .map((piece, i) => {
      if (i % 2 === 1) return piece;
      return piece.replace(REFERENCE_RE, (whole, sectionId, rangeSep, rangeEnd, appendixId, bareId) => {
        if (sectionId) {
          const first = ctx.link(sectionId, `§${sectionId}`);
          if (!rangeEnd) return first;
          return first + rangeSep + ctx.link(rangeEnd, rangeEnd);
        }
        if (appendixId) return ctx.link(appendixId, whole);
        return ctx.link(`P:${bareId}`, whole, { optional: true });
      });
    })
    .join('');
}

function transformDoc(doc, registry, report) {
  const info = scanLines(doc.lines);
  const tables = findTables(doc.lines, info);
  const where = (i) => (doc.src[i] ? `plan.md:${doc.src[i]}` : `spec/${doc.file}`);
  const out = doc.lines.map((line, i) => {
    if (info[i].fence || info[i].heading || tables[i] === 'delimiter') return line;
    // The fixed text of index.md cites a few sections; if a plan lacks one, it stays plain text.
    const boilerplate = doc.kind === 'index' && !doc.src[i];
    const ctx = {
      link: (key, label, { optional = false } = {}) => {
        const target = registry.get(key);
        if (!target) {
          const shown = key.replace(/^P:/, '§');
          if (boilerplate) {
            report.warn(`${where(i)}: the overview cites ${label}, which the plan does not define; left as plain text`);
          } else if (optional) {
            report.warn(`${where(i)}: ${label} does not name a Part I–II section; left as plain text (legal citation?)`);
          } else {
            report.error(`${where(i)}: unresolved reference ${label} (no heading "${shown} …" in the specification)`);
          }
          return label;
        }
        report.stats.links += 1;
        return `[${label}](${hrefFor(target, doc.file)})`;
      },
    };
    const inTable = tables[i] === 'header' || tables[i] === 'row';
    const segments = splitCodeSpans(line).map((s) => {
      if (s.code) {
        if (!inTable) return s;
        const escaped = escapePipes(s.content);
        report.stats.pipesEscaped += escaped.count;
        return { ...s, content: escaped.text };
      }
      let text = linkReferences(s.text, ctx);
      text = text.replace(/(?<!\\):(?=[A-Za-z][\w-]*[[{])/g, () => {
        report.stats.directivesEscaped += 1;
        return '\\:';
      });
      const tag = /<\/?([A-Za-z][\w-]*)(?=[\s/>])/.exec(text);
      if (tag && !ALLOWED_INLINE_TAGS.has(tag[1].toLowerCase())) {
        report.warn(`${where(i)}: "<${tag[1]}" outside code is parsed as HTML; wrap it in backticks`);
      }
      return { ...s, text };
    });
    if (segments.some((s) => !s.code && /(^|[^\\])`/.test(s.text))) {
      report.warn(`${where(i)}: unmatched backtick; inline code may render incorrectly`);
    }
    return joinSegments(segments);
  });

  // GFM table sanity: every row should have as many cells as the header.
  let headerCells = 0;
  let headerLine = 0;
  out.forEach((line, i) => {
    if (tables[i] === 'header') {
      headerCells = countCells(line);
      headerLine = i;
      const delimiterCells = countCells(out[i + 1]);
      if (delimiterCells !== headerCells) {
        report.warn(`${where(i)}: table header has ${headerCells} cells but its delimiter row has ${delimiterCells}; GFM will not render it as a table`);
      }
    } else if (tables[i] === 'row') {
      const cells = countCells(line);
      if (cells !== headerCells) {
        report.warn(`${where(i)}: table row has ${cells} cells, header (${where(headerLine)}) has ${headerCells}`);
      }
    }
  });
  return out;
}

function buildIndex(structure, header, docs, lines, report) {
  const L = [];
  const src = [];
  const push = (text = '', from = null) => {
    L.push(text);
    src.push(from);
  };
  const sectionDocs = docs.filter((d) => d.kind === 'section');
  const appendixDocs = docs.filter((d) => d.kind === 'appendix');
  const context = docs.find((d) => d.kind === 'context');

  push('# OpenPlayer Specification');
  push();
  push(
    `This is the normative OpenPlayer specification: Part III ("Shared Specification") of the plan "${structure.title}" (\`plan.md\`), ` +
      'published as one page per section. Every OpenPlayer package MUST implement it. The platform tracks (Part V of the plan) describe ' +
      '*how* each platform realises it; this specification says *what* every package does.',
  );
  push();
  push('| Item | Value |');
  push('|---|---|');
  const cell = (text) => escapePipes(text).text;
  push(`| Document status | ${cell(header.status)} |`);
  if (header.date) push(`| Date | ${cell(header.date)} |`);
  if (header.notes) push(`| Notes | ${cell(header.notes)} |`);
  if (header.licence) push(`| Licence | ${cell(header.licence)} |`);
  push('| Specification version | Pre-release draft. Spec 1.0-beta is frozen at G1.5 and tagged `spec-1.0-beta` at the end of G1; `specVersion` is MAJOR.MINOR (§S20). |');
  push('| Source of truth | `plan.md`, Part III, until spec 1.0-beta; see [How this specification changes](#how-this-specification-changes). |');
  push();
  if (header.workingName) {
    push(`> ${header.workingName.text}`, header.workingName.src);
    push();
  }

  push('## Scope');
  push();
  push('From the introduction to Part III of the plan:');
  push();
  const intro = trimmedSlice(lines, structure.intro.start, structure.intro.end);
  intro.lines.forEach((l, i) => push(l.trim() === '' ? '>' : `> ${l}`, intro.src[i]));
  push();

  push('## How to read this specification');
  push();
  push(
    `- **One page per section.** S1–S${sectionDocs.at(-1)?.n ?? 20} are the sections of Part III; appendices follow. ` +
      '`§S7.5` means subsection S7.5 of section S7; every `§S…` reference is a link.',
  );
  push(
    '- **Normative text.** Part III is normative as a whole: every package MUST implement it. Some subsection titles repeat ' +
      'the label "(normative)". `jsonc` blocks are documentation (JSON with comments); the files themselves are strict JSON (§S4.1).',
  );
  push(
    '- **Machine-readable versions.** JSON Schemas, the error catalogue and design tokens live in `schemas/`; TypeScript, Kotlin, ' +
      'Swift and C++ types are generated from them, so field names are identical everywhere.',
  );
  push(
    '- **Interfaces.** APIs are written once in a language-neutral IDL using TypeScript notation (§S2.1). §S2.3 maps async ' +
      'calls, events, errors, complex types and threading to Kotlin, Swift, the C ABI, BrightScript and ArkTS.',
  );
  push('- **Conventions.** Time bases, units, naming, colours, lengths, IDs, randomness and platform keys follow §S1.');
  push(
    '- **Conformance.** Conformance vectors in `conformance/` list the sections they test (for example `"spec": ["S7.8", "S7.13"]`) ' +
      'and the spec version that introduced them (§S19.1, §S20).',
  );
  push(
    '- **References outside this specification.** Phase IDs (G0.7, G1.5, BE-4, WEB-8, TIZEN-2, …), research items ' +
      '(R1 #4, Appendix R5) and Parts IV–VII refer to sections of `plan.md` that are not reproduced here. References to ' +
      `Parts I–II (§2, §6.3, …) link to [${context ? inlineToText(context.h1) : 'Plan context'}](plan-context.md). ` +
      'Legal citations such as 47 CFR §79.103 keep their own numbering.',
  );
  push();

  push('## Keywords');
  push();
  push(
    'The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY" and ' +
      '"OPTIONAL" in this specification are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).',
  );
  if (header.keywords.length > 0) {
    push();
    push('From the plan:');
    push();
    header.keywords.forEach((k) => push(`> ${k.text}`, k.src));
  }
  push();

  push('## ECM-class and EMM-class');
  push();
  push('Two terms come from conditional-access systems (CAS), where ECMs travel with a service and EMMs are addressed to receivers. §S7.2 defines them for OpenPlayer:');
  push();
  push(
    '- **ECM-class** (`scope: "content"`): an overlay command carried in-band in the stream (DASH event, HLS `EXT-X-DATERANGE`, ' +
      'ID3, MPEG-TS private section) or scheduled against a channel; every viewer of that content sees it at that media time.',
  );
  push(
    '- **EMM-class** (`scope: "global"`): an overlay or other command delivered out-of-band over the command channel (§S12) to ' +
      'devices, users, subscribers, households, groups, regions or everyone, regardless of the content being played.',
  );
  push();

  push('## Contents');
  push();
  for (const doc of sectionDocs) {
    push(`- [${doc.h1}](${doc.file})`);
    for (const h of doc.headings.filter((x) => x.level === 2)) push(`  - [${h.markdown}](${doc.file}#${h.slug})`);
  }
  if (appendixDocs.length > 0 || context) {
    push();
    push('Appendices and context:');
    push();
    for (const doc of appendixDocs) push(`- [${doc.h1}](${doc.file})`);
    if (context) push(`- [${context.h1}](${context.file}): Parts I–II of the plan (context, goals, decisions, architecture)`);
  }
  push();

  push('## How this specification changes');
  push();
  push(
    `- Until spec 1.0-beta (G1.5) these pages are generated from Part III of \`plan.md\` by \`node ${GENERATOR_PATH}\`. ` +
      'To change the specification, edit `plan.md` and re-run the generator; a change lands together with the conformance ' +
      'vectors that check it.',
  );
  push(
    '- From spec 1.0-beta on, `spec/` is the source and every normative change goes through an RFC: see the ' +
      '[RFC process](../rfcs/README.md). Architecture decisions are recorded as [ADRs](../docs/adr/README.md).',
  );
  push('- Versioning, deprecation and support rules are in §S20.');

  report.stats.sections = sectionDocs.length;
  return makeDoc(
    {
      kind: 'index',
      file: 'index.md',
      h1: 'OpenPlayer Specification',
      frontMatter: { id: 'index', title: 'OpenPlayer Specification', sidebar_label: 'Overview', sidebar_position: 0, slug: '/' },
      source: 'header, "Keywords" paragraph and the introduction to Part III',
    },
    L,
    src,
  );
}

/**
 * Generates the spec/ files from the text of plan.md.
 * @param {string} planText
 * @returns {{files: Map<string, string>, errors: string[], warnings: string[], stats: object}}
 */
export function generateSpec(planText) {
  const report = new Report();
  const lines = planText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const info = scanLines(lines);
  const structure = locateStructure(lines, info, report);
  const header = readHeader(lines, report);
  if (!structure || report.errors.length > 0) {
    return { files: new Map(), errors: report.errors, warnings: report.warnings, stats: report.stats };
  }

  const docs = [];
  for (const section of structure.sections) {
    const body = trimmedSlice(lines, section.heading.index + 1, section.end);
    const stem = `S${String(section.n).padStart(2, '0')}-${sectionFileSlug(section.title)}`;
    const delta = 1 - section.heading.level;
    docs.push(
      makeDoc(
        {
          kind: 'section',
          n: section.n,
          file: `${stem}.md`,
          h1: section.heading.text,
          frontMatter: {
            id: stem,
            title: inlineToText(section.heading.text),
            sidebar_label: inlineToText(section.heading.text),
            sidebar_position: section.n,
            slug: `/${stem.toLowerCase()}`,
          },
          source: `Part III, "${inlineToText(section.heading.text)}"`,
        },
        [`# ${section.heading.text}`, '', ...shiftHeadings(body.lines, delta)],
        [section.heading.index + 1, null, ...body.src],
      ),
    );
  }

  for (const appendix of structure.appendices) {
    const body = trimmedSlice(lines, appendix.heading.index + 1, appendix.end);
    // "Appendix C — G0 clarifications (2026-12-20)" → appendix-c-g0-clarifications.md
    const titleSlug = appendix.title ? sectionFileSlug(appendix.title) : '';
    const stem = `appendix-${appendix.letter.toLowerCase()}${titleSlug && titleSlug !== 'section' ? `-${titleSlug}` : ''}`;
    docs.push(
      makeDoc(
        {
          kind: 'appendix',
          letter: appendix.letter,
          file: `${stem}.md`,
          h1: appendix.heading.text,
          frontMatter: {
            id: stem,
            title: inlineToText(appendix.heading.text),
            sidebar_label: inlineToText(appendix.heading.text),
            sidebar_position: POSITION_APPENDIX_BASE + (appendix.letter.charCodeAt(0) - 64),
            slug: `/${stem}`,
          },
          source: `"${inlineToText(appendix.heading.text)}"`,
        },
        [`# ${appendix.heading.text}`, '', ...shiftHeadings(body.lines, 1 - appendix.heading.level)],
        [appendix.heading.index + 1, null, ...body.src],
      ),
    );
    report.stats.appendices += 1;
  }

  const contextBody = trimmedSlice(lines, structure.part1.start, structure.part3.start);
  const contextTitle = 'Plan context: Parts I–II (informative)';
  docs.push(
    makeDoc(
      {
        kind: 'context',
        file: 'plan-context.md',
        h1: contextTitle,
        frontMatter: {
          id: 'plan-context',
          title: contextTitle,
          sidebar_label: 'Plan context (Parts I–II)',
          sidebar_position: POSITION_PLAN_CONTEXT,
          slug: '/plan-context',
          toc_max_heading_level: 4,
        },
        source: 'Parts I and II',
      },
      [
        `# ${contextTitle}`,
        '',
        'This page reproduces Parts I and II of `plan.md`: context, goals, the decisions summarised as ADRs, principles and the ' +
          'architecture. It is informative, not part of the normative specification, and it is the target of references to ' +
          'Parts I–II such as §2 or §6.3. The phases (Part IV), platform tracks (Part V), delivery (Part VI) and research ' +
          'appendix (Part VII) are in `plan.md` only.',
        '',
        ...shiftHeadings(contextBody.lines, 1),
      ],
      [null, null, null, null, ...contextBody.src],
    ),
  );

  docs.forEach(computeHeadings);
  report.stats.subsections = docs
    .filter((d) => d.kind === 'section')
    .reduce((n, d) => n + d.headings.filter((h) => h.level === 2).length, 0);
  const registry = registerTargets(docs, report);

  const index = buildIndex(structure, header, docs, lines, report);
  computeHeadings(index);
  const all = [index, ...docs];

  const files = new Map();
  for (const doc of all) {
    const body = transformDoc(doc, registry, report);
    files.set(doc.file, `${frontMatter(doc.frontMatter)}\n\n${banner(doc.source)}\n\n${body.join('\n')}\n`);
  }
  return { files, errors: report.errors, warnings: report.warnings, stats: report.stats };
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

const HELP = `Usage: node ${GENERATOR_PATH} [--plan <file>] [--out <dir>] [--check] [--allow-unresolved] [--quiet]

Generates spec/ from Part III of plan.md (see the header of this file for details).

  --plan <file>         plan to read (default: <repo>/plan.md)
  --out <dir>           output directory (default: <repo>/spec)
  --check               write nothing; exit 1 when the output directory is out of date
  --allow-unresolved    report unresolved § references as warnings instead of errors
  --quiet               print errors and warnings only
  -h, --help            show this help
`;

/**
 * True only for files this script wrote: the banner comment ("<!--" followed by the marker line)
 * must appear near the top. Mentioning the marker in prose does not count, and README.md files
 * are never considered generated.
 */
export function isGeneratedContent(fileName, content) {
  if (/^readme\.md$/i.test(fileName)) return false;
  const head = content.replace(/\r\n?/g, '\n').split('\n', 40);
  return head.some((line, i) => line === '<!--' && head[i + 1] === `  ${GENERATED_MARKER}.`);
}

function isGenerated(path, fileName) {
  try {
    return isGeneratedContent(fileName, readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
}

export function main(argv = process.argv.slice(2)) {
  let options;
  try {
    ({ values: options } = parseArgs({
      args: argv,
      options: {
        plan: { type: 'string' },
        out: { type: 'string' },
        check: { type: 'boolean', default: false },
        'allow-unresolved': { type: 'boolean', default: false },
        quiet: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${HELP}`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }

  const planPath = resolve(options.plan ?? join(REPO_ROOT, 'plan.md'));
  const outDir = resolve(options.out ?? join(REPO_ROOT, 'spec'));
  const shown = (p) => relative(process.cwd(), p) || '.';
  if (!existsSync(planPath)) {
    process.stderr.write(`error: ${shown(planPath)} does not exist\n`);
    return 2;
  }

  const result = generateSpec(readFileSync(planPath, 'utf8'));
  let { errors } = result;
  const warnings = [...result.warnings];
  if (options['allow-unresolved']) {
    warnings.push(...errors.filter((e) => e.includes('unresolved reference')));
    errors = errors.filter((e) => !e.includes('unresolved reference'));
  }
  for (const w of warnings) process.stderr.write(`warning: ${w}\n`);
  for (const e of errors) process.stderr.write(`error: ${e}\n`);
  if (errors.length > 0) {
    process.stderr.write(`spec-tools: ${errors.length} error(s); ${shown(outDir)} was not updated.\n`);
    return 1;
  }

  const existing = existsSync(outDir) ? readdirSync(outDir).filter((f) => f.endsWith('.md')) : [];
  const stale = existing.filter((f) => !result.files.has(f) && isGenerated(join(outDir, f), f));
  const changed = [];
  for (const [file, content] of result.files) {
    const path = join(outDir, file);
    const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
    if (current !== content) changed.push(file);
  }

  const s = result.stats;
  const summary =
    `${s.sections} sections, ${s.subsections} subsections, ${s.appendices} appendices; ` +
    `${s.links} § links, ${s.pipesEscaped} table pipes escaped, ${warnings.length} warning(s)`;

  if (options.check) {
    if (changed.length === 0 && stale.length === 0) {
      if (!options.quiet) process.stdout.write(`spec-tools: ${shown(outDir)} is up to date (${summary}).\n`);
      return 0;
    }
    for (const f of changed) process.stderr.write(`out of date: ${shown(join(outDir, f))}\n`);
    for (const f of stale) process.stderr.write(`stale (would be deleted): ${shown(join(outDir, f))}\n`);
    process.stderr.write(`spec-tools: ${shown(outDir)} is out of date; run "node ${GENERATOR_PATH}" and commit the result.\n`);
    return 1;
  }

  mkdirSync(outDir, { recursive: true });
  for (const file of changed) writeFileSync(join(outDir, file), result.files.get(file), 'utf8');
  for (const file of stale) unlinkSync(join(outDir, file));
  if (!options.quiet) {
    process.stdout.write(
      `spec-tools: ${shown(outDir)}: ${result.files.size} files generated, ${changed.length} written, ${stale.length} stale removed (${summary}).\n`,
    );
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
