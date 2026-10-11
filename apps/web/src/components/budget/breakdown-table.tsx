import Link from 'next/link';
import type { ReactNode } from 'react';
import type { UsageTotals } from '@aico/shared';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { formatTokens, formatUsd, usdMicros } from '@/lib/projects/format';

export interface BreakdownRow extends UsageTotals {
  key: string;
  name: string;
  href?: string;
  mono?: boolean;
  archived?: boolean;
}

const NARROW_HIDDEN = 'hidden sm:table-cell';

/** One spend breakdown; rows by cost descending then name, with a footer equal to the page total (REQ-24). */
export function BreakdownTable({ noun, rangeLabel, rows, totals, note }: { noun: string; rangeLabel: string; rows: BreakdownRow[]; totals: UsageTotals; note?: ReactNode }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No spend in this period.</p>;
  const sorted = [...rows].sort((a, b) => {
    const diff = usdMicros(b.costUsd) - usdMicros(a.costUsd);
    return diff > 0n ? 1 : diff < 0n ? -1 : a.name.localeCompare(b.name);
  });
  return (
    <div className="grid gap-2">
      <Table containerLabel={`Spend by ${noun}`}>
        <caption className="sr-only">
          Spend by {noun}, {rangeLabel}
        </caption>
        <TableHeader>
          <TableRow>
            <TableHead className="capitalize">{noun}</TableHead>
            <TableHead className="text-right">Runs started</TableHead>
            <TableHead className={`${NARROW_HIDDEN} text-right`}>Input tokens</TableHead>
            <TableHead className={`${NARROW_HIDDEN} text-right`}>Output tokens</TableHead>
            <TableHead className="text-right">Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((row) => (
            <TableRow key={row.key}>
              <TableRowHeader className="[overflow-wrap:anywhere]">
                {row.href ? (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <Link href={row.href} className="underline underline-offset-4">
                      {row.name}
                    </Link>
                    {row.archived ? <Badge variant="neutral">Archived</Badge> : null}
                  </span>
                ) : row.mono ? (
                  <code className="text-xs">{row.name}</code>
                ) : (
                  row.name
                )}
              </TableRowHeader>
              <TableCell className="text-right tabular-nums">{formatTokens(row.runCount)}</TableCell>
              <TableCell className={`${NARROW_HIDDEN} text-right tabular-nums`}>{formatTokens(row.inputTokens)}</TableCell>
              <TableCell className={`${NARROW_HIDDEN} text-right tabular-nums`}>{formatTokens(row.outputTokens)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatUsd(row.costUsd)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <tfoot className="border-t border-border font-medium">
          <TableRow>
            <TableRowHeader className="font-medium">Total</TableRowHeader>
            <TableCell className="text-right tabular-nums">{formatTokens(totals.runCount)}</TableCell>
            <TableCell className={`${NARROW_HIDDEN} text-right tabular-nums`}>{formatTokens(totals.inputTokens)}</TableCell>
            <TableCell className={`${NARROW_HIDDEN} text-right tabular-nums`}>{formatTokens(totals.outputTokens)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatUsd(totals.costUsd)}</TableCell>
          </TableRow>
        </tfoot>
      </Table>
      {note}
    </div>
  );
}
