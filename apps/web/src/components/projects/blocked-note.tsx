import Link from 'next/link';
import type { ReactNode } from 'react';
import { AGENT_ROLE_LABELS, type ProjectTask } from '@aico/shared';
import { Alert } from '@aico/ui';
import { TaskLink } from './task-link';

const UNSATISFIABLE = new Set(['blocked', 'failed', 'cancelled']);

function joinNodes(nodes: ReactNode[]): ReactNode[] {
  return nodes.flatMap((node, index) => (index === 0 ? [node] : [index === nodes.length - 1 ? ' and ' : ', ', node]));
}

function quotedLink(task: ProjectTask) {
  return (
    <TaskLink key={task.id} taskId={task.id}>
      “{task.title}”
    </TaskLink>
  );
}

function reasonContent(task: ProjectTask, tasksById: ReadonlyMap<string, ProjectTask>, manage: boolean): ReactNode {
  const role = AGENT_ROLE_LABELS[task.assigneeRole];
  const agentName = task.assignee?.name ?? 'The assigned agent';
  switch (task.blockedReason) {
    case 'role_not_runnable_until_phase_3':
      return `${role} agents don’t run yet. In this version only the CEO and Business Analyst do work; ${role} tasks start in Phase 3. The task is kept so you can see the CEO’s full plan.`;
    case 'no_eligible_agent':
      return (
        <>
          No Business Analyst agent was available when this task was created: none is registered, or each one is disabled, suspended or archived.{' '}
          {manage ? (
            <>
              <Link href="/organization/agents/new" className="underline underline-offset-4">
                Register an agent
              </Link>
              . Registering one now doesn’t restart this task; resuming blocked tasks arrives in Phase 2B.
            </>
          ) : (
            'An owner or admin can register one.'
          )}
        </>
      );
    case 'dependency_not_satisfiable': {
      const dependencies = task.dependsOnTaskIds.map((id) => tasksById.get(id)).filter((t): t is ProjectTask => t !== undefined);
      const stuck = dependencies.filter((t) => UNSATISFIABLE.has(t.status));
      const shown = stuck.length > 0 ? stuck : dependencies;
      if (shown.length === 0) return 'This task depends on a task that can’t finish, so it can’t start.';
      if (shown.length === 1 && shown[0]) {
        return (
          <>
            This task depends on {quotedLink(shown[0])}, which {shown[0].status === 'failed' ? 'failed' : 'is blocked'}, so it can’t start.
          </>
        );
      }
      return <>This task depends on {joinNodes(shown.map(quotedLink))}, which can’t finish, so it can’t start.</>;
    }
    case 'agent_unavailable':
      return task.assignee?.archived ? (
        `${agentName} was archived before this task started.`
      ) : (
        <>
          {agentName} was disabled or suspended before this task started.
          {manage ? ' Re-enabling the agent doesn’t restart this task; resuming blocked tasks arrives in Phase 2B.' : null}
        </>
      );
    case 'budget_exceeded':
      return (
        <>
          {agentName} reached a budget limit (daily cost or tokens per run), so the run was stopped and the agent was suspended. Its output was not
          used.
          {task.assignee ? (
            <>
              {' '}
              <Link href={`/organization/agents/${task.assignee.id}`} className="underline underline-offset-4">
                Review {task.assignee.name}
              </Link>
              .
            </>
          ) : null}
          {manage ? ' Resuming this task arrives in Phase 2B.' : null}
        </>
      );
    default:
      return 'This task can’t run.';
  }
}

/** A static note (role="note", never a live region) so polling refreshes don't re-announce it. */
export function BlockedNote({ task, tasksById, manage }: { task: ProjectTask; tasksById: ReadonlyMap<string, ProjectTask>; manage: boolean }) {
  return (
    <Alert variant="warning" role="note" title="Why it’s blocked" className="[overflow-wrap:anywhere]">
      {reasonContent(task, tasksById, manage)}
    </Alert>
  );
}
