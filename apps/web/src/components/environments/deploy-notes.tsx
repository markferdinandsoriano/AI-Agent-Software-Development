import type { ReleaseWindow } from '@aico/shared';
import { NextWindow } from './notices';
import { opensNow } from '@/lib/releases/windows';

/**
 * "What happens" in the production deploy dialog (§9.5.1, V-16): the UI can't predict whether approval is needed, so it
 * says the policy decides on submit; timing names the freeze or the next window; the failure line names what keeps
 * serving.
 */
export function ProductionDeployNotes({
  currentTag,
  freeze,
  windows,
  nextWindowStart,
  approverRole,
}: {
  currentTag: string | null;
  freeze: { active: boolean; reason: string | null };
  windows: readonly ReleaseWindow[];
  nextWindowStart: string;
  approverRole: 'ADMIN' | 'OWNER';
}) {
  return (
    <dl className="grid gap-2 rounded-md border border-border p-3 text-sm">
      <div>
        <dt className="font-medium">Approval</dt>
        <dd className="text-muted-foreground">
          The release policy decides when you submit: if approval is needed, the deploy waits for {approverRole === 'OWNER' ? 'an owner' : 'an owner or admin'} on the Approvals page.
        </dd>
      </div>
      <div>
        <dt className="font-medium">Timing</dt>
        <dd className="text-muted-foreground">
          {freeze.active ? (
            <>
              Waits until the freeze is lifted: <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{freeze.reason ?? ''}”</span>.
            </>
          ) : windows.length > 0 && !opensNow(nextWindowStart) ? (
            <>
              Waits for the next deploy window: <NextWindow nextWindowStart={nextWindowStart} />.
            </>
          ) : (
            'Now.'
          )}
        </dd>
      </div>
      <div>
        <dt className="font-medium">If it fails</dt>
        <dd className="text-muted-foreground">
          Traffic switches only after the new version passes its checks; if the check after the switch fails, production goes back to {currentTag ?? 'serving nothing'} automatically.
        </dd>
      </div>
    </dl>
  );
}

export function StagingDeployNote({ currentTag }: { currentTag: string | null }) {
  return (
    <p className="text-sm text-muted-foreground">
      Staging switches only after the new version passes the health check, the platform checks and the smoke tests. {currentTag ? `${currentTag} keeps serving until then.` : ''}
    </p>
  );
}
