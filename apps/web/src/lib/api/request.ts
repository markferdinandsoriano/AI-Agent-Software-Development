import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE, type ErrorCode, errorResponseSchema } from '@aico/shared';

export type ApiErrorCode = ErrorCode | 'API_UNREACHABLE';
export interface ApiError {
  status: number;
  code: ApiErrorCode;
  message: string;
  details?: unknown;
}
export type ApiResult<T> = { ok: true; data: T; sessionToken: string | null } | { ok: false; error: ApiError };
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export const API_UNREACHABLE_MESSAGE = 'The API server could not be reached. Check that it is running, then try again.';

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
  } catch {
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
