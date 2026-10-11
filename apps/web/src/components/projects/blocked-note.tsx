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

/** True when the task's parent is an Engineering Team Lead task: the Phase 5 retry extension applies (A-10). */
export const isEngineeringLeadChild = (task: Pick<ProjectTask, 'parentRole'>): boolean => task.parentRole === 'ENGINEERING_LEAD';

/** The orchestrator-added test plan task (Phase 5 A-12): by its output schema or its key. */
export const isTestPlanProjectTask = (task: Pick<ProjectTask, 'outputSchemaId' | 'delegationKey' | 'assigneeRole'>): boolean =>
  task.outputSchemaId === 'qa.test_plan' || (task.assigneeRole === 'QA' && task.delegationKey !== null && /^qa-test-plan(-\d+)?$/.test(task.delegationKey));

function laterDependencies(task: ProjectTask, tasksById: ReadonlyMap<string, ProjectTask>): ProjectTask[] {
  return task.dependsOnTaskIds
    .map((id) => tasksById.get(id))
    .filter((t): t is ProjectTask => t !== undefined && t.status !== 'succeeded');
}

/**
 * `dependency_not_runnable_until_phase_5` (Phase 5 ux §10.2): the task waits on a task recorded before its role could
 * run. When every dependency has since succeeded, it can be retried.
 */
export function phase5DependencyContent(task: ProjectTask, tasksById: ReadonlyMap<string, ProjectTask>): ReactNode {
  const waiting = laterDependencies(task, tasksById);
  if (waiting.length === 0) return 'The task it waited on has finished. Retry this task to run it.';
  const first = waiting[0] as ProjectTask;
  const role = AGENT_ROLE_LABELS[first.assigneeRole];
  return (
    <>
      This task waits on {joinNodes(waiting.map(quotedLink))}, recorded before {role} agents could run. Retry {quotedLink(first)} first; this task reopens
      when you do.
    </>
  );
}

const REVIEWER_WORDS = 'Security or QA';

function reasonContent(task: ProjectTask, tasksById: ReadonlyMap<string, ProjectTask>, manage: boolean, failureDetail: string | null): ReactNode {
  const role = AGENT_ROLE_LABELS[task.assigneeRole];
  const agentName = task.assignee?.name ?? 'The assigned agent';
  const engineering = isEngineeringLeadChild(task);
  switch (task.blockedReason) {
    case 'dependency_not_runnable_until_phase_5':
      return phase5DependencyContent(task, tasksById);
    case 'role_not_runnable_until_phase_4':
      // Legacy rows (A-3): recorded before UI/UX, frontend and backend agents ran.
      return `This task was recorded when ${role} agents couldn’t run yet. It won’t start on its own. ${role} agents run now, so a new project can include this work.`;
    case 'role_not_runnable_until_phase_5':
      if (!engineering) {
        return `This task was delegated by the CEO before ${role} agents could run, so it can’t be retried. Security and QA work now comes from technical plans and automatic reviews.`;
      }
      return manage
        ? `This task was recorded before ${role} agents could run. They run now: retry it to run it with an available ${role} agent. Tasks waiting on it reopen when it’s retried.`
        : `This task was recorded before ${role} agents could run.`;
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
      if (isTestPlanProjectTask(task)) {
        return (
          <>
            No QA agent was available, so the test plan couldn’t be written, and every frontend, backend, security and QA task waits on it.{' '}
            {manage ? (
              <>
                Register a QA agent, then retry this task: the tasks waiting on it reopen.{' '}
                <Link href="/organization/agents/new" className="underline underline-offset-4">
                  Register a QA agent
                </Link>
              </>
            ) : (
              'An owner or admin can register a QA agent and retry it.'
            )}
          </>
        );
      }
      if (engineering) {
        return manage ? (
          <>
            No {role} agent was available when this task was created. Register or enable one, then retry this task; it’s assigned to an available {role}{' '}
            agent.{' '}
            <Link href="/organization/agents/new" className="underline underline-offset-4">
              Register an agent
            </Link>
          </>
        ) : (
          `No ${role} agent was available when this task was created.`
        );
      }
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
      if (failureDetail === 'review_unavailable') {
        const lead = `No enabled ${REVIEWER_WORDS} agent could review this task’s change, so the run stopped before any model call.`;
        return manage ? (
          <>
            {lead} Register or enable one, then retry this task.{' '}
            <Link href="/organization" className="underline underline-offset-4">
              Open Organization
            </Link>
          </>
        ) : (
          lead
        );
      }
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

/**
 * A static note (role="note", never a live region) so live refreshes don't re-announce it. `failureDetail` is the
 * task's latest run's, which tells a missing reviewer apart from a disabled assignee (Phase 5 ux §10.2).
 */
export function BlockedNote({
  task,
  tasksById,
  manage,
  failureDetail = null,
}: {
  task: ProjectTask;
  tasksById: ReadonlyMap<string, ProjectTask>;
  manage: boolean;
  failureDetail?: string | null;
}) {
  return (
    <Alert variant="warning" role="note" title="Why it’s blocked" className="[overflow-wrap:anywhere]">
      {reasonContent(task, tasksById, manage, failureDetail)}
    </Alert>
  );
}
