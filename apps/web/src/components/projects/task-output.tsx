import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  AGENT_ROLE_LABELS,
  type ArtifactRefDto,
  type BusinessAnalystRequirementsOutput,
  type BusinessAnalystRequirementsV1Output,
  type CeoDelegationOutput,
  type EngineeringLeadTechnicalPlanOutput,
  parseAgentOutput,
  type EngineerCodeChangeOutput,
  type ProductManagerBacklogOutput,
  type ProjectTask,
  type QaTestPlanOutput,
  type UiUxDesignSpecOutput,
} from '@aico/shared';
import { Badge } from '@aico/ui';
import { backlogCountSentence, PRIORITY_LABELS } from '@/lib/artifacts/format';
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

type Requirements = BusinessAnalystRequirementsOutput | BusinessAnalystRequirementsV1Output;

/** v2 stories start with their id; v2 NFRs read "{NFR-n} · {statement}" (ux spec §6.4). v1 keeps the 2A layout. */
function BusinessAnalystOutput({ output }: { output: Requirements }) {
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
                {'id' in story ? <code className="text-xs">{story.id}</code> : null}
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
          <TextList items={output.nonFunctionalRequirements.map((item) => (typeof item === 'string' ? item : `${item.id} · ${item.statement}`))} />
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

const LINK = 'inline-block w-fit py-0.5 text-sm underline underline-offset-4';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The newest version of the task's artifact (ux spec §6.4); links are omitted when there is none. */
function latest(artifacts: readonly ArtifactRefDto[]): ArtifactRefDto | undefined {
  return artifacts.reduce<ArtifactRefDto | undefined>((best, a) => (!best || a.version > best.version ? a : best), undefined);
}

function ProductManagerOutput({ output, artifact }: { output: ProductManagerBacklogOutput; artifact: ArtifactRefDto | undefined }) {
  return (
    <div className="grid gap-1">
      <OutputHeading>Summary</OutputHeading>
      <p className={PROSE}>{output.summary}</p>
      <p className="text-sm text-muted-foreground">{backlogCountSentence(output)}</p>
      {artifact ? (
        <Link href={`/artifacts/${artifact.id}`} className={LINK}>
          Read the full backlog
        </Link>
      ) : null}
    </div>
  );
}

function EngineeringLeadOutput({ output, artifact }: { output: EngineeringLeadTechnicalPlanOutput; artifact: ArtifactRefDto | undefined }) {
  return (
    <div className="grid gap-1">
      <OutputHeading>Summary</OutputHeading>
      <p className={PROSE}>{output.summary}</p>
      <p className="text-sm text-muted-foreground">
        {plural(output.architecture.components.length, 'component', 'components')}, {plural(output.decisions.length, 'decision', 'decisions')},{' '}
        {plural(output.engineeringTasks.length, 'engineering task', 'engineering tasks')} (listed below).
      </p>
      {artifact ? (
        <Link href={`/artifacts/${artifact.id}`} className={LINK}>
          Read the full technical plan
        </Link>
      ) : null}
    </div>
  );
}

/** UI/UX (Phase 4 ux §11.4): the summary, a count of screens and components, and the full design spec. */
function DesignSpecOutput({ output, artifact }: { output: UiUxDesignSpecOutput; artifact: ArtifactRefDto | undefined }) {
  return (
    <div className="grid gap-1">
      <OutputHeading>Summary</OutputHeading>
      <p className={PROSE}>{output.summary}</p>
      <p className="text-sm text-muted-foreground">
        {plural(output.screens.length, 'screen', 'screens')} and {plural(output.components.length, 'component', 'components')}.
      </p>
      {artifact ? (
        <Link href={`/artifacts/${artifact.id}`} className={LINK}>
          Read the full design spec
        </Link>
      ) : null}
    </div>
  );
}

/** The QA test plan (Phase 5 ux §9.3): summary, counts and the full document. */
function TestPlanOutput({ output, artifact }: { output: QaTestPlanOutput; artifact: ArtifactRefDto | undefined }) {
  const tasks = new Set(output.testCases.flatMap((testCase) => testCase.taskKeys)).size;
  return (
    <div className="grid gap-1">
      <OutputHeading>Summary</OutputHeading>
      <p className={PROSE}>{output.summary}</p>
      <p className="text-sm text-muted-foreground">
        {plural(output.testCases.length, 'test case', 'test cases')} for {plural(tasks, 'task', 'tasks')}.
      </p>
      {artifact ? (
        <Link href={`/artifacts/${artifact.id}`} className={LINK}>
          Read the full test plan
        </Link>
      ) : null}
    </div>
  );
}

const RATIONALE_PREVIEW = 300;

/** Frontend and backend (§11.4): the agent's summary, its pull request and the code-change document. */
function CodeChangeOutput({
  output,
  artifact,
  pullRequest,
}: {
  output: EngineerCodeChangeOutput;
  artifact: ArtifactRefDto | undefined;
  pullRequest: { id: string; number: number } | null;
}) {
  // A SECURITY or QA result with no change (Phase 5 ux §12.3): the reason, shortened, and the full document.
  if (output.noChangeRationale) {
    const text = output.noChangeRationale;
    return (
      <div className="grid gap-1">
        <OutputHeading>No change needed</OutputHeading>
        <p className={PROSE}>{text.length > RATIONALE_PREVIEW ? `${text.slice(0, RATIONALE_PREVIEW)}…` : text}</p>
        {artifact ? (
          <Link href={`/artifacts/${artifact.id}#no-change`} className={LINK}>
            Read the full reason
          </Link>
        ) : null}
      </div>
    );
  }
  return (
    <div className="grid gap-1">
      <OutputHeading>Summary</OutputHeading>
      <p className={PROSE}>{output.summary}</p>
      <p className="flex flex-wrap gap-x-4">
        {pullRequest ? (
          <Link href={`/pull-requests/${pullRequest.id}`} className={LINK}>
            View pull request #{pullRequest.number}
          </Link>
        ) : null}
        {artifact ? (
          <Link href={`/artifacts/${artifact.id}`} className={LINK}>
            Read the code change
          </Link>
        ) : null}
      </p>
    </div>
  );
}

/** A succeeded task's validated output as readable sections. Everything renders as text (no HTML, no markdown). */
export function TaskOutput({
  outputSchemaId,
  output,
  delegatedTasks,
  artifacts = [],
  pullRequest = null,
}: {
  outputSchemaId: string | null;
  output: unknown;
  delegatedTasks: readonly ProjectTask[];
  artifacts?: readonly ArtifactRefDto[];
  pullRequest?: { id: string; number: number } | null;
}) {
  const parsed = outputSchemaId ? parseAgentOutput(outputSchemaId, output) : null;
  switch (parsed?.schemaId) {
    case 'ceo.delegation':
      return <CeoOutput output={parsed.data} delegatedTasks={delegatedTasks} />;
    case 'business_analyst.requirements':
      return <BusinessAnalystOutput output={parsed.data} />;
    case 'product_manager.backlog':
      return <ProductManagerOutput output={parsed.data} artifact={latest(artifacts)} />;
    case 'engineering_lead.technical_plan':
      return <EngineeringLeadOutput output={parsed.data} artifact={latest(artifacts)} />;
    case 'ui_ux.design_spec':
      return <DesignSpecOutput output={parsed.data} artifact={latest(artifacts)} />;
    case 'engineer.code_change':
      return <CodeChangeOutput output={parsed.data} artifact={latest(artifacts)} pullRequest={pullRequest} />;
    case 'qa.test_plan':
      return <TestPlanOutput output={parsed.data} artifact={latest(artifacts)} />;
    default:
      return <RawOutput output={output} />;
  }
}
