import path from 'node:path';
import { z } from 'zod';
import { ARTIFACT_STORE_DRIVERS } from '@aico/artifact-store';
import { DEFAULT_DAILY_LIMIT_USD, DEFAULT_RUN_BUDGET_USD, MODEL_TRANSPORTS, ORCHESTRATION_QUEUE } from '@aico/shared';

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

export const workerEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().min(1),
    /** Defaults to `fake` under NODE_ENV=test and `claude-cli` otherwise (ADR 0007). */
    WORKER_MODEL_TRANSPORT: z.enum(MODEL_TRANSPORTS).optional(),
    /** Capped at 8: each in-flight run holds a model call and needs pool headroom (see workerPoolSize). */
    WORKER_CONCURRENCY: int(1, 8).default(2),
    /**
     * The job queue to poll. Must stay `orchestration` (where the API enqueues) in every deployment; tests start the
     * built worker on a private queue so it never claims another test's jobs.
     */
    WORKER_QUEUE: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Lowercase letters, digits, - and _ (at most 64)')
      .default(ORCHESTRATION_QUEUE),
    WORKER_POLL_INTERVAL_MS: int(50, 60_000).default(1000),
    CLAUDE_CLI_PATH: z.string().min(1).default('claude'),
    /** Transport cap per run for agents without a daily cost limit (A-6). */
    WORKER_DEFAULT_RUN_BUDGET_USD: z
      .string()
      .regex(/^\d{1,4}(\.\d{1,6})?$/, 'Expected a USD amount such as 0.50')
      .default(DEFAULT_RUN_BUDGET_USD),
    /** Daily cost ceiling for agents whose configuration sets no dailyCostLimitUsd. */
    WORKER_DEFAULT_DAILY_LIMIT_USD: z
      .string()
      .regex(/^\d{1,6}(\.\d{1,2})?$/, 'Expected a USD amount such as 5.00')
      .default(DEFAULT_DAILY_LIMIT_USD),
    WORKER_RUN_TIMEOUT_SECONDS: int(10, 3600).default(300),
    /** Deadline for Product Manager and Engineering Lead runs (large outputs; a real Eng Lead call took 194 s). */
    WORKER_PLANNING_RUN_TIMEOUT_SECONDS: int(10, 3600).default(900),
    /**
     * Lease renewal interval; each heartbeat also checks for an owner cancel, so it bounds cancel latency (REQ-6).
     * The lease (120 s) stays far longer than two heartbeats.
     */
    WORKER_HEARTBEAT_MS: int(100, 30_000).default(30_000),
    /** Simulated latency for the fake transport (e2e can observe running tasks). */
    WORKER_FAKE_DELAY_MS: int(0, 600_000).default(0),
    /** When set, serves GET /health (readiness for the e2e harness). */
    WORKER_HEALTH_PORT: int(0, 65_535).optional(),
    WORKER_HEALTH_HOST: z.string().min(1).default('127.0.0.1'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /** Artifact store driver (ADR 0009): `filesystem`; `s3` is reserved and refused. */
    ARTIFACT_STORE_DRIVER: z.enum(ARTIFACT_STORE_DRIVERS).default('filesystem'),
    /** Absolute root of the filesystem store; default `<repo>/.data/artifacts` (A-8). Must match the API's. */
    ARTIFACT_STORE_DIR: z
      .string()
      .min(1)
      .refine((value) => path.isAbsolute(value), 'Must be an absolute path')
      .optional(),
  })
  .transform((env) => ({
    ...env,
    WORKER_MODEL_TRANSPORT: env.WORKER_MODEL_TRANSPORT ?? (env.NODE_ENV === 'test' ? 'fake' : 'claude-cli'),
  }))
  .superRefine((env, ctx) => {
    if (env.WORKER_MODEL_TRANSPORT === 'anthropic-api') {
      ctx.addIssue({
        code: 'custom',
        path: ['WORKER_MODEL_TRANSPORT'],
        message: 'anthropic-api is not implemented yet (ADR 0007); use claude-cli',
      });
    }
    if (env.ARTIFACT_STORE_DRIVER === 's3') {
      ctx.addIssue({
        code: 'custom',
        path: ['ARTIFACT_STORE_DRIVER'],
        message: 's3 is not implemented yet (ADR 0009); use filesystem',
      });
    }
    if (env.WORKER_MODEL_TRANSPORT === 'fake' && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['WORKER_MODEL_TRANSPORT'],
        message: 'fake is a test transport and is refused in production',
      });
    }
  });

export type WorkerEnv = z.output<typeof workerEnvSchema>;

export function loadWorkerEnv(source: Record<string, string | undefined> = process.env): WorkerEnv {
  const result = workerEnvSchema.safeParse(source);
  if (!result.success) throw new Error(`Invalid worker configuration:\n${z.prettifyError(result.error)}`);
  return result.data;
}

/** One connection per in-flight run's transactions, plus headroom for the poll loop, the reaper and heartbeats. */
export function workerPoolSize(env: Pick<WorkerEnv, 'WORKER_CONCURRENCY'>): number {
  return env.WORKER_CONCURRENCY + 3;
}
