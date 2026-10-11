import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, type AuditLogEntry } from '@aico/shared';
import { describeAuditEntry, formatDateTime } from './format';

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
  const A = AUDIT_ACTIONS;
  const cases: Array<[string, Record<string, unknown>, string]> = [
    [A.USER_SIGNED_UP, {}, 'Ada created their account'],
    [A.USER_LOGGED_IN, {}, 'Ada signed in'],
    [A.USER_LOGGED_OUT, {}, 'Ada signed out'],
    [A.ORGANIZATION_CREATED, { name: 'Acme' }, 'Ada created the organization “Acme”'],
    [A.ORGANIZATION_CREATED, {}, 'Ada created the organization'],
    [A.SESSION_ORGANIZATION_SWITCHED, {}, 'Ada switched to this organization'],
    [A.DEPARTMENT_CREATED, { name: 'Eng' }, 'Ada created department “Eng”'],
    [A.DEPARTMENT_CREATED, {}, 'Ada created department'],
    [A.DEPARTMENT_UPDATED, {}, 'Ada updated a department'],
    [A.DEPARTMENT_DELETED, { name: 'Eng' }, 'Ada deleted department “Eng”'],
    [A.AGENT_CREATED, { name: 'CEO' }, 'Ada registered agent “CEO”'],
    [A.AGENT_UPDATED, {}, 'Ada updated an agent'],
    [A.AGENT_CONFIG_VERSION_CREATED, { version: 3 }, 'Ada saved agent configuration version 3'],
    [A.AGENT_CONFIG_VERSION_CREATED, { version: '4' }, 'Ada saved agent configuration version 4'],
    [A.AGENT_CONFIG_VERSION_CREATED, {}, 'Ada saved a new agent configuration version'],
    [A.AGENT_UPDATED, { changedFields: ['enabled', 'suspended'] }, 'Ada re-enabled an agent and cleared its suspension'],
    [A.AGENT_UPDATED, { changedFields: ['name'] }, 'Ada updated an agent'],
    [A.AGENT_DELETED, { name: 'CEO' }, 'Ada deleted agent “CEO”'],
    [A.AGENT_ARCHIVED, { name: 'CEO' }, 'Ada archived agent “CEO”'],
    [A.AGENT_ARCHIVED, {}, 'Ada archived agent'],
    [A.AGENT_SUSPENDED, { name: 'CEO', reason: 'daily_cost_limit' }, 'Ada suspended agent “CEO”: daily cost limit reached'],
    [A.PROJECT_CREATED, { name: 'Launch plan' }, 'Ada created project “Launch plan”'],
    [A.PROJECT_CREATED, {}, 'Ada created project'],
    [A.INVITATION_CREATED, { email: 'a@b.co', role: 'ADMIN' }, 'Ada invited a@b.co as Admin'],
    [A.INVITATION_CREATED, { role: 'ADMIN' }, 'Ada invited someone as Admin'],
    [A.INVITATION_REVOKED, { email: 'a@b.co' }, 'Ada revoked the invitation for a@b.co'],
    [A.INVITATION_REVOKED, {}, 'Ada revoked the invitation for someone'],
    [A.INVITATION_ACCEPTED, { role: 'VIEWER' }, 'Ada joined as Viewer'],
    [A.MEMBER_ROLE_CHANGED, { from: 'VIEWER', to: 'ADMIN' }, 'Ada changed a member’s role from Viewer to Admin'],
    [A.MEMBER_REMOVED, { email: 'a@b.co' }, 'Ada removed a@b.co'],
    [A.MEMBER_REMOVED, {}, 'Ada removed a member'],
  ];

  it.each(cases)('describes %s %j', (action, metadata, expected) => {
    expect(describeAuditEntry(entry(action, metadata))).toBe(expected);
  });

  it('covers every known action in the table', () => {
    const covered = new Set(cases.map(([action]) => action));
    for (const action of Object.values(A)) expect(covered.has(action), action).toBe(true);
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

  it('describes budget suspensions by the system with the reason in words', () => {
    const system = (metadata: Record<string, unknown>) => ({ ...entry(AUDIT_ACTIONS.AGENT_SUSPENDED, metadata), actor: null });
    expect(describeAuditEntry(system({ name: 'CEO', reason: 'daily_cost_limit' }))).toBe('System suspended agent “CEO”: daily cost limit reached');
    expect(describeAuditEntry(system({ name: 'BA', reason: 'max_tokens_per_run' }))).toBe('System suspended agent “BA”: per-run token limit exceeded');
    expect(describeAuditEntry(system({ name: 'BA', reason: 'other' }))).toBe('System suspended agent “BA”: budget limit reached');
    expect(describeAuditEntry(system({}))).toBe('System suspended agent: budget limit reached');
  });

  it('falls back for unknown actions', () => {
    expect(describeAuditEntry(entry('something.new'))).toBe('Unknown action: something.new');
  });
});

describe('formatDateTime', () => {
  it('formats in UTC with a label', () => {
    // Newer ICU builds emit U+202F or U+00A0 around the time; normalise so any Node build passes.
    const normalised = formatDateTime('2026-10-09T12:00:00.000Z').replace(/[\u202f\u00a0]/g, ' ');
    expect(normalised).toBe('Oct 9, 2026, 12:00 PM UTC');
  });
});
