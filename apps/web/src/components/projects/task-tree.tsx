import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { AGENT_ROLE_LABELS, isTerminalTaskStatus, type ProjectDetail, type ProjectRun, type ProjectTask } from '@aico/shared';
import { Badge } from '@aico/ui';
import type { RefContext } from '@/components/artifacts/ref-list';
import { artifactRefLabel, projectEngineeringIntro } from '@/lib/artifacts/format';
import { WaitingNote } from '@/components/usage/waiting-note';
import { apiEquivalentLine, runCostItems, taskAnchorId } from '@/lib/projects/format';
import { BlockedNote, isTestPlanProjectTask } from './blocked-note';
import { EngineeringTaskBlock } from './engineering-task';
import { ReleaseBlock } from './release-block';
import { isReleaseFixTask, isReleaseTask } from '@/lib/projects/release-block';
import type { PhaseContext } from '@/lib/releases/format';
import { RunHistory } from './run-history';
import { TaskStatusBadge } from './status-badges';
import { retryView } from '@/lib/projects/retry';
import { RetryTask } from './retry-task';
import { TaskLink } from './task-link';
import { TaskOutputDisclosure } from './task-output-disclosure';

const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';
const MAX_INDENTED_DEPTH = 3;

interface TreeContext {
  tasksById: ReadonlyMap<string, ProjectTask>;
  childrenOf: ReadonlyMap<string, ProjectTask[]>;
  runsOf: ReadonlyMap<string, ProjectRun[]>;
  manage: boolean;
  projectId: string;
  projectStatus: string;
  pendingApprovalId: string | null;
  /** Every artifact in the project: "Traces to" ids resolve against the requirements and backlog (ux spec §6.3). */
  refs: RefContext;
  runs: readonly ProjectRun[];
  /** Phase 6: the live freeze, next window and capacity for the release block's phase sentences. */
  phase: PhaseContext;
  /** ADR 0020: the project's repository (target branch, GitHub owner) for failure and merge copy. */
  repository: ProjectDetail['repository'];
}

const LINK = 'inline-block py-0.5 underline underline-offset-4';

function joinLinks(tasks: readonly ProjectTask[]): ReactNode {
  return tasks.map((task, index) => (
    <Fragment key={task.id}>
      {index > 0 ? ', ' : null}
      <TaskLink taskId={task.id}>“{task.title}”</TaskLink>
    </Fragment>
  ));
}

function StatusLine({ task, ctx }: { task: ProjectTask; ctx: TreeContext }) {
  switch (task.status) {
    case 'pending': {
      const waiting = task.dependsOnTaskIds
        .map((id) => ctx.tasksById.get(id))
        .filter((t): t is ProjectTask => t !== undefined && t.status !== 'succeeded');
      return waiting.length > 0 ? <p className="text-sm">Waiting for: {joinLinks(waiting)}.</p> : <p className="text-sm">Waiting to start.</p>;
    }
    case 'queued':
      if (task.waitingFor) return <WaitingNote waitingFor={task.waitingFor} manage={ctx.manage} />;
      return <p className="text-sm">Queued. It starts when the worker picks it up.</p>;
    case 'running': {
      // A shutdown requeue refunds the job attempt but the task's attempt number keeps counting, so it can exceed the
      // maximum; then "of {max}" would be false and is dropped.
      const attempt = Math.max(task.attempts, 1);
      return (
        <p className="text-sm">
          Running — attempt {attempt}
          {attempt <= task.maxAttempts ? ` of ${task.maxAttempts}` : ''}.
        </p>
      );
    }
    case 'awaiting_approval':
      return (
        <p className="text-sm">
          Waiting for the plan to be approved.{' '}
          <Link href={ctx.pendingApprovalId ? `/approvals#approval-${ctx.pendingApprovalId}` : '/approvals'} className={LINK}>
            Review the plan
          </Link>
        </p>
      );
    case 'cancelled':
      return task.blockedReason === 'plan_rejected' ? (
        <p className="text-sm">
          Not run: the CEO’s plan was rejected.{' '}
          <Link href="/approvals" className={LINK}>
            See the decision
          </Link>
        </p>
      ) : (
        <p className="text-sm">Not run: the project was cancelled.</p>
      );
    case 'failed':
      return (
        <p className="text-sm">
          Failed after {task.attempts} {task.attempts === 1 ? 'attempt' : 'attempts'}.
        </p>
      );
    case 'blocked':
      return <BlockedNote task={task} tasksById={ctx.tasksById} manage={ctx.manage} />;
    default:
      return null;
  }
}

function Assignee({ task }: { task: ProjectTask }) {
  if (!task.assignee) return <span>Unassigned</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Link href={`/organization/agents/${task.assignee.id}`} className="inline-block py-0.5 text-foreground underline underline-offset-4 [overflow-wrap:anywhere]">
        {task.assignee.name}
      </Link>
      {task.assignee.archived ? <Badge variant="neutral">Archived</Badge> : null}
    </span>
  );
}

