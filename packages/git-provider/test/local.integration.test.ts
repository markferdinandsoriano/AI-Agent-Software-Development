import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkGuardrails } from '../src/guardrails.ts';
import { LocalGitProvider } from '../src/local.ts';
import { GitProviderError } from '../src/provider.ts';
import { templateFiles } from '../src/template.ts';
import { branchNameFor, GitWorkspace, squashMessage } from '../src/workspace.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'aico-git-it-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const reposDir = path.join(scratch, 'repos');
const workRoot = path.join(scratch, 'work');
const provider = new LocalGitProvider({ reposDir });

async function open(projectId: string, runId = randomUUID()) {
  const workspace = await GitWorkspace.create({ root: workRoot, runId, remoteUrl: provider.remoteUrl(projectId), protocol: 'file', defaultBranch: 'main' });
  const base = await workspace.fetchDefaultBranch();
  return { workspace, base };
}

/** A plain git command as an attacker or a careless operator would run it (no hardening). */
function plainGit(args: string[], cwd: string) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: scratch } });
}

describe('local git provider end to end (AC-10)', () => {
  it('provisions from the template idempotently, with the pre-receive hook', async () => {
    const projectId = randomUUID();
    const first = await provider.ensureRepository({ projectId });
    expect(first).toMatchObject({ name: projectId, defaultBranch: 'main', externalUrl: null, created: true });
    const again = await provider.ensureRepository({ projectId });
    expect(again).toMatchObject({ mainSha: first.mainSha, created: false });
    const tree = execFileSync('git', ['--git-dir', provider.repositoryPath(projectId), 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).trim().split('\n').sort();
    expect(tree).toEqual(templateFiles());
    expect(tree).toEqual(expect.arrayContaining(['package-lock.json', '.github/workflows/ci.yml', 'api/src/app.ts', 'web/src/App.tsx']));
  });

  it('clones, branches, commits, pushes, rebases and squash-merges with compare-and-swap; the trailer marks the task', async () => {
    const projectId = randomUUID();
    const repo = await provider.ensureRepository({ projectId });
    const { workspace, base } = await open(projectId);
    expect(base).toBe(repo.mainSha);
    // The git dir is not inside the workspace, and the workspace has no .git.
    expect(workspace.gitDir.startsWith(workspace.dir + path.sep)).toBe(false);
    expect(existsSync(path.join(workspace.dir, '.git'))).toBe(false);
    const branch = branchNameFor('api', 1);
    await workspace.checkoutBranch(branch, base);
    expect(readFileSync(path.join(workspace.dir, 'api/src/app.ts'), 'utf8')).toContain('buildApp');
    writeFileSync(path.join(workspace.dir, 'api/src/briefs.ts'), 'export const briefs: string[] = [];\n');
    writeFileSync(path.join(workspace.dir, 'api/src/briefs.test.ts'), "import { it } from 'vitest';\nit('x', () => {});\n");
    const changes = await workspace.collectChanges(base);
    expect(changes.map((c) => [c.path, c.change, c.additions]).sort()).toEqual([
      ['api/src/briefs.test.ts', 'added', 2],
      ['api/src/briefs.ts', 'added', 1],
    ]);
    expect(checkGuardrails(changes, { testsAdded: ['api/src/briefs.test.ts'] })).toEqual([]);
    const head = await workspace.commit('Build the briefs API\n');
    await workspace.pushBranch(branch, head);

    // Meanwhile another change lands on main (a sibling's merge).
    const sibling = await open(projectId);
    await sibling.workspace.checkoutBranch(branchNameFor('web', 1), sibling.base);
    writeFileSync(path.join(sibling.workspace.dir, 'web/src/Briefs.tsx'), 'export const Briefs = () => null;\n');
    await sibling.workspace.collectChanges(sibling.base);
    const siblingHead = await sibling.workspace.commit('web\n');
    const siblingTree = await sibling.workspace.treeOf(siblingHead);
    const siblingSquash = await sibling.workspace.commitTree(siblingTree, sibling.base, squashMessage({ title: 'Web', summary: 's', taskId: 'task-web', pullRequestNumber: 1 }));
    await provider.merge({ name: projectId, number: 1, squashSha: siblingSquash, expectedMainSha: sibling.base, workspace: sibling.workspace });
    expect(await provider.mainSha(projectId)).toBe(siblingSquash);
    await sibling.workspace.remove();

    // Rebase in memory on the new main, squash, and swap main only from the main we saw.
    const newMain = await workspace.fetchDefaultBranch();
    expect(newMain).toBe(siblingSquash);
    expect(await workspace.mergeBase(head, newMain)).toBe(base);
    const merged = await workspace.mergeTree(newMain, head);
    if (merged.conflict) throw new Error('unexpected conflict');
    const squash = await workspace.commitTree(merged.tree, newMain, squashMessage({ title: 'API', summary: 'Briefs.', taskId: 'task-api', pullRequestNumber: 2 }));
    // A stale expectation changes nothing.
    await expect(provider.merge({ name: projectId, number: 2, squashSha: squash, expectedMainSha: base, workspace })).rejects.toBeInstanceOf(GitProviderError);
    expect(await provider.mainSha(projectId)).toBe(siblingSquash);
    expect(await provider.merge({ name: projectId, number: 2, squashSha: squash, expectedMainSha: newMain, workspace })).toEqual({ mergedSha: squash });
    expect(await provider.mainSha(projectId)).toBe(squash);
    // The staging ref is gone; main holds both changes; the trailer finds the task on main.
    expect(execFileSync('git', ['--git-dir', provider.repositoryPath(projectId), 'for-each-ref', 'refs/aico'], { encoding: 'utf8' })).toBe('');
    await workspace.fetchDefaultBranch();
    expect(await workspace.findTaskCommit(workspace.remoteMainRef, 'task-api')).toBe(squash);
    expect(await workspace.findTaskCommit(workspace.remoteMainRef, 'task-web')).toBe(siblingSquash);
    expect(await workspace.findTaskCommit(workspace.remoteMainRef, 'task-other')).toBeNull();
    await workspace.remove();
    expect(existsSync(workspace.dir) || existsSync(workspace.gitDir)).toBe(false);
  });

  it('reports a conflict when two changes touch the same lines', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const edit = async (content: string, task: string, expected?: string) => {
      const { workspace, base } = await open(projectId);
      await workspace.checkoutBranch(branchNameFor(task, 1), base);
      writeFileSync(path.join(workspace.dir, 'api/src/app.ts'), content);
      await workspace.collectChanges(base);
      return { workspace, base, head: await workspace.commit(`${task}\n`), expected };
    };
    const one = await edit('export const one = 1;\n', 'one');
    const two = await edit('export const two = 2;\n', 'two');
    const squash = await one.workspace.commitTree(await one.workspace.treeOf(one.head), one.base, 'one\n');
    await provider.merge({ name: projectId, number: 1, squashSha: squash, expectedMainSha: one.base, workspace: one.workspace });
    const newMain = await two.workspace.fetchDefaultBranch();
    expect(await two.workspace.mergeTree(newMain, two.head)).toEqual({ conflict: true });
    await one.workspace.remove();
    await two.workspace.remove();
  });

  it('refuses a direct push to main with plain git (pre-receive hook)', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const clone = path.join(scratch, `clone-${randomUUID()}`);
    expect(plainGit(['clone', '--quiet', provider.repositoryPath(projectId), clone], scratch).status).toBe(0);
    writeFileSync(path.join(clone, 'evil.txt'), 'x');
    plainGit(['add', '.'], clone);
    plainGit(['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 'evil'], clone);
    const push = plainGit(['push', 'origin', 'HEAD:main'], clone);
    expect(push.status).not.toBe(0);
    expect(push.stderr).toMatch(/Direct pushes to main are refused/);
    // A branch push is allowed (that is how pull requests start).
    expect(plainGit(['push', '--quiet', 'origin', 'HEAD:refs/heads/task/evil-1'], clone).status).toBe(0);
    // The orchestrator's own pushes go through the hook too: a branch is fine, main is refused.
    const { workspace, base } = await open(projectId);
    await workspace.checkoutBranch('task/x-1', base);
    writeFileSync(path.join(workspace.dir, 'x.txt'), 'x');
    await workspace.collectChanges(base);
    const head = await workspace.commit('x\n');
    await expect(workspace.pushBranch('task/x-1', head)).resolves.toBeUndefined();
    await expect(
      (workspace as unknown as { run(a: string[], o: object): Promise<unknown> }).run(['push', 'origin', `${head}:refs/heads/main`], { remoteHooks: true }),
    ).rejects.toThrow(/push failed/);
    expect(await provider.mainSha(projectId)).toBe(base);
    await workspace.remove();
  });

  it('never runs a hook or reads git metadata placed in the workspace; .git and symlinks are rejected', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const { workspace, base } = await open(projectId);
    await workspace.checkoutBranch('task/hook-1', base);
    const marker = path.join(scratch, `hook-ran-${randomUUID()}`);
    mkdirSync(path.join(workspace.dir, '.git', 'hooks'), { recursive: true });
    for (const hook of ['pre-commit', 'post-commit', 'commit-msg', 'pre-push', 'post-checkout']) {
      const file = path.join(workspace.dir, '.git', 'hooks', hook);
      writeFileSync(file, `#!/bin/sh\ntouch ${marker}\n`);
      chmodSync(file, 0o755);
    }
    writeFileSync(path.join(workspace.dir, '.git', 'config'), `[core]\n\tfsmonitor = touch ${marker}\n\thooksPath = .git/hooks\n`);
    writeFileSync(path.join(workspace.dir, 'api', 'src', 'x.ts'), 'export const x = 1;\n');
    symlinkSync('/etc/passwd', path.join(workspace.dir, 'api', 'src', 'link'));
    const changes = await workspace.collectChanges(base);
    const reasons = checkGuardrails(changes);
    expect(reasons).toEqual(expect.arrayContaining([{ code: 'symlink', path: 'api/src/link' }, { code: 'protected_path', path: '.git' }]));
    const head = await workspace.commit('x\n');
    await workspace.pushBranch('task/hook-1', head);
    await workspace.resetTo(head);
    expect(existsSync(marker)).toBe(false);
    // resetTo removes everything outside the commit, .git included.
    expect(existsSync(path.join(workspace.dir, '.git'))).toBe(false);
    await workspace.remove();
  });
});
