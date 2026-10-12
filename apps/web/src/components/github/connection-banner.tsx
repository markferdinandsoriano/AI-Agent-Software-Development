import Link from 'next/link';
import { Alert } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { type ConnectionState, dayWord, INTEGRATIONS_GITHUB_HREF, sentenceCase, statusDetailShort } from '@/lib/github/format';

const LINK = 'inline-block py-1 underline underline-offset-4';

/**
 * The Repositories page's connection banner (GitHub ux §3.4): page content at load (`role="note"`), at most one, first
 * match: invalid, expired, expiring. No banner when not connected (G-2).
 */
export function ConnectionBanner({ state, manage }: { state: ConnectionState; manage: boolean }) {
  if (state.kind === 'invalid') {
    const login = state.connection.ownerLogin;
    return (
      <Alert variant="destructive" role="note" title="The GitHub connection isn’t working" className="[overflow-wrap:anywhere]">
        {sentenceCase(statusDetailShort(state.connection.statusDetail, login))}. Agents can’t work on {login}’s repositories, and new repositories can’t be created there,
        until it’s fixed.{' '}
        {manage ? (
          <Link href={INTEGRATIONS_GITHUB_HREF} className={LINK}>
            Fix the connection
          </Link>
        ) : (
          'An owner or admin can fix it in Settings → Integrations.'
        )}
      </Alert>
    );
  }
  if (!manage) return null;
  if (state.kind === 'expired') {
    return (
      <Alert variant="destructive" role="note" title="The GitHub token has expired" className="[overflow-wrap:anywhere]">
        It expired on {formatDateTime(state.expiresAt)}, so GitHub will reject it. Replace it to keep agents working on {state.connection.ownerLogin}’s repositories.{' '}
        <Link href={INTEGRATIONS_GITHUB_HREF} className={LINK}>
          Replace the token
        </Link>
      </Alert>
    );
  }
  if (state.kind === 'expiring') {
    const days = Math.max(state.days, 0);
    return (
      <Alert variant="warning" role="note" title={days === 0 ? 'The GitHub token expires today' : `The GitHub token expires in ${dayWord(days)}`} className="[overflow-wrap:anywhere]">
        Replace it before {formatDateTime(state.expiresAt)} so agents keep working on {state.connection.ownerLogin}’s repositories.{' '}
        <Link href={INTEGRATIONS_GITHUB_HREF} className={LINK}>
          Replace the token
        </Link>
      </Alert>
    );
  }
  return null;
}
