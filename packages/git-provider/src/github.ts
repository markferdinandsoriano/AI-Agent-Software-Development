import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkCompatibility, MAX_PACKAGE_JSON_BYTES } from './compatibility.ts';
import { git, SHA_PATTERN } from './git.ts';
import { GITHUB_PERMISSIONS, type GitHubPermission } from './github-client.ts';
import {
  CHECKS_STATUS_CONTEXT,
  type CommitStatusState,
  type GitProvider,
  GitProviderError,
  type LinkedRepositoryInfo,
  RELEASE_TAG_PATTERN,
  type RepositoryInfo,
  type ResolvedRepository,
} from './provider.ts';
import { escapeForGitHub } from './pr-body.ts';
import { createTemplateCommit, TEMPLATE_MARKER_PATH, templateDir as defaultTemplateDir } from './template.ts';
import type { GitWorkspace } from './workspace.ts';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface GitHubProviderOptions {
  /**
   * Fine-grained token: the organization's connection (decrypted by the worker, ADR 0018) or the deprecated GITHUB_TOKEN.
   * Never logged or stored.
   */
  token: string;
  /** User or organization that owns the repositories: the connection's owner or the env fallback's (C-17). */
  owner: string;
  apiUrl?: string;
  /** https host for git (default github.com). */
  gitHost?: string;
  fetch?: FetchLike;
  templateDir?: string;
  /** Repository visibility (a private repository needs a plan with branch protection). Default true. */
  privateRepositories?: boolean;
  /** Deadline of one REST request. Default 30 s. */
  requestTimeoutMs?: number;
  /**
   * False refuses git transport (`remoteUrl` and `gitAuthEnv` throw): a connection-based provider under NODE_ENV=test
   * talks to a REST-only fake GitHub and never reaches github.com (C-33, REQ-37). Default true.
   */
  gitTransport?: boolean;
  /** Called once when GitHub answers 401 (the token is revoked or expired): the worker marks the connection invalid. */
  onTokenRejected?: () => Promise<void> | void;
  /** Called once when GitHub refuses for a named missing permission (403): the worker marks the connection invalid. */
  onPermissionMissing?: (permission: GitHubPermission) => Promise<void> | void;
}

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const REPOSITORY_ID_PATTERN = /^[1-9][0-9]{0,18}$/;
const PERMISSION_NAMES = new Set<string>(GITHUB_PERMISSIONS);

/** A branch path segment: no control characters, at most 255 characters (the API validates names with git's rules). */
function branchSegment(branch: string): string {
  // eslint-disable-next-line no-control-regex
  if (branch.length === 0 || branch.length > 255 || /[\u0000-\u001f\u007f]/.test(branch)) throw new Error('Invalid branch.');
  return encodeURIComponent(branch);
}

