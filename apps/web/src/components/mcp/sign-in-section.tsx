'use client';

import { type ReactNode, useActionState, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { McpConnectionDetail } from '@aico/shared';
import { buttonVariants, cn } from '@aico/ui';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { reauthorizeMcpConnectionAction } from '@/lib/actions/integrations';
import { idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { authorizeLinkHost, failureSentence, SIGN_IN_FAILURES, statusCodeOf } from '@/lib/integrations/format';
import { ANCHOR_HEADING, STATUS_HEADING_ID } from './status-section';

export const SIGNIN_HEADING_ID = 'signin-heading';
export const CONTINUE_ID = 'signin-continue';
export const SIGN_IN_AGAIN_ID = 'signin-again';

/** Whether the Sign-in section applies (§5.1): pending sign-in, or an OAuth failure whose recovery is signing in. */
export function showsSignIn(connection: Pick<McpConnectionDetail, 'status' | 'authType' | 'statusCode' | 'statusDetail'>): boolean {
  if (connection.status === 'pending_auth') return true;
  if (connection.status !== 'error' || connection.authType !== 'oauth') return false;
  const code = statusCodeOf(connection);
  return code !== null && SIGN_IN_FAILURES.has(code);
}

/** The viewer's row for the live region's flips (§5.3); computed on the server render. */
export function signInPhase(
  connection: Pick<McpConnectionDetail, 'status' | 'authorizeUrl' | 'oauthStartedBy' | 'oauthStateExpiresAt'>,
  viewerId: string | null,
  finishing: boolean,
): 'preparing' | 'ready' | 'finishing' | 'other' | null {
  const initiator = isInitiator(connection, viewerId);
  if (finishing && initiator) return 'finishing';
  if (connection.status !== 'pending_auth') return null;
  if (!initiator) return 'other';
  return connection.authorizeUrl ? 'ready' : 'preparing';
}

function isInitiator(connection: Pick<McpConnectionDetail, 'authorizeUrl' | 'oauthStartedBy' | 'oauthStateExpiresAt'>, viewerId: string | null): boolean {
  if (connection.authorizeUrl !== null || connection.oauthStateExpiresAt !== null) return true;
  return viewerId !== null && connection.oauthStartedBy?.id === viewerId;
}

const utcTime = (iso: string) => `${iso.slice(11, 16)} UTC`;

/** "Sign in again" or, for another admin, "Start sign-in again" (§5.4): a one-button form, no dialog. */
export function SignInAgain({ connectionId, label, accessibleName, variant = 'primary', id }: { connectionId: string; label: string; accessibleName?: string; variant?: 'primary' | 'outline'; id?: string }) {
  const [state, formAction, pending] = useActionState(reauthorizeMcpConnectionAction, idleState);
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === 'error') alertRef.current?.focus();
    if (state.status === 'success') return focusWhenReady(SIGNIN_HEADING_ID);
  }, [state]);
  return (
    <form action={formAction} className="grid justify-items-start gap-2">
      <input type="hidden" name="connectionId" value={connectionId} />
      <SubmitButton id={id} variant={variant} pending={pending} pendingLabel="Starting…" aria-label={pending ? undefined : accessibleName}>
        {label}
      </SubmitButton>
      <div ref={alertRef} role="alert" tabIndex={-1} className="empty:hidden rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm outline-none">
        {state.status === 'error' ? state.message : null}
      </div>
    </form>
  );
}

/**
 * Sign in to {host} (§5.2): the state decides the row, first match. The Continue link is a plain same-tab navigation,
 * offered only for https or loopback http (C-23, M-7), with only its host visible (the URL carries `state`). Focus moves
 * follow §5.3: to Continue when it appears while the heading has focus, to Sign in again when the link expires while
 * focused, and to the Status heading when the section disappears with focus inside it.
 */
