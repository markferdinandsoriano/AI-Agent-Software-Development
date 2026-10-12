import type { z } from 'zod';
import { errorResponseSchema } from '@aico/shared';
import type { ApiError, ApiErrorCode } from '../api/request';

export type ReadResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

const WEB_CODES = new Set<string>(['API_UNREACHABLE', 'API_TIMEOUT']);

/**
 * Browser-side read of one of this app's same-origin GitHub routes, parsed with the shared schema. A failed fetch is
 * reported as API_UNREACHABLE (the web server itself didn't answer).
 */
export async function readJson<S extends z.ZodType>(url: string, schema: S, fetchImpl: typeof fetch = fetch): Promise<ReadResult<z.output<S>>> {
  let response: Response;
  try {
    response = await fetchImpl(url, { headers: { accept: 'application/json' }, cache: 'no-store' });
  } catch {
    return { ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: 'Can’t reach the server. Check your connection, then try again.' } };
  }
  const json: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const raw = json as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined;
    if (raw?.error && typeof raw.error.code === 'string' && WEB_CODES.has(raw.error.code)) {
      return { ok: false, error: { status: response.status, code: raw.error.code as ApiErrorCode, message: String(raw.error.message ?? '') } };
    }
    const parsed = errorResponseSchema.safeParse(json);
    return {
      ok: false,
      error: parsed.success ? { status: response.status, ...parsed.data.error } : { status: response.status, code: 'INTERNAL', message: `The server returned an unexpected error (${response.status}).` },
    };
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: { status: response.status, code: 'INTERNAL', message: 'The server returned a response this app does not understand.' } };
}
