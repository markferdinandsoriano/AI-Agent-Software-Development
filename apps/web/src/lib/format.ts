import { AUDIT_ACTIONS, type AuditLogEntry, BOARD_PROVIDERS, type BoardProvider, MEMBER_ROLE_LABELS, MEMBER_ROLES, type MemberRole } from '@aico/shared';
import { providerLabel } from './integrations/format';

const dateTimeFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

/** Rendered on the server; UTC keeps output deterministic and is labelled as such. */
export function formatDateTime(iso: string): string {
  return `${dateTimeFormat.format(new Date(iso))} UTC`;
}

function text(metadata: Record<string, unknown>, key: string): string | undefined {
  const value = metadata[key];
  return typeof value === 'string' ? value : undefined;
}

function textOrNumber(metadata: Record<string, unknown>, key: string): string | undefined {
  const value = metadata[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

function isMemberRole(value: string | undefined): value is MemberRole {
  return value !== undefined && (MEMBER_ROLES as readonly string[]).includes(value);
}

function roleLabel(value: string | undefined): string {
  return isMemberRole(value) ? MEMBER_ROLE_LABELS[value] : (value ?? 'unknown');
}

const quoted = (value: string | undefined) => (value ? ` “${value}”` : '');

const SUSPENSION_REASONS: Record<string, string> = {
  daily_cost_limit: 'daily cost limit reached',
  max_tokens_per_run: 'per-run token limit exceeded',
};

function suspensionReason(value: string | undefined): string {
  return (value !== undefined && Object.hasOwn(SUSPENSION_REASONS, value) ? SUSPENSION_REASONS[value] : undefined) ?? 'budget limit reached';
}

function changedFields(metadata: Record<string, unknown>): string[] {
  const value = metadata.changedFields;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function record(metadata: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = metadata[key];
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const POLICY_SWITCHES: [string, string][] = [
  ['lint', 'lint'],
  ['audit', 'dependency audit'],
  ['securityReview', 'security review'],
  ['qaReview', 'QA review'],
];

/** "…: dependency audit off, block at critical, fix rounds 2 → 0" from the policy before and after. */
function qualityPolicyChanges(metadata: Record<string, unknown>): string {
  const from = record(metadata, 'from');
  const to = record(metadata, 'to');
  const parts: string[] = [];
  for (const [key, word] of POLICY_SWITCHES) {
    if (typeof to[key] === 'boolean' && from[key] !== to[key]) parts.push(`${word} ${to[key] ? 'on' : 'off'}`);
  }
  if (typeof to.blockSeverity === 'string' && from.blockSeverity !== to.blockSeverity) parts.push(`block at ${to.blockSeverity}`);
  if (typeof to.maxRemediationRounds === 'number' && from.maxRemediationRounds !== to.maxRemediationRounds) {
    parts.push(typeof from.maxRemediationRounds === 'number' ? `fix rounds ${from.maxRemediationRounds} → ${to.maxRemediationRounds}` : `fix rounds ${to.maxRemediationRounds}`);
  }
  return parts.length > 0 ? `: ${parts.join(', ')}` : '';
}

const limitText = (value: unknown) => (typeof value === 'string' ? `$${value}` : 'no limit');

/** "…: daily cost limit $10.00 → $20.00, turned plan approval off" from viewer-visible before and after values. */
function settingsChanges(metadata: Record<string, unknown>): string {
  const fields = changedFields(metadata);
  const from = record(metadata, 'from');
  const to = record(metadata, 'to');
  const parts: string[] = [];
  if (fields.includes('dailyCostLimitUsd') && 'dailyCostLimitUsd' in to) {
    parts.push(`daily cost limit ${limitText(from.dailyCostLimitUsd)} → ${limitText(to.dailyCostLimitUsd)}`);
  }
  if (fields.includes('requirePlanApproval') && typeof to.requirePlanApproval === 'boolean') {
    parts.push(`turned plan approval ${to.requirePlanApproval ? 'on' : 'off'}`);
  }
  return parts.length > 0 ? `: ${parts.join(', ')}` : '';
}

const MCP_CHANGE_WORDS: Record<string, string> = {
  name: 'renamed',
  token: 'replaced the token',
  boardProvider: 'changed the board type',
  enabled: 'enabled or disabled it',
};

/** "…: renamed, replaced the token" from the changed field names (never their values). */
function mcpChanges(metadata: Record<string, unknown>): string {
  const value = metadata.changes;
  const fields = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : changedFields(metadata);
  const words = fields
    .map((field) => {
      if (field === 'enabled' && typeof metadata.enabled === 'boolean') return metadata.enabled ? 'enabled it' : 'disabled it';
      return Object.hasOwn(MCP_CHANGE_WORDS, field) ? MCP_CHANGE_WORDS[field] : undefined;
    })
    .filter((word): word is string => word !== undefined);
  return words.length > 0 ? `: ${words.join(', ')}` : '';
}

function providerWord(value: string | undefined): string | undefined {
  return value !== undefined && value !== 'none' && (BOARD_PROVIDERS as readonly string[]).includes(value) ? providerLabel(value as BoardProvider) : undefined;
}

const projectTarget = (name: string | undefined) => (name ? `project “${name}”` : 'a project');
const parenthesized = (value: string | undefined) => (value ? ` (${value})` : '');

export function describeAuditEntry(entry: AuditLogEntry): string {
  const actor = entry.actor?.name ?? 'System';
  const m = entry.metadata;
  const version = textOrNumber(m, 'version');
  switch (entry.action) {
    case AUDIT_ACTIONS.USER_SIGNED_UP:
      return `${actor} created their account`;
    case AUDIT_ACTIONS.USER_LOGGED_IN:
      return `${actor} signed in`;
    case AUDIT_ACTIONS.USER_LOGGED_OUT:
      return `${actor} signed out`;
    case AUDIT_ACTIONS.ORGANIZATION_CREATED:
      return `${actor} created the organization${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.SESSION_ORGANIZATION_SWITCHED:
      return `${actor} switched to this organization`;
    case AUDIT_ACTIONS.DEPARTMENT_CREATED:
      return `${actor} created department${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.DEPARTMENT_UPDATED:
      return `${actor} updated a department`;
    case AUDIT_ACTIONS.DEPARTMENT_DELETED:
      return `${actor} deleted department${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.AGENT_CREATED:
      return `${actor} registered agent${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.AGENT_UPDATED:
      // Phase 7 migration (REQ-7): agents suspended by the removed daily cost limit were re-enabled by the system.
      if (!entry.actor && text(m, 'reason') === 'dollar_limits_removed') return `System re-enabled agent${quoted(text(m, 'name'))}: dollar limits were removed`;
      return changedFields(m).includes('suspended') ? `${actor} re-enabled an agent and cleared its suspension` : `${actor} updated an agent`;
    case AUDIT_ACTIONS.AGENT_CONFIG_VERSION_CREATED:
      return version === undefined ? `${actor} saved a new agent configuration version` : `${actor} saved agent configuration version ${version}`;
    case AUDIT_ACTIONS.AGENT_DELETED:
      return `${actor} deleted agent${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.AGENT_ARCHIVED:
      return `${actor} archived agent${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.AGENT_SUSPENDED:
      return `${actor} suspended agent${quoted(text(m, 'name'))}: ${suspensionReason(text(m, 'reason'))}`;
    case AUDIT_ACTIONS.PROJECT_CREATED:
      return `${actor} created project${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.PROJECT_PAUSED:
      if (!entry.actor && text(m, 'reason') === 'org_daily_limit') {
        return `System paused ${projectTarget(text(m, 'name'))}: organization daily cost limit reached`;
      }
      return `${actor} paused ${projectTarget(text(m, 'name'))}`;
    case AUDIT_ACTIONS.PROJECT_RESUMED:
      return `${actor} resumed ${projectTarget(text(m, 'name'))}`;
    case AUDIT_ACTIONS.PROJECT_CANCELLED:
      return `${actor} cancelled ${projectTarget(text(m, 'name'))}`;
    case AUDIT_ACTIONS.TASK_RETRIED: {
      const title = text(m, 'taskTitle');
      const project = text(m, 'projectName');
      if (!title) return `${actor} retried a task`;
      return project ? `${actor} retried task “${title}” in project “${project}”` : `${actor} retried task “${title}”`;
    }
    case AUDIT_ACTIONS.APPROVAL_APPROVED: {
      const project = text(m, 'projectName');
      if (text(m, 'kind') === 'quality_gate') return project ? `${actor} accepted a quality gate in “${project}”` : `${actor} accepted a quality gate`;
      if (text(m, 'kind') === 'production_release') return project ? `${actor} approved a production release of “${project}”` : `${actor} approved a production release`;
      return project ? `${actor} approved the plan for “${project}”` : `${actor} approved a plan`;
    }
    case AUDIT_ACTIONS.APPROVAL_REJECTED: {
      // The decision reason is never shown here (it is not on the viewer allowlist either).
      const project = text(m, 'projectName');
      if (text(m, 'kind') === 'quality_gate') return project ? `${actor} rejected a quality gate in “${project}”` : `${actor} rejected a quality gate`;
      if (text(m, 'kind') === 'production_release') return project ? `${actor} rejected a production release of “${project}”` : `${actor} rejected a production release`;
      return project ? `${actor} rejected the plan for “${project}”` : `${actor} rejected a plan`;
    }
    case AUDIT_ACTIONS.DEFECT_RESOLVED: {
      const severity = text(m, 'severity');
      const subject = severity ? `a ${severity}-severity defect` : 'a defect';
      const status = text(m, 'status');
      if (status === 'accepted') return `${actor} accepted ${subject}`;
      if (status === 'wont_fix') return `${actor} marked ${subject} won’t fix`;
      return `${actor} resolved ${subject}`;
    }
    case AUDIT_ACTIONS.ORGANIZATION_QUALITY_POLICY_UPDATED:
      return `${actor} changed the quality policy${qualityPolicyChanges(m)}`;
    case AUDIT_ACTIONS.ORGANIZATION_SETTINGS_UPDATED:
      // History that changed the removed daily cost limit keeps its wording; a plan-approval change is a setting, not a limit.
      return `${actor} changed the organization’s ${changedFields(m).includes('dailyCostLimitUsd') ? 'limits' : 'settings'}${settingsChanges(m)}`;
    case AUDIT_ACTIONS.RELEASE_CREATED_MANUALLY:
      return `${actor} created a release for ${projectTarget(text(m, 'projectName'))}`;
    case AUDIT_ACTIONS.DEPLOYMENT_REQUESTED: {
      // The decision reason is never shown here (it is hidden from viewers in the API).
      const action = text(m, 'action');
      const environment = text(m, 'environment');
      const word = action === 'rollback' ? 'roll back' : (action ?? 'a deployment');
      return environment ? `${actor} requested ${word} on ${environment}` : `${actor} requested ${word}`;
    }
    case AUDIT_ACTIONS.DEPLOYMENT_CANCELLED: {
      const action = text(m, 'action');
      const environment = text(m, 'environment');
      const word = action === 'rollback' ? 'roll back' : (action ?? 'deployment');
      return environment ? `${actor} cancelled a ${word} request on ${environment}` : `${actor} cancelled a ${word} request`;
    }
    case AUDIT_ACTIONS.ENVIRONMENT_PORT_CHANGED: {
      const from = textOrNumber(m, 'from');
      const to = textOrNumber(m, 'to');
      return from && to ? `${actor} moved an environment from port ${from} to ${to}` : `${actor} moved an environment to another port`;
    }
    case AUDIT_ACTIONS.ORGANIZATION_RELEASE_POLICY_UPDATED:
      return `${actor} changed the release policy`;
    case AUDIT_ACTIONS.ORGANIZATION_SCHEDULING_UPDATED:
      return `${actor} changed scheduling`;
    case AUDIT_ACTIONS.MCP_CONNECTION_CREATED:
      return `${actor} added MCP server${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.MCP_CONNECTION_UPDATED:
      return `${actor} updated MCP server${quoted(text(m, 'name'))}${mcpChanges(m)}`;
    case AUDIT_ACTIONS.MCP_CONNECTION_DELETED:
      return `${actor} deleted MCP server${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.MCP_CONNECTION_TEST_REQUESTED:
      return `${actor} tested the connection to MCP server${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.MCP_CONNECTION_REAUTHORIZE_REQUESTED:
      return `${actor} started sign-in again for MCP server${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.MCP_CONNECTION_AUTHORIZED:
      return `${actor} signed in to MCP server${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.EXTERNAL_BOARD_SYNC_REQUESTED:
      return `${actor} refreshed board${quoted(text(m, 'boardName') ?? text(m, 'name'))}`;
    case AUDIT_ACTIONS.EXTERNAL_BOARD_DETAILS_REQUESTED: {
      const count = textOrNumber(m, 'itemCount');
      const board = quoted(text(m, 'boardName') ?? text(m, 'name'));
      const subject = count === undefined ? 'task details' : `details of ${count} ${count === '1' ? 'task' : 'tasks'}`;
      return board ? `${actor} read ${subject} from board${board}` : `${actor} read ${subject} from a board`;
    }
    case AUDIT_ACTIONS.PROJECT_IMPORTED: {
      const count = textOrNumber(m, 'itemCount');
      const provider = providerWord(text(m, 'provider'));
      const tasks = count === undefined ? 'tasks' : `${count} ${count === '1' ? 'task' : 'tasks'}`;
      const name = text(m, 'projectName') ?? text(m, 'name');
      return `${actor} imported ${tasks}${provider ? ` from ${provider}` : ''} as ${projectTarget(name)}`;
    }
    // ADR 0020. Logins, repository and branch names are hidden from viewers by the API, so each has a fallback.
    case AUDIT_ACTIONS.GITHUB_CONNECTED:
      return `${actor} connected GitHub${parenthesized(text(m, 'ownerLogin'))}`;
    case AUDIT_ACTIONS.GITHUB_RECONNECTED:
      return `${actor} replaced the GitHub token${parenthesized(text(m, 'ownerLogin'))}`;
    case AUDIT_ACTIONS.GITHUB_VERIFIED: {
      const result = text(m, 'result');
      return result === 'active' ? `${actor} checked the GitHub connection: working` : result === 'invalid' ? `${actor} checked the GitHub connection: not working` : `${actor} checked the GitHub connection`;
    }
    case AUDIT_ACTIONS.GITHUB_DISCONNECTED:
      return `${actor} disconnected GitHub${parenthesized(text(m, 'ownerLogin'))}`;
    case AUDIT_ACTIONS.REPOSITORY_LINKED:
      return `${actor} linked ${text(m, 'fullName') ?? 'a GitHub repository'} to ${projectTarget(text(m, 'projectName'))}`;
    case AUDIT_ACTIONS.REPOSITORY_LINK_RETRIED:
      return `${actor} checked ${text(m, 'fullName') ?? 'a linked repository'} again`;
    case AUDIT_ACTIONS.REPOSITORY_LINK_REMOVED:
      return `${actor} removed the link between ${text(m, 'fullName') ?? 'a repository'} and ${projectTarget(text(m, 'projectName'))}`;
    case AUDIT_ACTIONS.REPOSITORY_BRANCH_CREATED: {
      const branch = text(m, 'branch');
      return branch ? `${actor} created branch ${branch}` : `${actor} created a branch`;
    }
    case AUDIT_ACTIONS.REPOSITORY_TARGET_BRANCH_CHANGED: {
      const from = text(m, 'from');
      const to = text(m, 'to');
      return from && to ? `${actor} changed the target branch from ${from} to ${to}` : `${actor} changed a repository’s target branch`;
    }
    case AUDIT_ACTIONS.INVITATION_CREATED:
      return `${actor} invited ${text(m, 'email') ?? 'someone'} as ${roleLabel(text(m, 'role'))}`;
    case AUDIT_ACTIONS.INVITATION_REVOKED:
      return `${actor} revoked the invitation for ${text(m, 'email') ?? 'someone'}`;
    case AUDIT_ACTIONS.INVITATION_ACCEPTED:
      return `${actor} joined as ${roleLabel(text(m, 'role'))}`;
    case AUDIT_ACTIONS.MEMBER_ROLE_CHANGED:
      return `${actor} changed a member’s role from ${roleLabel(text(m, 'from'))} to ${roleLabel(text(m, 'to'))}`;
    case AUDIT_ACTIONS.MEMBER_REMOVED:
      return `${actor} removed ${text(m, 'email') ?? 'a member'}`;
    default:
      return `Unknown action: ${entry.action}`;
  }
}
