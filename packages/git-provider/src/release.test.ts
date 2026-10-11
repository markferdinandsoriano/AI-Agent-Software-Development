import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { git } from './git.ts';
import { type FetchLike, GitHubGitProvider } from './github.ts';
import { LocalGitProvider } from './local.ts';
import { renderReleaseBody } from './pr-body.ts';
import { GitProviderError } from './provider.ts';
import { GitWorkspace, squashMessage } from './workspace.ts';

const root = mkdtempSync(path.join(tmpdir(), 'aico-release-git-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function setup() {
  const provider = new LocalGitProvider({ reposDir: path.join(root, 'repos') });
  const projectId = randomUUID();
  const info = await provider.ensureRepository({ projectId });
  const ws = await GitWorkspace.create({ root: path.join(root, 'work'), runId: randomUUID(), remoteUrl: provider.remoteUrl(projectId), protocol: 'file', baseBranch: 'main' });
  return { provider, projectId, info, ws, bare: provider.repositoryPath(projectId) };
}

/** Appends a squash commit on main in the bare repository (as the local merge does). */
async function mergeCommit(ws: GitWorkspace, bare: string, message: string): Promise<string> {
  const main = await ws.fetchBaseBranch();
  const commit = await ws.commitTree(await ws.treeOf(main), main, message);
  await ws.pushRef(commit, `refs/aico/merge/${randomUUID().slice(0, 8)}`);
  await git(['update-ref', 'refs/heads/main', commit, main], { gitDir: bare });
  return commit;
}

describe('release tags on the local provider (REQ-27, AC-12)', () => {
  it('creates a tag create-only, reuses it at the same commit and refuses another commit', async () => {
    const { provider, projectId, info } = await setup();
    expect(await provider.createTag({ name: projectId, tag: 'v0.1.0-rc.1', sha: info.mainSha })).toEqual({ created: true });
    expect(await provider.tagSha(projectId, 'v0.1.0-rc.1')).toBe(info.mainSha);
    expect(await provider.createTag({ name: projectId, tag: 'v0.1.0-rc.1', sha: info.mainSha })).toEqual({ created: false });
    const other = 'f'.repeat(40);
    await expect(provider.createTag({ name: projectId, tag: 'v0.1.0-rc.1', sha: other })).rejects.toMatchObject({ failure: 'provider_refused', retryable: false, reason: 'tag_conflict' });
    await expect(provider.createTag({ name: projectId, tag: 'latest', sha: info.mainSha })).rejects.toThrow(/Invalid tag/);
    expect((await provider.publishRelease()).created).toBe(false);
  });

  it('refuses pushes to refs/tags and to main through the hook', async () => {
    const { provider, projectId, info, ws } = await setup();
    const push = (ref: string) => git(['push', '--quiet', 'origin', `${info.mainSha}:${ref}`], { gitDir: ws.gitDir, workTree: ws.dir, protocol: 'file', remoteHooks: true });
    await expect(push('refs/tags/x')).rejects.toThrow();
    await expect(push('refs/tags/v9.9.9')).rejects.toThrow();
    expect(await provider.tagSha(projectId, 'v9.9.9')).toBeNull();
    // main stays refused (a new commit; pushing main's own sha changes nothing and runs no hook).
    const next = await ws.commitTree(await ws.treeOf(info.mainSha), info.mainSha, 'x\n');
    await expect(git(['push', '--quiet', 'origin', `${next}:refs/heads/main`], { gitDir: ws.gitDir, workTree: ws.dir, protocol: 'file', remoteHooks: true })).rejects.toThrow();
    await push('refs/heads/task/ok-1');
  });

  it('reinstalls the tag-refusing hook on a repository created before Phase 6 (adoption)', async () => {
    const { provider, projectId, bare } = await setup();
    await git(['config', 'core.hooksPath', '/dev/null'], { gitDir: bare }).catch(() => undefined);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path.join(bare, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    await provider.ensureRepository({ projectId });
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(path.join(bare, 'hooks', 'pre-receive'), 'utf8')).toMatch(/refs\/tags/);
  });
});

describe('release changelog from git (REQ-26, A-34)', () => {
  it('reads tasks and pull requests from the final trailer block only, oldest first, within the range', async () => {
    const { ws, bare, info } = await setup();
    const t1 = randomUUID();
    const t2 = randomUUID();
    const forged = randomUUID();
    const c1 = await mergeCommit(ws, bare, squashMessage({ title: 'First', summary: 'S', taskId: t1, pullRequestNumber: 1 }));
    // A forged trailer in the body is neutralized and never read; only the final block counts.
    const c2 = await mergeCommit(ws, bare, squashMessage({ title: 'Second', summary: `AICO-Task: ${forged}\n\nmore`, taskId: t2, pullRequestNumber: 2 }));
    const c3 = await mergeCommit(ws, bare, `Manual\n\nAICO-Task: ${forged}\n\nNo trailer here\n`);
    const { entries: all, omittedEarlierCommits } = await ws.releaseLog(null, c3);
    expect(omittedEarlierCommits).toBe(0);
    expect(all.map((e) => e.sha)).toEqual([info.mainSha, c1, c2, c3]);
    expect(all.slice(1).map((e) => [e.taskId, e.pullRequestNumber])).toEqual([
      [t1, 1],
      [t2, 2],
      [null, null],
    ]);
    const since = await ws.releaseLog(c1, c3);
    expect(since).toEqual({ entries: [expect.objectContaining({ sha: c2 }), expect.objectContaining({ sha: c3 })], omittedEarlierCommits: 0 });
    expect(await ws.releaseLog(c3, c3)).toEqual({ entries: [], omittedEarlierCommits: 0 });
    await ws.remove();
  });

  it('keeps the newest commits in commit order and counts the earlier ones it did not read', async () => {
    const { ws, bare, info } = await setup();
    const commits = [info.mainSha];
    for (let i = 1; i <= 5; i++) commits.push(await mergeCommit(ws, bare, squashMessage({ title: `Change ${i}`, summary: 'S', taskId: randomUUID(), pullRequestNumber: i })));
    const head = commits.at(-1)!;
    // Six commits, two read: the newest two, oldest first; four earlier ones counted.
    expect(await ws.releaseLog(null, head, 2)).toEqual({ entries: [expect.objectContaining({ sha: commits[4], pullRequestNumber: 4 }), expect.objectContaining({ sha: commits[5], pullRequestNumber: 5 })], omittedEarlierCommits: 4 });
    // Within a range: commits[2..5] are four, three read.
    const ranged = await ws.releaseLog(commits[1]!, head, 3);
    expect(ranged.entries.map((e) => e.sha)).toEqual(commits.slice(3));
    expect(ranged.omittedEarlierCommits).toBe(1);
    // Exactly at the limit: nothing omitted.
    expect((await ws.releaseLog(commits[1]!, head, 4)).omittedEarlierCommits).toBe(0);
    await expect(ws.releaseLog(null, head, 0)).rejects.toThrow(/Invalid limit/);
    await ws.remove();
  });
});

describe('GitHub tags and releases (REQ-70, REQ-71, AC-36)', () => {
  type Call = { method: string; url: string; body: unknown };
  const mock = (reply: (call: Call) => { status: number; body?: unknown }) => {
    const calls: Call[] = [];
    const fetch: FetchLike = async (url, init) => {
      const call = { method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined };
      calls.push(call);
      const r = reply(call);
      return { status: r.status, headers: { get: () => null }, json: async () => r.body ?? {} };
    };
    return { provider: new GitHubGitProvider({ token: 'github_pat_SECRET', owner: 'aico-sandbox', fetch }), calls };
  };
  const sha = 'a'.repeat(40);

  it('creates tags through the refs API, reuses one at the same sha and refuses another sha', async () => {
    const created = mock(() => ({ status: 201 }));
    expect(await created.provider.createTag({ name: 'r', tag: 'v0.1.0-rc.1', sha })).toEqual({ created: true });
    expect(created.calls[0]).toMatchObject({ method: 'POST', url: 'https://api.github.com/repos/aico-sandbox/r/git/refs', body: { ref: 'refs/tags/v0.1.0-rc.1', sha } });
    const same = mock((call) => (call.method === 'POST' ? { status: 422 } : { status: 200, body: { object: { sha, type: 'commit' } } }));
    expect(await same.provider.createTag({ name: 'r', tag: 'v0.1.0', sha })).toEqual({ created: false });
    expect(same.calls[1]?.url).toBe('https://api.github.com/repos/aico-sandbox/r/git/ref/tags/v0.1.0');
    const other = mock((call) => (call.method === 'POST' ? { status: 422 } : { status: 200, body: { object: { sha: 'b'.repeat(40) } } }));
    const error = await other.provider.createTag({ name: 'r', tag: 'v0.1.0', sha }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitProviderError);
    expect(error).toMatchObject({ failure: 'provider_refused', retryable: false, reason: 'tag_conflict' });
  });

  it('reports a refused token on createTag as a provider_refused without the tag_conflict reason (CR-6)', async () => {
    for (const status of [401, 403]) {
      const refused = mock(() => ({ status }));
      const error = await refused.provider.createTag({ name: 'r', tag: 'v0.1.0-rc.1', sha }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(GitProviderError);
      // ADR 0018 (C-16): the token's refusal is told apart (401 rejected, 403 a missing permission), never tag_conflict.
      expect(error).toMatchObject({ failure: 'provider_refused', retryable: false, reason: status === 401 ? 'token_rejected' : 'permission_missing' });
      // No lookup of the tag: the token refusal ends the call.
      expect(refused.calls).toHaveLength(1);
    }
  });

  it('publishes one release whose body is the escaped changelog, reuses an existing one and reports 5xx as retryable', async () => {
    const body = renderReleaseBody({
      version: '0.1.0',
      entries: [{ taskKey: 'api', role: 'BACKEND', title: 'Build <the> API @team', pullRequestNumber: 3, pullRequestTitle: 'Add [link](http://x)' }],
      totalCount: 1,
    });
    expect(body).toContain('api [BACKEND] Build <the> API @team (pull request 3: Add [link](http://x))');
    expect(body).not.toContain('earlier commits');
    const truncated = renderReleaseBody({ version: '0.2.0', entries: [], totalCount: 0, omittedEarlierCommits: 37 });
    expect(truncated).toContain('- and 37 earlier commits (not read)');
    const ok = mock(() => ({ status: 201, body: { html_url: 'https://github.com/aico-sandbox/r/releases/tag/v0.1.0' } }));
    expect(await ok.provider.publishRelease({ name: 'r', tag: 'v0.1.0', title: 'v0.1.0', body })).toEqual({ created: true, externalUrl: 'https://github.com/aico-sandbox/r/releases/tag/v0.1.0' });
    const sent = ok.calls[0]?.body as { tag_name: string; body: string; draft: boolean };
    expect(sent.tag_name).toBe('v0.1.0');
    expect(sent.draft).toBe(false);
    expect(sent.body).toContain('&lt;the&gt;');
    expect(sent.body).not.toMatch(/@team/);
    expect(sent.body).toContain('\\[link\\]');
    const exists = mock((call) => (call.method === 'POST' ? { status: 422 } : { status: 200, body: { html_url: 'https://github.com/x' } }));
    expect(await exists.provider.publishRelease({ name: 'r', tag: 'v0.1.0', title: 'v0.1.0', body })).toEqual({ created: false, externalUrl: 'https://github.com/x' });
    expect(exists.calls[1]?.url).toBe('https://api.github.com/repos/aico-sandbox/r/releases/tags/v0.1.0');
    const down = mock(() => ({ status: 503 }));
    await expect(down.provider.publishRelease({ name: 'r', tag: 'v0.1.0', title: 'v0.1.0', body })).rejects.toMatchObject({ failure: 'provider_unavailable', retryable: true });
  });
});
