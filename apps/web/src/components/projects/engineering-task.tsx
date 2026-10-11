import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { AGENT_ROLE_LABELS, isCodingRole, isEngineeringRunnableRole, type ProjectDetail, type ProjectRun, type ProjectTask } from '@aico/shared';
import { AnchorLink } from '@/components/artifacts/anchor';
import { LabelledList, type RefContext, RefList } from '@/components/artifacts/ref-list';
import { artifactRefLabel, estimateLabel } from '@/lib/artifacts/format';
import { formatUsd, sumUsd, taskAnchorId } from '@/lib/projects/format';
import { retryView } from '@/lib/projects/retry';
import { mergeShort, pullRequestStatusWord } from '@/lib/repositories/format';
import { CheckSummaryText } from '@/components/repositories/parts';
import { EstimateText } from '@/components/approvals/technical-plan-details';
import { gateStateText } from '@/lib/quality/format';
import { BlockedNote, isTestPlanProjectTask } from './blocked-note';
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
  /** ADR 0018: the project's repository, so copy names its target branch (GitHub ux §13 #20, §1.7). */
  repository?: ProjectDetail['repository'];
}

function joinLinks(tasks: readonly ProjectTask[]): ReactNode {
  return tasks.map((task, index) => (
    <Fragment key={task.id}>
      {index > 0 ? ', ' : null}
      <TaskLink taskId={task.id}>“{task.title}”</TaskLink>
    </Fragment>
  ));
}

/** The task's latest run (highest attempt, then newest). */
function latestRun(runs: readonly ProjectRun[]): ProjectRun | undefined {
  return [...runs].sort((a, b) => b.attempt - a.attempt || b.createdAt.localeCompare(a.createdAt))[0];
}

function decisionHref(task: ProjectTask): string {
  return task.latestPullRequest ? `/pull-requests/${task.latestPullRequest.id}#decision-heading` : '/approvals';
}

/** Waiting behind a quality gate (§9.2): told apart by the task's approval kind, or (fallback) its pull request. */
const waitsOnQualityGate = (task: ProjectTask) => task.approvalKind === 'quality_gate' || task.latestPullRequest?.mergeState === 'awaiting_decision';

function attemptText(task: ProjectTask): string {
  // A shutdown requeue can push the attempt past the maximum; then "of {max}" would be false and is dropped.
  const attempt = Math.max(task.attempts, 1);
  return `Running — attempt ${attempt}${attempt <= task.maxAttempts ? ` of ${task.maxAttempts}` : ''}.`;
}

/** The status line of an engineering task (Phase 4 ux §7.2 item 1, Phase 5 ux §9.2). */
function StatusLine({ task, ctx, runs }: { task: ProjectTask; ctx: EngineeringContext; runs: readonly ProjectRun[] }) {
  const pr = task.latestPullRequest;
  switch (task.status) {
    case 'awaiting_approval':
      if (waitsOnQualityGate(task)) {
        return (
          <p className="text-sm">
            Waiting for an owner or admin to accept or reject the quality gate{pr ? ` of pull request #${pr.number}` : ''}: blocking defects remain.{' '}
            <Link href={decisionHref(task)} className={LINK}>
              {ctx.manage ? 'Review the decision' : 'View the decision'}
            </Link>
          </p>
        );
      }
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
    case 'running': {
      let detail = '';
      if (task.assigneeRole === 'UI_UX') detail = ' The agent is writing the design spec.';
      else if (isTestPlanProjectTask(task)) detail = ' The QA agent is writing the test plan.';
      else if (pr?.mergeState === 'reviewing') detail = ' The pull request is being reviewed.';
      else if (pr?.mergeState === 'remediating') detail = ' The agent is fixing review findings.';
      return <p className="text-sm">{`${attemptText(task)}${detail}`}</p>;
    }
    case 'succeeded': {
      if (!isCodingRole(task.assigneeRole) || isTestPlanProjectTask(task)) return null;
      if (pr?.status === 'merged') {
        const base = pr.baseBranch ?? ctx.repository?.targetBranch ?? null;
        return base ? (
          <p className="text-sm">
            Merged into <span className={MONO}>{base}</span>.
          </p>
        ) : (
          <p className="text-sm">Merged.</p>
        );
      }
      const change = [...task.artifacts].filter((artifact) => artifact.kind === 'code_change').sort((a, b) => b.version - a.version)[0];
      return (
        <p className="text-sm">
          Finished without a change: the agent explained why none was needed.
          {change ? (
            <>
              {' '}
              <Link href={`/artifacts/${change.id}#no-change`} aria-label={`Read why “${task.title}” needed no change`} className={LINK}>
                Read why
              </Link>
            </>
          ) : null}
        </p>
      );
    }
    case 'failed': {
      const failed = (
        <>
          Failed after {task.attempts} {task.attempts === 1 ? 'attempt' : 'attempts'}.
        </>
      );
      if (pr?.closedReason === 'gate_rejected') {
        const approvalId = [...runs].reverse().find((run) => run.qualityGateApprovalId)?.qualityGateApprovalId;
        return (
          <p className="text-sm">
            An owner or admin rejected the quality gate.{' '}
            <Link href={approvalId ? `/approvals#approval-${approvalId}` : '/approvals'} className={LINK}>
              View the decision
            </Link>{' '}
            {failed}
          </p>
        );
      }
      return <p className="text-sm">{failed}</p>;
    }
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
      if (task.blockedReason === 'role_not_runnable_until_phase_4') {
        return <p className="text-sm">Recorded before {AGENT_ROLE_LABELS[task.assigneeRole]} agents could run.</p>;
      }
      return <BlockedNote task={task} tasksById={ctx.tasksById} manage={ctx.manage} failureDetail={latestRun(runs)?.failureDetail ?? null} />;
    default:
      return null;
  }
}

