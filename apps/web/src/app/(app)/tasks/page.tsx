import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { AGENT_ROLES, TASK_STATUSES } from '@aico/shared';
import { Button } from '@aico/ui';
import { LiveLine } from '@/components/live/live-line';
import { RefreshAt } from '@/components/live/live-events';
import { LiveRegion } from '@/components/live/live-region';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { BoardFilters, type Option } from '@/components/tasks/board-filters';
import { TaskBoard } from '@/components/tasks/task-board';
import { getProjectOptions, loadBoard } from '@/lib/data/live-pages';
import { getOrganizationSettings, loadAllAgents } from '@/lib/data/organization';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';
import { waitingKey } from '@/lib/usage/format';
import { earliestFuture, TASK_RESET_OFFSET_MS } from '@/lib/usage/schedule';
import { agentGroups } from '@/lib/tasks/agent-options';
import { BOARD_COLUMNS, initialPhoneColumn, parseColumn } from '@/lib/tasks/board';

export const metadata: Metadata = { title: 'Task Board' };

const TITLE = 'Task Board';
const DESCRIPTION = 'Every task in your organization, grouped by status. Open a card to see the task in its project.';

type Props = { searchParams: Promise<{ projectId?: string; agentId?: string; assigneeRole?: string; column?: string }> };

export default async function TaskBoardPage({ searchParams }: Props) {
  const params = await searchParams;
  const projectId = z.uuid().safeParse(params.projectId);
  const agentId = z.uuid().safeParse(params.agentId);
  const assigneeRole = z.enum(AGENT_ROLES).safeParse(params.assigneeRole);
  const filters = {
    projectId: projectId.success ? projectId.data : undefined,
    agentId: agentId.success ? agentId.data : undefined,
    assigneeRole: assigneeRole.success ? assigneeRole.data : undefined,
  };
  const [me, board, projects, agents, settings] = await Promise.all([getMe(), loadBoard(filters), getProjectOptions(), loadAllAgents(), getOrganizationSettings()]);
  if (!board.ok) {
    return (
      <>
        <LiveRegion scope="tasks" snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={board.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const { columns, counts } = board.data;
  const items = BOARD_COLUMNS.flatMap((column) => columns[column.key]);
  const snapshot = {
    cards: BOARD_COLUMNS.flatMap((column) => columns[column.key].map((task) => ({ id: task.id, title: task.title, column: column.key, waiting: waitingKey(task.waitingFor) }))),
  };
  const renderedAt = new Date();
  // Phase 7 ux §2.3: one refresh after the earliest reset a waiting card shows (no event is sent at a reset).
  const nextReset = earliestFuture(items.flatMap((task) => [task.waitingFor?.resetsAt, task.release?.waitingFor?.resetsAt]), renderedAt);
  const total = TASK_STATUSES.reduce((sum, status) => sum + counts[status], 0);
  const filtered = Boolean(filters.projectId || filters.agentId || filters.assigneeRole);
  // A filter change replaces the cards on purpose: announce the result, not "new tasks".
  const reset = {
    resetKey: `${filters.projectId ?? ''}|${filters.agentId ?? ''}|${filters.assigneeRole ?? ''}`,
    resetMessage: total === 0 ? 'No tasks match these filters.' : `${total} ${total === 1 ? 'task' : 'tasks'}.`,
  };

  if (total === 0 && !filtered) {
    return (
      <>
        <LiveRegion scope="tasks" snapshot={snapshot} {...reset} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <LiveLine className="-mt-4 mb-4" />
        <EmptyState
          title="No tasks yet"
          description={
            manage
              ? 'Tasks appear here when the CEO agent plans a project. Start one from a brief, or import tasks you already track in ClickUp, Linear, Jira or GitHub Issues.'
              : 'Tasks appear here when an owner or admin starts a project and the CEO agent plans it.'
          }
          action={
            manage ? (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button asChild>
                  <Link href="/projects/new">New project</Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/tasks/import">Import from a task board</Link>
                </Button>
              </div>
            ) : undefined
          }
        />
      </>
    );
  }

  const projectOptions: Option[] = projects.ok ? projects.data.items.map((project) => ({ id: project.id, label: project.name })) : [];
  if (filters.projectId && !projectOptions.some((option) => option.id === filters.projectId)) {
    projectOptions.unshift({ id: filters.projectId, label: items[0]?.projectName ?? 'Selected project' });
  }
  const groups = agentGroups(agents.ok ? agents.data.agents : [], items);
  if (filters.agentId && !groups.some((group) => group.agents.some((agent) => agent.id === filters.agentId))) {
    groups.push({ department: 'Other agents', agents: [{ id: filters.agentId, label: 'Selected agent' }] });
  }

  return (
    <>
      <LiveRegion scope="tasks" snapshot={snapshot} {...reset} />
      <RefreshAt at={nextReset} offsetMs={TASK_RESET_OFFSET_MS} />
      <PageHeader
        title={TITLE}
        description={DESCRIPTION}
        actions={
          manage ? (
            <Button asChild variant="outline">
              <Link href="/tasks/import">Import tasks</Link>
            </Button>
          ) : undefined
        }
      />
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        <BoardFilters projects={projectOptions} agentGroups={groups} projectId={filters.projectId ?? ''}
          agentId={filters.agentId ?? ''}
          assigneeRole={filters.assigneeRole ?? ''}
        />
        {total === 0 ? (
          <p className="text-sm text-muted-foreground">
            No tasks match these filters.{' '}
            <Link href="/tasks" className="underline underline-offset-4">
              Clear filters
            </Link>
          </p>
        ) : null}
        <TaskBoard
          columns={columns}
          counts={counts}
          initialColumn={parseColumn(params.column) ?? initialPhoneColumn(counts)}
          freezeActive={settings.ok ? settings.data.releasePolicy.freeze.active : false}
          renderedAt={renderedAt.toISOString()}
        />
      </div>
    </>
  );
}
