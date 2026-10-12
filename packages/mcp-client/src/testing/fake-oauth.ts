import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Test-only: an OAuth 2.1 authorization server on the fake MCP server's origin, as the MCP authorization spec expects
 * one (RFC 9728 protected-resource metadata, RFC 8414 metadata, RFC 7591 registration, authorization code + PKCE S256
 * with a `resource` indicator, refresh-token rotation). Codes are single use; `GET /authorize` approves at once (or
 * denies with `access_denied`), so a browser following the sign-in link lands on the redirect URI with a code.
 */

export interface FakeOAuthOptions {
  /** Lifetime of issued access tokens (default 3600 s). */
  accessTokenTtlSeconds?: number;
  /** `GET /authorize` redirects with `error=access_denied`. */
  deny?: boolean;
  /** Offer dynamic client registration (default true). */
  registration?: boolean;
  /** Serve RFC 9728 metadata (default true). */
  protectedResourceMetadata?: boolean;
  /** Name the metadata in the 401 challenge (`resource_metadata`; default true when the metadata is served). */
  challengeWithMetadata?: boolean;
  scopes?: string[];
  /** Advertise endpoints under this base instead of the server's origin (tests of the endpoint scheme check). */
  endpointBase?: string;
  /** Pre-registered clients (a secret makes the client confidential: the token endpoint requires it). */
  clients?: { clientId: string; clientSecret?: string }[];
}

export interface FakeOAuthStats {
  registrations: number;
  authorizations: number;
  exchanges: number;
  refreshes: number;
  /** Token requests answered with an error. */
  failedTokenRequests: number;
}

export interface FakeOAuthServer {
  readonly issuer: string;
  readonly stats: FakeOAuthStats;
  /** Issues a code bound to the parameters of a sign-in link (what a browser approving it would receive). */
  approve(authorizeUrl: string): { code: string; state: string };
  acceptsAccessToken(token: string): boolean;
  /** Every access token issued so far is expired from now on. */
  expireAccessTokens(): void;
  /** Every refresh token issued so far stops working. */
  revokeRefreshTokens(): void;
  setDeny(deny: boolean): void;
  /** Delays every token endpoint answer by `ms` (a slow authorization server). */
  setTokenDelay(ms: number): void;
  /** Handles an OAuth route; false when the request is not one. */
  handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
}

interface Client {
  clientId: string;
  clientSecret: string | null;
  redirectUris: string[] | null;
}

interface PendingCode {
  clientId: string;
  redirectUri: string;
  challenge: string;
  resource: string | null;
  used: boolean;
}

const token = () => randomBytes(24).toString('base64url');

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

