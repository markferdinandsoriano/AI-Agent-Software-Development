import type { CheckRunStatus, CheckRunTrigger, CheckStep, QualityPolicy } from '@aico/shared';

/** One append-only CheckRun row and its log, as the pipeline stores it (the log goes to the artifact store first). */
export interface CheckRunRecord {
  /** Exactly one of the two: a pull request's check, or (Phase 6) a release's (trigger `release`). */
  pullRequestId: string | null;
  releaseId?: string | null;
  head: string;
  step: CheckStep;
  status: CheckRunStatus;
  trigger: CheckRunTrigger;
  durationMs: number;
  exitCode: number | null;
  /** The time this step got; null for orchestrator-run or skipped steps. */
  timeoutSeconds: number | null;
  log: Buffer;
  logTruncated: boolean;
  summary: string;
}

/** Stores a check run for the current coding run (and emits `check.finished`); returns its id. */
export type StoreCheckRun = (row: CheckRunRecord) => Promise<string>;

/** The parts of a coding run the secrets and audit records need. */
export interface QualityRunRef {
  organizationId: string;
  projectId: string;
  taskId: string;
  runId: string;
  policy: Pick<QualityPolicy, 'audit' | 'blockSeverity'>;
}
