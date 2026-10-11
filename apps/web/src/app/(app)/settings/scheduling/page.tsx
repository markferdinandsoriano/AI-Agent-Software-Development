import type { Metadata } from 'next';
import { Card, CardContent } from '@aico/ui';
import { SchedulingForm } from '@/components/settings/scheduling';
import { ApiErrorState } from '@/components/states/api-error-state';
import { getOrganizationSettings } from '@/lib/data/organization';
import { getActiveRole, isOwner } from '@/lib/permissions';
import { DEFAULT_ORG_CAP_LABEL } from '@/lib/scheduling-copy';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Scheduling' };

/** Settings → Scheduling (Phase 6 ux §15): the run caps (ADR 0017); owner edits, others read. */
export default async function SchedulingSettingsPage() {
  const [me, settings] = await Promise.all([getMe(), getOrganizationSettings()]);
  if (!settings.ok) return <ApiErrorState error={settings.error} />;
  const role = getActiveRole(me);
  const owner = role !== undefined && isOwner(role);
  const { maxConcurrentRunsPerProject, maxConcurrentRuns } = settings.data;
  return (
    <Card>
      <CardContent className="grid gap-5 pt-5">
        <h2 id="scheduling-heading" tabIndex={-1} className="text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
          Scheduling
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          How the worker shares its agent-run slots between projects, so one large project can’t hold every slot. Deploys, roll backs, stops and starts don’t count: they have their own lane
          and never wait behind agents.
        </p>
        {owner ? (
          <SchedulingForm perProject={maxConcurrentRunsPerProject} organization={maxConcurrentRuns} />
        ) : (
          <div className="grid gap-3">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-muted-foreground">Agent runs at a time per project</dt>
              <dd>{maxConcurrentRunsPerProject}</dd>
              <dt className="text-muted-foreground">Agent runs at a time for the organization</dt>
              <dd>{maxConcurrentRuns ?? DEFAULT_ORG_CAP_LABEL}</dd>
            </dl>
            <p className="text-sm">Only the owner can change scheduling.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
