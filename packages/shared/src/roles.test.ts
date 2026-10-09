import { describe, expect, it } from 'vitest';
import { hasAtLeastRole, MEMBER_ROLES } from './roles.ts';

describe('hasAtLeastRole', () => {
  it.each([
    ['OWNER', 'OWNER', true],
    ['OWNER', 'ADMIN', true],
    ['OWNER', 'VIEWER', true],
    ['ADMIN', 'OWNER', false],
    ['ADMIN', 'ADMIN', true],
    ['ADMIN', 'VIEWER', true],
    ['VIEWER', 'OWNER', false],
    ['VIEWER', 'ADMIN', false],
    ['VIEWER', 'VIEWER', true],
  ] as const)('%s satisfies %s → %s', (actual, required, expected) => {
    expect(hasAtLeastRole(actual, required)).toBe(expected);
  });

  it('lists roles from most to least privileged', () => {
    expect(MEMBER_ROLES).toEqual(['OWNER', 'ADMIN', 'VIEWER']);
  });
});
