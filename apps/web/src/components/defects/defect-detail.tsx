import Link from 'next/link';
import type { ReactNode } from 'react';
import { AGENT_ROLE_LABELS, type DefectDetail } from '@aico/shared';
import { Cwe, Location, PROSE } from '@/components/quality/parts';
import { formatDateTime } from '@/lib/format';
import { taskAnchorId } from '@/lib/projects/format';
import { categoryWord, defectStatusWord, knownSecretRuleWord, reviewKindWord, roundLabel, roundWord, secretLocation, secretRuleWord } from '@/lib/quality/format';
import { pullRequestStatusWord } from '@/lib/repositories/format';
import { RESOLUTION_HEADING_ID, ResolutionForm } from './resolution-form';

const LINK = 'inline-block py-1 underline underline-offset-4 [overflow-wrap:anywhere]';

function When({ at }: { at: string }) {
  return <time dateTime={at}>{formatDateTime(at)}</time>;
}

function reviewHref(defect: DefectDetail): string | null {
  if (!defect.review || !defect.pullRequest) return null;
  return `/pull-requests/${defect.pullRequest.id}#review-${defect.review.id}`;
}

/** The status sentence with its blocking clause (Phase 5 ux §1.5, §6.4 item 4). */
export function StatusSentence({ defect }: { defect: DefectDetail }) {
  switch (defect.status) {
    case 'open':
      if (defect.blocking && defect.release) {
        return <>Open and blocking: release {defect.release.tag} can’t go to production without a decision while this is open.</>;
      }
      if (defect.blocking) {
        return <>Open and blocking: {defect.pullRequest ? `pull request #${defect.pullRequest.number}` : 'its pull request'} can’t merge while this is open.</>;
      }
      return (
        <>
          Open, not blocking: it was below the blocking severity when it was found, so it is tracked but doesn’t stop a merge.
          {defect.pullRequest?.status === 'merged' ? ' Its pull request merged, so this stays open as known debt until someone resolves it.' : null}
        </>
      );
    case 'fixed': {
      if (defect.source === 'audit') return <>Fixed: a later dependency audit no longer reports this advisory.</>;
      const fixedBy = defect.fixedByReview;
      if (fixedBy && defect.pullRequest) {
        return (
          <>
            Fixed: a later review reported it fixed in{' '}
            <Link href={`/pull-requests/${defect.pullRequest.id}#review-${fixedBy.id}`} className={LINK}>
              {roundWord(fixedBy.round)}
            </Link>
            .
          </>
        );
      }
      return <>Fixed: a later review reported it fixed.</>;
    }
    case 'accepted':
      return (
        <>
          Accepted by {defect.resolvedBy?.name ?? 'an owner or admin'}
          {defect.resolvedAt ? (
            <>
              {' '}
              on <When at={defect.resolvedAt} />
            </>
          ) : null}
          .
        </>
      );
    case 'wont_fix':
      return (
        <>
          Marked won’t fix by {defect.resolvedBy?.name ?? 'an owner or admin'}
          {defect.resolvedAt ? (
            <>
              {' '}
              on <When at={defect.resolvedAt} />
            </>
          ) : null}
          .
        </>
      );
    case 'obsolete':
      return (
        <>
          Obsolete: its pull request closed without merging, so the code it was found in never reached{' '}
          {defect.pullRequest?.baseBranch ? <code className="font-mono text-xs [overflow-wrap:anywhere]">{defect.pullRequest.baseBranch}</code> : 'the target branch'}.
        </>
      );
    default:
      return <>{defect.status}</>;
  }
}

const RUN_WORDS: Record<string, string> = {
  task: 'The coding run',
  security_review: 'The Security review run',
  qa_review: 'The QA review run',
  release_security_review: 'The Security release review run',
  release_qa_verification: 'The QA release verification run',
};

