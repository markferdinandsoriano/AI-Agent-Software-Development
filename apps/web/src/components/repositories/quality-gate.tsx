import type { PullRequestDetail } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { AnchorLink } from '@/components/artifacts/anchor';
import { Dot, GateResultBadge } from '@/components/quality/parts';
import { RefreshButton } from '@/components/states/refresh-button';
import { reviewKindWord, roundLabel } from '@/lib/quality/format';
import { fixRoundsLine, gateExplanations, gateRows, gateRunningLine, gateSummary, type GateRow } from '@/lib/quality/gates';
import { shortSha } from '@/lib/repositories/format';
import { DownloadLog } from './checks';

export const QUALITY_GATE_HEADING_ID = 'quality-gate-heading';
const TABLET = 'hidden sm:table-cell';
const DESKTOP = 'hidden lg:table-cell';

function None() {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">none</span>
    </>
  );
}

/** "Download log" for check gates, "Read the review" for review gates, "—" otherwise (§3.2 Details column). */
function Details({ row, pullRequestId }: { row: GateRow; pullRequestId: string }) {
  if (row.checkRun && row.result.family === 'result') return <DownloadLog run={row.checkRun} pullRequestId={pullRequestId} />;
  if (row.review && row.result.family === 'result') {
    return (
      <AnchorLink
        targetId={`review-${row.review.id}`}
        aria-label={`Read the ${reviewKindWord(row.review.kind)} review, ${roundLabel(row.review.round).toLowerCase()}`}
        className="inline-block py-1 underline underline-offset-4"
      >
        Read the review
      </AnchorLink>
    );
  }
  return <None />;
}

/**
 * The quality gate (Phase 5 ux §3.2–3.4): a summary sentence, the fix-round count, eight rows in the fixed order with
 * words (never colour alone), the explanations under the table and a running line from recorded data. Phone: Gate and
 * Details, with the rest as a muted line; tablet adds Required and Result; desktop shows all six columns.
 */
export function QualityGateSection({
  pr,
  running,
  defects,
}: {
  pr: PullRequestDetail;
  running: boolean;
  defects: readonly { source: string; severity: string; blocking: boolean }[];
}) {
  const heading = (
    <>
      <h2 id={QUALITY_GATE_HEADING_ID} className="text-lg font-semibold">
        Quality gate
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        Install, build, lint and test run in isolated containers without network; the dependency audit sees only the dependency files. The secret scan
        runs before anything is pushed. Reviews start only after all of these pass.
      </p>
    </>
  );
  if (pr.gatePolicy && pr.gates.length === 0) {
    return (
      <section aria-labelledby={QUALITY_GATE_HEADING_ID} className="grid min-w-0 gap-3">
        {heading}
        <p className="text-sm">The quality gate for this pull request isn’t available.</p>
        <RefreshButton />
      </section>
    );
  }
  const rows = gateRows(pr);
  const summary = gateSummary(pr, rows);
  const rounds = fixRoundsLine(pr);
  const explanations = gateExplanations(pr, rows, defects);
  const runningLine = gateRunningLine(pr, rows, running);
  const rebased = pr.reviewedHeadSha !== null && pr.reviewedHeadSha !== pr.headSha;
  return (
    <section aria-labelledby={QUALITY_GATE_HEADING_ID} className="grid min-w-0 gap-3">
      {heading}
      <p className="max-w-prose text-sm">
        <span className="font-medium">{summary.lead}</span>
        {summary.rest}
      </p>
      {rounds ? <p className="text-sm text-muted-foreground tabular-nums">{rounds}</p> : null}
      <Table containerLabel="Quality gate results">
        <TableHeader>
          <TableRow>
            <TableHead>Gate</TableHead>
            <TableHead className={TABLET}>Required</TableHead>
            <TableHead className={TABLET}>Result</TableHead>
            <TableHead className={DESKTOP}>Round</TableHead>
            <TableHead className={DESKTOP}>Duration</TableHead>
            <TableHead>Details</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.gate.gate}>
              <TableRowHeader className="align-top">
                <span className="font-medium">{row.label}</span>
                <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 pt-1 text-xs text-muted-foreground sm:hidden">
                  <GateResultBadge result={row.result} />
                  <Dot />
                  <span>{row.required}</span>
                </span>
                {row.round || row.duration ? (
                  <span className="flex flex-wrap gap-x-1.5 pt-1 text-xs text-muted-foreground tabular-nums lg:hidden">
                    {row.round ? <span>{row.round}</span> : null}
                    {row.round && row.duration ? <Dot /> : null}
                    {row.duration ? <span>{row.duration}</span> : null}
                  </span>
                ) : null}
              </TableRowHeader>
              <TableCell className={`${TABLET} align-top`}>{row.required}</TableCell>
              <TableCell className={`${TABLET} align-top`}>
                <GateResultBadge result={row.result} />
              </TableCell>
              <TableCell className={`${DESKTOP} align-top tabular-nums`}>{row.round ?? <None />}</TableCell>
              <TableCell className={`${DESKTOP} align-top whitespace-nowrap tabular-nums`}>{row.duration ?? <None />}</TableCell>
              <TableCell className="align-top">
                <Details row={row} pullRequestId={pr.id} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rebased && pr.reviewedHeadSha ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          Main moved after the reviews, so install, build, lint and test ran again on commit <code className="font-mono text-xs">{shortSha(pr.headSha)}</code>.
          The reviews, audit and secret scan still apply: the change itself didn’t move.
        </p>
      ) : null}
      {explanations.length > 0 ? (
        <div className="grid gap-1 text-sm text-muted-foreground">
          {explanations.map((line) => (
            <p key={line.key} className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">
              {line.label ? <span className="font-medium text-foreground">{line.label}:</span> : null} {line.text}
              {line.reviewLink ? (
                <>
                  {' '}
                  <AnchorLink targetId={`review-${line.reviewLink.id}`} className="underline underline-offset-4">
                    {line.reviewLink.text}
                  </AnchorLink>
                </>
              ) : null}
            </p>
          ))}
        </div>
      ) : null}
      {runningLine ? <p className="text-sm text-muted-foreground">{runningLine}</p> : null}
    </section>
  );
}
