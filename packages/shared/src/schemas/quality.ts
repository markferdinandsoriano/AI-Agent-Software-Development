import { z } from 'zod';
import { MAX_REMEDIATION_ROUNDS, SEVERITIES } from '../orchestration.ts';

/**
 * The organization's quality policy (Phase 5, REQ-8): strict, the whole object on update (A-23). Snapshotted per pull
 * request at its run's start (REQ-9): a change applies to runs that start later.
 */
export const qualityPolicySchema = z.strictObject({
  v: z.literal(1),
  lint: z.boolean(),
  audit: z.boolean(),
  securityReview: z.boolean(),
  qaReview: z.boolean(),
  blockSeverity: z.enum(SEVERITIES),
  maxRemediationRounds: z.number().int().min(0).max(MAX_REMEDIATION_ROUNDS),
});
export type QualityPolicyDto = z.infer<typeof qualityPolicySchema>;
