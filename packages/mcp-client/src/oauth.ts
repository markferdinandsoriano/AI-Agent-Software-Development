import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { McpError, safeOAuthErrorCode } from './errors.ts';
import { createGuardedFetch, type GuardedFetch, type LookupFn } from './guard.ts';

/**
 * OAuth for MCP servers per the MCP authorization spec (ADR 0019): RFC 9728 protected-resource metadata → RFC 8414
 * authorization-server metadata → RFC 7591 dynamic registration when no client is configured → authorization code with
 * PKCE S256 and the RFC 8707 `resource` indicator → refresh. Every request goes through the outbound guard (pass a
 * fetch from createOAuthFetch). Errors never carry a code, verifier, secret, token or a response body: a refusal of the
 * token endpoint is McpError('auth', 'oauth_<error code>').
 */

export interface OAuthMetadata {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  /** The protected resource (the MCP server), sent as `resource`. */
  resource: string;
  scopes: string[];
  tokenEndpointAuthMethods: string[];
}

/** What the worker stores in `McpConnection.oauthMetadata` (no secrets) and reads back. */
export const oauthMetadataSchema = z.object({
  issuer: z.string(),
  authorizationEndpoint: z.string(),
  tokenEndpoint: z.string(),
  registrationEndpoint: z.string().nullable(),
  resource: z.string(),
  scopes: z.array(z.string()),
  tokenEndpointAuthMethods: z.array(z.string()),
});

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string | null;
  /** ISO time, from `expires_in`; null when the server gave none. */
  expiresAt: string | null;
}

export interface OAuthClient {
  clientId: string;
  clientSecret: string | null;
}

const METADATA_MAX_BYTES = 256 * 1024;
const OAUTH_TIMEOUT_MS = 30_000;
const OAUTH_CONNECT_TIMEOUT_MS = 15_000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The guarded fetch for metadata, registration and token requests (any origin; addresses still checked). */
export function createOAuthFetch(options: { allowLoopback: boolean; lookup?: LookupFn; signal?: AbortSignal }): GuardedFetch {
  return createGuardedFetch({
    allowLoopback: options.allowLoopback,
    ...(options.lookup ? { lookup: options.lookup } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    maxBodyBytes: METADATA_MAX_BYTES,
    timeoutMs: OAUTH_TIMEOUT_MS,
    connectTimeoutMs: OAUTH_CONNECT_TIMEOUT_MS,
  });
}

/** An endpoint must be https; plain http only to a loopback host when loopback is allowed (development and e2e). */
function checkedEndpoint(value: unknown, allowLoopback: boolean): string {
  if (typeof value !== 'string' || !URL.canParse(value)) throw new McpError('protocol', 'The OAuth metadata names an invalid endpoint');
  const url = new URL(value);
  const ok = url.protocol === 'https:' || (allowLoopback && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  if (!ok || url.username !== '' || url.password !== '' || url.hash !== '') throw new McpError('protocol', 'The OAuth metadata names an endpoint that is not https');
  return url.href;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw new McpError('protocol', 'The OAuth server sent invalid JSON');
  }
}

/** GET a metadata document; null on 4xx (try the next candidate). */
async function getMetadata(url: string, f: GuardedFetch): Promise<unknown> {
  const response = await f(url, { method: 'GET', headers: { accept: 'application/json', 'mcp-protocol-version': '2025-06-18' } });
  if (response.status >= 500) {
    await response.body?.cancel().catch(() => undefined);
    throw new McpError('unreachable', 'The OAuth server could not answer');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  return readJson(response);
}

const resourceMetadataSchema = z.object({
  resource: z.string(),
  authorization_servers: z.array(z.string()).min(1),
  scopes_supported: z.array(z.string()).optional(),
});

const authServerMetadataSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string().optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  response_types_supported: z.array(z.string()).optional(),
});

function wellKnown(base: URL, name: string): string[] {
  const path = base.pathname.replace(/\/+$/, '');
  if (path === '') return [`${base.origin}/.well-known/${name}`];
  return [`${base.origin}/.well-known/${name}${path}`, `${base.origin}/.well-known/${name}`];
}

function authServerCandidates(issuer: URL): string[] {
  const path = issuer.pathname.replace(/\/+$/, '');
  if (path === '') return [`${issuer.origin}/.well-known/oauth-authorization-server`, `${issuer.origin}/.well-known/openid-configuration`];
  return [
    `${issuer.origin}/.well-known/oauth-authorization-server${path}`,
    `${issuer.origin}/.well-known/openid-configuration${path}`,
    `${issuer.origin}${path}/.well-known/openid-configuration`,
  ];
}

