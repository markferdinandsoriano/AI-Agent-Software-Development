'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import type { BoardProvider, ExternalBoard, McpAuthType, McpConnectionStatus } from '@aico/shared';
import { CLEARED_NOTE, readBoard, setBoardNotice, useImportBoard } from '@/lib/import/store';
import { ReviewStep } from './review-step';
import { SelectStep } from './select-step';
import { SourceStep } from './source-step';

export interface ImportConnection {
  id: string;
  name: string;
  provider: BoardProvider;
  status: McpConnectionStatus;
  authType: McpAuthType;
  host: string;
  boardCount: number;
}

export type Step = 1 | 2 | 3;
export const STEP_NAMES: Record<Step, string> = { 1: 'Source', 2: 'Select tasks', 3: 'Review' };
const STEP_HEADINGS: Record<Step, string> = { 1: 'Choose a board', 2: 'Select tasks', 3: 'Review and create' };
export const STEP_HEADING_ID = 'step-heading';

export function importHref(target: { connection?: string | null; board?: string | null; step?: Step; unavailable?: boolean }, fromMcp: boolean): string {
  const query = new URLSearchParams();
  if (target.connection) query.set('connection', target.connection);
  if (target.board) query.set('board', target.board);
  if (target.step) query.set('step', String(target.step));
  if (fromMcp) query.set('from', 'mcp');
  if (target.unavailable) query.set('unavailable', '1');
  const search = query.toString();
  return search ? `/tasks/import?${search}` : '/tasks/import';
}

/** §8.2 item 4: a numbered list, not a progress bar; on phones one line (M-12). */
function Stepper({ step, hrefFor }: { step: Step; hrefFor: (step: Step) => string }) {
  return (
    <nav aria-label="Import steps" className="border-b border-border pb-3">
      <p className="text-sm font-medium sm:hidden">
        Step {step} of 3: {STEP_NAMES[step]}
      </p>
      <ol className="hidden flex-wrap gap-x-6 gap-y-1 text-sm sm:flex">
        {([1, 2, 3] as const).map((item) => (
          <li key={item}>
            {item === step ? (
              <span aria-current="step" className="font-medium">
                {item} {STEP_NAMES[item]}
              </span>
            ) : item < step ? (
              <Link href={hrefFor(item)} className="inline-block rounded-sm py-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                {item} {STEP_NAMES[item]}
                <span className="sr-only">, completed</span>
              </Link>
            ) : (
              <span className="text-muted-foreground">
                {item} {STEP_NAMES[item]}
                <span className="sr-only">, not started</span>
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/**
 * The import frame (§8): stepper, step heading and the step. The selection lives in a per-board store above the steps,
 * so Back, Forward, the stepper and live refreshes keep it. Every step change moves focus to the step heading and
 * updates the document title (§8.3).
 */
export function ImportFlow({
  step,
  connections,
  hasServers,
  hasBoardServers,
  waiting,
  connection,
  boards,
  board,
  unavailable,
  fromMcp,
}: {
  step: Step;
  connections: ImportConnection[];
  hasServers: boolean;
  hasBoardServers: boolean;
  waiting: ImportConnection[];
  connection: ImportConnection | null;
  boards: ExternalBoard[];
  board: ExternalBoard | null;
  unavailable: boolean;
  fromMcp: boolean;
}) {
  const router = useRouter();
  const { selection } = useImportBoard(board?.id ?? null);
  const hrefFor = (target: Step, boardId = board?.id ?? null, connectionId = connection?.id ?? null) =>
    importHref({ connection: connectionId, board: target === 1 ? (boardId ?? null) : boardId, step: target }, fromMcp);

  // §8.1: step 3 without a selection (a reload, a shared link) falls back to step 2 with a note.
  const shownStep: Step = step === 3 && selection.size === 0 ? 2 : step;
  useEffect(() => {
    if (step === 3 && board && readBoard(board.id).ids.length === 0) {
      setBoardNotice(board.id, CLEARED_NOTE);
      router.replace(importHref({ connection: connection?.id, board: board.id, step: 2 }, fromMcp), { scroll: false });
    }
  }, [step, board, connection, fromMcp, router]);

  const previous = useRef<Step | null>(null);
  useEffect(() => {
    document.title = `Import tasks: step ${shownStep} of 3, ${STEP_NAMES[shownStep]}`;
    if (previous.current !== null && previous.current !== shownStep) document.getElementById(STEP_HEADING_ID)?.focus();
    previous.current = shownStep;
  }, [shownStep]);

  return (
    <div className="grid gap-4">
      <Stepper step={shownStep} hrefFor={(target) => hrefFor(target)} />
      <h2 id={STEP_HEADING_ID} tabIndex={-1} className="scroll-mt-20 rounded-sm text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        {STEP_HEADINGS[shownStep]}
      </h2>
      {shownStep === 1 || !board || !connection ? (
        <SourceStep
          connections={connections}
          hasServers={hasServers}
          hasBoardServers={hasBoardServers}
          waiting={waiting}
          connection={connection}
          boards={boards}
          initialBoardId={board?.id ?? null}
          unavailable={unavailable}
          onConnection={(id) => router.replace(importHref({ connection: id }, fromMcp), { scroll: false })}
          onContinue={(boardId) => router.push(hrefFor(2, boardId))}
        />
      ) : shownStep === 2 ? (
        <SelectStep connection={connection} board={board} onBack={() => router.push(hrefFor(1))} onContinue={() => router.push(hrefFor(3))} />
      ) : (
        <ReviewStep
          connection={connection}
          board={board}
          onChangeSelection={() => router.push(hrefFor(2))}
          onBoardGone={() => router.push(importHref({ unavailable: true }, fromMcp))}
        />
      )}
    </div>
  );
}
