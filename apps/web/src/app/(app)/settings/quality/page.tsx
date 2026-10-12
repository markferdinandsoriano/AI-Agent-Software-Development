import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert, Card, CardContent } from '@aico/ui';
import { QualityPolicyForm } from '@/components/settings/quality-policy';
import { QualityPolicyView } from '@/components/settings/quality-policy-view';
import { ApiErrorState } from '@/components/states/api-error-state';
import { getOrganizationSettings, loadAllAgents } from '@/lib/data/organization';
import { canManage, getActiveRole, isOwner } from '@/lib/permissions';
import { missingReviewers } from '@/lib/quality/readiness';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Quality policy' };

/**
 * Settings → Quality (Phase 5 ux §11): every member reads the policy; only the owner edits it. A missing reviewer is
 * flagged, because with its review on, coding tasks stop before any model call. No live refresh (U-12).
 */
export default async function QualitySettingsPage() {
  const [me, settings, agents] = await Promise.all([getMe(), getOrganizationSettings(), loadAllAgents()]);
  if (!settings.ok) return <ApiErrorState error={settings.error} />;
  const role = getActiveRole(me);
  const owner = role !== undefined && isOwner(role);
  const manage = role !== undefined && canManage(role);
  const policy = settings.data.qualityPolicy;
  const missing = agents.ok ? missingReviewers(policy, agents.data.agents) : [];
  return (
    <Card>
      <CardContent className="grid gap-5 pt-5">
        <h2 id="quality-heading" tabIndex={-1} className="text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
          Quality policy
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          What every pull request must pass before it merges into its project’s target branch. Install, build, test and the secret scan always run and can’t be turned off.
        </p>
        <p className="max-w-prose text-sm text-muted-foreground">
          Changes apply to coding runs that start after you save. Pull requests already in progress keep the policy they started with.
        </p>
        {missing.map((reviewer) => {
          const word = reviewer === 'SECURITY' ? 'Security' : 'QA';
          return (
            <Alert key={reviewer} variant="warning" role="note" title={`No ${word} agent is available`}>
              With {reviewer === 'SECURITY' ? 'security' : 'QA'} review on, coding tasks stop before any model call until an enabled {word} agent exists.
              {manage ? (
                <>
                  {' '}
                  <Link href="/organization/agents/new" className="inline-block min-h-6 py-0.5 underline underline-offset-4">
                    Register an agent
                  </Link>
                </>
              ) : null}
            </Alert>
          );
        })}
        {owner ? <QualityPolicyForm policy={policy} /> : <QualityPolicyView policy={policy} />}
      </CardContent>
    </Card>
  );
}
