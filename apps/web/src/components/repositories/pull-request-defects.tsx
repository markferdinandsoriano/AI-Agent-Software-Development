import Link from 'next/link';
import type { DefectListResponse, PullRequestDetail } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { BlockingWord, DefectStatusBadge, Dot, LINK, Location, SeverityBadge } from '@/components/quality/parts';
import { ApiErrorState } from '@/components/states/api-error-state';
import type { ApiError } from '@/lib/api/request';
import { defectSourceWord, defectStatusBadge, roundLabel, severityBadge } from '@/lib/quality/format';
import { orderPullRequestDefects, pullRequestCountsLine, totalCount } from '@/lib/quality/defects';

export const PULL_REQUEST_DEFECTS_LIMIT = 50;
const TABLET = 'hidden sm:table-cell';

/**
 * The pull request's defects (Phase 5 ux §5): the API's counts, at most 50 rows ordered open blocking first, and a link
 * to the full list for more. The row's only link is the title. Titles and paths are agent or tool text.
 */
export function PullRequestDefects({
  pr,
  result,
}: {
  pr: PullRequestDetail;
  result: { ok: true; data: DefectListResponse } | { ok: false; error: ApiError };
}) {
  if (!result.ok) {
    return (
      <section aria-labelledby="defects-heading" className="grid min-w-0 gap-3">
        <h2 id="defects-heading" className="text-lg font-semibold">
          Defects
        </h2>
        <ApiErrorState as="h3" error={result.error} />
      </section>
    );
  }
  const { items, counts } = result.data;
  const total = totalCount(counts.byStatus);
  const line = pullRequestCountsLine(counts.byStatus, pr.defectCounts.blockingOpen);
  const rows = orderPullRequestDefects(items).slice(0, PULL_REQUEST_DEFECTS_LIMIT);
  const running = pr.status === 'open';
  return (
    <section aria-labelledby="defects-heading" className="grid min-w-0 gap-3">
      <h2 id="defects-heading" className="text-lg font-semibold">
        Defects ({total})
      </h2>
      {total === 0 || !line ? (
        <p className="text-sm text-muted-foreground">
          {running ? 'No defects yet. Defects are recorded when the scans and reviews find something.' : 'No defects: the scans and reviews found nothing to record.'}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground tabular-nums">{line}</p>
          <Table containerLabel={`Defects in pull request #${pr.number}`}>
            <TableHeader>
              <TableRow>
                <TableHead>Defect</TableHead>
                <TableHead className={TABLET}>Severity</TableHead>
                <TableHead className={TABLET}>Status</TableHead>
                <TableHead className={TABLET}>Source</TableHead>
                <TableHead className={TABLET}>Location</TableHead>
                <TableHead className="hidden lg:table-cell">Round</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((defect) => (
                <TableRow key={defect.id}>
                  <TableRowHeader className="align-top">
                    <Link href={`/defects/${defect.id}`} className={`${LINK} whitespace-pre-wrap`}>
                      {defect.title}
                    </Link>
                    <span className="block text-xs text-muted-foreground sm:hidden">
                      {severityBadge(defect.severity).label} · {defectStatusBadge(defect.status).label}
                      {defect.status === 'open' && defect.blocking ? ', blocking' : ''} · {defectSourceWord(defect.source)}
                    </span>
                    {defect.path ? (
                      <span className="block sm:hidden">
                        <Location path={defect.path} line={defect.line} />
                      </span>
                    ) : null}
                  </TableRowHeader>
                  <TableCell className={`${TABLET} align-top`}>
                    <SeverityBadge severity={defect.severity} />
                  </TableCell>
                  <TableCell className={`${TABLET} align-top`}>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <DefectStatusBadge status={defect.status} />
                      {defect.status === 'open' ? (
                        <>
                          <Dot />
                          <BlockingWord blocking={defect.blocking} />
                        </>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className={`${TABLET} align-top`}>{defectSourceWord(defect.source)}</TableCell>
                  <TableCell className={`${TABLET} align-top`}>
                    {defect.path ? (
                      <Location path={defect.path} line={defect.line} />
                    ) : (
                      <>
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">none</span>
                      </>
                    )}
                  </TableCell>
                  <TableCell className="hidden align-top lg:table-cell">{roundLabel(defect.round)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {total > rows.length ? (
            <Link href={`/defects?pullRequestId=${pr.id}`} className={`w-fit text-sm ${LINK}`}>
              View all {total} defects of this pull request
            </Link>
          ) : null}
          {items.some((defect) => defect.source === 'audit') ? (
            <p className="max-w-prose text-sm text-muted-foreground">
              Dependency audit defects belong to the repository: one accepted advisory stays accepted for later pull requests.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
