/**
 * Docusaurus configuration of the OpenPlayer site (G0.3).
 *
 * The site has four sections, each a separate instance of the docs plugin:
 *
 *   URL      Source folder (repository)   Content
 *   /spec    spec/                        the normative specification; generated from Part III of
 *                                         plan.md until spec 1.0-beta (G1.5)
 *   /adr     docs/adr/                    architecture decision records
 *   /rfcs    rfcs/                        requests for comments: changes to the specification
 *   /docs    docs/guides/                 guides
 *
 * Nothing else is published. In particular docs/project, docs/security, docs/legal and docs/lab are
 * repository documents read on GitHub; they are not part of the site.
 *
 * Markdown links between files work both on GitHub and on the site: a relative link to a Markdown
 * file of another section (for example ../../spec/S06-drm.md#s61-key-systems from an ADR) is
 * rewritten to that page's URL by resolveCrossSectionLink() below. Broken links, anchors and
 * Markdown links fail the build.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';
import type {Options as DocsOptions} from '@docusaurus/plugin-content-docs';
import {themes as prismThemes} from 'prism-react-renderer';

const SITE_DIR = __dirname;
const REPO_ROOT = path.resolve(SITE_DIR, '..');

// Placeholders until name clearance (G0.2) secures the name, the domain and the GitHub organisation.
const SITE_URL = 'https://openplayer.dev';
const REPOSITORY_URL = 'https://github.com/openplayer/open-player';

interface Section {
  /** Docs plugin instance ID. */
  id: string;
  /** Folder of the Markdown files (absolute). */
  dir: string;
  /** URL prefix of the section. */
  routeBasePath: string;
  label: string;
}

const SECTIONS: Section[] = [
  {id: 'spec', dir: path.join(REPO_ROOT, 'spec'), routeBasePath: 'spec', label: 'Spec'},
  {id: 'adr', dir: path.join(SITE_DIR, 'adr'), routeBasePath: 'adr', label: 'ADRs'},
  {id: 'rfcs', dir: path.join(REPO_ROOT, 'rfcs'), routeBasePath: 'rfcs', label: 'RFCs'},
  {id: 'guides', dir: path.join(SITE_DIR, 'guides'), routeBasePath: 'docs', label: 'Docs'},
];

/** Files of a section folder that are not pages (spec/README.md explains the folder on GitHub). */
const EXCLUDED: Record<string, string[]> = {
  spec: ['README.md'],
};

const DEFAULT_EXCLUDE = ['**/_*.{js,jsx,ts,tsx,md,mdx}', '**/_*/**', '**/*.test.{js,jsx,ts,tsx}', '**/__tests__/**'];

