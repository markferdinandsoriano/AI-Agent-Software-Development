import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { AGENT_ROLE_LABELS, configVersionListResponseSchema } from '@aico/shared';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { AgentStateNote } from '@/components/agents/agent-state-note';
import { AgentStatusBadge } from '@/components/agents/agent-status-badge';
import { ArchiveAgentDialog } from '@/components/agents/archive-agent-dialog';
import { CodexAgentNote } from '@/components/agents/codex-agent-note';
import { ConfigSummary } from '@/components/agents/config-summary';
import { ToggleAgentForm } from '@/components/agents/toggle-agent-form';
import { VersionHistory } from '@/components/agents/version-history';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { getAgent } from '@/lib/data/agent';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ agentId: string }> }): Promise<Metadata> {
  const id = z.uuid().safeParse((await params).agentId);
  const agent = id.success ? await getAgent(id.data) : null;
  return { title: agent?.ok ? agent.data.name : 'Agent' };
}

export default async function AgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const id = z.uuid().safeParse((await params).agentId);
  if (!id.success) notFound();
  const [me, agent, versions] = await Promise.all([
    getMe(),
    getAgent(id.data),
    apiGet(`/api/v1/agents/${id.data}/config-versions`, configVersionListResponseSchema),
  ]);
  if (!agent.ok) {
    if (agent.error.code === 'NOT_FOUND') notFound();
    return <ApiErrorState as="h1" error={agent.error} />;
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const current = agent.data;
  const archived = current.archivedAt !== null;
  const suspended = current.suspendedAt !== null;

  return (
    <>
      <PageHeader
        title={current.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span>{AGENT_ROLE_LABELS[current.role]}</span>
            <span aria-hidden="true">·</span>
            <Link href="/organization" className="underline underline-offset-4">
              {current.department.name}
            </Link>
            <AgentStatusBadge enabled={current.enabled} archived={archived} suspended={suspended} />
          </span>
        }
        actions={
          // Archived agents are read-only for everyone (the API answers 409 to any change).
          manage && !archived ? (
            <>
              <ToggleAgentForm agentId={current.id} enabled={current.enabled} suspended={suspended} />
              <Button asChild variant="outline">
                <Link href={`/organization/agents/${current.id}/edit`}>Edit</Link>
              </Button>
              <ArchiveAgentDialog agentId={current.id} agentName={current.name} isCeo={current.role === 'CEO'} />
            </>
          ) : null
        }
      />
      <AgentStateNote agent={current} manage={manage} />
      <CodexAgentNote agent={current} manage={manage} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Current configuration · version {current.currentConfig.version}</CardTitle>
          </CardHeader>
          <CardContent>
            <ConfigSummary config={current.currentConfig} />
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