/** `WWW-Authenticate: Bearer resource_metadata="…", scope="…"` of an unauthenticated request to the MCP URL. */
async function challenge(mcpUrl: string, f: GuardedFetch): Promise<{ resourceMetadata: string | null; scope: string | null }> {
  const response = await f(mcpUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ai-company', version: '1.0.0' } } }),
  });
  await response.body?.cancel().catch(() => undefined);
  const header = response.status === 401 ? (response.headers.get('www-authenticate') ?? '') : '';
  const metadata = /resource_metadata="([^"]+)"/i.exec(header)?.[1] ?? null;
  const scope = /scope="([^"]*)"/i.exec(header)?.[1] ?? null;
  return { resourceMetadata: metadata, scope };
}

const trimSlash = (value: string) => value.replace(/\/+$/, '');

export async function discoverOAuth(mcpUrl: string, f: GuardedFetch, options: { allowLoopback: boolean }): Promise<OAuthMetadata> {
  const server = new URL(mcpUrl);
  const { resourceMetadata, scope } = await challenge(mcpUrl, f);

  let resource = server.href;
  let issuer = server.origin;
  let scopes: string[] = scope ? scope.split(' ').filter(Boolean) : [];
  const candidates = resourceMetadata && URL.canParse(resourceMetadata) ? [new URL(resourceMetadata).href] : wellKnown(server, 'oauth-protected-resource');
  for (const candidate of candidates) {
    const document = await getMetadata(candidate, f);
    if (document === null) continue;
    const parsed = resourceMetadataSchema.safeParse(document);
    if (!parsed.success) throw new McpError('protocol', 'The protected-resource metadata is invalid');
    // RFC 9728 §3.3: the metadata must describe this server (same origin, a prefix of its path).
    if (!URL.canParse(parsed.data.resource)) throw new McpError('protocol', 'The protected-resource metadata names another resource');
    const declared = new URL(parsed.data.resource);
    if (declared.origin !== server.origin || !trimSlash(server.pathname).startsWith(trimSlash(declared.pathname))) {
      throw new McpError('protocol', 'The protected-resource metadata names another resource');
    }
    resource = parsed.data.resource;
    issuer = parsed.data.authorization_servers[0] as string;
    if (scopes.length === 0) scopes = parsed.data.scopes_supported ?? [];
    break;
  }

  const issuerUrl = new URL(checkedEndpoint(issuer, options.allowLoopback));
  let metadata: z.infer<typeof authServerMetadataSchema> | null = null;
  for (const candidate of authServerCandidates(issuerUrl)) {
    const document = await getMetadata(candidate, f);
    if (document === null) continue;
    const parsed = authServerMetadataSchema.safeParse(document);
    if (!parsed.success) throw new McpError('protocol', 'The authorization server metadata is invalid');
    metadata = parsed.data;
    break;
  }
  if (!metadata) throw new McpError('protocol', 'The server publishes no OAuth metadata');
  if (trimSlash(metadata.issuer) !== trimSlash(issuerUrl.href)) throw new McpError('protocol', 'The authorization server metadata names another issuer');
  if (metadata.code_challenge_methods_supported && !metadata.code_challenge_methods_supported.includes('S256')) {
    throw new McpError('protocol', 'The authorization server does not support PKCE S256');
  }
  if (metadata.response_types_supported && !metadata.response_types_supported.includes('code')) {
    throw new McpError('protocol', 'The authorization server does not support the authorization code flow');
  }
  return {
    issuer: metadata.issuer,
    authorizationEndpoint: checkedEndpoint(metadata.authorization_endpoint, options.allowLoopback),
    tokenEndpoint: checkedEndpoint(metadata.token_endpoint, options.allowLoopback),
    registrationEndpoint: metadata.registration_endpoint === undefined ? null : checkedEndpoint(metadata.registration_endpoint, options.allowLoopback),
    resource,
    scopes: scopes.filter((value) => /^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/.test(value)).slice(0, 50),
    tokenEndpointAuthMethods: metadata.token_endpoint_auth_methods_supported ?? [],
  };
}

