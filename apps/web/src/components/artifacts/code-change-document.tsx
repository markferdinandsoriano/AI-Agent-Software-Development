import Link from 'next/link';
import type { CodeChangeDelivery, CodeChangeQuality, EngineerCodeChangeOutput } from '@aico/shared';
import { FilesChanged } from '@/components/repositories/files-changed';
import { gateLabel, gateResult, orderGates } from '@/lib/quality/format';
import { type DocSectionSpec, listSection, NoneListed, PROSE } from './document';

const LINK = 'inline-block py-0.5 underline underline-offset-4';

/** "Quality" (Phase 5 ux §12.3): fix rounds, defect counts, gate results and the reviews, recorded by the system. */
function QualityRecord({ quality, pullRequestId }: { quality: CodeChangeQuality; pullRequestId: string | null }) {
  const counts = quality.defectCounts;
  return (
    <div className="grid gap-2 text-sm">
      <p>Fix rounds: {quality.rounds}.</p>
      <p>
        Defects: {counts.open} open, {counts.fixed} fixed, {counts.accepted} accepted.
      </p>
      <ul aria-label="Gate results" className="flex flex-wrap gap-x-3 gap-y-1">
        {orderGates(quality.gates).map((gate) => (
          <li key={gate.gate}>
            {gateLabel(gate.gate)}: {gateResult(gate, { prStatus: 'merged' }).label.toLowerCase()}
          </li>
        ))}
      </ul>
      {pullRequestId && quality.reviewIds.length > 0 ? (
        <ul aria-label="Reviews" className="flex flex-wrap gap-x-3">
          {quality.reviewIds.map((id, index) => (
            <li key={id}>
              <Link href={`/pull-requests/${pullRequestId}#review-${id}`} className={LINK}>
                Review {index + 1} of {quality.reviewIds.length}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-muted-foreground">Recorded by the system when the change merged.</p>
    </div>
  );
}

/**
 * A coding agent's code change (Phase 4 ux §11.3, Phase 5 §12.3): its own summary, approach, tests and follow-ups,
 * with the files changed taken from the orchestrator's delivery record (the commit), never from the agent's claim. A
 * merged change adds the system's quality record; a SECURITY or QA result with no change shows the agent's reason.
 */
export function codeChangeSections(
  data: EngineerCodeChangeOutput,
  delivery: CodeChangeDelivery | null,
  extra: { noChange?: { rationale: string } | null; quality?: CodeChangeQuality | null; pullRequestId?: string | null } = {},
): DocSectionSpec[] {
  const files = delivery?.files ?? [];
  const noChange = extra.noChange ?? null;
  const sections: DocSectionSpec[] = [
    { id: 'summary', title: 'Summary', content: <p className={PROSE}>{data.summary}</p> },
    { id: 'approach', title: 'Approach', content: <p className={PROSE}>{data.approach}</p> },
  ];
  if (extra.quality) {
    sections.push({ id: 'quality', title: 'Quality', content: <QualityRecord quality={extra.quality} pullRequestId={extra.pullRequestId ?? null} /> });
  }
  if (noChange) {
    sections.push({
      id: 'why-no-change',
      title: 'Why no change was needed',
      content: (
        <div id="no-change" tabIndex={-1} className="grid scroll-mt-20 gap-2 rounded-sm outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring">
          <p className="max-w-prose text-sm text-muted-foreground">
            This is the agent’s own reasoning. No pull request was opened, so no scan or review ran. Check it before relying on it.
          </p>
          <p className={PROSE}>{noChange.rationale}</p>
        </div>
      ),
    });
  }
  sections.push(
    {
      id: 'tests-added',
      title: 'Tests added',
      count: data.testsAdded.length,
      content:
        data.testsAdded.length === 0 ? (
          <NoneListed />
        ) : (
          <ul className="grid list-disc gap-0.5 pl-5 text-sm">
            {data.testsAdded.map((path) => (
              <li key={path} className="font-mono text-xs [overflow-wrap:anywhere]">
                {path}
              </li>
            ))}
          </ul>
        ),
    },
    {
      id: 'files-changed',
      title: 'Files changed',
      count: files.length,
      content: noChange ? <p className="text-sm text-muted-foreground">No files were changed.</p> : <FilesChanged stats={files} />,
    },
    listSection('follow-ups', 'Follow-ups', data.followUps),
  );
  return sections;
}
