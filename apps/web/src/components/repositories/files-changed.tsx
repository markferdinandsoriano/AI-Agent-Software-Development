import type { DiffStat } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { changeWord, diffIntro } from '@/lib/repositories/format';
import { MONO } from './parts';

function Lines({ stat }: { stat: DiffStat }) {
  if (stat.binary) return <>Binary</>;
  return (
    <>
      <span aria-hidden="true">
        +{stat.additions} −{stat.deletions}
      </span>
      <span className="sr-only">
        {stat.additions} added, {stat.deletions} removed
      </span>
    </>
  );
}

/**
 * Files changed (Phase 4 ux §5.5), from the orchestrator's diff stats: every file, sorted by path, with words and
 * numbers only (no coloured bars). Phones get one column with the change and lines under the path, so 60 long paths
 * never scroll the page sideways.
 */
export function FilesChanged({ stats }: { stats: readonly DiffStat[] }) {
  if (stats.length === 0) return <p className="text-sm text-muted-foreground">File details weren’t recorded for this pull request.</p>;
  const sorted = [...stats].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground tabular-nums">
        {diffIntro(stats)}. Counted by the system from the commit, not reported by the agent.
      </p>
      <Table containerLabel="Files changed">
        <TableHeader>
          <TableRow>
            <TableHead>File</TableHead>
            <TableHead className="hidden sm:table-cell">Change</TableHead>
            <TableHead className="hidden sm:table-cell">Lines</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((stat) => (
            <TableRow key={stat.path}>
              <TableRowHeader className="align-top">
                <span className={`block ${MONO}`}>{stat.path}</span>
                <span className="block text-xs text-muted-foreground tabular-nums sm:hidden">
                  {changeWord(stat.change)} · <Lines stat={stat} />
                </span>
              </TableRowHeader>
              <TableCell className="hidden align-top sm:table-cell">{changeWord(stat.change)}</TableCell>
              <TableCell className="hidden align-top whitespace-nowrap tabular-nums sm:table-cell">
                <Lines stat={stat} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
