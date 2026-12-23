import type {ReactNode} from 'react';
import Link from '@docusaurus/Link';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import Layout from '@theme/Layout';

interface SectionLink {
  title: string;
  to: string;
  description: string;
}

const SECTIONS: SectionLink[] = [
  {
    title: 'Specification',
    to: '/spec/',
    description:
      'The normative specification every package implements: API, state machine, configuration, DRM, overlays, analytics, errors, UI, accessibility, security, privacy, compliance profiles and the conformance suite.',
  },
  {
    title: 'Architecture decisions',
    to: '/adr/',
    description: 'ADR 001–011: the decisions the project is built on, with the options considered and how compliance is checked.',
  },
  {
    title: 'RFCs',
    to: '/rfcs/',
    description: 'How the specification changes: when an RFC is required, its lifecycle, numbering and the template.',
  },
  {
    title: 'Docs',
    to: '/docs/intro',
    description: 'Getting started: what the project is, its current state and how this site is built.',
  },
];

export default function Home(): ReactNode {
  const {siteConfig} = useDocusaurusContext();
  return (
    <Layout title={siteConfig.title} description={siteConfig.tagline}>
      <header className="op-hero">
        <div className="container">
          <h1>{siteConfig.title}</h1>
          <p className="hero__subtitle">{siteConfig.tagline}</p>
          <p className="op-hero__status">
            The project is in phase G0 (foundation): the specification is a draft and no player package is released yet.
          </p>
        </div>
      </header>
      <main className="container op-sections">
        <div className="row">
          {SECTIONS.map((section) => (
            <div key={section.to} className="col col--3 margin-bottom--lg">
              <Link to={section.to} className="card padding--lg op-card">
                <h2>{section.title}</h2>
                <p>{section.description}</p>
              </Link>
            </div>
          ))}
        </div>
      </main>
    </Layout>
  );
}
