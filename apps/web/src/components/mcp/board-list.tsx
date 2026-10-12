'use client';

import Link from 'next/link';
import { type ReactNode, useLayoutEffect, useRef, useState, useTransition } from 'react';
import { type ExternalBoard, INTEGRATION_LIMITS, type McpConnectionDetail } from '@aico/shared';
import { Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { RelativeTime } from '@/components/environments/relative-time';
import { syncBoardAction } from '@/lib/actions/integrations';
import { focusWhenReady } from '@/lib/focus';
import { importSupported, providerLabel, syncLineParts, syncWord, tasksWord } from '@/lib/integrations/format';
import { BOARDS_HEADING_ID } from './connection-dialogs';
import { ExternalAnchor, ExternalText, SyncBadge } from './parts';
import { ANCHOR_HEADING } from './status-section';

type Connection = Pick<McpConnectionDetail, 'id' | 'name' | 'status' | 'authType' | 'host' | 'boardProvider'>;

/** The §1.4 line, with "Synced {RelativeTime}" where it applies. */
export function SyncLine({ board, connection }: { board: ExternalBoard; connection: Connection }) {
  const parts = syncLineParts(board, { provider: providerLabel(connection.boardProvider), authType: connection.authType, host: connection.host });
  return (
    <>
      {parts.before}
      {parts.time ? <RelativeTime iso={parts.time} /> : null}
      {parts.after}
    </>
  );
}

/** Refresh one board (§6.5): pending "Refreshing…", "Already queued." when nothing new was enqueued. */
function RefreshControl({ board, connection }: { board: ExternalBoard; connection: Connection }) {
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const provider = providerLabel(connection.boardProvider);
  if (connection.status === 'disabled') return <span className="text-sm text-muted-foreground">Refresh: not available while disabled.</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        aria-disabled={pending || undefined}
        aria-label={pending ? undefined : `Refresh ${board.name} from ${provider}`}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (pending) return;
          setNote(null);
          startTransition(async () => {
            const outcome = await syncBoardAction(board.id, connection.id);
            if (!outcome.ok) setNote({ text: outcome.message, error: true });
            else if (!outcome.enqueued) setNote({ text: 'Already queued.', error: false });
          });
        }}
      >
        {pending ? 'Refreshing…' : 'Refresh'}
      </Button>
      <span role="status" className="text-xs text-muted-foreground empty:hidden">
        {note && !note.error ? note.text : ''}
      </span>
      <span role="alert" className="text-xs text-destructive empty:hidden">
        {note?.error ? note.text : ''}
      </span>
    </span>
  );
}

function BoardActions({ board, connection }: { board: ExternalBoard; connection: Connection }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button asChild variant="outline" size="sm">
        <Link href={`/tasks/import?connection=${connection.id}&board=${board.id}&step=2&from=mcp`} aria-label={`Import tasks from ${board.name}`}>
          Import tasks
        </Link>
      </Button>
      <RefreshControl board={board} connection={connection} />
    </span>
  );
}

