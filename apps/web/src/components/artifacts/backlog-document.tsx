import type { ProductManagerBacklogOutput } from '@aico/shared';
import { Badge } from '@aico/ui';
import { backlogCountSentence, estimateLabel, PRIORITY_LABELS } from '@/lib/artifacts/format';
import { ANCHOR_TARGET, Criteria, type DocSectionSpec, listSection, MUTED_LABEL, NoneListed, PROSE } from './document';
import { type RefContext, RefList } from './ref-list';

type Epic = ProductManagerBacklogOutput['epics'][number];
type Story = Epic['stories'][number];

function StoryBlock({ story, context }: { story: Story; context: RefContext }) {
  return (
    <article id={story.id} tabIndex={-1} aria-labelledby={`${story.id}-heading`} className={`grid max-w-prose gap-2 ${ANCHOR_TARGET}`}>
      <h4 id={`${story.id}-heading`} className="text-sm font-semibold [overflow-wrap:anywhere]">
        <span className="font-mono">{story.id}</span> · {story.title}
      </h4>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <Badge variant="outline">{PRIORITY_LABELS[story.priority]}</Badge>
        <span aria-hidden="true">·</span>
        <span>{estimateLabel(story.estimate)}</span>
      </p>
      <p className={PROSE}>
        As a {story.asA}, I want {story.iWant}, so that {story.soThat}.
      </p>
      <Criteria items={story.acceptanceCriteria} />
      <RefList label="Covers:" ids={story.requirementIds} context={context} />
    </article>
  );
}

function EpicBlock({ epic, context }: { epic: Epic; context: RefContext }) {
  return (
    <article id={epic.id} tabIndex={-1} aria-labelledby={`${epic.id}-heading`} className={`grid gap-3 rounded-lg border border-border p-4 ${ANCHOR_TARGET}`}>
      <h3 id={`${epic.id}-heading`} className="text-base font-semibold [overflow-wrap:anywhere]">
        <span className="font-mono">{epic.id}</span> · {epic.title}
      </h3>
      <div className="grid gap-1">
        <p className={MUTED_LABEL}>Goal</p>
        <p className={PROSE}>{epic.goal}</p>
      </div>
      <RefList label="Covers:" ids={epic.requirementIds} context={context} />
      <ol aria-label={`Stories in ${epic.id}`} className="grid gap-4 border-l border-border pl-3 sm:pl-4">
        {epic.stories.map((story) => (
          <li key={story.id}>
            <StoryBlock story={story} context={context} />
          </li>
        ))}
      </ol>
    </article>
  );
}

/** The Product Manager's backlog (ux spec §4.4). Nothing is collapsed: a hash link must land on a visible story. */
export function backlogSections(data: ProductManagerBacklogOutput, context: RefContext): DocSectionSpec[] {
  return [
    {
      id: 'summary',
      title: 'Summary',
      content: (
        <div className="grid gap-1">
          <p className={PROSE}>{data.summary}</p>
          <p className="text-sm text-muted-foreground">{backlogCountSentence(data)}</p>
        </div>
      ),
    },
    {
      id: 'epics',
      title: 'Epics',
      count: data.epics.length,
      content:
        data.epics.length === 0 ? (
          <NoneListed />
        ) : (
          <ol className="grid gap-4">
            {data.epics.map((epic) => (
              <li key={epic.id}>
                <EpicBlock epic={epic} context={context} />
              </li>
            ))}
          </ol>
        ),
    },
    {
      id: 'release-plan',
      title: 'Release plan',
      count: data.releasePlan.length,
      content:
        data.releasePlan.length === 0 ? (
          <NoneListed />
        ) : (
          <ol className="grid gap-3">
            {data.releasePlan.map((release, index) => (
              <li key={index} className="grid gap-1">
                <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{release.name}</h3>
                <RefList label="Stories:" ids={release.storyIds} context={context} />
              </li>
            ))}
          </ol>
        ),
    },
    listSection('risks', 'Risks', data.risks),
    listSection('assumptions', 'Assumptions', data.assumptions),
    listSection('open-questions', 'Open questions', data.openQuestions),
  ];
}
