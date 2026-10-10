import { z } from 'zod';
import { hasDefinedValue } from './common.ts';
import { qualityPolicySchema } from './quality.ts';
import { usdLimitSchema } from './usage.ts';

export const organizationSettingsSchema = z.object({
  /** Organization-wide daily cap (UTC day), two decimals; null = no organization cap. */
  dailyCostLimitUsd: usdLimitSchema.nullable(),
  /** CEO plans wait for approval before delegated work runs. */
  requirePlanApproval: z.boolean(),
  /** Phase 5: the quality gate every new coding run snapshots. */
  qualityPolicy: qualityPolicySchema,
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
  })
  .strict()
  .refine(hasDefinedValue, { message: 'Provide at least one setting' });
export type UpdateOrganizationSettingsBody = z.infer<typeof updateOrganizationSettingsBodySchema>;
