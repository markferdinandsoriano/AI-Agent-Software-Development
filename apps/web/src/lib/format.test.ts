import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, type AuditLogEntry } from '@aico/shared';
import { describeAuditEntry } from './format';

const entry = (action: string, metadata: Record<string, unknown> = {}): AuditLogEntry => ({
  id: '0190a000-0000-7000-8000-000000000000',
  action,
  targetType: 'agent',
  targetId: null,
  metadata,
  actor: { id: '0190a000-0000-7000-8000-000000000001', name: 'Ada' },
  ip: null,
  createdAt: '2026-10-09T12:00:00.000Z',
});

describe('describeAuditEntry', () => {
  it('describes every known action', () => {
    for (const action of Object.values(AUDIT_ACTIONS)) {
      expect(describeAuditEntry(entry(action)), action).not.toMatch(/^Unknown/);
    }
  });

  it('includes useful metadata', () => {
    expect(describeAuditEntry(entry(AUDIT_ACTIONS.AGENT_CREATED, { name: 'CEO' }))).toBe('Ada registered agent “CEO”');
    expect(describeAuditEntry(entry(AUDIT_ACTIONS.MEMBER_ROLE_CHANGED, { from: 'VIEWER', to: 'ADMIN' }))).toBe(
      'Ada changed a member’s role from Viewer to Admin',
    );
  });

  it('falls back gracefully when a viewer-redacted entry has no email or actor', () => {
    expect(describeAuditEntry(entry(AUDIT_ACTIONS.INVITATION_CREATED, { role: 'ADMIN' }))).toBe('Ada invited someone as Admin');
    expect(describeAuditEntry(entry(AUDIT_ACTIONS.INVITATION_REVOKED))).toBe('Ada revoked the invitation for someone');
    expect(describeAuditEntry(entry(AUDIT_ACTIONS.MEMBER_REMOVED))).toBe('Ada removed a member');
    expect(describeAuditEntry({ ...entry(AUDIT_ACTIONS.USER_LOGGED_IN), actor: null })).toBe('System signed in');
  });

  it('falls back for unknown actions', () => {
    expect(describeAuditEntry(entry('something.new'))).toBe('Unknown action: something.new');
  });
});
