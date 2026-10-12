import { describe, expect, it } from 'vitest';
import { taskIdempotencyKey } from '../orchestration.ts';
import {
  createProjectBodySchema,
  projectDetailSchema,
  projectListResponseSchema,
  usdCostSchema,
} from './projects.ts';

const id = '01920000-0000-7000-8000-000000000001';
const now = '2026-10-10T00:00:00.000Z';

describe('createProjectBodySchema', () => {
  it('trims name and brief', () => {
    expect(createProjectBodySchema.parse({ name: '  Todo app ', brief: '  Build it.  ' })).toEqual({
      name: 'Todo app',
      brief: 'Build it.',
    });
  });

  it('rejects empty, whitespace-only, NUL and over-length briefs', () => {
    for (const brief of ['', '   \n ', 'a\u0000b', 'x'.repeat(20_001)]) {
      expect(createProjectBodySchema.safeParse({ name: 'P', brief }).success, JSON.stringify(brief.slice(0, 10))).toBe(
        false,
      );
    }
    expect(createProjectBodySchema.safeParse({ name: 'P', brief: 'x'.repeat(20_000) }).success).toBe(true);
  });

  it('caps the name at 120 characters', () => {
    expect(createProjectBodySchema.safeParse({ name: 'n'.repeat(121), brief: 'b' }).success).toBe(false);
    expect(createProjectBodySchema.safeParse({ name: 'n'.repeat(120), brief: 'b' }).success).toBe(true);
  });
});

describe('usdCostSchema', () => {
  it('requires six decimal places', () => {
    expect(usdCostSchema.safeParse('0.000000').success).toBe(true);
    expect(usdCostSchema.safeParse('12.345678').success).toBe(true);
    expect(usdCostSchema.safeParse('1.5').success).toBe(false);
  });
});

describe('project response schemas', () => {
  it('parses a list page and a detail', () => {
    const summary = { id, name: 'P', status: 'active', totalCostUsd: null, totalCostPartial: false, totalTokens: 0, createdAt: now, updatedAt: now };
    expect(projectListResponseSchema.parse({ items: [summary], nextCursor: null }).items).toHaveLength(1);
    const detail = projectDetailSchema.parse({
      ...summary,
      brief: 'Build it.',
      createdBy: { id, name: 'Owner' },
      completedAt: null,
      pausedAt: null,
      pausedBy: null,
      pausedReason: null,
      cancelledAt: null,
      cancelledBy: null,
      pendingApprovalId: null,
      pendingApproval: null,
      repositoryId: null,
      repository: null,
      linkable: true,
      releaseTaskId: null,
      source: null,
      tasks: [
        {
          id,
          kind: 'work',
          release: null,
          parentTaskId: null,
          title: 'P',
          objective: 'Build it.',
          acceptanceCriteria: [],
          assigneeRole: 'CEO',
          assignee: { id, name: 'CEO', role: 'CEO', archived: false, enabled: true, suspended: false },
          createdByAgentId: null,
          delegationKey: null,
          dependsOnTaskIds: [],
          status: 'queued',
          blockedReason: null,
          outputSchemaId: 'ceo.delegation',
          hasOutput: false,
          latestPullRequest: null,
          earlierPullRequests: [],
          approvalKind: null,
          artifacts: [],
          traceIds: [],
          estimate: null,
          parentRole: null,
          waitingFor: { provider: 'openai', window: 'five_hour', resetsAt: now },
          attempts: 0,
          maxAttempts: 3,
          createdAt: now,
          updatedAt: now,
          finishedAt: null,
        },
      ],
      runs: [],
      totals: {
        runCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: null,
        costPartial: false,
      },
    });
    expect(detail.tasks[0]?.status).toBe('queued');
    expect(detail.tasks[0]).not.toHaveProperty('output');
  });
});

describe('taskIdempotencyKey', () => {
  it('is stable per task', () => {
    expect(taskIdempotencyKey(id)).toBe(`task:${id}`);
  });
});
