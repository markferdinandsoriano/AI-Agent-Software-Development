import { createHash } from 'node:crypto';
import type { CredentialKeys } from '@aico/credentials';
import type { IntegrationErrorReason } from '@aico/shared';
import type { Env } from '../../env.ts';
import { AppError } from '../../lib/errors.ts';

/**
 * What the integrations routes need from the environment (ADR 0019): the credential keys (null outside production
 * when unset, REQ-41) and the queue the worker's integrations lane claims (must equal WORKER_INTEGRATIONS_QUEUE).
 */
export interface IntegrationsContext {
  keys: CredentialKeys | null;
  queue: string;
}

export function integrationsContextOf(env: Pick<Env, 'integrationCredentialKeys' | 'WORKER_INTEGRATIONS_QUEUE'>): IntegrationsContext {
  return { keys: env.integrationCredentialKeys, queue: env.WORKER_INTEGRATIONS_QUEUE };
}

/** C-3: integration refusals use the existing codes, told apart by `details.reason`. */
export function refusal(statusCode: 400 | 404 | 409 | 503, reason: IntegrationErrorReason, message: string, extra: Record<string, unknown> = {}): AppError {
  const code = statusCode === 400 ? 'VALIDATION_FAILED' : statusCode === 404 ? 'NOT_FOUND' : statusCode === 409 ? 'CONFLICT' : 'SERVICE_UNAVAILABLE';
  return new AppError(statusCode, code, message, { reason, ...extra });
}

/** REQ-41: sealing a secret needs INTEGRATION_CREDENTIALS_KEY. */
export function requireKeys(context: IntegrationsContext): CredentialKeys {
  if (!context.keys) throw refusal(503, 'credential_key_missing', 'Set INTEGRATION_CREDENTIALS_KEY to connect MCP servers.');
  return context.keys;
}

/** REQ-5, AC-7: every callback failure looks the same (no oracle for which check failed). */
export const oauthCallbackInvalid = () =>
  new AppError(400, 'BAD_REQUEST', 'The sign-in could not be completed. Start it again from the server page.', { reason: 'oauth_callback_invalid' });

export const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
