import { CheckCircle2, Circle, XCircle } from 'lucide-react';
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { AGENT_ROLE_LABELS, type PullRequestDetail } from '@aico/shared';
import { formatDateTime } from '@/lib/format';
import { taskAnchorId } from '@/lib/projects/format';
import { groupChecksByHead, mergePath, mergeShort, pullRequestStatusWord, stepLabel } from '@/lib/repositories/format';
import { LINK, MONO, Sha } from './parts';

const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';

function taskHref(pr: PullRequestDetail, taskId: string) {
  return `/projects/${pr.project.id}#${taskAnchorId(taskId)}`;
}

function quotedTaskLinks(pr: PullRequestDetail, tasks: readonly { id: string; title: string }[]): ReactNode {
  return tasks.map((task, index) => (
    <Fragment key={task.id}>
      {index > 0 ? (index === tasks.length - 1 ? ' and ' : ', ') : null}
      <Link href={taskHref(pr, task.id)} className={LINK}>
        “{task.title}”
      </Link>
    </Fragment>
  ));
}

/** The task's newer pull request, when one exists. */
export function newerAttempt(pr: PullRequestDetail) {
  return pr.otherAttempts.filter((other) => other.attempt > pr.attempt).sort((a, b) => b.attempt - a.attempt)[0] ?? null;
}

/** §1.8: what happened to the task after this pull request closed. */
function AttemptTail({ pr, manage }: { pr: PullRequestDetail; manage: boolean }) {
  const newer = newerAttempt(pr);
  if (newer) {
    return (
      <>
        The task ran again from the latest main as attempt {newer.attempt}:{' '}
        <Link href={`/pull-requests/${newer.id}`} className={LINK}>
          Pull request #{newer.number}
        </Link>
      </>
    );
  }
  const status = pr.task.status;
  if ((status === 'queued' || status === 'running' || status === 'pending') && pr.attempt < pr.maxAttempts) {
    return <>The task runs again from the latest main as attempt {pr.attempt + 1} of {pr.maxAttempts}.</>;
  }
  if (status === 'failed') {
    return manage ? <>No attempts were left, so the task failed. An owner or admin can retry it on the project page.</> : <>No attempts were left, so the task failed.</>;
  }
  return null;
}

/** The merge-state sentence (§1.6): built from recorded data only. */
function MergeSentence({ pr, manage }: { pr: PullRequestDetail; manage: boolean }) {
  const head = <Sha sha={pr.headSha} />;
  switch (pr.mergeState) {
    case 'checks_running':
      return <>Install, build and test are running on {head}.</>;
    case 'fixing': {
      const failing = groupChecksByHead(pr.checkRuns)[0]?.runs.find((run) => run.status !== 'passed');
      return (
        <>
          {failing ? `${stepLabel(failing.step)} ${failing.status === 'timed_out' ? 'timed out' : 'failed'} on ` : 'A check failed on '}
          {failing ? <Sha sha={failing.headSha} /> : head}. The agent gets one chance to fix it, and the checks run again on its new commit.
        </>
      );
    }
    case 'waiting_for_dependencies': {
      const waiting = pr.dependencies.filter((dependency) => dependency.status !== 'succeeded');
      if (waiting.length === 0) return <>Checks passed. This pull request merges after the tasks it depends on are merged.</>;
      return (
        <>
          Checks passed. This pull request merges after {quotedTaskLinks(pr, waiting)} {waiting.length === 1 ? 'is' : 'are'} merged.
        </>
      );
    }
    case 'waiting_for_merge':
      return (
        <>
          Checks passed. Another pull request in this repository is merging now, and this one merges after it. Merges happen one at a time so each starts
          from the latest main.
        </>
      );
    case 'rebasing':
      return <>Main changed after this branch was created, so the branch is being updated with the latest main.</>;
    case 'rerunning_checks':
      return <>The branch was updated with the latest main, so install, build and test run again on {head} before it merges.</>;
    case 'merged':
      return (
        <>
          Merged into main{pr.mergedAt ? <> <time dateTime={pr.mergedAt}>{formatDateTime(pr.mergedAt)}</time></> : null}
          {pr.mergedSha ? (
            <>
              {' '}
              as <Sha sha={pr.mergedSha} />
            </>
          ) : null}
          .
        </>
      );
    case 'closed_conflict':
      return (
        <>
          Closed without merging: this branch conflicted with changes merged into main. <AttemptTail pr={pr} manage={manage} />
        </>
      );
    case 'closed_cancelled':
      return <>Closed without merging because the project was cancelled.</>;
    case 'closed_failed':
      return (
        <>
          Closed without merging because the run failed. <AttemptTail pr={pr} manage={manage} />
        </>
      );
    default:
      return <>Closed without merging.</>;
  }
}

function StepIcon({ state }: { state: string }) {
  const className = 'mt-0.5 size-4 shrink-0';
  if (state.startsWith('Done')) return <CheckCircle2 aria-hidden="true" className={className} />;
  if (state === 'Failed' || state === 'Not merged') return <XCircle aria-hidden="true" className={className} />;
  return <Circle aria-hidden="true" className={className} />;
}

