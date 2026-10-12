'use client';

import { releaseCardLine } from '@/lib/tasks/release-line';
import { waitingSentence } from '@/lib/usage/format';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useId, useState } from 'react';
import { AGENT_ROLE_LABELS, type BoardTask, isEngineeringRunnableRole, type TaskStatusCounts } from '@aico/shared';
import { Badge, cn, Label, Select } from '@aico/ui';
import { ImportedIcon } from '@/components/projects/project-source-chip';
import { TaskStatusBadge } from '@/components/projects/status-badges';
import { formatDateTime } from '@/lib/format';
import { useMediaQuery } from '@/lib/use-media-query';
import { taskAnchorId } from '@/lib/projects/format';
import { mergeShort } from '@/lib/repositories/format';
import { BOARD_COLUMNS, type BoardColumn, type BoardColumnKey, blockedShortLabel, CARDS_PER_COLUMN, columnCount } from '@/lib/tasks/board';

/** Engineering tasks wait for the technical plan; fallback when `approvalKind` is absent (Phase 4 ux §12). */
function waitsForTechnicalPlan(task: BoardTask): boolean {
  return task.approvalKind ? task.approvalKind === 'technical_plan' : isEngineeringRunnableRole(task.assigneeRole);
}

function ColumnLine({ column, task, freezeActive, now }: { column: BoardColumnKey; task: BoardTask; freezeActive: boolean; now: Date }) {
  const release = releaseCardLine(task, column, { freezeActive });
  if (release) return <p className="text-sm">{release}</p>;
  const pr = task.latestPullRequest;
  switch (column) {
    case 'queued':
      // Phase 7 ux §7.1 (AC-40): no new status or column; the card stays in Queued and says what it waits for.
      return task.waitingFor ? <p className="text-sm [overflow-wrap:anywhere]">{waitingSentence(task.waitingFor, now)}</p> : null;
    case 'running': {
      const attempt = Math.max(task.attempts, 1);
      return (
        <p className="text-sm tabular-nums">
          Attempt {attempt}
          {attempt <= task.maxAttempts ? ` of ${task.maxAttempts}` : ''}
          {pr ? ` · PR #${pr.number}: ${mergeShort(pr.mergeState, pr.baseBranch)}` : null}
        </p>
      );
    }
    case 'blocked':
      return <p className="text-sm">{blockedShortLabel(task.blockedReason)}</p>;
    case 'done':
      if (pr?.mergeState === 'merged') return <p className="text-sm tabular-nums">Merged as PR #{pr.number}</p>;
      // A SECURITY or QA result with no change (Phase 5 ux §14) succeeds without a pull request.
      return (task.assigneeRole === 'SECURITY' || task.assigneeRole === 'QA') && !pr && task.attempts > 0 ? (
        <p className="text-sm">Finished without a change</p>
      ) : null;
    case 'failed':
      return (
        <p className="flex flex-wrap items-center gap-1.5 text-sm">
          <TaskStatusBadge status={task.status} />
          {task.blockedReason === 'plan_rejected' ? <span>Plan rejected</span> : null}
          {pr && pr.mergeState.startsWith('closed') ? <span className="tabular-nums">PR #{pr.number} closed</span> : null}
        </p>
      );
    case 'awaiting':
      if (task.approvalKind === 'quality_gate' || pr?.mergeState === 'awaiting_decision') return <p className="text-sm">Quality gate waiting for a decision</p>;
      return <p className="text-sm">{waitsForTechnicalPlan(task) ? 'Technical plan waiting for approval' : 'Plan waiting for approval'}</p>;
    default:
      return null;
  }
}

function Card({ task, column, freezeActive, now }: { task: BoardTask; column: BoardColumnKey; freezeActive: boolean; now: Date }) {
  const titleId = `board-${task.id}-title`;
  return (
    <li>
      <article aria-labelledby={titleId} className="grid gap-1.5 rounded-md border border-border bg-card p-3">
        <h3 id={titleId} className="text-sm font-medium">
          <Link
            href={`/projects/${task.projectId}#${taskAnchorId(task.id)}`}
            className="line-clamp-3 block rounded-sm py-0.5 underline-offset-4 [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {task.title}
          </Link>
        </h3>
        <p className="truncate text-xs text-muted-foreground" title={task.projectName}>
          {task.projectName}
        </p>
        <p className="flex flex-wrap gap-x-1.5 text-xs text-muted-foreground">
          <span>{AGENT_ROLE_LABELS[task.assigneeRole]}</span>
          {task.kind === 'release' ? <Badge variant="outline">Release</Badge> : null}
          <span aria-hidden="true">·</span>
          <span className="[overflow-wrap:anywhere]">{task.assignee?.name ?? 'Unassigned'}</span>
          <ImportedIcon provider={task.projectSource} />
        </p>
        <ColumnLine column={column} task={task} freezeActive={freezeActive} now={now} />
        <p className="text-xs text-muted-foreground">
          Updated <time dateTime={task.updatedAt}>{formatDateTime(task.updatedAt)}</time>
        </p>
      </article>
    </li>
  );
}

function Column({ column, tasks, count, shown, freezeActive, now }: { column: BoardColumn; tasks: BoardTask[]; count: number; shown: boolean; freezeActive: boolean; now: Date }) {
  const headingId = `board-column-${column.key}`;
  return (
    <section
      aria-labelledby={headingId}
      className={cn('min-w-0 flex-col gap-3 rounded-lg border border-border p-3 md:flex md:w-72 md:shrink-0', shown ? 'flex' : 'hidden')}
    >
      <h2 id={headingId} aria-label={`${column.label}, ${count} ${count === 1 ? 'task' : 'tasks'}`} className="flex items-center gap-2 text-sm font-semibold">
        <span>{column.label}</span>
        <Badge variant="neutral" className="tabular-nums">
          {count}
        </Badge>
      </h2>
      {tasks.length === 0 ? (
        <p className="text-sm text-muted-foreground">No tasks.</p>
      ) : (
        <ol className="grid gap-2">
          {tasks.map((task) => (
            <Card key={task.id} task={task} column={column.key} freezeActive={freezeActive} now={now} />
          ))}
        </ol>
      )}
      {count > CARDS_PER_COLUMN ? (
        <p className="text-xs text-muted-foreground">
          Showing the newest {CARDS_PER_COLUMN} of {count}. Filter by project, agent or role to see others.
        </p>
      ) : null}
    </section>
  );
}

/**
 * The seven status columns. At `md` and up they sit in a horizontally scrollable, focusable region; below `md` a
 * "Column" select shows one column at a time (REQ-32). The chosen column is kept in `?column=` and never changed by a
 * live refresh (U-4).
 */
export function TaskBoard({
  columns,
  counts,
  initialColumn,
  freezeActive = false,
  renderedAt,
}: {
  columns: Record<BoardColumnKey, BoardTask[]>;
  counts: TaskStatusCounts;
  initialColumn: BoardColumnKey;
  /** Phase 6: the live freeze tells the two waiting-for-window phases apart (§1.2). */
  freezeActive?: boolean;
  /** Phase 7: the server's clock, so a waiting card's reset reads the same on the server and after hydration. */
  renderedAt?: string;
}) {
  const now = renderedAt ? new Date(renderedAt) : new Date();
  const [chosen, setChosen] = useState(initialColumn);
  const selectId = useId();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // Only at md and up does the board scroll sideways; on phones it is neither a tab stop nor a region.
  const wide = useMediaQuery('(min-width: 768px)');
  const scrollRegion = wide ? ({ role: 'region', 'aria-label': 'Task board', tabIndex: 0 } as const) : {};
  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5 md:hidden">
        <Label htmlFor={selectId}>Column</Label>
        <Select
          id={selectId}
          value={chosen}
          onChange={(event) => {
            const key = event.target.value as BoardColumnKey;
            setChosen(key);
            const next = new URLSearchParams(searchParams.toString());
            next.set('column', key);
            router.replace(`${pathname}?${next.toString()}`, { scroll: false });
          }}
        >
          {BOARD_COLUMNS.map((column) => (
            <option key={column.key} value={column.key}>
              {column.label} ({columnCount(counts, column)})
            </option>
          ))}
        </Select>
      </div>
      <div
        {...scrollRegion}
        className="grid gap-4 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:flex md:items-start md:overflow-x-auto md:pb-2"
      >
        {BOARD_COLUMNS.map((column) => (
          <Column key={column.key} column={column} tasks={columns[column.key]} count={columnCount(counts, column)} shown={column.key === chosen} freezeActive={freezeActive} now={now} />
        ))}
      </div>
    </div>
  );
}
