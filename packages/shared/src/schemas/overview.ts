import { z } from 'zod';
import { auditLogEntrySchema } from './audit.ts';

export const overviewResponseSchema = z.object({
  counts: z.object({
    departments: z.number().int().nonnegative(),
    agents: z.number().int().nonnegative(),
    enabledAgents: z.number().int().nonnegative(),
    members: z.number().int().nonnegative(),
    pendingInvitations: z.number().int().nonnegative(),
  }),
  recentActivity: z.array(auditLogEntrySchema),
  /** Phase 6 (REQ-111): counted in the organization. */
  delivery: z.object({
    /** Projects whose production environment serves a release. */
    releasesInProduction: z.number().int().nonnegative(),
    /** Environments desired running whose health is unhealthy. */
    environmentsUnhealthy: z.number().int().nonnegative(),
    /** Pending production_release approvals. */
    productionApprovalsWaiting: z.number().int().nonnegative(),
  }),
});
export type Overview = z.infer<typeof overviewResponseSchema>;
