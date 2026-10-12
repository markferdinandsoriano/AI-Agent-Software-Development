import { describe, expect, it } from 'vitest';
import { FAKE_OUTPUTS } from '@aico/agent-runtime';
import { escapeMarkdownText, renderArtifactMarkdown } from './markdown.ts';

const meta = {
  kind: 'requirements' as const,
  version: 1,
  title: 'Specify requirements',
  projectName: 'Todo',
  schemaId: 'business_analyst.requirements' as const,
  createdAt: '2026-10-10T00:00:00.000Z',
  sha256: 'a'.repeat(64),
};

describe('escapeMarkdownText (REQ-23)', () => {
  it('makes HTML, links, images, emphasis, code, tables and headings inert', () => {
    const out = escapeMarkdownText('<b>bold</b> & [a](javascript:x) ![i](http://e/x.png) *em* _u_ `code` | cell | ~~s~~');
    expect(out).not.toMatch(/<b>|<\/b>/);
    expect(out).toContain('&lt;b&gt;bold&lt;/b&gt; &amp;');
    expect(out).toContain('\\[a\\]\\(javascript:x\\)');
    expect(out).toContain('\\!\\[i\\]');
    expect(out).toContain('\\*em\\* \\_u\\_ \\`code\\` \\| cell \\| \\~\\~s\\~\\~');
  });

  it('breaks bare autolinks and collapses newlines so text cannot start a block', () => {
    const out = escapeMarkdownText('see https://evil.example and www.evil.example or a@evil.example\n# Heading\n> quote\n- item\n1. one\n    code');
    expect(out).not.toMatch(/https:\/\//);
    expect(out).not.toMatch(/www\./);
    expect(out).not.toMatch(/a@evil/);
    expect(out).not.toContain('\n');
    expect(escapeMarkdownText('# Heading')).toBe('\\# Heading');
    expect(escapeMarkdownText('- item')).toBe('\\- item');
    expect(escapeMarkdownText('+ item')).toBe('\\+ item');
    expect(escapeMarkdownText('1. one')).toBe('1\\. one');
    expect(escapeMarkdownText('---')).toBe('\\---');
    expect(escapeMarkdownText('===')).toBe('\\===');
    expect(escapeMarkdownText('    code')).toBe('code');
    expect(escapeMarkdownText('back\\slash')).toBe('back\\\\slash');
    expect(escapeMarkdownText('&amp;')).toBe('&amp;amp;');
  });

  it('strips Unicode format characters such as bidi overrides (S7)', () => {
    const out = escapeMarkdownText('safe\u202Etxt.exe\u2066x\u2069\u200Bz\uFEFF');
    expect(out).toBe('safetxt.exexz');
    expect(out).not.toMatch(/\p{Cf}/u);
    // The defanging space added afterwards is the only format character that can appear.
    expect(escapeMarkdownText('https://x\u202E')).toBe('https:\u200B//x');
  });
});

describe('renderArtifactMarkdown', () => {
  it('renders requirements v2 with ids, tables and the caveat', () => {
    const md = renderArtifactMarkdown(meta, FAKE_OUTPUTS['business_analyst.requirements']);
    expect(md.startsWith('# Specify requirements\n')).toBe(true);
    expect(md).toContain('AI-generated, review before use');
    expect(md).toContain('### US-1');
    expect(md).toContain('| FR-1 | must | The system stores each submitted brief\\. |'.replace('\\.', '.'));
    expect(md).toContain('| NFR-1 |');
    expect(md).toContain(`SHA-256: ${'a'.repeat(64)}`);
  });

  it('renders legacy v1 requirements', () => {
    const v1 = { ...FAKE_OUTPUTS['business_analyst.requirements'], userStories: [{ asA: 'u', iWant: 'w', soThat: 's', acceptanceCriteria: ['a'] }], nonFunctionalRequirements: ['Fast'] };
    const md = renderArtifactMarkdown(meta, v1);
    expect(md).toContain('### Story 1');
    expect(md).toContain('- Fast');
  });

  it('renders the backlog and the technical plan', () => {
    const backlog = renderArtifactMarkdown({ ...meta, kind: 'backlog', schemaId: 'product_manager.backlog' }, FAKE_OUTPUTS['product_manager.backlog']);
    expect(backlog).toContain('### EP-1');
    expect(backlog).toContain('| ST-1 | Submit a brief | must | s | US-1, FR-1 |');
    expect(backlog).toContain('## Release plan');
    const plan = renderArtifactMarkdown({ ...meta, kind: 'technical_plan', schemaId: 'engineering_lead.technical_plan' }, FAKE_OUTPUTS['engineering_lead.technical_plan']);
    expect(plan).toContain('## Engineering tasks');
    expect(plan).toContain('| web | FRONTEND | Build the web pages | m | design-ui, api | ST-1, ST-2 |');
    expect(plan).toContain('### Components');
  });

  it('keeps every agent string inert in every position (title, cells, lists, headings)', () => {
    const evil = '<script>alert(1)</script> [x](javascript:alert(1)) https://evil | --- |\n# h';
    const output = {
      ...FAKE_OUTPUTS['business_analyst.requirements'],
      summary: evil,
      functionalRequirements: [{ id: 'FR-1', statement: evil, priority: 'must' }],
      assumptions: [evil],
    };
    const md = renderArtifactMarkdown({ ...meta, title: evil, projectName: evil }, output);
    expect(md).not.toMatch(/<script>/);
    expect(md).not.toMatch(/\]\(javascript/);
    expect(md).not.toMatch(/https:\/\/evil/);
    expect(md).not.toMatch(/\n# h/);
    // A table row stays one row with the fixed column count.
    const row = md.split('\n').find((line) => line.startsWith('| FR-1'))!;
    expect(row.split(/(?<!\\)\|/).length).toBe(5);
  });

  it('says so when content matches no known schema', () => {
    expect(renderArtifactMarkdown(meta, { nope: true })).toContain('does not match a known document format');
  });

  it('renders a test plan grouped by task key, escaped (Phase 5, REQ-70)', () => {
    const plan = {
      summary: 'Plan <b>',
      strategy: 'Unit first.',
      testCases: [
        { id: 'TC-1', title: 'Saves a brief', type: 'unit', traceIds: ['FR-1'], taskKeys: ['api', 'web'], preconditions: [], steps: ['Post'], expected: 'Stored.' },
        { id: 'TC-2', title: 'Shows status [x](javascript:alert(1))', type: 'manual', traceIds: ['ST-2'], taskKeys: ['web'], preconditions: ['Logged in'], steps: ['Open'], expected: 'Shown.' },
      ],
      risks: [],
      outOfScope: ['Load testing'],
    };
    const md = renderArtifactMarkdown({ ...meta, kind: 'test_plan', schemaId: 'qa.test_plan' }, plan);
    expect(md).toContain('- Document: Test plan');
    expect(md).toContain('### api');
    expect(md).toContain('### web');
    expect(md.indexOf('### api')).toBeLessThan(md.indexOf('### web'));
    expect(md.match(/#### TC-1/g)).toHaveLength(2);
    expect(md).toContain('Traces to: FR-1');
    expect(md).not.toMatch(/<b>|\]\(javascript/);
  });

  it('renders the quality record and a no-change rationale of a code change (REQ-50, REQ-70)', () => {
    const change = { summary: 'S', approach: 'A', testsAdded: [], followUps: [] };
    const merged = renderArtifactMarkdown(
      { ...meta, kind: 'code_change', schemaId: 'engineer.code_change' },
      {
        ...change,
        delivery: { pullRequestNumber: 3, branch: 'task/api-1', mergedSha: 'a'.repeat(40), files: [] },
        quality: { rounds: 1, gates: [{ gate: 'security_review', status: 'passed' }], reviewIds: [], defectCounts: { open: 0, fixed: 1, accepted: 0 } },
      },
    );
    expect(merged).toContain('## Quality gate');
    expect(merged).toContain('- Remediation rounds: 1');
    expect(merged).toContain('| security\\_review | passed |');
    const none = renderArtifactMarkdown(
      { ...meta, kind: 'code_change', schemaId: 'engineer.code_change' },
      { ...change, noChangeRationale: 'x'.repeat(40), delivery: null, noChange: { rationale: 'The input is already validated by the framework.' } },
    );
    expect(none).toContain('## No change needed');
    expect(none).toContain('No pull request was opened');
    expect(none).not.toContain('## Delivery');
  });
});
