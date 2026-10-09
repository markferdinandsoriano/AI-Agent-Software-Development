import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { AGENT_ROLE_LABELS, agentSchema, configVersionListResponseSchema } from '@aico/shared';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { ConfigSummary } from '@/components/agents/config-summary';
import { DeleteAgentDialog } from '@/components/agents/delete-agent-dialog';
import { ToggleAgentForm } from '@/components/agents/toggle-agent-form';
import { VersionHistory } from '@/components/agents/version-history';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Agent' };

export default async function AgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const id = z.uuid().safeParse((await params).agentId);
  if (!id.success) notFound();
  const [me, agent, versions] = await Promise.all([
    getMe(),
    apiGet(`/api/v1/agents/${id.data}`, agentSchema),
    apiGet(`/api/v1/agents/${id.data}/config-versions`, configVersionListResponseSchema),
  ]);
  if (!agent.ok) {
    if (agent.error.code === 'NOT_FOUND') notFound();
    return <ApiErrorState as="h1" error={agent.error} />;
  }
  const manage = me.ok && me.data.activeOrganization !== null && canManage(me.data.activeOrganization.role);
  const a = agent.data;

  return (
    <>
      <PageHeader
        title={a.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span>{AGENT_ROLE_LABELS[a.role]}</span>
            <span aria-hidden="true">·</span>
            <Link href="/organization" className="underline underline-offset-4">
              {a.department.name}
            </Link>
            <Badge variant={a.enabled ? 'success' : 'neutral'}>{a.enabled ? 'Enabled' : 'Disabled'}</Badge>
          </span>
        }
        actions={
          manage ? (
            <>
              <ToggleAgentForm agentId={a.id} enabled={a.enabled} />
              <Button asChild variant="outline">
                <Link href={`/organization/agents/${a.id}/edit`}>Edit</Link>
              </Button>
              <DeleteAgentDialog agentId={a.id} agentName={a.name} />
            </>
          ) : null
        }
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Current configuration · version {a.currentConfig.version}</CardTitle>
          </CardHeader>
          <CardContent>
            <ConfigSummary config={a.currentConfig} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Version history</CardTitle>
          </CardHeader>
          <CardContent>{versions.ok ? <VersionHistory versions={versions.data.items} /> : <ApiErrorState error={versions.error} />}</CardContent>
        </Card>
      </div>
    </>
  );
}
