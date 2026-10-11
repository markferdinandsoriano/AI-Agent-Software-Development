import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE, errorResponseSchema } from '@aico/shared';
import { resolveClientIp } from '../client-ip';
import { readSessionToken } from '../live/proxy-stream';

const TIMEOUT_MS = 30_000;
/** Read at most this much of an error body (it only carries `{ error: { code, message } }`). */
const MAX_ERROR_BYTES = 16 * 1024;

/** Passes bytes through and errors the stream once more than `max` have gone by. */
function byteLimit(max: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > max) controller.error(new Error('The file is larger than allowed.'));
      else controller.enqueue(chunk);
    },
  });
}

export function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}

async function errorCode(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > MAX_ERROR_BYTES || !(response.headers.get('content-type') ?? '').startsWith('application/json')) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  try {
    const text = await response.text();
    if (text.length > MAX_ERROR_BYTES) return null;
    const parsed = errorResponseSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.error.code : null;
  } catch {
    return null;
  }
}

export interface AttachmentProxyInput {
  request: Request;
  apiUrl: string;
  cookieName: string;
  trustProxy?: boolean;
  fetchImpl?: typeof fetch;
  /** The API path, built from validated ids only. */
  apiPath: string;
  accept: string;
  /** Exact content type the API documents; anything else is refused. */
  contentType: string;
  /** The only Content-Disposition the API documents (a server-built attachment name). */
  disposition: RegExp;
  /** Anything larger is refused rather than relayed (defence in depth). */
  maxBytes: number;
  /** Where to go: sign in (401) returns here; 404 goes here without a notice. */
  page: string;
  /** Any other failure. */
  failedLocation: string;
  /** 500 ARTIFACT_UNAVAILABLE (the stored file is missing or failed its integrity check); defaults to `failedLocation`. */
  unavailableLocation?: string;
}

/**
 * Streams an attachment from the API on the web origin, so the browser never talks to the API directly. Only the
 * session cookie and the client header are forwarded; the type, attachment name and nosniff are each checked against
 * what the API documents. The link is a navigation, so every failure answers with a redirect the browser can follow.
 */
export async function proxyAttachment(input: AttachmentProxyInput): Promise<Response> {
  const signIn = `/login?next=${encodeURIComponent(input.page)}`;
  const token = readSessionToken(input.request.headers.get('cookie'), input.cookieName);
  if (!token) return redirect(signIn);
  const headers: Record<string, string> = { cookie: `${input.cookieName}=${token}`, [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE, accept: input.accept };
  const clientIp = resolveClientIp(input.request.headers.get('x-forwarded-for'), input.trustProxy ?? false);
  if (clientIp) headers['x-forwarded-for'] = clientIp;

  let upstream: Response;
  try {
    upstream = await (input.fetchImpl ?? fetch)(new URL(input.apiPath, input.apiUrl), {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: AbortSignal.any([input.request.signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch {
    return redirect(input.failedLocation);
  }
  if (upstream.status === 401) {
    await upstream.body?.cancel().catch(() => undefined);
    return redirect(signIn);
  }
  if (upstream.status === 404) {
    await upstream.body?.cancel().catch(() => undefined);
    return redirect(input.page);
  }
  if (upstream.status !== 200) {
    if (upstream.status === 500 && input.unavailableLocation && (await errorCode(upstream)) === 'ARTIFACT_UNAVAILABLE') {
      return redirect(input.unavailableLocation);
    }
    await upstream.body?.cancel().catch(() => undefined);
    return redirect(input.failedLocation);
  }
  const disposition = upstream.headers.get('content-disposition') ?? '';
  const declared = Number(upstream.headers.get('content-length') ?? '0');
  if (declared > input.maxBytes || !upstream.body || upstream.headers.get('content-type') !== input.contentType || !input.disposition.test(disposition)) {
    await upstream.body?.cancel().catch(() => undefined);
    return redirect(input.failedLocation);
  }
  return new Response(upstream.body.pipeThrough(byteLimit(input.maxBytes)), {
    status: 200,
    headers: {
      'content-type': input.contentType,
      'content-disposition': disposition,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  });
}
