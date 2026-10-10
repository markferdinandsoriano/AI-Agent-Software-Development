import { describe, expect, it } from 'vitest';
import { assignableRoles, canRevokeInvitation, invitableRoles } from './member-roles';

describe('member role rules (mirror the API)', () => {
  it('lets owners assign any role', () => {
    expect(assignableRoles('OWNER', 'VIEWER')).toEqual(['OWNER', 'ADMIN', 'VIEWER']);
    expect(assignableRoles('OWNER', 'OWNER')).toEqual(['OWNER', 'ADMIN', 'VIEWER']);
  });
  it('lets admins assign admin/viewer to non-owners only', () => {
    expect(assignableRoles('ADMIN', 'VIEWER')).toEqual(['ADMIN', 'VIEWER']);
    expect(assignableRoles('ADMIN', 'ADMIN')).toEqual(['ADMIN', 'VIEWER']);
    expect(assignableRoles('ADMIN', 'OWNER')).toEqual([]);
  });
  it('gives viewers nothing', () => {
    expect(assignableRoles('VIEWER', 'VIEWER')).toEqual([]);
    expect(assignableRoles('VIEWER', 'OWNER')).toEqual([]);
    expect(invitableRoles('VIEWER')).toEqual([]);
  });
  it('limits invitation roles by actor', () => {
    expect(invitableRoles('OWNER')).toEqual(['OWNER', 'ADMIN', 'VIEWER']);
    expect(invitableRoles('ADMIN')).toEqual(['ADMIN', 'VIEWER']);
  });
});

describe('canRevokeInvitation', () => {
  it('lets owners revoke anything', () => {
    expect(canRevokeInvitation('OWNER', 'OWNER')).toBe(true);
    expect(canRevokeInvitation('OWNER', 'VIEWER')).toBe(true);
  });
  it('keeps owner invitations away from admins', () => {
    expect(canRevokeInvitation('ADMIN', 'OWNER')).toBe(false);
    expect(canRevokeInvitation('ADMIN', 'ADMIN')).toBe(true);
    expect(canRevokeInvitation('ADMIN', 'VIEWER')).toBe(true);
  });
  it('gives viewers nothing', () => {
    expect(canRevokeInvitation('VIEWER', 'VIEWER')).toBe(false);
  });
});
