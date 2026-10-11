import { describe, expect, it } from 'vitest';
import { GitHubClient, GitHubClientError, type GitHubFetch, isPlatformProtection, parseTokenExpiration, protectionKindOf, resolveGitHubApiUrl } from './github-client.ts';

const TOKEN = `github_pat_${'Zq9'.repeat(25)}`;
type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

function fake(routes: (call: Call) => Reply | Error): { fetch: GitHubFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: GitHubFetch = async (url, init) => {
    const call = { method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const reply = routes(call);
    if (reply instanceof Error) throw reply;
    return { status: reply.status, headers: { get: (name: string) => reply.headers?.[name.toLowerCase()] ?? null }, json: async () => reply.body ?? {} };
  };
  return { fetch, calls };
}

const client = (fetch: GitHubFetch, requestTimeoutMs?: number) => new GitHubClient({ token: TOKEN, fetch, ...(requestTimeoutMs ? { requestTimeoutMs } : {}) });
const sha = 'a'.repeat(40);
const repo = (id: number, name: string) => ({ id, name, full_name: `acme/${name}`, owner: { login: 'acme' }, default_branch: 'main', private: true, html_url: `https://github.com/acme/${name}` });

async function failureOf(promise: Promise<unknown>): Promise<GitHubClientError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GitHubClientError) return error;
    throw error;
  }
  throw new Error('expected a GitHubClientError');
}

