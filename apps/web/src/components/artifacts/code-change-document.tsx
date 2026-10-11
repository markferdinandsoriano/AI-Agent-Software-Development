import type { CodeChangeDelivery, EngineerCodeChangeOutput } from '@aico/shared';
import { FilesChanged } from '@/components/repositories/files-changed';
import { type DocSectionSpec, listSection, NoneListed, PROSE } from './document';

/**
 * A frontend or backend agent's code change (Phase 4 ux §11.3): its own summary, approach, tests and follow-ups, with
 * the files changed taken from the orchestrator's delivery record (the commit), never from the agent's claim.
 */
export function codeChangeSections(data: EngineerCodeChangeOutput, delivery: CodeChangeDelivery | null): DocSectionSpec[] {
  const files = delivery?.files ?? [];
  return [
    { id: 'summary', title: 'Summary', content: <p className={PROSE}>{data.summary}</p> },
    { id: 'approach', title: 'Approach', content: <p className={PROSE}>{data.approach}</p> },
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
    { id: 'files-changed', title: 'Files changed', count: files.length, content: <FilesChanged stats={files} /> },
    listSection('follow-ups', 'Follow-ups', data.followUps),
  ];
}
