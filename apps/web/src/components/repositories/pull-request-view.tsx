import { CheckCircle2, Circle, XCircle } from 'lucide-react';
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { AGENT_ROLE_LABELS, type PullRequestDetail } from '@aico/shared';
import { Alert } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { formatUsd, taskAnchorId } from '@/lib/projects/format';
import { blockScope, isStoppingStatus, plural, roundWord } from '@/lib/quality/format';
import { groupChecksByHead, mergePath, mergeShort, pullRequestStatusWord, stepLabel } from '@/lib/repositories/format';
import { LINK, MONO, Sha } from './parts';

const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';

/** The branch this pull request targets (ADR 0020, REQ-40): history, so a pull request merged before a retarget keeps it. */
function Base({ pr }: { pr: PullRequestDetail }) {
  return <span className={MONO}>{pr.baseBranch}</span>;
}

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
        The task ran again from the latest <Base pr={pr} /> as attempt {newer.attempt}:{' '}
        <Link href={`/pull-requests/${newer.id}`} className={LINK}>
          Pull request #{newer.number}
        </Link>
      </>
    );
  }
  const status = pr.task.status;
  if ((status === 'queued' || status === 'running' || status === 'pending') && pr.attempt < pr.maxAttempts) {
    return (
      <>
        The task runs again from the latest <Base pr={pr} /> as attempt {pr.attempt + 1} of {pr.maxAttempts}.
      </>
    );
  }
  if (status === 'failed') {
    return manage ? <>No attempts were left, so the task failed. An owner or admin can retry it on the project page.</> : <>No attempts were left, so the task failed.</>;
  }
  return null;
}

/** Who rejected a quality gate, from the decided approval (Phase 5 ux §1.9); null when it couldn’t be read. */
export interface GateRejection {
  name: string | null;
  at: string | null;
  reason: string | null;
}

const phase5 = (pr: PullRequestDetail) => !pr.prePhase5;
const lintRequired = (pr: PullRequestDetail) => pr.gates.some((gate) => gate.gate === 'lint' && gate.required);

function reviewers(pr: PullRequestDetail): string {
  const on = pr.gates.filter((gate) => (gate.gate === 'security_review' || gate.gate === 'qa_review') && gate.required).map((gate) => gate.gate);
  if (on.length === 2 || on.length === 0) return 'The Security and QA agents are';
  return on[0] === 'security_review' ? 'The Security agent is' : 'The QA agent is';
}

