'use client';

import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import type { ExternalBoard } from '@aico/shared';
import { Alert, Button, Label, Select } from '@aico/ui';
import { RelativeTime } from '@/components/environments/relative-time';
import { EmptyState } from '@/components/states/empty-state';
import { providerLabel, syncShort, tasksWord } from '@/lib/integrations/format';
import type { ImportConnection } from './import-flow';

const LINK = 'inline-block rounded-sm py-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
const UNAVAILABLE =
  'That board isn’t available. It may have been removed by a refresh, or it belongs to another organization. Choose a board below.';

function optionLabel(connection: ImportConnection): string {
  const suffix = connection.status === 'disabled' ? ' (disabled — last sync)' : connection.status === 'error' ? ' (connection failed — last sync)' : '';
  return `${connection.name} · ${providerLabel(connection.provider)}${suffix}`;
}

/**
 * Step 1, Source (§9): which server (only when there's a choice) and which board. Changing the server updates the URL
 * without moving focus; Continue without a board says so under the legend and focuses the first radio.
 */
export function SourceStep({
  connections,
  hasServers,
  hasBoardServers,
  waiting,
  connection,
  boards,
  initialBoardId,
  unavailable,
  onConnection,
  onContinue,
}: {
  connections: ImportConnection[];
  hasServers: boolean;
  hasBoardServers: boolean;
  waiting: ImportConnection[];
  connection: ImportConnection | null;
  boards: ExternalBoard[];
  initialBoardId: string | null;
  unavailable: boolean;
  onConnection: (id: string) => void;
  onContinue: (boardId: string) => void;
}) {
  const ids = useId();
  const [chosenId, setBoardId] = useState<string | null>(initialBoardId);
  const [error, setError] = useState(false);
  // Only a board in the list shown counts: a server change (or a refresh) swaps the list, and the old choice must not
  // be submitted while no radio is checked.
  const boardId = chosenId !== null && boards.some((board) => board.id === chosenId) ? chosenId : null;
  const fieldsetRef = useRef<HTMLFieldSetElement>(null);
  const note = unavailable ? (
    <Alert variant="warning" role="note">
      {UNAVAILABLE}
    </Alert>
  ) : null;

  if (!connection) {
    if (waiting.length > 0) {
      return (
        <div className="grid gap-3">
          {note}
          {waiting.map((item) => (
            <p key={item.id} className="text-sm">
              {item.name} is still connecting. Its boards appear here when it’s connected.{' '}
              <Link href={`/mcp/${item.id}`} className={LINK}>
                Open {item.name}
              </Link>
            </p>
          ))}
        </div>
      );
    }
    return (
      <div className="grid gap-3">
        {note}
        <EmptyState
          title="No task board connected"
          description={
            hasServers && !hasBoardServers
              ? 'Your MCP servers aren’t task boards this platform can import from. Connect ClickUp, Linear, Jira or GitHub Issues under MCP Servers.'
              : 'Connect ClickUp, Linear, Jira or GitHub Issues under MCP Servers. Their boards appear here once the connection works.'
          }
          action={
            <Button asChild>
              <Link href="/mcp">Go to MCP Servers</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const provider = providerLabel(connection.provider);
  const selectId = `${ids}-server`;
  const errorId = `${ids}-board-error`;
  return (
    <div className="grid gap-4">
      {note}
      {connections.length > 1 ? (
        <div className="grid gap-1.5 sm:w-80">
          <Label htmlFor={selectId}>Server</Label>
          <Select id={selectId} value={connection.id} onChange={(event) => {
              setBoardId(null);
              setError(false);
              onConnection(event.target.value);
            }}
          >
            {connections.map((item) => (
              <option key={item.id} value={item.id}>
                {optionLabel(item)}
              </option>
            ))}
          </Select>
        </div>
      ) : (
        <p className="text-sm">
          From {connection.name} ({provider}).{' '}
          <Link href={`/mcp/${connection.id}`} className={LINK}>
            Manage
          </Link>
        </p>
      )}
      {boards.length === 0 ? (
        connection.status === 'connecting' ? (
          <p className="text-sm">Looking for boards on {connection.name}…</p>
        ) : (
          <p className="text-sm">
            {provider} returned no boards for {connection.name}.{' '}
            <Link href={`/mcp/${connection.id}`} className={LINK}>
              Open {connection.name}
            </Link>
          </p>
        )
      ) : (
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!boardId) {
              setError(true);
              fieldsetRef.current?.querySelector<HTMLInputElement>('input[type="radio"]')?.focus();
              return;
            }
            onContinue(boardId);
          }}
        >
          <fieldset ref={fieldsetRef} className="grid gap-2" aria-describedby={error ? errorId : undefined}>
            <legend className="mb-1 text-sm font-medium">
              Board<span aria-hidden="true"> *</span>
            </legend>
            {error ? (
              <p id={errorId} className="text-xs text-destructive">
                Choose a board.
              </p>
            ) : null}
            {boards.map((board) => {
              const id = `${ids}-board-${board.id}`;
              const sync = syncShort(board);
              return (
                <div key={board.id} className="flex items-start gap-2">
                  <input
                    type="radio"
                    id={id}
                    name="board"
                    value={board.id}
                    checked={boardId === board.id}
                    onChange={() => {
                      setBoardId(board.id);
                      setError(false);
                    }}
                    aria-describedby={`${id}-meta`}
                    className="mt-1 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  />
                  <div className="grid min-w-0">
                    <Label htmlFor={id} className="py-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {board.name}
                    </Label>
                    <span id={`${id}-meta`} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {board.path ? `${board.path} · ` : ''}
                      {tasksWord(board.itemCount)} · {sync.label}
                      {sync.time ? (
                        <>
                          {' '}
                          <RelativeTime iso={sync.time} />
                        </>
                      ) : null}
                    </span>
                  </div>
                </div>
              );
            })}
          </fieldset>
          <Button type="submit" className="w-full sm:w-fit">
            Continue <span className="sr-only">to select tasks</span>
          </Button>
        </form>
      )}
    </div>
  );
}