describe('GitHub client request shapes (TS-3)', () => {
  it('sends the token as a bearer header with the API version and JSON accept header', async () => {
    const { fetch, calls } = fake(() => ({ status: 200, body: { login: 'octo' }, headers: { 'github-authentication-token-expiration': '2026-12-01 00:00:00 UTC' } }));
    const user = await client(fetch).authenticatedUser();
    expect(user).toEqual({ login: 'octo', tokenExpiresAt: new Date('2026-12-01T00:00:00Z') });
    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: 'https://api.github.com/user',
      headers: { authorization: `Bearer ${TOKEN}`, 'x-github-api-version': '2022-11-28', accept: 'application/vnd.github+json' },
    });
  });

  it('encodes path segments and refuses invalid ones before sending', async () => {
    const { fetch, calls } = fake(() => ({ status: 200, body: { name: 'aico/todo-app', commit: { sha }, protected: false } }));
    await client(fetch).branch('acme', 'app', 'aico/todo-app');
    expect(calls[0]!.url).toBe('https://api.github.com/repos/acme/app/branches/aico%2Ftodo-app');
    for (const promise of [client(fetch).owner('a/b'), client(fetch).branch('acme', '..', 'main'), client(fetch).branch('acme', 'app', 'a\u0001b'), client(fetch).commit('acme', 'app', 'HEAD')]) {
      expect((await failureOf(promise)).failure).toBe('invalid_input');
    }
    expect(calls).toHaveLength(1);
  });

  it('lists repositories of an organization or of the token user, with Link pagination', async () => {
    const { fetch, calls } = fake((call) => ({
      status: 200,
      body: [repo(11, 'one'), repo(12, 'two')],
      headers: call.url.includes('page=1&') ? { link: '<https://api.github.com/x?page=2>; rel="next"' } : ({} as Record<string, string>),
    }));
    const page = await client(fetch).listRepositories('acme', 'Organization', 1);
    expect(page).toEqual({
      hasNext: true,
      items: [
        { id: '11', ownerLogin: 'acme', name: 'one', fullName: 'acme/one', defaultBranch: 'main', private: true, htmlUrl: 'https://github.com/acme/one' },
        { id: '12', ownerLogin: 'acme', name: 'two', fullName: 'acme/two', defaultBranch: 'main', private: true, htmlUrl: 'https://github.com/acme/two' },
      ],
    });
    expect((await client(fetch).listRepositories('octo', 'User', 2)).hasNext).toBe(false);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/orgs/acme/repos?type=all&per_page=30&page=1&sort=full_name',
      'https://api.github.com/user/repos?affiliation=owner&per_page=30&page=2&sort=full_name',
    ]);
  });

  it('creates a branch with POST /git/refs and maps 422 to branch_exists', async () => {
    let exists = false;
    const { fetch, calls } = fake(() => (exists ? { status: 422, body: { message: `Reference already exists ${TOKEN}` } } : ((exists = true), { status: 201, body: {} })));
    await client(fetch).createBranch('acme', 'app', 'feature/x', sha);
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://api.github.com/repos/acme/app/git/refs', body: { ref: 'refs/heads/feature/x', sha } });
    const error = await failureOf(client(fetch).createBranch('acme', 'app', 'feature/x', sha));
    expect(error.failure).toBe('branch_exists');
    expect(error.message).not.toContain('Reference');
  });

  it('returns null for missing repositories, branches, protection and commits', async () => {
    const { fetch } = fake((call) => (call.url.includes('/commits/') ? { status: 422 } : { status: 404, body: { message: 'Not Found' } }));
    const github = client(fetch);
    expect(await github.repositoryById('42')).toBeNull();
    expect(await github.branch('acme', 'app', 'nope')).toBeNull();
    expect(await github.branchProtection('acme', 'app', 'main')).toBeNull();
    expect(await github.commit('acme', 'app', sha)).toBeNull();
    expect((await failureOf(github.repositoryById('0'))).failure).toBe('invalid_input');
  });

  it('reads protection inline from branch lists and classifies it (C-23)', async () => {
    const { fetch, calls } = fake((call) =>
      call.url.includes('/protection')
        ? { status: 200, body: { required_status_checks: { contexts: ['aico/checks'] } } }
        : {
            status: 200,
            body: [
              { name: 'main', commit: { sha }, protected: false },
              { name: 'ours', commit: { sha }, protected: true, protection: { enabled: true, required_status_checks: { contexts: ['aico/checks'] } } },
              { name: 'theirs', commit: { sha }, protected: true, protection: { enabled: true, required_status_checks: { contexts: ['ci'] } } },
              { name: 'hidden', commit: { sha }, protected: true },
            ],
          },
    );
    const github = client(fetch);
    const page = await github.listBranches('acme', 'app', 1);
    expect(page.items.map((b) => b.requiredChecks)).toEqual([null, ['aico/checks'], ['ci'], null]);
    expect(await Promise.all(page.items.map((b) => github.protectionKind('acme', 'app', b)))).toEqual(['none', 'platform', 'other', 'platform']);
    // S2: inline checks other than exactly aico/checks are `other` without a call; the rest is read in full.
    expect(calls.filter((c) => c.url.includes('/protection')).map((c) => c.url).sort()).toEqual([
      'https://api.github.com/repos/acme/app/branches/hidden/protection',
      'https://api.github.com/repos/acme/app/branches/ours/protection',
    ]);
  });

  it("counts protection as the platform's only when it is exactly the platform's (S2)", () => {
    const ours = { required_status_checks: { strict: true, contexts: ['aico/checks'] }, enforce_admins: { enabled: true }, required_pull_request_reviews: { required_approving_review_count: 0 } };
    expect(isPlatformProtection(ours)).toBe(true);
    expect(isPlatformProtection({ required_status_checks: { contexts: [], checks: [{ context: 'aico/checks' }] } })).toBe(true);
    for (const extra of [
      { required_status_checks: { contexts: ['aico/checks', 'ci'] } },
      { required_status_checks: { contexts: [] } },
      { restrictions: { users: [], teams: [], apps: [] } },
      { required_pull_request_reviews: { required_approving_review_count: 1 } },
      { required_pull_request_reviews: { required_approving_review_count: 0, require_code_owner_reviews: true } },
      { required_pull_request_reviews: { required_approving_review_count: 0, require_last_push_approval: true } },
      { required_pull_request_reviews: { required_approving_review_count: 0, bypass_pull_request_allowances: { users: [{ login: 'x' }] } } },
      { required_linear_history: { enabled: true } },
      { required_signatures: { enabled: true } },
      { required_conversation_resolution: { enabled: true } },
      { lock_branch: { enabled: true } },
    ]) {
      expect(isPlatformProtection({ ...ours, ...extra }), JSON.stringify(extra)).toBe(false);
    }
    expect(protectionKindOf(false, ours)).toBe('none');
    expect(protectionKindOf(true, null)).toBe('none');
    expect(protectionKindOf(true, { ...ours, required_linear_history: { enabled: true } })).toBe('other');
  });
});