async function readText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export function createFakeOAuth(options: FakeOAuthOptions & { origin: string; resource: string }): FakeOAuthServer {
  const issuer = options.origin;
  const base = options.endpointBase ?? options.origin;
  const ttl = options.accessTokenTtlSeconds ?? 3600;
  const clients = new Map<string, Client>();
  for (const client of options.clients ?? []) clients.set(client.clientId, { clientId: client.clientId, clientSecret: client.clientSecret ?? null, redirectUris: null });
  const codes = new Map<string, PendingCode>();
  const accessTokens = new Map<string, number>();
  const refreshTokens = new Map<string, string>(); // refresh token → client id
  let tokenDelayMs = 0;
  const stats: FakeOAuthStats = { registrations: 0, authorizations: 0, exchanges: 0, refreshes: 0, failedTokenRequests: 0 };
  let deny = options.deny ?? false;
  const resourcePath = new URL(options.resource).pathname;

  const issueTokens = (clientId: string) => {
    const access = token();
    const refresh = token();
    accessTokens.set(access, Date.now() + ttl * 1000);
    refreshTokens.set(refresh, clientId);
    return { access_token: access, token_type: 'Bearer', expires_in: ttl, refresh_token: refresh, ...(options.scopes?.length ? { scope: options.scopes.join(' ') } : {}) };
  };

  const issueCode = (params: URLSearchParams): { code: string; state: string } | { error: string } => {
    const clientId = params.get('client_id') ?? '';
    const client = clients.get(clientId);
    const redirectUri = params.get('redirect_uri') ?? '';
    const challenge = params.get('code_challenge') ?? '';
    if (!client) return { error: 'unknown client' };
    if (params.get('response_type') !== 'code') return { error: 'unsupported response_type' };
    if (params.get('code_challenge_method') !== 'S256' || challenge.length < 43) return { error: 'PKCE S256 required' };
    if (client.redirectUris && !client.redirectUris.includes(redirectUri)) return { error: 'redirect_uri not registered' };
    const resource = params.get('resource');
    if (resource !== null && resource !== options.resource) return { error: 'unknown resource' };
    const code = token();
    codes.set(code, { clientId, redirectUri, challenge, resource, used: false });
    stats.authorizations++;
    return { code, state: params.get('state') ?? '' };
  };

  const authenticateClient = (req: IncomingMessage, form: URLSearchParams): Client | null => {
    let clientId = form.get('client_id');
    let secret = form.get('client_secret');
    const basic = req.headers.authorization?.startsWith('Basic ') ? Buffer.from(req.headers.authorization.slice(6), 'base64').toString('utf8') : null;
    if (basic) {
      const index = basic.indexOf(':');
      clientId = decodeURIComponent(basic.slice(0, index));
      secret = decodeURIComponent(basic.slice(index + 1));
    }
    const client = clients.get(clientId ?? '');
    if (!client) return null;
    if (client.clientSecret !== null && client.clientSecret !== secret) return null;
    return client;
  };

  const tokenError = (res: ServerResponse, error: string) => {
    stats.failedTokenRequests++;
    json(res, 400, { error, error_description: 'refused by the fake authorization server' });
  };

  return {
    issuer,
    stats,
    approve(authorizeUrl) {
      const result = issueCode(new URL(authorizeUrl).searchParams);
      if ('error' in result) throw new Error(`Fake OAuth refused the sign-in link: ${result.error}`);
      return result;
    },
    acceptsAccessToken(candidate) {
      const expiresAt = accessTokens.get(candidate);
      return expiresAt !== undefined && expiresAt > Date.now();
    },
    expireAccessTokens() {
      for (const key of accessTokens.keys()) accessTokens.set(key, 0);
    },
    revokeRefreshTokens() {
      refreshTokens.clear();
    },
    setDeny(value) {
      deny = value;
    },
    setTokenDelay(ms) {
      tokenDelayMs = ms;
    },
    async handle(req, res, url) {
      const path = url.pathname;
      if (path === '/.well-known/oauth-protected-resource' || path === `/.well-known/oauth-protected-resource${resourcePath}`) {
        if (options.protectedResourceMetadata === false) return false;
        json(res, 200, { resource: options.resource, authorization_servers: [issuer], bearer_methods_supported: ['header'], ...(options.scopes ? { scopes_supported: options.scopes } : {}) });
        return true;
      }
      if (path === '/.well-known/oauth-authorization-server') {
        json(res, 200, {
          issuer,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          ...(options.registration === false ? {} : { registration_endpoint: `${base}/register` }),
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
          ...(options.scopes ? { scopes_supported: options.scopes } : {}),
        });
        return true;
      }
      if (path === '/register' && req.method === 'POST') {
        if (options.registration === false) return false;
        const body = JSON.parse((await readText(req)) || '{}') as { redirect_uris?: unknown; token_endpoint_auth_method?: unknown };
        if (!Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0 || !body.redirect_uris.every((uri) => typeof uri === 'string')) {
          json(res, 400, { error: 'invalid_redirect_uri' });
          return true;
        }
        const clientId = `client-${token()}`;
        clients.set(clientId, { clientId, clientSecret: null, redirectUris: body.redirect_uris as string[] });
        stats.registrations++;
        json(res, 201, { client_id: clientId, redirect_uris: body.redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] });
        return true;
      }
      if (path === '/authorize' && req.method === 'GET') {
        const redirectUri = url.searchParams.get('redirect_uri') ?? '';
        const state = url.searchParams.get('state') ?? '';
        if (deny && URL.canParse(redirectUri)) {
          const target = new URL(redirectUri);
          target.searchParams.set('error', 'access_denied');
          target.searchParams.set('state', state);
          res.writeHead(302, { location: target.href }).end();
          return true;
        }
        const result = issueCode(url.searchParams);
        if ('error' in result) {
          json(res, 400, { error: 'invalid_request', error_description: result.error });
          return true;
        }
        const target = new URL(redirectUri);
        target.searchParams.set('code', result.code);
        target.searchParams.set('state', result.state);
        res.writeHead(302, { location: target.href }).end();
        return true;
      }
      if (path === '/token' && req.method === 'POST') {
        const form = new URLSearchParams(await readText(req));
        if (tokenDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, tokenDelayMs));
        const client = authenticateClient(req, form);
        if (!client) {
          tokenError(res, 'invalid_client');
          return true;
        }
        if (form.get('grant_type') === 'authorization_code') {
          const pending = codes.get(form.get('code') ?? '');
          const verifier = form.get('code_verifier') ?? '';
          const challenge = createHash('sha256').update(verifier).digest('base64url');
          if (!pending || pending.used || pending.clientId !== client.clientId || pending.redirectUri !== form.get('redirect_uri') || pending.challenge !== challenge) {
            if (pending) pending.used = true;
            tokenError(res, 'invalid_grant');
            return true;
          }
          pending.used = true;
          stats.exchanges++;
          json(res, 200, issueTokens(client.clientId));
          return true;
        }
        if (form.get('grant_type') === 'refresh_token') {
          const refresh = form.get('refresh_token') ?? '';
          if (refreshTokens.get(refresh) !== client.clientId) {
            tokenError(res, 'invalid_grant');
            return true;
          }
          refreshTokens.delete(refresh);
          stats.refreshes++;
          json(res, 200, issueTokens(client.clientId));
          return true;
        }
        tokenError(res, 'unsupported_grant_type');
        return true;
      }
      return false;
    },
  };
}
