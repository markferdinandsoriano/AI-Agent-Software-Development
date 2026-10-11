import Link from 'next/link';
import type { RepositorySummary } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { providerBadge } from '@/lib/repositories/format';
import { ProviderBadge, RepositoryStatusBadge } from './parts';

const WIDE = 'hidden sm:table-cell';

/** "{o} open · {m} merged", or "None yet" (counts are never announced). */
export function pullRequestCountText(counts: { open: number; merged: number }): string {
  return counts.open === 0 && counts.merged === 0 ? 'None yet' : `${counts.open} open · ${counts.merged} merged`;
}

/** One row per repository, newest first (Phase 4 ux §3.2). The repository name is the row's only link. */
export function RepositoryTable({ items }: { items: readonly RepositorySummary[] }) {
  return (
    <Table containerLabel="Repositories">
      <TableHeader>
        <TableRow>
          <TableHead>Repository</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className={WIDE}>Project</TableHead>
          <TableHead className={WIDE}>Provider</TableHead>
          <TableHead className={WIDE}>Pull requests</TableHead>
          <TableHead className={WIDE}>Created</TableHead>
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
                {repository.project.name} · {providerBadge(repository.provider).label}
              </span>
            </TableRowHeader>
            <TableCell className="align-top">
              <RepositoryStatusBadge status={repository.status} />
            </TableCell>
            <TableCell className={`${WIDE} align-top [overflow-wrap:anywhere]`}>{repository.project.name}</TableCell>
            <TableCell className={`${WIDE} align-top`}>
              <ProviderBadge provider={repository.provider} />
            </TableCell>
            <TableCell className={`${WIDE} align-top whitespace-nowrap tabular-nums`}>{pullRequestCountText(repository.pullRequestCounts)}</TableCell>
            <TableCell className={`${WIDE} align-top whitespace-nowrap text-muted-foreground`}>
              <time dateTime={repository.createdAt}>{formatDateTime(repository.createdAt)}</time>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