describe('GitHub client error mapping (AC-46)', () => {
  const cases: [string, Reply | Error, string, Partial<GitHubClientError>][] = [
    ['401', { status: 401 }, 'token_rejected', {}],
    ['403 with a permission header', { status: 403, headers: { 'x-accepted-github-permissions': 'administration=read' } }, 'permission_missing', { permission: 'administration' }],
    ['403 without a header', { status: 403 }, 'permission_missing', { permission: null }],
    ['403 rate limit', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 120) } }, 'rate_limited', {}],
    ['403 secondary limit', { status: 403, headers: { 'retry-after': '30' } }, 'rate_limited', { retryAfterSeconds: 30 }],
    ['429', { status: 429, headers: { 'retry-after': '7' } }, 'rate_limited', { retryAfterSeconds: 7 }],
    ['404', { status: 404 }, 'not_found', {}],
    ['500', { status: 500 }, 'unavailable', {}],
    ['network', new Error('ECONNRESET'), 'unavailable', {}],
    ['418', { status: 418 }, 'rejected', {}],
  ];
  for (const [name, reply, failure, extra] of cases) {
    it(`maps ${name} to ${failure} with a fixed message`, async () => {
      const { fetch } = fake(() => (reply instanceof Error ? reply : { ...reply, body: { message: `echo ${TOKEN}` } }));
      const error = await failureOf(client(fetch).listBranches('acme', 'app', 1));
      expect(error.failure).toBe(failure);
      expect(error).toMatchObject(extra);
      expect(`${String(error)} ${error.message} ${JSON.stringify(error)}`).not.toContain(TOKEN.slice(11, 19));
    });
  }

  it('maps an x-ratelimit-reset into seconds from now', async () => {
    const { fetch } = fake(() => ({ status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 120) } }));
    const error = await failureOf(client(fetch).listBranches('acme', 'app', 1));
    expect(error.retryAfterSeconds).toBeGreaterThan(100);
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(121);
  });

  it('aborts a request after its deadline (unavailable)', async () => {
    const fetch: GitHubFetch = (_url, init) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    const started = Date.now();
    expect((await failureOf(client(fetch, 50).authenticatedUser())).failure).toBe('unavailable');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('never exposes the token when serialized', () => {
    const { fetch } = fake(() => ({ status: 200 }));
    const github = client(fetch);
    expect(JSON.stringify(github)).not.toContain(TOKEN);
    expect(Object.values(github).join(' ')).not.toContain(TOKEN);
  });
});

