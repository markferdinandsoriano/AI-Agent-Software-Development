import Link from 'next/link';
import type { EnvironmentSummary, ReleaseWindow } from '@aico/shared';
import { Alert } from '@aico/ui';
import { LocalSlot, LocalWindow } from '@/components/releases/local-time';
import type { CapacityView } from '@/lib/environments/format';
import { environmentWord } from '@/lib/environments/format';
import { formatUtcSlot, opensNow, windowText } from '@/lib/releases/windows';

const LINK = 'inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]';
const SUMMARY_ROW = 'cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

/**
 * The capacity line, or the full alert with this organization's running environments (staging first) so an admin can
 * choose one to stop (Phase 6 ux §6.1). All wording comes from `capacityView`.
 */
export function CapacityNotice({ view, running, manage, explainRelease = false }: { view: CapacityView; running: readonly EnvironmentSummary[]; manage: boolean; explainRelease?: boolean }) {
  const ordered = [...running].sort((a, b) => (a.name === b.name ? a.project.name.localeCompare(b.project.name) : a.name === 'staging' ? -1 : 1));
  return (
    <div className="grid gap-1">
      {view.full ? (
        <Alert variant="warning" role="note" title={view.title}>
          New deploys and starts wait, and release candidates queue until a slot frees up. Roll back and stop still work. Stopping an environment frees its slot.
          {manage && ordered.length > 0 ? (
            <ul className="mt-1 grid gap-0.5">
              {ordered.map((env) => (
                <li key={env.id}>
                  <Link href={`/environments/${env.id}`} className={LINK}>
                    {env.project.name} · {environmentWord(env.name)}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground tabular-nums">
          {view.line}
          {view.others ? ` ${view.others}` : ''}
        </p>
      )}
      {explainRelease ? (
        <p className="text-sm text-muted-foreground">A released project keeps only production running: its staging stops automatically after the release and starts again for the next candidate.</p>
      ) : null}
    </div>
  );
}

/** The production freeze (§6.2): set by the owner; approvals can still be given; roll back and stop still work. */
export function FreezeNotice({ freeze, owner, compact = false }: { freeze: { active: boolean; reason: string | null }; owner: boolean; compact?: boolean }) {
  if (!freeze.active) return null;
  if (compact) return <p className="text-sm font-medium">Production deploys are frozen.</p>;
  return (
    <Alert variant="warning" role="note" title="Production deploys are frozen">
      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{freeze.reason ?? ''}”</span> — set by the owner. Production deploys wait until the freeze is
      lifted; approvals can still be given. Roll back and stop still work.
      {owner ? (
        <>
          {' '}
          <Link href="/settings/release#freeze-heading" className={LINK}>
            Lift the freeze
          </Link>
        </>
      ) : (
        ' Only the owner can lift it.'
      )}
    </Alert>
  );
}

/** "Next window: Mon 22:00 UTC (Tue 07:00 your time)", or null when a deploy may start now. */
export function NextWindow({ nextWindowStart }: { nextWindowStart: string }) {
  return (
    <>
      {formatUtcSlot(nextWindowStart)}
      <LocalSlot iso={nextWindowStart} />
    </>
  );
}

/** Deploy windows (§6.3): normal operation, so a muted line, not an alert; the full list behind a disclosure. */
export function WindowNotice({ windows, nextWindowStart }: { windows: readonly ReleaseWindow[]; nextWindowStart: string }) {
  if (windows.length === 0) return null;
  return (
    <div className="grid gap-1 text-sm text-muted-foreground">
      <p>
        Production deploys run inside deploy windows only.{' '}
        {opensNow(nextWindowStart) ? (
          'A window is open now.'
        ) : (
          <>
            Next window: <NextWindow nextWindowStart={nextWindowStart} />.
          </>
        )}
      </p>
      <details>
        <summary className={SUMMARY_ROW}>All deploy windows ({windows.length})</summary>
        <ul className="grid gap-0.5 pb-2">
          {windows.map((window, index) => (
            <li key={index}>
              {windowText(window)}
              <LocalWindow window={window} />
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
