import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { Alert, Button } from '@aico/ui';
import { FocusMainAfterDelete } from '@/components/org/focus-after-delete';
import { DepartmentDialog } from '@/components/org/department-dialog';
import { OrganizationView } from '@/components/org/organization-view';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { NoticeToast } from '@/components/states/notice-toast';
import { PageHeader } from '@/components/states/page-header';
import { toAgentSummary } from '@/lib/agent-summary';
import { AGENT_PAGE_SIZE, loadOrganization, MAX_AGENT_PAGES } from '@/lib/data/organization';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Organization' };

export default async function OrganizationPage() {
  const [me, organization] = await Promise.all([getMe(), loadOrganization()]);
  if (!organization.ok) return <ApiErrorState as="h1" error={organization.error} />;
  const manage = me.ok && me.data.activeOrganization !== null && canManage(me.data.activeOrganization.role);
  const { departments, agentsTruncated } = organization.data;
  const totalAgents = departments.reduce((sum, d) => sum + d.agentCount, 0);
  const agents = organization.data.agents.map(toAgentSummary);
  const newDepartment = (
    <DepartmentDialog mode="create" departments={departments} trigger={<Button variant="outline">New department</Button>} />
  );

  return (
    <>
      <Suspense>
        <NoticeToast />
      </Suspense>
      <PageHeader
        title="Organization"
        description={`${departments.length} departments · ${totalAgents} agents`}
        actions={
          manage ? (
            <>
              {newDepartment}
              <Button asChild>
                <Link href="/organization/agents/new">Register agent</Link>
              </Button>
            </>
          ) : null
        }
      />
      {agentsTruncated ? (
        <Alert variant="warning" className="mb-6">
          Showing the first {(MAX_AGENT_PAGES * AGENT_PAGE_SIZE).toLocaleString('en-US')} agents. Some agents are not listed in the chart, and department agent lists may be incomplete.
        </Alert>
      ) : null}
      {departments.length === 0 ? (
        <>
          <FocusMainAfterDelete />
          <EmptyState
            title="No departments yet"
            description="Departments group your AI agents, for example Engineering → Frontend Development."
            action={manage ? newDepartment : undefined}
          />
        </>
      ) : (
        <OrganizationView departments={departments} agents={agents} canManage={manage} />
      )}
    </>
  );
}
