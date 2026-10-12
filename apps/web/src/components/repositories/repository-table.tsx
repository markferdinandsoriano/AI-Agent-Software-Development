import Link from 'next/link';
import type { RepositorySummary } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { originWord, providerBadge } from '@/lib/repositories/format';
import { MONO, ProviderBadge, RepositoryStatusBadge } from './parts';

const TABLET_UP = 'hidden sm:table-cell';
const DESKTOP = 'hidden lg:table-cell';

/** "{o} open · {m} merged", or "None yet" (counts are never announced). */
export function pullRequestCountText(counts: { open: number; merged: number }): string {
  return counts.open === 0 && counts.merged === 0 ? 'None yet' : `${counts.open} open · ${counts.merged} merged`;
}

/** The target branch, and "Switching to {pending}" while a change is waiting (GitHub ux §3.3). */
function TargetCell({ repository }: { repository: RepositorySummary }) {
  return (
    <>
      <span className={MONO}>{repository.targetBranch}</span>
      {repository.pendingTargetBranch ? (
        <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
          Switching to <span className={MONO}>{repository.pendingTargetBranch}</span>
        </span>
      ) : null}
    </>
  );
}

/**
 * One row per repository, newest first (Phase 4 ux §3.2; GitHub ux §3.3). The repository name is the row's only link.
 * Phones keep the row header with two muted lines (project · provider · origin, then the target); tablets add status,
 * provider, origin and target; desktops show all eight columns.
 */
export function RepositoryTable({ items }: { items: readonly RepositorySummary[] }) {
  return (
    <Table containerLabel="Repositories">
      <TableHeader>
        <TableRow>
          <TableHead>Repository</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className={DESKTOP}>Project</TableHead>
          <TableHead className={TABLET_UP}>Provider</TableHead>
          <TableHead className={TABLET_UP}>Origin</TableHead>
          <TableHead className={TABLET_UP}>Target branch</TableHead>
          <TableHead className={DESKTOP}>Pull requests</TableHead>
          <TableHead className={DESKTOP}>Created</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((repository) => (
          <TableRow key={repository.id}>
            <TableRowHeader className="align-top">
              <Link href={`/repositories/${repository.id}`} className="inline-block py-1 font-mono text-sm underline underline-offset-4 [overflow-wrap:anywhere]">
                {repository.name}
              </Link>
              <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere] sm:hidden">
                {repository.project.name} · {providerBadge(repository.provider).label} · {originWord(repository.origin)}
              </span>
              <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere] sm:hidden">
                Target: <span className={MONO}>{repository.targetBranch}</span>
              </span>
              <span className="hidden text-xs text-muted-foreground [overflow-wrap:anywhere] sm:block lg:hidden">{repository.project.name}</span>
            </TableRowHeader>
            <TableCell className="align-top">
              <RepositoryStatusBadge status={repository.status} origin={repository.origin} pendingTargetBranch={repository.pendingTargetBranch} />
            </TableCell>
            <TableCell className={`${DESKTOP} align-top [overflow-wrap:anywhere]`}>{repository.project.name}</TableCell>
            <TableCell className={`${TABLET_UP} align-top`}>
              <ProviderBadge provider={repository.provider} />
            </TableCell>
            <TableCell className={`${TABLET_UP} align-top`}>{originWord(repository.origin)}</TableCell>
            <TableCell className={`${TABLET_UP} align-top`}>
              <TargetCell repository={repository} />
            </TableCell>
            <TableCell className={`${DESKTOP} align-top whitespace-nowrap tabular-nums`}>{pullRequestCountText(repository.pullRequestCounts)}</TableCell>
            <TableCell className={`${DESKTOP} align-top whitespace-nowrap text-muted-foreground`}>
              <time dateTime={repository.createdAt}>{formatDateTime(repository.createdAt)}</time>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
