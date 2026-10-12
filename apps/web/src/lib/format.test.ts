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
    [A.PROJECT_PAUSED, { name: 'Launch', from: 'active', to: 'paused' }, 'Ada paused project “Launch”'],
    [A.PROJECT_RESUMED, { name: 'Launch' }, 'Ada resumed project “Launch”'],
    [A.PROJECT_CANCELLED, { name: 'Launch' }, 'Ada cancelled project “Launch”'],
    [A.PROJECT_CANCELLED, {}, 'Ada cancelled a project'],
    [A.TASK_RETRIED, { taskTitle: 'Spec', projectName: 'Launch' }, 'Ada retried task “Spec” in project “Launch”'],
    [A.TASK_RETRIED, { taskTitle: 'Spec' }, 'Ada retried task “Spec”'],
    [A.TASK_RETRIED, { projectId: 'x' }, 'Ada retried a task'],
    [A.APPROVAL_APPROVED, { projectName: 'Launch' }, 'Ada approved the plan for “Launch”'],
    [A.APPROVAL_APPROVED, { projectId: 'x' }, 'Ada approved a plan'],
    [A.APPROVAL_REJECTED, { projectId: 'x', reason: 'secret words' }, 'Ada rejected a plan'],
    [A.APPROVAL_APPROVED, { projectName: 'Launch', kind: 'quality_gate', decisionReason: 'ok' }, 'Ada accepted a quality gate in “Launch”'],
    [A.APPROVAL_REJECTED, { projectName: 'Launch', kind: 'quality_gate' }, 'Ada rejected a quality gate in “Launch”'],
    [A.DEFECT_RESOLVED, { status: 'accepted', severity: 'medium', decisionReason: 'fine' }, 'Ada accepted a medium-severity defect'],
    [A.DEFECT_RESOLVED, { status: 'wont_fix', severity: 'low' }, 'Ada marked a low-severity defect won’t fix'],
    [A.DEFECT_RESOLVED, {}, 'Ada resolved a defect'],
    [A.APPROVAL_APPROVED, { kind: 'production_release', projectName: 'Beacon' }, 'Ada approved a production release of “Beacon”'],
    [A.APPROVAL_REJECTED, { kind: 'production_release', projectName: 'Beacon' }, 'Ada rejected a production release of “Beacon”'],
    [A.RELEASE_CREATED_MANUALLY, { projectName: 'Beacon' }, 'Ada created a release for project “Beacon”'],
    [A.DEPLOYMENT_REQUESTED, { action: 'rollback', environment: 'production', decisionReason: 'secret' }, 'Ada requested roll back on production'],
    [A.DEPLOYMENT_CANCELLED, { action: 'deploy', environment: 'production' }, 'Ada cancelled a deploy request on production'],
    [A.ENVIRONMENT_PORT_CHANGED, { from: 20001, to: 20002 }, 'Ada moved an environment from port 20001 to 20002'],
    [A.ORGANIZATION_RELEASE_POLICY_UPDATED, { from: { enabled: true }, to: { enabled: false } }, 'Ada changed the release policy'],
    [A.ORGANIZATION_SCHEDULING_UPDATED, { from: { maxConcurrentRunsPerProject: 2 }, to: { maxConcurrentRunsPerProject: 3 } }, 'Ada changed scheduling'],
    [
      A.ORGANIZATION_QUALITY_POLICY_UPDATED,
      {
        from: { v: 1, lint: true, audit: true, securityReview: true, qaReview: true, blockSeverity: 'high', maxRemediationRounds: 2 },
        to: { v: 1, lint: true, audit: false, securityReview: true, qaReview: true, blockSeverity: 'critical', maxRemediationRounds: 0 },
      },
      'Ada changed the quality policy: dependency audit off, block at critical, fix rounds 2 → 0',
    ],
    [A.ORGANIZATION_QUALITY_POLICY_UPDATED, {}, 'Ada changed the quality policy'],
    [A.ORGANIZATION_SETTINGS_UPDATED, {}, 'Ada changed the organization’s settings'],
    [A.ORGANIZATION_SETTINGS_UPDATED, { changedFields: ['requirePlanApproval'], to: { requirePlanApproval: false } }, 'Ada changed the organization’s settings: turned plan approval off'],
    [
      A.ORGANIZATION_SETTINGS_UPDATED,
      {
        changedFields: ['dailyCostLimitUsd', 'requirePlanApproval'],
        from: { dailyCostLimitUsd: '10.00', requirePlanApproval: true },
        to: { dailyCostLimitUsd: '20.00', requirePlanApproval: false },
      },
      'Ada changed the organization’s limits: daily cost limit $10.00 → $20.00, turned plan approval off',
    ],
    [
      A.ORGANIZATION_SETTINGS_UPDATED,
      { changedFields: ['dailyCostLimitUsd'], from: { dailyCostLimitUsd: null }, to: { dailyCostLimitUsd: '5.00' } },
      'Ada changed the organization’s limits: daily cost limit no limit → $5.00',
    ],
    [A.MCP_CONNECTION_CREATED, { connectionId: 'x', name: 'ClickUp', host: 'mcp.clickup.com', authType: 'bearer' }, 'Ada added MCP server “ClickUp”'],
    [A.MCP_CONNECTION_CREATED, {}, 'Ada added MCP server'],
    [A.MCP_CONNECTION_UPDATED, { name: 'ClickUp', changes: ['name', 'token'] }, 'Ada updated MCP server “ClickUp”: renamed, replaced the token'],
    [A.MCP_CONNECTION_UPDATED, { changes: ['enabled'], enabled: false }, 'Ada updated MCP server: disabled it'],
    [A.MCP_CONNECTION_UPDATED, { changes: ['boardProvider'] }, 'Ada updated MCP server: changed the board type'],
    [A.MCP_CONNECTION_DELETED, { name: 'ClickUp' }, 'Ada deleted MCP server “ClickUp”'],
    [A.MCP_CONNECTION_TEST_REQUESTED, { name: 'ClickUp' }, 'Ada tested the connection to MCP server “ClickUp”'],
    [A.MCP_CONNECTION_REAUTHORIZE_REQUESTED, {}, 'Ada started sign-in again for MCP server'],
    [A.MCP_CONNECTION_AUTHORIZED, { name: 'Linear' }, 'Ada signed in to MCP server “Linear”'],
    [A.EXTERNAL_BOARD_SYNC_REQUESTED, { boardName: 'Sprint 12' }, 'Ada refreshed board “Sprint 12”'],
    [A.EXTERNAL_BOARD_SYNC_REQUESTED, {}, 'Ada refreshed board'],
    [A.EXTERNAL_BOARD_DETAILS_REQUESTED, { itemCount: 3, boardName: 'Sprint 12' }, 'Ada read details of 3 tasks from board “Sprint 12”'],
    [A.EXTERNAL_BOARD_DETAILS_REQUESTED, {}, 'Ada read task details from a board'],
    [A.PROJECT_IMPORTED, { importId: 'i', connectionId: 'c', provider: 'clickup', itemCount: 7 }, 'Ada imported 7 tasks from ClickUp as a project'],
    [A.PROJECT_IMPORTED, { provider: 'clickup', itemCount: 1, projectName: 'Launch' }, 'Ada imported 1 task from ClickUp as project “Launch”'],
    [A.PROJECT_IMPORTED, { provider: 'weird' }, 'Ada imported tasks as a project'],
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
    [A.GITHUB_CONNECTED, { ownerLogin: 'acme' }, 'Ada connected GitHub (acme)'],
    [A.GITHUB_CONNECTED, {}, 'Ada connected GitHub'],
    [A.GITHUB_RECONNECTED, { ownerLogin: 'acme', tokenLast4: 'abcd' }, 'Ada replaced the GitHub token (acme)'],
    [A.GITHUB_VERIFIED, { result: 'active' }, 'Ada checked the GitHub connection: working'],
    [A.GITHUB_VERIFIED, { result: 'invalid', statusDetail: 'token_rejected' }, 'Ada checked the GitHub connection: not working'],
    [A.GITHUB_VERIFIED, {}, 'Ada checked the GitHub connection'],
    [A.GITHUB_DISCONNECTED, { ownerLogin: 'acme' }, 'Ada disconnected GitHub (acme)'],
    [A.REPOSITORY_LINKED, { fullName: 'acme/shop', projectName: 'Shop' }, 'Ada linked acme/shop to project “Shop”'],
    [A.REPOSITORY_LINKED, {}, 'Ada linked a GitHub repository to a project'],
    [A.REPOSITORY_LINK_RETRIED, { fullName: 'acme/shop' }, 'Ada checked acme/shop again'],
    [A.REPOSITORY_LINK_RETRIED, {}, 'Ada checked a linked repository again'],
    [A.REPOSITORY_LINK_REMOVED, { fullName: 'acme/shop', projectName: 'Shop' }, 'Ada removed the link between acme/shop and project “Shop”'],
    [A.REPOSITORY_BRANCH_CREATED, { branch: 'feature/x', from: 'main' }, 'Ada created branch feature/x'],
    [A.REPOSITORY_BRANCH_CREATED, { from: 'main' }, 'Ada created a branch'],
    [A.REPOSITORY_TARGET_BRANCH_CHANGED, { from: 'main', to: 'aico/shop' }, 'Ada changed the target branch from main to aico/shop'],
    [A.REPOSITORY_TARGET_BRANCH_CHANGED, {}, 'Ada changed a repository’s target branch'],
  ];

  it.each(cases)('describes %s %j', (action, metadata, expected) => {
    expect(describeAuditEntry(entry(action, metadata))).toBe(expected);
  });

  it('describes a pause by the organization limit as the system', () => {
    // Phase 7 ux §8.24: the migration's system re-enable, and history that still renders unchanged.
    expect(describeAuditEntry({ ...entry(AUDIT_ACTIONS.AGENT_UPDATED, { name: 'Bea', reason: 'dollar_limits_removed' }), actor: null })).toBe(
      'System re-enabled agent “Bea”: dollar limits were removed',
    );
    expect(describeAuditEntry(entry(AUDIT_ACTIONS.AGENT_UPDATED, { reason: 'dollar_limits_removed' }))).toBe('Ada updated an agent');
    expect(describeAuditEntry({ ...entry(AUDIT_ACTIONS.PROJECT_PAUSED, { name: 'Launch', reason: 'org_daily_limit' }), actor: null })).toBe(
      'System paused project “Launch”: organization daily cost limit reached',
    );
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
