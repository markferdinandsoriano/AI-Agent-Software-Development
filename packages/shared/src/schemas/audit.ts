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
  /**
   * Phase 7: the migration that removed dollar limits re-enabled each agent suspended for `daily_cost_limit` with one
   * `agent.updated` entry, actor null, metadata `{ reason: 'dollar_limits_removed', from: {...}, to: {...} }`.
   */
  AGENT_UPDATED: 'agent.updated',
  AGENT_CONFIG_VERSION_CREATED: 'agent.config_version_created',
  /** Historical: agents were hard-deleted before Phase 2A. Kept so existing audit rows still describe. */
  AGENT_DELETED: 'agent.deleted',
  AGENT_ARCHIVED: 'agent.archived',
  /** Written by the orchestrator (actor null) when a run goes over the agent's tokens-per-run limit (before Phase 7 also a daily cost limit). */
  AGENT_SUSPENDED: 'agent.suspended',
  PROJECT_CREATED: 'project.created',
  /** Legacy: actor null with metadata.reason 'org_daily_limit' when the removed organization limit paused a project. */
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
  /** Phase 6: an Admin created the release task of a project that had none (metadata `projectName`, `taskId`). */
  RELEASE_CREATED_MANUALLY: 'release.created_manually',
  /**
   * Phase 6: a deployment was requested (manual: the member; pipeline and reconcile: actor null). Metadata `action`,
   * `environment`, `environmentId`, `releaseId`, `trigger`, `status`, `decisionReason` (hidden from viewers).
   */
  DEPLOYMENT_REQUESTED: 'deployment.requested',
  /** Phase 6: a waiting deployment was cancelled (by a member, or by the project's cancel). */
  DEPLOYMENT_CANCELLED: 'deployment.cancelled',
  /** Phase 6 (A-17): the worker moved an environment to a new port (system actor; metadata `from`, `to`). */
  ENVIRONMENT_PORT_CHANGED: 'environment.port_changed',
  /** Phase 6: the release policy changed (metadata `from`, `to`). */
  ORGANIZATION_RELEASE_POLICY_UPDATED: 'organization.release_policy_updated',
  /** Phase 6: a run cap changed (metadata `from`, `to`). */
  ORGANIZATION_SCHEDULING_UPDATED: 'organization.scheduling_updated',
  /** ADR 0019: an Admin added an MCP server (metadata `connectionId`, `name`, `host`, `authType`). */
  MCP_CONNECTION_CREATED: 'mcp_connection.created',
  /** Renamed, token replaced, provider overridden, enabled or disabled (metadata `changes`: field names only). */
  MCP_CONNECTION_UPDATED: 'mcp_connection.updated',
  MCP_CONNECTION_DELETED: 'mcp_connection.deleted',
  MCP_CONNECTION_TEST_REQUESTED: 'mcp_connection.test_requested',
  MCP_CONNECTION_REAUTHORIZE_REQUESTED: 'mcp_connection.reauthorize_requested',
  /** Written by the worker when the OAuth exchange succeeds; the actor is the admin who started sign-in. */
  MCP_CONNECTION_AUTHORIZED: 'mcp_connection.authorized',
  EXTERNAL_BOARD_SYNC_REQUESTED: 'external_board.sync_requested',
  /** Amendment 2: ticket descriptions requested for an import (metadata `itemCount`). */
  EXTERNAL_BOARD_DETAILS_REQUESTED: 'external_board.details_requested',
  /** A project was created from external tickets (metadata `importId`, `connectionId`, `provider`, `itemCount`). */
  PROJECT_IMPORTED: 'project.imported',
  /** ADR 0020: GitHub connection (metadata `ownerLogin`, `ownerType`, `tokenLast4`; hidden from viewers). Never the token. */
  GITHUB_CONNECTED: 'github.connected',
  GITHUB_RECONNECTED: 'github.reconnected',
  /** Metadata `result` (active | invalid), `statusDetail`. */
  GITHUB_VERIFIED: 'github.verified',
  /** Metadata `ownerLogin`. */
  GITHUB_DISCONNECTED: 'github.disconnected',
  /** Metadata `projectId`, `projectName`, `fullName`, `targetBranch`, `createdBranch`. */
  REPOSITORY_LINKED: 'repository.linked',
  /** Metadata `projectId`, `projectName`, `fullName`. */
  REPOSITORY_LINK_RETRIED: 'repository.link_retried',
  REPOSITORY_LINK_REMOVED: 'repository.link_removed',
  /** Metadata `branch` (hidden from viewers), `from` (source branch or commit sha). */
  REPOSITORY_BRANCH_CREATED: 'repository.branch_created',
  /** Metadata `from`, `to` (branch names, visible to viewers). */
  REPOSITORY_TARGET_BRANCH_CHANGED: 'repository.target_branch_changed',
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
  'release',
  'environment',
  'deployment',
  'mcp_connection',
  'external_board',
  'github_connection',
  'repository',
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
