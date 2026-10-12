import Link from 'next/link';
import type { GitHubConnection } from '@aico/shared';
import { Alert, Badge } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import {
  connectionBadges,
  connectionState,
  type ConnectionState,
  dayWord,
  daysLeft,
  githubOwnerUrl,
  ownerTypeWords,
  statusDetailSentence,
} from '@/lib/github/format';
import { ConnectForm } from './connect-form';
import { DisconnectDialog, ReplaceTokenDialog, VerifyButton } from './connection-actions';
import { CreateTokenStep, ExternalGitHubLink } from './token-settings';

const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';
const H3 = 'text-base font-semibold';

/** The GitHub repositories of this organization on the first repository page (G-8: counts from it only). */
export interface GitHubRepositoriesSeen {
  count: number;
  /** The first page was full, so there may be more ("At least {n}"). */
  more: boolean;
  owners: string[];
}

function StatusLine({ state }: { state: ConnectionState }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm">
      {connectionBadges(state).map((badge) => (
        <Badge key={badge.label} variant={badge.variant}>
          {badge.label}
        </Badge>
      ))}
      {state.kind !== 'none' ? <span>{ownerTypeWords(state.connection.ownerType)}</span> : null}
    </p>
  );
}

/** §7.2 item 2: the first matching notice for a connected organization. */
function StatusNotice({ state, manage }: { state: ConnectionState; manage: boolean }) {
  if (state.kind === 'invalid') {
    const login = state.connection.ownerLogin;
    return (
      <Alert variant="destructive" role="note" title="The GitHub connection isn’t working" className="[overflow-wrap:anywhere]">
        {statusDetailSentence(state.connection.statusDetail, login)}
        {manage
          ? ` Agents can’t work on ${login}’s repositories until it’s fixed. Replace the token, or fix it on GitHub and choose Verify again.`
          : ` Agents can’t work on ${login}’s repositories until an owner or admin fixes it.`}
      </Alert>
    );
  }
  if (!manage) return null;
  if (state.kind === 'expired') {
    return (
      <Alert variant="destructive" role="note" title={`The token expired on ${formatDateTime(state.expiresAt)}`}>
        GitHub will reject it. Create a new token with the same settings and replace this one.
      </Alert>
    );
  }
  if (state.kind === 'expiring') {
    return (
      <Alert variant="warning" role="note" title={`The token expires on ${formatDateTime(state.expiresAt)} (in ${dayWord(Math.max(state.days, 0))})`}>
        Create a new token with the same settings and replace this one before then.
      </Alert>
    );
  }
  return null;
}

function expiryText(expiresAt: string | null, now: Date): string {
  if (!expiresAt) return 'No expiry';
  if (Date.parse(expiresAt) <= now.getTime()) return `Expired ${formatDateTime(expiresAt)}`;
  const days = daysLeft(expiresAt, now);
  return days <= 30 ? `${formatDateTime(expiresAt)} · ${dayWord(days)} left` : formatDateTime(expiresAt);
}

/** §7.5: not connected while the first repository page holds GitHub repositories. */
function DisconnectedWithRepositories({ seen }: { seen: GitHubRepositoriesSeen }) {
  const n = seen.count;
  const count = seen.more ? `At least ${n} repositories are` : `${n} ${n === 1 ? 'repository is' : 'repositories are'}`;
  const owners = seen.owners.length > 0 ? ` under ${seen.owners.join(', ')}` : '';
  return (
    <Alert variant="warning" role="note" title="This organization has repositories on GitHub" className="[overflow-wrap:anywhere]">
      {count}
      {owners}. Agents can work on {n === 1 && !seen.more ? 'it' : 'them'} again once GitHub is connected for that owner, unless whoever runs AI Company set up the worker
      with its own GitHub account.{' '}
      <Link href="/repositories" className="inline-block py-1 underline underline-offset-4">
        Repositories
      </Link>
    </Alert>
  );
}

/**
 * The GitHub card's body (ux §7): the connect form or the Viewer line when not connected; the status, notice, facts
 * and actions when connected. Health is only what the last check recorded, plus the expiry date compared now (§0.9).
 */
export function GitHubConnectionCard({
  connection,
  manage,
  seen,
  now,
}: {
  connection: GitHubConnection;
  manage: boolean;
  seen: GitHubRepositoriesSeen;
  now: Date;
}) {
  const state = connectionState(connection, now);
  if (state.kind === 'none') {
    const warning = seen.count > 0 ? <DisconnectedWithRepositories seen={seen} /> : null;
    if (!manage) {
      return (
        <div className="grid gap-4">
          {warning}
          <StatusLine state={state} />
          <p className="max-w-prose text-sm">
            GitHub isn’t connected. New project repositories are kept on the AI Company worker’s machine. Owners and admins can connect a GitHub account here.
          </p>
        </div>
      );
    }
    return (
      <div className="grid gap-4">
        {warning}
        <StatusLine state={state} />
        <ol className="grid gap-6">
          <li className="grid gap-3">
            <h3 className={H3}>Step 1: Create a fine-grained token on GitHub</h3>
            <CreateTokenStep />
          </li>
          <li className="grid gap-3">
            <h3 className={H3}>Step 2: Connect it here</h3>
            <ConnectForm prefillOwner={seen.owners.length === 1 ? seen.owners[0] : undefined} />
          </li>
        </ol>
      </div>
    );
  }

  const { connection: connected } = state;
  const login = connected.ownerLogin;
  const affected = seen.owners.some((owner) => owner.toLowerCase() === login.toLowerCase()) ? seen.count : 0;
  return (
    <div className="grid gap-4">
      <StatusLine state={state} />
      <StatusNotice state={state} manage={manage} />
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">GitHub owner</dt>
        <dd className="flex flex-wrap items-center gap-x-3">
          <span className={MONO}>{login}</span>
          <ExternalGitHubLink href={githubOwnerUrl(login)}>
            View on GitHub<span className="sr-only">: {login}</span>
          </ExternalGitHubLink>
        </dd>
        <dt className="text-muted-foreground">Account type</dt>
        <dd>{ownerTypeWords(connected.ownerType)}</dd>
        {manage && connected.tokenLast4 ? (
          <>
            <dt className="text-muted-foreground">Token</dt>
            <dd>
              <span aria-hidden="true" className={MONO}>
                •••• {connected.tokenLast4}
              </span>
              <span className="sr-only">token ending in {connected.tokenLast4}</span>
            </dd>
          </>
        ) : null}
        {manage ? (
          <>
            <dt className="text-muted-foreground">Expires</dt>
            <dd>{expiryText(connected.tokenExpiresAt, now)}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Last checked</dt>
        <dd className="grid gap-0.5">
          <time dateTime={connected.verifiedAt}>{formatDateTime(connected.verifiedAt)}</time>
          <span className="text-xs text-muted-foreground">
            Checked when connected and when you choose Verify again. Agents’ runs also mark it not working when GitHub refuses the token.
          </span>
        </dd>
      </dl>
      {manage ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start">
          <VerifyButton />
          <ReplaceTokenDialog login={login} />
          <DisconnectDialog login={login} affected={affected} />
        </div>
      ) : (
        <p className="text-sm">Owners and admins manage the GitHub connection.</p>
      )}
    </div>
  );
}
