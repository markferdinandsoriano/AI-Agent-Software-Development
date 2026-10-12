import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import {
  APPROVAL_KINDS,
  APPROVAL_STATUSES,
  APPROVER_ROLES,
  CHECK_RUN_STATUSES,
  CHECK_STEPS,
  DEFECT_SOURCES,
  DEFECT_STATUSES,
  DEPLOYMENT_ACTIONS,
  DEPLOYMENT_STATUSES,
  DEPLOYMENT_TRIGGERS,
  ENVIRONMENT_NAMES,
  MAX_CHANGELOG_ENTRIES,
  MAX_FIX_ROUNDS,
  MAX_RELEASE_WINDOWS,
  PRODUCTION_APPROVAL_MODES,
  PRODUCTION_ASKED_BECAUSE,
  PROJECT_STATUSES,
  PULL_REQUEST_STATUSES,
  RELEASE_PHASES,
  RELEASE_REVIEW_KINDS,
  RELEASE_REVIEW_SKIP_REASONS,
  RELEASE_REVIEW_VERDICTS,
  RELEASE_STATUSES,
  RELEASE_VERDICTS,
  REPOSITORY_PROVIDERS,
  RUN_FAILURE_DETAILS,
  SEVERITIES,
  TASK_STATUSES,
  WEEKDAYS,
} from '../orchestration.ts';
import { qaReleaseVerificationOutputSchema, securityReleaseReviewOutputSchema } from './agent-outputs.ts';
import { hasNoNullCharacters, isoDateTimeSchema, NULL_CHARACTER_MESSAGE, paginationQuerySchema, repeatableQueryParam } from './common.ts';
import { deploymentSchema } from './environments.ts';
import { checkRunSchema } from './repositories.ts';
import { waitingForSchema } from './waiting.ts';

/**
 * Phase 6 releases (ADR 0016): the release policy, release candidates, their reviews and the release report. The
 * orchestrator alone writes them; the API reads them. Changelog titles and review text are agent-authored: render as
 * text. Decision and deployment reasons are null for Viewers (and "(hidden)" in Markdown reports).
 */

const shaSchema = z.string().regex(/^[0-9a-f]{40}$/);
const usdSchema = z.string().regex(/^\d+\.\d{6}$/);
const hhmmSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'A UTC time such as 09:00');

/** A UTC deploy window (A-11): start inclusive, end exclusive; `end` before `start` wraps past midnight. */
export const releaseWindowSchema = z
  .strictObject({
    days: z
      .array(z.enum(WEEKDAYS))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, { message: 'Each day at most once' }),
    start: hhmmSchema,
    end: hhmmSchema,
  })
  .refine((window) => window.start !== window.end, { message: 'A window must not start and end at the same time', path: ['end'] });

/** The organization's release policy (REQ-13): strict, replaced whole on update. */
export const releasePolicySchema = z.strictObject({
  v: z.literal(1),
  enabled: z.boolean(),
  productionApproval: z.enum(PRODUCTION_APPROVAL_MODES),
  approverRole: z.enum(APPROVER_ROLES),
  separationOfDuties: z.boolean(),
  securityReview: z.boolean(),
  qaVerification: z.boolean(),
  maxFixRounds: z.number().int().min(0).max(MAX_FIX_ROUNDS),
  freeze: z
    .strictObject({
      active: z.boolean(),
      reason: z.string().trim().max(300, 'Must be at most 300 characters').refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE }).nullable(),
    })
    .refine((freeze) => !freeze.active || (freeze.reason !== null && freeze.reason.length > 0), { message: 'Give a reason for the freeze', path: ['reason'] }),
  windows: z.array(releaseWindowSchema).max(MAX_RELEASE_WINDOWS),
});
export type ReleasePolicyDto = z.infer<typeof releasePolicySchema>;

/** `Release.policy`: the release policy and the quality policy's blockSeverity at cut (REQ-15). */
export const releasePolicySnapshotSchema = releasePolicySchema.extend({ blockSeverity: z.enum(SEVERITIES) });
export type ReleasePolicySnapshot = z.infer<typeof releasePolicySnapshotSchema>;