const registrationSchema = z.object({ client_id: z.string().min(1).max(500), client_secret: z.string().min(1).max(4_000).optional() });

/** RFC 7591: a public client (`token_endpoint_auth_method: none`) for the platform's redirect URI. */
export async function registerClient(meta: OAuthMetadata, redirectUri: string, f: GuardedFetch): Promise<OAuthClient> {
  if (meta.registrationEndpoint === null) throw new McpError('protocol', 'The authorization server offers no client registration');
  const response = await f(meta.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'AI Company',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  if (!response.ok) throw await tokenEndpointError(response);
  const parsed = registrationSchema.safeParse(await readJson(response));
  if (!parsed.success) throw new McpError('protocol', 'The client registration response is invalid');
  return { clientId: parsed.data.client_id, clientSecret: parsed.data.client_secret ?? null };
}

/** PKCE (RFC 7636): a 43-character verifier from 32 random bytes and its S256 challenge. */
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function buildAuthorizeUrl(meta: OAuthMetadata, input: { clientId: string; redirectUri: string; state: string; challenge: string }): string {
  const url = new URL(meta.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', meta.resource);
  if (meta.scopes.length > 0) url.searchParams.set('scope', meta.scopes.join(' '));
  return url.href;
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1).max(16_000),
  token_type: z.string().optional(),
  expires_in: z.coerce.number().positive().max(10 * 365 * 24 * 3600).optional(),
  refresh_token: z.string().min(1).max(16_000).optional(),
});

/** A refusal: McpError('auth', 'oauth_<code>') for 4xx, `unreachable` for 5xx; the body is never echoed. */
async function tokenEndpointError(response: Response): Promise<McpError> {
  if (response.status >= 500) {
    await response.body?.cancel().catch(() => undefined);
    return new McpError('unreachable', 'The authorization server could not answer');
  }
  let code = 'error';
  try {
    code = safeOAuthErrorCode(((await response.json()) as { error?: unknown }).error);
  } catch {
    // not JSON: the generic code
  }
  return new McpError('auth', `oauth_${code}`);
}

async function tokenRequest(meta: OAuthMetadata, client: OAuthClient, params: Record<string, string>, f: GuardedFetch): Promise<OAuthTokens & { refreshToken: string | null }> {
  const body = new URLSearchParams({ ...params, resource: meta.resource });
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (client.clientSecret === null) {
    body.set('client_id', client.clientId);
  } else if (meta.tokenEndpointAuthMethods.includes('client_secret_post') && !meta.tokenEndpointAuthMethods.includes('client_secret_basic')) {
    body.set('client_id', client.clientId);
    body.set('client_secret', client.clientSecret);
  } else {
    // RFC 6749 §2.3.1: the default; both parts form-url-encoded first.
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`).toString('base64')}`;
  }
  const response = await f(meta.tokenEndpoint, { method: 'POST', headers, body: body.toString() });
  if (!response.ok) throw await tokenEndpointError(response);
  const parsed = tokenResponseSchema.safeParse(await readJson(response));
  if (!parsed.success) throw new McpError('protocol', 'The token response is invalid');
  if (parsed.data.token_type !== undefined && parsed.data.token_type.toLowerCase() !== 'bearer') throw new McpError('protocol', 'The token is not a bearer token');
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token ?? null,
    expiresAt: parsed.data.expires_in === undefined ? null : new Date(Date.now() + parsed.data.expires_in * 1000).toISOString(),
  };
}

export function exchangeCode(
  meta: OAuthMetadata,
  input: { clientId: string; clientSecret: string | null; code: string; verifier: string; redirectUri: string },
  f: GuardedFetch,
): Promise<OAuthTokens> {
  return tokenRequest(meta, { clientId: input.clientId, clientSecret: input.clientSecret }, { grant_type: 'authorization_code', code: input.code, code_verifier: input.verifier, redirect_uri: input.redirectUri }, f);
}

/** A response without a new refresh token keeps the old one (RFC 6749 §6). */
export async function refreshTokens(meta: OAuthMetadata, input: { clientId: string; clientSecret: string | null; refreshToken: string }, f: GuardedFetch): Promise<OAuthTokens> {
  const tokens = await tokenRequest(meta, { clientId: input.clientId, clientSecret: input.clientSecret }, { grant_type: 'refresh_token', refresh_token: input.refreshToken }, f);
  return { ...tokens, refreshToken: tokens.refreshToken ?? input.refreshToken };
}
