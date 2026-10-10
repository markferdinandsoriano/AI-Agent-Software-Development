import { z } from 'zod';
import { MODEL_TRANSPORTS } from '@aico/shared';

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

export const workerEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().min(1),
    /** Defaults to `fake` under NODE_ENV=test and `claude-cli` otherwise (ADR 0007). */
    WORKER_MODEL_TRANSPORT: z.enum(MODEL_TRANSPORTS).optional(),
    WORKER_CONCURRENCY: int(1, 32).default(2),
    WORKER_POLL_INTERVAL_MS: int(50, 60_000).default(1000),
    CLAUDE_CLI_PATH: z.string().min(1).default('claude'),
    /** Transport cap per run for agents without a daily cost limit (A-6). */
    WORKER_DEFAULT_RUN_BUDGET_USD: z
      .string()
      .regex(/^\d{1,4}(\.\d{1,6})?$/, 'Expected a USD amount such as 0.50')
      .default('0.50'),
    WORKER_RUN_TIMEOUT_SECONDS: int(10, 3600).default(300),
    /** Simulated latency for the fake transport (e2e can observe running tasks). */
    WORKER_FAKE_DELAY_MS: int(0, 600_000).default(0),
    /** When set, serves GET /health (readiness for the e2e harness). */
    WORKER_HEALTH_PORT: int(0, 65_535).optional(),
    WORKER_HEALTH_HOST: z.string().min(1).default('127.0.0.1'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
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
