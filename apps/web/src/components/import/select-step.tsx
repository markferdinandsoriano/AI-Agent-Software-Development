'use client';

import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState, useTransition } from 'react';
import { type ExternalBoard, type ExternalItem, externalItemListResponseSchema, INTEGRATION_LIMITS } from '@aico/shared';
import { Alert, Button, Input, Label, Select, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { RelativeTime } from '@/components/environments/relative-time';
import { SyncLine } from '@/components/mcp/board-list';
import { ExternalAnchor, ExternalText } from '@/components/mcp/parts';
import { syncBoardAction } from '@/lib/actions/integrations';
import { autoRefreshed, CLEARED_NOTE, setBoardNotice, type SelectedTask, useImportBoard, writeSelection } from '@/lib/import/store';
import { httpsUrl, providerLabel, tasksWord } from '@/lib/integrations/format';
import type { ImportConnection } from './import-flow';

const MAX = INTEGRATION_LIMITS.importMaxItems;
const SEARCH_DELAY_MS = 400;
/** The page count is spoken once a page or filter change settles, like the tool find field's count. */
const PAGE_ANNOUNCE_DELAY_MS = 500;
export const LIMIT_NOTE_ID = 'limit-note';
const CAPTION_ID = 'tasks-caption';

type Load =
  | { state: 'loading'; previous: ExternalItem[] | null; statuses: string[]; nextCursor: string | null }
  | { state: 'loaded'; items: ExternalItem[]; statuses: string[]; nextCursor: string | null; view: string }
  | { state: 'error'; statuses: string[] };

const toTask = (item: ExternalItem): SelectedTask => ({ id: item.id, key: item.key, title: item.title });
/** Which page of which search a load shows; a change of view (not a live refresh of the same one) is announced. */
const viewOf = (q: string, status: string, cursor: string | null) => JSON.stringify([q, status, cursor]);

async function fetchItems(boardId: string, query: { q?: string; status?: string; cursor?: string | null; ids?: string[]; includeRemoved?: boolean }) {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.status) params.set('status', query.status);
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.ids) params.set('ids', query.ids.join(','));
  if (query.includeRemoved) params.set('includeRemoved', 'true');
  const response = await fetch(`/api/external-boards/${boardId}/items${params.size > 0 ? `?${params.toString()}` : ''}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`items ${response.status}`);
  return externalItemListResponseSchema.parse(await response.json());
}

/** Stale when never synced or synced more than 15 minutes ago (REQ-18, C-29). */
export function isStale(board: Pick<ExternalBoard, 'lastSyncedAt'>, now = Date.now()): boolean {
  return board.lastSyncedAt === null || now - Date.parse(board.lastSyncedAt) > INTEGRATION_LIMITS.staleBoardMs;
}

function PageCheckbox({ pageIds, selected, full, onToggle, count }: { pageIds: string[]; selected: (id: string) => boolean; full: boolean; onToggle: () => void; count: number }) {
  const ref = useRef<HTMLInputElement>(null);
  const chosen = pageIds.filter(selected).length;
  const all = pageIds.length > 0 && chosen === pageIds.length;
  const some = chosen > 0 && !all;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = some;
  }, [some]);
  const id = useId();
  const blocked = full && !all;
  return (
    <label htmlFor={id} className="inline-flex size-6 items-center justify-center">
      <input
        ref={ref}
        id={id}
        type="checkbox"
        checked={all}
        disabled={blocked || pageIds.length === 0}
        aria-describedby={blocked ? LIMIT_NOTE_ID : undefined}
        onChange={onToggle}
        className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      />
      <span className="sr-only">Select all {count} on this page</span>
    </label>
  );
}

/**
 * Step 2, Select tasks (§10): the board's snapshot, 50 per page, newest updates first, with search, a status filter
 * and a selection that persists across pages, searches, refreshes and steps. The counter is a polite live region; the
 * 50-task cap disables the unselected checkboxes with the reason tied to them.
 */
export function SelectStep({ connection, board, onBack, onContinue }: { connection: ImportConnection; board: ExternalBoard; onBack: () => void; onContinue: () => void }) {
  const provider = providerLabel(connection.provider);
  const { state: stored, selection } = useImportBoard(board.id);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors.at(-1) ?? null;
  const [load, setLoad] = useState<Load>({ state: 'loading', previous: null, statuses: [], nextCursor: null });
  const [extra, setExtra] = useState('');
  const [footerError, setFooterError] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [refreshNote, setRefreshNote] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  if (stored.notice && stored.notice !== notice) setNotice(stored.notice);
  const request = useRef(0);
  const noticeRef = useRef<HTMLDivElement>(null);
  const footerErrorRef = useRef<HTMLParagraphElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLDetailsElement>(null);
  const ids = useId();
  const disabled = connection.status === 'disabled';
  const syncing = board.syncStatus === 'syncing';

  // A one-shot note from the Review step (tasks removed on submit) or a reload; it takes focus when it reports a change.
  useEffect(() => {
    if (!notice) return;
    setBoardNotice(board.id, null);
    if (notice !== CLEARED_NOTE) noticeRef.current?.focus();
  }, [notice, board.id]);

  const loadPage = useCallback(async () => {
    const mine = ++request.current;
    setLoad((current) => ({
      state: 'loading',
      previous: current.state === 'loaded' ? current.items : current.state === 'loading' ? current.previous : null,
      statuses: current.statuses,
      nextCursor: current.state === 'error' ? null : current.nextCursor,
    }));
    try {
      const page = await fetchItems(board.id, { q, status, cursor });
      if (mine === request.current) setLoad({ state: 'loaded', items: page.items, statuses: page.statuses, nextCursor: page.nextCursor, view: viewOf(q, status, cursor) });
    } catch {
      if (mine === request.current) setLoad((current) => ({ state: 'error', statuses: current.statuses }));
    }
  }, [board.id, q, status, cursor]);

  // The page follows the filters, the cursor and the board's sync (a live refresh re-renders with a new board).
  useEffect(() => {
    void loadPage();
  }, [loadPage, board.lastSyncedAt, board.syncStatus, board.itemCount]);

  // §10.4: after a sync, drop selected tasks the sync marked removed.
  const syncKey = `${board.syncStatus}|${board.lastSyncedAt ?? ''}`;
  const seenSync = useRef(syncKey);
  useEffect(() => {
    if (seenSync.current === syncKey) return;
    seenSync.current = syncKey;
    const chosen = selection.ids();
    if (chosen.length === 0 || board.syncStatus === 'syncing') return;
    void fetchItems(board.id, { ids: chosen, includeRemoved: true })
      .then((page) => {
        const present = new Set(page.items.filter((item) => !item.removed).map((item) => item.id));
        const gone = chosen.filter((id) => !present.has(id));
        if (gone.length === 0) return;
        const next = selection.remove(gone);
        writeSelection(board.id, next);
        setExtra(`${gone.length} selected ${gone.length === 1 ? 'task was' : 'tasks were'} removed from ${provider} and dropped from your selection.`);
      })
      .catch(() => {});
  }, [syncKey, selection, board.id, board.syncStatus, provider]);

  // §10.3: refresh a stale board once per visit; the snapshot stays usable meanwhile.
  useEffect(() => {
    if (disabled || autoRefreshed.has(board.id) || !isStale(board)) return;
    autoRefreshed.add(board.id);
    void syncBoardAction(board.id, connection.id);
  }, [board, connection.id, disabled]);

  // Search applies 400 ms after typing stops.
  useEffect(() => {
    if (typed.trim() === q) return;
    const timer = setTimeout(() => {
      setQ(typed.trim());
      setCursors([null]);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed, q]);

  const items = load.state === 'loaded' ? load.items : load.state === 'loading' ? (load.previous ?? []) : [];
  const pageIds = items.map((item) => item.id);
  const filtered = q !== '' || status !== '';

  function update(next: typeof selection, message = '') {
    writeSelection(board.id, next, items.map(toTask));
    setExtra(message);
    if (next.size > 0) setFooterError(false);
  }

  function togglePage() {
    const result = selection.togglePage(pageIds);
    update(
      result.selection,
      result.skipped > 0 ? `Added ${result.added} of ${result.added + result.skipped} on this page: the limit is 50.` : '',
    );
  }

  function removeSelected(id: string, index: number) {
    const next = selection.toggle(id);
    update(next);
    requestAnimationFrame(() => {
      const buttons = summaryRef.current?.querySelectorAll<HTMLButtonElement>('button[data-remove]');
      const target = buttons?.[Math.min(index, (buttons?.length ?? 1) - 1)];
      (target ?? summaryRef.current?.querySelector<HTMLElement>('summary'))?.focus();
    });
  }

  function page(to: 'older' | 'newest') {
    if (to === 'older' && load.state !== 'error' && load.nextCursor) setCursors([...cursors, load.nextCursor]);
    else setCursors([null]);
    requestAnimationFrame(() => document.getElementById(CAPTION_ID)?.focus());
  }

  function applySearch(event: FormEvent) {
    event.preventDefault();
    setQ(typed.trim());
    setCursors([null]);
  }

  function clearFilters() {
    setTyped('');
    setQ('');
    setStatus('');
    setCursors([null]);
    searchRef.current?.focus();
  }

  const hidden = filtered && load.state === 'loaded' && load.nextCursor === null && cursor === null ? selection.ids().filter((id) => !pageIds.includes(id)).length : 0;
  const counter = [`${selection.size} selected (max ${MAX})${hidden > 0 ? `, ${hidden} not shown by the current search` : ''}.`, extra].filter(Boolean).join(' ');
  const selectedTasks = selection.ids().map((id) => stored.tasks[id] ?? { id, key: null, title: 'Selected task' });
  const statuses = load.statuses;
  const pageNumber = cursors.length;
  const pageText = load.state === 'loaded' ? `Page ${pageNumber}, ${tasksWord(load.items.length)}` : null;
  const loadedView = load.state === 'loaded' ? load.view : null;

  // After paging or a filter change lands, say "Page N, M tasks" (polite, debounced). Nothing while loading, nothing on
  // the first page load, and nothing for a live refresh of the same view.
  const [spokenPage, setSpokenPage] = useState('');
  const announcedView = useRef(viewOf('', '', null));
  useEffect(() => {
    if (loadedView === null || pageText === null || loadedView === announcedView.current) return;
    const timer = setTimeout(() => {
      announcedView.current = loadedView;
      setSpokenPage(pageText);
    }, PAGE_ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loadedView, pageText]);

  let tableArea: ReactNode;
  if (load.state === 'error') {
    tableArea = (
      <div role="alert" className="grid justify-items-start gap-3 rounded-lg border border-border bg-card p-6">
        <h3 className="text-base font-semibold">Couldn’t load the tasks</h3>
        <p className="text-sm text-muted-foreground">Your selection, search and filter are kept.</p>
        <Button variant="outline" onClick={() => void loadPage()}>
          Try again
        </Button>
      </div>
    );
  } else if (load.state === 'loading' && load.previous === null) {
    tableArea = (
      <div className="grid gap-2" aria-busy="true">
        <span className="sr-only">Loading tasks…</span>
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-10" />
        ))}
      </div>
    );
  } else if (items.length === 0 && load.state === 'loaded') {
    if (cursor !== null) tableArea = <p className="text-sm">No older tasks.</p>;
    else if (filtered) {
      tableArea = (
        <p className="text-sm">
          No tasks match {q ? `“${q}”` : 'this filter'}
          {status ? ` with status ${status}` : ''}.{' '}
          <button type="button" onClick={clearFilters} className="rounded-sm py-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
            Clear search and filter
          </button>
        </p>
      );
    } else if (board.lastSyncedAt === null) {
      tableArea = <p className="text-sm">Reading tasks from {provider}… They appear here when the sync finishes.</p>;
    } else {
      tableArea = (
        <p className="text-sm">
          No tasks on this board.{' '}
          <button type="button" onClick={onBack} className="rounded-sm py-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
            Choose another board
          </button>
        </p>
      );
    }
  } else {
    tableArea = (
      <div aria-busy={load.state === 'loading' || undefined}>
        <Table containerLabel={`Tasks on ${board.name}`}>
          <caption id={CAPTION_ID} tabIndex={-1} className="mb-2 caption-top text-left text-sm text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring">
            Tasks on <ExternalText>{board.name}</ExternalText>, newest updates first. Page {pageNumber}.
            {load.state === 'loading' ? <span aria-hidden="true"> Loading…</span> : null}
          </caption>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <PageCheckbox pageIds={pageIds} selected={(id) => selection.has(id)} full={selection.full} onToggle={togglePage} count={pageIds.length} />
              </TableHead>
              <TableHead>Task</TableHead>
              <TableHead className="hidden sm:table-cell">Status</TableHead>
              <TableHead className="hidden lg:table-cell">Labels</TableHead>
              <TableHead className="hidden lg:table-cell">Assignee</TableHead>
              <TableHead className="hidden sm:table-cell">Updated</TableHead>
              <TableHead className="hidden sm:table-cell">Open</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => {
              const checkboxId = `${ids}-item-${item.id}`;
              const titleId = `${checkboxId}-title`;
              const keyId = `${checkboxId}-key`;
              const chosen = selection.has(item.id);
              const blocked = selection.full && !chosen;
              const labels = item.labels.slice(0, 3).join(', ') + (item.labels.length > 3 ? ` +${item.labels.length - 3}` : '');
              const name = item.key ?? item.title;
              const link = httpsUrl(item.url) ? (
                <ExternalAnchor href={item.url} label={`${name} in ${provider}`} className="py-1">
                  Open
                </ExternalAnchor>
              ) : (
                '—'
              );
              return (
                <TableRow key={item.id}>
                  <TableCell className="align-top">
                    <label htmlFor={checkboxId} className="inline-flex size-6 items-center justify-center">
                      <input
                        id={checkboxId}
                        type="checkbox"
                        checked={chosen}
                        disabled={blocked}
                        aria-labelledby={`${titleId} ${keyId}`}
                        aria-describedby={blocked ? LIMIT_NOTE_ID : undefined}
                        onChange={() => update(selection.toggle(item.id))}
                        className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      />
                    </label>
                  </TableCell>
                  <TableRowHeader className="min-w-0 align-top">
                    <label htmlFor={checkboxId} className="block cursor-pointer">
                      {item.key ? (
                        <span id={keyId} className="mr-2 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                          {item.key}
                        </span>
                      ) : (
                        <span id={keyId} hidden />
                      )}
                      <span id={titleId} className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">
                        {item.title}
                      </span>
                    </label>
                    <span className="block text-xs text-muted-foreground sm:hidden">
                      <ExternalText>{item.status ?? '—'}</ExternalText> · updated {item.externalUpdatedAt ? <RelativeTime iso={item.externalUpdatedAt} /> : 'not known'}
                    </span>
                    {item.labels.length > 0 ? <ExternalText className="block text-xs text-muted-foreground lg:hidden">{item.labels.join(', ')}</ExternalText> : null}
                    <span className="block text-xs sm:hidden">{link}</span>
                  </TableRowHeader>
                  <TableCell className="hidden align-top sm:table-cell">
                    <ExternalText>{item.status ?? '—'}</ExternalText>
                  </TableCell>
                  <TableCell className="hidden align-top lg:table-cell">
                    <span aria-hidden={item.labels.length > 3 || undefined}>
                      <ExternalText>{labels || '—'}</ExternalText>
                    </span>
                    {item.labels.length > 3 ? <span className="sr-only">{item.labels.join(', ')}</span> : null}
                  </TableCell>
                  <TableCell className="hidden align-top lg:table-cell">
                    <ExternalText>{item.assignee ?? '—'}</ExternalText>
                  </TableCell>
                  <TableCell className="hidden align-top sm:table-cell">
                    {item.externalUpdatedAt ? (
                      <RelativeTime iso={item.externalUpdatedAt} />
                    ) : (
                      <>
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">not known</span>
                      </>
                    )}
                  </TableCell>
                  <TableCell className="hidden align-top sm:table-cell">{link}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    );
  }

  const refreshArea = disabled ? (
    <p className="text-sm text-muted-foreground">Refresh: not available while the server is disabled. Showing the last sync.</p>
  ) : syncing ? (
    <p role="status" className="text-sm">
      Syncing… The list updates when it’s done.
    </p>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        aria-disabled={refreshing || undefined}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (refreshing) return;
          setRefreshNote('');
          startRefresh(async () => {
            const outcome = await syncBoardAction(board.id, connection.id);
            setRefreshNote(outcome.ok ? (outcome.enqueued ? '' : 'Already queued.') : outcome.message);
          });
        }}
      >
        {refreshing ? 'Refreshing…' : `Refresh from ${provider}`}
      </Button>
      <span role="status" className="text-xs text-muted-foreground empty:hidden">
        {refreshNote}
      </span>
    </div>
  );

  return (
    <div className="grid gap-4">
      {notice ? (
        <Alert ref={noticeRef} variant="warning" role="note" tabIndex={-1} className="outline-none focus-visible:outline-2 focus-visible:outline-ring">
          {notice}
        </Alert>
      ) : null}
      <div className="grid gap-1 text-sm">
        <p className="[overflow-wrap:anywhere]">
          <ExternalText className="font-medium">{board.name}</ExternalText> on {connection.name} · {provider}
        </p>
        <p role={board.syncStatus === 'partial' ? 'note' : undefined} className="text-muted-foreground">
          <SyncLine board={board} connection={{ ...connection, boardProvider: connection.provider }} />{' '}
          <ExternalAnchor href={board.url}>{`Open in ${provider}`}</ExternalAnchor>
        </p>
      </div>
      {refreshArea}
      <form role="search" aria-label="Filter tasks" onSubmit={applySearch} className="grid gap-3 sm:flex sm:flex-wrap sm:items-end">
        <div className="grid gap-1.5 sm:w-72">
          <Label htmlFor={`${ids}-search`}>Search</Label>
          <Input
            ref={searchRef}
            id={`${ids}-search`}
            type="search"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            maxLength={INTEGRATION_LIMITS.itemSearchMax}
            aria-describedby={`${ids}-search-hint`}
            autoComplete="off"
          />
          <p id={`${ids}-search-hint`} className="text-xs text-muted-foreground">
            Title or key, for example ENG-142.
          </p>
        </div>
        <div className="grid gap-1.5 sm:w-56">
          <Label htmlFor={`${ids}-status`}>Status</Label>
          <Select
            id={`${ids}-status`}
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setCursors([null]);
            }}
          >
            <option value="">All statuses</option>
            {statuses.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
          <span className="text-xs">&nbsp;</span>
        </div>
        {filtered || typed ? (
          <button type="button" onClick={clearFilters} className="self-center rounded-sm py-1 text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
            Clear search and filter
          </button>
        ) : null}
      </form>
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" aria-live="polite" aria-atomic="true" className="text-sm font-medium tabular-nums">
            {counter}
          </p>
          {selection.size > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                update(selection.clear());
                requestAnimationFrame(() => searchRef.current?.focus());
              }}
            >
              Clear selection
            </Button>
          ) : null}
        </div>
        {selection.size > 0 ? (
          <details ref={summaryRef} className="rounded-md border border-border px-3">
            <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Show selected ({selection.size})
            </summary>
            <ul className="grid gap-1 pb-2">
              {selectedTasks.map((task, index) => (
                <li key={task.id} className="flex items-start justify-between gap-2 text-sm">
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {task.key ? <span className="mr-2 font-mono text-xs text-muted-foreground">{task.key}</span> : null}
                    <ExternalText>{task.title}</ExternalText>
                  </span>
                  <Button variant="ghost" size="sm" data-remove aria-label={`Remove ${task.title} from the selection`} onClick={() => removeSelected(task.id, index)}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {selection.full ? (
          <p id={LIMIT_NOTE_ID} className="text-sm">
            50 selected, the most one import takes. Clear some to choose others.
          </p>
        ) : null}
      </div>
      <span role="status" data-testid="page-status" className="sr-only">
        {load.state === 'loaded' ? spokenPage : ''}
      </span>
      {tableArea}
      {load.state !== 'error' && (cursor !== null || load.nextCursor) ? (
        <nav aria-label="Task pages" className="flex flex-wrap gap-2">
          {cursor !== null ? (
            <Button variant="outline" size="sm" onClick={() => page('newest')}>
              Newest tasks
            </Button>
          ) : null}
          {load.nextCursor ? (
            <Button variant="outline" size="sm" onClick={() => page('older')}>
              Older tasks
            </Button>
          ) : null}
        </nav>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button
          onClick={() => {
            if (selection.size === 0) {
              setFooterError(true);
              requestAnimationFrame(() => footerErrorRef.current?.focus());
              return;
            }
            onContinue();
          }}
        >
          Continue to review ({selection.size})
        </Button>
        {footerError ? (
          <p ref={footerErrorRef} role="alert" tabIndex={-1} className="text-sm text-destructive outline-none">
            Select at least one task.
          </p>
        ) : null}
      </div>
    </div>
  );
}

