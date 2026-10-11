import Link from 'next/link';
import type { ReactNode } from 'react';
import type { ReleaseDefect, ReleaseReview, ReleaseReviewDetail, Severity } from '@aico/shared';
import { severityAtLeast } from '@aico/shared';
import { Alert, Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { BlockingWord, Cwe, Dot, LINK, Location, MONO, PROSE, SeverityBadge, SUMMARY_ROW, VerdictBadge } from '@/components/quality/parts';
import { RefreshButton } from '@/components/states/refresh-button';
import type { ApiError } from '@/lib/api/request';
import { formatDateTime } from '@/lib/format';
import { categoryWord, defectStatusWord, sortDefects } from '@/lib/quality/format';
import { criterionStatusWord, evidenceKindWord, releaseCategoryWord, releaseReviewHeading, releaseReviewVerdictLine } from '@/lib/releases/format';

/** A release review's document as fetched by the page: each fetch fails on its own. */
export type ReleaseReviewDocument = { ok: true; data: ReleaseReviewDetail } | { ok: false; error: ApiError };

const CAVEAT =
  'Written by an AI agent. It read the whole app with read-only access, can miss problems, and can be misled by text in the code or the smoke-test output. The checks above don’t depend on any agent.';
const DECIDED = 'Decided by the system from the severities, not by the agent.';

interface Context {
  tag: string;
  block: Severity | null;
  defectsById: ReadonlyMap<string, ReleaseDefect>;
}

type Finding = {
  id: string;
  severity: Severity;
  category: string;
  cwe?: string;
  path?: string;
  line?: number;
  endLine?: number;
  title: string;
  description: string;
  recommendation: string;
};

const blockingCount = (counts: ReleaseReview['counts'], block: Severity | null) =>
  block === null ? 0 : (['critical', 'high', 'medium', 'low'] as const).filter((s) => severityAtLeast(s, block)).reduce((sum, s) => sum + counts[s], 0);

function FindingItem({ finding, defectId, ctx }: { finding: Finding; defectId: string | undefined; ctx: Context }) {
  const blocking = ctx.block ? severityAtLeast(finding.severity, ctx.block) : null;
  const defect = defectId ? ctx.defectsById.get(defectId) : undefined;
  return (
    <li>
      <article aria-label={finding.title} className="grid gap-1.5 rounded-md border border-border p-3">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <SeverityBadge severity={finding.severity} />
          {blocking !== null ? <BlockingWord blocking={blocking} /> : null}
          <span>{releaseCategoryWord(finding.category) ?? categoryWord(finding.category)}</span>
          {finding.cwe ? <Cwe cwe={finding.cwe} /> : null}
          <code className={`${MONO} text-muted-foreground`}>{finding.id}</code>
        </p>
        <p className={`${PROSE} font-medium`}>{finding.title}</p>
        {finding.path ? (
          <p className="text-sm">
            In <Location path={finding.path} line={finding.line} endLine={finding.endLine} />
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

/** A `must` id left not verified (REQ-59): the system's finding, shown from its defect. */
function SynthesizedFinding({ traceId, defectId, ctx }: { traceId: string; defectId: string; ctx: Context }) {
  const defect = ctx.defectsById.get(defectId);
  return (
    <li>
      <article aria-label={defect?.title ?? `${traceId} is not verified`} className="grid gap-1.5 rounded-md border border-border p-3">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {defect ? <SeverityBadge severity={defect.severity} /> : null}
          {defect ? <BlockingWord blocking={defect.blocking} /> : null}
          <span>Missing verification</span>
          <Badge variant="outline">Added by the system</Badge>
        </p>
        {defect ? <p className={`${PROSE} font-medium`}>{defect.title}</p> : null}
        <p className="max-w-prose text-sm text-muted-foreground">
          <code className={MONO}>{traceId}</code> is a must-have and wasn’t verified, so the system recorded a high-severity finding.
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

function Coverage({ detail, criteria }: { detail: ReleaseReviewDetail; criteria: Extract<NonNullable<ReleaseReviewDetail['document']>, { kind: 'qa_verification' }>['content']['criteria'] }) {
  const verified = criteria.filter((c) => c.status === 'verified').length;
  return (
    <div className="grid gap-2">
      <h4 className="text-sm font-semibold">
        Requirements and stories ({verified} of {criteria.length} verified)
      </h4>
      {criteria.length === 0 ? (
        <p className="text-sm text-muted-foreground">No requirements or stories were listed.</p>
      ) : (
        <Table containerLabel={`Requirement coverage, QA release verification of ${detail.release.tag}`}>
          <TableHeader>
            <TableRow>
              <TableHead>Id</TableHead>
              <TableHead className="hidden sm:table-cell">Status</TableHead>
              <TableHead className="hidden sm:table-cell">Evidence</TableHead>
              <TableHead className="hidden sm:table-cell">Notes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {criteria.map((criterion) => (
              <TableRow key={criterion.traceId}>
                <TableRowHeader className="align-top">
                  <code className={MONO}>{criterion.traceId}</code>
                  <span className="grid gap-0.5 pt-1 text-xs sm:hidden">
                    <span>Status: {criterionStatusWord(criterion.status)}</span>
                    {criterion.evidence.length > 0 ? <span>Evidence: {criterion.evidence.map((e) => `${evidenceKindWord(e.kind)}: ${e.ref}`).join('; ')}</span> : null}
                    {criterion.notes ? <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">Notes: {criterion.notes}</span> : null}
                  </span>
                </TableRowHeader>
                <TableCell className="hidden align-top font-medium sm:table-cell">{criterionStatusWord(criterion.status)}</TableCell>
                <TableCell className="hidden align-top sm:table-cell">
                  {criterion.evidence.length === 0 ? (
                    <span className="text-muted-foreground">None</span>
                  ) : (
                    <ul className="grid gap-0.5">
                      {criterion.evidence.map((evidence, index) => (
                        <li key={index}>
                          {evidenceKindWord(evidence.kind)}: <code className={MONO}>{evidence.ref}</code>
                        </li>
                      ))}
                    </ul>
                  )}
                </TableCell>
                <TableCell className="hidden align-top whitespace-pre-wrap text-sm [overflow-wrap:anywhere] sm:table-cell">{criterion.notes}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function Document({ detail, ctx }: { detail: ReleaseReviewDetail; ctx: Context }) {
  const doc = detail.document;
  if (!doc) return null;
  const byFinding = new Map(detail.findingDefects.map((entry) => [entry.findingId, entry]));
  const findings = sortDefects(
    (doc.content.findings as Finding[]).map((finding) => ({ ...finding, blocking: ctx.block ? severityAtLeast(finding.severity, ctx.block) : false, createdAt: '' })),
  );
  const synthesized = detail.findingDefects.filter((entry) => entry.synthesized);
  const total = findings.length + synthesized.length;
  return (
    <>
      <div className="grid gap-1">
        <h4 className="text-sm font-semibold">Summary</h4>
        <p className={PROSE}>{doc.content.summary}</p>
      </div>
      {doc.kind === 'security_readiness' ? (
        <p className="text-sm">
          Areas checked:{' '}
          {doc.content.scope.length === 0 ? 'None listed.' : <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{doc.content.scope.join(', ')}</span>}
        </p>
      ) : (
        <Coverage detail={detail} criteria={doc.content.criteria} />
      )}
      <div className="grid gap-2">
        <h4 className="text-sm font-semibold">Findings ({total})</h4>
        {total === 0 ? (
          <p className="text-sm text-muted-foreground">No findings.</p>
        ) : (
          <ol className="grid gap-2">
            {findings.map((finding) => (
              <FindingItem key={finding.id} finding={finding} defectId={byFinding.get(finding.id)?.defectId} ctx={ctx} />
            ))}
            {synthesized.map((entry) => (
              <SynthesizedFinding key={entry.findingId} traceId={entry.findingId} defectId={entry.defectId} ctx={ctx} />
            ))}
          </ol>
        )}
      </div>
      {doc.kind === 'security_readiness' ? (
        <div className="grid gap-1">
          <h4 className="text-sm font-semibold">Residual risks ({doc.content.residualRisks.length})</h4>
          {doc.content.residualRisks.length === 0 ? (
            <p className="text-sm text-muted-foreground">None listed.</p>
          ) : (
            <ul className="grid list-disc gap-1 pl-5 text-sm">
              {doc.content.residualRisks.map((risk, index) => (
                <li key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {risk}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {doc.content.previousDefects.length > 0 ? (
        <div className="grid gap-1">
          <h4 className="text-sm font-semibold">Earlier defects ({doc.content.previousDefects.length})</h4>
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

function ReviewArticle({ review, doc, ctx }: { review: ReleaseReview; doc: ReleaseReviewDocument | undefined; ctx: Context }) {
  const headingId = `review-${review.id}-heading`;
  let body: ReactNode = null;
  if (review.verdict === 'error') {
    body = <p className="max-w-prose text-sm">No findings are shown: the agent’s output was invalid even after one correction.</p>;
  } else if (review.verdict !== 'skipped' && review.hasDocument) {
    if (doc?.ok) body = <Document detail={doc.data} ctx={ctx} />;
    else if (doc && doc.error.code === 'ARTIFACT_UNAVAILABLE') {
      const c = review.counts;
      body = (
        <Alert variant="warning" role="note" title="This review can’t be shown">
          Its document failed its integrity check or is missing, so the findings aren’t shown. Counts recorded by the system: {c.critical} critical, {c.high} high,{' '}
          {c.medium} medium, {c.low} low. The defects it created are listed below.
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
      className="grid scroll-mt-20 gap-3 rounded-lg border border-border p-4 outline-none focus:outline-2 focus:outline-ring"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="text-base font-semibold">
          {releaseReviewHeading(review.kind)}
        </h3>
        <VerdictBadge verdict={review.verdict} />
      </div>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        {review.agent ? (
          <>
            <span>
              By{' '}
              <Link href={`/organization/agents/${review.agent.id}`} className={LINK}>
                {review.agent.name}
              </Link>
            </span>
            <Dot />
          </>
        ) : null}
        <time dateTime={review.createdAt}>{formatDateTime(review.createdAt)}</time>
        <Dot />
        <span>candidate {review.candidate}</span>
      </p>
      <p className="max-w-prose text-sm">
        {releaseReviewVerdictLine({ verdict: review.verdict, skipReason: review.skipReason, blocking: blockingCount(review.counts, ctx.block), block: ctx.block })}{' '}
        <span className="text-muted-foreground">{DECIDED}</span>
      </p>
      {review.verdict !== 'skipped' ? <p className="max-w-prose text-sm text-muted-foreground">{CAVEAT}</p> : null}
      {body}
    </article>
  );
}

/**
 * The release reviews (Phase 6 ux §5.5 item 3): Security first, then QA, for this candidate; earlier candidates' reviews
 * in one closed disclosure. Findings, summaries, notes and risks are model text rendered as text with the AI caveat;
 * verdicts and blocking words are the system's.
 */
export function ReleaseReviews({
  reviews,
  docs,
  candidate,
  tag,
  block,
  defects,
  running,
}: {
  reviews: readonly ReleaseReview[];
  docs: Readonly<Record<string, ReleaseReviewDocument>>;
  candidate: number;
  tag: string;
  block: Severity | null;
  defects: readonly ReleaseDefect[];
  /** The reviews are running now (phase `reviewing`). */
  running: string | null;
}) {
  const ctx: Context = { tag, block, defectsById: new Map(defects.map((defect) => [defect.id, defect])) };
  const order = (list: readonly ReleaseReview[]) => [...list].sort((a, b) => (a.kind === b.kind ? b.createdAt.localeCompare(a.createdAt) : a.kind === 'security_readiness' ? -1 : 1));
  const current = order(reviews.filter((review) => review.candidate === candidate));
  const earlier = order(reviews.filter((review) => review.candidate !== candidate));
  return (
    <div className="grid gap-3">
      {running ? <p className="text-sm">{running}</p> : null}
      {current.map((review) => (
        <ReviewArticle key={review.id} review={review} doc={docs[review.id]} ctx={ctx} />
      ))}
      {earlier.length > 0 ? (
        <details className="rounded-md border border-border px-3">
          <summary className={SUMMARY_ROW}>Reviews of earlier candidates ({earlier.length})</summary>
          <div className="grid gap-3 pb-3">
            {earlier.map((review) => (
              <ReviewArticle key={review.id} review={review} doc={docs[review.id]} ctx={ctx} />
            ))}
          </div>
        </details>
      ) : null}
      {current.length === 0 && earlier.length === 0 && !running ? <p className="text-sm text-muted-foreground">No review recorded yet.</p> : null}
    </div>
  );
}
