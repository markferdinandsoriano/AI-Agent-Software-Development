import type { ReleasePolicyDto, ReleaseWindow } from '@aico/shared';
import { LocalWindow } from '@/components/releases/local-time';
import { windowText } from '@/lib/releases/windows';

const APPROVAL_WORDS: Record<string, string> = { risk_accepted: 'When a risk was accepted', always: 'Always', never: 'Only when blocking defects are open' };
const onOff = (on: boolean) => (on ? 'On' : 'Off');

/** The read-only policy for Admins and Viewers (Phase 6 ux §14.6): text, never disabled inputs. */
export function ReleasePolicyView({ policy }: { policy: ReleasePolicyDto }) {
  const rows: [string, string][] = [
    ['Releases', onOff(policy.enabled)],
    ['Production approval', APPROVAL_WORDS[policy.productionApproval] ?? policy.productionApproval],
    ['Approve production releases', policy.approverRole === 'OWNER' ? 'Owners only' : 'Owners and admins'],
    ['Separation of duties', onOff(policy.separationOfDuties)],
    ['Security release review', onOff(policy.securityReview)],
    ['QA release verification', onOff(policy.qaVerification)],
    ['Fix rounds per release', String(policy.maxFixRounds)],
    ['Always on', 'Health checks, platform checks and smoke tests'],
  ];
  return (
    <div className="grid gap-3">
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-muted-foreground">{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm">Only the owner can change the release policy.</p>
    </div>
  );
}

/** Deploy windows, read-only (§14.5). */
export function WindowsView({ windows }: { windows: readonly ReleaseWindow[] }) {
  return (
    <div className="grid gap-2 text-sm">
      {windows.length === 0 ? (
        <p>Any time (no windows).</p>
      ) : (
        <ul className="grid gap-1">
          {windows.map((window, index) => (
            <li key={index}>
              {windowText(window)}
              <LocalWindow window={window} />
            </li>
          ))}
        </ul>
      )}
      <p>Only the owner can change deploy windows.</p>
    </div>
  );
}
