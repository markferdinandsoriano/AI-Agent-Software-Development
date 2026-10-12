import {
  type AgentOutputSchemaId,
  type ArtifactKind,
  type BusinessAnalystRequirementsOutput,
  type BusinessAnalystRequirementsV1Output,
  type CodeChangeDelivery,
  type CodeChangeQuality,
  type EngineerCodeChangeOutput,
  type EngineeringLeadTechnicalPlanOutput,
  parseAgentOutput,
  type ProductManagerBacklogOutput,
  type QaTestPlanOutput,
  type UiUxDesignSpecOutput,
} from '@aico/shared';

/**
 * Server-side Markdown export of an artifact (REQ-23). Every agent-authored string goes through escapeMarkdownText,
 * so a downloaded file cannot render HTML, links, images or extra structure in a viewer's Markdown renderer. Only
 * the headings, labels and table scaffolding written here are Markdown.
 */

const ZERO_WIDTH_SPACE = '\u200B';

/**
 * Escapes text for any inline position (paragraph, list item, heading, table cell):
 * - Unicode format characters (\p{Cf}: bidi overrides and isolates, zero-width characters) are removed, so text cannot
 *   visually reorder or hide content (S7);
 * - whitespace (including newlines) collapses to single spaces and the ends are trimmed, so text cannot start a new
 *   block, a heading, a quote, a list item or an indented code block, or split a table row;
 * - `&`, `<` and `>` become entities (no HTML, no `<autolink>`, no entity tricks);
 * - Markdown syntax characters are backslash-escaped: `\ ` * _ { } [ ] ( ) # + ! | ~`;
 * - a leading `-`, `+`, `=` or `1.` cannot open a list, a setext heading or a thematic break;
 * - bare autolinks (`scheme://`, `www.`, `user@host`) are broken with a zero-width space.
 */
