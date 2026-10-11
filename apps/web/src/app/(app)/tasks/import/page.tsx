import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import type { ExternalBoard, McpConnection } from '@aico/shared';
import { Alert, Button } from '@aico/ui';
import { ImportFlow, type ImportConnection } from '@/components/import/import-flow';
import { LiveRegion } from '@/components/live/live-region';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getExternalBoards, getMcpConnections } from '@/lib/data/integrations';
import { failureSentence, firstSentence, importSupported, statusCodeOf } from '@/lib/integrations/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Import tasks' };

const TITLE = 'Import tasks';
const DESCRIPTION = 'Pick tasks from a connected task board. They become the brief of one new project, which the CEO agent then plans like any other.';

type Props = { searchParams: Promise<{ connection?: string; board?: string; step?: string; from?: string; unavailable?: string }> };

/** §9.1: a board-capable, supported server that isn't waiting for sign-in; failed or disabled ones only with boards (A-9). */
function eligible(connection: McpConnection): boolean {
  if (!importSupported(connection.boardProvider) || connection.status === 'pending_auth') return false;
  if (connection.status === 'error' || connection.status === 'disabled') return connection.boardCount > 0;
  return true;
}

const toImportConnection = (connection: McpConnection): ImportConnection => ({
  id: connection.id,
  name: connection.name,
  provider: connection.boardProvider,
  status: connection.status,
  authType: connection.authType,
  host: connection.host,
  boardCount: connection.boardCount,
});

/**
 * Import tasks (MCP UX §8): Source → Select → Review, with `?connection&board&step&from` in the URL and the selection,
 * name and note in client state. Owners and Admins only; Viewers get a note and no data is fetched.
 */
export default async function ImportTasksPage({ searchParams }: Props) {
  const params = await searchParams;
  const me = await getMe();
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const fromMcp = params.from === 'mcp';
  if (!manage) {
    return (
      <>
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <Alert role="note">
          Only owners and admins can import tasks. Projects created from an import show “Imported from …” on their project page.{' '}
          <Link href="/tasks" className="inline-block py-0.5 font-medium underline underline-offset-4">
            Back to the Task Board
          </Link>
        </Alert>
      </>
    );
  }
  const connectionParam = z.uuid().safeParse(params.connection).data ?? null;
  const boardParam = z.uuid().safeParse(params.board).data ?? null;
  const cancelHref = fromMcp && connectionParam ? `/mcp/${connectionParam}` : '/tasks';
  const header = (
    <PageHeader
      title={TITLE}
      description={DESCRIPTION}
      actions={
        <Button asChild variant="ghost">
          <Link href={cancelHref}>Cancel import</Link>
        </Button>
      }
    />
  );

  const list = await getMcpConnections();
  if (!list.ok) {
    return (
      <>
        <LiveRegion scope="importBoard" connectionId={undefined} boardId={undefined} snapshot={null} />
        {header}
        <ApiErrorState error={list.error} />
      </>
    );
  }
  const all = [...list.data.items].sort((a, b) => a.name.localeCompare(b.name));
  const usable = all.filter(eligible);
  const asked = connectionParam ? all.find((item) => item.id === connectionParam) : undefined;
  let unavailable = params.unavailable === '1' || (params.connection !== undefined && (!asked || !eligible(asked))) || (params.board !== undefined && !boardParam);
  const chosen = asked && eligible(asked) ? asked : usable[0];

  let boards: ExternalBoard[] = [];
  if (chosen) {
    const result = await getExternalBoards(chosen.id);
    if (!result.ok) {
      return (
        <>
          <LiveRegion scope="importBoard" connectionId={undefined} boardId={undefined} snapshot={null} />
          {header}
          <ApiErrorState error={result.error} />
        </>
      );
    }
    boards = [...result.data.items].sort((a, b) => a.name.localeCompare(b.name));
  }
  const board = boardParam && chosen?.id === connectionParam ? (boards.find((item) => item.id === boardParam) ?? null) : null;
  if (boardParam && !board) unavailable = true;
  const step: 1 | 2 | 3 = !board || unavailable ? 1 : params.step === '1' ? 1 : params.step === '3' ? 3 : 2;

  const failure = (status: string, code: string | null) =>
    status === 'error' && chosen ? firstSentence(failureSentence(code, { authType: chosen.authType, host: chosen.host })) : null;
  const snapshot =
    step === 3
      ? null
      : {
          step: step as 1 | 2,
          connections: usable.map((item) => ({ id: item.id, name: item.name, status: item.status, boardCount: item.boardCount })),
          board:
            step === 2 && board
              ? { id: board.id, syncStatus: board.syncStatus, itemCount: board.itemCount, failure: failure(board.syncStatus, board.syncDetail ? statusCodeOf({ statusCode: null, statusDetail: board.syncDetail }) : null) }
              : null,
        };

  return (
    <>
      {step === 3 ? null : (
        <LiveRegion scope="importBoard" connectionId={step === 2 ? chosen?.id : undefined} boardId={step === 2 ? board?.id : undefined} snapshot={snapshot} />
      )}
      {header}
      <ImportFlow
        step={step}
        connections={usable.map(toImportConnection)}
        hasServers={all.length > 0}
        hasBoardServers={all.some((item) => item.boardProvider !== 'none')}
        waiting={all.filter((item) => item.status === 'pending_auth' && importSupported(item.boardProvider)).map(toImportConnection)}
        connection={chosen ? toImportConnection(chosen) : null}
        boards={boards}
        board={board}
        unavailable={unavailable}
        fromMcp={fromMcp}
      />
    </>
  );
}
