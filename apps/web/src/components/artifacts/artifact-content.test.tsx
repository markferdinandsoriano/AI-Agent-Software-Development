import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ArtifactContent } from './artifact-content';

const reqId = '0190a000-0000-7000-8000-0000000000a1';
const backlogId = '0190a000-0000-7000-8000-0000000000a2';
const requirementsRef = { id: reqId, kind: 'requirements' as const, version: 1, title: 'Specify requirements' };
const backlogRef = { id: backlogId, kind: 'backlog' as const, version: 1, title: 'Plan the backlog' };

const requirements = {
  summary: 'A minimal first release <b>bold</b>.',
  userStories: [
    { id: 'US-1', asA: 'project owner', iWant: 'to submit a brief', soThat: 'work starts', acceptanceCriteria: ['A brief can be submitted.'] },
    { id: 'US-2', asA: 'owner', iWant: '[x](javascript:alert(1))', soThat: 'https://evil.example', acceptanceCriteria: ['| --- |'] },
  ],
  functionalRequirements: [{ id: 'FR-1', statement: 'Store each brief.', priority: 'must' }],
  nonFunctionalRequirements: [{ id: 'NFR-1', statement: 'Pages meet WCAG 2.2 AA.' }],
  assumptions: [],
  openQuestions: ['Which integrations first?'],
};

const backlog = {
  summary: 'One epic.',
  epics: [
    {
      id: 'EP-1',
      title: 'Brief to status',
      goal: 'An owner follows progress.',
      requirementIds: ['US-1', 'US-2'],
      stories: [
        { id: 'ST-1', title: 'Submit a brief', asA: 'owner', iWant: 'to submit', soThat: 'work starts', acceptanceCriteria: ['Saved.'], priority: 'must', estimate: 's', requirementIds: ['US-1', 'FR-1'] },
        { id: 'ST-2', title: 'Follow status', asA: 'owner', iWant: 'to follow', soThat: 'I know', acceptanceCriteria: ['Live.'], priority: 'wont', estimate: 'xl', requirementIds: ['NFR-1'] },
      ],
    },
  ],
  releasePlan: [{ name: 'First release', storyIds: ['ST-1', 'ST-2'] }],
  risks: ['Realtime may be needed.'],
  assumptions: [],
  openQuestions: [],
};

const plan = {
  summary: 'A web app over an API.',
  architecture: {
    overview: 'Server-rendered web app.',
    components: [{ name: 'Web app', responsibility: 'Pages', technology: 'Next.js' }],
    dataModel: [{ entity: 'Brief', fields: ['id', 'text'], notes: '' }],
    integrations: [],
  },
  decisions: [{ title: 'Database', choice: 'PostgreSQL', rationale: 'Transactions.', alternatives: [] }],
  nonFunctional: [{ concern: 'Accessibility', approach: 'axe on every page.' }],
  engineeringTasks: [
    { key: 'design-ui', role: 'UI_UX', title: 'Design the pages', objective: 'Layouts.', acceptanceCriteria: ['Phone and desktop.'], traceIds: ['US-1'], estimate: 's', dependsOn: [] },
    { key: 'web', role: 'FRONTEND', title: 'Build the pages', objective: 'Implement.', acceptanceCriteria: ['Works.'], traceIds: ['ST-1', 'FR-1'], estimate: 'm', dependsOn: ['design-ui'] },
    { key: 'qa', role: 'QA', title: 'Test it', objective: 'Cover.', acceptanceCriteria: ['Green.'], traceIds: ['NFR-1'], estimate: 'm', dependsOn: ['web'] },
  ],
  risks: [],
  openQuestions: [],
};