function FoundBy({ defect }: { defect: DefectDetail }) {
  if (defect.release) {
    const releaseHref = `/releases/${defect.release.id}`;
    if (defect.source === 'smoke') {
      return (
        <Link href={`${releaseHref}#verification-heading`} className={LINK}>
          The smoke tests on staging for {defect.release.tag}
        </Link>
      );
    }
    const kind = defect.source === 'release_qa_verification' ? 'QA release verification' : 'security release review';
    return (
      <Link href={defect.releaseReviewId ? `${releaseHref}#review-${defect.releaseReviewId}` : releaseHref} className={LINK}>
        The {kind} of {defect.release.tag}
      </Link>
    );
  }
  if (defect.source === 'secrets') {
    const word = defect.secretRuleId ? knownSecretRuleWord(defect.secretRuleId) : null;
    return (
      <>
        The secret scanner (rule: {word ?? (defect.secretRuleId ? <code className="font-mono text-xs">{defect.secretRuleId}</code> : 'unknown')})
      </>
    );
  }
  if (defect.source === 'audit') return <>The dependency audit (npm advisory database)</>;
  const kind = defect.review ? reviewKindWord(defect.review.kind) : defect.source === 'qa_review' ? 'QA' : 'Security';
  const text = `The ${kind} review, ${roundWord(defect.review?.round ?? defect.round)}`;
  const href = reviewHref(defect);
  return href ? (
    <Link href={href} className={LINK}>
      {text}
    </Link>
  ) : (
    <>{text}</>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** About (§6.4 item 5): a dl, stacked on phones, two columns from `sm`. */
export function DefectAbout({ defect }: { defect: DefectDetail }) {
  const rows: [string, ReactNode][] = [
    [
      'Project',
      <Link key="p" href={`/projects/${defect.project.id}`} className={LINK}>
        {defect.project.name}
      </Link>,
    ],
    [
      'Task',
      <>
        <Link href={`/projects/${defect.project.id}#${taskAnchorId(defect.task.id)}`} className={LINK}>
          “{defect.task.title}”
        </Link>
        <span className="text-muted-foreground"> · {AGENT_ROLE_LABELS[defect.task.role]}</span>
      </>,
    ],
    defect.release
      ? [
          'Release',
          <Link key="r" href={`/releases/${defect.release.id}`} className={`${LINK} font-mono text-xs`}>
            {defect.release.tag}
          </Link>,
        ]
      : [
      'Pull request',
      defect.pullRequest ? (
        <>
          <Link href={`/pull-requests/${defect.pullRequest.id}`} className={LINK}>
            #{defect.pullRequest.number}
          </Link>{' '}
          · {pullRequestStatusWord(defect.pullRequest.status)}
        </>
      ) : (
        <>Repository-wide: every pull request of {defect.repository.name} shares this advisory.</>
      ),
        ],
    ['Found by', <FoundBy key="f" defect={defect} />],
    ['Run', RUN_WORDS[defect.run.purpose] ?? 'The run'],
    [
      'Category',
      <span key="c" className="flex flex-wrap items-baseline gap-x-2">
        <span>{categoryWord(defect.category, defect.source)}</span>
        {defect.cwe ? <Cwe cwe={defect.cwe} /> : null}
      </span>,
    ],
    [
      'Location',
      defect.path ? (
        defect.path.startsWith('agent:') ? (
          capitalize(secretLocation(defect.path))
        ) : (
          <Location path={defect.path} line={defect.line} />
        )
      ) : (
        <>
          <span aria-hidden="true">—</span>
          <span className="sr-only">none</span>
        </>
      ),
    ],
    ['Round', roundLabel(defect.round)],
  ];
  return (
    <section aria-labelledby="defect-about-heading" className="grid gap-2">
      <h2 id="defect-about-heading" className="sr-only">
        About this defect
      </h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-muted-foreground">{term}</dt>
            <dd className="[overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const SECRET_ADVICE = 'Remove the value from the code and load it from configuration; then rotate the credential if it was ever real.';
const ADVISORY = /^https:\/\/(github\.com\/advisories\/|(www\.)?npmjs\.com\/advisories\/)/;

/** Description and recommendation (§6.4 items 6–7), each with its source's caveat first. All of it is text. */
export function DefectText({ defect }: { defect: DefectDetail }) {
  let caveat: ReactNode;
  if (defect.source === 'audit') {
    caveat = (
      <>
        From the npm advisory database, reported by the dependency audit.
        {defect.advisoryUrl && ADVISORY.test(defect.advisoryUrl) ? (
          <>
            {' '}
            <a href={defect.advisoryUrl} target="_blank" rel="noopener noreferrer" className={LINK}>
              Read the advisory <span className="sr-only">(opens in a new tab)</span>
            </a>
          </>
        ) : null}
      </>
    );
  } else if (defect.source === 'secrets') {
    caveat = (
      <>
        Found by the secret scanner ({defect.secretRuleId ? secretRuleWord(defect.secretRuleId) : 'unknown rule'}). The value isn’t stored or shown: only where it
        is and how long it is{defect.secretPreview ? <> ({defect.secretPreview})</> : null}.
      </>
    );
  } else {
    caveat = <>Written by the {defect.source === 'qa_review' ? 'QA' : 'Security'} review agent. It can be wrong; check the code before deciding.</>;
  }
  const recommendation = defect.recommendation.trim();
  return (
    <>
      <section aria-labelledby="defect-description-heading" className="grid gap-2">
        <h2 id="defect-description-heading" className="text-lg font-semibold">
          Description
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">{caveat}</p>
        {defect.category === 'prompt_injection' ? (
          <p className="max-w-prose text-sm text-muted-foreground">
            The changed code or the agent’s text contained instructions addressed to the reviewing agent. The reviewer reported them instead of following them.
          </p>
        ) : null}
        <p className={PROSE}>{defect.description}</p>
      </section>
      <section aria-labelledby="defect-recommendation-heading" className="grid gap-2">
        <h2 id="defect-recommendation-heading" className="text-lg font-semibold">
          Recommendation
        </h2>
        {recommendation ? (
          <p className={PROSE}>{defect.recommendation}</p>
        ) : defect.source === 'secrets' ? (
          <p className={PROSE}>
            {SECRET_ADVICE} <span className="text-muted-foreground">Standard advice from the scanner.</span>
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">None given.</p>
        )}
      </section>
    </>
  );
}

/** Resolution (§6.5): the form for open non-blocking defects (Owner, Admin), the quality-gate route, or the decision. */
export function DefectResolution({ defect, manage }: { defect: DefectDetail; manage: boolean }) {
  let body: ReactNode;
  if (defect.status === 'open' && !defect.blocking) {
    body = manage ? (
      <ResolutionForm defectId={defect.id} projectId={defect.project.id} pullRequestId={defect.pullRequest?.id ?? null} title={defect.title} />
    ) : (
      <p className="text-sm">An owner or admin can accept this defect or mark it won’t fix.</p>
    );
  } else if (defect.status === 'open' && defect.release) {
    body = (
      <p className="max-w-prose text-sm">
        This defect blocks the release, so it’s decided with the production approval, not here.
        {defect.pendingApprovalId ? (
          <>
            {' '}
            <Link href={`/approvals#approval-${defect.pendingApprovalId}`} className={LINK}>
              {manage ? 'Go to the decision' : 'View the decision'}
            </Link>
          </>
        ) : null}
      </p>
    );
  } else if (defect.status === 'open' && defect.pendingApprovalId) {
    body = (
      <p className="max-w-prose text-sm">
        This defect blocks its pull request, so it’s decided with the quality gate, not here.{' '}
        <Link href={`/approvals#approval-${defect.pendingApprovalId}`} className={LINK}>
          {manage ? 'Go to the decision' : 'View the decision'}
        </Link>
      </p>
    );
  } else if (defect.status === 'open') {
    body = (
      <p className="max-w-prose text-sm">
        This defect blocks its pull request, so it’s decided with the quality gate, not here. It becomes fixed when a later review reports it fixed, or
        accepted if an owner or admin accepts the quality gate.
      </p>
    );
  } else {
    const system = defect.status === 'fixed' || defect.status === 'obsolete';
    const fixedHref = defect.fixedByReview && defect.pullRequest ? `/pull-requests/${defect.pullRequest.id}#review-${defect.fixedByReview.id}` : null;
    body = (
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Decision</dt>
        <dd>{capitalize(defectStatusWord(defect.status))}</dd>
        <dt className="text-muted-foreground">By</dt>
        <dd>{defect.resolvedBy?.name ?? (system ? 'The system' : 'An owner or admin')}</dd>
        {defect.resolvedAt ? (
          <>
            <dt className="text-muted-foreground">When</dt>
            <dd>
              <When at={defect.resolvedAt} />
            </dd>
          </>
        ) : null}
        {defect.resolutionReason && (defect.status === 'accepted' || defect.status === 'wont_fix') ? (
          <>
            <dt className="text-muted-foreground">Reason</dt>
            <dd className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">{defect.resolutionReason}</dd>
          </>
        ) : null}
        {defect.status === 'fixed' && fixedHref && defect.fixedByReview ? (
          <>
            <dt className="text-muted-foreground">Reported fixed by</dt>
            <dd>
              <Link href={fixedHref} className={LINK}>
                {reviewKindWord(defect.source === 'qa_review' ? 'qa' : 'security')} review, {roundWord(defect.fixedByReview.round)}
              </Link>
            </dd>
          </>
        ) : null}
      </dl>
    );
  }
  return (
    <section aria-labelledby={RESOLUTION_HEADING_ID} className="grid gap-3">
      <h2 id={RESOLUTION_HEADING_ID} tabIndex={-1} className="text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
        Resolution
      </h2>
      {body}
    </section>
  );
}
