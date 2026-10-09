import { describe, expect, it } from 'vitest';
import { DEFAULT_DEPARTMENT_TREE, flattenDepartmentTemplates } from './departments.ts';

describe('DEFAULT_DEPARTMENT_TREE', () => {
  it('contains the nine departments from the brief with unique names', () => {
    const names = flattenDepartmentTemplates(DEFAULT_DEPARTMENT_TREE).map((d) => d.name);
    expect(names).toHaveLength(9);
    expect(new Set(names).size).toBe(9);
  });

  it('nests the four engineering teams under Engineering', () => {
    const engineering = DEFAULT_DEPARTMENT_TREE.find((d) => d.name === 'Engineering');
    expect(engineering?.children?.map((c) => c.name)).toEqual([
      'Frontend Development',
      'Backend Development',
      'Security Engineering',
      'Quality Assurance',
    ]);
  });
});
