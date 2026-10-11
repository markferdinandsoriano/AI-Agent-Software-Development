import { describe, expect, it } from 'vitest';
import {
  AGENT_SUSPENDED_REASONS,
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  agentSchema,
  departmentSchema,
  ERROR_CODES,
} from '../index.ts';

const id = '01920000-0000-7000-8000-000000000001';
const now = '2026-10-10T00:00:00.000Z';

describe('Phase 2A contract additions', () => {
  it('adds NO_CEO_AGENT to the error codes', () => {
    expect(ERROR_CODES).toContain('NO_CEO_AGENT');
    expect(ERROR_CODES).toContain('TOO_MANY_ACTIVE_PROJECTS');
  });

  it('adds the archive, suspend and project audit actions and the project target', () => {
    expect(AUDIT_ACTIONS.AGENT_ARCHIVED).toBe('agent.archived');
    expect(AUDIT_ACTIONS.AGENT_SUSPENDED).toBe('agent.suspended');
    expect(AUDIT_ACTIONS.PROJECT_CREATED).toBe('project.created');
    expect(AUDIT_TARGET_TYPES).toContain('project');
  });

  it('carries archive and suspension state on agents', () => {
    const agent = agentSchema.parse({
      id,
      name: 'CEO',
      role: 'CEO',
      enabled: false,
      archivedAt: null,
      suspendedAt: now,
      suspendedReason: 'max_tokens_per_run',
      department: { id, name: 'Executive Office' },
      currentConfig: {
        id,
        agentId: id,
        version: 1,
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        systemInstructions: 'x',
        capabilities: [],
        skills: [],
        maxTokensPerRun: null,
        createdAt: now,
        createdBy: { id, name: 'Owner' },
      },
      createdAt: now,
      updatedAt: now,
    });
    expect(agent.suspendedReason).toBe('max_tokens_per_run');
    // Phase 7: daily_cost_limit was removed with the dollar limits.
    expect(AGENT_SUSPENDED_REASONS).toEqual(['max_tokens_per_run']);
  });

  it('reports archived agents separately on departments', () => {
    const department = departmentSchema.parse({
      id,
      name: 'D',
      description: null,
      parentDepartmentId: null,
      agentCount: 0,
      archivedAgentCount: 2,
      createdAt: now,
      updatedAt: now,
    });
    expect(department.archivedAgentCount).toBe(2);
  });
});
