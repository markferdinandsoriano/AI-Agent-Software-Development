import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { auditLogListResponseSchema } from '@aico/shared';
import { Button, Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { apiGet } from '@/lib/api/client';
import { describeAuditEntry, formatDateTime } from '@/lib/format';
import { getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Audit log' };

export default async function AuditLogPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const cursor = z.uuid().safeParse((await searchParams).cursor);
  const query = new URLSearchParams({ limit: '50', ...(cursor.success ? { cursor: cursor.data } : {}) });
  const [me, page] = await Promise.all([getMe(), apiGet(`/api/v1/audit-logs?${query.toString()}`, auditLogListResponseSchema)]);
  if (!page.ok) return <ApiErrorState error={page.error} />;
  // Viewers get a redacted log from the API (no IPs); the column is hidden rather than filled with dashes.
  const showIp = getActiveRole(me) !== 'VIEWER';

  return (
    <Card>
      <CardHeader>
        <CardTitle>Audit log</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <p className="text-sm text-muted-foreground">Entries are append-only and cannot be edited or deleted.</p>
        {page.data.items.length === 0 ? (
          <EmptyState title="No entries" description={cursor.success ? 'There are no older entries.' : 'Changes to your organization will appear here.'} />
        ) : (
          <Table containerLabel="Audit log">
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>What happened</TableHead>
                <TableHead>Action</TableHead>
                {showIp ? <TableHead>IP</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.data.items.map((entry) => (
                <TableRow key={entry.id}>
                  <TableRowHeader className="whitespace-nowrap text-muted-foreground">
                    <time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt)}</time>
                  </TableRowHeader>
                  <TableCell className="min-w-56">{describeAuditEntry(entry)}</TableCell>
                  <TableCell>
                    <code className="text-xs">{entry.action}</code>
                  </TableCell>
                  {showIp ? <TableCell className="text-muted-foreground">{entry.ip ?? '—'}</TableCell> : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <p role="status" className="sr-only">
          {cursor.success ? 'Showing older entries' : 'Showing the newest entries'}
        </p>
        <nav aria-label="Audit log pages" className="flex gap-2 empty:hidden">
          {cursor.success ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/settings/audit-log">Newest entries</Link>
            </Button>
          ) : null}
          {page.data.nextCursor ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/settings/audit-log?cursor=${encodeURIComponent(page.data.nextCursor)}`}>Older entries</Link>
            </Button>
          ) : null}
        </nav>
      </CardContent>
    </Card>
  );
}
