'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { type BoardProvider, INTEGRATION_LIMITS, mcpToolDetailSchema, type McpToolDetail, type McpToolSummary } from '@aico/shared';
import { Badge, Button, Input, Label } from '@aico/ui';
import { toolAccess } from '@/lib/integrations/format';

const FIRST_PAGE = 50;
const FIND_THRESHOLD = 20;
const COUNT_DELAY_MS = 500;

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'loaded'; tool: McpToolDetail } | { state: 'error'; gone: boolean };

/**
 * "Input schema" (§6.6, C-30): fetched on first expand, kept for collapse and re-expand. Keyed by tool id in the
 * list, so its open state and content survive live refreshes.
 */
function SchemaDisclosure({ connectionId, tool }: { connectionId: string; tool: McpToolSummary }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: 'idle' });
  const regionId = `tool-${tool.id}-schema`;

  async function fetchSchema() {
    setLoad({ state: 'loading' });
    try {
      const response = await fetch(`/api/mcp-connections/${connectionId}/tools/${tool.id}`, { cache: 'no-store' });
      if (response.status === 404) {
        setLoad({ state: 'error', gone: true });
        router.refresh();
        return;
      }
      const parsed = mcpToolDetailSchema.safeParse(response.ok ? await response.json() : null);
      setLoad(parsed.success ? { state: 'loaded', tool: parsed.data } : { state: 'error', gone: false });
    } catch {
      setLoad({ state: 'error', gone: false });
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && (load.state === 'idle' || (load.state === 'error' && !load.gone))) void fetchSchema();
  }

  const Chevron = open ? ChevronDown : ChevronRight;
  const truncated = load.state === 'loaded' && load.tool.inputSchema.truncated === true;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={toggle}
        className="flex items-center gap-1.5 rounded-sm py-2 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <Chevron aria-hidden="true" className="size-4 shrink-0" />
        Input schema
      </button>
      <div id={regionId} hidden={!open} aria-busy={load.state === 'loading' || undefined} className="grid gap-2 pb-2">
        <div role="status" className="empty:hidden text-sm">
          {load.state === 'error' ? (load.gone ? 'This tool is no longer listed. The page has been refreshed.' : 'Couldn’t load the schema.') : null}
        </div>
        {load.state === 'loading' ? <p className="text-sm text-muted-foreground">Loading the schema…</p> : null}
        {load.state === 'error' && !load.gone ? (
          <Button variant="outline" size="sm" className="w-fit" onClick={() => void fetchSchema()}>
            Try again
          </Button>
        ) : null}
        {load.state === 'loaded' ? (
          <>
            {load.tool.description && load.tool.description !== tool.description ? (
              <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">
                {load.tool.description}
              </p>
            ) : null}
            {truncated ? (
              <p className="text-sm text-muted-foreground">The schema was larger than 16 KB, so it wasn’t stored.</p>
            ) : (
              /* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be keyboard-reachable (SC 2.1.1) */
              <div role="region" tabIndex={0} aria-label={`Input schema of ${tool.name}`} className="max-h-80 overflow-auto rounded-md border border-border bg-muted p-3 focus-visible:outline-2 focus-visible:outline-ring">
                <pre className="font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(load.tool.inputSchema, null, 2)}</pre>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

function ToolItem({ connectionId, tool, focusTarget }: { connectionId: string; tool: McpToolSummary; focusTarget: boolean }) {
  const access = toolAccess(tool);
  const description = tool.description ?? '';
  const clipped = description.length >= INTEGRATION_LIMITS.toolDescriptionPreviewMax;
  return (
    <li className="grid gap-1 border-b border-border py-3 last:border-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span id={focusTarget ? 'tool-list-continue' : undefined} tabIndex={focusTarget ? -1 : undefined} className="font-mono text-sm font-medium [overflow-wrap:anywhere] outline-none focus-visible:outline-2 focus-visible:outline-ring">
          {tool.name}
        </span>
        {tool.title && tool.title !== tool.name ? <span className="text-sm [overflow-wrap:anywhere]">{tool.title}</span> : null}
        <Badge variant={access.variant}>{access.label}</Badge>
      </div>
      {description ? (
        <p className="text-sm text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">
          {clipped ? `${description.trimEnd()}…` : description}
        </p>
      ) : null}
      <SchemaDisclosure connectionId={connectionId} tool={tool} />
    </li>
  );
}

const matches = (tool: McpToolSummary, query: string) =>
  [tool.name, tool.title ?? '', tool.description ?? ''].some((text) => text.toLowerCase().includes(query));

/**
 * Tools (§6.6): what the server offers, with its own read-only and write declarations. A find field filters on the
 * client past 20 tools; the first 50 render until "Show all", which then focuses the 51st name.
 */
export function ToolList({
  connectionId,
  tools,
  toolsTruncated,
  provider,
  checked,
}: {
  connectionId: string;
  tools: McpToolSummary[];
  toolsTruncated: boolean;
  provider: BoardProvider;
  /** False before the first successful check. */
  checked: boolean;
}) {
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [spokenCount, setSpokenCount] = useState('');
  const findId = useId();
  const needle = query.trim().toLowerCase();
  const filtered = needle ? tools.filter((tool) => matches(tool, needle)) : tools;
  const visible = showAll || needle ? filtered : filtered.slice(0, FIRST_PAGE);
  const countText = `${filtered.length} of ${tools.length} tools`;

  // The count is spoken once typing pauses, not on every keystroke.
  useEffect(() => {
    if (!needle) return;
    const timer = setTimeout(() => setSpokenCount(countText), COUNT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [needle, countText]);

  const intro =
    provider === 'none'
      ? 'What this server offers. The read-only and write labels are the server’s own declarations. Agents can’t use these tools yet; granting tools to agents isn’t built. Today nothing on this platform calls them.'
      : 'What this server offers. The read-only and write labels are the server’s own declarations. Agents can’t use these tools yet; granting tools to agents isn’t built. Today this server is only used to import tasks.';

  return (
    <section aria-labelledby="tools-heading" className="grid gap-2">
      <h2 id="tools-heading" className="text-lg font-semibold">
        Tools ({tools.length})
      </h2>
      {tools.length === 0 ? (
        <p className="text-sm">{checked ? 'This server lists no tools.' : 'Tools appear after the first successful check.'}</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{intro}</p>
          {tools.length > FIND_THRESHOLD ? (
            <div className="grid gap-1.5 sm:w-72">
              <Label htmlFor={findId}>Find a tool</Label>
              <Input id={findId} type="search" value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" />
              <p className="text-xs text-muted-foreground" aria-hidden={needle ? undefined : true}>
                {needle ? countText : ''}
              </p>
              <span role="status" className="sr-only">
                {needle ? spokenCount : ''}
              </span>
            </div>
          ) : null}
          {needle && filtered.length === 0 ? (
            <p className="text-sm">No tool matches “{query.trim()}”.</p>
          ) : (
            <ul className="grid">
              {visible.map((tool, index) => (
                <ToolItem key={tool.id} connectionId={connectionId} tool={tool} focusTarget={showAll && !needle && index === FIRST_PAGE} />
              ))}
            </ul>
          )}
          {!showAll && !needle && filtered.length > FIRST_PAGE ? (
            <Button
              variant="outline"
              className="w-fit"
              onClick={() => {
                setShowAll(true);
                requestAnimationFrame(() => document.getElementById('tool-list-continue')?.focus());
              }}
            >
              Show all {tools.length} tools
            </Button>
          ) : null}
          {toolsTruncated ? <p className="text-sm text-muted-foreground">The server lists more tools; the first 500 are stored.</p> : null}
        </>
      )}
    </section>
  );
}
