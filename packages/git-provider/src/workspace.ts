import { lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { GUARDRAIL_LIMITS, isSafeRelativePath } from './guardrails.ts';
import type { ScanLine } from './secrets.ts';
import path from 'node:path';
import { git, GitError, type GitOptions, type GitProtocol, gitText, SHA_PATTERN } from './git.ts';
import type { ChangedFile } from './guardrails.ts';
import { GitProviderError } from './provider.ts';

const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** `task/<delegationKey>-<attempt>` (REQ-19); keys follow DELEGATION_KEY_PATTERN, so the name is a safe ref. */
const BRANCH_PATTERN = /^task\/[a-z0-9][a-z0-9_-]{0,39}-[1-9][0-9]{0,3}$/;
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export function branchNameFor(delegationKey: string, attempt: number): string {
  if (!KEY_PATTERN.test(delegationKey)) throw new Error('A delegation key must match ^[a-z0-9][a-z0-9_-]{0,39}$.');
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 9999) throw new Error('The attempt must be a positive integer.');
  return `task/${delegationKey}-${attempt}`;
}

/**
 * Where a run's checkout (`ws/<runId>`, the agent's cwd and the container's /workspace), git dir (`git/<runId>`) and
 * review export (`rv/<runId>`, Phase 5: the reviewers' read-only cwd, the head's tracked files only) live.
 */
export function workspacePaths(root: string, runId: string): { dir: string; gitDir: string; reviewDir: string } {
  if (!path.isAbsolute(root)) throw new Error('The workspace root must be an absolute path.');
  if (!RUN_ID_PATTERN.test(runId)) throw new Error('The run id must be a lowercase uuid.');
  return { dir: path.join(root, 'ws', runId), gitDir: path.join(root, 'git', runId), reviewDir: path.join(root, 'rv', runId) };
}

/** The trailer every squash commit carries (REQ-21): a retry finds it on main and records the merge instead of redoing it. */
export function taskTrailer(taskId: string): string {
  return `AICO-Task: ${taskId}`;
}

/** Strips control characters (except newline and tab) from text written into commit messages and PR bodies. */
export function plainText(text: string, maxChars: number): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '');
  return cleaned.length <= maxChars ? cleaned : `${cleaned.slice(0, maxChars - 1)}…`;
}

/**
 * Agent text never forges a trailer (S-L1): a line that starts like an `AICO-` trailer is prefixed so it cannot be read
 * as one. (findTaskCommit also reads only the final paragraph, which the orchestrator writes.)
 */
export function neutralizeTrailers(text: string): string {
  return text.replace(/^(\s*)(aico-)/gim, '$1> $2');
}

export function squashMessage(input: { title: string; summary: string; taskId: string; pullRequestNumber: number }): string {
  return [
    plainText(neutralizeTrailers(input.title).replace(/\n/g, ' '), 200),
    '',
    plainText(neutralizeTrailers(input.summary), 4000),
    '',
    `AICO-Pull-Request: #${input.pullRequestNumber}`,
    taskTrailer(input.taskId),
    '',
  ].join('\n');
}

export interface GitWorkspaceInit {
  root: string;
  runId: string;
  remoteUrl: string;
  protocol: GitProtocol;
  /** The branch the run starts from and merges into: the repository's target branch (ADR 0019). */
  baseBranch: string;
  /** Provider auth (GitHub http.extraHeader via GIT_CONFIG_*), env only. */
  authEnv?: Record<string, string>;
  signal?: AbortSignal;
}

const GIT_TIMEOUT_MS = 120_000;
/** Review export (P-4): files over this are not exported (the reviewers cannot read them). */
export const EXPORT_MAX_FILE_BYTES = 1024 * 1024;
/** Review export (P-4): the cumulative blob bytes of one `cat-file --batch` read. */
export const EXPORT_BATCH_BYTES = 8 * 1024 * 1024;
const EXPORT_BATCH_FILES = 500;
/** The line count recorded for a tracked file not exported (too large): any cited line is accepted. */
export const UNREADABLE_LINE_COUNT = Number.MAX_SAFE_INTEGER;

/**
 * One run's checkout. The git directory is kept outside the workspace (REQ-15): there is no `.git` in the directory the
 * agent edits and the container mounts, so neither can change hooks, config or history; every command passes
 * `--git-dir` and `--work-tree` explicitly.
 */
