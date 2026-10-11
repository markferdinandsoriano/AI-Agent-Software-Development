import { z } from 'zod';
import { MAX_RUN_CAP } from '../orchestration.ts';
import { hasDefinedValue } from './common.ts';
import { qualityPolicySchema } from './quality.ts';
import { releasePolicySchema } from './releases.ts';
import { usdLimitSchema } from './usage.ts';

const runCapSchema = z.number().int().min(1).max(MAX_RUN_CAP);

export const organizationSettingsSchema = z.object({
  /** Organization-wide daily cap (UTC day), two decimals; null = no organization cap. */
  dailyCostLimitUsd: usdLimitSchema.nullable(),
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

/** PATCH /organization/settings (OWNER). At least one field. Amounts up to 99,999,999.99. */
export const updateOrganizationSettingsBodySchema = z
  .object({
    dailyCostLimitUsd: z
      .string()
      .regex(/^\d{1,8}(\.\d{1,2})?$/, 'Enter an amount such as 10 or 12.50')
      .nullable()
      .optional(),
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
