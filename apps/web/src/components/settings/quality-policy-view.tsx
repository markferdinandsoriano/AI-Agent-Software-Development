import type { QualityPolicyDto } from '@aico/shared';

const BLOCK_WORDS: Record<string, string> = { critical: 'Critical only', high: 'High and above', medium: 'Medium and above', low: 'Every finding' };
const onOff = (on: boolean) => (on ? 'On' : 'Off');

/** The read-only policy for Admins and Viewers (Phase 5 ux §11.4): text, never disabled inputs. */
export function QualityPolicyView({ policy }: { policy: QualityPolicyDto }) {
  const rows: [string, string][] = [
    ['Lint', onOff(policy.lint)],
    ['Dependency audit', onOff(policy.audit)],
    ['Security review', onOff(policy.securityReview)],
    ['QA review', onOff(policy.qaReview)],
    ['Always on', 'Install, build, test and the secret scan'],
    ['Block merging at', BLOCK_WORDS[policy.blockSeverity] ?? policy.blockSeverity],
    ['Fix rounds', String(policy.maxRemediationRounds)],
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
      <p className="text-sm">Only the owner can change the quality policy.</p>
    </div>
  );
}