export class GitWorkspace {
  private constructor(
    readonly dir: string,
    readonly gitDir: string,
    private readonly init: GitWorkspaceInit,
  ) {}

  /**
   * Creates the checkout of `baseBranch` (fetched fresh) for a run. Fails if the directories already exist; a base
   * branch missing on the remote is `target_branch_missing` (REQ-34).
   */
  static async create(init: GitWorkspaceInit): Promise<GitWorkspace> {
    const { dir, gitDir } = workspacePaths(init.root, init.runId);
    await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
    await mkdir(path.dirname(gitDir), { recursive: true, mode: 0o700 });
    await mkdir(dir, { mode: 0o700 });
    await mkdir(gitDir, { mode: 0o700 });
    const workspace = new GitWorkspace(dir, gitDir, init);
    await git(['init', '--quiet'], { gitDir, cwd: dir });
    await workspace.run(['remote', 'add', 'origin', init.remoteUrl]);
    await workspace.fetchBaseBranch();
    return workspace;
  }

  private options(extra: Partial<GitOptions> = {}): GitOptions {
    return {
      gitDir: this.gitDir,
      workTree: this.dir,
      protocol: this.init.protocol,
      env: this.init.authEnv,
      signal: this.init.signal,
      timeoutMs: GIT_TIMEOUT_MS,
      ...extra,
    };
  }

  private run(args: readonly string[], extra: Partial<GitOptions> = {}) {
    return git(args, this.options(extra));
  }

  private text(args: readonly string[], extra: Partial<GitOptions> = {}) {
    return gitText(args, this.options(extra));
  }

  /** The remote-tracking ref of the base (target) branch. */
  get remoteBaseRef(): string {
    return `refs/remotes/origin/${this.init.baseBranch}`;
  }

