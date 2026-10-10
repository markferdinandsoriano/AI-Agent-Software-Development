import { AUDIT_ACTIONS, type AuditLogEntry, MEMBER_ROLE_LABELS, MEMBER_ROLES, type MemberRole } from '@aico/shared';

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
