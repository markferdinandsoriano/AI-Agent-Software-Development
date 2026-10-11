import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { GUARDRAIL_LIMITS } from './guardrails.ts';
import path from 'node:path';
import { git, GitError, type GitOptions, type GitProtocol, gitText, SHA_PATTERN } from './git.ts';
import type { ChangedFile } from './guardrails.ts';

const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** `task/<delegationKey>-<attempt>` (REQ-19); keys follow DELEGATION_KEY_PATTERN, so the name is a safe ref. */
const BRANCH_PATTERN = /^task\/[a-z0-9][a-z0-9_-]{0,39}-[1-9][0-9]{0,3}$/;
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export function branchNameFor(delegationKey: string, attempt: number): string {
  if (!KEY_PATTERN.test(delegationKey)) throw new Error('A delegation key must match ^[a-z0-9][a-z0-9_-]{0,39}$.');
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 9999) throw new Error('The attempt must be a positive integer.');
  return `task/${delegationKey}-${attempt}`;
}

/** Where a run's checkout (`ws/<runId>`, the agent's cwd and the container's /workspace) and git dir (`git/<runId>`) live. */
export function workspacePaths(root: string, runId: string): { dir: string; gitDir: string } {
  if (!path.isAbsolute(root)) throw new Error('The workspace root must be an absolute path.');
  if (!RUN_ID_PATTERN.test(runId)) throw new Error('The run id must be a lowercase uuid.');
  return { dir: path.join(root, 'ws', runId), gitDir: path.join(root, 'git', runId) };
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
  defaultBranch: string;
  /** Provider auth (GitHub http.extraHeader via GIT_CONFIG_*), env only. */
  authEnv?: Record<string, string>;
  signal?: AbortSignal;
}

const GIT_TIMEOUT_MS = 120_000;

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

  /** Creates the checkout of `defaultBranch` (fetched fresh) for a run. Fails if the directories already exist. */
  static async create(init: GitWorkspaceInit): Promise<GitWorkspace> {
    const { dir, gitDir } = workspacePaths(init.root, init.runId);
    await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
    await mkdir(path.dirname(gitDir), { recursive: true, mode: 0o700 });
    await mkdir(dir, { mode: 0o700 });
    await mkdir(gitDir, { mode: 0o700 });
    const workspace = new GitWorkspace(dir, gitDir, init);
    await git(['init', '--quiet'], { gitDir, cwd: dir });
    await workspace.run(['remote', 'add', 'origin', init.remoteUrl]);
    await workspace.fetchDefaultBranch();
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

  get remoteMainRef(): string {
    return `refs/remotes/origin/${this.init.defaultBranch}`;
  }

  /** Fetches the default branch; returns its commit. */
  async fetchDefaultBranch(): Promise<string> {
    await this.run(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', `+refs/heads/${this.init.defaultBranch}:${this.remoteMainRef}`]);
    return this.resolve(this.remoteMainRef);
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
        oversized.push({ path: relative, rawPath: relative, change: 'added', mode: '100644', additions: 0, deletions: 0, binary: true, bytes: stat.size });
      }
    }
    if (oversized.length > 0) return oversized;
    if (maxWorkspaceBytes !== undefined && total > maxWorkspaceBytes) {
      // Reported as one change over the total limit (diff_too_large).
      const bytes = Math.max(total, GUARDRAIL_LIMITS.maxTotalBytes + 1);
      return [{ path: unique[0] ?? 'workspace', rawPath: unique[0] ?? 'workspace', change: 'added', mode: '100644', additions: 0, deletions: 0, binary: true, bytes: Math.min(bytes, GUARDRAIL_LIMITS.maxFileBytes) }];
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

  /** Pushes `sha` to `refs/heads/<branch>` (force: a rebased head replaces the branch). */
  async pushBranch(branch: string, sha: string, options: { force?: boolean } = {}): Promise<void> {
    if (!BRANCH_PATTERN.test(branch) || !SHA_PATTERN.test(sha)) throw new Error('Invalid branch or commit.');
    await this.run(['push', '--quiet', '--no-verify', 'origin', `${options.force ? '+' : ''}${sha}:refs/heads/${branch}`], { remoteHooks: true });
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

  /** Deletes the checkout and its git dir. Container-written files are host-owned (keep-id), so no privilege is needed. */
  async remove(): Promise<void> {
    await removeWorkspace(this.init.root, this.init.runId);
  }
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
  const { dir, gitDir } = workspacePaths(root, runId);
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  await rm(gitDir, { recursive: true, force: true, maxRetries: 3 });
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