export function SignInSection({
  connection,
  manage,
  viewerId,
  signin,
}: {
  connection: McpConnectionDetail;
  manage: boolean;
  viewerId: string | null;
  /** `?signin=` on arrival: `started` after adding, `finishing` after the callback (M-6). */
  signin: 'started' | 'finishing' | null;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const initiator = isInitiator(connection, viewerId);
  const expiresAt = connection.oauthStateExpiresAt;
  const [expired, setExpired] = useState(() => expiresAt !== null && Date.parse(expiresAt) <= Date.now());
  const [seenExpiry, setSeenExpiry] = useState(expiresAt);
  const [hadLink, setHadLink] = useState(connection.authorizeUrl !== null);
  if (seenExpiry !== expiresAt) {
    setSeenExpiry(expiresAt);
    setExpired(expiresAt !== null && Date.parse(expiresAt) <= Date.now());
  }
  if (connection.authorizeUrl !== null && !hadLink) setHadLink(true);
  if (connection.status !== 'pending_auth' && hadLink) setHadLink(false);

  // Arriving from Add server or the callback: the Sign-in heading is where the next step appears.
  useEffect(() => {
    if (!signin) return;
    const cancel = focusWhenReady(SIGNIN_HEADING_ID);
    if (signin === 'started') {
      const url = new URL(window.location.href);
      url.searchParams.delete('signin');
      window.history.replaceState(null, '', `${url.pathname}${url.search}`);
    }
    return cancel;
  }, [signin]);

  // The link expires on the client clock (§5.3).
  useEffect(() => {
    if (expiresAt === null || expired) return;
    const timer = setTimeout(() => {
      const onLink = document.activeElement?.id === CONTINUE_ID;
      setExpired(true);
      announcePolite('The sign-in link expired.');
      if (onLink) focusWhenReady(SIGN_IN_AGAIN_ID);
    }, Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt, expired]);

  // Preparing → Ready: move on to Continue only when the person is waiting on the heading.
  const link = connection.authorizeUrl;
  useEffect(() => {
    if (link && document.activeElement?.id === SIGNIN_HEADING_ID) focusWhenReady(CONTINUE_ID);
  }, [link]);

  // The section disappears (connected, or a failure that isn't a sign-in one): don't leave focus on <body>.
  useLayoutEffect(() => {
    const node = sectionRef.current;
    return () => {
      if (node && node.contains(document.activeElement)) focusWhenReady(STATUS_HEADING_ID);
    };
  }, []);

  const pending = connection.status === 'pending_auth';
  const starter = connection.oauthStartedBy?.name ?? null;
  let content: ReactNode;
  if (!pending) {
    const sentence = failureSentence(statusCodeOf(connection), { authType: connection.authType, host: connection.host });
    content = manage ? (
      <>
        <p className="text-sm">{sentence}</p>
        <SignInAgain connectionId={connection.id} label="Sign in again" id={SIGN_IN_AGAIN_ID} />
      </>
    ) : (
      <p className="text-sm">
        {sentence} An owner or admin can sign in again.
      </p>
    );
  } else if (initiator && link && !expired) {
    const host = authorizeLinkHost(link);
    content = host ? (
      <>
        <p className="text-sm">
          Sign-in is ready. You’ll leave this platform for <span className="font-mono [overflow-wrap:anywhere]">{host}</span>, sign in there and approve access,
          then come back here.
        </p>
        <a id={CONTINUE_ID} href={link} className={cn(buttonVariants(), 'w-full sm:w-fit')}>
          Continue to sign in <span className="sr-only">at {host}</span>
        </a>
        <p className="text-xs text-muted-foreground">{expiresAt ? `This link works until ${utcTime(expiresAt)}.` : 'This link works for 10 minutes.'}</p>
      </>
    ) : (
      <p className="text-sm">The sign-in address this server gave isn’t https, so it isn’t offered. Check the server URL.</p>
    );
  } else if (initiator && signin === 'finishing') {
    content = <p className="text-sm">Finishing sign-in: exchanging the approval for access…</p>;
  } else if (initiator && (expired || hadLink)) {
    content = (
      <>
        <p className="text-sm">The sign-in link expired after 10 minutes, so it can’t be used.</p>
        <SignInAgain connectionId={connection.id} label="Sign in again" id={SIGN_IN_AGAIN_ID} />
      </>
    );
  } else if (initiator) {
    content = (
      <p className="text-sm">
        Preparing sign-in… This platform is asking <span className="font-mono">{connection.host}</span> where to sign in. It usually takes a few seconds.
      </p>
    );
  } else if (manage) {
    content = (
      <>
        <p className="text-sm">
          {starter
            ? `Waiting for ${starter} to sign in. Only the person who started sign-in can finish it. If they can’t, start it again yourself.`
            : 'Waiting for the admin who started it to sign in. Only the person who started sign-in can finish it. If they can’t, start it again yourself.'}
        </p>
        <SignInAgain
          connectionId={connection.id}
          label="Start sign-in again"
          variant="outline"
          id={SIGN_IN_AGAIN_ID}
          accessibleName={starter ? `Start sign-in again (replaces ${starter}’s pending sign-in)` : 'Start sign-in again (replaces the pending sign-in)'}
        />
      </>
    );
  } else {
    content = (
      <p className="text-sm">
        {starter ? `Waiting for ${starter} to sign in.` : 'Waiting for the admin who started it to sign in.'} Owners and admins finish sign-in.
      </p>
    );
  }

  return (
    <section ref={sectionRef} aria-labelledby={SIGNIN_HEADING_ID} className="grid gap-2">
      <h2 id={SIGNIN_HEADING_ID} tabIndex={-1} className={ANCHOR_HEADING}>
        Sign in to <span className="[overflow-wrap:anywhere]">{connection.host}</span>
      </h2>
      {content}
    </section>
  );
}
