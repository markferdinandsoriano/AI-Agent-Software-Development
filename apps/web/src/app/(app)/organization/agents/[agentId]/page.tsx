import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { z } from 'zod';
import { AGENT_ROLE_LABELS, configVersionListResponseSchema } from '@aico/shared';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { ConfigSummary } from '@/components/agents/config-summary';
import { DeleteAgentDialog } from '@/components/agents/delete-agent-dialog';
import { ToggleAgentForm } from '@/components/agents/toggle-agent-form';
import { VersionHistory } from '@/components/agents/version-history';
import { ApiErrorState } from '@/components/states/api-error-state';
import { NoticeToast } from '@/components/states/notice-toast';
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

  return (
    <>
      <Suspense>
        <NoticeToast />
      </Suspense>
      <PageHeader
        title={current.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span>{AGENT_ROLE_LABELS[current.role]}</span>
            <span aria-hidden="true">·</span>
            <Link href="/organization" className="underline underline-offset-4">
              {current.department.name}
            </Link>
            <Badge variant={current.enabled ? 'success' : 'neutral'}>{current.enabled ? 'Enabled' : 'Disabled'}</Badge>
          </span>
        }
        actions={
          manage ? (
            <>
              <ToggleAgentForm agentId={current.id} enabled={current.enabled} />
              <Button asChild variant="outline">
                <Link href={`/organization/agents/${current.id}/edit`}>Edit</Link>
              </Button>
              <DeleteAgentDialog agentId={current.id} agentName={current.name} />
            </>
          ) : null
        }
      />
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
