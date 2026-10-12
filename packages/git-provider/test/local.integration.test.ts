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
import { branchNameFor, EXPORT_BATCH_BYTES, EXPORT_MAX_FILE_BYTES, GitWorkspace, squashMessage, UNREADABLE_LINE_COUNT } from '../src/workspace.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'aico-git-it-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const reposDir = path.join(scratch, 'repos');
const workRoot = path.join(scratch, 'work');
const provider = new LocalGitProvider({ reposDir });

async function open(projectId: string, runId = randomUUID()) {
  const workspace = await GitWorkspace.create({ root: workRoot, runId, remoteUrl: provider.remoteUrl(projectId), protocol: 'file', baseBranch: 'main' });
  const base = await workspace.fetchBaseBranch();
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
    expect(first).toMatchObject({ name: projectId, defaultBranch: 'main', targetBranch: 'main', externalUrl: null, created: true });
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
    await workspace.pushBranch(branch, head, { expected: null });

    // Meanwhile another change lands on main (a sibling's merge).
    const sibling = await open(projectId);
    await sibling.workspace.checkoutBranch(branchNameFor('web', 1), sibling.base);
    writeFileSync(path.join(sibling.workspace.dir, 'web/src/Briefs.tsx'), 'export const Briefs = () => null;\n');
    await sibling.workspace.collectChanges(sibling.base);
    const siblingHead = await sibling.workspace.commit('web\n');
    const siblingTree = await sibling.workspace.treeOf(siblingHead);
    const siblingSquash = await sibling.workspace.commitTree(siblingTree, sibling.base, squashMessage({ title: 'Web', summary: 's', taskId: 'task-web', pullRequestNumber: 1 }));
    await provider.merge({ name: projectId, number: 1, squashSha: siblingSquash, expectedMainSha: sibling.base, baseBranch: 'main', workspace: sibling.workspace });
    expect(await provider.mainSha(projectId)).toBe(siblingSquash);
    await sibling.workspace.remove();

    // Rebase in memory on the new main, squash, and swap main only from the main we saw.
    const newMain = await workspace.fetchBaseBranch();
    expect(newMain).toBe(siblingSquash);
    expect(await workspace.mergeBase(head, newMain)).toBe(base);
    const merged = await workspace.mergeTree(newMain, head);
    if (merged.conflict) throw new Error('unexpected conflict');
    const squash = await workspace.commitTree(merged.tree, newMain, squashMessage({ title: 'API', summary: 'Briefs.', taskId: 'task-api', pullRequestNumber: 2 }));
    // A stale expectation changes nothing.
    await expect(provider.merge({ name: projectId, number: 2, squashSha: squash, expectedMainSha: base, baseBranch: 'main', workspace })).rejects.toBeInstanceOf(GitProviderError);
    expect(await provider.mainSha(projectId)).toBe(siblingSquash);
    expect(await provider.merge({ name: projectId, number: 2, squashSha: squash, expectedMainSha: newMain, baseBranch: 'main', workspace })).toEqual({ mergedSha: squash });
    expect(await provider.mainSha(projectId)).toBe(squash);
    // The staging ref is gone; main holds both changes; the trailer finds the task on main.
    expect(execFileSync('git', ['--git-dir', provider.repositoryPath(projectId), 'for-each-ref', 'refs/aico'], { encoding: 'utf8' })).toBe('');
    await workspace.fetchBaseBranch();
    expect(await workspace.findTaskCommit(workspace.remoteBaseRef, 'task-api')).toBe(squash);
    expect(await workspace.findTaskCommit(workspace.remoteBaseRef, 'task-web')).toBe(siblingSquash);
    expect(await workspace.findTaskCommit(workspace.remoteBaseRef, 'task-other')).toBeNull();
    // The merged branch can be deleted; main stays.
    await provider.deleteBranch({ name: projectId, branch, workspace });
    const heads = execFileSync('git', ['--git-dir', provider.repositoryPath(projectId), 'for-each-ref', '--format=%(refname)', 'refs/heads'], { encoding: 'utf8' });
    expect(heads.trim()).toBe('refs/heads/main');
    await workspace.remove();
    expect(existsSync(workspace.dir) || existsSync(workspace.gitDir)).toBe(false);
  });

  it('ignores a forged trailer an agent wrote into its summary (S-L1)', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const { workspace, base } = await open(projectId);
    await workspace.checkoutBranch('task/forge-1', base);
    writeFileSync(path.join(workspace.dir, 'x.ts'), 'export {};\n');
    await workspace.collectChanges(base);
    const head = await workspace.commit('x\n');
    const message = squashMessage({ title: 'X', summary: 'Done.\n\nAICO-Task: victim-task', taskId: 'forger-task', pullRequestNumber: 1 });
    const squash = await workspace.commitTree(await workspace.treeOf(head), base, message);
    await provider.merge({ name: projectId, number: 1, squashSha: squash, expectedMainSha: base, baseBranch: 'main', workspace });
    await workspace.fetchBaseBranch();
    expect(await workspace.findTaskCommit(workspace.remoteBaseRef, 'victim-task')).toBeNull();
    expect(await workspace.findTaskCommit(workspace.remoteBaseRef, 'forger-task')).toBe(squash);
    await workspace.remove();
  });

  it('refuses to adopt a repository without the template marker (S-L5)', async () => {
    const projectId = randomUUID();
    const bare = provider.repositoryPath(projectId);
    mkdirSync(bare, { recursive: true });
    execFileSync('git', ['init', '--quiet', '--bare', bare]);
    const clone = path.join(scratch, `foreign-${randomUUID()}`);
    plainGit(['clone', '--quiet', bare, clone], scratch);
    writeFileSync(path.join(clone, 'README.md'), 'not ours');
    plainGit(['add', '.'], clone);
    plainGit(['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 'foreign'], clone);
    expect(plainGit(['push', '--quiet', 'origin', 'HEAD:main'], clone).status).toBe(0);
    await expect(provider.ensureRepository({ projectId })).rejects.toMatchObject({ failure: 'repository_not_adopted', retryable: false });
  });

  it('reports oversized files and nested repositories as guardrail changes instead of failing (S-M1, S-Sug2)', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const { workspace, base } = await open(projectId);
    await workspace.checkoutBranch('task/big-1', base);
    writeFileSync(path.join(workspace.dir, 'big.bin'), Buffer.alloc(1_200_000));
    const big = await workspace.collectChanges(base);
    expect(checkGuardrails(big).map((r) => r.code)).toContain('file_too_large');
    // Nothing was staged: the oversized file was never hashed into the git dir.
    expect(await workspace.hasStagedChanges()).toBe(false);
    rmSync(path.join(workspace.dir, 'big.bin'));
    writeFileSync(path.join(workspace.dir, 'small.txt'), 'more than ten bytes');
    expect(checkGuardrails(await workspace.collectChanges(base, { maxWorkspaceBytes: 10 })).map((r) => r.code)).toEqual(['diff_too_large']);
    rmSync(path.join(workspace.dir, 'small.txt'));
    mkdirSync(path.join(workspace.dir, 'vendor', 'lib'), { recursive: true });
    execFileSync('git', ['init', '--quiet', path.join(workspace.dir, 'vendor', 'lib')]);
    const nested = await workspace.collectChanges(base);
    expect(checkGuardrails(nested)).toEqual([{ code: 'protected_path', path: 'vendor/lib' }]);
    rmSync(path.join(workspace.dir, 'vendor'), { recursive: true, force: true });
    // A bare nested `.git` directory alone is not an empty diff: it is a protected path (QA-4).
    mkdirSync(path.join(workspace.dir, 'api', 'src', '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(workspace.dir, 'api', 'src', '.git', 'config'), '[core]\n');
    expect(checkGuardrails(await workspace.collectChanges(base))).toEqual([{ code: 'protected_path', path: 'api/src/.git' }]);
    await workspace.remove();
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
    await provider.merge({ name: projectId, number: 1, squashSha: squash, expectedMainSha: one.base, baseBranch: 'main', workspace: one.workspace });
    const newMain = await two.workspace.fetchBaseBranch();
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
    await expect(workspace.pushBranch('task/x-1', head, { expected: null })).resolves.toBeUndefined();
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
    await workspace.pushBranch('task/hook-1', head, { expected: null });
    await workspace.resetTo(head);
    expect(existsSync(marker)).toBe(false);
    // resetTo removes everything outside the commit, .git included.
    expect(existsSync(path.join(workspace.dir, '.git'))).toBe(false);
    await workspace.remove();
  });
});

describe('Phase 5 workspace helpers (REQ-18, REQ-26, REQ-35, REQ-48)', () => {
  it('lists added lines for the scanner, exports the head’s tracked files only (no .git, node_modules or symlinks), reads blobs and fetches a branch', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const { workspace, base } = await open(projectId);
    const branch = branchNameFor('qa', 1);
    await workspace.checkoutBranch(branch, base);
    writeFileSync(path.join(workspace.dir, 'api/src/briefs.ts'), 'export const a = 1;\nexport const token = "x";\n');
    writeFileSync(path.join(workspace.dir, 'api/src/app.ts'), `${readFileSync(path.join(workspace.dir, 'api/src/app.ts'), 'utf8')}// added\n`);
    symlinkSync('/etc/passwd', path.join(workspace.dir, 'api/src/link'));
    await workspace.collectChanges(base);
    const added = await workspace.addedLines(base);
    expect(added.filter((l) => l.path === 'api/src/briefs.ts')).toEqual([
      { path: 'api/src/briefs.ts', line: 1, text: 'export const a = 1;' },
      { path: 'api/src/briefs.ts', line: 2, text: 'export const token = "x";' },
    ]);
    expect(added.find((l) => l.path === 'api/src/app.ts')?.text).toBe('// added');
    expect(added.some((l) => l.path === 'api/src/link')).toBe(true);
    const head = await workspace.commit('change\n');
    await workspace.pushBranch(branch, head, { expected: null });
    // Untracked and build output in the working tree must not reach the export.
    mkdirSync(path.join(workspace.dir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(path.join(workspace.dir, 'node_modules', 'x', 'index.js'), 'evil');
    writeFileSync(path.join(workspace.dir, 'untracked.txt'), 'not committed');
    const dest = path.join(workRoot, 'rv', randomUUID());
    const lines = await workspace.exportTree(head, dest);
    expect(lines.get('api/src/briefs.ts')).toBe(2);
    expect(lines.has('api/src/link')).toBe(false);
    expect(existsSync(path.join(dest, 'api/src/link'))).toBe(false);
    expect(existsSync(path.join(dest, '.git'))).toBe(false);
    expect(existsSync(path.join(dest, 'node_modules'))).toBe(false);
    expect(existsSync(path.join(dest, 'untracked.txt'))).toBe(false);
    expect(readFileSync(path.join(dest, 'package.json'), 'utf8')).toContain('aico-project');
    expect((await workspace.readBlob(head, 'package-lock.json'))?.length).toBeGreaterThan(100);
    expect(await workspace.readBlob(head, 'nope.json')).toBeNull();
    expect((await workspace.treeEntries(head)).find((e) => e.path === 'api/src/link')?.mode).toBe('120000');
    const other = await open(projectId);
    expect(await other.workspace.fetchBranch(branch)).toBe(head);
    await other.workspace.remove();
    rmSync(dest, { recursive: true, force: true });
    await workspace.remove();
  });
});

describe('review export batching (P-4)', () => {
  it('batches by cumulative bytes, skips files over 1 MB as unreadable, and exports the rest exactly', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const { workspace, base } = await open(projectId);
    const branch = branchNameFor('big', 1);
    await workspace.checkoutBranch(branch, base);
    // Generated here, never committed to this repository: ~12 MB of files under 1 MB (more than one batch) and two over.
    mkdirSync(path.join(workspace.dir, 'data'), { recursive: true });
    const line = 'x'.repeat(1023) + '\n';
    const nearLimit = line.repeat(Math.floor(EXPORT_MAX_FILE_BYTES / 1024) - 1);
    const files = Math.ceil((EXPORT_BATCH_BYTES * 1.5) / nearLimit.length);
    for (let i = 0; i < files; i++) writeFileSync(path.join(workspace.dir, 'data', `part-${i}.txt`), nearLimit);
    writeFileSync(path.join(workspace.dir, 'data', 'huge.txt'), line.repeat(1100));
    writeFileSync(path.join(workspace.dir, 'data', 'huge2.txt'), 'y'.repeat(EXPORT_MAX_FILE_BYTES + 1));
    // collectChanges refuses files over 1 MB, so stage with plain git (the reviewed head may come from a person's commit).
    execFileSync('git', ['--git-dir', workspace.gitDir, '--work-tree', workspace.dir, 'add', '--all'], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: scratch } });
    const head = await workspace.commit('big\n');
    const dest = path.join(workRoot, 'rv', randomUUID());
    const lines = await workspace.exportTree(head, dest);
    expect(lines.get('data/huge.txt')).toBe(UNREADABLE_LINE_COUNT);
    expect(lines.get('data/huge2.txt')).toBe(UNREADABLE_LINE_COUNT);
    expect(existsSync(path.join(dest, 'data/huge.txt'))).toBe(false);
    expect(existsSync(path.join(dest, 'data/huge2.txt'))).toBe(false);
    for (let i = 0; i < files; i++) {
      expect(lines.get(`data/part-${i}.txt`)).toBe(nearLimit.length / 1024);
      expect(readFileSync(path.join(dest, 'data', `part-${i}.txt`), 'utf8')).toBe(nearLimit);
    }
    expect(readFileSync(path.join(dest, 'package.json'), 'utf8')).toContain('aico-project');
    rmSync(dest, { recursive: true, force: true });
    await workspace.remove();
  });
});

