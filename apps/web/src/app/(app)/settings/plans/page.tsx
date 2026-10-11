import type { Metadata } from 'next';
import { Card, CardContent } from '@aico/ui';
import { HashFocus } from '@/components/artifacts/anchor';
import { PlanApprovalForm } from '@/components/settings/plan-approval';
import { ApiErrorState } from '@/components/states/api-error-state';
import { getOrganizationSettings } from '@/lib/data/organization';
import { getActiveRole, isOwner } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Plan approval' };

/**
 * Settings → Plans (Phase 7 ux §5): whether plans wait for an owner or admin before their tasks run. Every member
 * reads it; only the owner edits it. The heading is the target of the Approvals page's "Change in Settings" link.
 */
export default async function PlansSettingsPage() {
  const [me, settings] = await Promise.all([getMe(), getOrganizationSettings()]);
  if (!settings.ok) return <ApiErrorState error={settings.error} />;
  const role = getActiveRole(me);
  const owner = role !== undefined && isOwner(role);
  const required = settings.data.requirePlanApproval;
  return (
    <Card>
      <HashFocus />
      <CardContent className="grid gap-5 pt-5">
        <h2 id="plan-approval-heading" tabIndex={-1} className="text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
          Plan approval
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">Choose whether an owner or admin approves plans before the tasks in them run.</p>
        {owner ? (
          <PlanApprovalForm requirePlanApproval={required} />
        ) : (
          <div className="grid gap-3">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-muted-foreground">Plan approval</dt>
              <dd>{required ? 'Required before delegated tasks run' : 'Not required'}</dd>
            </dl>
            <p className="text-sm">Only the owner can change plan approval.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
