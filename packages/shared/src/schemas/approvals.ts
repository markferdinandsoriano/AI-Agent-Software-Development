import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import {
  APPROVAL_KINDS,
  APPROVAL_STATUSES,
  APPROVAL_SUBJECT_TYPES,
  APPROVER_ROLES,
  DEFECT_SOURCES,
  DEFECT_STATUSES,
  ENVIRONMENT_NAMES,
  GATE_STATUSES,
  PRODUCTION_APPROVAL_MODES,
  PRODUCTION_ASKED_BECAUSE,
  PRODUCTION_RELEASE_MAX_LISTED_DEFECTS,
  PROJECT_STATUSES,
  QUALITY_GATE_STOP_REASONS,
  QUALITY_GATES,
  RELEASE_REVIEW_VERDICTS,
  REPOSITORY_PROVIDERS,
  SEVERITIES,
  TASK_KINDS,
} from '../orchestration.ts';
import { ENGINEERING_TASK_ROLES, ESTIMATES } from './agent-outputs.ts';
import { ENVIRONMENT_URL_PATTERN } from '../release.ts';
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

/**
 * An engineering task as captured in the `technical_plan` approval snapshot (Phase 4). Model-authored text: plain text.
 * Phase 6 (A-24): `kind` is `release` for the orchestrator-added release task, whose role is ENGINEERING_LEAD (snapshots
 * written before Phase 6 have no kind: `work`).
 */
export const technicalPlanTaskSchema = z
  .object({
  taskId: z.uuid(),
  key: z.string(),
  title: z.string(),
  kind: z.enum(TASK_KINDS).default('work'),
  role: z.enum([...ENGINEERING_TASK_ROLES, 'ENGINEERING_LEAD']),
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
  })
  .refine((task) => (task.role === 'ENGINEERING_LEAD') === (task.kind === 'release'), {
    message: 'Only the release task has the ENGINEERING_LEAD role',
    path: ['role'],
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
  /** ADR 0018: the repository's target branch the pull request would merge into (absent in older approvals). */
  targetBranch: z.string().optional(),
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

/**
 * The `production_release` payload (Phase 6, REQ-12): a snapshot taken when production waited for a person. Subject
 * `task` (the release pipeline) or `deployment` (a manual production deploy). Defect titles are agent text.
 */
export const productionReleasePayloadSchema = z.object({
  releaseId: z.uuid(),
  version: z.string(),
  candidate: z.number().int().positive(),
  tag: z.string(),
  commitSha: z.string().regex(/^[0-9a-f]{40}$/),
  imageId: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  projectName: z.string(),
  /** Where the project's repository lives (`github`: tags and a GitHub release are published on promotion). */
  repositoryProvider: z.enum(REPOSITORY_PROVIDERS),
  /** ADR 0018: the repository's target branch the release was cut from. Absent in payloads written before ADR 0018. */
  targetBranch: z.string().optional(),
  trigger: z.enum(['release_pipeline', 'manual']),
  deploymentId: z.uuid().nullable(),
  requestedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  verdict: z.enum(['passed', 'risk']),
  policy: z.object({ productionApproval: z.enum(PRODUCTION_APPROVAL_MODES), approverRole: z.enum(APPROVER_ROLES), separationOfDuties: z.boolean() }),
  askedBecause: z.enum(PRODUCTION_ASKED_BECAUSE),
  verification: z.object({
    health: z.enum(['passed', 'failed', 'not_run']),
    probes: z.enum(['passed', 'failed', 'not_run']),
    smoke: z.enum(['passed', 'failed', 'skipped', 'not_run']),
    securityReview: z.enum(RELEASE_REVIEW_VERDICTS).nullable(),
    qaVerification: z.enum(RELEASE_REVIEW_VERDICTS).nullable(),
  }),
  /** Defects in scope (accepted or won't-fix ones of changelog tasks, audit advisories, open release defects), ≤ 100. */
  defectsInScope: z
    .array(
      z.object({
        defectId: z.uuid(),
        source: z.enum(DEFECT_SOURCES),
        severity: z.enum(SEVERITIES),
        title: z.string(),
        status: z.enum(DEFECT_STATUSES),
        blocking: z.boolean(),
        /** True for a release defect (found on this release cycle). */
        release: z.boolean(),
      }),
    )
    .max(PRODUCTION_RELEASE_MAX_LISTED_DEFECTS),
  defectsInScopeCount: z.number().int().nonnegative(),
  /** Approving accepts these (a reason is then required). */
  openBlockingReleaseDefectIds: z.array(z.uuid()),
  /**
   * The staging environment's URL when the approval was created (environmentUrl, S6-2). Snapshots written before S6-2
   * hold `http://127.0.0.1:<port>`, which still parses (stored payloads are never rewritten).
   */
  stagingUrl: z
    .string()
    .refine((url) => ENVIRONMENT_URL_PATTERN.test(url) || /^http:\/\/127\.0\.0\.1:[0-9]{4,5}$/.test(url), 'Not an environment URL')
    .nullable(),
  /** The release report version written with the approval (GET /releases/:id/report?version=). */
  reportId: z.uuid().nullable(),
  reportVersion: z.number().int().positive().nullable(),
});
export type ProductionReleasePayload = z.infer<typeof productionReleasePayloadSchema>;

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
  /** Phase 6: the deployment a manual `production_release` approval is about; null otherwise. */
  deployment: z.object({ id: z.uuid(), environmentId: z.uuid(), environmentName: z.enum(ENVIRONMENT_NAMES) }).nullable(),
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
  approvalBaseSchema.extend({
    kind: z.literal('production_release'),
    payload: productionReleasePayloadSchema,
    currentDefectStatuses: z.array(z.object({ defectId: z.uuid(), status: z.enum(DEFECT_STATUSES) })),
    /**
     * Whether the caller may decide it, and why not: `approver_role` (the policy's approver role is OWNER), or
     * separation of duties (`accepted_risk_in_scope`, `requested_deployment`). Null when the caller may decide (or it
     * is decided).
     */
    decisionBlockedReason: z.enum(['approver_role', 'accepted_risk_in_scope', 'requested_deployment']).nullable(),
  }),
]);
export type Approval = z.infer<typeof approvalSchema>;
export type ProjectPlanApproval = Extract<Approval, { kind: 'project_plan' }>;
export type TechnicalPlanApproval = Extract<Approval, { kind: 'technical_plan' }>;
export type QualityGateApproval = Extract<Approval, { kind: 'quality_gate' }>;
export type ProductionReleaseApproval = Extract<Approval, { kind: 'production_release' }>;

