import type { McpConnectionDetail } from '@aico/shared';
import { SIGN_IN_FAILURES, statusCodeOf } from '@/lib/integrations/format';

/*
 * Sign-in state shared by the server page and the client section, in a plain module: functions exported from a
 * 'use client' module can't be called from a Server Component.
 */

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

export function isInitiator(connection: Pick<McpConnectionDetail, 'authorizeUrl' | 'oauthStartedBy' | 'oauthStateExpiresAt'>, viewerId: string | null): boolean {
  if (connection.authorizeUrl !== null || connection.oauthStateExpiresAt !== null) return true;
  return viewerId !== null && connection.oauthStartedBy?.id === viewerId;
}
