import { z } from 'zod';
import { MAX_RUN_CAP } from '../orchestration.ts';
import { hasDefinedValue } from './common.ts';
import { qualityPolicySchema } from './quality.ts';
import { releasePolicySchema } from './releases.ts';

const runCapSchema = z.number().int().min(1).max(MAX_RUN_CAP);

/** Phase 7 removed the organization daily cost limit (ADR 0018): there is no dollar setting. */
export const organizationSettingsSchema = z.object({
  /** CEO plans wait for approval before delegated work runs. */
  requirePlanApproval: z.boolean(),
  /** Phase 5: the quality gate every new coding run snapshots. */
  qualityPolicy: qualityPolicySchema,
  /** Phase 6: the release policy (snapshotted per release at cut; freeze and windows are read live). */
  releasePolicy: releasePolicySchema,
  /** Phase 6 (ADR 0017): runs of one project at once (1–8, default 2). */
  maxConcurrentRunsPerProject: runCapSchema,
  /** Phase 6: runs of the organization at once (1–8); null = the worker's default, ceil(WORKER_CONCURRENCY / 2) (S6-3). */
  maxConcurrentRuns: runCapSchema.nullable(),
});
export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>;

/** PATCH /organization/settings (OWNER). At least one field; unknown keys (such as `dailyCostLimitUsd`) are a 400. */
export const updateOrganizationSettingsBodySchema = z
  .object({
    requirePlanApproval: z.boolean().optional(),
    /** Phase 5: the whole policy (A-23); audited `organization.quality_policy_updated` when it changed. */
    qualityPolicy: qualityPolicySchema.optional(),
    /**
     * Phase 6: the whole release policy; audited `organization.release_policy_updated` when it changed (deep
     * comparison). Turning separation of duties on needs two members at the approver role or above (409
     * NOT_ENOUGH_APPROVERS).
     */
    releasePolicy: releasePolicySchema.optional(),
    /** Phase 6: audited `organization.scheduling_updated` when a cap changed. */
    maxConcurrentRunsPerProject: runCapSchema.optional(),
    maxConcurrentRuns: runCapSchema.nullable().optional(),
  })
  .strict()
  .refine(hasDefinedValue, { message: 'Provide at least one setting' });
export type UpdateOrganizationSettingsBody = z.infer<typeof updateOrganizationSettingsBodySchema>;
