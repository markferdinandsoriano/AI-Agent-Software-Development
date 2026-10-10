import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { memberListResponseSchema } from '@aico/shared';
import { Button, Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableHead, TableHeader, TableRow } from '@aico/ui';
import { MemberRow } from '@/components/settings/member-row';
import { ApiErrorState } from '@/components/states/api-error-state';
import { apiGet } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Members' };

const PAGE_SIZE = 50;

export default async function MembersPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const cursor = z.uuid().safeParse((await searchParams).cursor);
  const query = new URLSearchParams({ limit: String(PAGE_SIZE), ...(cursor.success ? { cursor: cursor.data } : {}) });
  const [me, members] = await Promise.all([getMe(), apiGet(`/api/v1/members?${query.toString()}`, memberListResponseSchema)]);
  const actorRole = getActiveRole(me);
  if (!members.ok) return <ApiErrorState error={members.error} />;
  if (!me.ok || !actorRole) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Members</CardTitle>
      </CardHeader>
      <CardContent>
        <Table containerLabel="Members">
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Joined</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.data.items.map((member) => (
              <MemberRow
                key={member.id}
                member={member}
                actorRole={actorRole}
                isSelf={member.userId === me.data.user.id}
                joined={formatDateTime(member.joinedAt)}
              />
            ))}
          </TableBody>
        </Table>
        <nav aria-label="Member pages" className="mt-3 flex gap-2 empty:hidden">
          {cursor.success ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/settings/members">First page</Link>
            </Button>
          ) : null}
          {members.data.nextCursor ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/settings/members?cursor=${encodeURIComponent(members.data.nextCursor)}`}>Next page</Link>
            </Button>
          ) : null}
        </nav>
        <p role="status" className="sr-only">
          {cursor.success ? 'Showing a later page of members' : 'Showing the first page of members'}
        </p>
      </CardContent>
    </Card>
  );
}