/** "· Quality gate: …" and "· Open defects: {n}" (Phase 5 ux §9.1); nothing before Phase 5 or before any review. */
function GateParts({ task }: { task: ProjectTask }) {
  const pr = task.latestPullRequest;
  if (!pr) return null;
  const gate = gateStateText(pr.gateState);
  if (!gate) return null;
  const ran = pr.gateState !== 'pending';
  return (
    <>
      <span aria-hidden="true">·</span>
      {pr.gateState === 'awaiting_decision' ? (
        <Link href={`/pull-requests/${pr.id}#decision-heading`} className={LINK}>
          {gate}
        </Link>
      ) : (
        <span>{gate}</span>
      )}
      {pr.openDefectCount > 0 ? (
        <>
          <span aria-hidden="true">·</span>
          <Link
            href={`/defects?taskId=${task.id}&status=open`}
            aria-label={`${pr.openDefectCount} open ${pr.openDefectCount === 1 ? 'defect' : 'defects'} for “${task.title}”`}
            className={LINK}
          >
            Open defects: {pr.openDefectCount}
          </Link>
        </>
      ) : ran ? (
        <>
          <span aria-hidden="true">·</span>
          <span>No open defects</span>
        </>
      ) : null}
    </>
  );
}

/** Branch, pull request, checks, merge state and the quality gate of the latest pull request (Phase 4 ux §7.2 item 2, A-9). */
function CodeLine({ task, targetBranch }: { task: ProjectTask; targetBranch: string | null }) {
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
        <span className="text-muted-foreground">Merge:</span> {mergeShort(pr.mergeState, pr.baseBranch ?? targetBranch)}
      </span>
      <GateParts task={task} />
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
  const testPlan = isTestPlanProjectTask(task);
  const role = testPlan ? 'QA' : AGENT_ROLE_LABELS[task.assigneeRole];
  const runnable = isEngineeringRunnableRole(task.assigneeRole);
  const dependencies = task.dependsOnTaskIds.map((id) => ctx.tasksById.get(id)).filter((t): t is ProjectTask => t !== undefined);
  const dependenciesSucceeded = dependencies.every((dependency) => dependency.status === 'succeeded');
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
        {task.estimate || testPlan ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{task.estimate ? estimateLabel(task.estimate) : <EstimateText estimate={null} />}</span>
          </>
        ) : null}
        {runs.length > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">Cost {formatUsd(sumUsd(runs.flatMap((run) => [run.costUsd, run.reviewCostUsd])))}</span>
          </>
        ) : null}
      </p>
      {runnable ? <StatusLine task={task} ctx={ctx} runs={runs} /> : null}
      {runnable && isCodingRole(task.assigneeRole) && !testPlan ? <CodeLine task={task} targetBranch={ctx.repository?.targetBranch ?? null} /> : null}
      {runnable && !testPlan ? <EarlierPullRequests task={task} /> : null}
      <ArtifactsLine task={task} />
      {runnable ? <RetryTask view={retryView(task, ctx.projectStatus, ctx.manage, dependenciesSucceeded)} projectId={ctx.projectId} task={task} /> : null}
      {testPlan ? null : <RefList label="Traces to:" ids={task.traceIds} context={ctx.refs} />}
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
      {runs.length > 0 ? <RunHistory task={task} runs={runs} manage={ctx.manage} repository={ctx.repository ?? null} /> : null}
    </article>
  );
}
