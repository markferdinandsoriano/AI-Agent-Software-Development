import type { Metadata } from 'next';
import { invitationListResponseSchema, type InvitationStatus, MEMBER_ROLE_LABELS } from '@aico/shared';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@aico/ui';
import { InviteForm } from '@/components/settings/invite-form';
import { RevokeInvitationButton } from '@/components/settings/revoke-invitation-button';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { apiGet } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { invitableRoles } from '@/lib/member-roles';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Invitations' };

const STATUS_VARIANT: Record<InvitationStatus, 'success' | 'neutral' | 'warning' | 'destructive'> = {
  PENDING: 'warning',
  ACCEPTED: 'success',
  REVOKED: 'neutral',
  EXPIRED: 'neutral',
};
const STATUS_LABEL: Record<InvitationStatus, string> = { PENDING: 'Pending', ACCEPTED: 'Accepted', REVOKED: 'Revoked', EXPIRED: 'Expired' };

export default async function InvitationsPage() {
  const role = getActiveRole(await getMe());
  if (!role || !canManage(role)) {
    return (
      <Alert variant="warning" title="Not allowed">
        Only owners and admins can manage invitations.
      </Alert>
    );
  }
  const invitations = await apiGet('/api/v1/invitations', invitationListResponseSchema);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Invite someone</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Alert variant="info" title="Email delivery is not configured">
            Invitations are not emailed. Copy the link after creating an invitation and share it with the person directly.
          </Alert>
          <InviteForm roles={invitableRoles(role)} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Invitations</CardTitle>
        </CardHeader>
        <CardContent>
          {!invitations.ok ? (
            <ApiErrorState error={invitations.error} />
          ) : invitations.data.items.length === 0 ? (
            <EmptyState title="No invitations yet" description="Invitations you create appear here with their status." />
          ) : (
            <Table containerLabel="Invitations">
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Invited by</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invitations.data.items.map((invitation) => (
                  <TableRow key={invitation.id}>
                    <TableHead scope="row" className="h-auto max-w-56 truncate px-3 py-2.5 text-left text-sm font-normal text-foreground">
                      {invitation.email}
                    </TableHead>
                    <TableCell>{MEMBER_ROLE_LABELS[invitation.role]}</TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[invitation.status]}>{STATUS_LABEL[invitation.status]}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{formatDateTime(invitation.expiresAt)}</TableCell>
                    <TableCell>{invitation.invitedBy.name}</TableCell>
                    <TableCell className="text-right">
                      {invitation.status === 'PENDING' ? <RevokeInvitationButton invitationId={invitation.id} email={invitation.email} /> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
