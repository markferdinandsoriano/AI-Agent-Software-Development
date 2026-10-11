import type { ReactNode } from 'react';
import { AnchorLink } from './anchor';

/** Model-authored prose: text nodes that wrap anywhere, never HTML or Markdown (ux spec §0.1). */
export const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';
/** An element a hash or an in-page link moves focus to. */
export const ANCHOR_TARGET = 'scroll-mt-20 rounded-sm outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring';
export const MUTED_LABEL = 'text-xs font-medium text-muted-foreground';

export interface DocSectionSpec {
  /** Without the `section-` prefix, so it never collides with a stable id. */
  id: string;
  title: string;
  /** Shown as "Title (n)"; omitted for sections without items (Summary, Architecture). */
  count?: number;
  content: ReactNode;
}

const heading = (section: DocSectionSpec) => (section.count === undefined ? section.title : `${section.title} (${section.count})`);

export function TextList({ items }: { items: readonly string[] }) {
  return (
    <ul className="grid list-disc gap-1 pl-5 text-sm">
      {items.map((item, index) => (
        <li key={index} className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">
          {item}
        </li>
      ))}
    </ul>
  );
}

export function NoneListed() {
  return <p className="text-sm text-muted-foreground">None listed.</p>;
}

/** A list section: "None listed." when empty (2A rule), the heading keeps its "(0)". */
export function listSection(id: string, title: string, items: readonly string[]): DocSectionSpec {
  return { id, title, count: items.length, content: items.length === 0 ? <NoneListed /> : <TextList items={items} /> };
}

/** "Acceptance criteria" label and list, as on the project page. */
export function Criteria({ items }: { items: readonly string[] }) {
  return (
    <div className="grid gap-1">
      <p className={MUTED_LABEL}>Acceptance criteria</p>
      <TextList items={items} />
    </div>
  );
}

/** "On this page": in-page links to each h2 with counts; activating one moves focus to the heading (ux spec §4.1). */
function SectionNav({ sections }: { sections: readonly DocSectionSpec[] }) {
  return (
    <nav aria-label="Sections" className="grid gap-1">
      <p className={MUTED_LABEL}>On this page</p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {sections.map((section) => (
          <li key={section.id}>
            <AnchorLink targetId={`section-${section.id}`} className="inline-block py-0.5 underline underline-offset-4">
              {heading(section)}
            </AnchorLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The section nav and the h2 sections of one document, single column, DOM order = visual order. */
export function DocumentSections({ sections }: { sections: readonly DocSectionSpec[] }) {
  return (
    <div className="grid gap-8">
      <SectionNav sections={sections} />
      {sections.map((section) => (
        <section key={section.id} aria-labelledby={`section-${section.id}`} className="grid min-w-0 gap-3">
          <h2 id={`section-${section.id}`} tabIndex={-1} className={`text-lg font-semibold ${ANCHOR_TARGET}`}>
            {heading(section)}
          </h2>
          {section.content}
        </section>
      ))}
    </div>
  );
}

/** Content that fails the client parse or has an unknown schema: shown as JSON text (2A raw fallback). */
export function RawDocument({ content }: { content: unknown }) {
  return (
    <div className="grid gap-2">
      <p className="text-sm text-muted-foreground">This document can’t be shown in a structured form, so it’s shown as text.</p>
      <pre
        role="region"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
        tabIndex={0}
        aria-label="Document content as text"
        className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {JSON.stringify(content, null, 2)}
      </pre>
    </div>
  );
}