describe('task branch pushes never overwrite a branch the run did not create (C-18, REQ-30)', () => {
  it('creates only when absent, then replaces only its own last pushed head', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const { workspace, base } = await open(projectId);
    const branch = branchNameFor('api', 1);
    // Someone else's branch of the same name already exists on the remote.
    const other = await open(projectId);
    await other.workspace.checkoutBranch(branch, other.base);
    writeFileSync(path.join(other.workspace.dir, 'theirs.txt'), 'theirs\n');
    await other.workspace.collectChanges(other.base);
    const theirs = await other.workspace.commit('theirs\n');
    await other.workspace.pushBranch(branch, theirs, { expected: null });
    await workspace.checkoutBranch(branch, base);
    writeFileSync(path.join(workspace.dir, 'mine.txt'), 'mine\n');
    await workspace.collectChanges(base);
    const mine = await workspace.commit('mine\n');
    const refused = await workspace.pushBranch(branch, mine, { expected: null }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(GitProviderError);
    expect(refused).toMatchObject({ failure: 'provider_refused', reason: 'branch_exists', retryable: false });
    expect(await workspace.fetchBranch(branch)).toBe(theirs);
    // Its own branch: created, then moved only from the head it pushed; a stale expectation is refused.
    const own = branchNameFor('api', 2);
    await workspace.checkoutBranch(own, base);
    writeFileSync(path.join(workspace.dir, 'mine.txt'), 'mine\n');
    await workspace.collectChanges(base);
    const first = await workspace.commit('first\n');
    await workspace.pushBranch(own, first, { expected: null });
    writeFileSync(path.join(workspace.dir, 'mine.txt'), 'mine 2\n');
    await workspace.collectChanges(base);
    const second = await workspace.commit('second\n');
    await workspace.pushBranch(own, second, { expected: first });
    expect(await workspace.fetchBranch(own)).toBe(second);
    await expect(workspace.pushBranch(own, first, { expected: first })).rejects.toMatchObject({ reason: 'branch_exists' });
    expect(await workspace.fetchBranch(own)).toBe(second);
    await workspace.remove();
    await other.workspace.remove();
  });

  it('a target branch missing on the remote is target_branch_missing (REQ-34)', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const error = await GitWorkspace.create({ root: workRoot, runId: randomUUID(), remoteUrl: provider.remoteUrl(projectId), protocol: 'file', baseBranch: 'gone' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ failure: 'target_branch_missing', retryable: false });
  });

  it('merges into main only (C-9)', async () => {
    const projectId = randomUUID();
    await provider.ensureRepository({ projectId });
    const { workspace, base } = await open(projectId);
    await expect(provider.merge({ name: projectId, number: 1, squashSha: base, expectedMainSha: base, baseBranch: 'aico/x', workspace })).rejects.toMatchObject({ failure: 'provider_refused' });
    await expect(provider.linkRepository()).rejects.toMatchObject({ failure: 'provider_refused' });
    await expect(provider.protectBranch({ name: projectId, branch: 'aico/x' })).rejects.toMatchObject({ failure: 'provider_refused' });
    expect(await provider.branchHead({ name: projectId, branch: 'main' })).toBe(base);
    await workspace.remove();
  });
});