/** `x-accepted-github-permissions: contents=read; administration=write` → the first permission the platform knows. */
function acceptedPermission(header: string | null | undefined): GitHubPermission | null {
  for (const part of (header ?? '').split(/[;,]/)) {
    const name = part.split('=')[0]?.trim().toLowerCase() ?? '';
    if (PERMISSION_NAMES.has(name)) return name as GitHubPermission;
  }
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The required status contexts of a branch protection object (`contexts` and `checks[].context`). */
function requiredContexts(protection: unknown): string[] {
  const checks = record(record(protection)?.required_status_checks);
  if (!checks) return [];
  const contexts = Array.isArray(checks.contexts) ? checks.contexts.filter((c): c is string => typeof c === 'string') : [];
  const named = Array.isArray(checks.checks) ? checks.checks.map((c) => record(c)?.context).filter((c): c is string => typeof c === 'string') : [];
  return [...contexts, ...named];
}

/** `aico-<slug of the project name>-<first 8 of the project id>`: unique per project, safe in URLs and refs. */
export function githubRepositoryName(projectName: string, projectId: string): string {
  const slug = projectName
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `aico-${slug || 'project'}-${projectId.slice(0, 8)}`;
}

/**
 * The `github` driver (ADR 0011, ADR 0018): one owner per instance (the organization's connection, or the deprecated
 * env configuration), repositories created from the template (`main` protected) or linked by an admin (their target
 * branch protected), commit statuses published by the orchestrator and merges through the REST API. Protection is
 * fail-closed (A-13) and never replaces rules the platform did not set (C-23).
 */
export class GitHubGitProvider implements GitProvider {
  readonly kind = 'github' as const;
  readonly protocol = 'https' as const;
  private readonly apiUrl: string;
  private readonly gitHost: string;
  private readonly fetch: FetchLike;
  private readonly templateDir: string;
  private readonly requestTimeoutMs: number;
  /** A true private field: the token never appears when the provider is logged or serialized. */
  readonly #token: string;
  private readonly options: Omit<GitHubProviderOptions, 'token'>;
  /** REQ-26: the connection is reported invalid at most once per provider instance. */
  private notified = false;

  constructor(options: GitHubProviderOptions) {
    if (!options.token) throw new Error('The github provider needs a token (the organization connection, or GITHUB_TOKEN).');
    const { token, ...rest } = options;
    this.#token = token;
    this.options = rest;
    if (!OWNER_PATTERN.test(options.owner)) throw new Error('The GitHub owner (the connection, or GITHUB_OWNER) is not a valid GitHub user or organization name.');
    this.apiUrl = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
    this.gitHost = options.gitHost ?? 'github.com';
    this.fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.templateDir = options.templateDir ?? defaultTemplateDir();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  /** The owner this provider acts for (C-17). */
  get owner(): string {
    return this.options.owner;
  }

  toJSON(): Record<string, string> {
    return { kind: this.kind, owner: this.options.owner };
  }

  private assertTransport(): void {
    if (this.options.gitTransport === false) {
      throw new GitProviderError('provider_unavailable', 'Git transport is disabled for this GitHub provider (a test fake GitHub speaks REST only).', false);
    }
  }

  remoteUrl(name: string): string {
    this.assertTransport();
    if (!NAME_PATTERN.test(name)) throw new Error('Invalid repository name.');
    // No credentials in the URL: they travel in an http.extraHeader set through the environment.
    return `https://${this.gitHost}/${this.options.owner}/${name}.git`;
  }

  /** `http.<url>.extraHeader` through GIT_CONFIG_COUNT/KEY/VALUE: never in argv, the remote URL or .git/config (REQ-17). */
  gitAuthEnv(): Record<string, string> {
    this.assertTransport();
    const basic = Buffer.from(`x-access-token:${this.#token}`, 'utf8').toString('base64');
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.https://${this.gitHost}/.extraheader`,
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    };
  }

  private route(name: string): string {
    if (!NAME_PATTERN.test(name) || name === '.' || name === '..') throw new Error('Invalid repository name.');
    return `/repos/${encodeURIComponent(this.options.owner)}/${encodeURIComponent(name)}`;
  }

  /**
   * Maps a failed status to a user-safe, categorized error (REQ-25). The response body is never read into the error:
   * it could echo request data. A rejected token (401) and a missing permission (403) carry distinct reasons (C-16).
   */
  private fail(status: number, headers: { get(name: string): string | null } | null, what: string): never {
    const retryAfter = Number(headers?.get('retry-after') ?? '') || null;
    const rateLimited = status === 429 || (status === 403 && (retryAfter !== null || headers?.get('x-ratelimit-remaining') === '0'));
    if (rateLimited) throw new GitProviderError('provider_unavailable', `GitHub asked to slow down while ${what}.`, true, retryAfter);
    if (status >= 500) throw new GitProviderError('provider_unavailable', `GitHub failed while ${what} (status ${status}).`, true);
    if (status === 401) throw new GitProviderError('provider_refused', `GitHub rejected the token while ${what}.`, false, null, 'token_rejected');
    if (status === 403) {
      const permission = acceptedPermission(headers?.get('x-accepted-github-permissions'));
      throw new GitProviderError('provider_refused', `GitHub refused the token while ${what}${permission ? ` (missing permission: ${permission})` : ''}.`, false, null, 'permission_missing', {
        permission,
      });
    }
    if (status === 404) throw new GitProviderError('provider_not_found', `GitHub could not find the repository or owner while ${what}.`, false);
    throw new GitProviderError('provider_unavailable', `GitHub rejected the request while ${what} (status ${status}).`, false);
  }

  /** REQ-26: reports a rejected token or a named missing permission once (the worker invalidates the connection). */
  private async notify(error: GitProviderError): Promise<void> {
    if (this.notified) return;
    if (error.reason === 'token_rejected' && this.options.onTokenRejected) {
      this.notified = true;
      await Promise.resolve(this.options.onTokenRejected()).catch(() => undefined);
    } else if (error.reason === 'permission_missing' && error.permission && this.options.onPermissionMissing) {
      this.notified = true;
      await Promise.resolve(this.options.onPermissionMissing(error.permission)).catch(() => undefined);
    }
  }

  private async call<T>(
    method: string,
    route: string,
    what: string,
    body?: unknown,
    ok: number[] = [],
    signal?: AbortSignal,
  ): Promise<{ status: number; data: T }> {
    let response;
    // Every request has a deadline, and stops at once when the run is cancelled or the worker stops (CR-1).
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(this.requestTimeoutMs)]) : AbortSignal.timeout(this.requestTimeoutMs);
    try {
      response = await this.fetch(`${this.apiUrl}${route}`, {
        signal: requestSignal,
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.#token}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'ai-company-worker',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      if (signal?.aborted) throw new GitProviderError('provider_unavailable', `The run was stopped while ${what}.`, true);
      throw new GitProviderError('provider_unavailable', `GitHub did not respond while ${what}.`, true);
    }
    if ((response.status >= 200 && response.status < 300) || ok.includes(response.status)) {
      const data = (response.status === 204 ? null : await response.json().catch(() => null)) as T;
      return { status: response.status, data };
    }
    try {
      return this.fail(response.status, response.headers, what);
    } catch (error) {
      if (error instanceof GitProviderError) await this.notify(error);
      throw error;
    }
  }

  async ensureRepository(input: { projectId: string; projectName: string; githubRepositoryId?: string | null; signal?: AbortSignal }): Promise<RepositoryInfo> {
    const owner = this.options.owner;
    const signal = input.signal;
    let name = githubRepositoryName(input.projectName, input.projectId);
    // REQ-35: a repository recorded by id is found again after a rename; one moved to another owner is not used.
    if (input.githubRepositoryId) {
      const resolved = await this.resolveRepository({ githubRepositoryId: input.githubRepositoryId, ...(signal ? { signal } : {}) });
      if (!resolved || resolved.owner.toLowerCase() !== owner.toLowerCase()) {
        throw new GitProviderError('provider_not_found', 'GitHub no longer finds this repository under its owner.', false);
      }
      name = resolved.name;
    }
    const existing = await this.call<{ id?: number; html_url?: string; owner?: { login?: string } }>('GET', this.route(name), 'looking up the repository', undefined, [404], signal);
    let created = false;
    let htmlUrl = existing.data?.html_url ?? `https://${this.gitHost}/${owner}/${name}`;
    let repositoryId = existing.status === 404 ? null : (existing.data?.id ?? null);
    let ownerLogin = existing.status === 404 ? owner : (existing.data?.owner?.login ?? owner);
    if (existing.status === 404) {
      const account = await this.call<{ type?: string }>('GET', `/users/${encodeURIComponent(owner)}`, 'looking up the owner', undefined, [], signal);
      const route = account.data?.type === 'Organization' ? `/orgs/${encodeURIComponent(owner)}/repos` : '/user/repos';
      const made = await this.call<{ id?: number; html_url?: string; owner?: { login?: string } }>('POST', route, 'creating the repository', {
        name,
        private: this.options.privateRepositories ?? true,
        auto_init: false,
        has_wiki: false,
        description: `AI Company project ${input.projectId}`,
      }, [], signal);
      htmlUrl = made.data?.html_url ?? htmlUrl;
      repositoryId = made.data?.id ?? null;
      ownerLogin = made.data?.owner?.login ?? owner;
      created = true;
    }
    let mainSha = await this.branchHead({ name, branch: 'main', ...(signal ? { signal } : {}) });
    if (mainSha && !created) {
      // Adopt only a repository created from the template (S-L5).
      const marker = await this.call('GET', `${this.route(name)}/contents/${TEMPLATE_MARKER_PATH}?ref=main`, 'checking the template marker', undefined, [404], signal);
      if (marker.status === 404) {
        throw new GitProviderError('repository_not_adopted', 'A GitHub repository with this name already exists and was not created by AI Company (no template marker); it is not used.', false);
      }
    }
    if (!mainSha) {
      // Push the template as main (protection is not applied yet, so this is the only direct push to main).
      const remote = this.remoteUrl(name);
      const env = this.gitAuthEnv();
      const scratch = await mkdtemp(path.join(tmpdir(), 'aico-github-template-'));
      try {
        await git(['init', '--quiet', '--bare'], { gitDir: scratch });
        const commit = await createTemplateCommit({ gitDir: scratch, templateDir: this.templateDir });
        await git(['push', '--quiet', '--no-verify', remote, `${commit}:refs/heads/main`], {
          gitDir: scratch,
          protocol: 'https',
          env,
          timeoutMs: 120_000,
          signal,
        }).catch(() => {
          throw new GitProviderError('provider_unavailable', 'Pushing the project template to GitHub failed.', true);
        });
        mainSha = commit;
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
    // A created repository's target branch is main (REQ-28); the template marker proves its protection is ours.
    await this.applyProtection({ name, branch: 'main', ...(signal ? { signal } : {}) }, true);
    return {
      name,
      defaultBranch: 'main',
      targetBranch: 'main',
      externalUrl: htmlUrl,
      mainSha,
      created,
      githubRepositoryId: typeof repositoryId === 'number' && Number.isSafeInteger(repositoryId) && repositoryId > 0 ? String(repositoryId) : null,
      githubOwner: OWNER_PATTERN.test(ownerLogin) ? ownerLogin : owner,
    };
  }

  /** Where the repository with this GitHub id lives now (renames and transfers are followed); null when gone or hidden. */
  async resolveRepository(input: { githubRepositoryId: string; signal?: AbortSignal }): Promise<ResolvedRepository | null> {
    if (!REPOSITORY_ID_PATTERN.test(input.githubRepositoryId)) throw new Error('Invalid repository id.');
    const found = await this.call<{ name?: unknown; owner?: { login?: unknown }; default_branch?: unknown; html_url?: unknown }>(
      'GET',
      `/repositories/${input.githubRepositoryId}`,
      'looking up the repository',
      undefined,
      [404],
      input.signal,
    );
    if (found.status === 404) return null;
    const name = found.data?.name;
    const owner = found.data?.owner?.login;
    if (typeof name !== 'string' || !NAME_PATTERN.test(name) || typeof owner !== 'string' || !OWNER_PATTERN.test(owner)) {
      throw new GitProviderError('provider_unavailable', 'GitHub returned an unreadable repository.', true);
    }
    const htmlUrl = found.data?.html_url;
    const defaultBranch = found.data?.default_branch;
    return {
      name,
      owner,
      defaultBranch: typeof defaultBranch === 'string' && defaultBranch.length > 0 && defaultBranch.length <= 255 ? defaultBranch : 'main',
      externalUrl: typeof htmlUrl === 'string' && htmlUrl.startsWith('https://') ? htmlUrl : null,
    };
  }

  /** A branch's head commit; null when the branch does not exist. */
  async branchHead(input: { name: string; branch: string; signal?: AbortSignal }): Promise<string | null> {
    const result = await this.call<{ commit?: { sha?: string } }>('GET', `${this.route(input.name)}/branches/${branchSegment(input.branch)}`, 'reading the branch', undefined, [404], input.signal);
    const sha = result.status === 404 ? null : (result.data?.commit?.sha ?? null);
    return sha && SHA_PATTERN.test(sha) ? sha : null;
  }

  /**
   * Pull request required, `aico/checks` required and up to date, enforced for admins, no force pushes or deletions.
   * Fails closed (A-13). Protection is written only when the branch has none or already requires `aico/checks` (applied
   * by the platform earlier): a user's own rules are never replaced (C-23, `target_branch_protected`).
   */
  async protectBranch(input: { name: string; branch: string; signal?: AbortSignal }): Promise<void> {
    await this.applyProtection(input, false);
  }

  /** `created`: main of a repository the platform created from the template (marker checked): its protection is ours. */
  private async applyProtection(input: { name: string; branch: string; signal?: AbortSignal }, created: boolean): Promise<void> {
    const route = `${this.route(input.name)}/branches/${branchSegment(input.branch)}/protection`;
    const refused = (error: unknown) =>
      error instanceof GitProviderError && !error.retryable && error.reason !== 'token_rejected'
        ? new GitProviderError('branch_protection_unavailable', `GitHub would not apply branch protection to ${input.branch}, so it is not used (A-13).`, false, null, null, {
            permission: error.permission,
          })
        : error;
    let current: { status: number; data: unknown } = { status: 404, data: null };
    if (!created) {
      try {
        current = await this.call<unknown>('GET', route, 'reading the branch protection', undefined, [404], input.signal);
      } catch (error) {
        // Reading protection needs Administration, like writing it: a refusal here is the same refusal (A-13).
        throw refused(error);
      }
    }
    if (current.status !== 404 && !requiredContexts(current.data).includes(CHECKS_STATUS_CONTEXT)) {
      throw new GitProviderError('provider_refused', `${input.branch} is protected by rules AI Company did not set; they are not replaced.`, false, null, 'target_branch_protected');
    }
    try {
      await this.call('PUT', route, `protecting ${input.branch}`, {
        required_status_checks: { strict: true, contexts: [CHECKS_STATUS_CONTEXT] },
        // Admins too, so the token owner cannot bypass protection: the branch moves only through the pull request merge
        // API once aico/checks passed (a created repository's template is pushed before this call).
        enforce_admins: true,
        required_pull_request_reviews: { required_approving_review_count: 0 },
        restrictions: null,
        allow_force_pushes: false,
        allow_deletions: false,
      }, [], input.signal);
    } catch (error) {
      throw refused(error);
    }
  }

  /**
   * ADR 0018 (REQ-18, C-11): resolves the repository by id (it must still be under this owner), reads the target head,
   * checks npm compatibility at that head from the root tree (lockfiles by existence, so a large package-lock.json is
   * fine) and `package.json` (at most 1 MB), protects the target branch and returns it with its capabilities.
   */
  async linkRepository(input: { githubRepositoryId: string; targetBranch: string; signal?: AbortSignal }): Promise<LinkedRepositoryInfo> {
    const signal = input.signal;
    const withSignal = signal ? { signal } : {};
    const resolved = await this.resolveRepository({ githubRepositoryId: input.githubRepositoryId, ...withSignal });
    if (!resolved || resolved.owner.toLowerCase() !== this.options.owner.toLowerCase()) {
      throw new GitProviderError('provider_not_found', 'GitHub no longer finds this repository under the connected owner.', false);
    }
    const head = await this.branchHead({ name: resolved.name, branch: input.targetBranch, ...withSignal });
    if (!head) throw new GitProviderError('target_branch_missing', `The branch ${input.targetBranch} does not exist on GitHub.`, false);
    const tree = await this.call<{ tree?: { path?: unknown; type?: unknown; size?: unknown }[] }>(
      'GET',
      `${this.route(resolved.name)}/git/trees/${head}`,
      'reading the repository files',
      undefined,
      [],
      signal,
    );
    const entries = Array.isArray(tree.data?.tree) ? tree.data.tree : [];
    const blob = (file: string) => entries.find((entry) => entry.path === file && entry.type === 'blob');
    const manifest = blob('package.json');
    let packageJson: string | null = null;
    if (manifest) {
      if (typeof manifest.size === 'number' && manifest.size > MAX_PACKAGE_JSON_BYTES) {
        // Over 1 MB: refused as unreadable without downloading it.
        packageJson = ' '.repeat(MAX_PACKAGE_JSON_BYTES + 1);
      } else {
        const file = await this.call<{ content?: unknown; encoding?: unknown }>(
          'GET',
          `${this.route(resolved.name)}/contents/package.json?ref=${head}`,
          'reading package.json',
          undefined,
          [404],
          signal,
        );
        const content = file.data?.content;
        // GitHub returns no inline content for large files: unreadable, like invalid JSON.
        packageJson = file.status === 404 ? null : typeof content === 'string' && file.data?.encoding === 'base64' ? Buffer.from(content, 'base64').toString('utf8') : '';
      }
    }
    const result = checkCompatibility({ packageJson, hasPackageLock: Boolean(blob('package-lock.json')), hasPnpmLock: Boolean(blob('pnpm-lock.yaml')), hasYarnLock: Boolean(blob('yarn.lock')) });
    if (!result.ok) {
      throw new GitProviderError('provider_refused', `The repository did not pass the compatibility check (${result.reason}).`, false, null, 'link_incompatible', {
        incompatibleReason: result.reason,
      });
    }
    await this.protectBranch({ name: resolved.name, branch: input.targetBranch, ...withSignal });
    return {
      name: resolved.name,
      defaultBranch: resolved.defaultBranch,
      targetBranch: input.targetBranch,
      externalUrl: resolved.externalUrl,
      mainSha: head,
      created: false,
      githubRepositoryId: input.githubRepositoryId,
      githubOwner: resolved.owner,
      capabilities: result.capabilities,
      scripts: result.scripts,
    };
  }

  async openPullRequest(input: { name: string; branch: string; title: string; body: string; baseBranch: string }): Promise<{ number: number; externalUrl: string | null }> {
    const result = await this.call<{ number?: number; html_url?: string }>('POST', `${this.route(input.name)}/pulls`, 'opening the pull request', {
      title: escapeForGitHub(input.title).slice(0, 250),
      head: input.branch,
      base: input.baseBranch,
      body: escapeForGitHub(input.body),
      maintainer_can_modify: false,
    });
    const number = result.data?.number;
    if (!Number.isInteger(number) || (number as number) < 1) throw new GitProviderError('provider_unavailable', 'GitHub returned no pull request number.', true);
    return { number: number as number, externalUrl: result.data?.html_url ?? null };
  }

  /** Replaces the body only (the check results became known), escaped exactly as at open. */
  async updatePullRequestBody(input: { name: string; number: number; body: string; signal?: AbortSignal }): Promise<void> {
    if (!Number.isInteger(input.number) || input.number < 1) throw new Error('Invalid pull request number.');
    await this.call('PATCH', `${this.route(input.name)}/pulls/${input.number}`, 'updating the pull request body', { body: escapeForGitHub(input.body) }, [], input.signal);
  }

  async publishStatus(input: { name: string; sha: string; state: CommitStatusState; description: string }): Promise<void> {
    if (!SHA_PATTERN.test(input.sha)) throw new Error('Invalid commit.');
    await this.call('POST', `${this.route(input.name)}/statuses/${input.sha}`, 'publishing the check status', {
      state: input.state,
      context: CHECKS_STATUS_CONTEXT,
      description: input.description.slice(0, 140),
    });
  }

  /**
   * Squash-merges through the API into the pull request's base (the target branch it was opened against), only if the
   * head is still `headSha` (409 otherwise).
   */
  async merge(input: { name: string; number: number; headSha: string; title: string; message: string; baseBranch?: string; workspace: GitWorkspace }): Promise<{ mergedSha: string }> {
    const result = await this.call<{ sha?: string; merged?: boolean }>(
      'PUT',
      `${this.route(input.name)}/pulls/${input.number}/merge`,
      'merging the pull request',
      // The message's sanitized subject is the squash commit's first line; the message carries only the body and
      // trailers (CR-5). The raw title is never sent: it can hold newlines or trailer-like lines (CR-15).
      { merge_method: 'squash', sha: input.headSha, commit_title: messageSubject(input.message) || 'Merge pull request', commit_message: messageBody(input.message) },
      [405, 409],
    );
    if (result.status === 405 || result.status === 409 || !result.data?.merged || !result.data.sha || !SHA_PATTERN.test(result.data.sha)) {
      throw new GitProviderError('provider_unavailable', 'GitHub did not merge the pull request (its head or the target branch changed); it will be retried.', true);
    }
    return { mergedSha: result.data.sha };
  }

  async mergedState(input: { name: string; number: number }): Promise<{ merged: boolean; mergedSha: string | null }> {
    const result = await this.call<{ merged?: boolean; merge_commit_sha?: string | null }>('GET', `${this.route(input.name)}/pulls/${input.number}`, 'reading the pull request');
    const merged = result.data?.merged === true;
    const sha = result.data?.merge_commit_sha ?? null;
    return { merged, mergedSha: merged && sha && SHA_PATTERN.test(sha) ? sha : null };
  }

  async deleteBranch(input: { name: string; branch: string }): Promise<void> {
    if (!/^task\/[a-z0-9][a-z0-9_-]{0,39}-[1-9][0-9]{0,3}$/.test(input.branch)) throw new Error('Invalid branch.');
    await this.call('DELETE', `${this.route(input.name)}/git/refs/heads/${input.branch}`, 'deleting the branch', undefined, [404, 422]);
  }

  async closePullRequest(input: { name: string; number: number }): Promise<void> {
    await this.call('PATCH', `${this.route(input.name)}/pulls/${input.number}`, 'closing the pull request', { state: 'closed' });
  }

  /**
   * Phase 6 (REQ-27, A-31, A-39): a lightweight tag through the refs API (Contents write). A 422 means it exists: the same
   * sha is reused, another sha is refused (not retryable).
   */
  async createTag(input: { name: string; tag: string; sha: string; signal?: AbortSignal }): Promise<{ created: boolean }> {
    if (!RELEASE_TAG_PATTERN.test(input.tag) || !SHA_PATTERN.test(input.sha)) throw new Error('Invalid tag or commit.');
    const route = this.route(input.name);
    const made = await this.call('POST', `${route}/git/refs`, 'creating the release tag', { ref: `refs/tags/${input.tag}`, sha: input.sha }, [422], input.signal);
    if (made.status !== 422) return { created: true };
    const existing = await this.call<{ object?: { sha?: string; type?: string } }>('GET', `${route}/git/ref/tags/${input.tag}`, 'reading the release tag', undefined, [404], input.signal);
    const sha = existing.status === 404 ? null : (existing.data?.object?.sha ?? null);
    if (sha === input.sha) return { created: false };
    if (sha === null) throw new GitProviderError('provider_unavailable', `GitHub refused to create the tag ${input.tag}.`, false);
    throw new GitProviderError('provider_refused', `The tag ${input.tag} already exists on GitHub at another commit.`, false, null, 'tag_conflict');
  }

  /**
   * Phase 6 (REQ-70, REQ-71): the release of a final tag; the body (the changelog only) is escaped like pull request text.
   * A 422 (it already exists) is followed by a lookup of the tag's release, which is reused.
   */
  async publishRelease(input: { name: string; tag: string; title: string; body: string; signal?: AbortSignal }): Promise<{ created: boolean; externalUrl: string | null }> {
    if (!RELEASE_TAG_PATTERN.test(input.tag)) throw new Error('Invalid tag.');
    const route = this.route(input.name);
    const made = await this.call<{ html_url?: string }>(
      'POST',
      `${route}/releases`,
      'publishing the release',
      { tag_name: input.tag, name: escapeForGitHub(input.title).slice(0, 200), body: escapeForGitHub(input.body), draft: false, prerelease: false },
      [422],
      input.signal,
    );
    if (made.status !== 422) return { created: true, externalUrl: made.data?.html_url ?? null };
    const existing = await this.call<{ html_url?: string }>('GET', `${route}/releases/tags/${input.tag}`, 'reading the release', undefined, [404], input.signal);
    if (existing.status === 404) throw new GitProviderError('provider_unavailable', `GitHub refused to publish the release ${input.tag}.`, false);
    return { created: false, externalUrl: existing.data?.html_url ?? null };
  }
}

/** A commit message's subject line, capped at GitHub's 250-character commit title. */
export function messageSubject(message: string): string {
  return (message.replace(/\r\n?/g, '\n').split('\n')[0] ?? '').trim().slice(0, 250);
}

/** A commit message without its subject line and the blank line after it. */
export function messageBody(message: string): string {
  const lines = message.replace(/\r\n?/g, '\n').split('\n');
  let start = 1;
  while (start < lines.length && lines[start]?.trim() === '') start++;
  return lines.slice(start).join('\n');
}
