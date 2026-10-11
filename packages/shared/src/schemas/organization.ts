import { z } from 'zod';
import { hasDefinedValue } from './common.ts';
import { usdLimitSchema } from './usage.ts';

export const organizationSettingsSchema = z.object({
  /** Organization-wide daily cap (UTC day), two decimals; null = no organization cap. */
  dailyCostLimitUsd: usdLimitSchema.nullable(),
  /** CEO plans wait for approval before delegated work runs. */
  requirePlanApproval: z.boolean(),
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
  })
  .strict()
  .refine(hasDefinedValue, { message: 'Provide at least one setting' });
export type UpdateOrganizationSettingsBody = z.infer<typeof updateOrganizationSettingsBodySchema>;
