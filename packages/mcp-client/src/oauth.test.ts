import { afterEach, describe, expect, it } from 'vitest';
import { McpError } from './errors.ts';
import {
  buildAuthorizeUrl,
  createOAuthFetch,
  createPkce,
  discoverOAuth,
  exchangeCode,
  type OAuthMetadata,
  oauthMetadataSchema,
  refreshTokens,
  registerClient,
} from './oauth.ts';
import { type FakeMcpServer, type FakeOAuthOptions, startFakeMcpServer } from './testing/index.ts';

const REDIRECT = 'http://localhost:3100/mcp/oauth/callback';
const f = createOAuthFetch({ allowLoopback: true });
const servers: FakeMcpServer[] = [];
async function start(oauth: FakeOAuthOptions = {}): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer({ tools: [{ name: 'echo', handler: (args) => args }], oauth });
  servers.push(server);
  return server;
}
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

/** Discover, register and sign in at the fake: what the worker's discovery job plus a browser approval do. */
async function signIn(server: FakeMcpServer) {
  const meta = await discoverOAuth(server.url, f, { allowLoopback: true });
  const client = await registerClient(meta, REDIRECT, f);
  const pkce = createPkce();
  const state = 'state-value-0123456789abcdef';
  const url = buildAuthorizeUrl(meta, { clientId: client.clientId, redirectUri: REDIRECT, state, challenge: pkce.challenge });
  const { code } = server.oauth!.approve(url);
  return { meta, client, pkce, state, url, code };
}

describe('discoverOAuth', () => {
  it('follows the resource_metadata challenge to the authorization server metadata', async () => {
    const server = await start({ scopes: ['read', 'write'] });
    const meta = await discoverOAuth(server.url, f, { allowLoopback: true });
    expect(meta).toEqual({
      issuer: server.origin,
      authorizationEndpoint: `${server.origin}/authorize`,
      tokenEndpoint: `${server.origin}/token`,
      registrationEndpoint: `${server.origin}/register`,
      resource: server.url,
      scopes: ['read', 'write'],
      tokenEndpointAuthMethods: ['none', 'client_secret_post', 'client_secret_basic'],
    });
    expect(oauthMetadataSchema.parse(JSON.parse(JSON.stringify(meta)))).toEqual(meta);
  });

  it('finds the protected-resource metadata at its well-known path without a challenge', async () => {
    const server = await start({ challengeWithMetadata: false });
    const meta = await discoverOAuth(server.url, f, { allowLoopback: true });
    expect(meta.tokenEndpoint).toBe(`${server.origin}/token`);
    expect(meta.resource).toBe(server.url);
  });

  it('falls back to authorization server metadata on the MCP origin (servers without RFC 9728)', async () => {
    const server = await start({ protectedResourceMetadata: false });
    const meta = await discoverOAuth(server.url, f, { allowLoopback: true });
    expect(meta.issuer).toBe(server.origin);
    expect(meta.resource).toBe(server.url);
  });

  it('refuses metadata pointing at a plain http endpoint on a public host', async () => {
    const server = await start({ endpointBase: 'http://auth.example.com' });
    await expect(discoverOAuth(server.url, f, { allowLoopback: true })).rejects.toMatchObject({ kind: 'protocol' });
  });

  it('refuses loopback http endpoints unless loopback is allowed', async () => {
    const server = await start();
    const strict = createOAuthFetch({ allowLoopback: false });
    await expect(discoverOAuth(server.url, strict, { allowLoopback: false })).rejects.toMatchObject({ kind: 'blocked_address' });
  });

  it('a server without OAuth metadata is a protocol error', async () => {
    const server = await startFakeMcpServer({ tools: [] });
    servers.push(server);
    await expect(discoverOAuth(server.url, f, { allowLoopback: true })).rejects.toMatchObject({ kind: 'protocol' });
  });
});

