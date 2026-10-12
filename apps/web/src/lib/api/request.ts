import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE, type ErrorCode, errorResponseSchema } from '@aico/shared';

/**
 * `API_UNREACHABLE`: the request never got an answer (network failure, refused connection). `API_TIMEOUT`: the web
 * server gave up waiting (`timeoutMs`), so a write's outcome is unknown (GitHub-backed routes, C-26).
 */
export type ApiErrorCode = ErrorCode | 'API_UNREACHABLE' | 'API_TIMEOUT';
export interface ApiError {
  status: number;
  code: ApiErrorCode;
  message: string;
  details?: unknown;
}
export type ApiResult<T> = { ok: true; data: T; sessionToken: string | null } | { ok: false; error: ApiError };
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export const API_UNREACHABLE_MESSAGE = 'The API server could not be reached. Check that it is running, then try again.';
export const API_TIMEOUT_MESSAGE = 'The API didn’t answer in time. Reload the page to see the current state.';
/** GitHub-backed routes wait for GitHub (8 s per call, several calls), so the web waits longer for them (REQ-53). */
export const GITHUB_TIMEOUT_MS = 30_000;

export interface ApiRequestInput<T> {
  baseUrl: string;
  path: string;
  method: HttpMethod;
  body?: unknown;
  parse: (json: unknown) => T;
  sessionCookieName: string;
  cookie?: string | undefined;
  /** Becomes the whole `x-forwarded-for` value (overwrite, never append). Omit to send none. */
  forwardedFor?: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function readSessionToken(response: Response, cookieName: string): string | null {
  for (const header of response.headers.getSetCookie()) {
    if (!header.startsWith(`${cookieName}=`)) continue;
    const value = header.slice(cookieName.length + 1).split(';')[0] ?? '';
    return value.length > 0 ? value : null;
  }
  return null;
}

export async function performApiRequest<T>(input: ApiRequestInput<T>): Promise<ApiResult<T>> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = { [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE, accept: 'application/json' };
  if (input.body !== undefined) headers['content-type'] = 'application/json';
  if (input.cookie) headers.cookie = input.cookie;
  if (input.forwardedFor) headers['x-forwarded-for'] = input.forwardedFor;

  let response: Response;
  try {
    response = await fetchImpl(new URL(input.path, input.baseUrl), {
      method: input.method,
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
    });
  } catch (error) {
    // AbortSignal.timeout rejects with a DOMException named TimeoutError: the API may still be working on it.
    if (typeof error === 'object' && error !== null && 'name' in error && error.name === 'TimeoutError') {
      return { ok: false, error: { status: 0, code: 'API_TIMEOUT', message: API_TIMEOUT_MESSAGE } };
    }
    return { ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: API_UNREACHABLE_MESSAGE } };
  }

  const json: unknown = response.status === 204 ? null : await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = errorResponseSchema.safeParse(json);
    return {
      ok: false,
      error: parsed.success
        ? { status: response.status, ...parsed.data.error }
        : { status: response.status, code: 'INTERNAL', message: `The API returned an unexpected error (${response.status}).` },
    };
  }
  try {
    return { ok: true, data: input.parse(json), sessionToken: readSessionToken(response, input.sessionCookieName) };
  } catch {
    return {
      ok: false,
      error: { status: response.status, code: 'INTERNAL', message: 'The API returned a response this app does not understand.' },
    };
  }
}