function isInside(file: string, dir: string): boolean {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Reads `id` and `slug` from a Markdown file's front matter (the only keys that change its URL). */
function readUrlFrontMatter(file: string): {id?: string; slug?: string} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, 'utf8'));
  const result: {id?: string; slug?: string} = {};
  for (const line of match ? match[1].split(/\r?\n/) : []) {
    const field = /^(id|slug):\s*(.+?)\s*$/.exec(line);
    if (field) result[field[1] as 'id' | 'slug'] = field[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return result;
}

/**
 * URL of a Markdown file of a section, following the docs plugin's rules for this site
 * (number prefixes are not parsed): front matter `slug` wins; README.md, index.md and a file
 * named like its folder are the folder's index page; otherwise the URL ends with the doc ID.
 */
function permalinkOf(section: Section, file: string): string {
  const rel = path.relative(section.dir, file).split(path.sep).join('/');
  const dir = path.posix.dirname(rel) === '.' ? '' : `${path.posix.dirname(rel)}/`;
  const stem = path.posix.basename(rel).replace(/\.mdx?$/, '');
  const {id, slug} = readUrlFrontMatter(file);
  const base = `/${section.routeBasePath}`;
  if (slug) return slug.startsWith('/') ? `${base}${slug === '/' ? '/' : slug}` : `${base}/${dir}${slug}`;
  const folder = path.posix.basename(path.posix.dirname(`/${rel}`));
  if (/^(index|readme)$/i.test(stem) || stem === folder) return `${base}/${dir}`;
  return `${base}/${dir}${id ?? stem}`;
}

/**
 * Called by Docusaurus for Markdown links it cannot resolve inside the current section: maps a
 * relative link to a Markdown file of another section to that page's URL, and throws for
 * anything else, so a broken link still fails the build.
 */
function resolveCrossSectionLink({url, sourceFilePath}: {url: string; sourceFilePath: string}): string {
  const [pathAndQuery, hash] = url.split('#', 2);
  const pathname = pathAndQuery.split('?', 1)[0];
  const source = path.resolve(process.cwd(), sourceFilePath);
  const target = path.resolve(path.dirname(source), decodeURIComponent(pathname));
  const section = SECTIONS.find((s) => isInside(target, s.dir));
  const excluded = section && (EXCLUDED[section.id] ?? []).includes(path.relative(section.dir, target));
  if (!section || excluded || !fs.existsSync(target)) {
    throw new Error(
      `Broken Markdown link "${url}" in ${sourceFilePath}: it must point to an existing page of the ` +
        `${SECTIONS.map((s) => `${path.relative(REPO_ROOT, s.dir).split(path.sep).join('/')}/`).join(', ')} folders.`,
    );
  }
  return permalinkOf(section, target) + (hash ? `#${hash}` : '');
}

const docsPlugins = SECTIONS.map((section): [string, DocsOptions] => [
  '@docusaurus/plugin-content-docs',
  {
    id: section.id,
    path: path.relative(SITE_DIR, section.dir),
    routeBasePath: section.routeBasePath,
    sidebarPath: './sidebars.ts',
    exclude: [...DEFAULT_EXCLUDE, ...(EXCLUDED[section.id] ?? [])],
    numberPrefixParser: false,
    breadcrumbs: true,
  } satisfies Partial<DocsOptions> as DocsOptions,
]);

const config: Config = {
  title: 'OpenPlayer',
  tagline: 'One specification, a native player package for every platform.',
  url: SITE_URL,
  baseUrl: '/',

  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  onDuplicateRoutes: 'throw',

  i18n: {defaultLocale: 'en', locales: ['en']},

  markdown: {
    // .md files are CommonMark (the specification contains many "{", "}" and "<" characters that
    // MDX would parse as JSX); only .mdx files are MDX.
    format: 'detect',
    mermaid: true,
    // ":name:" sequences in the specification (URNs such as urn:mpeg:dash:…) are not emoji.
    emoji: false,
    hooks: {
      onBrokenMarkdownLinks: resolveCrossSectionLink,
      onBrokenMarkdownImages: 'throw',
    },
  },

  themes: ['@docusaurus/theme-mermaid'],
  clientModules: ['./src/clientModules/prismJsonc.ts'],

  presets: [
    [
      'classic',
      {
        docs: false,
        blog: false,
        theme: {customCss: './src/css/custom.css'},
      } satisfies Preset.Options,
    ],
  ],

  plugins: docsPlugins,

  themeConfig: {
    colorMode: {respectPrefersColorScheme: true},
    docs: {sidebar: {hideable: true}},
    tableOfContents: {minHeadingLevel: 2, maxHeadingLevel: 3},
    navbar: {
      title: 'OpenPlayer',
      items: [
        ...SECTIONS.map((s) => ({type: 'docSidebar', sidebarId: 'main', docsPluginId: s.id, label: s.label, position: 'left' as const})),
        {href: REPOSITORY_URL, label: 'GitHub', position: 'right' as const},
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'Specification',
          items: [
            {label: 'Overview', to: '/spec/'},
            {label: 'Plan context', to: '/spec/plan-context'},
          ],
        },
        {
          title: 'Decisions and changes',
          items: [
            {label: 'Architecture decision records', to: '/adr/'},
            {label: 'RFC process', to: '/rfcs/'},
          ],
        },
        {
          title: 'Project',
          items: [
            {label: 'Getting started', to: '/docs/intro'},
            {label: 'Repository', href: REPOSITORY_URL},
          ],
        },
      ],
      copyright: 'Copyright (c) 2026 OpenPlayer contributors. Code, specification and documentation: MIT + NO CLAUDE License 1.0 (MITNC-1.0).',
    },
    mermaid: {theme: {light: 'neutral', dark: 'dark'}},
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      // TypeScript, JSON, C++, Kotlin, Swift and YAML are built in; jsonc is aliased in src/clientModules.
      additionalLanguages: ['bash'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
