import Link from 'next/link';
import type { McpConnection } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { RelativeTime } from '@/components/environments/relative-time';
import { connectionStatusWord, failureSentence, firstSentence, providerLabel, statusCodeOf } from '@/lib/integrations/format';
import { ConnectionStatusBadge, ProviderText } from './parts';

export const serverLinkId = (id: string) => `mcp-server-${id}`;

/** A muted line under the status: the cause of a failure, or where sign-in continues (§3.2). */
function StatusNote({ connection, initiator }: { connection: McpConnection; initiator: boolean }) {
  if (connection.status === 'error') {
    const sentence = failureSentence(statusCodeOf(connection), { authType: connection.authType, host: connection.host });
    return <span className="block text-xs text-muted-foreground">{firstSentence(sentence)}</span>;
  }
  if (connection.status === 'pending_auth') {
    return <span className="block text-xs text-muted-foreground">{initiator ? 'Continue on the server page' : 'Sign-in not finished'}</span>;
  }
  return null;
}

/**
 * The MCP Servers table (§3.2), ordered by name. The server name is the row's only link; the host is shown for every
 * role. Below `sm` the status and provider move under the name; Tools and Last checked appear from `lg`.
 */
export function ConnectionTable({ connections, initiatorOf }: { connections: McpConnection[]; initiatorOf?: (id: string) => boolean }) {
  const sorted = [...connections].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Table containerLabel="MCP servers">
      <TableHeader>
        <TableRow>
          <TableHead>Server</TableHead>
          <TableHead className="hidden sm:table-cell">Status</TableHead>
          <TableHead className="hidden sm:table-cell">Provider</TableHead>
          <TableHead className="hidden text-right lg:table-cell">Tools</TableHead>
          <TableHead className="hidden lg:table-cell">Last checked</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sorted.map((connection) => (
          <TableRow key={connection.id}>
            <TableRowHeader className="min-w-0">
              <Link
                id={serverLinkId(connection.id)}
                href={`/mcp/${connection.id}`}
                className="inline-block rounded-sm py-0.5 font-medium underline-offset-4 [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {connection.name}
              </Link>
              <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{connection.host}</span>
              <span className="block text-xs text-muted-foreground sm:hidden">
                {connectionStatusWord(connection.status).label} · {providerLabel(connection.boardProvider)}
              </span>
            </TableRowHeader>
            <TableCell className="hidden sm:table-cell">
              <ConnectionStatusBadge status={connection.status} />
              <StatusNote connection={connection} initiator={initiatorOf?.(connection.id) ?? false} />
            </TableCell>
            <TableCell className="hidden sm:table-cell">
              <ProviderText provider={connection.boardProvider} />
            </TableCell>
            <TableCell className="hidden text-right tabular-nums lg:table-cell">{connection.lastCheckedAt ? connection.toolCount : '—'}</TableCell>
            <TableCell className="hidden lg:table-cell">{connection.lastCheckedAt ? <RelativeTime iso={connection.lastCheckedAt} /> : 'Not yet'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
