import type { Metadata } from 'next';
import { memberListResponseSchema } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableHead, TableHeader, TableRow } from '@aico/ui';
import { MemberRow } from '@/components/settings/member-row';
import { ApiErrorState } from '@/components/states/api-error-state';
import { apiGet } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Members' };

export default async function MembersPage() {
  const [me, members] = await Promise.all([getMe(), apiGet('/api/v1/members?limit=100', memberListResponseSchema)]);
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
        {members.data.nextCursor ? <p className="mt-3 text-xs text-muted-foreground">Showing the first 100 members.</p> : null}
      </CardContent>
    </Card>
  );
}
