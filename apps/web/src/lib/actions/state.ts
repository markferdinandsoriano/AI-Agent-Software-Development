import type { z } from 'zod';
import { API_UNREACHABLE_MESSAGE, type ApiError } from '../api/request';

export type FieldErrors = Record<string, string[]>;
export type ActionState =
  | { status: 'idle' }
  | { status: 'success'; message: string; data?: Record<string, string>; announced?: boolean }
  | {
      status: 'error';
      message: string;
      fieldErrors: FieldErrors;
      values: Record<string, string>;
      /** An optional next step rendered inside the form alert (for example "Register agent"). */
      link?: { href: string; label: string };
      /** Machine-readable outcome for the calling component (for example `reason`, or ids to drop from a selection). */
      details?: Record<string, string>;
      /** The outcome is unknown (a write timed out): the alert offers "Reload" (GitHub ux §0.8). */
      reload?: boolean;
      /** The API's `details.reason`, for forms that recover in place (for example `branch_exists`). */
      reason?: string;
    };

export const BAD_SUBMISSION = 'That submission could not be read. Reload the page and try again.';

export const idleState: ActionState = { status: 'idle' };

/** Never echoed back into action state (and so never into the RSC payload): passwords and GitHub tokens (C-25). */
const SECRET_FIELDS = new Set(['password', 'token']);

export function formText(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

export function formValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string' && !SECRET_FIELDS.has(key) && !key.startsWith('$')) values[key] = value;
  }
  return values;
}

export function formErrorState(message: string, values: Record<string, string>): ActionState {
  return { status: 'error', message, fieldErrors: {}, values };
}

function addError(errors: FieldErrors, key: string, message: string): void {
  (errors[key] ??= []).push(message);
}

export function zodErrorState(error: z.ZodError, values: Record<string, string>): ActionState {
  const fieldErrors: FieldErrors = {};
  for (const issue of error.issues) addError(fieldErrors, issue.path.map(String).join('.') || '_form', issue.message);
  return { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors, values };
}

function isIssueList(value: unknown): value is { path: string; message: string }[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        'path' in item &&
        typeof item.path === 'string' &&
        'message' in item &&
        typeof item.message === 'string',
    )
  );
}

export function apiErrorState(error: ApiError, values: Record<string, string>): ActionState {
  const fieldErrors: FieldErrors = {};
  if (error.code === 'VALIDATION_FAILED' && isIssueList(error.details)) {
    for (const issue of error.details) addError(fieldErrors, issue.path.replace(/^\//, '').replaceAll('/', '.'), issue.message);
  }
  const message = error.code === 'API_UNREACHABLE' ? API_UNREACHABLE_MESSAGE : error.message;
  return { status: 'error', message, fieldErrors, values };
}

export function errorsFor(state: ActionState, ...keys: string[]): string[] | undefined {
  if (state.status !== 'error') return undefined;
  const messages = keys.flatMap((key) => state.fieldErrors[key] ?? []);
  return messages.length > 0 ? messages : undefined;
}

export function valueFor(state: ActionState, key: string, fallback = ''): string {
  return state.status === 'error' ? (state.values[key] ?? fallback) : fallback;
}

/** Errors for `key` and any nested `key.*` (for example `capabilities.2`), in path order, with the nested path. */
export function nestedErrorsFor(state: ActionState, key: string): { path: string; message: string }[] {
  if (state.status !== 'error') return [];
  return Object.entries(state.fieldErrors)
    .filter(([path]) => path === key || path.startsWith(`${key}.`))
    .sort(([a], [b]) => (a === key ? -1 : b === key ? 1 : a.localeCompare(b, undefined, { numeric: true })))
    .flatMap(([path, messages]) => messages.map((message) => ({ path, message })));
}