export const approvalKindSchema = z.enum(APPROVAL_KINDS);

/** A project's pending approval as embedded in the project detail. */
export const pendingApprovalSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.uuid(), kind: z.literal('project_plan'), createdAt: isoDateTimeSchema, payload: projectPlanPayloadSchema }),
  z.object({ id: z.uuid(), kind: z.literal('technical_plan'), createdAt: isoDateTimeSchema, payload: technicalPlanPayloadSchema }),
  z.object({ id: z.uuid(), kind: z.literal('quality_gate'), createdAt: isoDateTimeSchema, payload: qualityGatePayloadSchema }),
  z.object({ id: z.uuid(), kind: z.literal('production_release'), createdAt: isoDateTimeSchema, payload: productionReleasePayloadSchema }),
]);
export type PendingApproval = z.infer<typeof pendingApprovalSchema>;

/** The task ids an approval's payload lists (the only tasks its decision moves): a plan's tasks, or a quality gate's task. */
export function approvalTaskIds(payload: { tasks: readonly { taskId: string }[] } | { taskId: string } | ProductionReleasePayload): string[] {
  if ('tasks' in payload) return payload.tasks.map((task) => task.taskId);
  // A production release lists no task (its subject is the release task or a deployment).
  return 'taskId' in payload ? [payload.taskId] : [];
}

/** Phase 6: `production_release` approve reasons are required when the payload lists open blocking defects (REQ-67). */
export function productionApprovalNeedsReason(payload: Pick<ProductionReleasePayload, 'openBlockingReleaseDefectIds'>): boolean {
  return payload.openBlockingReleaseDefectIds.length > 0;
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
