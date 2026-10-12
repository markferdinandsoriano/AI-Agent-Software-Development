import 'server-only';
import { z } from 'zod';
import { apiGet } from '../api/client';
import { jsonError } from './proxy-stream';

/**
 * Same-origin JSON reads for content loaded on expand (task outputs, run events). The path is a fixed template with
 * validated ids; the response is parsed with the shared schema before it reaches the browser.
 */
export async function proxyRead<S extends z.ZodType>(ids: string[], path: string, schema: S): Promise<Response> {
  if (!ids.every((id) => z.uuid().safeParse(id).success)) return jsonError(404, 'NOT_FOUND', 'Not found.');
  const result = await apiGet(path, schema);
  if (!result.ok) {
    const status = result.error.code === 'API_UNREACHABLE' ? 503 : result.error.status || 500;
    return Response.json({ error: { code: result.error.code, message: result.error.message } }, { status, headers: { 'cache-control': 'no-store' } });
  }
  return Response.json(result.data, { headers: { 'cache-control': 'no-store' } });
}
