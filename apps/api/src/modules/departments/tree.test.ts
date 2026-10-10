import { describe, expect, it } from 'vitest';
import { wouldCreateCycle } from './tree.ts';

// root → eng → frontend
const departments = [
  { id: 'root', parentDepartmentId: null },
  { id: 'eng', parentDepartmentId: 'root' },
  { id: 'frontend', parentDepartmentId: 'eng' },
  { id: 'sales', parentDepartmentId: null },
];

describe('wouldCreateCycle', () => {
  it('allows moving to the top level', () => {
    expect(wouldCreateCycle(departments, 'eng', null)).toBe(false);
  });
  it('allows moving under an unrelated branch', () => {
    expect(wouldCreateCycle(departments, 'eng', 'sales')).toBe(false);
  });
  it('rejects making a department its own parent', () => {
    expect(wouldCreateCycle(departments, 'eng', 'eng')).toBe(true);
  });
  it('rejects moving a department under its descendant', () => {
    expect(wouldCreateCycle(departments, 'root', 'frontend')).toBe(true);
  });
  it('terminates on pre-existing corrupt cycles', () => {
    const corrupt = [
      { id: 'a', parentDepartmentId: 'b' },
      { id: 'b', parentDepartmentId: 'a' },
    ];
    expect(wouldCreateCycle(corrupt, 'x', 'a')).toBe(true);
  });
});
