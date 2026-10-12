import { z } from 'zod';
import { REVIEW_KINDS, REVIEW_SKIP_REASONS, REVIEW_VERDICTS } from '../orchestration.ts';
import { qaReviewOutputSchema, securityReviewOutputSchema } from './agent-outputs.ts';
import { isoDateTimeSchema } from './common.ts';

/**
 * Phase 5 reviews (ADR 0013): one row per review of a pull request head (append-only). The verdict and counts are the
 * orchestrator's, computed from the validated findings (REQ-40). Findings are model-authored text: render as text
 * only, with the AI caveat; they never reach GitHub (A-21).
 */

export const severityCountsSchema = z.object({
  critical: z.number().int().nonnegative(),
  high: z.number().int().nonnegative(),
  medium: z.number().int().nonnegative(),
  low: z.number().int().nonnegative(),
});
export type SeverityCounts = z.infer<typeof severityCountsSchema>;

/** A review row as listed on the pull request (no document). */
export const pullRequestReviewSchema = z.object({
  id: z.uuid(),
  pullRequestId: z.uuid(),
  kind: z.enum(REVIEW_KINDS),
  /** 0 for the first review, n for the review after remediation round n. */
  round: z.number().int().nonnegative(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  verdict: z.enum(REVIEW_VERDICTS),
  /** New findings of this review (synthesized QA findings included), by severity; zeros when skipped or error. */
  counts: severityCountsSchema,
  /** The orchestrator's summary of the agent's summary (model text, at most 500 characters); empty when skipped. */
  summary: z.string(),
  skipReason: z.enum(REVIEW_SKIP_REASONS).nullable(),
  /** The nested review run (null when skipped). */
  runId: z.uuid().nullable(),
  /** The reviewer agent (null when skipped: no run). */
  agent: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** True when a validated document is stored (passed or changes_requested). */
  hasDocument: z.boolean(),
  createdAt: isoDateTimeSchema,
});
export type PullRequestReview = z.infer<typeof pullRequestReviewSchema>;

/**
 * Which defect each finding of the review became (Phase 5 UX §4). `findingId` is `SF-n`/`QF-n`, or `AC-n` for a
 * finding the orchestrator synthesized from a `not_covered` acceptance criterion n (`synthesized: true`). A finding
 * that matched an already-open defect of the pull request points at that defect.
 */
export const reviewFindingDefectSchema = z.object({
  findingId: z.string(),
  defectId: z.uuid(),
  synthesized: z.boolean(),
  /** Synthesized QA findings: the 1-based acceptance criterion. */
  criterionIndex: z.number().int().positive().nullable(),
});
export type ReviewFindingDefect = z.infer<typeof reviewFindingDefectSchema>;

/**
 * GET /reviews/:id: the row plus its stored document (sha256-verified; a mismatch or missing object is 500
 * ARTIFACT_UNAVAILABLE). `document` is null for `skipped` and `error` reviews.
 */
export const reviewDetailSchema = pullRequestReviewSchema.extend({
  project: z.object({ id: z.uuid(), name: z.string() }),
  pullRequest: z.object({ id: z.uuid(), number: z.number().int().positive() }),
  task: z.object({ id: z.uuid(), title: z.string() }),
  document: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('security'), content: securityReviewOutputSchema }),
      z.object({ kind: z.literal('qa'), content: qaReviewOutputSchema }),
    ])
    .nullable(),
  findingDefects: z.array(reviewFindingDefectSchema),
});
export type ReviewDetail = z.infer<typeof reviewDetailSchema>;
