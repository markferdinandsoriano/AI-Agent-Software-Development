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
});
export type Overview = z.infer<typeof overviewResponseSchema>;
