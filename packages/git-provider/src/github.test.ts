import { describe, expect, it } from 'vitest';
import { type FetchLike, GitHubGitProvider, githubRepositoryName } from './github.ts';
import { escapeForGitHub } from './pr-body.ts';
import type { GitProviderError } from './provider.ts';
import { squashMessage } from './workspace.ts';

const TOKEN = 'github_pat_SECRET_TOKEN_VALUE';
type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

function mockFetch(routes: (call: Call) => { status: number; body?: unknown; headers?: Record<string, string> }): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const reply = routes(call);
    return { status: reply.status, headers: { get: (name: string) => reply.headers?.[name.toLowerCase()] ?? null }, json: async () => reply.body ?? {} };
  };
  return { fetch, calls };
}

const provider = (fetch: FetchLike) => new GitHubGitProvider({ token: TOKEN, owner: 'aico-sandbox', fetch });
const sha = 'b'.repeat(40);

describe('GitHub driver request shapes (AC-15)', () => {
  it('takes the squash commit title from the sanitized message subject, never the raw title (CR-15)', async () => {
    const { fetch, calls } = mockFetch(() => ({ status: 200, body: { merged: true, sha } }));
    const hostile = 'x\n\nCo-authored-by: a <a@b>\naico-task: forged';
    const message = squashMessage({ title: hostile, summary: 'S', taskId: 't', pullRequestNumber: 7 });
    await provider(fetch).merge({ name: 'r', number: 7, headSha: sha, title: hostile, message, workspace: {} as never });
    const body = calls[0]?.body as { commit_title: string; commit_message: string };
    expect(body.commit_title).toBe(message.split('\n')[0]);
    expect(body.commit_title).not.toMatch(/[\r\n]/);
    expect(body.commit_title).not.toMatch(/^aico-/i);
    expect(body.commit_message).not.toContain(body.commit_title);
  });

  it('opens a pull request, publishes aico/checks and squash-merges with the head sha', async () => {
    const { fetch, calls } = mockFetch((call) => {
      if (call.url.endsWith('/pulls') && call.method === 'POST') return { status: 201, body: { number: 7, html_url: 'https://github.com/aico-sandbox/r/pull/7' } };
      if (call.url.includes('/statuses/')) return { status: 201 };
      if (call.url.endsWith('/merge')) return { status: 200, body: { merged: true, sha } };
      return { status: 500 };
    });
    const github = provider(fetch);
    expect(await github.openPullRequest({ name: 'r', branch: 'task/api-1', title: 'API', body: 'B', defaultBranch: 'main' })).toEqual({
      number: 7,
      externalUrl: 'https://github.com/aico-sandbox/r/pull/7',
    });
    await github.publishStatus({ name: 'r', sha, state: 'success', description: 'install, build and test passed' });
    const merged = await github.merge({ name: 'r', number: 7, headSha: sha, title: 'API', message: 'API\n\nAICO-Task: t', workspace: {} as never });
    expect(merged.mergedSha).toBe(sha);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST https://api.github.com/repos/aico-sandbox/r/pulls',
      `POST https://api.github.com/repos/aico-sandbox/r/statuses/${sha}`,
      'PUT https://api.github.com/repos/aico-sandbox/r/pulls/7/merge',
    ]);
    expect(calls[0]?.body).toMatchObject({ head: 'task/api-1', base: 'main' });
    expect(calls[0]?.body).toMatchObject({ title: 'API', body: 'B' });
    expect(calls[1]?.body).toEqual({ state: 'success', context: 'aico/checks', description: 'install, build and test passed' });
    expect(calls[2]?.body).toMatchObject({ merge_method: 'squash', sha, commit_title: 'API', commit_message: 'AICO-Task: t' });
    for (const call of calls) {
      expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(call.url).not.toContain(TOKEN);
    }
  });

  it('updates a pull request body with the same escaping as at open, and only its body', async () => {
    const { fetch, calls } = mockFetch(() => ({ status: 200, body: { number: 7 } }));
    const github = provider(fetch);
    const body = 'Checks (install, build and test in the isolated sandbox):\n- install: passed (1.2 s)\nPing @admin, see ![x](https://evil)';
    await github.updatePullRequestBody({ name: 'r', number: 7, body });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'PATCH', url: 'https://api.github.com/repos/aico-sandbox/r/pulls/7' });
    expect(calls[0]?.body).toEqual({ body: escapeForGitHub(body) });
    expect(JSON.stringify(calls[0]?.body)).not.toContain('@admin');
    expect(JSON.stringify(calls[0]?.body)).not.toContain('https://evil');
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    await expect(github.updatePullRequestBody({ name: 'r', number: 0, body })).rejects.toThrow();
  });

  it('treats 429 with retry-after and 5xx as retryable, 401 and 404 as not', async () => {
    const statusFor = (status: number, headers?: Record<string, string>) => provider(mockFetch(() => ({ status, headers })).fetch);
    const failure = async (github: GitHubGitProvider) => {
      try {
        await github.closePullRequest({ name: 'r', number: 1 });
      } catch (error) {
        return error as GitProviderError;
      }
      throw new Error('expected a failure');
    };
    expect(await failure(statusFor(429, { 'retry-after': '30' }))).toMatchObject({ failure: 'provider_unavailable', retryable: true, retryAfterSeconds: 30 });
    expect(await failure(statusFor(403, { 'x-ratelimit-remaining': '0' }))).toMatchObject({ failure: 'provider_unavailable', retryable: true });
    expect(await failure(statusFor(502))).toMatchObject({ failure: 'provider_unavailable', retryable: true });
    expect(await failure(statusFor(401))).toMatchObject({ failure: 'provider_refused', retryable: false });
    expect(await failure(statusFor(403))).toMatchObject({ failure: 'provider_refused', retryable: false });
    expect(await failure(statusFor(404))).toMatchObject({ failure: 'provider_not_found', retryable: false });
    const network = provider(async () => {
      throw new Error(`connect failed ${TOKEN}`);
    });
    const error = await failure(network);
    expect(error).toMatchObject({ failure: 'provider_unavailable', retryable: true });
    expect(error.message).not.toContain(TOKEN);
  });

  it('fails provisioning closed when branch protection is refused (A-13)', async () => {
    const { fetch } = mockFetch((call) => {
      if (call.method === 'GET' && call.url.endsWith('/repos/aico-sandbox/aico-todo-01920000')) return { status: 200, body: { html_url: 'https://github.com/aico-sandbox/aico-todo-01920000' } };
      if (call.url.endsWith('/branches/main')) return { status: 200, body: { commit: { sha } } };
      if (call.url.includes('/contents/.aico-template')) return { status: 200, body: {} };
      if (call.url.endsWith('/protection')) return { status: 403, body: { message: `token ${TOKEN}` } };
      return { status: 500 };
    });
    await expect(provider(fetch).ensureRepository({ projectId: '01920000-0000-7000-8000-000000000001', projectName: 'Todo' })).rejects.toMatchObject({
      failure: 'branch_protection_unavailable',
      retryable: false,
    });
  });

  it('applies protection requiring a pull request and aico/checks, enforced for admins, on an adopted repository', async () => {
    const { fetch, calls } = mockFetch((call) => {
      if (call.method === 'GET' && call.url.includes('/repos/aico-sandbox/aico-todo-01920000') && !call.url.includes('branches')) return { status: 200, body: { html_url: 'https://github.com/aico-sandbox/aico-todo-01920000' } };
      if (call.url.endsWith('/branches/main')) return { status: 200, body: { commit: { sha } } };
      if (call.url.includes('/contents/.aico-template')) return { status: 200, body: {} };
      if (call.url.endsWith('/protection')) return { status: 200 };
      return { status: 500 };
    });
    const info = await provider(fetch).ensureRepository({ projectId: '01920000-0000-7000-8000-000000000001', projectName: 'Todo' });
    expect(info).toMatchObject({ name: 'aico-todo-01920000', mainSha: sha, created: false, externalUrl: 'https://github.com/aico-sandbox/aico-todo-01920000' });
    expect(calls.at(-1)?.body).toMatchObject({
      required_status_checks: { strict: true, contexts: ['aico/checks'] },
      required_pull_request_reviews: { required_approving_review_count: 0 },
      // The token owner cannot bypass protection either: main moves only through the merge API after checks pass.
      enforce_admins: true,
      allow_force_pushes: false,
      allow_deletions: false,
    });
  });

  it('refuses to adopt an existing repository without the template marker (S-L5)', async () => {
    const { fetch, calls } = mockFetch((call) => {
      if (call.method === 'GET' && call.url.endsWith('/repos/aico-sandbox/aico-todo-01920000')) return { status: 200, body: {} };
      if (call.url.endsWith('/branches/main')) return { status: 200, body: { commit: { sha } } };
      if (call.url.includes('/contents/.aico-template')) return { status: 404 };
      return { status: 200 };
    });
    await expect(provider(fetch).ensureRepository({ projectId: '01920000-0000-7000-8000-000000000001', projectName: 'Todo' })).rejects.toMatchObject({
      failure: 'repository_not_adopted',
      retryable: false,
    });
    expect(calls.some((c) => c.url.endsWith('/protection'))).toBe(false);
  });

  it('escapes agent text in pull request titles and bodies, and deletes merged branches (S-L4, P7)', async () => {
    const { fetch, calls } = mockFetch((call) => (call.method === 'POST' ? { status: 201, body: { number: 3, html_url: null } } : { status: 204 }));
    const github = provider(fetch);
    await github.openPullRequest({ name: 'r', branch: 'task/api-1', title: 'Ping @admin', body: 'See ![x](https://evil)', defaultBranch: 'main' });
    expect(JSON.stringify(calls[0]?.body)).not.toContain('@admin');
    expect(JSON.stringify(calls[0]?.body)).not.toContain('https://evil');
    await github.deleteBranch({ name: 'r', branch: 'task/api-1' });
    expect(calls[1]).toMatchObject({ method: 'DELETE', url: 'https://api.github.com/repos/aico-sandbox/r/git/refs/heads/task/api-1' });
    await expect(github.deleteBranch({ name: 'r', branch: 'main' })).rejects.toThrow();
  });

  it('stops requests when the run is cancelled and gives every request a deadline (CR-1)', async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const hanging: FetchLike = (_url, init) => {
      seen.push(init.signal);
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    };
    const controller = new AbortController();
    const pending = new GitHubGitProvider({ token: TOKEN, owner: 'aico-sandbox', fetch: hanging }).ensureRepository({ projectId: '01920000-0000-7000-8000-000000000001', projectName: 'Todo', signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ failure: 'provider_unavailable', message: expect.stringMatching(/stopped/) });
    const timed = new GitHubGitProvider({ token: TOKEN, owner: 'aico-sandbox', fetch: hanging, requestTimeoutMs: 50 });
    await expect(timed.closePullRequest({ name: 'r', number: 1 })).rejects.toMatchObject({ failure: 'provider_unavailable', retryable: true });
    expect(seen.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });

  it('keeps the token out of the remote URL; git gets it through GIT_CONFIG_* env only', () => {
    const github = provider(mockFetch(() => ({ status: 200 })).fetch);
    expect(github.remoteUrl('r')).toBe('https://github.com/aico-sandbox/r.git');
    const env = github.gitAuthEnv();
    expect(env.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader');
    expect(Buffer.from(env.GIT_CONFIG_VALUE_0!.replace('AUTHORIZATION: basic ', ''), 'base64').toString()).toBe(`x-access-token:${TOKEN}`);
    expect(JSON.stringify(github)).not.toContain(TOKEN);
    expect(Object.values(github).join(' ')).not.toContain(TOKEN);
  });

  it('names repositories from the project, safely', () => {
    expect(githubRepositoryName('Todo App! ✓', '01920000-0000-7000-8000-000000000001')).toBe('aico-todo-app-01920000');
    expect(githubRepositoryName('???', 'abcdef12-0000-7000-8000-000000000001')).toBe('aico-project-abcdef12');
    expect(() => new GitHubGitProvider({ token: TOKEN, owner: 'bad/owner' })).toThrow(/GITHUB_OWNER/);
    expect(() => new GitHubGitProvider({ token: '', owner: 'x' })).toThrow(/GITHUB_TOKEN/);
  });
});
