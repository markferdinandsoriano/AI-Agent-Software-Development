import { ControlError, TaskConflictError } from '@aico/orchestration/control';
import { AppError } from './errors.ts';

/**
 * Runs an orchestration control inside the caller's transaction and maps its refusals to the one error shape:
 * NOT_FOUND → 404, VALIDATION_FAILED → 400 (Phase 6: a production reason), APPROVER_ROLE_REQUIRED → 403 (Phase 6,
 * A-13), every other refusal → 409 with `details.reason`. A concurrent task change (the worker moved the task first) is
 * a retryable 409 CONFLICT.
 */
function statusOf(code: string): number {
  if (code === 'NOT_FOUND') return 404;
  if (code === 'VALIDATION_FAILED') return 400;
  if (code === 'APPROVER_ROLE_REQUIRED') return 403;
  return 409;
}

export async function runControl<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ControlError) {
      throw new AppError(statusOf(error.code), error.code, error.message, error.code === 'NOT_FOUND' ? undefined : error.details);
    }
    if (error instanceof TaskConflictError) {
      throw new AppError(409, 'CONFLICT', 'The task changed while this request ran. Refresh and try again.', { reason: 'concurrent_change' });
    }
    throw error;
  }
}
