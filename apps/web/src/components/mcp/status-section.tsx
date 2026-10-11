import type { ReactNode } from 'react';
import type { McpConnectionDetail } from '@aico/shared';
import { RelativeTime } from '@/components/environments/relative-time';
import { CONNECTING_SENTENCE, DISABLED_SENTENCE, failureSentence, recoverLabel, statusCodeOf } from '@/lib/integrations/format';
import { AlreadyQueuedNote } from './already-queued';

export const STATUS_HEADING_ID = 'status-heading';

/** A heading that takes focus on programmatic moves (§14 anchors). */
export const ANCHOR_HEADING = 'scroll-mt-20 rounded-sm text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

function Sentence({ connection, manage }: { connection: McpConnectionDetail; manage: boolean }) {
  switch (connection.status) {
    case 'connecting':
      return <p className="text-sm">{CONNECTING_SENTENCE}</p>;
    case 'connected':
      return (
        <p className="text-sm">
          <span className="font-medium">Connected.</span>{' '}
          {connection.lastCheckedAt ? (
            <>
              Last checked <RelativeTime iso={connection.lastCheckedAt} />.
            </>
          ) : null}
        </p>
      );
    case 'pending_auth':
      return (
        <p className="text-sm">
          <span className="font-medium">Waiting for sign-in.</span> The section below says what happens next.
        </p>
      );
    case 'error': {
      const sentence = failureSentence(statusCodeOf(connection), { authType: connection.authType, host: connection.host });
      return (
        <p className="text-sm">
          <span className="font-medium">Connection failed.</span> {sentence}
          {manage ? null : ' An owner or admin can fix this.'}
        </p>
      );
    }
    case 'disabled':
      return <p className="text-sm">{DISABLED_SENTENCE}</p>;
    default:
      return <p className="text-sm">{connection.status}</p>;
  }
}

/**
 * Status (§6.2): the sentence, the server's own name and version when known, the Enable control when disabled, the
 * "already queued" note, and for Viewers who can act. `recovery` is the matching action button (§1.2), placed in the
 * same paragraph flow when the person can manage.
 */
export function StatusSection({ connection, manage, recovery, enable }: { connection: McpConnectionDetail; manage: boolean; recovery?: ReactNode; enable?: ReactNode }) {
  const serverLine = (connection.status === 'connected' || connection.status === 'error') && connection.serverName;
  return (
    <section aria-labelledby={STATUS_HEADING_ID} className="grid gap-2">
      <h2 id={STATUS_HEADING_ID} tabIndex={-1} className={ANCHOR_HEADING}>
        Status
      </h2>
      <Sentence connection={connection} manage={manage} />
      {connection.status === 'error' && manage && recovery ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="sr-only">{recoverLabel(connection.authType)}:</span>
          {recovery}
        </div>
      ) : null}
      {serverLine ? (
        <p className="text-sm text-muted-foreground">
          Server: {connection.serverName}
          {connection.serverVersion ? (
            <>
              {' '}
              <span className="font-mono">{connection.serverVersion}</span>
            </>
          ) : null}
        </p>
      ) : null}
      {connection.status === 'disabled' && manage ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Enable it to sync boards and check the connection again.</span>
          {enable}
        </div>
      ) : null}
      <AlreadyQueuedNote connectionId={connection.id} status={connection.status} />
      {manage ? null : <p className="text-sm text-muted-foreground">Owners and admins can test, sign in, disable or delete this server.</p>}
    </section>
  );
}
