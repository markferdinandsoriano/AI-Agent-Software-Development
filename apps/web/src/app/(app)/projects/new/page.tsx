import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert, Card, CardContent } from '@aico/ui';
import { NewProjectForm } from '@/components/projects/new-project-form';
import { ReadinessNotes } from '@/components/projects/readiness-notes';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getUsageSubscriptions } from '@/lib/data/live-pages';
import { loadAllAgents } from '@/lib/data/organization';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'New project' };

const TITLE = 'New project';

export default async function NewProjectPage() {
  const me = await getMe();
  // An outage is not a permission answer: never fall through to "Not allowed" when the session can't be read.
  if (!me.ok) return <ApiErrorState as="h1" error={me.error} />;
  const role = getActiveRole(me);
  if (!role || !canManage(role)) {
    return (
      <>
        <PageHeader title={TITLE} />
        <Alert variant="warning" title="Not allowed">
          <p>Only owners and admins can create projects.</p>
          <Link href="/projects" className="mt-1 inline-block py-0.5 underline underline-offset-4">
            Back to projects
          </Link>
        </Alert>
      </>
    );
  }
  // Only Owners and Admins reach this point, so the windows may be read (the CEO's wait, Phase 7 ux §8.18).
  const [agents, subscriptions] = await Promise.all([loadAllAgents(), getUsageSubscriptions()]);
  return (
    <div className="max-w-3xl">
      <PageHeader title={TITLE} description="Write a brief. The CEO agent plans the work; your Business Analyst, Product Manager and Engineering Team Lead write the requirements, backlog and technical plan; then UI/UX, frontend and backend agents build it." />
      <ReadinessNotes agents={agents.ok ? agents.data.agents : null} subscriptions={subscriptions.ok ? subscriptions.data : null} />
      <Card>
        <CardContent className="pt-5">
          <NewProjectForm />
        </CardContent>
      </Card>
    </div>
  );
}