/** The merge-state sentence (Phase 4 ux §1.6, Phase 5 ux §1.9): built from recorded data only. */
function MergeSentence({ pr, manage, rejection }: { pr: PullRequestDetail; manage: boolean; rejection: GateRejection | null }) {
  const head = <Sha sha={pr.headSha} />;
  const passed = phase5(pr) ? 'The quality gate passed.' : 'Checks passed.';
  const max = pr.gatePolicy?.maxRemediationRounds ?? 0;
  const blocking = pr.defectCounts.blockingOpen;
  switch (pr.mergeState) {
    case 'checks_running':
      if (phase5(pr)) return <>Install, build, {lintRequired(pr) ? 'lint ' : ''}and test are running on {head}.</>;
      return <>Install, build and test are running on {head}.</>;
    case 'scanning':
      return (
        <>
          Install, build, {lintRequired(pr) ? 'lint ' : ''}and test passed on {head}. The dependency audit and the secret scan result are being recorded.
        </>
      );
    case 'reviewing':
      return (
        <>
          Checks and scans passed on {head}. {reviewers(pr)} reviewing the change ({roundWord(pr.remediationRounds)}).
        </>
      );
    case 'remediating': {
      const round = Math.max(pr.remediationRounds, 1);
      return (
        <>
          The reviews found {plural(blocking, 'blocking defect', 'blocking defects')}. The {AGENT_ROLE_LABELS[pr.agent.role]} agent is fixing {blocking === 1 ? 'it' : 'them'} in fix
          round {round} of {max}; checks, scans and reviews then run again on its new commit.
        </>
      );
    }
    case 'awaiting_decision':
      if (max === 0) {
        return (
          <>
            {plural(blocking, 'blocking defect is', 'blocking defects are')} still open. Fix rounds are set to 0 in the quality policy, so blocking findings
            come straight to an owner or admin.
          </>
        );
      }
      return (
        <>
          {plural(blocking, 'blocking defect is', 'blocking defects are')} still open after {pr.remediationRounds} of {max} fix rounds. Nothing merges until an
          owner or admin accepts the risk or rejects this pull request.
        </>
      );
    case 'closed_gate_rejected':
      return (
        <>
          Closed without merging: {rejection?.name ?? 'an owner or admin'} rejected the quality gate
          {rejection?.at ? (
            <>
              {' '}
              <time dateTime={rejection.at}>{formatDateTime(rejection.at)}</time>
            </>
          ) : null}
          .{rejection?.reason ? <> Reason: “<span className="whitespace-pre-wrap">{rejection.reason}</span>”.</> : null} Its open defects were marked
          obsolete.{' '}
          {newerAttempt(pr) ? (
            <AttemptTail pr={pr} manage={manage} />
          ) : pr.task.status === 'failed' ? (
            manage ? (
              'The task failed. An owner or admin can retry it on the project page.'
            ) : (
              'The task failed.'
            )
          ) : null}
        </>
      );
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
      if (waiting.length === 0) return <>{passed} This pull request merges after the tasks it depends on are merged.</>;
      return (
        <>
          {passed} This pull request merges after {quotedTaskLinks(pr, waiting)} {waiting.length === 1 ? 'is' : 'are'} merged.
        </>
      );
    }
    case 'waiting_for_merge':
      return (
        <>
          {passed} Another pull request in this repository is merging now, and this one merges after it. Merges happen one at a time so each starts
          from the latest <Base pr={pr} />.
        </>
      );
    case 'rebasing':
      return (
        <>
          <Base pr={pr} /> changed after this branch was created, so the branch is being updated with the latest <Base pr={pr} />.
        </>
      );
    case 'rerunning_checks':
      return (
        <>
          The branch was updated with the latest <Base pr={pr} />, so install, build and test run again on {head} before it merges.
        </>
      );
    case 'merged':
      return (
        <>
          Merged into <Base pr={pr} />{pr.mergedAt ? <> <time dateTime={pr.mergedAt}>{formatDateTime(pr.mergedAt)}</time></> : null}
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
          Closed without merging: this branch conflicted with changes merged into <Base pr={pr} />. <AttemptTail pr={pr} manage={manage} />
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

/** "The quality gate was accepted by {name} on {date} with {n} blocking defects open." after every sentence (§1.9). */
function AcceptedTail({ pr }: { pr: PullRequestDetail }) {
  const accepted = pr.acceptedGate;
  if (!accepted) return null;
  return (
    <>
      {' '}
      The quality gate was accepted by {accepted.by?.name ?? 'an owner or admin'} on <time dateTime={accepted.at}>{formatDateTime(accepted.at)}</time> with{' '}
      {plural(accepted.defectCount, 'blocking defect', 'blocking defects')} open.
    </>
  );
}

/**
 * Merge state (§5.3): the short word, the sentence, then the four steps to merge as a vertical list of words. Its
 * heading takes focus after a quality-gate decision on this page (Phase 5 ux §7.4).
 */
export function MergeStateSection({ pr, manage, rejection = null }: { pr: PullRequestDetail; manage: boolean; rejection?: GateRejection | null }) {
  const steps = mergePath({
    ...pr,
    maxRounds: pr.gatePolicy?.maxRemediationRounds ?? null,
    gateStopped: pr.gates.some((gate) => gate.required && isStoppingStatus(gate.status)),
  });
  return (
    <section aria-labelledby="merge-state-heading" className="grid gap-3">
      <h2 id="merge-state-heading" tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
        Merge state
      </h2>
      <p className={PROSE}>
        <span className="font-medium">Status:</span> {mergeShort(pr.mergeState, pr.baseBranch)}. <MergeSentence pr={pr} manage={manage} rejection={rejection} />
        <AcceptedTail pr={pr} />
      </p>
      {pr.status === 'merged' && (pr.project.status === 'cancelled' || pr.project.status === 'cancelling') ? (
        <p className="text-sm">
          This change stays in <Base pr={pr} />: cancelling a project doesn’t undo merges.
        </p>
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
          <span className={MONO}>{pr.branch}</span> into <Base pr={pr} />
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
        {pr.gatePolicy ? (
          <>
            <dt className="text-muted-foreground">Quality policy</dt>
            <dd>
              Blocks at {blockScope(pr.gatePolicy.blockSeverity)} or above · up to {plural(pr.gatePolicy.maxRemediationRounds, 'fix round', 'fix rounds')}{' '}
              <span className="text-muted-foreground">(as set when this run started)</span>{' '}
              <Link href="/settings/quality" className={LINK}>
                Current policy
              </Link>
            </dd>
            <dt className="text-muted-foreground">API-equivalent cost</dt>
            <dd className="tabular-nums">
              {formatUsd(pr.cost.codingUsd)} for coding and {formatUsd(pr.cost.reviewUsd)} for reviews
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

/** A pull request opened before Phase 5 (§3.1): a notice instead of an empty gate panel. */
export function PrePhase5Notice({ pr }: { pr: PullRequestDetail }) {
  return (
    <Alert variant="info" role="note" title={pr.status === 'merged' ? 'Merged before quality gates existed' : 'Opened before quality gates existed'}>
      This pull request was checked with install, build and test only. No lint, dependency audit, secret scan or reviews ran, and code merged before Phase 5
      isn’t reviewed afterwards.
    </Alert>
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

