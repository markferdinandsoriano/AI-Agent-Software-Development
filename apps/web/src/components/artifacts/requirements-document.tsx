import type { BusinessAnalystRequirementsOutput, BusinessAnalystRequirementsV1Output } from '@aico/shared';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { PRIORITY_LABELS } from '@/lib/artifacts/format';
import { ANCHOR_TARGET, Criteria, type DocSectionSpec, listSection, NoneListed, PROSE } from './document';

function storySentence(story: { asA: string; iWant: string; soThat: string }) {
  return `As a ${story.asA}, I want ${story.iWant}, so that ${story.soThat}.`;
}

/** Stories are a list (each holds a sentence and criteria), not a table (ux spec §4.2). */
function Stories({ stories, anchored }: { stories: readonly (BusinessAnalystRequirementsV1Output['userStories'][number] & { id?: string })[]; anchored: boolean }) {
  if (stories.length === 0) return <NoneListed />;
  return (
    <ol className="grid gap-4">
      {stories.map((story, index) => {
        const id = anchored ? story.id : undefined;
        return (
          <li key={id ?? index}>
            <article
              id={id}
              tabIndex={id ? -1 : undefined}
              aria-labelledby={id ? `${id}-heading` : undefined}
              aria-label={id ? undefined : `User story ${index + 1}`}
              className={`grid max-w-prose gap-2 ${id ? ANCHOR_TARGET : ''}`}
            >
              {id ? (
                <h3 id={`${id}-heading`} className="font-mono text-sm font-semibold">
                  {id}
                </h3>
              ) : null}
              <p className={PROSE}>{storySentence(story)}</p>
              <Criteria items={story.acceptanceCriteria} />
            </article>
          </li>
        );
      })}
    </ol>
  );
}

function FunctionalTable({ items, anchored }: { items: BusinessAnalystRequirementsV1Output['functionalRequirements']; anchored: boolean }) {
  if (items.length === 0) return <NoneListed />;
  return (
    <Table containerLabel="Functional requirements">
      <TableHeader>
        <TableRow>
          <TableHead>ID</TableHead>
          <TableHead className="hidden sm:table-cell">Priority</TableHead>
          <TableHead>Requirement</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((requirement, index) => (
          <TableRow key={anchored ? requirement.id : index}>
            <TableRowHeader
              id={anchored ? requirement.id : undefined}
              tabIndex={anchored ? -1 : undefined}
              className={`whitespace-nowrap align-top ${anchored ? ANCHOR_TARGET : ''}`}
            >
              <span className="grid justify-items-start gap-1">
                <code className="text-xs [overflow-wrap:anywhere]">{requirement.id}</code>
                <Badge variant="outline" className="sm:hidden">
                  {PRIORITY_LABELS[requirement.priority]}
                </Badge>
              </span>
            </TableRowHeader>
            <TableCell className="hidden align-top sm:table-cell">
              <Badge variant="outline">{PRIORITY_LABELS[requirement.priority]}</Badge>
            </TableCell>
            <TableCell className={`min-w-48 align-top ${PROSE}`}>{requirement.statement}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function NonFunctionalTable({ items }: { items: BusinessAnalystRequirementsOutput['nonFunctionalRequirements'] }) {
  if (items.length === 0) return <NoneListed />;
  return (
    <Table containerLabel="Non-functional requirements">
      <TableHeader>
        <TableRow>
          <TableHead>ID</TableHead>
          <TableHead>Requirement</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((requirement) => (
          <TableRow key={requirement.id}>
            <TableRowHeader id={requirement.id} tabIndex={-1} className={`whitespace-nowrap align-top ${ANCHOR_TARGET}`}>
              <code className="text-xs">{requirement.id}</code>
            </TableRowHeader>
            <TableCell className={`min-w-48 align-top ${PROSE}`}>{requirement.statement}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Requirements v2 (ux spec §4.2): ids are anchors other documents link to. */
export function requirementsSections(data: BusinessAnalystRequirementsOutput): DocSectionSpec[] {
  return [
    { id: 'summary', title: 'Summary', content: <p className={PROSE}>{data.summary}</p> },
    { id: 'user-stories', title: 'User stories', count: data.userStories.length, content: <Stories stories={data.userStories} anchored /> },
    {
      id: 'functional-requirements',
      title: 'Functional requirements',
      count: data.functionalRequirements.length,
      content: <FunctionalTable items={data.functionalRequirements} anchored />,
    },
    {
      id: 'non-functional-requirements',
      title: 'Non-functional requirements',
      count: data.nonFunctionalRequirements.length,
      content: <NonFunctionalTable items={data.nonFunctionalRequirements} />,
    },
    listSection('assumptions', 'Assumptions', data.assumptions),
    listSection('open-questions', 'Open questions', data.openQuestions),
  ];
}

/** Requirements v1 (Phase 2 shape; should never be an artifact): the same layout without ids or anchors. */
export function requirementsV1Sections(data: BusinessAnalystRequirementsV1Output): DocSectionSpec[] {
  return [
    { id: 'summary', title: 'Summary', content: <p className={PROSE}>{data.summary}</p> },
    { id: 'user-stories', title: 'User stories', count: data.userStories.length, content: <Stories stories={data.userStories} anchored={false} /> },
    {
      id: 'functional-requirements',
      title: 'Functional requirements',
      count: data.functionalRequirements.length,
      content: <FunctionalTable items={data.functionalRequirements} anchored={false} />,
    },
    listSection('non-functional-requirements', 'Non-functional requirements', data.nonFunctionalRequirements),
    listSection('assumptions', 'Assumptions', data.assumptions),
    listSection('open-questions', 'Open questions', data.openQuestions),
  ];
}
