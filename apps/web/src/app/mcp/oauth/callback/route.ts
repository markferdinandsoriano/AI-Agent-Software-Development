import { type NextRequest, NextResponse } from 'next/server';
import { mcpOauthCallbackBodySchema, mcpOauthCallbackResponseSchema } from '@aico/shared';
import { apiSend } from '@/lib/api/client';

export const dynamic = 'force-dynamic';

const FAILED = '/mcp?oauth=failed';

/**
 * The OAuth redirect URI of MCP connections (C-4, MCP UX §5.5): the authorization server sends the browser here with
 * `state` and `code` (or `error`). This handler forwards them server-side to the API's CSRF-protected POST with the
 * session, then redirects with 303 to the server page (`?signin=finishing` when a code was exchanged), or to
 * `/mcp?oauth=failed` on any failure. Neither redirect carries the state or the code.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const redirect = (path: string) => {
    const response = NextResponse.redirect(new URL(path, request.url), 303);
    response.headers.set('cache-control', 'no-store');
    response.headers.set('referrer-policy', 'no-referrer');
    return response;
  };
  const state = params.get('state');
  const code = params.get('code');
  const error = params.get('error');
  const parsed = mcpOauthCallbackBodySchema.safeParse({
    ...(state === null ? {} : { state }),
    ...(code === null ? {} : { code }),
    ...(error === null || code !== null ? {} : { error }),
  });
  if (!parsed.success) return redirect(FAILED);
  const result = await apiSend('POST', '/api/v1/mcp-connections/oauth/callback', parsed.data, mcpOauthCallbackResponseSchema);
  if (!result.ok) return redirect(FAILED);
  const id = result.data.connectionId;
  return redirect(parsed.data.code === undefined ? `/mcp/${id}` : `/mcp/${id}?signin=finishing`);
}
