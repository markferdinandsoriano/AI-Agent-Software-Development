import { describe, expect, it } from 'vitest';
import type { Agent, Department } from '@aico/shared';
import { buildDepartmentTree, departmentOptions, descendantIds } from './org-tree';

const at = '2026-10-09T00:00:00.000Z';
const dept = (id: string, name: string, parentDepartmentId: string | null = null): Department => ({
  id,
  name,
  parentDepartmentId,
  description: null,
  agentCount: 0,
  createdAt: at,
  updatedAt: at,
});
const agent = (id: string, departmentId: string): Agent => ({
  id,
  name: `Agent ${id}`,
  role: 'QA',
  enabled: true,
  department: { id: departmentId, name: '' },
  currentConfig: {
    id: `${id}-v1`,
    agentId: id,
    version: 1,
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    systemInstructions: 'x',
    capabilities: [],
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
    const tree = buildDepartmentTree(departments, [agent('a1', 'fe')]);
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
