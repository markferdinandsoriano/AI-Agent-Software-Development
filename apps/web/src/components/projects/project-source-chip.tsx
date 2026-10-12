'use client';

import { ChevronDown, ChevronRight, FileInput } from 'lucide-react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import type { ProjectSource } from '@aico/shared';
import { ExternalAnchor, ExternalText } from '@/components/mcp/parts';
import { formatDateTime } from '@/lib/format';
import { httpsUrl, isBoardProvider, providerLabel } from '@/lib/integrations/format';

/** Task Board card mark (MCP UX §7.3, M-10): one generic icon, named for the provider, not focusable. */
export function ImportedIcon({ provider }: { provider: string | null | undefined }) {
  if (!isBoardProvider(provider) || provider === 'none') return null;
  const label = `Imported from ${providerLabel(provider)}`;
  return (
    <>
      <span aria-hidden="true">·</span>
      <span role="img" aria-label={label} title={label} className="inline-flex self-center text-muted-foreground">
        <FileInput aria-hidden="true" className="size-3.5" />
      </span>
    </>
  );
}

const PANEL_ID = 'import-source';
const OpenContext = createContext<{ open: boolean; toggle: () => void } | null>(null);

/** Holds the chip's open state for the header chip and the panel under the header; it survives live refreshes. */
export function ProjectSourceProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <OpenContext value={{ open, toggle: () => setOpen((value) => !value) }}>{children}</OpenContext>;
}

const tasks = (n: number) => `${n} ${n === 1 ? 'task' : 'tasks'}`;

/** §12: "Imported from {Provider} · N tasks", a disclosure button styled as an outline badge. */
export function ProjectSourceChip({ source }: { source: ProjectSource }) {
  const context = useContext(OpenContext);
  const open = context?.open ?? false;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={PANEL_ID}
      onClick={() => context?.toggle()}
      className="inline-flex min-h-6 items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <FileInput aria-hidden="true" className="size-3.5" />
      Imported from {providerLabel(source.provider)} · {tasks(source.items.length)}
      <Chevron aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** §12: the source list under the header, closed by default. External text stays text; https items are links. */
export function ProjectSourcePanel({ source }: { source: ProjectSource }) {
  const context = useContext(OpenContext);
  const provider = providerLabel(source.provider);
  return (
    <div id={PANEL_ID} hidden={!(context?.open ?? false)} className="grid gap-3 rounded-lg border border-border p-4 text-sm">
      <p className="[overflow-wrap:anywhere]">
        From the board “<ExternalText>{source.boardName}</ExternalText>” on <ExternalText>{source.connectionName}</ExternalText>. Imported by{' '}
        {source.importedBy.name} on <time dateTime={source.importedAt}>{formatDateTime(source.importedAt)}</time>.
      </p>
      {source.connectionRemoved ? <p>The server connection was deleted later. This list is kept.</p> : null}
      <ol className="grid list-decimal gap-1 pl-6">
        {source.items.map((item, index) => (
          <li key={`${index}-${item.key ?? ''}`} className="[overflow-wrap:anywhere]">
            {item.key ? <span className="mr-2 font-mono text-xs text-muted-foreground">{item.key}</span> : null}
            {httpsUrl(item.url) ? (
              <ExternalAnchor href={item.url} className="py-0.5">
                {item.title}
              </ExternalAnchor>
            ) : (
              <ExternalText>{item.title}</ExternalText>
            )}
          </li>
        ))}
      </ol>
      <p className="text-muted-foreground">These tasks are the project’s source. Changes made in {provider} afterwards don’t reach this project.</p>
    </div>
  );
}