  /** Fetches the base (target) branch; returns its commit. A branch missing on the remote is `target_branch_missing`. */
  async fetchBaseBranch(): Promise<string> {
    try {
      await this.run(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', `+refs/heads/${this.init.baseBranch}:${this.remoteBaseRef}`]);
    } catch (error) {
      if (error instanceof GitError && /couldn't find remote ref/i.test(error.stderr)) {
        throw new GitProviderError('target_branch_missing', 'The target branch no longer exists in the repository.', false);
      }
      throw error;
    }
    return this.resolve(this.remoteBaseRef);
  }

  async resolve(ref: string): Promise<string> {
    const sha = await this.text(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (!SHA_PATTERN.test(sha)) throw new GitError(`Could not resolve ${ref}.`, null, '');
    return sha;
  }

  /** Checks out a new branch at `base` (the default branch's commit). */
  async checkoutBranch(branch: string, base: string): Promise<void> {
    if (!BRANCH_PATTERN.test(branch) || !SHA_PATTERN.test(base)) throw new Error('Invalid branch or base.');
    await this.run(['checkout', '--quiet', '--force', '-B', branch, base]);
  }

  /** Every tracked path (for the agent's file list), capped. */
  async listFiles(maxPaths = 2000): Promise<{ paths: string[]; truncated: boolean }> {
    const raw = (await this.run(['ls-files', '-z'])).stdout.toString('utf8').split('\0').filter(Boolean);
    return { paths: raw.slice(0, maxPaths), truncated: raw.length > maxPaths };
  }

  /**
   * Stages everything in the workspace and lists what changed against `base` (paths, modes, line counts, blob sizes),
   * straight from git. A `.git` entry at the top of the workspace is invisible to git, so it is reported as a changed
   * protected path here.
   */
  async collectChanges(base: string, limits: { maxWorkspaceBytes?: number } = {}): Promise<ChangedFile[]> {
    if (!SHA_PATTERN.test(base)) throw new Error('Invalid base.');
    const dotGit = await lstat(path.join(this.dir, '.git')).catch(() => null);
    // A `.git` directory anywhere below the top is invisible to `git add` as content (QA-4): report it as a protected path.
    const nestedGit = await findNestedGitDirs(this.dir);
    // Before `git add` hashes anything (S-M1): oversized candidates are reported from their size on disk, and nothing
    // is staged. Candidates are modified tracked files and untracked, not ignored, files.
    const precheck = await this.precheckSizes(limits.maxWorkspaceBytes);
    if (precheck) return precheck;
    const added = await this.run(['add', '--all', '--', '.'], { okCodes: [128] });
    if (added.exitCode === 128) {
      // A nested repository without a commit (S-Sug2): reported as a protected (submodule) path for the corrective call.
      const nested = /'([^']+)' does not have a commit checked out/.exec(added.stderr)?.[1];
      if (!nested) throw new GitError('git add failed (exit 128).', 128, added.stderr);
      return [{ path: nested.replace(/\/$/, ''), rawPath: nested, change: 'added', mode: '160000', additions: 0, deletions: 0, binary: false, bytes: 0 }];
    }
    const raw = (await this.run(['diff', '--cached', '--no-renames', '--raw', '-z', '--no-abbrev', base])).stdout;
    const numstat = (await this.run(['diff', '--cached', '--no-renames', '--numstat', '-z', base])).stdout;
    const files = parseRaw(raw);
    const counts = parseNumstat(numstat);
    const blobs = files.filter((f) => f.change !== 'deleted' && f.newSha).map((f) => f.newSha as string);
    const sizes = new Map<string, number>();
    if (blobs.length > 0 && blobs.length <= 5000) {
      const batch = (await this.run(['cat-file', '--batch-check=%(objectname) %(objectsize)'], { input: `${blobs.join('\n')}\n` })).stdout.toString('utf8');
      for (const line of batch.split('\n')) {
        const [sha, size] = line.split(' ');
        if (sha && size) sizes.set(sha, Number(size));
      }
    }
    const result: ChangedFile[] = files.map((file) => {
      const count = counts.get(file.rawPath);
      return {
        path: file.path,
        rawPath: file.rawPath,
        change: file.change,
        mode: file.change === 'deleted' ? null : file.mode,
        additions: count?.additions ?? 0,
        deletions: count?.deletions ?? 0,
        binary: count?.binary ?? false,
        bytes: file.newSha ? (sizes.get(file.newSha) ?? 0) : 0,
      };
    });
    if (dotGit) result.push({ path: '.git', rawPath: '.git', change: 'added', mode: '100644', additions: 0, deletions: 0, binary: false, bytes: 0 });
    for (const nested of nestedGit) {
      if (!result.some((r) => r.path === nested || r.path === path.posix.dirname(nested))) {
        result.push({ path: nested, rawPath: nested, change: 'added', mode: '100644', additions: 0, deletions: 0, binary: false, bytes: 0 });
      }
    }
    return result;
  }

  /** Size checks on the working tree before anything is staged; null when staging may go ahead. */
  private async precheckSizes(maxWorkspaceBytes?: number): Promise<ChangedFile[] | null> {
    const listed = (await this.run(['ls-files', '--modified', '--others', '--exclude-standard', '-z'])).stdout.toString('utf8').split('\0').filter(Boolean);
    const unique = [...new Set(listed)];
    if (unique.length > 5_000) {
      return unique.slice(0, GUARDRAIL_LIMITS.maxFiles + 1).map((p) => ({ path: p, rawPath: p, change: 'added' as const, mode: '100644', additions: 0, deletions: 0, binary: false, bytes: 0 }));
    }
    const oversized: ChangedFile[] = [];
    let total = 0;
    for (const relative of unique) {
      const stat = await lstat(path.join(this.dir, relative)).catch(() => null);
      if (!stat || !stat.isFile()) continue;
      total += stat.size;
      if (stat.size > GUARDRAIL_LIMITS.maxFileBytes) {
        // Synthetic entries (nothing staged): binary is unknown, reported false so only the size reasons apply.
        oversized.push({ path: relative, rawPath: relative, change: 'added', mode: '100644', additions: 0, deletions: 0, binary: false, bytes: stat.size });
      }
    }
    if (oversized.length > 0) return oversized;
    if (maxWorkspaceBytes !== undefined && total > maxWorkspaceBytes) {
      // Reported as one change over the total limit (diff_too_large).
      const bytes = Math.max(total, GUARDRAIL_LIMITS.maxTotalBytes + 1);
      return [{ path: unique[0] ?? 'workspace', rawPath: unique[0] ?? 'workspace', change: 'added', mode: '100644', additions: 0, deletions: 0, binary: false, bytes: Math.min(bytes, GUARDRAIL_LIMITS.maxFileBytes) }];
    }
    return null;
  }