export function escapeMarkdownText(value: string): string {
  let text = value.replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
  text = text
    .replace(/([a-z][a-z0-9+.-]*):\/\//gi, `$1:${ZERO_WIDTH_SPACE}//`)
    .replace(/\bwww\./gi, `www${ZERO_WIDTH_SPACE}.`)
    .replace(/@/g, `@${ZERO_WIDTH_SPACE}`);
  text = text.replace(/[\\`*_{}[\]()#+!|~]/g, '\\$&');
  text = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  text = text.replace(/^([-=])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2');
  return text;
}

const e = escapeMarkdownText;

function list(items: readonly string[]): string[] {
  return items.length === 0 ? ['_None._'] : items.map((item) => `- ${e(item)}`);
}

function table(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
  if (rows.length === 0) return ['_None._'];
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map((cell) => e(cell) || ' ').join(' | ')} |`),
  ];
}

function section(title: string, body: string[]): string[] {
  return [`## ${title}`, '', ...body, ''];
}

const KIND_LABELS: Record<ArtifactKind, string> = {
  requirements: 'Requirements specification',
  backlog: 'Product backlog',
  technical_plan: 'Technical plan',
  test_plan: 'Test plan',
  design_spec: 'Design specification',
  code_change: 'Code change',
};

function designSpec(doc: UiUxDesignSpecOutput): string[] {
  return [
    ...section('Summary', [e(doc.summary)]),
    ...section('Principles', list(doc.principles)),
    ...section(
      'Screens',
      doc.screens.flatMap((screen) => [
        `### ${e(screen.id)}: ${e(screen.name)}`,
        '',
        `Purpose: ${e(screen.purpose)}`,
        '',
        `Layout: ${e(screen.layout)}`,
        '',
        `Stories: ${screen.storyIds.length === 0 ? '_None._' : e(screen.storyIds.join(', '))}`,
        '',
        'Components:',
        '',
        ...list(screen.components),
        '',
        'States:',
        '',
        ...list(screen.states),
        '',
      ]),
    ),
    ...section('Components', table(['Name', 'Purpose', 'Variants'], doc.components.map((c) => [c.name, c.purpose, c.variants.join(', ')]))),
    ...section('Accessibility', list(doc.accessibility)),
    ...section('Open questions', list(doc.openQuestions)),
  ];
}

function codeChange(
  doc: EngineerCodeChangeOutput,
  delivery: CodeChangeDelivery | null,
  extra: { noChange: { rationale: string } | null; quality: CodeChangeQuality | null } = { noChange: null, quality: null },
): string[] {
  return [
    ...section('Summary', [e(doc.summary)]),
    ...section('Approach', [e(doc.approach)]),
    ...section('Tests added', list(doc.testsAdded)),
    ...section('Follow-ups', list(doc.followUps)),
    // Phase 5 (ADR 0014): a SECURITY or QA result with no change; no pull request.
    ...(extra.noChange ? section('No change needed', [e(extra.noChange.rationale), '', '_No pull request was opened._']) : []),
    ...(extra.quality
      ? section('Quality gate', [
          `- Remediation rounds: ${extra.quality.rounds}`,
          `- Defects: ${extra.quality.defectCounts.open} open, ${extra.quality.defectCounts.fixed} fixed, ${extra.quality.defectCounts.accepted} accepted`,
          '',
          ...table(['Gate', 'Status'], extra.quality.gates.map((g) => [g.gate, g.status])),
        ])
      : []),
    ...(delivery
      ? section('Delivery', [
          `- Pull request: #${delivery.pullRequestNumber}`,
          `- Branch: ${e(delivery.branch)}`,
          `- Merged as: ${delivery.mergedSha}`,
          '',
          ...table(
            ['File', 'Change', 'Added', 'Deleted'],
            delivery.files.map((f) => [f.path, f.change, f.binary ? 'binary' : String(f.additions), f.binary ? 'binary' : String(f.deletions)]),
          ),
        ])
      : []),
  ];
}

/** The QA test plan (Phase 5): cases grouped by task key, in first-seen order. */
function testPlan(doc: QaTestPlanOutput): string[] {
  const keys: string[] = [];
  for (const c of doc.testCases) for (const key of c.taskKeys) if (!keys.includes(key)) keys.push(key);
  return [
    ...section('Summary', [e(doc.summary)]),
    ...section('Strategy', [e(doc.strategy)]),
    ...section(
      'Test cases by task',
      keys.flatMap((key) => [
        `### ${e(key)}`,
        '',
        ...doc.testCases
          .filter((c) => c.taskKeys.includes(key))
          .flatMap((c) => [
            `#### ${e(c.id)}: ${e(c.title)}`,
            '',
            `Type: ${e(c.type)} · Traces to: ${e(c.traceIds.join(', '))}`,
            '',
            'Preconditions:',
            '',
            ...list(c.preconditions),
            '',
            'Steps:',
            '',
            ...list(c.steps),
            '',
            `Expected: ${e(c.expected)}`,
            '',
          ]),
      ]),
    ),
    ...section('Risks', list(doc.risks)),
    ...section('Out of scope', list(doc.outOfScope)),
  ];
}

function requirementsV2(doc: BusinessAnalystRequirementsOutput): string[] {
  return [
    ...section('Summary', [e(doc.summary)]),
    ...section(
      'User stories',
      doc.userStories.length === 0
        ? ['_None._']
        : doc.userStories.flatMap((story) => [
            `### ${e(story.id)}`,
            '',
            `As a ${e(story.asA)}, I want ${e(story.iWant)}, so that ${e(story.soThat)}.`,
            '',
            'Acceptance criteria:',
            '',
            ...list(story.acceptanceCriteria),
            '',
          ]),
    ),
    ...section('Functional requirements', table(['ID', 'Priority', 'Statement'], doc.functionalRequirements.map((r) => [r.id, r.priority, r.statement]))),
    ...section('Non-functional requirements', table(['ID', 'Statement'], doc.nonFunctionalRequirements.map((r) => [r.id, r.statement]))),
    ...section('Assumptions', list(doc.assumptions)),
    ...section('Open questions', list(doc.openQuestions)),
  ];
}

function requirementsV1(doc: BusinessAnalystRequirementsV1Output): string[] {
  return [
    ...section('Summary', [e(doc.summary)]),
    ...section(
      'User stories',
      doc.userStories.length === 0
        ? ['_None._']
        : doc.userStories.flatMap((story, i) => [
            `### Story ${i + 1}`,
            '',
            `As a ${e(story.asA)}, I want ${e(story.iWant)}, so that ${e(story.soThat)}.`,
            '',
            'Acceptance criteria:',
            '',
            ...list(story.acceptanceCriteria),
            '',
          ]),
    ),
    ...section('Functional requirements', table(['ID', 'Priority', 'Statement'], doc.functionalRequirements.map((r) => [r.id, r.priority, r.statement]))),
    ...section('Non-functional requirements', list(doc.nonFunctionalRequirements)),
    ...section('Assumptions', list(doc.assumptions)),
    ...section('Open questions', list(doc.openQuestions)),
  ];
}

function backlog(doc: ProductManagerBacklogOutput): string[] {
  return [
    ...section('Summary', [e(doc.summary)]),
    ...section(
      'Epics',
      doc.epics.length === 0
        ? ['_None._']
        : doc.epics.flatMap((epic) => [
            `### ${e(epic.id)}: ${e(epic.title)}`,
            '',
            `Goal: ${e(epic.goal)}`,
            '',
            `Requirements: ${epic.requirementIds.length === 0 ? 'none' : e(epic.requirementIds.join(', '))}`,
            '',
            ...table(
              ['ID', 'Title', 'Priority', 'Estimate', 'Requirements'],
              epic.stories.map((story) => [story.id, story.title, story.priority, story.estimate, story.requirementIds.join(', ')]),
            ),
            '',
            ...epic.stories.flatMap((story) => [
              `#### ${e(story.id)}: ${e(story.title)}`,
              '',
              `As a ${e(story.asA)}, I want ${e(story.iWant)}, so that ${e(story.soThat)}.`,
              '',
              'Acceptance criteria:',
              '',
              ...list(story.acceptanceCriteria),
              '',
            ]),
          ]),
    ),
    ...section('Release plan', doc.releasePlan.length === 0 ? ['_None._'] : doc.releasePlan.map((r) => `- ${e(r.name)}: ${e(r.storyIds.join(', '))}`)),
    ...section('Risks', list(doc.risks)),
    ...section('Assumptions', list(doc.assumptions)),
    ...section('Open questions', list(doc.openQuestions)),
  ];
}

function technicalPlan(doc: EngineeringLeadTechnicalPlanOutput): string[] {
  return [
    ...section('Summary', [e(doc.summary)]),
    '## Architecture',
    '',
    e(doc.architecture.overview),
    '',
    '### Components',
    '',
    ...table(['Name', 'Responsibility', 'Technology'], doc.architecture.components.map((c) => [c.name, c.responsibility, c.technology])),
    '',
    '### Data model',
    '',
    ...table(['Entity', 'Fields', 'Notes'], doc.architecture.dataModel.map((d) => [d.entity, d.fields.join(', '), d.notes])),
    '',
    '### Integrations',
    '',
    ...list(doc.architecture.integrations),
    '',
    ...section(
      'Decisions',
      doc.decisions.length === 0
        ? ['_None._']
        : doc.decisions.flatMap((d) => [
            `### ${e(d.title)}`,
            '',
            `Choice: ${e(d.choice)}`,
            '',
            `Rationale: ${e(d.rationale)}`,
            '',
            'Alternatives:',
            '',
            ...list(d.alternatives),
            '',
          ]),
    ),
    ...section('Non-functional approach', table(['Concern', 'Approach'], doc.nonFunctional.map((n) => [n.concern, n.approach]))),
    ...section('Engineering tasks', [
      ...table(
        ['Key', 'Role', 'Title', 'Estimate', 'Depends on', 'Traces to'],
        doc.engineeringTasks.map((t) => [t.key, t.role, t.title, t.estimate, t.dependsOn.join(', '), t.traceIds.join(', ')]),
      ),
      '',
      ...doc.engineeringTasks.flatMap((t) => [`### ${e(t.key)}: ${e(t.title)}`, '', e(t.objective), '', 'Acceptance criteria:', '', ...list(t.acceptanceCriteria), '']),
    ]),
    ...section('Risks', list(doc.risks)),
    ...section('Open questions', list(doc.openQuestions)),
  ];
}

export interface MarkdownMeta {
  kind: ArtifactKind;
  version: number;
  title: string;
  projectName: string;
  schemaId: AgentOutputSchemaId;
  createdAt: string;
  sha256: string;
}

/** The whole document. Rendered on demand from the verified JSON; never stored (ADR 0009). */
export function renderArtifactMarkdown(meta: MarkdownMeta, content: unknown): string {
  const header = [
    `# ${e(meta.title)}`,
    '',
    `- Document: ${KIND_LABELS[meta.kind]}`,
    `- Version: ${meta.version}`,
    `- Project: ${e(meta.projectName)}`,
    `- Created: ${meta.createdAt}`,
    `- SHA-256: ${meta.sha256}`,
    '',
    '> AI-generated, review before use.',
    '',
  ];
  const parsed = parseAgentOutput(meta.schemaId, content);
  let body: string[];
  if (!parsed) body = ['_The stored content does not match a known document format._'];
  else if (parsed.schemaId === 'business_analyst.requirements') body = parsed.version === 2 ? requirementsV2(parsed.data) : requirementsV1(parsed.data);
  else if (parsed.schemaId === 'product_manager.backlog') body = backlog(parsed.data);
  else if (parsed.schemaId === 'engineering_lead.technical_plan') body = technicalPlan(parsed.data);
  else if (parsed.schemaId === 'ui_ux.design_spec') body = designSpec(parsed.data);
  else if (parsed.schemaId === 'engineer.code_change') body = codeChange(parsed.data, parsed.delivery, { noChange: parsed.noChange ?? null, quality: parsed.quality ?? null });
  else if (parsed.schemaId === 'qa.test_plan') body = testPlan(parsed.data);
  else body = ['_The stored content does not match a known document format._'];
  return `${[...header, ...body].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}
