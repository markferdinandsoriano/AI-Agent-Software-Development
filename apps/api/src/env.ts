import path from 'node:path';
import { z } from 'zod';
import { ARTIFACT_STORE_DRIVERS } from '@aico/artifact-store';
import { defaultEnvironmentsPerOrganization, DEPLOYMENTS_QUEUE, REMOVED_DOLLAR_LIMIT_VARIABLES, removedDollarVariableWarning } from '@aico/shared';

/** Mirrors what Fastify's `trustProxy` accepts: boolean, hop count, or a list of addresses/CIDRs/keywords. */
const trustProxySchema = z.string().transform((raw, ctx): boolean | number | string[] => {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    if (hops >= 1) return hops;
    ctx.addIssue({
      code: 'custom',
      message: 'Hop count must be a positive integer',
    });
    return z.NEVER;
  }
  const entries = value.split(',').map((entry) => entry.trim());
  if (entries.some((entry) => entry === '' || /\s/.test(entry))) {
    ctx.addIssue({
      code: 'custom',
      message: 'Expected false, true, a hop count, or a comma-separated list',
    });
    return z.NEVER;
  }
  return entries;
});

const webOriginSchema = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== 'null';
}, 'Must be an http(s) origin');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().min(1),
    WEB_ORIGIN: webOriginSchema,
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(4001),
    API_HOST: z.string().min(1).default('127.0.0.1'),
    SESSION_COOKIE_NAME: z
      .string()
      .regex(/^[a-z_]+$/)
      .default('aico_session'),
    TRUST_PROXY: trustProxySchema.default(false),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /** Phase 6 (A-30): the deployments queue the API enqueues deploy jobs on. Must match the worker's WORKER_DEPLOY_QUEUE. */
    WORKER_DEPLOY_QUEUE: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Lowercase letters, digits, - and _ (at most 64)')
      .default(DEPLOYMENTS_QUEUE),
    /** Phase 6 (REQ-86): environments desired running on the host. Must match the worker's value. */
    WORKER_MAX_RUNNING_ENVIRONMENTS: z.coerce.number().int().min(1).max(50).default(6),
    /**
     * S6-3: environments one organization may have desired running (1–50, at most WORKER_MAX_RUNNING_ENVIRONMENTS;
     * default 3, or the host's limit when lower). Must match the worker's value.
     */
    WORKER_MAX_ENVIRONMENTS_PER_ORG: z.coerce.number().int().min(1).max(50).optional(),
    /** Artifact store driver (ADR 0009): `filesystem`; `s3` is reserved and refused at startup. */
    ARTIFACT_STORE_DRIVER: z.enum(ARTIFACT_STORE_DRIVERS).default('filesystem'),
    /**
     * Absolute root of the filesystem store; default `<repo>/.data/artifacts` (A-8). Must be the worker's root: the
     * API only reads (it never creates the directory).
     */
    ARTIFACT_STORE_DIR: z
      .string()
      .min(1)
      .refine((value) => path.isAbsolute(value), 'Must be an absolute path')
      .optional(),
  })
  .superRefine((env, ctx) => {
    if (env.WORKER_MAX_ENVIRONMENTS_PER_ORG !== undefined && env.WORKER_MAX_ENVIRONMENTS_PER_ORG > env.WORKER_MAX_RUNNING_ENVIRONMENTS) {
      ctx.addIssue({ code: 'custom', path: ['WORKER_MAX_ENVIRONMENTS_PER_ORG'], message: 'Must not exceed WORKER_MAX_RUNNING_ENVIRONMENTS' });
    }
    if (env.ARTIFACT_STORE_DRIVER === 's3') {
      ctx.addIssue({ code: 'custom', path: ['ARTIFACT_STORE_DRIVER'], message: 's3 is not implemented yet (ADR 0009); use filesystem' });
    }
    if (
      env.NODE_ENV === 'production' &&
      URL.canParse(env.WEB_ORIGIN) &&
      new URL(env.WEB_ORIGIN).protocol !== 'https:'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_ORIGIN'],
        message: 'Must use https in production',
      });
    }
  });

export type Env = z.output<typeof envSchema>;

/** S6-3: the per-organization environment limit in force (WORKER_MAX_ENVIRONMENTS_PER_ORG, or its default). */
export function maxEnvironmentsPerOrganization(env: Pick<Env, 'WORKER_MAX_RUNNING_ENVIRONMENTS' | 'WORKER_MAX_ENVIRONMENTS_PER_ORG'>): number {
  return env.WORKER_MAX_ENVIRONMENTS_PER_ORG ?? defaultEnvironmentsPerOrganization(env.WORKER_MAX_RUNNING_ENVIRONMENTS);
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/**
 * Removed in Phase 7 (dollar limits, ADR 0018): still accepted and ignored, with one startup warning each (REQ-3, A-8);
 * the same set the worker warns for (QA-2).
 */
export function removedEnvWarnings(source: Record<string, string | undefined> = process.env): string[] {
  return REMOVED_DOLLAR_LIMIT_VARIABLES.filter((name) => source[name] !== undefined && source[name] !== '').map(removedDollarVariableWarning);
}
