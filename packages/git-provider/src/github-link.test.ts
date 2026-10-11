import { describe, expect, it, vi } from 'vitest';
import { type FetchLike, GitHubGitProvider } from './github.ts';
import { GitProviderError } from './provider.ts';

/**
 * ADR 0018 provider behaviour against a mocked fetch: target-branch protection (URL-encoded, never over rules the
 * platform did not set), linking by GitHub id with the npm compatibility check from the root tree, renames, and the
 * 401/403 failure reasons that drive the connection state (C-11, C-16, C-23, REQ-18, REQ-35, REQ-37).
 */

const TOKEN = 'github_pat_LINK_TEST_TOKEN_VALUE_0123456789';
const HEAD = 'c'.repeat(40);
type Call = { method: string; url: string; body: unknown };
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

function mockFetch(route: (call: Call) => Reply | undefined): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const reply = route(call) ?? { status: 500 };
    return { status: reply.status, headers: { get: (name: string) => reply.headers?.[name.toLowerCase()] ?? null }, json: async () => reply.body ?? {} };
  };
  return { fetch, calls };
}

const pkg = (scripts: Record<string, string>) => ({ content: Buffer.from(JSON.stringify({ name: 'x', scripts })).toString('base64'), encoding: 'base64' });

/** A linked repository `octo/app` (id 42) whose `aico/todo-app` branch has the given root files. */
function linkable(options: { files?: { path: string; size?: number }[]; scripts?: Record<string, string>; protection?: Reply; name?: string; owner?: string; branchMissing?: boolean } = {}) {
  const files = options.files ?? [{ path: 'package.json', size: 200 }, { path: 'package-lock.json', size: 2 * 1024 * 1024 }];
  const name = options.name ?? 'app';
  const owner = options.owner ?? 'octo';
  return mockFetch((call) => {
    const u = new URL(call.url);
    if (u.pathname === '/repositories/42') return { status: 200, body: { id: 42, name, owner: { login: owner }, default_branch: 'main', html_url: `https://github.com/${owner}/${name}` } };
    if (u.pathname === `/repos/${owner}/${name}/branches/aico%2Ftodo-app` || u.pathname === `/repos/${owner}/${name}/branches/aico/todo-app`) {
      return options.branchMissing ? { status: 404 } : { status: 200, body: { name: 'aico/todo-app', commit: { sha: HEAD } } };
    }
    if (u.pathname === `/repos/${owner}/${name}/git/trees/${HEAD}`) return { status: 200, body: { tree: files.map((f) => ({ path: f.path, type: 'blob', size: f.size ?? 10 })) } };
    if (u.pathname === `/repos/${owner}/${name}/contents/package.json`) return { status: 200, body: pkg(options.scripts ?? { build: 'tsc', test: 'vitest run', lint: 'eslint .' }) };
    if (u.pathname.endsWith('/protection')) return call.method === 'GET' ? (options.protection ?? { status: 404 }) : { status: 200 };
    return undefined;
  });
}

const provider = (fetch: FetchLike, extra: Partial<ConstructorParameters<typeof GitHubGitProvider>[0]> = {}) =>
  new GitHubGitProvider({ token: TOKEN, owner: 'octo', fetch, ...extra });

async function failure(promise: Promise<unknown>): Promise<GitProviderError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GitProviderError) return error;
    throw error;
  }
  throw new Error('expected a GitProviderError');
}

