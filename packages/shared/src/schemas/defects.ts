import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import {
  DEFECT_RESOLUTION_STATUSES,
  DEFECT_SOURCES,
  DEFECT_STATUSES,
  PULL_REQUEST_STATUSES,
  REVIEW_KINDS,
  RUN_PURPOSES,
  SECRET_RULE_IDS,
  SEVERITIES,
} from '../orchestration.ts';
import { decisionReasonSchema } from './approvals.ts';
import { isoDateTimeSchema, paginationQuerySchema, repeatableQueryParam } from './common.ts';

/**
 * Phase 5 defects (REQ-42–43, REQ-57–59): tracked review findings, dependency advisories and non-blocking secret hits.
 * Title, description, recommendation, category and path are agent- or tool-authored text: render as text only.
 */

export const defectListQuerySchema = paginationQuerySchema.extend({
  limit: paginationQuerySchema.shape.limit.unwrap().default(50),
  projectId: z.uuid().optional(),
  pullRequestId: z.uuid().optional(),
  taskId: z.uuid().optional(),
  repositoryId: z.uuid().optional(),
  /** Phase 6: the defects of one release candidate. */
  releaseId: z.uuid().optional(),
  status: repeatableQueryParam(z.enum(DEFECT_STATUSES)).optional(),
  severity: repeatableQueryParam(z.enum(SEVERITIES)).optional(),
  source: repeatableQueryParam(z.enum(DEFECT_SOURCES)).optional(),
});
export type DefectListQuery = z.infer<typeof defectListQuerySchema>;

export const defectSchema = z.object({
  id: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string() }),
  repositoryId: z.uuid(),
  task: z.object({ id: z.uuid(), title: z.string(), key: z.string().nullable(), role: z.enum(AGENT_ROLES) }),
  /** The pull request that found it (audit defects: the first that reported the advisory). */
  pullRequest: z
    .object({
      id: z.uuid(),
      number: z.number().int().positive(),
      status: z.enum(PULL_REQUEST_STATUSES),
      /** ADR 0018 (C-27): the branch it targets (recorded at open; the repository's target branch for older pull requests). */
      baseBranch: z.string(),
    })
    .nullable(),
  reviewId: z.uuid().nullable(),
  /** Phase 6: the release candidate a release defect (smoke, release reviews) was found on; null otherwise. */
  release: z.object({ id: z.uuid(), version: z.string(), candidate: z.number().int().positive(), tag: z.string() }).nullable(),
  /** Phase 6: the release review that found it. */
  releaseReviewId: z.uuid().nullable(),
  source: z.enum(DEFECT_SOURCES),
  severity: z.enum(SEVERITIES),
  category: z.string(),
  /** `CWE-n`, text only. */
  cwe: z.string().nullable(),
  title: z.string(),
  description: z.string(),
  recommendation: z.string(),
  path: z.string().nullable(),
  line: z.number().int().positive().nullable(),
  /** Severity at or above the policy snapshot's blockSeverity when created; never recomputed. */
  blocking: z.boolean(),
  /** False for audit advisories, `dependency` findings and protected paths: the coding agent is never asked. */
  remediable: z.boolean(),
  status: z.enum(DEFECT_STATUSES),
  /** The review round (or remediation round) that found it. */
  round: z.number().int().nonnegative(),
  resolvedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Defect = z.infer<typeof defectSchema>;

const countRecord = <T extends readonly [string, ...string[]]>(values: T) =>
  z.object(Object.fromEntries(values.map((v) => [v, z.number().int().nonnegative()])) as Record<T[number], z.ZodNumber>);

/**
 * GET /defects: newest first. `counts` are facets over the other filters, never the cursor: by status ignoring the
 * status filter, by severity ignoring the severity filter. Foreign filter ids → an empty page.
 */
export const defectListResponseSchema = z.object({
  items: z.array(defectSchema),
  nextCursor: z.uuid().nullable(),
  counts: z.object({ byStatus: countRecord(DEFECT_STATUSES), bySeverity: countRecord(SEVERITIES) }),
});
export type DefectListResponse = z.infer<typeof defectListResponseSchema>;

/** GET /defects/:id. */
export const defectDetailSchema = defectSchema.extend({
  repository: z.object({ id: z.uuid(), name: z.string() }),
  run: z.object({ id: z.uuid(), purpose: z.enum(RUN_PURPOSES) }),
  review: z.object({ id: z.uuid(), kind: z.enum(REVIEW_KINDS), round: z.number().int().nonnegative() }).nullable(),
  /** `fixed` review defects: the later review that reported it fixed. */
  fixedByReview: z.object({ id: z.uuid(), round: z.number().int().nonnegative() }).nullable(),
  resolvedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** The decision reason (accepted, wont_fix); null for a VIEWER (Phase 5 fix S5-9, like the audit log's decisionReason). */
  resolutionReason: z.string().nullable(),
  /** Audit defects: the advisory link (https only). */
  advisoryUrl: z.url({ protocol: /^https$/ }).nullable(),
  /** Secret defects: the scanner rule and the masked preview (never the value, A-19). */
  secretRuleId: z.enum(SECRET_RULE_IDS).nullable(),
  secretPreview: z.string().nullable(),
  /** The pending `quality_gate` approval of its pull request, if any. */
  pendingApprovalId: z.uuid().nullable(),
});
export type DefectDetail = z.infer<typeof defectDetailSchema>;

/** POST /defects/:id/resolution (ADMIN): an open non-blocking defect only. */
export const resolveDefectBodySchema = z.strictObject({
  status: z.enum(DEFECT_RESOLUTION_STATUSES),
  reason: decisionReasonSchema,
});
export type ResolveDefectBody = z.infer<typeof resolveDefectBodySchema>;
