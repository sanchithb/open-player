// SPDX-License-Identifier: LicenseRef-MITNC-1.0
// Unit tests for extract-spec.mjs. Run: node --test tools/spec-tools/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  countCells,
  escapePipes,
  generateSpec,
  githubSlug,
  isGeneratedContent,
  sectionFileSlug,
  Slugger,
  splitCodeSpans,
  inlineToText,
} from './extract-spec.mjs';

test('githubSlug matches github-slugger for specification headings', () => {
  assert.equal(githubSlug('S7.5 Delivery channels'), 's75-delivery-channels');
  assert.equal(
    githubSlug('S7.2 ECM-class and EMM-class — how CAS semantics map to OpenPlayer'),
    's72-ecm-class-and-emm-class--how-cas-semantics-map-to-openplayer',
  );
  assert.equal(
    githubSlug('S16.6 Screen-capture protection (security.screenCapture: block | detect | allow)'),
    's166-screen-capture-protection-securityscreencapture-block--detect--allow',
  );
  assert.equal(githubSlug('S4.2 Precedence (lowest → highest)'), 's42-precedence-lowest--highest');
  assert.equal(githubSlug('S15.2 Caption display settings (FCC §79.103(c) mapping)'), 's152-caption-display-settings-fcc-79103c-mapping');
  assert.equal(githubSlug('snake_case stays'), 'snake_case-stays');
});

test('Slugger de-duplicates like github-slugger', () => {
  const s = new Slugger();
  assert.equal(s.slug('Notes'), 'notes');
  assert.equal(s.slug('Notes'), 'notes-1');
  assert.equal(s.slug('Notes'), 'notes-2');
  assert.equal(s.slug('notes-1'), 'notes-1-1');
});

test('inlineToText keeps code content and drops Markdown syntax', () => {
  assert.equal(inlineToText('S2.2 Events (`PlayerEvents`)'), 'S2.2 Events (PlayerEvents)');
  assert.equal(inlineToText('A **bold** and *em* [link](x.md) \\| pipe'), 'A bold and em link | pipe');
});

test('sectionFileSlug cuts the title at the first ":", ",", ";", "(" or dash', () => {
  assert.equal(sectionFileSlug('Overlays: OSD, ECM/EMM fingerprinting, sprites'), 'overlays');
  assert.equal(sectionFileSlug('Versioning, deprecation and support'), 'versioning');
  assert.equal(sectionFileSlug('Command channel (EMM-class delivery)'), 'command-channel');
  assert.equal(sectionFileSlug('G0 clarifications (2026-12-20)'), 'g0-clarifications');
  assert.equal(sectionFileSlug('UI and theming'), 'ui-and-theming');
});

test('splitCodeSpans finds code spans and leaves unmatched backticks as text', () => {
  assert.deepEqual(splitCodeSpans('a `b|c` d'), [
    { code: false, text: 'a ' },
    { code: true, ticks: '`', content: 'b|c' },
    { code: false, text: ' d' },
  ]);
  assert.deepEqual(splitCodeSpans('``x ` y`` z'), [
    { code: true, ticks: '``', content: 'x ` y' },
    { code: false, text: ' z' },
  ]);
  assert.deepEqual(splitCodeSpans('lonely ` tick'), [{ code: false, text: 'lonely ` tick' }]);
});

test('escapePipes escapes only unescaped pipes', () => {
  assert.deepEqual(escapePipes('a|b'), { text: 'a\\|b', count: 1 });
  assert.deepEqual(escapePipes('a\\|b'), { text: 'a\\|b', count: 0 });
  assert.deepEqual(escapePipes('||'), { text: '\\|\\|', count: 2 });
});

test('countCells counts cells the way GFM splits rows', () => {
  assert.equal(countCells('| a | b |'), 2);
  assert.equal(countCells('| `x \\| y` | b |'), 2);
  assert.equal(countCells('| `x | y` | b |'), 3);
  assert.equal(countCells('a | b'), 2);
});

test('isGeneratedContent recognises the banner only', () => {
  const banner = '---\nid: "x"\n---\n\n<!--\n  GENERATED FILE: DO NOT EDIT BY HAND.\n  …\n-->\n';
  assert.equal(isGeneratedContent('S01-x.md', banner), true);
  assert.equal(isGeneratedContent('README.md', banner), false);
  assert.equal(isGeneratedContent('notes.md', 'Files carry a `GENERATED FILE: DO NOT EDIT BY HAND` banner.'), false);
});

const PLAN = `# Test Plan

> **Working name:** "Test".
> **Document status:** Draft 1.1 · 2026-12-20 — notes · Proposed licence for this document: CC-BY-4.0

**Keywords.** MUST / SHOULD / MAY follow RFC 2119. Terms are defined in §S2.1.

# Part I — Context

## 1. Context

Context text, see §S1.

## 2. Goals

Goals.

# Part II — Architecture

## 6. Packages

### 6.3 Engine strategy

Engines.

---

# Part III — Shared Specification (normative)

Every package MUST implement Part III.

## S1. Conventions

| Item | Rule |
|---|---|
| Event types | \`manifest|init|segment\` and \`a \\| b\` |

See §S2.1, §S1–S2, §S2.1–§S2.2, (§2), §6.3 and 47 CFR §79.103(c); §742.15(b) stays.

\`\`\`ts
// §S2.1 inside code is not linked
### not a heading
\`\`\`

## S2. Public API: the surface

### S2.1 IDL (\`TypeScript\`)

Back to §S1.

### S2.2 Events

Text with a word:name[label] directive lookalike.

---

# Part IV — Phases

## G0 — Foundation

Not published.

# Appendix C — G0 clarifications (2026-12-20)

| ID | Sections |
|---|---|
| C1 | §S1 |

# Appendix T — Traceability

Not published.

# Appendix G — Glossary

| Term | Meaning |
|---|---|
| CAS | conditional access |
`;

