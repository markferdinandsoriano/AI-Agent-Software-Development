import Link from 'next/link';
import type { Defect } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { BlockingWord, DefectStatusBadge, Dot, LINK, SeverityBadge } from '@/components/quality/parts';
import { formatDateTime } from '@/lib/format';
import { defectSourceWord, defectStatusBadge, severityBadge } from '@/lib/quality/format';

const TABLET = 'hidden sm:table-cell';
const DESKTOP = 'hidden lg:table-cell';

/**
 * The defects table (Phase 5 ux §6.2): newest first, the title the row's only link (the detail page links the project
 * and pull request). Phone: the row header with two muted lines; tablet: Defect, Severity, Status, Source; desktop: all.
 */
export function DefectTable({ items, from }: { items: readonly Defect[]; from: string }) {
  return (
    <Table containerLabel="Defects">
      <TableHeader>
        <TableRow>
          <TableHead>Defect</TableHead>
          <TableHead className={TABLET}>Severity</TableHead>
          <TableHead className={TABLET}>Status</TableHead>
          <TableHead className={TABLET}>Source</TableHead>
          <TableHead className={DESKTOP}>Project</TableHead>
          <TableHead className={DESKTOP}>Pull request</TableHead>
          <TableHead className={DESKTOP}>Found</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((defect) => {
          const pr = defect.pullRequest ? `PR #${defect.pullRequest.number}` : null;
          return (
            <TableRow key={defect.id}>
              <TableRowHeader className="align-top">
                <Link href={`/defects/${defect.id}?from=${encodeURIComponent(from)}`} className={`${LINK} whitespace-pre-wrap`}>
                  {defect.title}
                </Link>
                <span className="block text-xs text-muted-foreground sm:hidden">
                  {severityBadge(defect.severity).label} · {defectStatusBadge(defect.status).label}
                  {defect.status === 'open' && defect.blocking ? ', blocking' : ''} · {defectSourceWord(defect.source)}
                </span>
                <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere] sm:hidden">
                  {defect.project.name}
                  {pr ? ` · ${pr}` : ''}
                </span>
                <span className="hidden text-xs text-muted-foreground [overflow-wrap:anywhere] sm:block lg:hidden">
                  {defect.project.name}
                  {pr ? ` · ${pr}` : ''} · <time dateTime={defect.createdAt}>{formatDateTime(defect.createdAt)}</time>
                </span>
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
              <TableCell className={`${DESKTOP} align-top [overflow-wrap:anywhere]`}>{defect.project.name}</TableCell>
              <TableCell className={`${DESKTOP} align-top tabular-nums`}>
                {defect.pullRequest ? (
                  `#${defect.pullRequest.number}`
                ) : (
                  <>
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">none</span>
                  </>
                )}
              </TableCell>
              <TableCell className={`${DESKTOP} align-top whitespace-nowrap`}>
                <time dateTime={defect.createdAt}>{formatDateTime(defect.createdAt)}</time>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
