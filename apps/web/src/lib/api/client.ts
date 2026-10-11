import 'server-only';
import { cookies, headers } from 'next/headers';
import type { z } from 'zod';
import { resolveClientIp } from '../client-ip';
import { API_URL, SESSION_COOKIE_NAME, WEB_TRUST_PROXY } from '../config';
import { type ApiResult, type HttpMethod, performApiRequest } from './request';

async function forwardingContext() {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return {
    baseUrl: API_URL,
    sessionCookieName: SESSION_COOKIE_NAME,
    cookie: token ? `${SESSION_COOKIE_NAME}=${token}` : undefined,
    forwardedFor: resolveClientIp(headerStore.get('x-forwarded-for'), WEB_TRUST_PROXY),
  };
}

/** `timeoutMs`: GitHub-backed routes pass GITHUB_TIMEOUT_MS (C-26); the default is 10 s. */
export interface ApiCallOptions {
  timeoutMs?: number;
}

export async function apiGet<S extends z.ZodType>(path: string, schema: S, options: ApiCallOptions = {}): Promise<ApiResult<z.output<S>>> {
  return performApiRequest({ ...(await forwardingContext()), ...options, path, method: 'GET', parse: (json) => schema.parse(json) });
}

export async function apiSend<S extends z.ZodType>(
  method: Exclude<HttpMethod, 'GET'>,
  path: string,
  body: unknown,
  schema: S,
  options: ApiCallOptions = {},
): Promise<ApiResult<z.output<S>>> {
  return performApiRequest({ ...(await forwardingContext()), ...options, path, method, body, parse: (json) => schema.parse(json) });
}

export async function apiSendNoContent(
  method: Exclude<HttpMethod, 'GET'>,
  path: string,
  body?: unknown,
  options: ApiCallOptions = {},
): Promise<ApiResult<null>> {
  return performApiRequest({ ...(await forwardingContext()), ...options, path, method, body, parse: () => null });
}