/** One changelog entry: a merged task between the previous released commit and the release commit (A-34). */
export const changelogEntrySchema = z.object({
  taskId: z.uuid(),
  taskKey: z.string().nullable(),
  role: z.enum(AGENT_ROLES),
  title: z.string(),
  pullRequestNumber: z.number().int().positive().nullable(),
  pullRequestTitle: z.string().nullable(),
  commitSha: shaSchema,
});
export type ChangelogEntry = z.infer<typeof changelogEntrySchema>;

export const releaseChangelogSchema = z.object({
  entries: z.array(changelogEntrySchema).max(MAX_CHANGELOG_ENTRIES),
  /** Every merged task in range (entries keep the first 200). */
  totalCount: z.number().int().nonnegative(),
  /**
   * First-parent commits before the range's newest 2000 (RELEASE_LOG_MAX_COMMITS), which the cut did not read: their
   * tasks are in neither `entries` nor `totalCount`. Absent (older releases) means none.
   */
  omittedEarlierCommits: z.number().int().positive().optional(),
});
export type ReleaseChangelog = z.infer<typeof releaseChangelogSchema>;

export const releaseSummarySchema = z.object({
  id: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string(), status: z.enum(PROJECT_STATUSES) }),
  taskId: z.uuid(),
  version: z.string(),
  candidate: z.number().int().positive(),
  /** `v<version>-rc.<n>`. */
  tag: z.string(),
  /** `v<version>` once released. */
  finalTag: z.string().nullable(),
  status: z.enum(RELEASE_STATUSES),
  phase: z.enum(RELEASE_PHASES).nullable(),
  /** Phase 7 (REQ-47): set while `phase` is `waiting_for_usage_window` and a reviewer's provider is still exhausted. */
  waitingFor: waitingForSchema.nullable(),
  commitSha: shaSchema,
  commitShort: z.string().length(7),
  verdict: z.enum(RELEASE_VERDICTS).nullable(),
  /** Production's current release. */
  inProduction: z.boolean(),
  /** Staging's current release. */
  onStaging: z.boolean(),
  /** True when the release has an image still in the image store (it can be deployed or rolled back to). */
  imageAvailable: z.boolean(),
  /** Fix rounds of this release cycle used before this candidate. */
  fixRound: z.number().int().nonnegative(),
  failureDetail: z.enum(RUN_FAILURE_DETAILS).nullable(),
  releasedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type ReleaseSummary = z.infer<typeof releaseSummarySchema>;

/** GET /releases: newest first, 50 per page by default (at most 100). Foreign `projectId` → empty page. */
export const releaseListQuerySchema = paginationQuerySchema.extend({
  limit: paginationQuerySchema.shape.limit.unwrap().default(50),
  projectId: z.uuid().optional(),
  status: repeatableQueryParam(z.enum(RELEASE_STATUSES)).optional(),
});
export type ReleaseListQuery = z.infer<typeof releaseListQuerySchema>;

export const releaseListResponseSchema = z.object({ items: z.array(releaseSummarySchema), nextCursor: z.uuid().nullable() });
export type ReleaseListResponse = z.infer<typeof releaseListResponseSchema>;

export const severityCountsRecordSchema = z.object({
  critical: z.number().int().nonnegative(),
  high: z.number().int().nonnegative(),
  medium: z.number().int().nonnegative(),
  low: z.number().int().nonnegative(),
});

/** A release review row (no document; GET /release-reviews/:id for it). */
export const releaseReviewSchema = z.object({
  id: z.uuid(),
  releaseId: z.uuid(),
  kind: z.enum(RELEASE_REVIEW_KINDS),
  /** The candidate number the review ran on (its nested run's round). */
  candidate: z.number().int().positive(),
  verdict: z.enum(RELEASE_REVIEW_VERDICTS),
  /** New findings of this review (synthesized missing-verification findings included), by severity. */
  counts: severityCountsRecordSchema,
  summary: z.string(),
  skipReason: z.enum(RELEASE_REVIEW_SKIP_REASONS).nullable(),
  runId: z.uuid().nullable(),
  agent: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  hasDocument: z.boolean(),
  createdAt: isoDateTimeSchema,
});
export type ReleaseReview = z.infer<typeof releaseReviewSchema>;

