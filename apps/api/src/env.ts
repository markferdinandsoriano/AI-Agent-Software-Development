import path from 'node:path';
import { z } from 'zod';
import { ARTIFACT_STORE_DRIVERS } from '@aico/artifact-store';
import { type CredentialKeys, CredentialKeyError, INTEGRATION_CREDENTIALS_KEY_PREFIX, loadOptionalCredentialKeys } from '@aico/credentials';
import { isCredentialKeyText, isTestCredentialKey } from '@aico/git-provider/github';
import {
  defaultEnvironmentsPerOrganization,
  DEPLOYMENTS_QUEUE,
  INTEGRATIONS_QUEUE,
  REMOVED_DOLLAR_LIMIT_VARIABLES,
  REPOSITORIES_QUEUE,
  removedDollarVariableWarning,
} from '@aico/shared';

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

/** An empty value (KEY= in a .env file) counts as unset. */
const blankAsUnset = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);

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
    /** ADR 0019: the integrations queue the API enqueues MCP and board jobs on. Must match the worker's WORKER_INTEGRATIONS_QUEUE. */
    WORKER_INTEGRATIONS_QUEUE: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Lowercase letters, digits, - and _ (at most 64)')
      .default(INTEGRATIONS_QUEUE),
    /** Phase 6 (REQ-86): environments desired running on the host. Must match the worker's value. */
    WORKER_MAX_RUNNING_ENVIRONMENTS: z.coerce.number().int().min(1).max(50).default(6),
    /**
     * S6-3: environments one organization may have desired running (1–50, at most WORKER_MAX_RUNNING_ENVIRONMENTS;
     * default 3, or the host's limit when lower). Must match the worker's value.
     */
    WORKER_MAX_ENVIRONMENTS_PER_ORG: z.coerce.number().int().min(1).max(50).optional(),
    /** ADR 0020 (C-3): the queue the API enqueues repository link and retarget jobs on. Must match the worker's. */
    WORKER_REPOSITORY_QUEUE: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Lowercase letters, digits, - and _ (at most 64)')
      .default(REPOSITORIES_QUEUE),
    /**
     * ADR 0020: base64 of exactly 32 bytes; encrypts organizations' GitHub tokens. The worker must use the same key. Without
     * it, connecting GitHub answers 503 (and production refuses to start once a connection exists).
     */
    INTEGRATION_CREDENTIALS_KEY: z
      .string()
      .trim()
      .refine(isCredentialKeyText, 'Must be base64 of exactly 32 bytes')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    /** The version stored with each encrypted token; bump it with a new key (old tokens then need replacing). */
    INTEGRATION_CREDENTIALS_KEY_VERSION: z.preprocess(blankAsUnset, z.coerce.number().int().min(1).max(1_000_000).default(1)),
    /**
     * S6: the previous key during a rotation, decrypt-only. A token still under it is re-encrypted with the current key on
     * the next successful verify. Must match the worker's.
     */
    INTEGRATION_CREDENTIALS_KEY_PREVIOUS: z
      .string()
      .trim()
      .refine(isCredentialKeyText, 'Must be base64 of exactly 32 bytes')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION: z.preprocess(blankAsUnset, z.coerce.number().int().min(1).max(1_000_000).optional()),
    /** Test only (fake GitHub server): refused unless NODE_ENV=test. */
    GITHUB_API_URL: z.url({ protocol: /^https?$/ }).optional(),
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
    if (env.GITHUB_API_URL !== undefined && env.NODE_ENV !== 'test') {
      ctx.addIssue({ code: 'custom', path: ['GITHUB_API_URL'], message: 'Only allowed when NODE_ENV=test' });
    }
    // S4: the published test key never protects real tokens.
    for (const name of ['INTEGRATION_CREDENTIALS_KEY', 'INTEGRATION_CREDENTIALS_KEY_PREVIOUS'] as const) {
      if (env.NODE_ENV === 'production' && isTestCredentialKey(env[name])) {
        ctx.addIssue({ code: 'custom', path: [name], message: 'The test key is refused in production' });
      }
    }
    if (env.INTEGRATION_CREDENTIALS_KEY_PREVIOUS !== undefined) {
      if (env.INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION === undefined) {
        ctx.addIssue({ code: 'custom', path: ['INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION'], message: 'Required with INTEGRATION_CREDENTIALS_KEY_PREVIOUS' });
      } else if (env.INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION === env.INTEGRATION_CREDENTIALS_KEY_VERSION) {
        ctx.addIssue({ code: 'custom', path: ['INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION'], message: 'Must differ from INTEGRATION_CREDENTIALS_KEY_VERSION' });
      }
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

/**
 * ADR 0019 (REQ-41, C-14): the keys sealing MCP credentials, from INTEGRATION_CREDENTIALS_KEY,
 * INTEGRATION_CREDENTIALS_KEY_VERSION and INTEGRATION_CREDENTIALS_KEY_V<n> (read by @aico/credentials, so the schema
 * above never holds them). Required in production; elsewhere null when unset, and the routes that seal a secret answer
 * 503 `credential_key_missing`.
 */
export type Env = z.output<typeof envSchema> & { integrationCredentialKeys: CredentialKeys | null };

/** S6-3: the per-organization environment limit in force (WORKER_MAX_ENVIRONMENTS_PER_ORG, or its default). */
export function maxEnvironmentsPerOrganization(env: Pick<Env, 'WORKER_MAX_RUNNING_ENVIRONMENTS' | 'WORKER_MAX_ENVIRONMENTS_PER_ORG'>): number {
  return env.WORKER_MAX_ENVIRONMENTS_PER_ORG ?? defaultEnvironmentsPerOrganization(env.WORKER_MAX_RUNNING_ENVIRONMENTS);
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  let integrationCredentialKeys: CredentialKeys | null;
  try {
    integrationCredentialKeys = loadOptionalCredentialKeys(source, INTEGRATION_CREDENTIALS_KEY_PREFIX);
  } catch (error) {
    // The message names the variable, never its value.
    if (error instanceof CredentialKeyError) throw new Error(`Invalid environment configuration:\n✖ ${error.message}`);
    throw error;
  }
  if (integrationCredentialKeys === null && result.data.NODE_ENV === 'production') {
    throw new Error(
      `Invalid environment configuration:\n✖ ${INTEGRATION_CREDENTIALS_KEY_PREFIX} is required in production (32 bytes, base64; generate one with: openssl rand -base64 32)`,
    );
  }
  return { ...result.data, integrationCredentialKeys };
}

/**
 * Removed in Phase 7 (dollar limits, ADR 0018): still accepted and ignored, with one startup warning each (REQ-3, A-8);
 * the same set the worker warns for (QA-2).
 */
export function removedEnvWarnings(source: Record<string, string | undefined> = process.env): string[] {
  const warnings = REMOVED_DOLLAR_LIMIT_VARIABLES.filter((name) => source[name] !== undefined && source[name] !== '').map(removedDollarVariableWarning);
  // ADR 0020: one key for every integration secret.
  if (source.GIT_CREDENTIALS_KEY !== undefined && source.GIT_CREDENTIALS_KEY !== '') {
    warnings.push('GIT_CREDENTIALS_KEY is no longer used: set INTEGRATION_CREDENTIALS_KEY (the one key for every integration secret, ADR 0020) and remove it.');
  }
  return warnings;
}
