import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { INTEGRATION_LIMITS } from '@aico/shared';
import { Button, Card, CardContent } from '@aico/ui';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { AddServerDialog } from '@/components/mcp/add-server-dialog';
import { SignInFailedBanner } from '@/components/mcp/banners';
import { ConnectionTable } from '@/components/mcp/connection-table';
import { CredentialKeyBanner } from '@/components/mcp/credential-key-banner';
import { McpEmptyState } from '@/components/mcp/mcp-empty-state';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getMcpConnection, getMcpConnections } from '@/lib/data/integrations';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'MCP Servers' };

const TITLE = 'MCP Servers';
const DESCRIPTION =
  'Servers this organization reaches over the Model Context Protocol. A server that is a task board (ClickUp, Linear, Jira, GitHub Issues) lets you import its tasks as a new project.';

type Props = { searchParams: Promise<{ oauth?: string }> };

/**
 * MCP Servers (MCP UX §3): the organization's connections, live on `mcp_connection.status`. Owners and Admins add
 * servers; Viewers read. `?oauth=failed` is where an unfinished OAuth sign-in lands (§5.6).
 */
export default async function McpServersPage({ searchParams }: Props) {
  const { oauth } = await searchParams;
  const [me, result] = await Promise.all([getMe(), getMcpConnections()]);
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const description = manage ? DESCRIPTION : `${DESCRIPTION} Owners and admins add and manage servers.`;
  const failedBanner = oauth === 'failed' ? <SignInFailedBanner /> : null;
  if (!result.ok) {
    return (
      <>
        <LiveRegion scope="mcp" snapshot={null} />
        <PageHeader title={TITLE} description={description} />
        <ApiErrorState error={result.error} />
      </>
    );
  }
  const { items, credentialsConfigured } = result.data;
  const atLimit = items.length >= INTEGRATION_LIMITS.connectionsPerOrg;
  const canAdd = credentialsConfigured && !atLimit;
  // The list carries no initiator; a pending sign-in's detail tells the person who started it (only they see its expiry).
  const pending = manage ? items.filter((item) => item.status === 'pending_auth') : [];
  const details = await Promise.all(pending.map((item) => getMcpConnection(item.id)));
  const initiated = new Set(details.flatMap((detail) => (detail.ok && detail.data.oauthStateExpiresAt !== null ? [detail.data.id] : [])));
  const snapshot = { items: items.map((item) => ({ id: item.id, name: item.name, status: item.status })) };

  let action: ReactNode = null;
  if (manage) {
    action = canAdd ? (
      <AddServerDialog trigger={<Button className="w-full sm:w-auto">Add server</Button>} />
    ) : (
      <p className="text-sm text-muted-foreground">
        {credentialsConfigured
          ? 'Add server: not available. This organization has 20 servers, the most allowed. Delete one to add another.'
          : 'Add server: not available until the credential key is set.'}
      </p>
    );
  }

  return (
    <>
      <LiveRegion scope="mcp" snapshot={snapshot} />
      <PageHeader title={TITLE} description={description} actions={action} />
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        {failedBanner}
        {manage && !credentialsConfigured ? <CredentialKeyBanner /> : null}
        {items.length === 0 ? (
          <McpEmptyState manage={manage} canAdd={canAdd} />
        ) : (
          <Card>
            <CardContent className="p-0 sm:p-2">
              <ConnectionTable connections={items} initiatorOf={(id) => initiated.has(id)} />
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