  /** Whether the index (after collectChanges) differs from HEAD. */
  async hasStagedChanges(): Promise<boolean> {
    const result = await this.run(['diff', '--cached', '--quiet', 'HEAD'], { okCodes: [1] });
    return result.exitCode === 1;
  }

  /** Commits the staged changes (no hooks; `--no-verify`). Returns the new commit. */
  async commit(message: string): Promise<string> {
    await this.run(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '--file=-'], { input: message });
    return this.resolve('HEAD');
  }

  /**
   * Returns the workspace to exactly the commit `sha`: tracked files reset, untracked and ignored files removed
   * (node_modules, dist, anything the agent or a container wrote outside the commit). Run before every sandbox step
   * set, so the container sees only committed content.
   */
  async resetTo(sha: string): Promise<void> {
    if (!SHA_PATTERN.test(sha)) throw new Error('Invalid commit.');
    await this.run(['reset', '--quiet', '--hard', sha]);
    await this.run(['clean', '-ffdxq']);
    await rm(path.join(this.dir, '.git'), { recursive: true, force: true });
  }

  /**
   * Pushes `sha` to `refs/heads/<branch>`, never over a branch this run did not push (C-18, REQ-30): `expected: null`
   * creates the branch only if it does not exist; otherwise the push replaces it only while it is still at `expected`
   * (the run's last pushed head; a rebased head replaces it). A refusal is `provider_refused` with reason `branch_exists`
   * (not retryable); the remote branch is unchanged.
   */
  async pushBranch(branch: string, sha: string, options: { expected: string | null }): Promise<void> {
    if (!BRANCH_PATTERN.test(branch) || !SHA_PATTERN.test(sha)) throw new Error('Invalid branch or commit.');
    if (options.expected !== null && !SHA_PATTERN.test(options.expected)) throw new Error('Invalid expected commit.');
    const ref = `refs/heads/${branch}`;
    const result = await this.run(['push', '--quiet', '--no-verify', '--porcelain', `--force-with-lease=${ref}:${options.expected ?? ''}`, 'origin', `${sha}:${ref}`], {
      remoteHooks: true,
      okCodes: [1],
    });
    if (result.exitCode === 1) {
      const output = `${result.stdout.toString('utf8')}\n${result.stderr}`;
      if (/stale info|\[rejected\]|already exists|fetch first|non-fast-forward/i.test(output)) {
        throw new GitProviderError('provider_refused', `The branch ${branch} already exists and this run did not create it; it was not overwritten.`, false, null, 'branch_exists');
      }
      throw new GitError('git push failed (exit 1).', 1, result.stderr);
    }
  }

  /** Deletes a task branch on the remote after its merge (best effort; never main). */
  async deleteRemoteBranch(branch: string): Promise<void> {
    if (!BRANCH_PATTERN.test(branch)) throw new Error('Invalid branch.');
    await this.run(['push', '--quiet', '--no-verify', 'origin', `:refs/heads/${branch}`], { remoteHooks: true });
  }

  /** Pushes an object to a non-branch ref (the local provider's merge staging ref). */
  async pushRef(sha: string, ref: string): Promise<void> {
    if (!SHA_PATTERN.test(sha) || !/^refs\/aico\/[a-z0-9/_-]+$/.test(ref)) throw new Error('Invalid ref push.');
    await this.run(['push', '--quiet', '--no-verify', 'origin', `+${sha}:${ref}`], { remoteHooks: true });
  }

  /** The merge-base of two commits. */
  async mergeBase(a: string, b: string): Promise<string> {
    return this.text(['merge-base', a, b]);
  }

  /** The tree of a commit. */
  async treeOf(sha: string): Promise<string> {
    return this.text(['rev-parse', `${sha}^{tree}`]);
  }

  /**
   * Merges `head` onto `base` in memory (`git merge-tree --write-tree`, no work tree touched). Returns the merged tree,
   * or `conflict: true` when the two changed the same lines.
   */
  async mergeTree(base: string, head: string): Promise<{ tree: string; conflict: false } | { conflict: true }> {
    const result = await this.run(['merge-tree', '--write-tree', '--no-messages', base, head], { okCodes: [1] });
    if (result.exitCode === 1) return { conflict: true };
    const tree = result.stdout.toString('utf8').split('\n')[0]?.trim() ?? '';
    if (!SHA_PATTERN.test(tree)) throw new GitError('merge-tree returned no tree.', 0, result.stderr);
    return { tree, conflict: false };
  }

  /** Creates a commit with one parent from a tree (the squash commit). */
  async commitTree(tree: string, parent: string, message: string): Promise<string> {
    if (!SHA_PATTERN.test(tree) || !SHA_PATTERN.test(parent)) throw new Error('Invalid tree or parent.');
    const sha = await this.text(['commit-tree', tree, '-p', parent, '-F', '-'], { input: message });
    if (!SHA_PATTERN.test(sha)) throw new GitError('commit-tree returned no commit.', 0, '');
    return sha;
  }

  /**
   * The commit on `ref` (newest 500) whose message carries this task's trailer in its final paragraph (the trailer
   * block the orchestrator writes), if any: the task was already merged (a crash after the merge, REQ-21). A trailer
   * quoted anywhere else in a message is ignored (S-L1).
   */
  async findTaskCommit(ref: string, taskId: string): Promise<string | null> {
    const log = (await this.run(['log', '-n', '500', '--format=%H%x00%B%x1e', ref])).stdout.toString('utf8');
    const trailer = taskTrailer(taskId);
    for (const entry of log.split('\x1e')) {
      const [sha, body] = entry.trim().split('\0');
      if (sha && body && finalTrailers(body).includes(trailer)) return sha.trim();
    }
    return null;
  }

  /**
   * Phase 6 changelog (REQ-26, A-34): the first-parent commits `base..head` (all of `head` when `base` is null), oldest
   * first, with the task and pull request named by each commit's **final** trailer block only (the block the
   * orchestrator writes; a forged trailer elsewhere in a message is ignored). At most the newest `max` commits: the
   * older ones in range are counted in `omittedEarlierCommits`, never dropped silently.
   */
  async releaseLog(base: string | null, head: string, max = 2000): Promise<ReleaseLog> {
    if (!SHA_PATTERN.test(head) || (base !== null && !SHA_PATTERN.test(base))) throw new Error('Invalid commit.');
    if (!Number.isInteger(max) || max < 1) throw new Error('Invalid limit.');
    const range = base === null ? head : `${base}..${head}`;
    // Newest first (git applies -n before --reverse, which is easy to misread): reversed below into commit order.
    const log = (await this.run(['log', '--first-parent', '-n', String(max), '--format=%H%x00%B%x1e', range])).stdout.toString('utf8');
    const entries: ReleaseLogEntry[] = [];
    for (const record of log.split('\x1e')) {
      const [sha, body] = record.trim().split('\0');
      if (!sha || !SHA_PATTERN.test(sha.trim())) continue;
      const trailers = finalTrailers(body ?? '');
      const task = trailers.map((line) => /^AICO-Task: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(line)?.[1]).find(Boolean) ?? null;
      const pr = trailers.map((line) => /^AICO-Pull-Request: #([1-9][0-9]{0,6})$/.exec(line)?.[1]).find(Boolean);
      entries.push({ sha: sha.trim(), taskId: task, pullRequestNumber: pr ? Number(pr) : null });
    }
    entries.reverse();
    let omittedEarlierCommits = 0;
    if (entries.length >= max) {
      const total = Number((await this.run(['rev-list', '--first-parent', '--count', range])).stdout.toString('utf8').trim());
      omittedEarlierCommits = Number.isSafeInteger(total) ? Math.max(0, total - entries.length) : 0;
    }
    return { entries, omittedEarlierCommits };
  }

  /** Deletes the checkout, its git dir and its review export. Container-written files are host-owned (keep-id). */
  async remove(): Promise<void> {
    await removeWorkspace(this.init.root, this.init.runId);
  }

  /**
   * The added lines of the staged change against `base` (after collectChanges), for the secret scanner (REQ-18): every
   * `+` line of `git diff --cached -U0 --no-renames`, with its path and new line number. Binary files and deletions add
   * nothing.
   */
  async addedLines(base: string): Promise<ScanLine[]> {
    if (!SHA_PATTERN.test(base)) throw new Error('Invalid base.');
    const out = (
      await this.run(['diff', '--cached', '-U0', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', base])
    ).stdout.toString('utf8');
    return parseAddedLines(out);
  }

  /** The unified diff `base..head` (3 lines of context), for review prompts. */
  async diffText(base: string, head: string): Promise<string> {
    if (!SHA_PATTERN.test(base) || !SHA_PATTERN.test(head)) throw new Error('Invalid commit.');
    return (await this.run(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3', base, head])).stdout.toString('utf8');
  }

  /** Fetches a task branch (the resume run checks out the open pull request's head, Phase 5); returns its commit. */
  async fetchBranch(branch: string): Promise<string> {
    if (!BRANCH_PATTERN.test(branch)) throw new Error('Invalid branch.');
    const ref = `refs/remotes/origin/${branch}`;
    await this.run(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', `+refs/heads/${branch}:${ref}`]);
    return this.resolve(ref);
  }

  /** Tracked entries of a commit with blob sizes: regular files (100644, 100755) and the rest (symlinks, submodules) flagged. */
  async treeEntries(sha: string): Promise<{ path: string; mode: string; blob: string; size: number }[]> {
    if (!SHA_PATTERN.test(sha)) throw new Error('Invalid commit.');
    const raw = (await this.run(['ls-tree', '-r', '-l', '-z', '--full-tree', sha])).stdout.toString('utf8');
    return raw
      .split('\0')
      .filter(Boolean)
      .flatMap((record) => {
        const tab = record.indexOf('\t');
        // `<mode> <type> <object> <size, right-aligned>`: split on runs of spaces.
        const [mode, type, blob, size] = record.slice(0, tab).split(/ +/);
        const file = record.slice(tab + 1);
        return type === 'blob' && mode && blob ? [{ path: file, mode, blob, size: Number(size) || 0 }] : [];
      });
  }

  /** A tracked file's bytes at a commit (null when absent). Read from git, never from the working tree. */
  async readBlob(sha: string, file: string): Promise<Buffer | null> {
    if (!SHA_PATTERN.test(sha) || !isSafeRelativePath(file)) throw new Error('Invalid commit or path.');
    const result = await this.run(['cat-file', 'blob', `${sha}:${file}`], { okCodes: [128] });
    return result.exitCode === 128 ? null : result.stdout;
  }

  /**
   * Exports the tracked regular files of `sha` into `dest` (Phase 5 review export, REQ-35): from git objects, never the
   * working tree, so no `.git`, `node_modules` or build output; symlinks and submodules are skipped. Blobs are read in
   * batches of at most EXPORT_BATCH_BYTES (sizes from `ls-tree -l`, P-4); a file over EXPORT_MAX_FILE_BYTES is not
   * exported and gets the line count UNREADABLE_LINE_COUNT, so the reviewers' reference checks accept any line of it.
   * Returns each file's line count.
   */
  async exportTree(sha: string, dest: string): Promise<Map<string, number>> {
    if (!path.isAbsolute(dest)) throw new Error('The export directory must be an absolute path.');
    const entries = (await this.treeEntries(sha)).filter((e) => (e.mode === '100644' || e.mode === '100755') && isSafeRelativePath(e.path));
    await mkdir(dest, { recursive: true, mode: 0o700 });
    const lines = new Map<string, number>();
    const batches: (typeof entries)[] = [];
    let batch: typeof entries = [];
    let batchBytes = 0;
    for (const entry of entries) {
      if (entry.size > EXPORT_MAX_FILE_BYTES) {
        lines.set(entry.path, UNREADABLE_LINE_COUNT);
        continue;
      }
      if (batch.length > 0 && (batchBytes + entry.size > EXPORT_BATCH_BYTES || batch.length >= EXPORT_BATCH_FILES)) {
        batches.push(batch);
        batch = [];
        batchBytes = 0;
      }
      batch.push(entry);
      batchBytes += entry.size;
    }
    if (batch.length > 0) batches.push(batch);
    for (const group of batches) {
      const out = (await this.run(['cat-file', '--batch'], { input: `${group.map((e) => e.blob).join('\n')}\n` })).stdout;
      let offset = 0;
      for (const entry of group) {
        const headerEnd = out.indexOf(0x0a, offset);
        const size = Number(out.subarray(offset, headerEnd).toString('latin1').split(' ')[2]);
        const content = out.subarray(headerEnd + 1, headerEnd + 1 + size);
        offset = headerEnd + 1 + size + 1;
        const target = path.resolve(dest, entry.path);
        const inside = path.relative(dest, target);
        if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue;
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await writeFile(target, content, { mode: 0o600, flag: 'wx' });
        let count = 0;
        for (const byte of content) if (byte === 0x0a) count++;
        lines.set(entry.path, content.length > 0 && content[content.length - 1] !== 0x0a ? count + 1 : count);
      }
    }
    return lines;
  }
}

/**
 * `+` lines of a unified diff with their path and new line number (S5-1: parsed by position, never by prefix alone).
 * Per file: after `diff --git`, a `+++ ` line is a header only directly after the `--- ` line and before the first
 * `@@`; inside a hunk exactly the `@@ -a,b +c,d @@` counts of lines are consumed as content, so an added line that
 * reads `++ x` (`+++ x` in the diff) or a removed `-- x` stays content. `+++ /dev/null` (deletion) and binary files
 * add nothing; `\ No newline at end of file` is skipped. Git-quoted paths (`"b/\303\244.ts"`) are unquoted.
 */
export function parseAddedLines(diff: string): ScanLine[] {
  const lines: ScanLine[] = [];
  let state: 'between' | 'header' | 'hunk' = 'between';
  let file: string | null = null;
  let previousWasMinus = false;
  let oldLeft = 0;
  let newLeft = 0;
  let next = 0;
  const raw = diff.split('\n');
  // A trailing newline leaves one empty element that is not a diff line.
  if (raw.at(-1) === '') raw.pop();
  for (const text of raw) {
    if (state === 'hunk') {
      if (text.startsWith('\\')) continue;
      const kind = text[0];
      if (kind === '+' && newLeft > 0) {
        if (file) lines.push({ path: file, line: next, text: text.slice(1) });
        next++;
        newLeft--;
      } else if (kind === '-' && oldLeft > 0) {
        oldLeft--;
      } else if ((kind === ' ' || text === '') && oldLeft > 0 && newLeft > 0) {
        next++;
        oldLeft--;
        newLeft--;
      } else {
        // Inconsistent with the counts (git never prints this): leave the hunk and read the line as a header line.
        state = 'between';
      }
      if (state === 'hunk') {
        if (oldLeft === 0 && newLeft === 0) state = 'between';
        continue;
      }
    }
    if (text.startsWith('diff --git ')) {
      state = 'header';
      file = null;
      previousWasMinus = false;
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk && (state === 'header' || state === 'between')) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
      next = Number(hunk[2]);
      newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
      previousWasMinus = false;
      state = oldLeft === 0 && newLeft === 0 ? 'between' : 'hunk';
      continue;
    }
    if (state === 'header') {
      if (text.startsWith('--- ')) {
        previousWasMinus = true;
        continue;
      }
      if (text.startsWith('+++ ') && previousWasMinus) {
        const target = unquoteGitPath(text.slice(4));
        file = target !== null && target.startsWith('b/') ? target.slice(2) : null;
      }
      previousWasMinus = false;
      continue;
    }
    // Between hunks git prints nothing but headers; a stray `+` line is still scanned (fail closed).
    if (state === 'between' && file && text.startsWith('+')) lines.push({ path: file, line: next++, text: text.slice(1) });
  }
  return lines;
}

/** A path as git prints it in a diff header: plain, or C-quoted with octal escapes (UTF-8 bytes). Null if malformed. */
export function unquoteGitPath(value: string): string | null {
  if (!value.startsWith('"')) return value.replace(/\t$/, '');
  if (!value.endsWith('"') || value.length < 2) return null;
  const bytes: number[] = [];
  const body = value.slice(1, -1);
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (let i = 0; i < body.length; i++) {
    const char = body[i] as string;
    if (char !== '\\') {
      bytes.push(...Buffer.from(char, 'utf8'));
      continue;
    }
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(i + 1, i + 4));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
      continue;
    }
    const escaped = escapes[body[i + 1] ?? ''];
    if (escaped === undefined) return null;
    bytes.push(escaped);
    i++;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

/** A release range's commits: the newest ones, oldest first, and how many earlier ones were left out. */
export interface ReleaseLog {
  entries: ReleaseLogEntry[];
  omittedEarlierCommits: number;
}

/** One commit of a release range, with the trailers the orchestrator wrote (Phase 6). */
export interface ReleaseLogEntry {
  sha: string;
  taskId: string | null;
  pullRequestNumber: number | null;
}

/** The lines of a commit message's last paragraph (git's trailer block). */
export function finalTrailers(message: string): string[] {
  const paragraphs = message.replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n/);
  return (paragraphs.at(-1) ?? '').split('\n').map((line) => line.trim());
}

/**
 * Repository-relative paths of `.git` entries below the top level (the top-level one is handled separately), skipping
 * `node_modules`. Bounded: stops after 20 hits or 20,000 directories.
 */
async function findNestedGitDirs(root: string): Promise<string[]> {
  const found: string[] = [];
  const queue: string[] = [''];
  let visited = 0;
  while (queue.length > 0 && found.length < 20 && visited < 20_000) {
    const relative = queue.shift() as string;
    visited++;
    const entries = await readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === 'node_modules') continue;
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.name === '.git') {
        if (relative) found.push(child);
        continue;
      }
      if (entry.isDirectory()) queue.push(child);
    }
  }
  return found;
}