describe('verification (REQ-3, REQ-56)', () => {
  const happy = (overrides: (call: Call) => Reply | undefined = () => undefined) =>
    fake((call) => {
      const override = overrides(call);
      if (override) return override;
      if (call.url.endsWith('/user')) return { status: 200, body: { login: 'octo' } };
      if (call.url.endsWith('/users/ACME')) return { status: 200, body: { login: 'acme', type: 'Organization' } };
      if (call.url.endsWith('/users/octo')) return { status: 200, body: { login: 'octo', type: 'User' } };
      if (call.url.endsWith('/users/someone')) return { status: 200, body: { login: 'someone', type: 'User' } };
      if (call.url.includes('/repos?')) return { status: 200, body: [repo(1, 'app')] };
      if (call.url.includes('/protection')) return { status: 404 };
      return { status: 200, body: [] };
    });

  it('accepts an organization owner with the canonical login and probes the four permissions', async () => {
    const { fetch, calls } = happy();
    expect(await client(fetch).verify('ACME')).toEqual({ ok: true, ownerLogin: 'acme', ownerType: 'Organization', tokenLogin: 'octo', tokenExpiresAt: null });
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/user',
      'https://api.github.com/users/ACME',
      'https://api.github.com/orgs/acme/repos?type=all&per_page=1&page=1&sort=full_name',
      'https://api.github.com/repos/acme/app/branches/main/protection',
      'https://api.github.com/repos/acme/app/contents/',
      'https://api.github.com/repos/acme/app/pulls?per_page=1&state=all',
      'https://api.github.com/repos/acme/app/commits/main/statuses?per_page=1',
    ]);
  });

  it('names a rejected token, an unknown owner, another user and the first missing permission', async () => {
    expect(await client(happy((c) => (c.url.endsWith('/user') ? { status: 401 } : undefined)).fetch).verify('acme')).toEqual({ ok: false, reason: 'token_rejected' });
    expect(await client(happy((c) => (c.url.includes('/users/') ? { status: 404 } : undefined)).fetch).verify('ghost')).toMatchObject({ ok: false, reason: 'owner_not_found' });
    expect(await client(happy().fetch).verify('someone')).toMatchObject({ ok: false, reason: 'not_token_user' });
    expect(await client(happy((c) => (c.url.includes('/pulls') || c.url.includes('/protection') ? { status: 403 } : undefined)).fetch).verify('ACME')).toMatchObject({
      ok: false,
      reason: 'permission_missing',
      permission: 'administration',
    });
  });

  it('accepts when no repository is reachable to probe, and surfaces rate limits instead of a missing permission', async () => {
    const { fetch, calls } = happy((c) => (c.url.includes('/repos?') ? { status: 200, body: [] } : undefined));
    expect(await client(fetch).verify('octo')).toMatchObject({ ok: true, ownerType: 'User' });
    expect(calls).toHaveLength(3);
    const limited = happy((c) => (c.url.includes('/contents/') ? { status: 403, headers: { 'retry-after': '5' } } : undefined));
    expect((await failureOf(client(limited.fetch).verify('ACME'))).failure).toBe('rate_limited');
  });
});

describe('helpers', () => {
  it('parses the token expiration header in UTC and with offsets', () => {
    expect(parseTokenExpiration('2026-12-01 00:00:00 UTC')).toEqual(new Date('2026-12-01T00:00:00Z'));
    expect(parseTokenExpiration('2026-12-01 09:00:00 +0900')).toEqual(new Date('2026-12-01T00:00:00Z'));
    expect(parseTokenExpiration(null)).toBeNull();
    expect(parseTokenExpiration('soon')).toBeNull();
  });

  it('honours GITHUB_API_URL under NODE_ENV=test only', () => {
    expect(resolveGitHubApiUrl({})).toBe('https://api.github.com');
    expect(resolveGitHubApiUrl({ NODE_ENV: 'test', GITHUB_API_URL: 'http://127.0.0.1:9999/' })).toBe('http://127.0.0.1:9999');
    expect(() => resolveGitHubApiUrl({ NODE_ENV: 'production', GITHUB_API_URL: 'http://x' })).toThrow(/NODE_ENV=test/);
    expect(() => resolveGitHubApiUrl({ NODE_ENV: 'development', GITHUB_API_URL: 'http://x' })).toThrow(/NODE_ENV=test/);
    expect(() => resolveGitHubApiUrl({ NODE_ENV: 'test', GITHUB_API_URL: 'file:///etc' })).toThrow();
  });
});