/** GET /release-reviews/:id: the row plus its sha256-verified document (null when skipped or error). */
export const releaseReviewDetailSchema = releaseReviewSchema.extend({
  project: z.object({ id: z.uuid(), name: z.string() }),
  release: z.object({ id: z.uuid(), version: z.string(), candidate: z.number().int().positive(), tag: z.string() }),
  document: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('security_readiness'), content: securityReleaseReviewOutputSchema }),
      z.object({ kind: z.literal('qa_verification'), content: qaReleaseVerificationOutputSchema }),
    ])
    .nullable(),
  /** Which release defect each finding became (`synthesized` for a `must` id left not_verified; findingId = the id). */
  findingDefects: z.array(z.object({ findingId: z.string(), defectId: z.uuid(), synthesized: z.boolean() })),
});
export type ReleaseReviewDetail = z.infer<typeof releaseReviewDetailSchema>;

/** A release defect as listed on the release detail (agent text: render as text). */
export const releaseDefectSchema = z.object({
  id: z.uuid(),
  source: z.enum(DEFECT_SOURCES),
  severity: z.enum(SEVERITIES),
  category: z.string(),
  title: z.string(),
  path: z.string().nullable(),
  line: z.number().int().positive().nullable(),
  status: z.enum(DEFECT_STATUSES),
  blocking: z.boolean(),
  remediable: z.boolean(),
  releaseReviewId: z.uuid().nullable(),
  createdAt: isoDateTimeSchema,
});
export type ReleaseDefect = z.infer<typeof releaseDefectSchema>;

export const releaseReportRefSchema = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  stage: z.enum(['verification', 'final']),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
});
export type ReleaseReportRef = z.infer<typeof releaseReportRefSchema>;

/** GET /releases/:id. */
export const releaseDetailSchema = releaseSummarySchema.extend({
  repository: z.object({
    id: z.uuid(),
    name: z.string(),
    provider: z.enum(REPOSITORY_PROVIDERS),
    externalUrl: z.url({ protocol: /^https$/ }).nullable(),
    /** ADR 0020: the branch releases are cut from. */
    targetBranch: z.string(),
  }),
  baseReleaseId: z.uuid().nullable(),
  changelog: releaseChangelogSchema,
  /** The snapshot taken at cut; null when unreadable. */
  policy: releasePolicySnapshotSchema.nullable(),
  /** Release checks (install, build, lint, test, audit, package, smoke), oldest first; logs via GET /check-runs/:id/log. */
  checkRuns: z.array(checkRunSchema),
  image: z.object({
    imageId: z.string().regex(/^sha256:[0-9a-f]{64}$/).nullable(),
    imageRef: z.string().nullable(),
    sizeBytes: z.number().int().nonnegative().nullable(),
    removedAt: isoDateTimeSchema.nullable(),
    hasManifest: z.boolean(),
  }),
  reviews: z.array(releaseReviewSchema),
  /** Staging verification of this candidate (same shape as the production approval payload's). */
  verification: z.object({
    health: z.enum(['passed', 'failed', 'not_run']),
    probes: z.enum(['passed', 'failed', 'not_run']),
    smoke: z.enum(['passed', 'failed', 'skipped', 'not_run']),
    securityReview: z.enum(RELEASE_REVIEW_VERDICTS).nullable(),
    qaVerification: z.enum(RELEASE_REVIEW_VERDICTS).nullable(),
  }),
  defectCounts: z.object({
    byStatus: z.object(Object.fromEntries(DEFECT_STATUSES.map((s) => [s, z.number().int().nonnegative()])) as Record<(typeof DEFECT_STATUSES)[number], z.ZodNumber>),
    openBySeverity: severityCountsRecordSchema,
    blockingOpen: z.number().int().nonnegative(),
  }),
  /** At most 100 defects of this release, blocking and most severe first. */
  defects: z.array(releaseDefectSchema),
  deployments: z.array(deploymentSchema),
  /** The `production_release` approval of this candidate (pipeline path), if any. */
  approval: z
    .object({
      id: z.uuid(),
      status: z.enum(APPROVAL_STATUSES),
      askedBecause: z.enum(PRODUCTION_ASKED_BECAUSE),
      decidedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
      decidedAt: isoDateTimeSchema.nullable(),
      /** Null for a VIEWER. */
      reason: z.string().nullable(),
      createdAt: isoDateTimeSchema,
    })
    .nullable(),
  reports: z.array(releaseReportRefSchema),
  /** Transport-reported cost of this candidate's review runs. */
  cost: z.object({ reviewUsd: usdSchema }),
});
export type ReleaseDetail = z.infer<typeof releaseDetailSchema>;

