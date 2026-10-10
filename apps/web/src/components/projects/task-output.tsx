import type { ReactNode } from 'react';
import {
  AGENT_OUTPUT_SCHEMAS,
  AGENT_ROLE_LABELS,
  type BusinessAnalystRequirementsOutput,
  type CeoDelegationOutput,
  type ProjectTask,
  type RequirementPriority,
} from '@aico/shared';
import { Badge } from '@aico/ui';
import { TaskLink } from './task-link';

const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';
export const SUMMARY_ROW =
  'cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

function OutputHeading({ children }: { children: ReactNode }) {
  return <h4 className="text-sm font-semibold">{children}</h4>;
}

function CeoOutput({ output, delegatedTasks }: { output: CeoDelegationOutput; delegatedTasks: readonly ProjectTask[] }) {
  const byKey = new Map(delegatedTasks.filter((t) => t.delegationKey !== null).map((t) => [t.delegationKey, t]));
  const count = output.delegations.length;
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <OutputHeading>Plan</OutputHeading>
        <p className={PROSE}>{output.summary}</p>
      </div>
      <div className="grid gap-1">
        <OutputHeading>Delegated tasks</OutputHeading>
        {count === 0 ? (
          <p className="text-sm">The CEO didn’t delegate any tasks.</p>
        ) : (
          <>
            <p className="text-sm">
              {count} {count === 1 ? 'task' : 'tasks'} — shown below.
            </p>
            <ul className="grid gap-0.5 text-sm">
              {output.delegations.map((delegation) => {
                const target = byKey.get(delegation.key);
                return (
                  <li key={delegation.key} className="[overflow-wrap:anywhere]">
                    {target ? <TaskLink taskId={target.id}>“{delegation.title}”</TaskLink> : `“${delegation.title}”`} ·{' '}
                    {AGENT_ROLE_LABELS[delegation.role]}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

const PRIORITY_LABELS: Record<RequirementPriority, string> = { must: 'Must', should: 'Should', could: 'Could', wont: 'Won’t' };

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <details className="rounded-md border border-border px-3">
      <summary className={SUMMARY_ROW}>
        {title} ({count})
      </summary>
      <div className="pb-3">{count === 0 ? <p className="text-sm text-muted-foreground">None listed.</p> : children}</div>
    </details>
  );
}

function TextList({ items }: { items: readonly string[] }) {
  return (
    <ul className="grid list-disc gap-1 pl-5 text-sm">
      {items.map((item, index) => (
        <li key={index} className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">
          {item}
        </li>
      ))}
    </ul>
  );
}

function BusinessAnalystOutput({ output }: { output: BusinessAnalystRequirementsOutput }) {
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <OutputHeading>Summary</OutputHeading>
        <p className={PROSE}>{output.summary}</p>
      </div>
      <div className="grid gap-2">
        <Section title="User stories" count={output.userStories.length}>
          <ol className="grid list-decimal gap-3 pl-5 text-sm">
            {output.userStories.map((story, index) => (
              <li key={index} className="grid max-w-prose gap-1 [overflow-wrap:anywhere]">
                <p className="whitespace-pre-wrap">
                  As a {story.asA}, I want {story.iWant}, so that {story.soThat}.
                </p>
                <p className="text-xs font-medium text-muted-foreground">Acceptance criteria</p>
                <TextList items={story.acceptanceCriteria} />
              </li>
            ))}
          </ol>
        </Section>
        <Section title="Functional requirements" count={output.functionalRequirements.length}>
          <ol className="grid gap-2 text-sm">
            {output.functionalRequirements.map((requirement, index) => (
              <li key={index} className="grid max-w-prose gap-1 [overflow-wrap:anywhere]">
                <span className="flex flex-wrap items-center gap-2">
                  <code className="text-xs">{requirement.id}</code>
                  <Badge variant="outline">{PRIORITY_LABELS[requirement.priority]}</Badge>
                </span>
                <span className="whitespace-pre-wrap">{requirement.statement}</span>
              </li>
            ))}
          </ol>
        </Section>
        <Section title="Non-functional requirements" count={output.nonFunctionalRequirements.length}>
          <TextList items={output.nonFunctionalRequirements} />
        </Section>
        <Section title="Assumptions" count={output.assumptions.length}>
          <TextList items={output.assumptions} />
        </Section>
        <Section title="Open questions" count={output.openQuestions.length}>
          <TextList items={output.openQuestions} />
        </Section>
      </div>
    </div>
  );
}

function RawOutput({ output }: { output: unknown }) {
  return (
    <div className="grid gap-1">
      <OutputHeading>Output</OutputHeading>
      <p className="text-sm text-muted-foreground">This output can’t be shown in a structured form, so it’s shown as text.</p>
      <pre
        role="region"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
        tabIndex={0}
        aria-label="Raw output"
        className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {JSON.stringify(output, null, 2)}
      </pre>
    </div>
  );
}

/** A succeeded task's validated output as readable sections. Everything renders as text (no HTML, no markdown). */
export function TaskOutput({
  outputSchemaId,
  output,
  delegatedTasks,
}: {
  outputSchemaId: string | null;
  output: unknown;
  delegatedTasks: readonly ProjectTask[];
}) {
  if (outputSchemaId === 'ceo.delegation') {
    const parsed = AGENT_OUTPUT_SCHEMAS['ceo.delegation'].schema.safeParse(output);
    if (parsed.success) return <CeoOutput output={parsed.data} delegatedTasks={delegatedTasks} />;
  } else if (outputSchemaId === 'business_analyst.requirements') {
    const parsed = AGENT_OUTPUT_SCHEMAS['business_analyst.requirements'].schema.safeParse(output);
    if (parsed.success) return <BusinessAnalystOutput output={parsed.data} />;
  }
  return <RawOutput output={output} />;
}
