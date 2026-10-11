import { z } from 'zod';
import { GUARDRAIL_LIMITS } from '../orchestration.ts';

/** At most this many files may change in one engineering task (diff guardrail, Phase 4 REQ-19). */
export const MAX_CHANGED_FILES = GUARDRAIL_LIMITS.maxFiles;

export const DIFF_CHANGE_KINDS = ['added', 'modified', 'deleted'] as const;
export type DiffChangeKind = (typeof DIFF_CHANGE_KINDS)[number];

/**
 * One changed file of an engineering task, computed by the orchestrator from the workspace diff (never taken from the
 * agent's claim). `path` is repository-relative with forward slashes; agent-chosen, so render it as text.
 */
export const diffStatSchema = z.object({
  path: z.string().min(1).max(500),
  change: z.enum(DIFF_CHANGE_KINDS),
  /** Lines added and deleted (0 for binary files). */
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Size of the new content in bytes (0 when deleted). */
  bytes: z.number().int().nonnegative(),
  /** True when git reports the file as binary (no line counts). */
  binary: z.boolean(),
});
export type DiffStat = z.infer<typeof diffStatSchema>;
export const diffStatsSchema = z.array(diffStatSchema).max(MAX_CHANGED_FILES);