test('generateSpec produces the expected files', () => {
  const { files, errors, warnings } = generateSpec(PLAN);
  assert.deepEqual(errors, []);
  // The test plan lacks sections that the overview's fixed text cites (§S20, §S7.2, …): warnings only.
  assert.ok(warnings.length > 0 && warnings.every((w) => w.startsWith('spec/index.md: the overview cites')), warnings.join('\n'));
  assert.deepEqual([...files.keys()].sort(), [
    'S01-conventions.md',
    'S02-public-api.md',
    'appendix-c-g0-clarifications.md',
    'appendix-g-glossary.md',
    'index.md',
    'plan-context.md',
  ]);
});

test('sections: front matter, banner, heading levels, links, escaped pipes', () => {
  const { files } = generateSpec(PLAN);
  const s1 = files.get('S01-conventions.md');
  assert.match(s1, /^---\nid: "S01-conventions"\ntitle: "S1\. Conventions"\n/);
  assert.match(s1, /sidebar_position: 1\nslug: "\/s01-conventions"\n---\n\n<!--\n {2}GENERATED FILE: DO NOT EDIT BY HAND\./);
  assert.match(s1, /\n# S1\. Conventions\n/);
  assert.ok(s1.includes('`manifest\\|init\\|segment` and `a \\| b`'), 'pipes inside code in table rows are escaped once');
  assert.ok(s1.includes('[§S2.1](S02-public-api.md#s21-idl-typescript)'));
  assert.ok(s1.includes('[§S1](S01-conventions.md)–[S2](S02-public-api.md)'), 'ranges link both ends');
  assert.ok(s1.includes('[§S2.1](S02-public-api.md#s21-idl-typescript)–[§S2.2](S02-public-api.md#s22-events)'));
  assert.ok(s1.includes('([§2](plan-context.md#2-goals))'));
  assert.ok(s1.includes('[§6.3](plan-context.md#63-engine-strategy)'));
  assert.ok(s1.includes('47 CFR §79.103(c); §742.15(b) stays'), 'legal citations stay plain text');
  assert.ok(s1.includes('// §S2.1 inside code is not linked\n### not a heading'), 'code blocks are untouched');

  const s2 = files.get('S02-public-api.md');
  assert.match(s2, /\n# S2\. Public API: the surface\n/);
  assert.match(s2, /\n## S2\.1 IDL \(`TypeScript`\)\n/);
  assert.ok(s2.includes('Back to [§S1](S01-conventions.md).'));
  assert.ok(s2.includes('word\\:name[label]'), 'directive lookalikes are escaped');
});

test('appendices, plan context and index', () => {
  const { files } = generateSpec(PLAN);
  const c = files.get('appendix-c-g0-clarifications.md');
  assert.match(c, /\n# Appendix C — G0 clarifications \(2026-12-20\)\n/);
  assert.ok(c.includes('| C1 | [§S1](S01-conventions.md) |'));
  assert.match(files.get('appendix-g-glossary.md'), /sidebar_position: 107/);

  const ctx = files.get('plan-context.md');
  assert.match(ctx, /\n## Part I — Context\n/);
  assert.match(ctx, /\n### 1\. Context\n/);
  assert.match(ctx, /\n#### 6\.3 Engine strategy\n/);
  assert.ok(ctx.includes('see [§S1](S01-conventions.md)'));
  assert.ok(!ctx.includes('Part III'), 'plan context stops before Part III');

  const index = files.get('index.md');
  assert.match(index, /slug: "\/"/);
  assert.ok(index.includes('| Document status | Draft 1.1 |'));
  assert.ok(index.includes('| Date | 2026-12-20 — notes |'));
  assert.ok(index.includes('| Licence | Proposed licence for this document: CC-BY-4.0 |'));
  assert.ok(index.includes('  - [S2.1 IDL (`TypeScript`)](S02-public-api.md#s21-idl-typescript)'));
  assert.ok(index.includes('- [Appendix C — G0 clarifications (2026-12-20)](appendix-c-g0-clarifications.md)'));
  assert.ok(!index.includes('Traceability'), 'Appendix T is not published');
});

test('output is deterministic', () => {
  const a = generateSpec(PLAN).files;
  const b = generateSpec(PLAN).files;
  assert.deepEqual([...a.entries()], [...b.entries()]);
});

test('unresolved references and broken structure are errors', () => {
  const broken = PLAN.replace('Back to §S1.', 'Back to §S9.4.');
  assert.match(generateSpec(broken).errors.join('\n'), /unresolved reference §S9\.4/);
  const noPart3 = PLAN.replace('# Part III — Shared Specification (normative)', '# Something else');
  assert.match(generateSpec(noPart3).errors.join('\n'), /no "# Part III/);
});

test('mismatched table rows produce a warning', () => {
  const bad = PLAN.replace('| CAS | conditional access |', '| CAS | conditional | access |');
  assert.match(generateSpec(bad).warnings.join('\n'), /table row has 3 cells, header .* has 2/);
});
