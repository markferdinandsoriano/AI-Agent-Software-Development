import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE, type ErrorCode, errorResponseSchema } from '@aico/shared';
import { resolveClientIp } from '../client-ip';

const UPSTREAM_PATH = '/api/v1/events/stream';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

const STREAM_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  // `no-transform` keeps the Next.js compression middleware from buffering the stream.
  'cache-control': 'no-cache, no-store, no-transform',
  'x-accel-buffering': 'no',
} as const;

export function jsonError(status: number, code: ErrorCode, message: string): Response {
  return Response.json({ error: { code, message } }, { status, headers: { 'cache-control': 'no-store' } });
}

/** The session token from a Cookie header, or null. Only a well-formed token is ever forwarded. */
export function readSessionToken(cookieHeader: string | null, cookieName: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== cookieName) continue;
    const value = rest.join('=');
    return TOKEN_PATTERN.test(value) ? value : null;
  }
  return null;
}

/**
 * Proxies GET /api/v1/events/stream for the browser's EventSource (REQ-29). It forwards only the session cookie and
 * the client header (never the browser's other headers or cookies), uses no timeout, and aborts the upstream request
 * when the browser disconnects. Non-200 upstream answers keep their status with a JSON body.
 */
export async function proxyEventStream(input: {
  request: Request;
  apiUrl: string;
  cookieName: string;
  fetchImpl?: typeof fetch;
  /** WEB_TRUST_PROXY: forward the client IP the same way apiGet/apiSend do (overwrite, never append). */
  trustProxy?: boolean;
}): Promise<Response> {
  const token = readSessionToken(input.request.headers.get('cookie'), input.cookieName);
  if (!token) return jsonError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = { cookie: `${input.cookieName}=${token}`, [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE, accept: 'text/event-stream' };
  const clientIp = resolveClientIp(input.request.headers.get('x-forwarded-for'), input.trustProxy ?? false);
  if (clientIp) headers['x-forwarded-for'] = clientIp;
  let upstream: Response;
  try {
    upstream = await fetchImpl(new URL(UPSTREAM_PATH, input.apiUrl), {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: input.request.signal,
    });
  } catch {
    return jsonError(503, 'SERVICE_UNAVAILABLE', 'Live updates are not available right now.');
  }
  if (upstream.status !== 200 || !upstream.body) {
    // Only the documented error shape is passed on (re-serialised from the parse, so nothing else leaks through).
    const parsed = errorResponseSchema.safeParse(await upstream.json().catch(() => null));
    if (parsed.success && upstream.status !== 200) {
      return Response.json(parsed.data, { status: upstream.status, headers: { 'cache-control': 'no-store' } });
    }
    return jsonError(upstream.status === 200 ? 502 : upstream.status, 'INTERNAL', `Live updates failed (${upstream.status}).`);
  }
  const reader = upstream.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch {
        controller.close();
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: 200, headers: STREAM_HEADERS });
}