function ArtifactsLine({ task }: { task: ProjectTask }) {
  if (task.artifacts.length === 0) return null;
  const newestFirst = [...task.artifacts].sort((a, b) => b.version - a.version);
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="text-muted-foreground">Artifacts:</span>
      {newestFirst.map((artifact) => (
        <Link
          key={artifact.id}
          href={`/artifacts/${artifact.id}`}
          aria-label={`${artifactRefLabel(artifact)}, for “${task.title}”`}
          className="inline-block py-0.5 underline underline-offset-4"
        >
          {artifactRefLabel(artifact)}
        </Link>
      ))}
    </p>
  );
}

function TaskBlock({ task, ctx }: { task: ProjectTask; ctx: TreeContext }) {
  const anchor = taskAnchorId(task.id);
  const runs = ctx.runsOf.get(task.id) ?? [];
  const isChild = task.parentTaskId !== null;
  const dependencies = task.dependsOnTaskIds.map((id) => ctx.tasksById.get(id)).filter((t): t is ProjectTask => t !== undefined);
  const delegated = ctx.childrenOf.get(task.id) ?? [];
  const cost = apiEquivalentLine(runCostItems(runs.map(({ costUsd, costPartial }) => ({ costUsd, costPartial }))));
  return (
    <article
      id={anchor}
      tabIndex={-1}
      aria-labelledby={`${anchor}-title`}
      className="grid scroll-mt-20 gap-3 rounded-lg border border-border bg-card p-4 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <h3 id={`${anchor}-title`} className="text-base font-semibold [overflow-wrap:anywhere]">
        {task.title}
      </h3>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <span>{AGENT_ROLE_LABELS[task.assigneeRole]}</span>
        <span aria-hidden="true">·</span>
        <Assignee task={task} />
        <span aria-hidden="true">·</span>
        <TaskStatusBadge status={task.status} />
        {cost ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{cost}</span>
          </>
        ) : null}
      </p>
      <StatusLine task={task} ctx={ctx} />
      <ArtifactsLine task={task} />
      <RetryTask view={retryView(task, ctx.projectStatus, ctx.manage)} projectId={ctx.projectId} task={task} />
      {isChild ? (
        <div className="grid gap-1">
          <p className="text-xs font-medium text-muted-foreground">Objective</p>
          <p className={PROSE}>{task.objective}</p>
        </div>
      ) : null}
      {isChild && task.acceptanceCriteria.length > 0 ? (
        <div className="grid gap-1">
          <p className="text-xs font-medium text-muted-foreground">Acceptance criteria</p>
          <ul className="grid list-disc gap-1 pl-5 text-sm">
            {task.acceptanceCriteria.map((criterion, index) => (
              <li key={index} className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">
                {criterion}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {isChild && dependencies.length > 0 ? (
        <div className="flex flex-col gap-x-2 text-sm sm:flex-row sm:flex-wrap">
          <span id={`${anchor}-depends`} className="text-muted-foreground">
            Depends on:{' '}
          </span>
          <ul aria-labelledby={`${anchor}-depends`} className="flex flex-col gap-x-2 sm:flex-row sm:flex-wrap">
            {dependencies.map((dependency) => (
              <li key={dependency.id}>
                <TaskLink taskId={dependency.id}>“{dependency.title}”</TaskLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {task.status === 'succeeded' && task.hasOutput ? <TaskOutputDisclosure projectId={ctx.projectId} task={task} delegatedTasks={delegated} /> : null}
      {runs.length > 0 ? <RunHistory task={task} runs={runs} manage={ctx.manage} repository={ctx.repository} /> : null}
    </article>
  );
}

function EngineeringGroup({ lead, tasks, ctx }: { lead: ProjectTask; tasks: ProjectTask[]; ctx: TreeContext }) {
  const name = lead.assignee?.name ?? AGENT_ROLE_LABELS[lead.assigneeRole];
  const plan = [...lead.artifacts].sort((a, b) => b.version - a.version)[0];
  // The orchestrator-added test plan runs first, so it is listed first and isn't counted as proposed by the lead (§9.3).
  // Phase 6 ux §11.1: the release task renders last as its own block, with its fix tasks inside it.
  const releaseTask = tasks.find(isReleaseTask);
  const fixes = [...tasks.filter((t) => !isReleaseTask(t) && isReleaseFixTask(t)), ...(releaseTask ? (ctx.childrenOf.get(releaseTask.id) ?? []) : [])];
  const work = tasks.filter((t) => !isReleaseTask(t) && !isReleaseFixTask(t));
  const ordered = [...work.filter(isTestPlanProjectTask), ...work.filter((t) => !isTestPlanProjectTask(t))];
  const proposed = work.filter((t) => !isTestPlanProjectTask(t));
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {projectEngineeringIntro(proposed.map((t) => ({ role: t.assigneeRole, blockedReason: t.blockedReason })))}
        {plan ? (
          <>
            {' '}
            <Link href={`/artifacts/${plan.id}`} className="inline-block py-0.5 underline underline-offset-4">
              Read the technical plan
            </Link>
          </>
        ) : null}
      </p>
      <ol aria-label={`Engineering tasks from ${name}`} className="grid gap-3 border-l border-border pl-3 sm:pl-4">
        {ordered.map((child) => (
          <li key={child.id}>
            <EngineeringTaskBlock task={child} ctx={ctx} />
          </li>
        ))}
        {releaseTask ? (
          <li key={releaseTask.id}>
            <ReleaseBlock
              task={releaseTask}
              engineering={proposed}
              fixes={fixes}
              runs={ctx.runsOf.get(releaseTask.id) ?? []}
              ctx={ctx}
              phase={ctx.phase}
            />
          </li>
        ) : null}
      </ol>
    </>
  );
}

function TaskNode({ task, ctx, depth }: { task: ProjectTask; ctx: TreeContext; depth: number }) {
  const children = ctx.childrenOf.get(task.id) ?? [];
  if (task.assigneeRole === 'ENGINEERING_LEAD' && children.length > 0) {
    return (
      <li className="grid gap-4">
        <TaskBlock task={task} ctx={ctx} />
        <EngineeringGroup lead={task} tasks={children} ctx={ctx} />
      </li>
    );
  }
  return (
    <li className="grid gap-4">
      <TaskBlock task={task} ctx={ctx} />
      {children.length > 0 ? (
        <ol
          aria-label={`Tasks delegated by ${task.assignee?.name ?? AGENT_ROLE_LABELS[task.assigneeRole]}`}
          className={depth < MAX_INDENTED_DEPTH ? 'grid gap-4 border-l border-border pl-3 sm:pl-4' : 'grid gap-4'}
        >
          {children.map((child) => (
            <TaskNode key={child.id} task={child} ctx={ctx} depth={depth + 1} />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/**
 * The CEO task with the tasks it delegated, as nested ordered lists (not an ARIA tree: nothing to expand or select).
 * Keys are task and run ids, so live refreshes update nodes in place and keep <details> state, loaded outputs and focus.
 */
export function TaskTree({ project, manage, phase = {} }: { project: ProjectDetail; manage: boolean; phase?: PhaseContext }) {
  const tasksById = new Map(project.tasks.map((task) => [task.id, task]));
  const childrenOf = new Map<string, ProjectTask[]>();
  const roots: ProjectTask[] = [];
  for (const task of project.tasks) {
    if (task.parentTaskId !== null && tasksById.has(task.parentTaskId)) {
      childrenOf.set(task.parentTaskId, [...(childrenOf.get(task.parentTaskId) ?? []), task]);
    } else {
      roots.push(task);
    }
  }
  const runsOf = new Map<string, ProjectRun[]>();
  for (const run of project.runs) runsOf.set(run.taskId, [...(runsOf.get(run.taskId) ?? []), run]);
  const ctx: TreeContext = {
    tasksById,
    childrenOf,
    runsOf,
    manage,
    projectId: project.id,
    projectStatus: project.status,
    pendingApprovalId: project.pendingApprovalId,
    refs: { selfKind: '', inputs: project.tasks.flatMap((t) => t.artifacts) },
    runs: project.runs,
    phase,
    repository: project.repository,
  };
  const finished = project.tasks.filter((task) => isTerminalTaskStatus(task.status)).length;
  const hasOutput = project.tasks.some((task) => task.status === 'succeeded' && task.hasOutput);

  return (
    <section aria-labelledby="tasks-heading" className="grid gap-3">
      {/* Focus lands here after the technical plan is decided on this page (Phase 4 ux §6.5). */}
      <h2 id="tasks-heading" tabIndex={-1} className="text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
        Tasks
      </h2>
      <p className="text-sm text-muted-foreground tabular-nums">
        {project.tasks.length} {project.tasks.length === 1 ? 'task' : 'tasks'} · {finished} finished
      </p>
      <p className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
        <Link href={`/artifacts?projectId=${project.id}`} className={LINK}>
          Artifacts for this project
        </Link>
        <Link href={`/conversations?projectId=${project.id}`} className={LINK}>
          Handoff timeline
        </Link>
        {project.repositoryId ? (
          <Link href={`/repositories/${project.repositoryId}`} className={LINK}>
            Repository
          </Link>
        ) : null}
      </p>
      {hasOutput ? (
        <p className="text-sm text-muted-foreground">
          Outputs are written by AI agents and checked only against their required format. Review them before acting on them.
        </p>
      ) : null}
      <ol className="grid gap-4">
        {roots.map((task) => (
          <TaskNode key={task.id} task={task} ctx={ctx} depth={0} />
        ))}
      </ol>
    </section>
  );
}
