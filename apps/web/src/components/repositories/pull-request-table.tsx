import Link from 'next/link';
import type { PullRequestSummary, RepositoryBranch } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { checkSummaryText, mergeShort, pullRequestStatusBadge, pullRequestStatusWord } from '@/lib/repositories/format';
import { CheckSummaryText, LINK, MONO, PullRequestStatusBadge } from './parts';

const TABLET_UP = 'hidden sm:table-cell';
const DESKTOP = 'hidden lg:table-cell';

const updatedAt = (pr: PullRequestSummary) => pr.mergedAt ?? pr.closedAt ?? pr.createdAt;

/**
 * The phone line: "{status} · {merge short} · {checks}". The merge short is dropped when it only repeats the status
 * ("Merged · Merged", "Closed · Closed") and kept when it adds a reason ("Closed · Closed: project cancelled").
 */
function phoneStateLine(pr: PullRequestSummary, targetBranch: string | null): string {
  const status = pullRequestStatusBadge(pr.status).label;
  const merge = mergeShort(pr.mergeState, pr.baseBranch ?? targetBranch);
  const checks = checkSummaryText(pr.checks, pr.task.status === 'running');
  return (merge === status ? [status, checks] : [status, merge, checks]).join(' · ');
}

/**
 * A repository's pull requests, newest first (Phase 4 ux §4.2). The title is the row's only link. Phones keep the row
 * header (a status, merge and checks line, then the branch); tablets add the state columns, which take over the checks
 * so they never show twice; desktops show all seven.
 */
/** `targetBranch`: the repository's, for pull requests recorded without a base branch (GitHub ux §13 #36). */
export function PullRequestTable({ items, targetBranch = null }: { items: readonly PullRequestSummary[]; targetBranch?: string | null }) {
  return (
    <Table containerLabel="Pull requests">
      <TableHeader>
        <TableRow>
          <TableHead>Pull request</TableHead>
          <TableHead className={TABLET_UP}>Status</TableHead>
          <TableHead className={TABLET_UP}>Merge</TableHead>
          <TableHead className={TABLET_UP}>Checks</TableHead>
          <TableHead className={DESKTOP}>Task</TableHead>
          <TableHead className={DESKTOP}>Branch</TableHead>
          <TableHead className={DESKTOP}>Updated</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((pr) => {
          const at = updatedAt(pr);
          return (
            <TableRow key={pr.id}>
              <TableRowHeader className="min-w-40 align-top">
                <Link href={`/pull-requests/${pr.id}`} className={LINK}>
                  <span className="tabular-nums">#{pr.number}</span> {pr.title}
                </Link>
                <span className="block text-xs text-muted-foreground sm:hidden">
                  {phoneStateLine(pr, targetBranch)}
                </span>
                <span className="hidden text-xs text-muted-foreground [overflow-wrap:anywhere] sm:block lg:hidden">
                  {pr.task.title} · Updated <time dateTime={at}>{formatDateTime(at)}</time>
                </span>
                <span className={`block text-muted-foreground lg:hidden ${MONO}`}>{pr.branch}</span>
              </TableRowHeader>
              <TableCell className={`${TABLET_UP} align-top`}>
                <PullRequestStatusBadge status={pr.status} />
              </TableCell>
              <TableCell className={`${TABLET_UP} align-top`}>{mergeShort(pr.mergeState, pr.baseBranch ?? targetBranch)}</TableCell>
              <TableCell className={`${TABLET_UP} align-top`}>
                <CheckSummaryText summary={pr.checks} running={pr.task.status === 'running'} />
              </TableCell>
              <TableCell className={`${DESKTOP} align-top [overflow-wrap:anywhere]`}>{pr.task.title}</TableCell>
              <TableCell className={`${DESKTOP} align-top ${MONO}`}>{pr.branch}</TableCell>
              <TableCell className={`${DESKTOP} align-top whitespace-nowrap text-muted-foreground`}>
                <time dateTime={at}>{formatDateTime(at)}</time>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/**
 * Agent branches (§4.3, U-2; GitHub ux §6.4, C-28): the target branch first, then one per pull request, newest first.
 * Derived from the pull requests, not from GitHub (the GitHub branches section lists those).
 */
export function BranchList({ targetBranch, branches, partial }: { targetBranch: string; branches: readonly RepositoryBranch[]; partial: boolean }) {
  return (
    <div className="grid gap-2">
      <ul className="grid gap-1 text-sm">
        <li className="flex flex-wrap items-baseline gap-x-2">
          <span className={MONO}>{targetBranch}</span>
          <span className="text-muted-foreground">· target branch</span>
        </li>
        {branches.map((branch) => (
          <li key={branch.pullRequestId} className="flex flex-wrap items-baseline gap-x-2">
            <span className={MONO}>{branch.name}</span>
            <span aria-hidden="true" className="text-muted-foreground">
              ·
            </span>
            <Link href={`/pull-requests/${branch.pullRequestId}`} className={LINK}>
              PR #{branch.pullRequestNumber}
            </Link>
            <span className="text-muted-foreground">· {pullRequestStatusWord(branch.status)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Branches are listed from pull requests. A branch whose pull request merged or closed stays in the list as a record.
        {partial ? ' Showing branches for the pull requests on this page.' : null}
      </p>
    </div>
  );
}
