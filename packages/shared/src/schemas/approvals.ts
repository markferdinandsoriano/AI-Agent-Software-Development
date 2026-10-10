import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import {
  APPROVAL_KINDS,
  APPROVAL_STATUSES,
  APPROVAL_SUBJECT_TYPES,
  DEFECT_SOURCES,
  DEFECT_STATUSES,
  GATE_STATUSES,
  PROJECT_STATUSES,
  QUALITY_GATE_STOP_REASONS,
  QUALITY_GATES,
  SEVERITIES,
} from '../orchestration.ts';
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
  /** Null for the orchestrator-added `qa-test-plan` task (Phase 5, A-12). */
  estimate: z.enum(ESTIMATES).nullable(),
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

/** The quality-gate payload lists at most this many blocking defects, with the total count (A-25). */
export const QUALITY_GATE_MAX_LISTED_DEFECTS = 100;

/**
 * The `quality_gate` payload (Phase 5, REQ-7): a snapshot taken when the pull request stopped. Defect titles and paths
 * are agent-authored text (render as text). Accepting accepts every open blocking defect of the pull request.
 */
export const qualityGatePayloadSchema = z.object({
  taskId: z.uuid(),
  taskTitle: z.string(),
  taskKey: z.string().nullable(),
  role: z.enum(AGENT_ROLES),
  pullRequest: z.object({
    id: z.uuid(),
    number: z.number().int().positive(),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
    branch: z.string(),
    externalUrl: z.url({ protocol: /^https$/ }).nullable(),
  }),
  /** Remediation rounds that ran, and the snapshot's maximum. */
  rounds: z.number().int().nonnegative(),
  maxRounds: z.number().int().nonnegative(),
  stoppedBecause: z.enum(QUALITY_GATE_STOP_REASONS),
  gates: z.array(z.object({ gate: z.enum(QUALITY_GATES), status: z.enum(GATE_STATUSES) })),
  blockingDefects: z
    .array(
      z.object({
        defectId: z.uuid(),
        source: z.enum(DEFECT_SOURCES),
        severity: z.enum(SEVERITIES),
        category: z.string(),
        title: z.string(),
        path: z.string().nullable(),
        line: z.number().int().positive().nullable(),
      }),
    )
    .max(QUALITY_GATE_MAX_LISTED_DEFECTS),
  blockingDefectCount: z.number().int().nonnegative(),
});
export type QualityGatePayload = z.infer<typeof qualityGatePayloadSchema>;

const approvalBaseSchema = z.object({
  id: z.uuid(),
  /** `project` for plan approvals; `task` for `quality_gate` (Phase 5). */
  subjectType: z.enum(APPROVAL_SUBJECT_TYPES),
  subjectId: z.uuid(),
  /** Phase 5: the approval's project (every kind). */
  projectId: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string(), status: z.enum(PROJECT_STATUSES) }),
  /** Phase 5: the task a `quality_gate` approval is about; null for plan approvals. Title is model text. */
  task: z.object({ id: z.uuid(), title: z.string() }).nullable(),
  status: z.enum(APPROVAL_STATUSES),
  createdAt: isoDateTimeSchema,
  decidedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  decidedAt: isoDateTimeSchema.nullable(),
  /**
   * The decision reason: the rejection reason, and from Phase 5 the approve reason when one was given (required for
   * `quality_gate`, A-24). Null for a VIEWER, for every kind (Phase 5 fix S5-9, like `decisionReason` in the audit log).
   */
  reason: z.string().nullable(),
});

/**
 * An approval, discriminated by `kind`: `project_plan` (the CEO's delegations, Phase 2B), `technical_plan` (the
 * Engineering Lead's engineering tasks, Phase 4) or `quality_gate` (a blocked pull request, Phase 5). Approving moves
 * only the tasks listed in (or named by) its own payload.
 */
export const approvalSchema = z.discriminatedUnion('kind', [
  approvalBaseSchema.extend({ kind: z.literal('project_plan'), payload: projectPlanPayloadSchema }),
  approvalBaseSchema.extend({ kind: z.literal('technical_plan'), payload: technicalPlanPayloadSchema }),
  approvalBaseSchema.extend({
    kind: z.literal('quality_gate'),
    payload: qualityGatePayloadSchema,
    /** The current status of each listed defect (the snapshot's list, for the decided view). */
    currentDefectStatuses: z.array(z.object({ defectId: z.uuid(), status: z.enum(DEFECT_STATUSES) })),
  }),
]);
export type Approval = z.infer<typeof approvalSchema>;
export type ProjectPlanApproval = Extract<Approval, { kind: 'project_plan' }>;
export type TechnicalPlanApproval = Extract<Approval, { kind: 'technical_plan' }>;
export type QualityGateApproval = Extract<Approval, { kind: 'quality_gate' }>;

export const approvalKindSchema = z.enum(APPROVAL_KINDS);

/** A project's pending approval as embedded in the project detail. */
export const pendingApprovalSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.uuid(), kind: z.literal('project_plan'), createdAt: isoDateTimeSchema, payload: projectPlanPayloadSchema }),
  z.object({ id: z.uuid(), kind: z.literal('technical_plan'), createdAt: isoDateTimeSchema, payload: technicalPlanPayloadSchema }),
  z.object({ id: z.uuid(), kind: z.literal('quality_gate'), createdAt: isoDateTimeSchema, payload: qualityGatePayloadSchema }),
]);
export type PendingApproval = z.infer<typeof pendingApprovalSchema>;

/** The task ids an approval's payload lists (the only tasks its decision moves): a plan's tasks, or a quality gate's task. */
export function approvalTaskIds(payload: { tasks: readonly { taskId: string }[] } | { taskId: string }): string[] {
  return 'tasks' in payload ? payload.tasks.map((task) => task.taskId) : [payload.taskId];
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

/** A decision reason: 1–1000 characters after trimming. */
export const decisionReasonSchema = z
  .string()
  .trim()
  .normalize('NFC')
  .min(1, 'Required')
  .max(APPROVAL_REASON_MAX_LENGTH, `Must be at most ${APPROVAL_REASON_MAX_LENGTH} characters`)
  .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE });

export const rejectApprovalBodySchema = z.object({ reason: decisionReasonSchema });
export type RejectApprovalBody = z.infer<typeof rejectApprovalBodySchema>;

/**
 * POST /approvals/:id/approve (Phase 5, REQ-62): an optional body. `reason` is required for `quality_gate` (missing:
 * 400 VALIDATION_FAILED) and stored when given for the other kinds (A-24).
 */
export const approveApprovalBodySchema = z.strictObject({ reason: decisionReasonSchema.optional() }).nullish();
export type ApproveApprovalBody = z.infer<typeof approveApprovalBodySchema>;