describe('ArtifactContent: requirements', () => {
  it('renders sections with counts, anchored stories and FR/NFR tables, and a section nav', () => {
    render(<ArtifactContent schemaId="business_analyst.requirements" content={requirements} selfKind="requirements" inputs={[]} />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Summary',
      'User stories (2)',
      'Functional requirements (1)',
      'Non-functional requirements (1)',
      'Assumptions (0)',
      'Open questions (1)',
    ]);
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).getByRole('link', { name: 'User stories (2)' })).toHaveAttribute('href', '#section-user-stories');
    const story = document.getElementById('US-1');
    expect(story?.tagName).toBe('ARTICLE');
    expect(story).toHaveAttribute('tabindex', '-1');
    expect(within(story!).getByRole('heading', { level: 3, name: 'US-1' })).toBeInTheDocument();
    expect(within(story!).getByText('As a project owner, I want to submit a brief, so that work starts.')).toBeInTheDocument();
    const fr = screen.getByRole('region', { name: 'Functional requirements' });
    expect(within(fr).getByRole('rowheader', { name: /FR-1/ })).toHaveAttribute('id', 'FR-1');
    expect(within(fr).getAllByText('Must').length).toBeGreaterThan(0);
    expect(within(screen.getByRole('region', { name: 'Non-functional requirements' })).getByRole('rowheader', { name: 'NFR-1' })).toHaveAttribute('id', 'NFR-1');
    expect(screen.getByText('None listed.')).toBeInTheDocument();
  });

  it('shows agent text literally: no HTML, no Markdown, no links', () => {
    render(<ArtifactContent schemaId="business_analyst.requirements" content={requirements} selfKind="requirements" inputs={[]} />);
    expect(screen.getByText('A minimal first release <b>bold</b>.')).toBeInTheDocument();
    expect(screen.getByText('As a owner, I want [x](javascript:alert(1)), so that https://evil.example.')).toBeInTheDocument();
    expect(screen.getByText('| --- |')).toBeInTheDocument();
    expect(document.querySelector('b')).toBeNull();
    expect(screen.queryAllByRole('link').every((link) => link.getAttribute('href')?.startsWith('#section-'))).toBe(true);
  });

  it('renders a v1 output without ids or anchors', () => {
    const v1 = {
      summary: 'Old.',
      userStories: [{ asA: 'owner', iWant: 'x', soThat: 'y', acceptanceCriteria: ['z'] }],
      functionalRequirements: [{ id: 'REQ 1', statement: 'Old FR.', priority: 'should' }],
      nonFunctionalRequirements: ['Fast.'],
      assumptions: [],
      openQuestions: [],
    };
    render(<ArtifactContent schemaId="business_analyst.requirements" content={v1} selfKind="requirements" inputs={[]} />);
    expect(screen.getByText('As a owner, I want x, so that y.')).toBeInTheDocument();
    expect(screen.getByText('Fast.')).toBeInTheDocument();
    expect(screen.getByText('REQ 1')).not.toHaveAttribute('id');
    expect(screen.queryByRole('region', { name: 'Document content as text' })).not.toBeInTheDocument();
  });
});

describe('ArtifactContent: backlog', () => {
  it('renders epics with stories, priorities, estimates, cross-references and the release plan', () => {
    render(<ArtifactContent schemaId="product_manager.backlog" content={backlog} selfKind="backlog" inputs={[requirementsRef]} />);
    expect(screen.getByText('1 epic and 2 stories: 1 must, 0 should, 0 could, 1 won’t.')).toBeInTheDocument();
    const epic = document.getElementById('EP-1')!;
    expect(within(epic).getByRole('heading', { level: 3, name: 'EP-1 · Brief to status' })).toBeInTheDocument();
    const story = document.getElementById('ST-2')!;
    expect(within(story).getByRole('heading', { level: 4, name: 'ST-2 · Follow status' })).toBeInTheDocument();
    expect(within(story).getByText('Won’t')).toBeInTheDocument();
    expect(within(story).getByText('Estimate: XL')).toBeInTheDocument();
    expect(within(story).getByRole('list', { name: 'Covers:' })).toBeInTheDocument();
    expect(within(story).getByRole('link', { name: 'NFR-1' })).toHaveAttribute('href', `/artifacts/${reqId}#NFR-1`);
    const release = screen.getByRole('heading', { level: 3, name: 'First release' }).closest('li')!;
    expect(within(release).getByRole('link', { name: 'ST-1' })).toHaveAttribute('href', '#ST-1');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Summary',
      'Epics (1)',
      'Release plan (1)',
      'Risks (1)',
      'Assumptions (0)',
      'Open questions (0)',
    ]);
  });

  it('shows references as plain text when the requirements artifact is unknown', () => {
    render(<ArtifactContent schemaId="product_manager.backlog" content={backlog} selfKind="backlog" inputs={[]} />);
    const story = document.getElementById('ST-1')!;
    expect(within(story).queryByRole('link', { name: 'US-1' })).not.toBeInTheDocument();
    expect(within(story).getByText('US-1')).toBeInTheDocument();
  });
});