/** Merge state (§5.3): the short word, the sentence, then the four steps to merge as a vertical list of words. */
export function MergeStateSection({ pr, manage }: { pr: PullRequestDetail; manage: boolean }) {
  const steps = mergePath(pr);
  return (
    <section aria-labelledby="merge-state-heading" className="grid gap-3">
      <h2 id="merge-state-heading" className="text-lg font-semibold">
        Merge state
      </h2>
      <p className={PROSE}>
        <span className="font-medium">Status:</span> {mergeShort(pr.mergeState)}. <MergeSentence pr={pr} manage={manage} />
      </p>
      {pr.status === 'merged' && (pr.project.status === 'cancelled' || pr.project.status === 'cancelling') ? (
        <p className="text-sm">This change stays in main: cancelling a project doesn’t undo merges.</p>
      ) : null}
      {/* role="list": Safari drops list semantics from styled lists. */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ol role="list" aria-label="Steps to merge" className="grid gap-1.5 text-sm">
        {steps.map((step) => (
          <li key={step.label} className="flex items-start gap-2">
            <StepIcon state={step.state} />
            <span>
              {step.label} — <span className={step.current ? 'font-medium' : undefined}>{step.state}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** About this pull request (§5.1 item 5): a dl, stacked on phones. */
export function PullRequestAbout({ pr }: { pr: PullRequestDetail }) {
  return (
    <section aria-labelledby="about-heading" className="grid gap-3">
      <h2 id="about-heading" className="text-lg font-semibold">
        About this pull request
      </h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Task</dt>
        <dd className="[overflow-wrap:anywhere]">
          <Link href={taskHref(pr, pr.task.id)} className={LINK}>
            “{pr.task.title}”
          </Link>
          <span className="text-muted-foreground"> · {AGENT_ROLE_LABELS[pr.task.assigneeRole]}</span>
        </dd>
        <dt className="text-muted-foreground">Agent</dt>
        <dd>
          <Link href={`/organization/agents/${pr.agent.id}`} className={LINK}>
            {pr.agent.name}
          </Link>
        </dd>
        <dt className="text-muted-foreground">Branch</dt>
        <dd>
          <span className={MONO}>{pr.branch}</span> into <span className={MONO}>{pr.repository.defaultBranch}</span>
        </dd>
        <dt className="text-muted-foreground">Commit</dt>
        <dd>
          <Sha sha={pr.headSha} prefix={false} />
        </dd>
        <dt className="text-muted-foreground">Attempt</dt>
        <dd className="tabular-nums">
          Attempt {pr.attempt}
          {pr.attempt <= pr.maxAttempts ? ` of ${pr.maxAttempts}` : ''}
        </dd>
        {pr.traceIds.length > 0 ? (
          <>
            <dt className="text-muted-foreground">Traces to</dt>
            <dd>
              <ul className="flex flex-wrap gap-x-2">
                {pr.traceIds.map((id) => (
                  <li key={id}>
                    <code className="text-xs [overflow-wrap:anywhere]">{id}</code>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
        {pr.otherAttempts.length > 0 ? (
          <>
            <dt className="text-muted-foreground">Other attempts</dt>
            <dd>
              <ul className="flex flex-wrap gap-x-3">
                {pr.otherAttempts.map((other) => (
                  <li key={other.id}>
                    <Link href={`/pull-requests/${other.id}`} className={LINK}>
                      #{other.number} ({pullRequestStatusWord(other.status)})
                    </Link>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
      </dl>
    </section>
  );
}

/**
 * The agent's own account (§5.6), last on the page and labelled as a claim: system-recorded facts above, this below.
 * The "not in this commit" marker is checked by the app against the system's diff stats.
 */
export function AgentSummary({ pr }: { pr: PullRequestDetail }) {
  const role = AGENT_ROLE_LABELS[pr.agent.role];
  const changed = new Set(pr.diffStats.map((stat) => stat.path));
  const { summary, approach, testsAdded, followUps } = pr.codeChange;
  return (
    <section aria-labelledby="agent-summary-heading" className="grid gap-3">
      <h2 id="agent-summary-heading" className="text-lg font-semibold">
        Agent’s summary
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        Written by the {role} agent. The files changed and check results above are recorded by the system; this summary is the agent’s own account and
        hasn’t been checked by a person. Review it before relying on it.
      </p>
      <div className="grid gap-1">
        <h3 className="text-base font-semibold">Summary</h3>
        <p className={PROSE}>{summary}</p>
      </div>
      <div className="grid gap-1">
        <h3 className="text-base font-semibold">Approach</h3>
        <p className={PROSE}>{approach}</p>
      </div>
      <div className="grid gap-1">
        <h3 className="text-base font-semibold">Tests added ({testsAdded.length})</h3>
        {testsAdded.length === 0 ? (
          <p className="text-sm text-muted-foreground">None listed.</p>
        ) : (
          <ul className="grid list-disc gap-0.5 pl-5 text-sm">
            {testsAdded.map((path) => (
              <li key={path}>
                <span className={MONO}>{path}</span>
                {changed.has(path) ? null : <span className="text-muted-foreground"> — not in this commit</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="grid gap-1">
        <h3 className="text-base font-semibold">Follow-ups ({followUps.length})</h3>
        {followUps.length === 0 ? (
          <p className="text-sm text-muted-foreground">None listed.</p>
        ) : (
          <ul className="grid list-disc gap-1 pl-5 text-sm">
            {followUps.map((item, index) => (
              <li key={index} className={PROSE}>
                {item}
              </li>
            ))}
          </ul>
        )}
      </div>
      {pr.codeChangeArtifactId ? (
        <Link
          href={`/artifacts/${pr.codeChangeArtifactId}`}
          aria-label={pr.codeChangeArtifactVersion ? `Code change, version ${pr.codeChangeArtifactVersion}, for “${pr.task.title}”` : `Code change for “${pr.task.title}”`}
          className={`w-fit text-sm ${LINK}`}
        >
          {pr.codeChangeArtifactVersion ? `Code change, version ${pr.codeChangeArtifactVersion}` : 'Code change'}
        </Link>
      ) : null}
    </section>
  );
}

