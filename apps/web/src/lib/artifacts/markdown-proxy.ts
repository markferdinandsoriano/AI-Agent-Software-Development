import { ARTIFACT_KINDS, ARTIFACT_MARKDOWN_CONTENT_TYPE, CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '@aico/shared';
import { z } from 'zod';
import { resolveClientIp } from '../client-ip';
import { readSessionToken } from '../live/proxy-stream';

/** The only Content-Disposition the API sends: a server-generated `<kind>-v<version>.md` (A-9). */
const DISPOSITION = new RegExp(`^attachment; filename="(${ARTIFACT_KINDS.join('|')})-v[1-9][0-9]*\\.md"$`);
const TIMEOUT_MS = 30_000;
/** Far above any export of a 256 KB document; anything larger is refused rather than relayed (defence in depth). */
export const MAX_MARKDOWN_BYTES = 512 * 1024;

/** Passes bytes through and errors the stream once more than `max` have gone by. */
function byteLimit(max: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > max) controller.error(new Error('The Markdown file is larger than allowed.'));
      else controller.enqueue(chunk);
    },
  });
}

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}

/**
 * GET /api/artifacts/:id/markdown on the web origin (ux spec §4.7): streams GET /api/v1/artifacts/:id/markdown with
 * its type, attachment name and nosniff (each checked against what the API is documented to send), forwarding only
 * the session cookie and the client header. The link is a navigation, so every failure answers with a redirect the
 * browser can follow: sign in (401), the artifact page (404, which renders not found), or the artifact page with the
 * `download-failed` notice (anything else). Locations are built from the validated id only.
 */
export async function proxyArtifactMarkdown(input: {
  request: Request;
  id: string;
  apiUrl: string;
  cookieName: string;
  trustProxy?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const id = z.uuid().safeParse(input.id);
  if (!id.success) return redirect('/artifacts');
  const page = `/artifacts/${id.data}`;
  const signIn = `/login?next=${encodeURIComponent(page)}`;
  const failed = `${page}?notice=download-failed`;

  const token = readSessionToken(input.request.headers.get('cookie'), input.cookieName);
  if (!token) return redirect(signIn);
  const headers: Record<string, string> = { cookie: `${input.cookieName}=${token}`, [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE, accept: 'text/markdown' };
  const clientIp = resolveClientIp(input.request.headers.get('x-forwarded-for'), input.trustProxy ?? false);
  if (clientIp) headers['x-forwarded-for'] = clientIp;

  let upstream: Response;
  try {
    upstream = await (input.fetchImpl ?? fetch)(new URL(`/api/v1/artifacts/${id.data}/markdown`, input.apiUrl), {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: AbortSignal.any([input.request.signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch {
    return redirect(failed);
  }
  if (upstream.status === 401) return redirect(signIn);
  if (upstream.status === 404) return redirect(page);
  const disposition = upstream.headers.get('content-disposition') ?? '';
  const declared = Number(upstream.headers.get('content-length') ?? '0');
  if (
    declared > MAX_MARKDOWN_BYTES ||
    upstream.status !== 200 ||
    !upstream.body ||
    upstream.headers.get('content-type') !== ARTIFACT_MARKDOWN_CONTENT_TYPE ||
    !DISPOSITION.test(disposition)
  ) {
    await upstream.body?.cancel().catch(() => undefined);
    return redirect(failed);
  }
  return new Response(upstream.body.pipeThrough(byteLimit(MAX_MARKDOWN_BYTES)), {
    status: 200,
    headers: {
      'content-type': ARTIFACT_MARKDOWN_CONTENT_TYPE,
      'content-disposition': disposition,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    },
  });
}
