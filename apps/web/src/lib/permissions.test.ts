import { describe, expect, it } from 'vitest';
import { canManage, isOwner } from './permissions';

describe('permissions', () => {
  it('lets admins and owners manage', () => {
    expect([canManage('OWNER'), canManage('ADMIN'), canManage('VIEWER')]).toEqual([true, true, false]);
    expect([isOwner('OWNER'), isOwner('ADMIN')]).toEqual([true, false]);
  });
});
