import { AGENT_ROLE_LABELS, type EngineeringLeadTechnicalPlanOutput } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { engineeringTasksIntro, estimateLabel, phaseForRole } from '@/lib/artifacts/format';
import { AnchorLink } from './anchor';
import { ANCHOR_TARGET, Criteria, type DocSectionSpec, listSection, MUTED_LABEL, NoneListed, PROSE, TextList } from './document';
import { LabelledList, type RefContext, RefList } from './ref-list';

type Plan = EngineeringLeadTechnicalPlanOutput;
type EngineeringTask = Plan['engineeringTasks'][number];

const engAnchor = (key: string) => `eng-${key}`;

function Architecture({ architecture }: { architecture: Plan['architecture'] }) {
  return (
    <div className="grid gap-5">
      <p className={PROSE}>{architecture.overview}</p>
      <div className="grid gap-2">
        <h3 className="text-base font-semibold">Components ({architecture.components.length})</h3>
        {architecture.components.length === 0 ? (
          <NoneListed />
        ) : (
          <Table containerLabel="Components">
            <TableHeader>
              <TableRow>
                <TableHead>Component</TableHead>
                <TableHead>Responsibility</TableHead>
                <TableHead className="hidden sm:table-cell">Technology</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {architecture.components.map((component, index) => (
                <TableRow key={index}>
                  <TableRowHeader className="align-top [overflow-wrap:anywhere]">
                    <span className="grid gap-0.5">
                      <span className="font-medium">{component.name}</span>
                      <span className="text-xs text-muted-foreground sm:hidden">{component.technology}</span>
                    </span>
                  </TableRowHeader>
                  <TableCell className={`min-w-40 align-top ${PROSE}`}>{component.responsibility}</TableCell>
                  <TableCell className="hidden align-top [overflow-wrap:anywhere] sm:table-cell">{component.technology}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <div className="grid gap-2">
        <h3 className="text-base font-semibold">Data model ({architecture.dataModel.length})</h3>
        {architecture.dataModel.length === 0 ? (
          <NoneListed />
        ) : (
          architecture.dataModel.map((entity, index) => (
            <div key={index} className="grid gap-1">
              <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{entity.entity}</h4>
              {entity.fields.length > 0 ? (
                <ul aria-label={`Fields of ${entity.entity}`} className="grid list-disc gap-0.5 pl-5 font-mono text-xs">
                  {entity.fields.map((field, f) => (
                    <li key={f} className="[overflow-wrap:anywhere]">
                      {field}
                    </li>
                  ))}
                </ul>
              ) : null}
              {entity.notes ? (
                <div className="grid gap-0.5">
                  <p className={MUTED_LABEL}>Notes</p>
                  <p className={PROSE}>{entity.notes}</p>
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
      <div className="grid gap-2">
        <h3 className="text-base font-semibold">Integrations ({architecture.integrations.length})</h3>
        {architecture.integrations.length === 0 ? <NoneListed /> : <TextList items={architecture.integrations} />}
      </div>
    </div>
  );
}

function Decisions({ decisions }: { decisions: Plan['decisions'] }) {
  if (decisions.length === 0) return <NoneListed />;
  return (
    <ol className="grid gap-4">
      {decisions.map((decision, index) => (
        <li key={index}>
          <article aria-labelledby={`decision-${index}`} className="grid max-w-prose gap-2">
            <h3 id={`decision-${index}`} className="text-base font-semibold [overflow-wrap:anywhere]">
              {decision.title}
            </h3>
            <dl className="grid gap-2 text-sm">
              <div className="grid gap-0.5">
                <dt className={MUTED_LABEL}>Choice</dt>
                <dd className={PROSE}>{decision.choice}</dd>
              </div>
              <div className="grid gap-0.5">
                <dt className={MUTED_LABEL}>Why</dt>
                <dd className={PROSE}>{decision.rationale}</dd>
              </div>
              <div className="grid gap-0.5">
                <dt className={MUTED_LABEL}>Alternatives considered</dt>
                <dd>{decision.alternatives.length === 0 ? <NoneListed /> : <TextList items={decision.alternatives} />}</dd>
              </div>
            </dl>
          </article>
        </li>
      ))}
    </ol>
  );
}

function NonFunctional({ items }: { items: Plan['nonFunctional'] }) {
  if (items.length === 0) return <NoneListed />;
  return (
    <Table containerLabel="Non-functional approach">
      <TableHeader>
        <TableRow>
          <TableHead>Concern</TableHead>
          <TableHead>Approach</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item, index) => (
          <TableRow key={index}>
            <TableRowHeader className="align-top font-medium [overflow-wrap:anywhere]">{item.concern}</TableRowHeader>
            <TableCell className={`min-w-48 align-top ${PROSE}`}>{item.approach}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function EngineeringTaskBlock({ task, byKey, context }: { task: EngineeringTask; byKey: ReadonlyMap<string, EngineeringTask>; context: RefContext }) {
  const anchor = engAnchor(task.key);
  const phase = phaseForRole(task.role);
  return (
    <article id={anchor} tabIndex={-1} aria-labelledby={`${anchor}-heading`} className={`grid gap-2 rounded-lg border border-border p-4 ${ANCHOR_TARGET}`}>
      <h3 id={`${anchor}-heading`} className="text-base font-semibold [overflow-wrap:anywhere]">
        {task.title}
      </h3>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <span>{AGENT_ROLE_LABELS[task.role]}</span>
        <span aria-hidden="true">·</span>
        <span>{estimateLabel(task.estimate)}</span>
        {phase ? (
          <>
            <span aria-hidden="true">·</span>
            <span>Runs in Phase {phase}</span>
          </>
        ) : null}
      </p>
      <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">Key: {task.key}</p>
      <div className="grid gap-1">
        <p className={MUTED_LABEL}>Objective</p>
        <p className={PROSE}>{task.objective}</p>
      </div>
      <Criteria items={task.acceptanceCriteria} />
      <LabelledList label="Depends on:">
        {task.dependsOn.map((key) => {
          const dependency = byKey.get(key);
          return dependency ? (
            <AnchorLink key={key} targetId={engAnchor(key)} className="inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]">
              “{dependency.title}”
            </AnchorLink>
          ) : (
            <code key={key} className="text-xs">
              {key}
            </code>
          );
        })}
      </LabelledList>
      <RefList label="Traces to:" ids={task.traceIds} context={context} />
    </article>
  );
}

function EngineeringTasks({ tasks, context }: { tasks: Plan['engineeringTasks']; context: RefContext }) {
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">{engineeringTasksIntro(tasks)}</p>
      {tasks.length > 0 ? (
        <ol className="grid gap-4">
          {tasks.map((task) => (
            <li key={task.key}>
              <EngineeringTaskBlock task={task} byKey={byKey} context={context} />
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/** The Engineering Team Lead's technical plan (ux spec §4.5). "Traces to", never "trace id" (§0.3). */
export function technicalPlanSections(data: Plan, context: RefContext): DocSectionSpec[] {
  return [
    { id: 'summary', title: 'Summary', content: <p className={PROSE}>{data.summary}</p> },
    { id: 'architecture', title: 'Architecture', content: <Architecture architecture={data.architecture} /> },
    { id: 'decisions', title: 'Decisions', count: data.decisions.length, content: <Decisions decisions={data.decisions} /> },
    { id: 'non-functional', title: 'Non-functional approach', count: data.nonFunctional.length, content: <NonFunctional items={data.nonFunctional} /> },
    {
      id: 'engineering-tasks',
      title: 'Engineering tasks',
      count: data.engineeringTasks.length,
      content: <EngineeringTasks tasks={data.engineeringTasks} context={context} />,
    },
    listSection('risks', 'Risks', data.risks),
    listSection('open-questions', 'Open questions', data.openQuestions),
  ];
}
