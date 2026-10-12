import type { QaTestPlanOutput } from '@aico/shared';
import { testCaseTypeWord } from '@/lib/quality/format';
import { AnchorLink } from './anchor';
import { ANCHOR_TARGET, type DocSectionSpec, listSection, MUTED_LABEL, NoneListed, PROSE } from './document';
import { type RefContext, RefLink } from './ref-list';

/** An engineering task of the technical plan the test plan was written from: its key and title, in plan order. */
export interface PlanTaskRef {
  key: string;
  title: string;
}

type TestCase = QaTestPlanOutput['testCases'][number];

const CASE_ID = /^TC-\d+$/;
export const caseAnchor = (testCase: TestCase, index: number) => (CASE_ID.test(testCase.id) ? testCase.id : `case-${index}`);

interface Group {
  key: string | null;
  title: string | null;
  cases: { testCase: TestCase; index: number }[];
  alsoCovers: { testCase: TestCase; index: number }[];
}

/**
 * Cases grouped by task key (Phase 5 ux §12.2): one group per key in the technical plan's order (keys it doesn't know
 * follow, in order of first appearance), a case under its first key only, with "Also covers this task" links in the
 * other groups (U-15), and a final group for cases tied to no task.
 */
export function groupTestCases(cases: readonly TestCase[], planTasks: readonly PlanTaskRef[]): Group[] {
  const titleOf = new Map(planTasks.map((task) => [task.key, task.title]));
  const order = [...planTasks.map((task) => task.key)];
  for (const testCase of cases) for (const key of testCase.taskKeys) if (!order.includes(key)) order.push(key);
  const groups = new Map<string, Group>(order.map((key) => [key, { key, title: titleOf.get(key) ?? null, cases: [], alsoCovers: [] }]));
  const untied: Group = { key: null, title: null, cases: [], alsoCovers: [] };
  cases.forEach((testCase, index) => {
    const [first, ...rest] = testCase.taskKeys;
    if (first === undefined) {
      untied.cases.push({ testCase, index });
      return;
    }
    groups.get(first)?.cases.push({ testCase, index });
    for (const key of rest) groups.get(key)?.alsoCovers.push({ testCase, index });
  });
  return [...[...groups.values()].filter((group) => group.cases.length > 0 || group.alsoCovers.length > 0), ...(untied.cases.length > 0 ? [untied] : [])];
}

function CaseArticle({ testCase, index, context }: { testCase: TestCase; index: number; context: RefContext }) {
  const anchor = caseAnchor(testCase, index);
  return (
    <article id={anchor} tabIndex={-1} aria-labelledby={`${anchor}-heading`} className={`grid gap-2 rounded-lg border border-border p-4 ${ANCHOR_TARGET}`}>
      <h4 id={`${anchor}-heading`} className="text-sm font-semibold [overflow-wrap:anywhere]">
        <code className="font-mono text-xs">{testCase.id}</code> · <span className="whitespace-pre-wrap">{testCase.title}</span>
      </h4>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Type</dt>
        <dd>{testCaseTypeWord(testCase.type)}</dd>
        <dt className="text-muted-foreground">Traces to</dt>
        <dd>
          <ul className="flex flex-wrap gap-x-2 gap-y-0.5">
            {testCase.traceIds.map((id) => (
              <li key={id}>
                <RefLink id={id} context={context} />
              </li>
            ))}
          </ul>
        </dd>
        <dt className="text-muted-foreground">Preconditions</dt>
        <dd>
          {testCase.preconditions.length === 0 ? (
            <NoneListed />
          ) : (
            <ul className="grid list-disc gap-1 pl-5">
              {testCase.preconditions.map((item, i) => (
                <li key={i} className={PROSE}>
                  {item}
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt className="text-muted-foreground">Steps</dt>
        <dd>
          <ol className="grid list-decimal gap-1 pl-5">
            {testCase.steps.map((step, i) => (
              <li key={i} className={PROSE}>
                {step}
              </li>
            ))}
          </ol>
        </dd>
        <dt className="text-muted-foreground">Expected</dt>
        <dd className={PROSE}>{testCase.expected}</dd>
      </dl>
    </article>
  );
}

function TestCases({ data, planTasks, context }: { data: QaTestPlanOutput; planTasks: readonly PlanTaskRef[]; context: RefContext }) {
  const groups = groupTestCases(data.testCases, planTasks);
  const groupId = (group: Group) => (group.key ? `tasks-${group.key}` : 'tasks-none');
  const groupTitle = (group: Group) => group.title ?? (group.key ? group.key : 'Not tied to a task');
  return (
    <div className="grid gap-6">
      <nav aria-label="Test cases by task" className="grid gap-1">
        <p className={MUTED_LABEL}>By task</p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {groups.map((group) => (
            <li key={groupId(group)}>
              <AnchorLink targetId={groupId(group)} className="inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]">
                {groupTitle(group)} ({group.cases.length})
              </AnchorLink>
            </li>
          ))}
        </ul>
      </nav>
      {groups.map((group) => (
        <section key={groupId(group)} aria-labelledby={groupId(group)} className="grid gap-3">
          <h3 id={groupId(group)} tabIndex={-1} className={`text-base font-semibold [overflow-wrap:anywhere] ${ANCHOR_TARGET}`}>
            {group.key === null ? 'Not tied to a task' : (group.title ?? <code className="font-mono text-sm">{group.key}</code>)}
            {group.key !== null && group.title ? (
              <span className="font-normal text-muted-foreground">
                {' '}
                · <code className="font-mono text-xs">{group.key}</code>
              </span>
            ) : null}
          </h3>
          {group.alsoCovers.length > 0 ? (
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
              <span>Also covers this task:</span>
              {group.alsoCovers.map(({ testCase, index }) => (
                <AnchorLink key={caseAnchor(testCase, index)} targetId={caseAnchor(testCase, index)} className="inline-block py-0.5 font-mono text-xs underline underline-offset-4">
                  {testCase.id}
                </AnchorLink>
              ))}
            </p>
          ) : null}
          {group.cases.map(({ testCase, index }) => (
            <CaseArticle key={caseAnchor(testCase, index)} testCase={testCase} index={index} context={context} />
          ))}
        </section>
      ))}
    </div>
  );
}

/** The QA test plan (`qa.test_plan` v1, Phase 5 ux §12.2): summary, strategy, cases grouped by task, risks, out of scope. */
export function testPlanSections(data: QaTestPlanOutput, context: RefContext, planTasks: readonly PlanTaskRef[]): DocSectionSpec[] {
  return [
    { id: 'summary', title: 'Summary', content: <p className={PROSE}>{data.summary}</p> },
    { id: 'strategy', title: 'Strategy', content: <p className={PROSE}>{data.strategy}</p> },
    { id: 'test-cases', title: 'Test cases', count: data.testCases.length, content: <TestCases data={data} planTasks={planTasks} context={context} /> },
    listSection('risks', 'Risks', data.risks),
    listSection('out-of-scope', 'Out of scope', data.outOfScope),
  ];
}