/** POST /projects/:id/releases → 201 (REQ-19). */
export const createReleaseResponseSchema = z.object({ taskId: z.uuid() });
export type CreateReleaseResponse = z.infer<typeof createReleaseResponseSchema>;

/** GET /releases/:id/report: the latest version by default. */
export const releaseReportQuerySchema = z.object({
  format: z.enum(['json', 'md']).default('json'),
  version: z
    .union([z.number(), z.string().regex(/^\d+$/, 'Must be a whole number').transform(Number)])
    .pipe(z.number().int().min(1).max(10_000))
    .optional(),
});
export type ReleaseReportQuery = z.infer<typeof releaseReportQuerySchema>;

const personSchema = z.object({ id: z.uuid(), name: z.string() });
const countsOf = <T extends readonly [string, ...string[]]>(values: T) =>
  z.object(Object.fromEntries(values.map((v) => [v, z.number().int().nonnegative()])) as Record<T[number], z.ZodNumber>);

/**
 * `release.report` v1 (REQ-92): one document per report version, stored write-once and sha256-verified on read. The API
 * renders Markdown from it and nulls every `reason` for Viewers. Never sent to GitHub.
 */
export const releaseReportSchema = z.strictObject({
  schema: z.literal('release.report'),
  v: z.literal(1),
  stage: z.enum(['verification', 'final']),
  reportVersion: z.number().int().positive(),
  generatedAt: isoDateTimeSchema,
  header: z.strictObject({
    project: z.strictObject({ id: z.uuid(), name: z.string() }),
    releaseId: z.uuid(),
    version: z.string(),
    candidate: z.number().int().positive(),
    tag: z.string(),
    finalTag: z.string().nullable(),
    commitSha: shaSchema,
    status: z.enum(RELEASE_STATUSES),
    verdict: z.enum(RELEASE_VERDICTS).nullable(),
    policy: releasePolicySnapshotSchema.nullable(),
    createdAt: isoDateTimeSchema,
    releasedAt: isoDateTimeSchema.nullable(),
  }),
  scope: z.strictObject({
    requirements: z
      .array(
        z.strictObject({
          id: z.string(),
          statement: z.string(),
          priority: z.string().nullable(),
          taskIds: z.array(z.uuid()),
          pullRequests: z.array(z.strictObject({ number: z.number().int().positive(), status: z.enum(PULL_REQUEST_STATUSES) })),
        }),
      )
      .max(300),
    stories: z.array(z.strictObject({ id: z.string(), title: z.string(), priority: z.string().nullable(), taskIds: z.array(z.uuid()) })).max(300),
    tasks: z
      .array(
        z.strictObject({
          id: z.uuid(),
          key: z.string().nullable(),
          role: z.enum(AGENT_ROLES),
          title: z.string(),
          status: z.enum(TASK_STATUSES),
          traceIds: z.array(z.string()),
          pullRequest: z.strictObject({ number: z.number().int().positive(), status: z.enum(PULL_REQUEST_STATUSES), gate: z.string() }).nullable(),
        }),
      )
      .max(500),
  }),
  changelog: releaseChangelogSchema,
  quality: z.strictObject({
    releaseReviews: z.array(
      z.strictObject({ candidate: z.number().int().positive(), kind: z.enum(RELEASE_REVIEW_KINDS), verdict: z.enum(RELEASE_REVIEW_VERDICTS), counts: severityCountsRecordSchema }),
    ),
    defects: z.strictObject({ byStatus: countsOf(DEFECT_STATUSES), bySeverity: countsOf(SEVERITIES), bySource: countsOf(DEFECT_SOURCES) }),
    acceptedRisks: z
      .array(
        z.strictObject({
          defectId: z.uuid(),
          title: z.string(),
          severity: z.enum(SEVERITIES),
          source: z.enum(DEFECT_SOURCES),
          status: z.enum(DEFECT_STATUSES),
          resolvedBy: personSchema.nullable(),
          resolvedAt: isoDateTimeSchema.nullable(),
          /** Null for a Viewer. */
          reason: z.string().nullable(),
        }),
      )
      .max(500),
  }),
  checks: z.array(z.strictObject({ step: z.enum(CHECK_STEPS), status: z.enum(CHECK_RUN_STATUSES), durationMs: z.number().int().nonnegative() })),
  verification: z.strictObject({
    health: z.enum(['passed', 'failed', 'not_run']),
    probes: z.enum(['passed', 'failed', 'not_run']),
    smoke: z.enum(['passed', 'failed', 'skipped', 'not_run']),
    smokeCounts: z.strictObject({ total: z.number().int().nonnegative(), passed: z.number().int().nonnegative(), failed: z.number().int().nonnegative() }).nullable(),
    securityReview: z.enum(RELEASE_REVIEW_VERDICTS).nullable(),
    qaVerification: z.enum(RELEASE_REVIEW_VERDICTS).nullable(),
    criteria: z
      .strictObject({
        verified: z.number().int().nonnegative(),
        partially_verified: z.number().int().nonnegative(),
        not_verified: z.number().int().nonnegative(),
        not_testable: z.number().int().nonnegative(),
      })
      .nullable(),
  }),
  approvals: z.array(
    z.strictObject({
      kind: z.enum(APPROVAL_KINDS),
      status: z.enum(APPROVAL_STATUSES),
      decidedBy: personSchema.nullable(),
      decidedAt: isoDateTimeSchema.nullable(),
      /** Null for a Viewer. */
      reason: z.string().nullable(),
    }),
  ),
  deployments: z.array(
    z.strictObject({
      environment: z.enum(ENVIRONMENT_NAMES),
      action: z.enum(DEPLOYMENT_ACTIONS),
      trigger: z.enum(DEPLOYMENT_TRIGGERS),
      status: z.enum(DEPLOYMENT_STATUSES),
      durationMs: z.number().int().nonnegative().nullable(),
      createdAt: isoDateTimeSchema,
      /** Null for a Viewer. */
      reason: z.string().nullable(),
    }),
  ),
  cost: z.strictObject({
    totalUsd: usdSchema,
    byStage: z.strictObject({ planning: usdSchema, engineering: usdSchema, fixRounds: usdSchema, releaseReviews: usdSchema }),
    // Roles with recorded cost only.
    byRole: z.partialRecord(z.enum(AGENT_ROLES), usdSchema),
  }),
  time: z.strictObject({
    projectCreatedAt: isoDateTimeSchema,
    technicalPlanApprovedAt: isoDateTimeSchema.nullable(),
    releasedAt: isoDateTimeSchema.nullable(),
    leadTimeFromProjectSeconds: z.number().int().nonnegative().nullable(),
    leadTimeFromPlanSeconds: z.number().int().nonnegative().nullable(),
    stages: z.array(z.strictObject({ name: z.string(), durationMs: z.number().int().nonnegative() })),
  }),
});
export type ReleaseReport = z.infer<typeof releaseReportSchema>;


/** The report's download name (server-built): `<project-slug>-v<version>-rc<n>-report-<v>.<ext>`. */
export function releaseReportFilename(input: { projectName: string; version: string; candidate: number; reportVersion: number; format: 'json' | 'md' }): string {
  const slug =
    input.projectName
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'project';
  return `${slug}-v${input.version}-rc${input.candidate}-report-${input.reportVersion}.${input.format}`;
}
