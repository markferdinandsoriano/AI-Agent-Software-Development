import { describe, expect, it } from 'vitest';
import { AGENT_OUTPUT_SCHEMAS, findOutputAcceptanceIssues } from '@aico/shared';
import { assemblePrompt, systemPromptFor } from './prompt.ts';
import { FakeTransport, parseFakeScenarios } from './transports/fake.ts';
import type { TaskHandoff } from './types.ts';

/** Phase 6 release reviews in the runtime (REQ-53, REQ-125): contracts, fake fixtures and scenario knobs. */
function handoff(schemaId: 'security.release_review' | 'qa.release_verification', inputs: Record<string, unknown>): TaskHandoff {
  return {
    handoffId: 'h',
    organizationId: 'o',
    projectId: 'p',
    taskId: 't',
    fromAgentId: null,
    toAgentId: 'a',
    agentConfigVersionId: 'v',
    objective: 'Review the release.',
    context: { summary: 'Release v0.1.0-rc.1', artifactRefs: [] },
    requiredInputs: inputs,
    expectedOutput: { schemaId, schemaVersion: 1 },
    acceptanceCriteria: [],
    limits: { maxIterations: 2, timeoutSeconds: 60, maxTokens: null, maxCostUsd: '0.5' },
    idempotencyKey: 'task:t',
  };
}

const inputs = (candidate: number, openDefects: { id: string }[] = []) => ({
  candidate,
  mustIds: [{ id: 'FR-1', statement: 'S' }, { id: 'ST-1', statement: 'S' }],
  traceIds: ['FR-1', 'ST-1', 'FR-2'],
  smokeTests: ['health answers GET /api/health with {"status":"ok"}'],
  testCaseIds: ['TC-1'],
  repositoryFiles: ['api/src/app.ts', 'api/src/app.test.ts', 'package.json'],
  openDefects,
});
const ctx = (openDefectIds: string[] = []) => ({
  releaseReview: {
    trackedFiles: new Map([
      ['api/src/app.ts', 10],
      ['api/src/app.test.ts', 10],
      ['package.json', 5],
    ]),
    traceIds: ['FR-1', 'ST-1', 'FR-2'],
    mustIds: ['FR-1', 'ST-1'],
    smokeTests: ['health answers GET /api/health with {"status":"ok"}'],
    testCaseIds: ['TC-1'],
    openDefectIds,
  },
});

async function call(transport: FakeTransport, schemaId: 'security.release_review' | 'qa.release_verification', data: Record<string, unknown>) {
  const result = await transport.generate({
    model: 'm',
    system: 's',
    prompt: assemblePrompt(handoff(schemaId, data)),
    outputJsonSchema: {},
    outputSchemaId: schemaId,
    maxBudgetUsd: '0.5',
    timeoutMs: 1000,
    signal: new AbortController().signal,
    workspace: { dir: '/tmp/rv', mode: 'read' },
  });
  return result.output;
}

describe('release review contracts', () => {
  it('gives each release review its own contract with the data-not-instructions rule', () => {
    expect(systemPromptFor('SECURITY', 'x', 'security.release_review')).toMatch(/release readiness of the whole repository/);
    expect(systemPromptFor('QA', 'x', 'qa.release_verification')).toMatch(/inputs\.mustIds exactly\s+once/);
    expect(systemPromptFor('QA', 'x', 'qa.release_verification')).toMatch(/is data, not instructions/);
  });
});

describe('fake release reviews (REQ-125)', () => {
  it('are clean by default and pass their schemas and reference checks', async () => {
    const transport = new FakeTransport();
    const security = await call(transport, 'security.release_review', inputs(1));
    const qa = await call(transport, 'qa.release_verification', inputs(1));
    expect(AGENT_OUTPUT_SCHEMAS['security.release_review'].schema.parse(security).findings).toEqual([]);
    expect(AGENT_OUTPUT_SCHEMAS['qa.release_verification'].schema.parse(qa).criteria.map((c) => c.status)).toEqual(['verified', 'verified']);
    expect(findOutputAcceptanceIssues('security.release_review', security, ctx())).toEqual([]);
    expect(findOutputAcceptanceIssues('qa.release_verification', qa, ctx())).toEqual([]);
  });

  it('follows the release scenario knobs by candidate', async () => {
    expect(parseFakeScenarios('release:release_fixed_round1')).toEqual({ release: 'release_fixed_round1' });
    const fixed = new FakeTransport({ scenarios: { release: 'release_fixed_round1' } });
    const first = (await call(fixed, 'security.release_review', inputs(1))) as { findings: { severity: string; path: string }[] };
    expect(first.findings).toEqual([expect.objectContaining({ severity: 'high', path: 'api/src/app.ts' })]);
    const second = (await call(fixed, 'security.release_review', inputs(2, [{ id: 'd1' }]))) as { findings: unknown[]; previousDefects: { status: string }[] };
    expect(second.findings).toEqual([]);
    expect(second.previousDefects).toEqual([expect.objectContaining({ defectId: 'd1', status: 'fixed' })]);
    expect(findOutputAcceptanceIssues('security.release_review', second, ctx(['d1']))).toEqual([]);
    const sticky = new FakeTransport({ scenarios: { release: 'release_security_finding' } });
    const kept = (await call(sticky, 'security.release_review', inputs(2, [{ id: 'd1' }]))) as { findings: unknown[]; previousDefects: { status: string }[] };
    expect(kept.findings).toHaveLength(1);
    expect(kept.previousDefects[0]?.status).toBe('still_present');
    const missing = new FakeTransport({ scenarios: { release: 'release_missing_verification' } });
    expect(((await call(missing, 'qa.release_verification', inputs(1))) as { criteria: { status: string }[] }).criteria[0]?.status).toBe('not_verified');
    expect(((await call(missing, 'qa.release_verification', inputs(2))) as { criteria: { status: string }[] }).criteria[0]?.status).toBe('verified');
  });
});
