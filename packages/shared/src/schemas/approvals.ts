import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import { APPROVAL_KINDS, APPROVAL_STATUSES, APPROVAL_SUBJECT_TYPES, PROJECT_STATUSES } from '../orchestration.ts';
import { ENGINEERING_TASK_ROLES, ESTIMATES } from './agent-outputs.ts';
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

/** An engineering task as captured in the `technical_plan` approval snapshot (Phase 4). Model-authored text: plain text. */
export const technicalPlanTaskSchema = z.object({
  taskId: z.uuid(),
  key: z.string(),
  title: z.string(),
  role: z.enum(ENGINEERING_TASK_ROLES),
  objective: z.string(),
  acceptanceCriteria: z.array(z.string()),
  /** Keys of other engineering tasks of this plan. */
  dependsOn: z.array(z.string()),
  estimate: z.enum(ESTIMATES),
  /** Requirement and story ids the task fulfils (US, FR, NFR, ST). */
  traceIds: z.array(z.string()),
  /** False for tasks that never run now (SECURITY and QA wait for Phase 5; no eligible agent). */
  runnable: z.boolean(),
  /** The agent assigned when the plan was made (oldest eligible of the role); null when none. */
  agentName: z.string().nullable(),
});
export type TechnicalPlanTask = z.infer<typeof technicalPlanTaskSchema>;

/** The `technical_plan` payload: the Engineering Lead's summary, its artifact and every engineering task. */
export const technicalPlanPayloadSchema = z.object({
  summary: z.string(),
  /** The technical_plan artifact the tasks come from (GET /artifacts/:id). */
  technicalPlanArtifactId: z.uuid(),
  /** The Engineering Lead agent that wrote the plan. */
  engineeringLead: z.object({ id: z.uuid(), name: z.string() }),
  tasks: z.array(technicalPlanTaskSchema),
});
export type TechnicalPlanPayload = z.infer<typeof technicalPlanPayloadSchema>;

const approvalBaseSchema = z.object({
  id: z.uuid(),
  subjectType: z.enum(APPROVAL_SUBJECT_TYPES),
  subjectId: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string(), status: z.enum(PROJECT_STATUSES) }),
  status: z.enum(APPROVAL_STATUSES),
  createdAt: isoDateTimeSchema,
  decidedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  decidedAt: isoDateTimeSchema.nullable(),
  /** The rejection reason (A-22: visible to every member, like briefs). */
  reason: z.string().nullable(),
});

/**
 * An approval, discriminated by `kind`: `project_plan` (the CEO's delegations, Phase 2B) or `technical_plan` (the
 * Engineering Lead's engineering tasks, Phase 4). Approving moves only the tasks listed in its own payload.
 */
export const approvalSchema = z.discriminatedUnion('kind', [
  approvalBaseSchema.extend({ kind: z.literal('project_plan'), payload: projectPlanPayloadSchema }),
  approvalBaseSchema.extend({ kind: z.literal('technical_plan'), payload: technicalPlanPayloadSchema }),
]);
export type Approval = z.infer<typeof approvalSchema>;
export type ProjectPlanApproval = Extract<Approval, { kind: 'project_plan' }>;
export type TechnicalPlanApproval = Extract<Approval, { kind: 'technical_plan' }>;

export const approvalKindSchema = z.enum(APPROVAL_KINDS);

/** A project's pending approval as embedded in the project detail. */
export const pendingApprovalSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.uuid(), kind: z.literal('project_plan'), createdAt: isoDateTimeSchema, payload: projectPlanPayloadSchema }),
  z.object({ id: z.uuid(), kind: z.literal('technical_plan'), createdAt: isoDateTimeSchema, payload: technicalPlanPayloadSchema }),
]);
export type PendingApproval = z.infer<typeof pendingApprovalSchema>;

/** The task ids an approval's payload lists (the only tasks its decision moves). */
export function approvalTaskIds(payload: { tasks: readonly { taskId: string }[] }): string[] {
  return payload.tasks.map((task) => task.taskId);
}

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
