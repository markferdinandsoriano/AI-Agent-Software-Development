import type { Metadata } from 'next';
import { invitationListResponseSchema, type InvitationStatus, MEMBER_ROLE_LABELS } from '@aico/shared';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { InviteForm } from '@/components/settings/invite-form';
import { RevokeInvitationButton } from '@/components/settings/revoke-invitation-button';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { apiGet } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { canRevokeInvitation, invitableRoles } from '@/lib/member-roles';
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

/** The API returns at most this many invitations (newest first) with no cursor. */
const INVITATION_LIST_CAP = 200;

export default async function InvitationsPage() {
  // Started before the role check resolves so the two requests are not serialised; the result is ignored for viewers.
  const invitationsRequest = apiGet('/api/v1/invitations', invitationListResponseSchema);
  const role = getActiveRole(await getMe());
  if (!role || !canManage(role)) {
    return (
      <Alert variant="warning" title="Not allowed">
        Only owners and admins can manage invitations.
      </Alert>
    );
  }
  const invitations = await invitationsRequest;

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
                    <TableRowHeader className="max-w-56 truncate">{invitation.email}</TableRowHeader>
                    <TableCell>{MEMBER_ROLE_LABELS[invitation.role]}</TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[invitation.status]}>{STATUS_LABEL[invitation.status]}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{formatDateTime(invitation.expiresAt)}</TableCell>
                    <TableCell>{invitation.invitedBy.name}</TableCell>
                    <TableCell className="text-right">
                      {invitation.status === 'PENDING' && canRevokeInvitation(role, invitation.role) ? <RevokeInvitationButton invitationId={invitation.id} email={invitation.email} /> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {invitations.ok && invitations.data.items.length >= INVITATION_LIST_CAP ? (
            <p className="mt-3 text-xs text-muted-foreground">Showing the latest {INVITATION_LIST_CAP} invitations.</p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
