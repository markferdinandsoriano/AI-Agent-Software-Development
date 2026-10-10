import { z } from 'zod';
import { isoDateTimeSchema, paginatedSchema } from './common.ts';

export const AUDIT_ACTIONS = {
  USER_SIGNED_UP: 'user.signed_up',
  USER_LOGGED_IN: 'user.logged_in',
  USER_LOGGED_OUT: 'user.logged_out',
  ORGANIZATION_CREATED: 'organization.created',
  SESSION_ORGANIZATION_SWITCHED: 'session.organization_switched',
  DEPARTMENT_CREATED: 'department.created',
  DEPARTMENT_UPDATED: 'department.updated',
  DEPARTMENT_DELETED: 'department.deleted',
  AGENT_CREATED: 'agent.created',
  AGENT_UPDATED: 'agent.updated',
  AGENT_CONFIG_VERSION_CREATED: 'agent.config_version_created',
  /** Historical: agents were hard-deleted before Phase 2A. Kept so existing audit rows still describe. */
  AGENT_DELETED: 'agent.deleted',
  AGENT_ARCHIVED: 'agent.archived',
  /** Written by the orchestrator (actor null) when budget enforcement suspends an agent. */
  AGENT_SUSPENDED: 'agent.suspended',
  PROJECT_CREATED: 'project.created',
  /** Actor null with metadata.reason 'org_daily_limit' when the orchestrator pauses on the organization limit. */
  PROJECT_PAUSED: 'project.paused',
  PROJECT_RESUMED: 'project.resumed',
  PROJECT_CANCELLED: 'project.cancelled',
  TASK_RETRIED: 'task.retried',
  APPROVAL_APPROVED: 'approval.approved',
  APPROVAL_REJECTED: 'approval.rejected',
  ORGANIZATION_SETTINGS_UPDATED: 'organization.settings_updated',
  /** Phase 5: the quality policy changed (metadata `from`, `to`). */
  ORGANIZATION_QUALITY_POLICY_UPDATED: 'organization.quality_policy_updated',
  /** Phase 5: an Admin resolved a non-blocking defect (metadata `status`, `severity`, `source`, `decisionReason`). */
  DEFECT_RESOLVED: 'defect.resolved',
  INVITATION_CREATED: 'invitation.created',
  INVITATION_REVOKED: 'invitation.revoked',
  INVITATION_ACCEPTED: 'invitation.accepted',
  MEMBER_ROLE_CHANGED: 'member.role_changed',
  MEMBER_REMOVED: 'member.removed',
} as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export const AUDIT_TARGET_TYPES = [
  'organization',
  'user',
  'session',
  'department',
  'agent',
  'agent_config_version',
  'invitation',
  'membership',
  'project',
  'task',
  'approval',
  'defect',
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

export const auditLogEntrySchema = z.object({
  id: z.uuid(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.uuid().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  actor: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  ip: z.string().nullable(),
  createdAt: isoDateTimeSchema,
});
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;

export const auditLogListResponseSchema = paginatedSchema(auditLogEntrySchema);
