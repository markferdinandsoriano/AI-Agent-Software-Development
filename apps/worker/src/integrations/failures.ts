import { CredentialDecryptError } from '@aico/credentials';
import { isMcpError } from '@aico/mcp-client';
import type { McpStatusDetail } from '@aico/shared';
import { AdapterShapeError } from '../boards/types.ts';

/**
 * Why a job failed, as a connection status code (REQ-6) and whether another attempt may help (REQ-42: `auth`,
 * `blocked_address` and `protocol` fail at once; so do an unreadable credential and a failed refresh).
 */
export interface Failure {
  code: McpStatusDetail;
  retryable: boolean;
}

/** The credential changed (or the connection went away or was disabled) while the job ran: its result is discarded. */
export class StaleConnectionError extends Error {
  constructor() {
    super('The connection changed while the job ran');
    this.name = 'StaleConnectionError';
  }
}

/** Refreshing an OAuth access token was refused: the sign-in expired (UI: Sign in again). */
export class RefreshFailedError extends Error {
  constructor() {
    super('The OAuth refresh was refused');
    this.name = 'RefreshFailedError';
  }
}

/** The lane's deadline passed: the handler stops writing. */
export class DeadlineError extends Error {
  constructor() {
    super('The job ran past its deadline');
    this.name = 'DeadlineError';
  }
}

export function classifyFailure(error: unknown): Failure {
  if (error instanceof CredentialDecryptError) return { code: 'key_unavailable', retryable: false };
  if (error instanceof RefreshFailedError) return { code: 'auth_expired', retryable: false };
  if (error instanceof AdapterShapeError) return { code: 'protocol_error', retryable: false };
  if (error instanceof DeadlineError) return { code: 'timeout', retryable: true };
  if (isMcpError(error)) {
    switch (error.kind) {
      case 'auth':
        return { code: 'auth_rejected', retryable: false };
      case 'blocked_address':
        return { code: 'blocked_address', retryable: false };
      case 'protocol':
        return { code: 'protocol_error', retryable: false };
      case 'timeout':
        return { code: 'timeout', retryable: true };
      case 'too_large':
        return { code: 'too_large', retryable: true };
      case 'tool':
        return { code: 'protocol_error', retryable: true };
      default:
        return { code: 'unreachable', retryable: true };
    }
  }
  // Anything else (a database hiccup, a bug) is retried; it is reported as unreachable only on the last attempt.
  return { code: 'unreachable', retryable: true };
}

/** Codes that mean the credential itself is unusable: a board job failing with one also fails the connection. */
export const CREDENTIAL_CODES: ReadonlySet<McpStatusDetail> = new Set(['auth_rejected', 'auth_expired', 'key_unavailable']);
