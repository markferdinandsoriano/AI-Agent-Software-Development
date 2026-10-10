import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Defect, PullRequestDetail, PullRequestReview, QaReviewOutput, ReviewDetail, SecurityReviewOutput, Severity } from '@aico/shared';
import { severityAtLeast } from '@aico/shared';
import { Alert, Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { BlockingWord, Cwe, Dot, LINK, Location, MONO, PROSE, SeverityBadge, SUMMARY_ROW, VerdictBadge } from '@/components/quality/parts';
import { RefreshButton } from '@/components/states/refresh-button';
import type { ApiError } from '@/lib/api/request';
import { formatDateTime } from '@/lib/format';
import { taskAnchorId } from '@/lib/projects/format';
import { blockScope, categoryWord, coverageWord, defectStatusWord, plural, reviewKindWord, roundLabel, sortDefects } from '@/lib/quality/format';
import { blockingCount } from '@/lib/quality/gates';
import { shortSha } from '@/lib/repositories/format';

export const REVIEWS_HEADING_ID = 'reviews-heading';

/** A review's document as fetched by the page: each fetch fails on its own (U-2). */
export type ReviewDocument = { ok: true; data: ReviewDetail } | { ok: false; error: ApiError };

type Finding = (SecurityReviewOutput['findings'][number] | QaReviewOutput['findings'][number]) & { cwe?: string; endLine?: number };

interface Context {
  pr: PullRequestDetail;
  defectsById: ReadonlyMap<string, Defect>;
  manage: boolean;
}

const DECIDED = 'Decided by the system from the severities, not by the agent.';

function verdictLine(review: PullRequestReview, block: Severity | undefined): string {
  switch (review.verdict) {
    case 'passed': {
      const total = review.counts.critical + review.counts.high + review.counts.medium + review.counts.low;
      const lower = total > 0 ? ` ${plural(total, 'lower-severity finding is', 'lower-severity findings are')} tracked as defects.` : '';
      return `No finding at or above ${block ? blockScope(block) : 'the blocking severity'}.${lower}`;
    }
    case 'changes_requested':
      return `${plural(blockingCount(review.counts, block), 'blocking finding', 'blocking findings')}.`;
    case 'skipped':
      return review.skipReason === 'docs_only' ? 'Only documentation changed.' : 'Turned off in the quality policy.';
    case 'error':
      return 'The agent’s review was invalid even after one correction, so it wasn’t used.';
    default:
      return '';
  }
}

function FindingItem({ finding, block, defectId, ctx }: { finding: Finding; block: Severity | undefined; defectId: string | undefined; ctx: Context }) {
  const blocking = block ? severityAtLeast(finding.severity, block) : null;
  const defect = defectId ? ctx.defectsById.get(defectId) : undefined;
  return (
    <li>
      <article aria-label={finding.title} className="grid gap-1.5 rounded-md border border-border p-3">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <SeverityBadge severity={finding.severity} />
          {blocking !== null ? <BlockingWord blocking={blocking} /> : null}
          <span>{categoryWord(finding.category)}</span>
          {finding.cwe ? <Cwe cwe={finding.cwe} /> : null}
          <code className={`${MONO} text-muted-foreground`}>{finding.id}</code>
        </p>
        <p className={`${PROSE} font-medium`}>{finding.title}</p>
        {finding.path ? (
          <p className="text-sm">
            In <Location path={finding.path} line={finding.line} endLine={finding.endLine} />
          </p>
        ) : null}
        {finding.category === 'prompt_injection' ? (
          <p className="max-w-prose text-sm text-muted-foreground">
            The changed code or the agent’s text contained instructions addressed to the reviewing agent. The reviewer reported them instead of following
            them.
          </p>
        ) : null}
        <p className={PROSE}>{finding.description}</p>
        <p className={PROSE}>
          <span className="font-medium">Recommendation:</span> {finding.recommendation}
        </p>
        {defectId ? (
          <p className="text-sm">
            <Link href={`/defects/${defectId}`} className={LINK}>
              Tracked as a defect{defect ? `: ${defectStatusWord(defect.status)}` : ''}
            </Link>
          </p>
        ) : null}
      </article>
    </li>
  );
}

/** A QA finding the system added for a `not_covered` criterion (REQ-40), shown from its defect. */
function SynthesizedFinding({ defectId, criterionIndex, ctx }: { defectId: string; criterionIndex: number | null; ctx: Context }) {
  const defect = ctx.defectsById.get(defectId);
  return (
    <li>
      <article aria-label={defect?.title ?? `Missing test for criterion ${criterionIndex ?? ''}`} className="grid gap-1.5 rounded-md border border-border p-3">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {defect ? <SeverityBadge severity={defect.severity} /> : null}
          {defect ? <BlockingWord blocking={defect.blocking} /> : null}
          <span>{categoryWord('missing_test')}</span>
          <Badge variant="outline">Added by the system</Badge>
        </p>
        {defect ? <p className={`${PROSE} font-medium`}>{defect.title}</p> : null}
        <p className="max-w-prose text-sm text-muted-foreground">
          Acceptance criterion {criterionIndex ?? 'n'} has no covering test, so the system recorded this as a high-severity missing test.
        </p>
        <p className="text-sm">
          <Link href={`/defects/${defectId}`} className={LINK}>
            Tracked as a defect{defect ? `: ${defectStatusWord(defect.status)}` : ''}
          </Link>
        </p>
      </article>
    </li>
  );
}

function Criteria({ detail, content, ctx }: { detail: ReviewDetail; content: QaReviewOutput; ctx: Context }) {
  const covered = content.criteria.filter((criterion) => criterion.status === 'covered').length;
  const known = ctx.pr.acceptanceCriteria;
  const testPlan = ctx.pr.testPlanArtifactId;
  const missingText = content.criteria.some((criterion) => known[criterion.index - 1] === undefined);
  return (
    <div className="grid gap-2">
      <h5 className="text-sm font-semibold">
        Acceptance criteria ({covered} of {content.criteria.length} covered)
      </h5>
      <Table containerLabel={`Acceptance criteria coverage, QA review ${roundLabel(detail.round).toLowerCase()}`}>
        <TableHeader>
          <TableRow>
            <TableHead>#</TableHead>
            <TableHead className="hidden sm:table-cell">Criterion</TableHead>
            <TableHead className="hidden sm:table-cell">Coverage</TableHead>
            <TableHead className="hidden sm:table-cell">Tests</TableHead>
            <TableHead className="hidden sm:table-cell">Test cases</TableHead>
            <TableHead className="hidden sm:table-cell">Notes</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {[...content.criteria]
            .sort((a, b) => a.index - b.index)
            .map((criterion) => {
              const text = known[criterion.index - 1] ?? `Criterion ${criterion.index}`;
              const coverage = `${coverageWord(criterion.status)}${criterion.status === 'not_covered' ? ' — recorded as a missing test' : ''}`;
              const tests =
                criterion.tests.length === 0 ? (
                  'None'
                ) : (
                  <ul className="grid gap-0.5">
                    {criterion.tests.map((test, index) => (
                      <li key={index}>
                        <code className={MONO}>{test.path}</code>
                        {test.name ? <span className="whitespace-pre-wrap [overflow-wrap:anywhere]"> · {test.name}</span> : null}
                      </li>
                    ))}
                  </ul>
                );
              const cases =
                criterion.testCaseIds.length === 0 ? (
                  'None'
                ) : (
                  <span className="flex flex-wrap gap-x-2">
                    {criterion.testCaseIds.map((id) =>
                      testPlan ? (
                        <Link key={id} href={`/artifacts/${testPlan}#${id}`} className={`${MONO} ${LINK}`}>
                          {id}
                        </Link>
                      ) : (
                        <code key={id} className={MONO}>
                          {id}
                        </code>
                      ),
                    )}
                  </span>
                );
              const notes = criterion.notes ? <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{criterion.notes}</span> : null;
              return (
                <TableRow key={criterion.index}>
                  <TableRowHeader className="align-top">
                    <span className="tabular-nums sm:hidden">#{criterion.index} </span>
                    <span className="hidden tabular-nums sm:inline">{criterion.index}</span>
                    <span className="grid gap-1 pt-1 text-sm sm:hidden">
                      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</span>
                      <span>
                        Coverage: <span className="font-medium">{coverage}</span>
                      </span>
                      <span>Tests: {tests}</span>
                      <span>Test cases: {cases}</span>
                      {notes ? <span>Notes: {notes}</span> : null}
                    </span>
                  </TableRowHeader>
                  <TableCell className="hidden align-top whitespace-pre-wrap [overflow-wrap:anywhere] sm:table-cell">{text}</TableCell>
                  <TableCell className="hidden align-top font-medium sm:table-cell">{coverage}</TableCell>
                  <TableCell className="hidden align-top sm:table-cell">{tests}</TableCell>
                  <TableCell className="hidden align-top sm:table-cell">{cases}</TableCell>
                  <TableCell className="hidden align-top sm:table-cell">{notes}</TableCell>
                </TableRow>
              );
            })}
        </TableBody>
      </Table>
      {missingText ? (
        <p className="text-sm text-muted-foreground">
          Criterion text is on the task:{' '}
          <Link href={`/projects/${ctx.pr.project.id}#${taskAnchorId(ctx.pr.task.id)}`} className={LINK}>
            View the task
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function Document({ detail, ctx }: { detail: ReviewDetail; ctx: Context }) {
  const doc = detail.document;
  if (!doc) return null;
  const block = ctx.pr.gatePolicy?.blockSeverity;
  const byFinding = new Map(detail.findingDefects.map((entry) => [entry.findingId, entry]));
  const findings = sortDefects(
    (doc.content.findings as Finding[]).map((finding) => ({ ...finding, blocking: block ? severityAtLeast(finding.severity, block) : false, createdAt: '' })),
  );
  const synthesized = detail.findingDefects.filter((entry) => entry.synthesized);
  const total = findings.length + synthesized.length;
  return (
    <>
      <p className="max-w-prose text-sm text-muted-foreground">
        Written by an AI agent. It reads code another agent wrote, can miss problems, and can be misled by text in that code. The checks above don’t depend
        on any agent. Review the findings before relying on them.
      </p>
      <div className="grid gap-1">
        <h5 className="text-sm font-semibold">Summary</h5>
        <p className={PROSE}>{doc.content.summary}</p>
      </div>
      {doc.kind === 'security' ? (
        <p className="text-sm">
          Areas checked:{' '}
          {doc.content.scope.length === 0 ? (
            'None listed.'
          ) : (
            <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{doc.content.scope.join(', ')}</span>
          )}
        </p>
      ) : (
        <Criteria detail={detail} content={doc.content} ctx={ctx} />
      )}
      <div className="grid gap-2">
        <h5 className="text-sm font-semibold">Findings ({total})</h5>
        {total === 0 ? (
          <p className="text-sm text-muted-foreground">No findings.</p>
        ) : (
          <ol className="grid gap-2">
            {findings.map((finding) => (
              <FindingItem key={finding.id} finding={finding} block={block} defectId={byFinding.get(finding.id)?.defectId} ctx={ctx} />
            ))}
            {synthesized.map((entry) => (
              <SynthesizedFinding key={entry.findingId} defectId={entry.defectId} criterionIndex={entry.criterionIndex} ctx={ctx} />
            ))}
          </ol>
        )}
      </div>
      {doc.content.previousDefects.length > 0 ? (
        <div className="grid gap-1">
          <h5 className="text-sm font-semibold">Earlier defects ({doc.content.previousDefects.length})</h5>
          <ul className="grid gap-1 text-sm">
            {doc.content.previousDefects.map((entry) => {
              const defect = ctx.defectsById.get(entry.defectId);
              return (
                <li key={entry.defectId} className="flex flex-wrap items-baseline gap-x-2">
                  <Link href={`/defects/${entry.defectId}`} className={`${LINK} whitespace-pre-wrap`}>
                    {defect?.title ?? 'a defect no longer listed'}
                  </Link>
                  <Dot />
                  <span className="font-medium">{entry.status === 'fixed' ? 'reported fixed' : 'still present'}</span>
                  {entry.note ? <span className={`${PROSE} text-muted-foreground`}>{entry.note}</span> : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function ReviewArticle({ review, doc, ctx }: { review: PullRequestReview; doc: ReviewDocument | undefined; ctx: Context }) {
  const kind = reviewKindWord(review.kind);
  const headingId = `review-${review.id}-heading`;
  const block = ctx.pr.gatePolicy?.blockSeverity;
  const sameAgent = review.agent !== null && review.agent.id === ctx.pr.agent.id;
  let body: ReactNode = null;
  if (review.verdict === 'error') {
    body = (
      <p className="max-w-prose text-sm">
        No findings are shown: the agent’s output was invalid even after one correction, so the run failed and the pull request was closed. Retrying runs
        the task again from the latest main.
        {ctx.manage ? (
          <>
            {' '}
            An owner or admin can retry it on the{' '}
            <Link href={`/projects/${ctx.pr.project.id}#${taskAnchorId(ctx.pr.task.id)}`} className={LINK}>
              project page
            </Link>
            .
          </>
        ) : null}
      </p>
    );
  } else if (review.verdict !== 'skipped' && review.hasDocument) {
    if (doc?.ok) body = <Document detail={doc.data} ctx={ctx} />;
    else if (doc && doc.error.code === 'ARTIFACT_UNAVAILABLE') {
      const c = review.counts;
      body = (
        <Alert variant="warning" role="note" title="This review can’t be shown">
          Its document failed its integrity check or is missing, so the findings aren’t shown. Counts recorded by the system: {c.critical} critical, {c.high}{' '}
          high, {c.medium} medium, {c.low} low. The defects it created are listed below.
        </Alert>
      );
    } else {
      body = (
        <div className="grid justify-items-start gap-2">
          <p className="text-sm">This review couldn’t be loaded.</p>
          <RefreshButton />
        </div>
      );
    }
  }
  return (
    <article
      id={`review-${review.id}`}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="grid scroll-mt-20 gap-3 rounded-lg border border-border p-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus:outline-2 focus:outline-ring"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="text-base font-semibold">
          {kind} review
        </h4>
        <VerdictBadge verdict={review.verdict} />
      </div>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        {review.agent ? (
          <span>
            By{' '}
            <Link href={`/organization/agents/${review.agent.id}`} className={LINK}>
              {review.agent.name}
            </Link>
          </span>
        ) : null}
        {review.agent ? <Dot /> : null}
        <span>
          commit{' '}
          <code title={review.headSha} className="font-mono text-xs">
            {shortSha(review.headSha)}
          </code>
        </span>
        <Dot />
        <time dateTime={review.createdAt}>{formatDateTime(review.createdAt)}</time>
        <Dot />
        <span>{roundLabel(review.round)}</span>
        {sameAgent ? (
          <>
            <Dot />
            <span>Same agent that wrote the change, in a separate call</span>
          </>
        ) : null}
      </p>
      <p className="max-w-prose text-sm">
        {verdictLine(review, block)} <span className="text-muted-foreground">{DECIDED}</span>
      </p>
      {body}
    </article>
  );
}

function Round({ round, reviews, docs, ctx, current }: { round: number; reviews: PullRequestReview[]; docs: Readonly<Record<string, ReviewDocument>>; ctx: Context; current: boolean }) {
  const headingId = `review-round-${round}`;
  const ordered = [...reviews].sort((a, b) => (a.kind === b.kind ? b.createdAt.localeCompare(a.createdAt) : a.kind === 'security' ? -1 : 1));
  return (
    <section aria-labelledby={headingId} className="grid gap-3">
      <h3 id={headingId} className="text-base font-semibold">
        {round === 0 ? 'First review' : `After fix round ${round}`}
        {current ? (
          <>
            {' '}
            <span className="font-normal text-muted-foreground">(current)</span>
          </>
        ) : null}
      </h3>
      {ordered.map((review) => (
        <ReviewArticle key={review.id} review={review} doc={docs[review.id]} ctx={ctx} />
      ))}
    </section>
  );
}

/**
 * Reviews (Phase 5 ux §4): rounds newest first, the newest open and the rest in one closed disclosure; within a round
 * Security then QA. Findings, summaries and notes are model text rendered as text with the AI caveat; the verdict and
 * the blocking words are the system's. A document that fails its integrity check shows only the recorded counts.
 */
export function ReviewsSection({
  pr,
  docs,
  defects,
  manage,
}: {
  pr: PullRequestDetail;
  docs: Readonly<Record<string, ReviewDocument>>;
  defects: readonly Defect[];
  manage: boolean;
}) {
  const ctx: Context = { pr, defectsById: new Map(defects.map((defect) => [defect.id, defect])), manage };
  const byRound = new Map<number, PullRequestReview[]>();
  for (const review of pr.reviews) byRound.set(review.round, [...(byRound.get(review.round) ?? []), review]);
  const rounds = [...byRound.keys()].sort((a, b) => b - a);
  const [newest, ...earlier] = rounds;
  const reviewedSha = pr.reviewedHeadSha ?? pr.headSha;
  return (
    <section aria-labelledby={REVIEWS_HEADING_ID} className="grid min-w-0 gap-3">
      <h2 id={REVIEWS_HEADING_ID} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
        Reviews
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        The Security and QA agents read the changed code with read-only access to a clean copy of commit{' '}
        <code className="font-mono text-xs">{shortSha(reviewedSha)}</code>. They report findings; the system decides what blocks.
      </p>
      {newest === undefined ? (
        <p className="text-sm text-muted-foreground">No review has run on this pull request yet.</p>
      ) : (
        <Round round={newest} reviews={byRound.get(newest) ?? []} docs={docs} ctx={ctx} current={pr.status === 'open'} />
      )}
      {earlier.length > 0 ? (
        <details className="rounded-md border border-border px-3">
          <summary className={SUMMARY_ROW}>Earlier rounds ({earlier.length})</summary>
          <div className="grid gap-6 pb-3">
            {earlier.map((round) => (
              <Round key={round} round={round} reviews={byRound.get(round) ?? []} docs={docs} ctx={ctx} current={false} />
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}
