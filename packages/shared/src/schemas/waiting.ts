import { z } from 'zod';
import { MODEL_PROVIDERS } from '../agents.ts';
import { USAGE_WINDOWS } from '../usage-windows.ts';
import { isoDateTimeSchema } from './common.ts';

/**
 * What a queued task (or a release waiting in `waiting_for_usage_window`) waits for (REQ-51, every member): its
 * agent's provider is exhausted until `resetsAt`. Derived at read time; it disappears without a write once the reset
 * passes.
 */
export const waitingForSchema = z.object({
  provider: z.enum(MODEL_PROVIDERS),
  window: z.enum(USAGE_WINDOWS),
  resetsAt: isoDateTimeSchema,
});
export type WaitingFor = z.infer<typeof waitingForSchema>;

/**
 * Why a `deferred` run stopped (REQ-45): the provider and, when the provider reported them, the window and its reset.
 * `window` and `resetsAt` are null when the rate-limit signal named neither (the job then waits 15 minutes).
 */
export const runDeferralSchema = z.object({
  provider: z.enum(MODEL_PROVIDERS),
  window: z.enum(USAGE_WINDOWS).nullable(),
  resetsAt: isoDateTimeSchema.nullable(),
});
export type RunDeferral = z.infer<typeof runDeferralSchema>;
