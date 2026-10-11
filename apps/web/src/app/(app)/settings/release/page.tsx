import type { Metadata } from 'next';
import Link from 'next/link';
import { hasAtLeastRole } from '@aico/shared';
import { Alert, Card, CardContent } from '@aico/ui';
import { HashFocus } from '@/components/artifacts/anchor';
import { FREEZE_HEADING_ID, FreezeForm, LiftFreezeDialog, ReleasePolicyForm, WindowsForm } from '@/components/settings/release-policy';
import { ReleasePolicyView, WindowsView } from '@/components/settings/release-policy-view';
import { ApiErrorState } from '@/components/states/api-error-state';
import { getOrganizationSettings } from '@/lib/data/organization';
import { loadMemberRoles } from '@/lib/data/releases';
import { getActiveRole, isOwner } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Release policy' };

const H3 = 'scroll-mt-20 text-base font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring';

/**
 * Settings → Release (Phase 6 ux §14): three forms on one page, each with its own save (V-21): the freeze (urgent), the
 * main policy and the deploy windows. Every member reads it; only the owner edits. No live refresh (5 U-12).
 */
export default async function ReleaseSettingsPage() {
  const [me, settings, roles] = await Promise.all([getMe(), getOrganizationSettings(), loadMemberRoles()]);
  if (!settings.ok) return <ApiErrorState error={settings.error} />;
  const role = getActiveRole(me);
  const owner = role !== undefined && isOwner(role);
  const policy = settings.data.releasePolicy;
  const approvers = roles.ok ? roles.data.filter((memberRole) => hasAtLeastRole(memberRole, policy.approverRole)).length : null;
  const singleApprover = policy.separationOfDuties && approvers !== null && approvers < 2;
  return (
    <Card>
      <CardContent className="grid gap-6 pt-5">
        <HashFocus />
        <div className="grid gap-2">
          <h2 id="release-heading" tabIndex={-1} className="text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
            Release policy
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            How a project’s finished work becomes a release, how it’s verified on staging, and when production waits for a person. Roll back and stop are always available and never wait.
          </p>
          <p className="max-w-prose text-sm text-muted-foreground">
            Changes apply to releases cut after you save. A release in progress keeps the policy it was cut with, except the freeze and deploy windows, which apply at once.
          </p>
        </div>
        <section aria-labelledby={FREEZE_HEADING_ID} className="grid gap-3">
          <h3 id={FREEZE_HEADING_ID} tabIndex={-1} className={H3}>
            Freeze production deploys
          </h3>
          {policy.freeze.active ? (
            <>
              <p className="max-w-prose text-sm">
                Production deploys are frozen: <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{policy.freeze.reason ?? ''}”</span>.
              </p>
              <p className="text-sm text-muted-foreground">Roll back, stop and staging deploys still work. Releases and requests that reach production wait.</p>
              {owner ? <LiftFreezeDialog windowsSet={policy.windows.length > 0} /> : <p className="text-sm">Only the owner can freeze or lift a freeze.</p>}
            </>
          ) : owner ? (
            <FreezeForm />
          ) : (
            <p className="text-sm">Production deploys aren’t frozen. Only the owner can freeze or lift a freeze.</p>
          )}
        </section>
        <section aria-labelledby="releases-production-heading" className="grid gap-3">
          <h3 id="releases-production-heading" className={H3}>
            Releases and production
          </h3>
          {owner ? <ReleasePolicyForm policy={policy} singleApprover={singleApprover} /> : <ReleasePolicyView policy={policy} />}
        </section>
        <section aria-labelledby="windows-heading" className="grid gap-3">
          <h3 id="windows-heading" tabIndex={-1} className={H3}>
            Deploy windows
          </h3>
          <p className="max-w-prose text-sm text-muted-foreground">
            Production deploys start only inside these windows. Times are UTC. No windows means any time. A deploy that starts inside a window finishes even if the window ends. Roll back and
            stop ignore windows.
          </p>
          {owner ? <WindowsForm windows={policy.windows} /> : <WindowsView windows={policy.windows} />}
        </section>
        {singleApprover ? (
          <Alert variant="warning" role="note" title="Only one member can approve production releases">
            With separation of duties on, a release whose risks that member accepted can only be rejected until a second {policy.approverRole === 'OWNER' ? 'owner' : 'owner or admin'}{' '}
            joins or separation is turned off.{' '}
            <Link href="/settings/members" className="inline-block py-0.5 underline underline-offset-4">
              Members
            </Link>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}
