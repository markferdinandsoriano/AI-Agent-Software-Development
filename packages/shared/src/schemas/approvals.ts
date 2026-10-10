import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import { APPROVAL_KINDS, APPROVAL_STATUSES, APPROVAL_SUBJECT_TYPES, PROJECT_STATUSES } from '../orchestration.ts';
import { hasNoNullCharacters, isoDateTimeSchema, NULL_CHARACTER_MESSAGE, paginationQuerySchema } from './common.ts';

export const APPROVAL_REASON_MAX_LENGTH = 1000;

/** A delegated task as captured in the plan snapshot (A-24). Model-authored text: render as plain text. */
export const planTaskSchema = z.object({
  taskId: z.uuid(),
  key: z.string(),
  title: z.string(),
  role: z.enum(AGENT_ROLES),
  objective: z.string(),
  acceptanceCriteria: z.array(z.string()),
  dependsOn: z.array(z.string()),
  /** False for delegations recorded as blocked (role not runnable yet, no eligible agent); they never run. */
  runnable: z.boolean(),
});
export type PlanTask = z.infer<typeof planTaskSchema>;

/** The `project_plan` payload: the CEO's summary and every delegation. */
export const projectPlanPayloadSchema = z.object({ summary: z.string(), tasks: z.array(planTaskSchema) });
export type ProjectPlanPayload = z.infer<typeof projectPlanPayloadSchema>;

export const approvalSchema = z.object({
  id: z.uuid(),
  kind: z.enum(APPROVAL_KINDS),
  subjectType: z.enum(APPROVAL_SUBJECT_TYPES),
  subjectId: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string(), status: z.enum(PROJECT_STATUSES) }),
  status: z.enum(APPROVAL_STATUSES),
  payload: projectPlanPayloadSchema,
  createdAt: isoDateTimeSchema,
  decidedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  decidedAt: isoDateTimeSchema.nullable(),
  /** The rejection reason (A-22: visible to every member, like briefs). */
  reason: z.string().nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;

/** GET /approvals: pending first (oldest first), then decided ones newest first. */
export const approvalListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(APPROVAL_STATUSES).optional(),
});
export type ApprovalListQuery = z.infer<typeof approvalListQuerySchema>;

export const approvalListResponseSchema = z.object({
  items: z.array(approvalSchema),
  nextCursor: z.uuid().nullable(),
  /** Pending approvals in the organization (nav badge), regardless of filters. */
  pendingCount: z.number().int().nonnegative(),
});
export type ApprovalListResponse = z.infer<typeof approvalListResponseSchema>;

export const rejectApprovalBodySchema = z.object({
  reason: z
    .string()
    .trim()
    .normalize('NFC')
    .min(1, 'Required')
    .max(APPROVAL_REASON_MAX_LENGTH, `Must be at most ${APPROVAL_REASON_MAX_LENGTH} characters`)
    .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE }),
});
export type RejectApprovalBody = z.infer<typeof rejectApprovalBodySchema>;