describe('registration, sign-in link, exchange and refresh', () => {
  it('builds a sign-in link with PKCE S256, state and the resource indicator', async () => {
    const server = await start({ scopes: ['read'] });
    const { url, pkce, client } = await signIn(server);
    const params = new URL(url).searchParams;
    expect(params.get('response_type')).toBe('code');
    expect(params.get('client_id')).toBe(client.clientId);
    expect(params.get('redirect_uri')).toBe(REDIRECT);
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toBe(pkce.challenge);
    expect(params.get('state')).toBe('state-value-0123456789abcdef');
    expect(params.get('resource')).toBe(server.url);
    expect(params.get('scope')).toBe('read');
    expect(client.clientSecret).toBeNull();
    expect(pkce.verifier.length).toBeGreaterThanOrEqual(43);
    expect(pkce.verifier.length).toBeLessThanOrEqual(128);
  });

  it('exchanges a code once, with the right verifier only', async () => {
    const server = await start({ accessTokenTtlSeconds: 600 });
    const { meta, client, pkce, code } = await signIn(server);
    const wrong = await exchangeCode(meta, { clientId: client.clientId, clientSecret: null, code, verifier: createPkce().verifier, redirectUri: REDIRECT }, f).catch((e: unknown) => e);
    expect(wrong).toBeInstanceOf(McpError);
    expect(wrong).toMatchObject({ kind: 'auth', message: 'oauth_invalid_grant' });

    const second = await signIn(server);
    const before = Date.now();
    const tokens = await exchangeCode(second.meta, { clientId: second.client.clientId, clientSecret: null, code: second.code, verifier: second.pkce.verifier, redirectUri: REDIRECT }, f);
    expect(tokens.accessToken.length).toBeGreaterThan(10);
    expect(tokens.refreshToken).not.toBeNull();
    expect(new Date(tokens.expiresAt!).getTime()).toBeGreaterThanOrEqual(before + 590_000);
    expect(server.oauth!.acceptsAccessToken(tokens.accessToken)).toBe(true);

    const replay = await exchangeCode(second.meta, { clientId: second.client.clientId, clientSecret: null, code: second.code, verifier: second.pkce.verifier, redirectUri: REDIRECT }, f).catch((e: unknown) => e);
    expect(replay).toMatchObject({ kind: 'auth' });
    void pkce;
    void meta;
  });

  it('refreshes with rotation; a used refresh token is refused', async () => {
    const server = await start();
    const { meta, client, pkce, code } = await signIn(server);
    const first = await exchangeCode(meta, { clientId: client.clientId, clientSecret: null, code, verifier: pkce.verifier, redirectUri: REDIRECT }, f);
    const refreshed = await refreshTokens(meta, { clientId: client.clientId, clientSecret: null, refreshToken: first.refreshToken! }, f);
    expect(refreshed.accessToken).not.toBe(first.accessToken);
    expect(refreshed.refreshToken).not.toBe(first.refreshToken);
    expect(server.oauth!.stats.refreshes).toBe(1);
    await expect(refreshTokens(meta, { clientId: client.clientId, clientSecret: null, refreshToken: first.refreshToken! }, f)).rejects.toMatchObject({ kind: 'auth' });
  });

  it('authenticates a pre-registered confidential client, and refuses a wrong secret', async () => {
    const server = await start({ clients: [{ clientId: 'preset-client', clientSecret: 'preset-client-secret-value' }] });
    const meta = await discoverOAuth(server.url, f, { allowLoopback: true });
    const pkce = createPkce();
    const url = buildAuthorizeUrl(meta, { clientId: 'preset-client', redirectUri: REDIRECT, state: 's'.repeat(43), challenge: pkce.challenge });
    const { code } = server.oauth!.approve(url);
    const bad = await exchangeCode(meta, { clientId: 'preset-client', clientSecret: 'nope', code, verifier: pkce.verifier, redirectUri: REDIRECT }, f).catch((e: unknown) => e);
    expect(bad).toMatchObject({ kind: 'auth', message: 'oauth_invalid_client' });
    const again = server.oauth!.approve(url);
    const tokens = await exchangeCode(meta, { clientId: 'preset-client', clientSecret: 'preset-client-secret-value', code: again.code, verifier: pkce.verifier, redirectUri: REDIRECT }, f);
    expect(tokens.accessToken).toBeTruthy();
  });

  it('registration is refused when the server offers none', async () => {
    const server = await start({ registration: false });
    const meta = await discoverOAuth(server.url, f, { allowLoopback: true });
    expect(meta.registrationEndpoint).toBeNull();
    await expect(registerClient(meta, REDIRECT, f)).rejects.toMatchObject({ kind: 'protocol' });
  });

  it('no error message carries the code, verifier, client secret or a token', async () => {
    const server = await start({ clients: [{ clientId: 'c1', clientSecret: 'client-secret-xyz-123' }] });
    const meta: OAuthMetadata = await discoverOAuth(server.url, f, { allowLoopback: true });
    const pkce = createPkce();
    const { code } = server.oauth!.approve(buildAuthorizeUrl(meta, { clientId: 'c1', redirectUri: REDIRECT, state: 'x'.repeat(43), challenge: pkce.challenge }));
    const secrets = [code, pkce.verifier, 'client-secret-xyz-123', 'refresh-token-abcdef'];
    const errors = [
      await exchangeCode(meta, { clientId: 'c1', clientSecret: 'client-secret-xyz-123', code, verifier: 'wrong-verifier-'.padEnd(43, 'x'), redirectUri: REDIRECT }, f).catch((e: unknown) => e),
      await exchangeCode(meta, { clientId: 'c1', clientSecret: 'client-secret-xyz-123', code, verifier: pkce.verifier, redirectUri: REDIRECT }, f).catch((e: unknown) => e),
      await refreshTokens(meta, { clientId: 'c1', clientSecret: 'client-secret-xyz-123', refreshToken: 'refresh-token-abcdef' }, f).catch((e: unknown) => e),
    ];
    for (const error of errors) {
      expect(error).toBeInstanceOf(McpError);
      const text = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ''}`;
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
  });
});
