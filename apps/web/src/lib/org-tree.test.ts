import { describe, expect, it } from 'vitest';
import type { Agent, Department } from '@aico/shared';
import { toAgentSummary } from './agent-summary';
import { blockedReasonFor, buildDepartmentTree, departmentOptions, descendantIds } from './org-tree';

const at = '2026-10-09T00:00:00.000Z';
const dept = (id: string, name: string, parentDepartmentId: string | null = null): Department => ({
  id,
  name,
  parentDepartmentId,
  description: null,
  agentCount: 0,
  archivedAgentCount: 0,
  createdAt: at,
  updatedAt: at,
});
const agent = (id: string, departmentId: string): Agent => ({
  id,
  name: `Agent ${id}`,
  role: 'QA',
  enabled: true,
  archivedAt: null,
  suspendedAt: null,
  suspendedReason: null,
  department: { id: departmentId, name: '' },
  currentConfig: {
    id: `${id}-v1`,
    agentId: id,
    version: 1,
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    systemInstructions: 'x',
    capabilities: [],
    skills: [],
    maxTokensPerRun: null,
    dailyCostLimitUsd: null,
    createdAt: at,
    createdBy: { id: 'u', name: 'U' },
  },
  createdAt: at,
  updatedAt: at,
});

const departments = [dept('eng', 'Engineering'), dept('fe', 'Frontend', 'eng'), dept('qa', 'QA', 'eng'), dept('ops', 'Ops'), dept('orphan', 'Orphan', 'missing')];

describe('buildDepartmentTree', () => {
  it('nests departments, attaches agents and promotes orphans to the top level', () => {
    const tree = buildDepartmentTree(departments, [toAgentSummary(agent('a1', 'fe'))]);
    expect(tree.map((n) => n.department.id)).toEqual(['eng', 'ops', 'orphan']);
    const engineering = tree[0]!;
    expect(engineering.children.map((n) => [n.department.id, n.depth])).toEqual([
      ['fe', 1],
      ['qa', 1],
    ]);
    expect(engineering.children[0]!.agents.map((a) => a.id)).toEqual(['a1']);
  });
});

describe('descendantIds', () => {
  it('includes the department itself and everything below it', () => {
    expect([...descendantIds(departments, 'eng')].sort()).toEqual(['eng', 'fe', 'qa']);
  });
});

describe('departmentOptions', () => {
  it('lists departments in tree order with indentation, excluding given ids', () => {
    expect(departmentOptions(departments, new Set(['qa']))).toEqual([
      { id: 'eng', label: 'Engineering' },
      { id: 'fe', label: '— Frontend' },
      { id: 'ops', label: 'Ops' },
      { id: 'orphan', label: 'Orphan' },
    ]);
  });
});

describe('buildDepartmentTree cycles', () => {
  it('keeps departments that only form a parent cycle, as top-level nodes', () => {
    const tree = buildDepartmentTree([dept('a', 'A', 'b'), dept('b', 'B', 'a'), dept('self', 'Self', 'self'), dept('root', 'Root')], []);
    expect(tree.map((n) => n.department.id)).toEqual(['root', 'a', 'self']);
    expect(tree[1]!.children.map((n) => [n.department.id, n.depth])).toEqual([['b', 1]]);
    expect(tree[2]!.children).toEqual([]);
  });
});

describe('toAgentSummary', () => {
  it('keeps only the fields the UI renders', () => {
    expect(toAgentSummary(agent('a1', 'fe'))).toEqual({
      id: 'a1',
      name: 'Agent a1',
      role: 'QA',
      model: 'claude-haiku-5-5',
      enabled: true,
      suspended: false,
      departmentId: 'fe',
    });
    expect(toAgentSummary({ ...agent('a2', 'fe'), enabled: false, suspendedAt: at, suspendedReason: 'daily_cost_limit' })).toMatchObject({
      enabled: false,
      suspended: true,
    });
  });
});

describe('blockedReasonFor', () => {
  const prefix = 'This department still has ';
  const suffix = '. Move or delete them before deleting it.';
  it('is null when empty', () => expect(blockedReasonFor({ agentCount: 0, archivedAgentCount: 0 }, 0)).toBeNull());
  it('pluralises agents and sub-departments', () => {
    expect(blockedReasonFor({ agentCount: 1, archivedAgentCount: 0 }, 0)).toBe(`${prefix}1 agent${suffix}`);
    expect(blockedReasonFor({ agentCount: 3, archivedAgentCount: 0 }, 0)).toBe(`${prefix}3 agents${suffix}`);
    expect(blockedReasonFor({ agentCount: 0, archivedAgentCount: 0 }, 1)).toBe(`${prefix}1 sub-department${suffix}`);
    expect(blockedReasonFor({ agentCount: 0, archivedAgentCount: 0 }, 2)).toBe(`${prefix}2 sub-departments${suffix}`);
  });
  it('joins both with "and"', () => {
    expect(blockedReasonFor({ agentCount: 2, archivedAgentCount: 0 }, 1)).toBe(`${prefix}2 agents and 1 sub-department${suffix}`);
  });
  it('explains that archived agents keep their department', () => {
    expect(blockedReasonFor({ agentCount: 0, archivedAgentCount: 1 }, 0)).toBe(
      'This department still holds 1 archived agent. Archived agents keep their department for history, so it can’t be deleted in this version.',
    );
    expect(blockedReasonFor({ agentCount: 0, archivedAgentCount: 2 }, 0)).toBe(
      'This department still holds 2 archived agents. Archived agents keep their department for history, so it can’t be deleted in this version.',
    );
  });
  it('lists active agents, archived agents and sub-departments together', () => {
    const tail = '. Move or delete the active ones; archived agents keep their department, so it can’t be deleted in this version.';
    expect(blockedReasonFor({ agentCount: 2, archivedAgentCount: 1 }, 3)).toBe(`${prefix}2 agents, 1 archived agent and 3 sub-departments${tail}`);
    expect(blockedReasonFor({ agentCount: 1, archivedAgentCount: 2 }, 0)).toBe(`${prefix}1 agent and 2 archived agents${tail}`);
    expect(blockedReasonFor({ agentCount: 0, archivedAgentCount: 1 }, 1)).toBe(`${prefix}1 archived agent and 1 sub-department${tail}`);
  });
});