describe('ArtifactContent: technical plan', () => {
  it('renders architecture, decisions, NFR approach and engineering tasks with dependencies and traces', () => {
    render(<ArtifactContent schemaId="engineering_lead.technical_plan" content={plan} selfKind="technical_plan" inputs={[requirementsRef, backlogRef]} />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Summary',
      'Architecture',
      'Decisions (1)',
      'Non-functional approach (1)',
      'Engineering tasks (3)',
      'Risks (0)',
      'Open questions (0)',
    ]);
    expect(screen.getByRole('region', { name: 'Components' })).toHaveTextContent('Next.js');
    expect(screen.getByRole('heading', { level: 4, name: 'Brief' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Non-functional approach' })).toHaveTextContent('axe on every page.');
    expect(
      screen.getByText('3 engineering tasks: 1 UI/UX, 1 frontend and 1 QA.'),
    ).toBeInTheDocument();
    const web = document.getElementById('eng-web')!;
    expect(web).toHaveAttribute('tabindex', '-1');
    expect(within(web).getByText('Frontend Developer')).toBeInTheDocument();
    expect(within(web).getByText('Estimate: M')).toBeInTheDocument();
    expect(within(web).queryByText(/Runs in Phase/)).not.toBeInTheDocument();
    expect(within(web).getByText('Key: web')).toBeInTheDocument();
    expect(within(web).getByRole('link', { name: '“Design the pages”' })).toHaveAttribute('href', '#eng-design-ui');
    expect(within(web).getByRole('link', { name: 'ST-1' })).toHaveAttribute('href', `/artifacts/${backlogId}#ST-1`);
    expect(within(web).getByRole('link', { name: 'FR-1' })).toHaveAttribute('href', `/artifacts/${reqId}#FR-1`);
    expect(screen.queryByText(/trace id/i)).not.toBeInTheDocument();
  });
});

describe('ArtifactContent: fallback', () => {
  it('shows content that fails the parse as text in a focusable region', () => {
    render(<ArtifactContent schemaId="product_manager.backlog" content={{ nope: true }} selfKind="backlog" inputs={[]} />);
    expect(screen.getByText('This document can’t be shown in a structured form, so it’s shown as text.')).toBeInTheDocument();
    const region = screen.getByRole('region', { name: 'Document content as text' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toHaveTextContent('"nope": true');
  });
});

describe('ArtifactContent: design spec (Phase 4 ux §11.2)', () => {
  const spec = {
    summary: 'Two responsive pages <i>now</i>.',
    principles: ['One primary action per screen.'],
    screens: [
      {
        id: 'SC-1',
        name: 'Submit a brief',
        purpose: 'Let the owner describe the work.',
        layout: 'Single column\nwith a form.',
        components: ['Text area', 'Status label'],
        states: ['Empty', 'Submitting'],
        storyIds: ['ST-1', 'ST-9'],
      },
    ],
    components: [
      { name: 'Status label', purpose: 'Shows a status as text.', variants: ['pending', 'done'] },
      { name: 'Card', purpose: 'Groups content.', variants: [] },
    ],
    accessibility: ['Every input has a visible label.'],
    openQuestions: [],
  };

  it('renders screens with anchors, linked components and stories, the components table and empty lists', () => {
    const { container } = render(<ArtifactContent schemaId="ui_ux.design_spec" content={spec} selfKind="design_spec" inputs={[backlogRef]} />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Summary',
      'Principles (1)',
      'Screens (1)',
      'Components (2)',
      'Accessibility (1)',
      'Open questions (0)',
    ]);
    expect(container.querySelector('i')).toBeNull();
    const screenBlock = document.getElementById('SC-1')!;
    expect(screenBlock).toHaveAttribute('tabindex', '-1');
    expect(within(screenBlock).getByRole('heading', { level: 3 })).toHaveTextContent('SC-1 · Submit a brief');
    expect(within(screenBlock).getByRole('link', { name: 'Status label' })).toHaveAttribute('href', '#component-0');
    expect(within(screenBlock).queryByRole('link', { name: 'Text area' })).not.toBeInTheDocument();
    expect(within(screenBlock).getByRole('link', { name: 'ST-1' })).toHaveAttribute('href', `/artifacts/${backlogId}#ST-1`);
    const table = screen.getByRole('region', { name: 'Components' });
    expect(document.getElementById('component-0')).toHaveTextContent('Status label');
    expect(table).toHaveTextContent('pending, done');
    expect(table).toHaveTextContent('—');
    expect(screen.getByText('None listed.')).toBeInTheDocument();
  });
});

describe('ArtifactContent: code change (Phase 4 ux §11.3)', () => {
  it('renders the agent’s account and the files changed from the delivery record', () => {
    const content = {
      summary: 'Added the briefs endpoint.',
      approach: 'A Fastify route.',
      testsAdded: ['api/src/briefs.test.ts'],
      followUps: ['Paginate briefs.'],
      delivery: {
        pullRequestNumber: 2,
        branch: 'task/api-1',
        mergedSha: 'a'.repeat(40),
        files: [{ path: 'api/src/briefs.ts', change: 'added', additions: 20, deletions: 0, bytes: 400, binary: false }],
      },
    };
    render(<ArtifactContent schemaId="engineer.code_change" content={content} selfKind="code_change" inputs={[]} />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Summary', 'Approach', 'Tests added (1)', 'Files changed (1)', 'Follow-ups (1)']);
    expect(screen.getByText('api/src/briefs.test.ts')).toBeInTheDocument();
    expect(screen.getByText('1 file · 20 lines added · 0 lines removed. Counted by the system from the commit, not reported by the agent.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Files changed' })).toHaveTextContent('api/src/briefs.ts');
  });
});

describe('ArtifactContent: Phase 5 (ux §12.2–12.3)', () => {
  const testPlan = {
    summary: 'Cover the briefs flow.',
    strategy: 'Unit tests for the API, one manual check.',
    testCases: [
      { id: 'TC-1', title: 'Saves a brief', type: 'unit', traceIds: ['FR-1'], taskKeys: ['api'], preconditions: [], steps: ['POST a brief.'], expected: 'Stored.' },
      { id: 'TC-2', title: 'Shows the brief <i>page</i>', type: 'integration', traceIds: ['ST-1', 'US-9'], taskKeys: ['web', 'api'], preconditions: ['Signed in.'], steps: ['Open the page.'], expected: 'Listed.' },
    ],
    risks: [],
    outOfScope: ['Load testing.'],
  };

  it('groups test cases by task in the technical plan’s order, once each, with “Also covers” links and resolved traces', () => {
    const { container } = render(
      <ArtifactContent
        schemaId="qa.test_plan"
        content={testPlan}
        selfKind="test_plan"
        inputs={[requirementsRef, backlogRef]}
        planTasks={[
          { key: 'web', title: 'Build the pages' },
          { key: 'api', title: 'Build the API' },
        ]}
      />,
    );
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Summary', 'Strategy', 'Test cases (2)', 'Risks (0)', 'Out of scope (1)']);
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Build the pages · web', 'Build the API · api']);
    const web = document.getElementById('tasks-web')!.closest('section')!;
    expect(within(web).getByRole('article')).toHaveAttribute('id', 'TC-2');
    const api = document.getElementById('tasks-api')!.closest('section')!;
    expect(within(api).getAllByRole('article')).toHaveLength(1);
    expect(within(api).getByRole('link', { name: 'TC-2' })).toHaveAttribute('href', '#TC-2');
    expect(document.getElementById('TC-2')).toHaveTextContent('TypeIntegration');
    expect(within(document.getElementById('TC-2')!).getByRole('link', { name: 'ST-1' })).toHaveAttribute('href', `/artifacts/${backlogId}#ST-1`);
    expect(within(document.getElementById('TC-2')!).getByText('US-9')).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Test cases by task' })).getByRole('link', { name: 'Build the pages (1)' })).toHaveAttribute('href', '#tasks-web');
    expect(container.querySelector('i')).toBeNull();
  });

  it('shows the quality record of a merged change, and the reason when no change was needed', () => {
    const delivered = {
      summary: 'Added the endpoint.',
      approach: 'A route.',
      testsAdded: [],
      followUps: [],
      delivery: { pullRequestNumber: 2, branch: 'task/api-1', mergedSha: 'a'.repeat(40), files: [] },
      quality: {
        rounds: 1,
        gates: [
          { gate: 'qa_review', status: 'passed' },
          { gate: 'install', status: 'passed' },
          { gate: 'lint', status: 'skipped' },
        ],
        reviewIds: ['0190a000-0000-7000-8000-0000000000c1'],
        defectCounts: { open: 1, fixed: 2, accepted: 0 },
      },
    };
    const { unmount } = render(
      <ArtifactContent schemaId="engineer.code_change" content={delivered} selfKind="code_change" inputs={[]} pullRequestId="0190a000-0000-7000-8000-0000000000c2" />,
    );
    const quality = screen.getByRole('region', { name: 'Quality' });
    expect(quality).toHaveTextContent('Fix rounds: 1.Defects: 1 open, 2 fixed, 0 accepted.');
    expect(within(quality).getByRole('list', { name: 'Gate results' }).textContent).toBe('Install: passedLint: skippedQA review: passed');
    expect(within(quality).getByRole('link', { name: 'Review 1 of 1' })).toHaveAttribute('href', '/pull-requests/0190a000-0000-7000-8000-0000000000c2#review-0190a000-0000-7000-8000-0000000000c1');
    unmount();
    const noChange = {
      summary: 'Looked at auth.',
      approach: 'Read the code.',
      testsAdded: [],
      followUps: [],
      delivery: null,
      noChange: { rationale: 'Every route already checks the session, so no hardening was needed here.' },
    };
    render(<ArtifactContent schemaId="engineer.code_change" content={noChange} selfKind="code_change" inputs={[]} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Why no change was needed' })).toBeInTheDocument();
    expect(document.getElementById('no-change')).toHaveTextContent('This is the agent’s own reasoning. No pull request was opened, so no scan or review ran.');
    expect(screen.getByText('No files were changed.')).toBeInTheDocument();
  });
});
