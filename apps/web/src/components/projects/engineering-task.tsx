import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { AGENT_ROLE_LABELS, isCodingRole, isEngineeringRunnableRole, type ProjectRun, type ProjectTask } from '@aico/shared';
import { AnchorLink } from '@/components/artifacts/anchor';
import { LabelledList, type RefContext, RefList } from '@/components/artifacts/ref-list';
import { artifactRefLabel, estimateLabel } from '@/lib/artifacts/format';
import { formatUsd, sumUsd, taskAnchorId } from '@/lib/projects/format';
import { retryView } from '@/lib/projects/retry';
import { mergeShort, pullRequestStatusWord } from '@/lib/repositories/format';
import { CheckSummaryText } from '@/components/repositories/parts';
import { BlockedNote, phase5DependencyContent } from './blocked-note';
import { RetryTask } from './retry-task';
import { RunHistory } from './run-history';
import { TaskStatusBadge } from './status-badges';
import { SUMMARY_ROW } from './task-output';
import { TaskOutputDisclosure } from './task-output-disclosure';
import { TaskLink } from './task-link';

const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';
const LINK = 'inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]';
const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';

export interface EngineeringContext {
  tasksById: ReadonlyMap<string, ProjectTask>;
  refs: RefContext;
  runs: readonly ProjectRun[];
  manage: boolean;
  projectId: string;
  projectStatus: string;
  /** The pending approval's id: the technical-plan card is on this page (`#approval-{id}`). */
  pendingApprovalId: string | null;
}

function joinLinks(tasks: readonly ProjectTask[]): ReactNode {
  return tasks.map((task, index) => (
    <Fragment key={task.id}>
      {index > 0 ? ', ' : null}
      <TaskLink taskId={task.id}>“{task.title}”</TaskLink>
    </Fragment>
  ));
}

function attemptText(task: ProjectTask): string {
  // A shutdown requeue can push the attempt past the maximum; then "of {max}" would be false and is dropped.
  const attempt = Math.max(task.attempts, 1);
  return `Running — attempt ${attempt}${attempt <= task.maxAttempts ? ` of ${task.maxAttempts}` : ''}.`;
}

/** The status line of a UI/UX, frontend or backend task (Phase 4 ux §7.2 item 1). */
function StatusLine({ task, ctx }: { task: ProjectTask; ctx: EngineeringContext }) {
  switch (task.status) {
    case 'awaiting_approval':
      return (
        <p className="text-sm">
          Waiting for the technical plan to be approved.{' '}
          {ctx.pendingApprovalId ? (
            <AnchorLink targetId={`approval-${ctx.pendingApprovalId}`} className={LINK}>
              {ctx.manage ? 'Review the technical plan' : 'View the technical plan'}
            </AnchorLink>
          ) : (
            <Link href="/approvals" className={LINK}>
              {ctx.manage ? 'Review the technical plan' : 'View the technical plan'}
            </Link>
          )}
        </p>
      );
    case 'pending': {
      const waiting = task.dependsOnTaskIds.map((id) => ctx.tasksById.get(id)).filter((t): t is ProjectTask => t !== undefined && t.status !== 'succeeded');
      return waiting.length > 0 ? <p className="text-sm">Waiting for: {joinLinks(waiting)}.</p> : <p className="text-sm">Waiting to start.</p>;
    }
    case 'queued':
      return <p className="text-sm">Queued. It starts when the worker picks it up.</p>;
    case 'running':
      return <p className="text-sm">{task.assigneeRole === 'UI_UX' ? `${attemptText(task)} The agent is writing the design spec.` : attemptText(task)}</p>;
    case 'succeeded':
      return isCodingRole(task.assigneeRole) ? <p className="text-sm">Merged into main.</p> : null;
    case 'failed':
      return (
        <p className="text-sm">
          Failed after {task.attempts} {task.attempts === 1 ? 'attempt' : 'attempts'}.
        </p>
      );
    case 'cancelled':
      return task.blockedReason === 'plan_rejected' ? (
        <p className="text-sm">
          Not run: the technical plan was rejected.{' '}
          <Link href="/approvals" className={LINK}>
            See the decision
          </Link>
        </p>
      ) : (
        <p className="text-sm">Not run: the project was cancelled.</p>
      );
    case 'blocked':
      return <BlockedNote task={task} tasksById={ctx.tasksById} manage={ctx.manage} />;
    default:
      return null;
  }
}

/** The one-line note of a task that can't run in this phase (security, QA, or legacy and dependent rows). */
function PhaseLine({ task, ctx }: { task: ProjectTask; ctx: EngineeringContext }) {
  const role = AGENT_ROLE_LABELS[task.assigneeRole];
  switch (task.blockedReason) {
    case 'role_not_runnable_until_phase_5':
      return (
        <p className="text-sm">
          <span className="font-medium">Runs in Phase 5.</span> {role} agents don’t run yet.
        </p>
      );
    case 'role_not_runnable_until_phase_4':
      return <p className="text-sm">Recorded before {role} agents could run.</p>;
    case 'dependency_not_runnable_until_phase_5':
      return <p className="text-sm [overflow-wrap:anywhere]">{phase5DependencyContent(task, ctx.tasksById)}</p>;
    default:
      return null;
  }
}

