import 'server-only';
import type { z } from 'zod';
import { githubPageCursorSchema } from '@aico/shared';
import { apiGet } from '../api/client';
import { GITHUB_TIMEOUT_MS } from '../api/request';
import { jsonError } from '../live/proxy-stream';
import { errorDetails } from './format';

/**
 * Same-origin reads for the GitHub dialogs (repositories, branches, linkable projects): the path is a fixed template
 * with validated ids, the response is parsed with the shared schema, and an error keeps only its documented details
 * (reason, retry time, status detail, permission, GitHub owner), so the dialog can word it (ux §14.2).
 */
export async function githubProxyRead<S extends z.ZodType>(path: string, schema: S): Promise<Response> {
  const result = await apiGet(path, schema, { timeoutMs: GITHUB_TIMEOUT_MS });
  const headers = { 'cache-control': 'no-store' };
  if (result.ok) return Response.json(result.data, { headers });
  const { error } = result;
  const status = error.code === 'API_TIMEOUT' ? 504 : error.code === 'API_UNREACHABLE' ? 503 : error.status || 500;
  return Response.json({ error: { code: error.code, message: error.message, details: errorDetails(error) } }, { status, headers });
}

/** `?cursor=` when it is a valid page number; undefined otherwise (the first page). */
export function pageCursor(request: Request): string | undefined {
  const raw = new URL(request.url).searchParams.get('cursor');
  const parsed = githubPageCursorSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export const notFound = () => jsonError(404, 'NOT_FOUND', 'Not found.');
