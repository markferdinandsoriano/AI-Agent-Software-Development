import Link from 'next/link';
import type { ReactNode } from 'react';
import type { UsageTotals } from '@aico/shared';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader, cn } from '@aico/ui';
import { formatTokens, formatUsd } from '@/lib/projects/format';
import { cacheTokens } from '@/lib/usage/format';

export interface BreakdownRow extends UsageTotals {
  key: string;
  name: string;
  href?: string;
  /** Render the name as an id (monospace). */
  mono?: boolean;
  /** A second, monospace line under the name (a catalog model's id). */
  detail?: string;
  archived?: boolean;
}

/** One provider's subtotal row followed by its models (ux §3.7, "By provider and model"). */
export interface BreakdownGroup {
  key: string;
  subtotal: BreakdownRow;
  rows: BreakdownRow[];
}

const WIDE = 'hidden sm:table-cell';
const NARROW = 'sm:hidden';

/** Total tokens descending, then name; never by cost (REQ-37). */
export function byTokens<T extends { totalTokens: number; name: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => b.totalTokens - a.totalTokens || a.name.localeCompare(b.name));
}

function Cost({ row }: { row: UsageTotals }) {
  if (row.apiEquivalentCostUsd === null) return <>Not reported</>;
  return (
    <>
      {formatUsd(row.apiEquivalentCostUsd)}
      {row.costPartial ? (
        <>
          {' '}partial<span className="sr-only"> (some runs didn’t report a cost)</span>
        </>
      ) : null}
    </>
  );
}

/** The phone line under the name (ux §3.7): the cost column is hidden below `sm`. */
function PhoneCost({ row }: { row: UsageTotals }) {
  return (
    <span className={`${NARROW} block text-xs text-muted-foreground`}>
      {row.apiEquivalentCostUsd === null ? (
        'API-equivalent cost not reported'
      ) : (
        <>
          API-equivalent {formatUsd(row.apiEquivalentCostUsd)}
          {row.costPartial ? (
            <>
              , partial<span className="sr-only"> (some runs didn’t report a cost)</span>
            </>
          ) : null}
        </>
      )}
    </span>
  );
}

function Name({ row }: { row: BreakdownRow }) {
  if (row.href) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <Link href={row.href} className="underline underline-offset-4">
          {row.name}
        </Link>
        {row.archived ? <Badge variant="neutral">Archived</Badge> : null}
      </span>
    );
  }
  if (row.mono) return <code className="font-mono text-xs">{row.name}</code>;
  return (
    <>
      {row.name}
      {row.detail ? <code className="block font-mono text-xs text-muted-foreground">{row.detail}</code> : null}
    </>
  );
}

function Cells({ row, cache }: { row: UsageTotals; cache: boolean }) {
  return (
    <>
      <TableCell className="text-right tabular-nums">{formatTokens(row.runCount)}</TableCell>
      <TableCell className={`${NARROW} text-right tabular-nums`}>{formatTokens(row.totalTokens)}</TableCell>
      <TableCell className={`${WIDE} text-right tabular-nums`}>{formatTokens(row.inputTokens)}</TableCell>
      <TableCell className={`${WIDE} text-right tabular-nums`}>{formatTokens(row.outputTokens)}</TableCell>
      {cache ? <TableCell className={`${WIDE} text-right tabular-nums`}>{formatTokens(cacheTokens(row))}</TableCell> : null}
      <TableCell className={`${WIDE} text-right tabular-nums text-muted-foreground`}>
        <Cost row={row} />
      </TableCell>
    </>
  );
}

function Row({ row, cache, subtotal = false, indent = false }: { row: BreakdownRow; cache: boolean; subtotal?: boolean; indent?: boolean }) {
  return (
    <TableRow>
      <TableRowHeader className={cn('[overflow-wrap:anywhere]', subtotal && 'font-medium', indent && 'pl-7')}>
        <Name row={row} />
        <PhoneCost row={row} />
      </TableRowHeader>
      <Cells row={row} cache={cache} />
    </TableRow>
  );
}

/**
 * One usage breakdown (Phase 7 ux §3.7): rows by total tokens, a footer equal to the page totals (never re-summed),
 * and the API-equivalent cost as a muted last column. Below `sm` the columns are Name, Runs and Tokens, with the
 * cost as a line under the name, so nothing scrolls at 320 px. `groups` renders one `tbody` per provider, each
 * opening with the provider's subtotal row.
 */
export function BreakdownTable({
  noun,
  rangeLabel,
  totals,
  rows,
  groups,
  note,
}: {
  noun: string;
  rangeLabel: string;
  totals: UsageTotals;
  rows?: BreakdownRow[];
  groups?: BreakdownGroup[];
  note?: ReactNode;
}) {
  const sortedGroups = groups ? [...groups].sort((a, b) => b.subtotal.totalTokens - a.subtotal.totalTokens || a.subtotal.name.localeCompare(b.subtotal.name)) : null;
  const flat = rows ? byTokens(rows) : [];
  const all = sortedGroups ? sortedGroups.flatMap((group) => [group.subtotal, ...group.rows]) : flat;
  if (all.length === 0) return <p className="text-sm text-muted-foreground">No runs in this period.</p>;
  const cache = all.some((row) => cacheTokens(row) > 0);
  return (
    <div className="grid gap-2">
      <Table containerLabel={`Usage by ${noun}`}>
        <caption className="sr-only">
          Usage by {noun}, {rangeLabel}
        </caption>
        <TableHeader>
          <TableRow>
            {/* Sentence case like the other headers ("Provider and model", not CSS capitalize's "Provider And Model"). */}
            <TableHead>{noun.charAt(0).toUpperCase() + noun.slice(1)}</TableHead>
            <TableHead className="text-right">
              <span className={NARROW}>Runs</span>
              <span className="hidden sm:inline">Runs started</span>
            </TableHead>
            <TableHead className={`${NARROW} text-right`}>Tokens</TableHead>
            <TableHead className={`${WIDE} text-right`}>Input tokens</TableHead>
            <TableHead className={`${WIDE} text-right`}>Output tokens</TableHead>
            {cache ? <TableHead className={`${WIDE} text-right`}>Cache tokens</TableHead> : null}
            <TableHead className={`${WIDE} text-right`}>API-equivalent cost</TableHead>
          </TableRow>
        </TableHeader>
        {sortedGroups ? (
          sortedGroups.map((group) => (
            <TableBody key={group.key} className="border-b border-border last-of-type:border-0">
              <Row row={group.subtotal} cache={cache} subtotal />
              {byTokens(group.rows).map((row) => (
                <Row key={row.key} row={row} cache={cache} indent />
              ))}
            </TableBody>
          ))
        ) : (
          <TableBody>
            {flat.map((row) => (
              <Row key={row.key} row={row} cache={cache} />
            ))}
          </TableBody>
        )}
        <tfoot className="border-t border-border font-medium">
          <TableRow>
            <TableRowHeader className="font-medium">
              Total
              <PhoneCost row={totals} />
            </TableRowHeader>
            <Cells row={totals} cache={cache} />
          </TableRow>
        </tfoot>
      </Table>
      {note}
    </div>
  );
}