describe('protectBranch (C-23)', () => {
  it('URL-encodes the branch and protects it with aico/checks when it has no protection', async () => {
    const { fetch, calls } = mockFetch((call) => (call.url.endsWith('/protection') ? (call.method === 'GET' ? { status: 404 } : { status: 200 }) : undefined));
    await provider(fetch).protectBranch({ name: 'app', branch: 'aico/todo-app' });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'GET /repos/octo/app/branches/aico%2Ftodo-app/protection',
      'PUT /repos/octo/app/branches/aico%2Ftodo-app/protection',
    ]);
    expect(calls[1]?.body).toMatchObject({ required_status_checks: { strict: true, contexts: ['aico/checks'] }, enforce_admins: true, allow_force_pushes: false, allow_deletions: false });
  });

  it('reapplies protection the platform set earlier (aico/checks required)', async () => {
    const { fetch, calls } = mockFetch((call) =>
      call.url.endsWith('/protection') ? (call.method === 'GET' ? { status: 200, body: { required_status_checks: { contexts: ['aico/checks'] } } } : { status: 200 }) : undefined,
    );
    await provider(fetch).protectBranch({ name: 'app', branch: 'release' });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  });

  it('never replaces protection the platform did not set: refused, nothing written', async () => {
    const { fetch, calls } = mockFetch((call) =>
      call.url.endsWith('/protection') ? { status: 200, body: { required_status_checks: { contexts: ['ci/build'] }, required_pull_request_reviews: { required_approving_review_count: 2 } } } : undefined,
    );
    const error = await failure(provider(fetch).protectBranch({ name: 'app', branch: 'release' }));
    expect(error).toMatchObject({ failure: 'provider_refused', reason: 'target_branch_protected', retryable: false });
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('refuses aico/checks protection that carries rules beyond the platform\'s (S2)', async () => {
    const { fetch, calls } = mockFetch((call) =>
      call.url.endsWith('/protection')
        ? { status: 200, body: { required_status_checks: { contexts: ['aico/checks'] }, required_pull_request_reviews: { required_approving_review_count: 2 } } }
        : undefined,
    );
    expect(await failure(provider(fetch).protectBranch({ name: 'app', branch: 'release' }))).toMatchObject({ reason: 'target_branch_protected' });
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('fails closed when GitHub refuses protection (A-13)', async () => {
    const { fetch } = mockFetch((call) => (call.url.endsWith('/protection') ? (call.method === 'GET' ? { status: 404 } : { status: 403 }) : undefined));
    expect(await failure(provider(fetch).protectBranch({ name: 'app', branch: 'aico/x' }))).toMatchObject({ failure: 'branch_protection_unavailable', retryable: false });
  });
});

describe('linkRepository (REQ-18, C-11)', () => {
  it('resolves by id, checks compatibility from the tree (a 2 MB lockfile is fine), protects the target and returns its capabilities', async () => {
    const { fetch, calls } = linkable();
    const info = await provider(fetch).linkRepository({ githubRepositoryId: '42', targetBranch: 'aico/todo-app' });
    expect(info).toEqual({
      name: 'app',
      defaultBranch: 'main',
      targetBranch: 'aico/todo-app',
      externalUrl: 'https://github.com/octo/app',
      mainSha: HEAD,
      created: false,
      githubRepositoryId: '42',
      githubOwner: 'octo',
      capabilities: { lint: true, smoke: false },
      scripts: { build: 'tsc', test: 'vitest run', lint: 'eslint .' },
    });
    // The lockfile is never downloaded; protection goes on the target only.
    expect(calls.some((c) => c.url.includes('package-lock.json'))).toBe(false);
    expect(calls.filter((c) => c.method === 'PUT').map((c) => new URL(c.url).pathname)).toEqual(['/repos/octo/app/branches/aico%2Ftodo-app/protection']);
  });

  it.each([
    [{ files: [{ path: 'package.json' }, { path: 'pnpm-lock.yaml' }] }, 'not_npm'],
    [{ files: [{ path: 'package.json' }, { path: 'yarn.lock' }] }, 'not_npm'],
    [{ files: [{ path: 'package.json' }] }, 'no_lockfile'],
    [{ files: [{ path: 'package-lock.json' }] }, 'no_package_json'],
    [{ files: [{ path: 'package.json', size: 2 * 1024 * 1024 }, { path: 'package-lock.json' }] }, 'package_json_invalid'],
    [{ scripts: { test: 'vitest' } }, 'missing_script_build'],
    [{ scripts: { build: 'tsc' } }, 'missing_script_test'],
  ] as const)('refuses an incompatible repository (%j → %s) without protecting anything', async (options, reason) => {
    const { fetch, calls } = linkable(options as Parameters<typeof linkable>[0]);
    const error = await failure(provider(fetch).linkRepository({ githubRepositoryId: '42', targetBranch: 'aico/todo-app' }));
    expect(error).toMatchObject({ failure: 'provider_refused', reason: 'link_incompatible', retryable: false });
    expect(error.incompatibleReason).toBe(reason);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('a missing target branch is target_branch_missing; a repository moved to another owner is not found', async () => {
    expect(await failure(provider(linkable({ branchMissing: true }).fetch).linkRepository({ githubRepositoryId: '42', targetBranch: 'aico/todo-app' }))).toMatchObject({
      failure: 'target_branch_missing',
      retryable: false,
    });
    expect(await failure(provider(linkable({ owner: 'someone-else' }).fetch).linkRepository({ githubRepositoryId: '42', targetBranch: 'aico/todo-app' }))).toMatchObject({
      failure: 'provider_not_found',
    });
  });

  it('follows a rename: the new name and URL come back (Review Focus 2)', async () => {
    const info = await provider(linkable({ name: 'app-renamed' }).fetch).linkRepository({ githubRepositoryId: '42', targetBranch: 'aico/todo-app' });
    expect(info).toMatchObject({ name: 'app-renamed', externalUrl: 'https://github.com/octo/app-renamed' });
  });

  it('finds a created repository again by its id after a rename and records its id and owner (REQ-35)', async () => {
    const { fetch, calls } = mockFetch((call) => {
      const u = new URL(call.url);
      if (u.pathname === '/repositories/77') return { status: 200, body: { id: 77, name: 'renamed', owner: { login: 'octo' }, default_branch: 'main', html_url: 'https://github.com/octo/renamed' } };
      if (u.pathname === '/repos/octo/renamed') return { status: 200, body: { id: 77, html_url: 'https://github.com/octo/renamed', owner: { login: 'octo' } } };
      if (u.pathname === '/repos/octo/renamed/branches/main') return { status: 200, body: { commit: { sha: HEAD } } };
      if (u.pathname.endsWith('/contents/.aico-template')) return { status: 200 };
      if (u.pathname.endsWith('/protection')) return { status: 200 };
      return undefined;
    });
    const info = await provider(fetch).ensureRepository({ projectId: '01920000-0000-7000-8000-000000000001', projectName: 'Todo', githubRepositoryId: '77' });
    expect(info).toMatchObject({ name: 'renamed', externalUrl: 'https://github.com/octo/renamed', githubRepositoryId: '77', githubOwner: 'octo', targetBranch: 'main', created: false });
    expect(calls.some((c) => c.url.includes('aico-todo-01920000'))).toBe(false);
  });
});

describe('failure reasons and the connection callbacks (C-16, REQ-26)', () => {
  it('a 401 is token_rejected (reported once), a 403 naming a permission is permission_missing; neither is retried', async () => {
    const onTokenRejected = vi.fn();
    const rejected = provider(mockFetch(() => ({ status: 401 })).fetch, { onTokenRejected });
    expect(await failure(rejected.closePullRequest({ name: 'app', number: 1 }))).toMatchObject({ failure: 'provider_refused', reason: 'token_rejected', retryable: false });
    await failure(rejected.closePullRequest({ name: 'app', number: 1 }));
    expect(onTokenRejected).toHaveBeenCalledTimes(1);
    // CR-4: a run's 403 fails the run (github_permission_missing) but never invalidates the connection; only a 401 does.
    const missing = provider(mockFetch(() => ({ status: 403, headers: { 'x-accepted-github-permissions': 'pull_requests=write' } })).fetch, { onTokenRejected });
    const error = await failure(missing.openPullRequest({ name: 'app', branch: 'task/api-1', title: 't', body: 'b', baseBranch: 'aico/x' }));
    expect(error).toMatchObject({ failure: 'provider_refused', reason: 'permission_missing', retryable: false });
    expect(error.permission).toBe('pull_requests');
    expect(onTokenRejected).toHaveBeenCalledTimes(1);
    // A secondary rate limit is still a rate limit, never a missing permission.
    expect(await failure(provider(mockFetch(() => ({ status: 403, headers: { 'retry-after': '5' } })).fetch).closePullRequest({ name: 'app', number: 1 }))).toMatchObject({
      failure: 'provider_unavailable',
      retryable: true,
      reason: null,
    });
  });

  it('opens pull requests against the target branch', async () => {
    const { fetch, calls } = mockFetch(() => ({ status: 201, body: { number: 3 } }));
    await provider(fetch).openPullRequest({ name: 'app', branch: 'task/api-1', title: 'API', body: 'B', baseBranch: 'aico/todo-app' });
    expect(calls[0]?.body).toMatchObject({ head: 'task/api-1', base: 'aico/todo-app' });
  });

  it('refuses git transport when it is off (a REST-only fake GitHub under test, C-33)', () => {
    const offline = provider(mockFetch(() => ({ status: 200 })).fetch, { gitTransport: false });
    expect(() => offline.remoteUrl('app')).toThrow(GitProviderError);
    expect(() => offline.gitAuthEnv()).toThrow(/Git transport is disabled/);
    expect(JSON.stringify(offline)).not.toContain(TOKEN);
  });
});