/** Branch, pull request, checks and merge state of the latest pull request (Phase 4 ux §7.2 item 2, A-9). */
function CodeLine({ task }: { task: ProjectTask }) {
  const pr = task.latestPullRequest;
  if (!pr) return task.status === 'running' ? <p className="text-sm text-muted-foreground">No pull request yet.</p> : null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
      <span>
        <span className="text-muted-foreground">Branch:</span> <span className={MONO}>{pr.branch}</span>
      </span>
      <span aria-hidden="true">·</span>
      <Link href={`/pull-requests/${pr.id}`} aria-label={`Pull request #${pr.number} for “${task.title}”`} className={LINK}>
        Pull request #{pr.number}
      </Link>
      <span aria-hidden="true">·</span>
      <CheckSummaryText summary={pr.checkSummary} running={task.status === 'running'} />
      <span aria-hidden="true">·</span>
      <span>
        <span className="text-muted-foreground">Merge:</span> {mergeShort(pr.mergeState)}
      </span>
    </p>
  );
}

function EarlierPullRequests({ task }: { task: ProjectTask }) {
  if (task.earlierPullRequests.length === 0) return null;
  return (
    <LabelledList label="Earlier pull requests:">
      {task.earlierPullRequests.map((pr) => (
        <Link key={pr.id} href={`/pull-requests/${pr.id}`} className={LINK}>
          #{pr.number} ({pullRequestStatusWord(pr.status)})
        </Link>
      ))}
    </LabelledList>
  );
}

function ArtifactsLine({ task }: { task: ProjectTask }) {
  if (task.artifacts.length === 0) return null;
  const newestFirst = [...task.artifacts].sort((a, b) => b.version - a.version);
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="text-muted-foreground">Artifacts:</span>
      {newestFirst.map((artifact) => (
        <Link key={artifact.id} href={`/artifacts/${artifact.id}`} aria-label={`${artifactRefLabel(artifact)}, for “${task.title}”`} className={LINK}>
          {artifactRefLabel(artifact)}
        </Link>
      ))}
    </p>
  );
}

/**
 * An engineering task from the Eng Lead's technical plan (Phase 4 ux §7.2). UI/UX, frontend and backend tasks run:
 * they show their status, the latest pull request, earlier attempts, artifacts, run history and Retry. Security and
 * QA keep the compact Phase 3 form with their phase line. Same anchor as every task block, so board links land.
 */
export function EngineeringTaskBlock({ task, ctx }: { task: ProjectTask; ctx: EngineeringContext }) {
  const anchor = taskAnchorId(task.id);
  const role = AGENT_ROLE_LABELS[task.assigneeRole];
  const runnable = isEngineeringRunnableRole(task.assigneeRole);
  const phaseReason =
    task.status === 'blocked' &&
    (task.blockedReason === 'role_not_runnable_until_phase_5' || task.blockedReason === 'role_not_runnable_until_phase_4' || task.blockedReason === 'dependency_not_runnable_until_phase_5');
  const dependencies = task.dependsOnTaskIds.map((id) => ctx.tasksById.get(id)).filter((t): t is ProjectTask => t !== undefined);
  const runs = ctx.runs.filter((run) => run.taskId === task.id);
  return (
    <article
      id={anchor}
      tabIndex={-1}
      aria-labelledby={`${anchor}-title`}
      className="grid scroll-mt-20 gap-2 rounded-lg border border-border bg-card p-4 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <h3 id={`${anchor}-title`} className="text-base font-semibold [overflow-wrap:anywhere]">
        {task.title}
      </h3>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <span>{role}</span>
        <span aria-hidden="true">·</span>
        {task.assignee ? (
          <Link href={`/organization/agents/${task.assignee.id}`} className="inline-block py-0.5 text-foreground underline underline-offset-4 [overflow-wrap:anywhere]">
            {task.assignee.name}
          </Link>
        ) : (
          <span>No agent yet</span>
        )}
        <span aria-hidden="true">·</span>
        <TaskStatusBadge status={task.status} />
        {task.estimate ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{estimateLabel(task.estimate)}</span>
          </>
        ) : null}
        {runs.length > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">Cost {formatUsd(sumUsd(runs.map((run) => run.costUsd)))}</span>
          </>
        ) : null}
      </p>
      {phaseReason ? <PhaseLine task={task} ctx={ctx} /> : runnable ? <StatusLine task={task} ctx={ctx} /> : null}
      {runnable && isCodingRole(task.assigneeRole) ? <CodeLine task={task} /> : null}
      {runnable ? <EarlierPullRequests task={task} /> : null}
      <ArtifactsLine task={task} />
      {runnable ? <RetryTask view={retryView(task, ctx.projectStatus, ctx.manage)} projectId={ctx.projectId} task={task} /> : null}
      <RefList label="Traces to:" ids={task.traceIds} context={ctx.refs} />
      <LabelledList label="Depends on:">
        {dependencies.map((dependency) => (
          <TaskLink key={dependency.id} taskId={dependency.id}>
            “{dependency.title}”
          </TaskLink>
        ))}
      </LabelledList>
      <details className="rounded-md border border-border px-3">
        <summary className={SUMMARY_ROW}>Objective and acceptance criteria</summary>
        <div className="grid gap-2 pb-3">
          <p className={PROSE}>{task.objective}</p>
          {task.acceptanceCriteria.length > 0 ? (
            <ul className="grid list-disc gap-1 pl-5 text-sm">
              {task.acceptanceCriteria.map((criterion, index) => (
                <li key={index} className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {criterion}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </details>
      {runnable && task.status === 'succeeded' && task.hasOutput ? <TaskOutputDisclosure projectId={ctx.projectId} task={task} delegatedTasks={[]} /> : null}
      {runs.length > 0 ? <RunHistory task={task} runs={runs} manage={ctx.manage} /> : null}
    </article>
  );
}
