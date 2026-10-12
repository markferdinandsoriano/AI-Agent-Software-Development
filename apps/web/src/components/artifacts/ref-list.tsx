import Link from 'next/link';
import { type ReactNode, useId } from 'react';
import { referenceHref } from '@/lib/artifacts/format';
import { AnchorLink } from './anchor';

export interface RefContext {
  /** The kind of the artifact being read (in-page links for ids it holds). */
  selfKind: string;
  inputs: readonly { id: string; kind: string; version: number }[];
}

/** Narrow ids get a minimum width and height so each target is at least 24×24 px (ux spec §8, SC 2.5.8). */
export const ID_LINK = 'inline-flex min-h-6 min-w-6 items-center justify-center px-0.5 font-mono text-xs underline underline-offset-4';

/** One cross-reference: a link only when the app built it from a validated id and a known artifact (ux spec §0.2). */
export function RefLink({ id, context }: { id: string; context: RefContext }) {
  const href = referenceHref(id, context);
  if (!href) return <code className="inline-block py-0.5 text-xs [overflow-wrap:anywhere]">{id}</code>;
  if (href.startsWith('#')) {
    return (
      <AnchorLink targetId={href.slice(1)} className={ID_LINK}>
        {id}
      </AnchorLink>
    );
  }
  return (
    <Link href={href} className={ID_LINK}>
      {id}
    </Link>
  );
}

/** A labelled inline list ("Covers:", "Traces to:", "Depends on:"), so each short link's purpose is clear (SC 2.4.4). */
export function LabelledList({ label, children }: { label: string; children: ReactNode[] }) {
  const id = useId();
  if (children.length === 0) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span id={id} className="text-muted-foreground">
        {label}
      </span>
      <ul aria-labelledby={id} className="flex flex-wrap gap-x-2 gap-y-0.5">
        {children.map((child, index) => (
          <li key={index}>{child}</li>
        ))}
      </ul>
    </div>
  );
}

export function RefList({ label, ids, context }: { label: string; ids: readonly string[]; context: RefContext }) {
  return <LabelledList label={label}>{ids.map((id) => <RefLink key={id} id={id} context={context} />)}</LabelledList>;
}