function BoardRow({ board, connection, manage }: { board: ExternalBoard; connection: Connection; manage: boolean }) {
  const ref = useRef<HTMLTableRowElement>(null);
  const provider = providerLabel(connection.boardProvider);
  // A row removed by discovery while one of its controls has focus sends focus to the Boards heading (§14).
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (node && node.contains(document.activeElement)) focusWhenReady(BOARDS_HEADING_ID);
    };
  }, []);
  const synced = board.syncStatus === 'ok' && board.lastSyncedAt;
  return (
    <TableRow ref={ref}>
      <TableRowHeader className="min-w-0">
        <span className="flex flex-wrap items-center gap-x-2">
          <ExternalText className="font-medium">{board.name}</ExternalText>
          <ExternalAnchor href={board.url} label={`Open ${board.name} in ${provider}`} className="px-1 text-xs text-muted-foreground no-underline" />
        </span>
        {board.path ? <ExternalText className="block text-xs text-muted-foreground">{board.path}</ExternalText> : null}
        <span className="block text-xs text-muted-foreground sm:hidden">
          {tasksWord(board.itemCount)} · {syncWord(board.syncStatus).label}
        </span>
        {manage ? (
          <span className="mt-1 block sm:hidden">
            <BoardActions board={board} connection={connection} />
          </span>
        ) : null}
      </TableRowHeader>
      <TableCell className="hidden text-right tabular-nums sm:table-cell">{board.itemCount.toLocaleString('en-US')}</TableCell>
      <TableCell className="hidden sm:table-cell">
        {synced ? (
          <RelativeTime iso={board.lastSyncedAt as string} />
        ) : (
          <span className="grid justify-items-start gap-1">
            <SyncBadge status={board.syncStatus} />
            {board.syncStatus === 'partial' || board.syncStatus === 'error' ? (
              <span className="text-xs text-muted-foreground">
                <SyncLine board={board} connection={connection} />
              </span>
            ) : null}
          </span>
        )}
      </TableCell>
      {manage ? (
        <TableCell className="hidden sm:table-cell">
          <BoardActions board={board} connection={connection} />
        </TableCell>
      ) : null}
    </TableRow>
  );
}

/**
 * Boards (§6.5): what this platform copied from the provider; Owners and Admins import from a board or refresh it.
 * Providers without a recorded adapter and "Tools only" servers have no table.
 */
export function BoardList({ connection, boards, manage }: { connection: Connection; boards: ExternalBoard[]; manage: boolean }) {
  const provider = providerLabel(connection.boardProvider);
  const sorted = [...boards].sort((a, b) => a.name.localeCompare(b.name));
  let body: ReactNode;
  if (connection.boardProvider === 'none') {
    body = (
      <p className="text-sm">
        This server isn’t a task board this platform can import from, so it has no boards here. Its tools are listed below.
        {manage ? ' If it is ClickUp, Linear, Jira or GitHub Issues, set its board type under More → Change board type.' : ''}
      </p>
    );
  } else if (!importSupported(connection.boardProvider)) {
    body = <p className="text-sm">Import from {provider} isn’t supported yet, so its boards aren’t read.</p>;
  } else {
    body = (
      <>
        <p className="text-sm text-muted-foreground">Copied from {provider} when someone syncs. This platform only reads them; nothing is written back.</p>
        {manage ? null : <p className="text-sm text-muted-foreground">Owners and admins import from boards.</p>}
        {sorted.length === 0 ? (
          connection.status === 'connected' || connection.status === 'disabled' ? (
            <p className="text-sm">
              {provider} returned no boards this account can see. Check the account’s access on {provider}, then test the connection.
            </p>
          ) : (
            <p className="text-sm">Looking for boards on {connection.name}… This page updates when they’re found.</p>
          )
        ) : (
          <Table containerLabel={`Boards on ${connection.name}`}>
            <TableHeader>
              <TableRow>
                <TableHead>Board</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Tasks</TableHead>
                <TableHead className="hidden sm:table-cell">Synced</TableHead>
                {manage ? <TableHead className="hidden sm:table-cell">Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((board) => (
                <BoardRow key={board.id} board={board} connection={connection} manage={manage} />
              ))}
            </TableBody>
          </Table>
        )}
        {sorted.length >= INTEGRATION_LIMITS.boardsPerConnection ? (
          <p className="text-sm text-muted-foreground">Showing the first 50 boards. This platform reads at most 50 per server.</p>
        ) : null}
      </>
    );
  }
  return (
    <section aria-labelledby={BOARDS_HEADING_ID} className="grid gap-2">
      <h2 id={BOARDS_HEADING_ID} tabIndex={-1} className={ANCHOR_HEADING}>
        Boards
      </h2>
      {body}
    </section>
  );
}
