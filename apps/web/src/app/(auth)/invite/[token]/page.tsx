import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { type InvitationLookup, invitationLookupResponseSchema, MEMBER_ROLE_LABELS } from '@aico/shared';
import { Alert, Button, Card, CardContent, CardDescription, CardHeader } from '@aico/ui';
import { AcceptInvitationForm } from '@/components/settings/accept-invitation-form';
import { ApiErrorState } from '@/components/states/api-error-state';
import { logoutAction } from '@/lib/actions/auth';
import { apiGet } from '@/lib/api/client';
import { safeNextPath } from '@/lib/paths';
import { getMe } from '@/lib/session';

// The token is a credential: keep the page out of search indexes. Referrer-Policy is set in next.config.ts.
export const metadata: Metadata = { title: 'Invitation', robots: { index: false, follow: false } };

// Also keeps the lookup URL safe: no '/', '.', '?' or '#' can get through, so the token cannot traverse the API path.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl font-semibold">{title}</h1>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm text-muted-foreground">{children}</CardContent>
    </Card>
  );
}

function Intro({ invitation }: { invitation: InvitationLookup }) {
  return (
    <>
      <CardDescription>
        You’ve been invited to join <strong className="text-foreground">{invitation.organizationName}</strong> as{' '}
        <strong className="text-foreground">{MEMBER_ROLE_LABELS[invitation.role]}</strong>.
      </CardDescription>
      {invitation.role === 'OWNER' ? (
        <Alert variant="warning" title="This invitation grants the Owner role" className="mt-3">
          Owners have full control of the organization, including managing members, other owners and all settings. Only accept if you expect this.
        </Alert>
      ) : null}
    </>
  );
}

const UNUSABLE_REASON = { ACCEPTED: 'has already been used', REVOKED: 'was revoked', EXPIRED: 'has expired' } as const;

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invalid = (
    <Message title="This invitation link isn’t valid">
      <p>Check that you copied the whole link, or ask the person who invited you for a new one.</p>
    </Message>
  );
  if (!TOKEN_PATTERN.test(token)) return invalid;

  const [lookup, me] = await Promise.all([apiGet(`/api/v1/invitations/lookup/${token}`, invitationLookupResponseSchema), getMe()]);
  if (!lookup.ok) return lookup.error.code === 'NOT_FOUND' ? invalid : <ApiErrorState as="h1" error={lookup.error} />;
  const invitation = lookup.data;

  if (invitation.status !== 'PENDING') {
    return (
      <Message title="This invitation can’t be used">
        <p>
          The invitation to {invitation.organizationName} {UNUSABLE_REASON[invitation.status]}. Ask an owner or admin for a new link.
        </p>
      </Message>
    );
  }

  const invitePath = safeNextPath(`/invite/${token}`);

  if (me.ok) {
    if (me.data.user.email !== invitation.email) {
      return (
        <Message title="Signed in with a different account">
          <p>
            This invitation is for {invitation.email}, but you’re signed in as {me.data.user.email}.
          </p>
          <form action={logoutAction}>
            <input type="hidden" name="next" value={invitePath} />
            <Button type="submit" variant="outline">
              Sign out and switch account
            </Button>
          </form>
        </Message>
      );
    }
    return (
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold">Join {invitation.organizationName}</h1>
          <Intro invitation={invitation} />
        </CardHeader>
        <CardContent>
          <AcceptInvitationForm token={token} mode="accept" email={invitation.email} />
        </CardContent>
      </Card>
    );
  }

  if (invitation.accountExists) {
    return (
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold">Join {invitation.organizationName}</h1>
          <Intro invitation={invitation} />
        </CardHeader>
        <CardContent className="grid gap-4 text-sm text-muted-foreground">
          <p>An account already exists for {invitation.email}. Sign in to accept.</p>
          <Button asChild>
            <Link href={`/login?next=${encodeURIComponent(invitePath)}`}>Sign in to accept</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl font-semibold">Join {invitation.organizationName}</h1>
        <Intro invitation={invitation} />
      </CardHeader>
      <CardContent>
        <AcceptInvitationForm token={token} mode="register" email={invitation.email} />
      </CardContent>
    </Card>
  );
}
