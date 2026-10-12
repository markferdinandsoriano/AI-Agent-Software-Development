import type { ReactNode } from 'react';
import type { McpConnectionDetail } from '@aico/shared';
import { RelativeTime } from '@/components/environments/relative-time';
import { formatDateTime } from '@/lib/format';
import { providerLabel } from '@/lib/integrations/format';

function signInText(connection: McpConnectionDetail): string {
  if (connection.authType === 'bearer') return connection.secretLast4 ? `API token · token ending in ${connection.secretLast4}` : 'API token';
  return connection.oauthClientId ? `OAuth sign-in with your own app (client ID ${connection.oauthClientId})` : 'OAuth sign-in';
}

/** Details (§6.3): the full URL for Owners and Admins (the API sends only the host to Viewers, C-24). */
export function DetailsList({ connection }: { connection: McpConnectionDetail }) {
  const rows: [string, ReactNode][] = [
    ['Address', <span key="a" className="font-mono [overflow-wrap:anywhere]">{connection.url ?? connection.host}</span>],
    ['Sign-in', <span key="s" className="[overflow-wrap:anywhere]">{signInText(connection)}</span>],
    [
      'Board type',
      `${providerLabel(connection.boardProvider)} ${connection.boardProviderSetByAdmin ? '(set by an admin)' : '(detected from its tools)'}`,
    ],
    [
      'Added',
      <span key="d">
        <time dateTime={connection.createdAt}>{formatDateTime(connection.createdAt)}</time>
        {connection.createdBy ? ` by ${connection.createdBy.name}` : null}
      </span>,
    ],
    ['Last checked', connection.lastCheckedAt ? <RelativeTime key="l" iso={connection.lastCheckedAt} /> : 'Not yet'],
  ];
  return (
    <section aria-labelledby="details-heading" className="grid gap-2">
      <h2 id="details-heading" className="text-lg font-semibold">
        Details
      </h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        {rows.map(([term, value]) => (
          <div key={term} className="grid gap-0.5 sm:col-span-2 sm:grid-cols-subgrid">
            <dt className="text-muted-foreground">{term}</dt>
            <dd className="min-w-0">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
