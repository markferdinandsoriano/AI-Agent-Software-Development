import Link from 'next/link';
import type { ReactNode } from 'react';
import { AGENT_ROLE_LABELS, isEngineeringRunnableRole, isPlanningRole, type ProjectTask } from '@aico/shared';
import { phaseForRole } from '@/lib/artifacts/format';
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

const PHASE_5_WORDS: Partial<Record<ProjectTask['assigneeRole'], string>> = { SECURITY: 'Security', QA: 'QA' };

/**
 * `dependency_not_runnable_until_phase_5` (Phase 4 ux §8.1): the task waits on Security or QA work that runs in Phase 5.
 * The titles link to the tasks.
 */
export function phase5DependencyContent(task: ProjectTask, tasksById: ReadonlyMap<string, ProjectTask>): ReactNode {
  const later = task.dependsOnTaskIds
    .map((id) => tasksById.get(id))
    .filter((t): t is ProjectTask => t !== undefined && t.status === 'blocked' && (t.blockedReason === 'role_not_runnable_until_phase_5' || t.blockedReason === 'dependency_not_runnable_until_phase_5'));
  const tail = 'It’s kept so you can see the full plan, and it doesn’t stop the project from completing.';
  if (later.length === 1 && later[0]) {
    const word = PHASE_5_WORDS[later[0].assigneeRole];
    return (
      <>
        This task depends on {quotedLink(later[0])}, {word ? `a ${word} task that runs in Phase 5` : 'a task that runs in Phase 5'}, so it can’t start in
        this phase. {tail}
      </>
    );
  }
  if (later.length > 1) return <>This task depends on {joinNodes(later.map(quotedLink))}, which run in Phase 5, so it can’t start in this phase. {tail}</>;
  return `This task depends on a task that runs in Phase 5, so it can’t start in this phase. ${tail}`;
}

function reasonContent(task: ProjectTask, tasksById: ReadonlyMap<string, ProjectTask>, manage: boolean): ReactNode {
  const role = AGENT_ROLE_LABELS[task.assigneeRole];
  const agentName = task.assignee?.name ?? 'The assigned agent';
  switch (task.blockedReason) {
    case 'dependency_not_runnable_until_phase_5':
      return phase5DependencyContent(task, tasksById);
    case 'role_not_runnable_until_phase_4':
      // Legacy rows (A-3): recorded before UI/UX, frontend and backend agents ran.
      return `This task was recorded when ${role} agents couldn’t run yet. It won’t start on its own. ${role} agents run now, so a new project can include this work.`;
    case 'role_not_runnable_until_phase_5': {
      return `${role} agents don’t run yet. Planning and engineering agents (Business Analyst, Product Manager, Engineering Team Lead, UI/UX, Frontend and Backend) run now; ${role} tasks start in Phase 5. The task is kept so you can see the full plan.`;
    }
    case 'role_not_runnable_until_phase_3': {
      // Rows recorded in Phase 2, before these roles could run.
      const phase = phaseForRole(task.assigneeRole);
      const next = isPlanningRole(task.assigneeRole) || isEngineeringRunnableRole(task.assigneeRole)
        ? ` ${role} agents run now, so a new project can include this work.`
        : phase
          ? ` ${role} tasks start in Phase ${phase}.`
          : '';
      return `This task was recorded when ${role} agents couldn’t run yet. It won’t start on its own.${next}`;
    }
    case 'no_eligible_agent':
      return (
        <>
          No {role} agent was available when this task was created: none is registered, or each one is disabled, suspended or archived.{' '}
          {manage ? (
            <>
              <Link href="/organization/agents/new" className="underline underline-offset-4">
                Register an agent
              </Link>
              . This task can’t be retried. Register an agent, then start a new project.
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
      if (shown.length === 0) return 'This task depends on a task that can’t finish, so it can’t start. If that task is retried, this one is reopened.';
      if (shown.length === 1 && shown[0]) {
        return (
          <>
            This task depends on {quotedLink(shown[0])}, which {shown[0].status === 'failed' ? 'failed' : 'is blocked'}, so it can’t start. If that
            task is retried, this one is reopened.
          </>
        );
      }
      return <>This task depends on {joinNodes(shown.map(quotedLink))}, which can’t finish, so it can’t start. If that task is retried, this one is reopened.</>;
    }
    case 'agent_unavailable':
      return task.assignee?.archived ? (
        `${agentName} was archived before this task started.`
      ) : (
        <>
          {agentName} was disabled or suspended before this task started.
          {manage ? ' Re-enable the agent, then retry this task.' : null}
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
        </>
      );
    case 'org_budget_exceeded':
      return (
        <>
          The organization reached its daily cost limit before this task could run, so no model call was made. The limit resets at 00:00 UTC.
          {manage ? (
            <>
              {' '}
              The owner can raise the limit on{' '}
              <Link href="/budget" className="underline underline-offset-4">
                Budget and Usage
              </Link>
              .
            </>
          ) : null}
        </>
      );
    default:
      return 'This task can’t run.';
  }
}

/** A static note (role="note", never a live region) so live refreshes don't re-announce it. */
export function BlockedNote({ task, tasksById, manage }: { task: ProjectTask; tasksById: ReadonlyMap<string, ProjectTask>; manage: boolean }) {
  return (
    <Alert variant="warning" role="note" title="Why it’s blocked" className="[overflow-wrap:anywhere]">
      {reasonContent(task, tasksById, manage)}
    </Alert>
  );
}
