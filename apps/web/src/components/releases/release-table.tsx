import Link from 'next/link';
import type { ReleaseSummary } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { Sha } from '@/components/repositories/parts';
import { formatDateTime } from '@/lib/format';
import { IN_FLIGHT_STATUSES, phaseShort, releaseStatusBadge, releaseVerdictBadge } from '@/lib/releases/format';
import { LINK, None, ReleaseStatusBadge, ReleaseVerdictBadge } from './parts';

const TABLET = 'hidden sm:table-cell';
const DESKTOP = 'hidden lg:table-cell';

/**
 * The releases table (Phase 6 ux §4.2): the tag is the row's only link; project names are text. Phone keeps the row
 * header with two muted lines; tablet adds Status, Verdict and In production.
 */
export function ReleaseTable({ items, freezeActive }: { items: readonly ReleaseSummary[]; freezeActive: boolean }) {
  return (
    <Table containerLabel="Releases">
      <TableHeader>
        <TableRow>
          <TableHead>Release</TableHead>
          <TableHead className={TABLET}>Status</TableHead>
          <TableHead className={DESKTOP}>Commit</TableHead>
          <TableHead className={TABLET}>Verdict</TableHead>
          <TableHead className={TABLET}>In production</TableHead>
          <TableHead className={DESKTOP}>Created</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((release) => {
          const phase = release.phase && IN_FLIGHT_STATUSES.includes(release.status) ? phaseShort(release.phase, { freezeActive, fixRound: release.fixRound + 1 }) : null;
          return (
            <TableRow key={release.id}>
              <TableRowHeader className="align-top">
                <Link href={`/releases/${release.id}`} className={`${LINK} font-mono text-xs`}>
                  {release.finalTag ?? release.tag}
                </Link>
                {release.finalTag ? <span className="block text-xs text-muted-foreground">candidate {release.candidate}</span> : null}
                <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {release.project.name}
                  <span className="sm:hidden">
                    {' '}
                    · {releaseStatusBadge(release.status).label}
                    {phase ? ` · ${phase}` : ''}
                  </span>
                </span>
                <span className="block text-xs text-muted-foreground sm:hidden">
                  {release.inProduction ? 'In production' : '—'} · {release.verdict ? releaseVerdictBadge(release.verdict).label : 'no verdict yet'}
                </span>
              </TableRowHeader>
              <TableCell className={`${TABLET} align-top`}>
                <ReleaseStatusBadge status={release.status} />
                {phase ? <span className="block pt-1 text-xs text-muted-foreground">{phase}</span> : null}
              </TableCell>
              <TableCell className={`${DESKTOP} align-top`}>
                <Sha sha={release.commitSha} prefix={false} />
              </TableCell>
              <TableCell className={`${TABLET} align-top`}>
                <ReleaseVerdictBadge verdict={release.verdict} />
              </TableCell>
              <TableCell className={`${TABLET} align-top`}>{release.inProduction ? <span className="font-medium">In production</span> : <None label="not in production" />}</TableCell>
              <TableCell className={`${DESKTOP} align-top whitespace-nowrap`}>
                <time dateTime={release.createdAt}>{formatDateTime(release.createdAt)}</time>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