export async function removeWorkspace(root: string, runId: string): Promise<void> {
  const { dir, gitDir, reviewDir } = workspacePaths(root, runId);
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  await rm(gitDir, { recursive: true, force: true, maxRetries: 3 });
  await rm(reviewDir, { recursive: true, force: true, maxRetries: 3 });
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
function decodePath(bytes: Buffer): string | null {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

interface RawEntry {
  path: string | null;
  rawPath: string;
  change: ChangedFile['change'];
  mode: string;
  newSha: string | null;
}

/** `:oldmode newmode oldsha newsha status\0path\0` records. */
function parseRaw(buffer: Buffer): RawEntry[] {
  const entries: RawEntry[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const metaEnd = buffer.indexOf(0, offset);
    if (metaEnd < 0) break;
    const meta = buffer.subarray(offset, metaEnd).toString('latin1');
    const pathEnd = buffer.indexOf(0, metaEnd + 1);
    const pathBytes = buffer.subarray(metaEnd + 1, pathEnd < 0 ? buffer.length : pathEnd);
    offset = pathEnd < 0 ? buffer.length : pathEnd + 1;
    const [oldMode, newMode, , newSha, status] = meta.replace(/^:/, '').split(' ');
    const change = status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified';
    const decoded = decodePath(pathBytes);
    entries.push({
      path: decoded,
      rawPath: decoded ?? JSON.stringify(pathBytes.toString('latin1')),
      change,
      mode: change === 'deleted' ? (oldMode ?? '') : (newMode ?? ''),
      newSha: change === 'deleted' || !newSha || /^0+$/.test(newSha) ? null : newSha,
    });
  }
  return entries;
}

/** `additions\tdeletions\tpath\0` records (`-\t-` for binary files). Keyed by rawPath. */
function parseNumstat(buffer: Buffer): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const map = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  for (const record of splitZ(buffer)) {
    const firstTab = record.indexOf(0x09);
    const secondTab = record.indexOf(0x09, firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const added = record.subarray(0, firstTab).toString('latin1');
    const deleted = record.subarray(firstTab + 1, secondTab).toString('latin1');
    const pathBytes = record.subarray(secondTab + 1);
    const decoded = decodePath(pathBytes);
    const key = decoded ?? JSON.stringify(pathBytes.toString('latin1'));
    const binary = added === '-' || deleted === '-';
    map.set(key, { additions: binary ? 0 : Number(added), deletions: binary ? 0 : Number(deleted), binary });
  }
  return map;
}

function splitZ(buffer: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0) {
      if (i > start) parts.push(buffer.subarray(start, i));
      start = i + 1;
    }
  }
  if (start < buffer.length) parts.push(buffer.subarray(start));
  return parts;
}
