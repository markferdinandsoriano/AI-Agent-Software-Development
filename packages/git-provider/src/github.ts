import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, SHA_PATTERN } from './git.ts';
import { CHECKS_STATUS_CONTEXT, type CommitStatusState, type GitProvider, GitProviderError, RELEASE_TAG_PATTERN, type RepositoryInfo } from './provider.ts';
import { escapeForGitHub } from './pr-body.ts';
import { createTemplateCommit, TEMPLATE_MARKER_PATH, templateDir as defaultTemplateDir } from './template.ts';
import type { GitWorkspace } from './workspace.ts';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface GitHubProviderOptions {
  /** Fine-grained token (GITHUB_TOKEN), read from the worker's environment only. Never logged or stored. */
  token: string;
  /** User or organization that owns the project repositories (GITHUB_OWNER). */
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
}

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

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
 * The `github` driver (ADR 0011): a repository per project under the owner, created from the template, `main`
 * protected (pull request required, status `aico/checks` required), commit statuses published by the orchestrator and
 * merges through the REST API. Provisioning fails closed when protection cannot be applied (A-13).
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

  constructor(options: GitHubProviderOptions) {
    if (!options.token) throw new Error('The github provider needs GITHUB_TOKEN.');
    const { token, ...rest } = options;
    this.#token = token;
    this.options = rest;
    if (!OWNER_PATTERN.test(options.owner)) throw new Error('GITHUB_OWNER is not a valid GitHub user or organization name.');
    this.apiUrl = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
    this.gitHost = options.gitHost ?? 'github.com';
    this.fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.templateDir = options.templateDir ?? defaultTemplateDir();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  remoteUrl(name: string): string {
    if (!NAME_PATTERN.test(name)) throw new Error('Invalid repository name.');
    // No credentials in the URL: they travel in an http.extraHeader set through the environment.
    return `https://${this.gitHost}/${this.options.owner}/${name}.git`;
  }

  /** `http.<url>.extraHeader` through GIT_CONFIG_COUNT/KEY/VALUE: never in argv, the remote URL or .git/config (REQ-17). */
  gitAuthEnv(): Record<string, string> {
    const basic = Buffer.from(`x-access-token:${this.#token}`, 'utf8').toString('base64');
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.https://${this.gitHost}/.extraheader`,
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    };
  }

  /**
   * Maps a failed status to a user-safe, categorized error (REQ-25). The response body is never read into the error:
   * it could echo request data.
   */
  private fail(status: number, headers: { get(name: string): string | null } | null, what: string): never {
    const retryAfter = Number(headers?.get('retry-after') ?? '') || null;
    const rateLimited = status === 429 || (status === 403 && (retryAfter !== null || headers?.get('x-ratelimit-remaining') === '0'));
    if (rateLimited) throw new GitProviderError('provider_unavailable', `GitHub asked to slow down while ${what}.`, true, retryAfter);
    if (status >= 500) throw new GitProviderError('provider_unavailable', `GitHub failed while ${what} (status ${status}).`, true);
    if (status === 401 || status === 403) throw new GitProviderError('provider_refused', `GitHub refused the worker's token while ${what}.`, false);
    if (status === 404) throw new GitProviderError('provider_not_found', `GitHub could not find the repository or owner while ${what}.`, false);
    throw new GitProviderError('provider_unavailable', `GitHub rejected the request while ${what} (status ${status}).`, false);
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
    return this.fail(response.status, response.headers, what);
  }

  async ensureRepository(input: { projectId: string; projectName: string; signal?: AbortSignal }): Promise<RepositoryInfo> {
    const name = githubRepositoryName(input.projectName, input.projectId);
    const owner = this.options.owner;
    const signal = input.signal;
    const existing = await this.call<{ html_url?: string; default_branch?: string }>('GET', `/repos/${owner}/${name}`, 'looking up the repository', undefined, [404], signal);
    let created = false;
    let htmlUrl = existing.data?.html_url ?? `https://${this.gitHost}/${owner}/${name}`;
    if (existing.status === 404) {
      const account = await this.call<{ type?: string }>('GET', `/users/${owner}`, 'looking up the owner', undefined, [], signal);
      const route = account.data?.type === 'Organization' ? `/orgs/${owner}/repos` : '/user/repos';
      const made = await this.call<{ html_url?: string }>('POST', route, 'creating the repository', {
        name,
        private: this.options.privateRepositories ?? true,
        auto_init: false,
        has_wiki: false,
        description: `AI Company project ${input.projectId}`,
      }, [], signal);
      htmlUrl = made.data?.html_url ?? htmlUrl;
      created = true;
    }
    let mainSha = await this.branchSha(name, 'main', signal);
    if (mainSha && !created) {
      // Adopt only a repository created from the template (S-L5).
      const marker = await this.call('GET', `/repos/${owner}/${name}/contents/${TEMPLATE_MARKER_PATH}?ref=main`, 'checking the template marker', undefined, [404], signal);
      if (marker.status === 404) {
        throw new GitProviderError('repository_not_adopted', 'A GitHub repository with this name already exists and was not created by AI Company (no template marker); it is not used.', false);
      }
    }
    if (!mainSha) {
      // Push the template as main (protection is not applied yet, so this is the only direct push to main).
      const scratch = await mkdtemp(path.join(tmpdir(), 'aico-github-template-'));
      try {
        await git(['init', '--quiet', '--bare'], { gitDir: scratch });
        const commit = await createTemplateCommit({ gitDir: scratch, templateDir: this.templateDir });
        await git(['push', '--quiet', '--no-verify', this.remoteUrl(name), `${commit}:refs/heads/main`], {
          gitDir: scratch,
          protocol: 'https',
          env: this.gitAuthEnv(),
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
    await this.protectMain(name, signal);
    return { name, defaultBranch: 'main', externalUrl: htmlUrl, mainSha, created };
  }

  private async branchSha(name: string, branch: string, signal?: AbortSignal): Promise<string | null> {
    const result = await this.call<{ commit?: { sha?: string } }>('GET', `/repos/${this.options.owner}/${name}/branches/${branch}`, 'reading the default branch', undefined, [404], signal);
    const sha = result.status === 404 ? null : (result.data?.commit?.sha ?? null);
    return sha && SHA_PATTERN.test(sha) ? sha : null;
  }

  /** Pull request required, `aico/checks` required and up to date, enforced for admins. Fails closed (A-13). */
  private async protectMain(name: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.call('PUT', `/repos/${this.options.owner}/${name}/branches/main/protection`, 'protecting main', {
        required_status_checks: { strict: true, contexts: [CHECKS_STATUS_CONTEXT] },
        // Admins too, so the token owner cannot bypass protection: the template is pushed before this call, and main
        // moves afterwards only through the pull request merge API once aico/checks passed.
        enforce_admins: true,
        required_pull_request_reviews: { required_approving_review_count: 0 },
        restrictions: null,
        allow_force_pushes: false,
        allow_deletions: false,
      }, [], signal);
    } catch (error) {
      if (error instanceof GitProviderError && !error.retryable) {
        throw new GitProviderError(
          'branch_protection_unavailable',
          'GitHub would not apply branch protection to main, so the repository is not used (A-13).',
          false,
        );
      }
      throw error;
    }
  }

  async openPullRequest(input: { name: string; branch: string; title: string; body: string; defaultBranch: string }): Promise<{ number: number; externalUrl: string | null }> {
    const result = await this.call<{ number?: number; html_url?: string }>('POST', `/repos/${this.options.owner}/${input.name}/pulls`, 'opening the pull request', {
      title: escapeForGitHub(input.title).slice(0, 250),
      head: input.branch,
      base: input.defaultBranch,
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
    await this.call('PATCH', `/repos/${this.options.owner}/${input.name}/pulls/${input.number}`, 'updating the pull request body', { body: escapeForGitHub(input.body) }, [], input.signal);
  }

  async publishStatus(input: { name: string; sha: string; state: CommitStatusState; description: string }): Promise<void> {
    if (!SHA_PATTERN.test(input.sha)) throw new Error('Invalid commit.');
    await this.call('POST', `/repos/${this.options.owner}/${input.name}/statuses/${input.sha}`, 'publishing the check status', {
      state: input.state,
      context: CHECKS_STATUS_CONTEXT,
      description: input.description.slice(0, 140),
    });
  }

  /** Squash-merges through the API, only if the head is still `headSha` (409 otherwise). */
  async merge(input: { name: string; number: number; headSha: string; title: string; message: string; workspace: GitWorkspace }): Promise<{ mergedSha: string }> {
    const result = await this.call<{ sha?: string; merged?: boolean }>(
      'PUT',
      `/repos/${this.options.owner}/${input.name}/pulls/${input.number}/merge`,
      'merging the pull request',
      // The message's sanitized subject is the squash commit's first line; the message carries only the body and
      // trailers (CR-5). The raw title is never sent: it can hold newlines or trailer-like lines (CR-15).
      { merge_method: 'squash', sha: input.headSha, commit_title: messageSubject(input.message) || 'Merge pull request', commit_message: messageBody(input.message) },
      [405, 409],
    );
    if (result.status === 405 || result.status === 409 || !result.data?.merged || !result.data.sha || !SHA_PATTERN.test(result.data.sha)) {
      throw new GitProviderError('provider_unavailable', 'GitHub did not merge the pull request (its head or main changed); it will be retried.', true);
    }
    return { mergedSha: result.data.sha };
  }

  async mergedState(input: { name: string; number: number }): Promise<{ merged: boolean; mergedSha: string | null }> {
    const result = await this.call<{ merged?: boolean; merge_commit_sha?: string | null }>('GET', `/repos/${this.options.owner}/${input.name}/pulls/${input.number}`, 'reading the pull request');
    const merged = result.data?.merged === true;
    const sha = result.data?.merge_commit_sha ?? null;
    return { merged, mergedSha: merged && sha && SHA_PATTERN.test(sha) ? sha : null };
  }

  async deleteBranch(input: { name: string; branch: string }): Promise<void> {
    if (!/^task\/[a-z0-9][a-z0-9_-]{0,39}-[1-9][0-9]{0,3}$/.test(input.branch)) throw new Error('Invalid branch.');
    await this.call('DELETE', `/repos/${this.options.owner}/${input.name}/git/refs/heads/${input.branch}`, 'deleting the branch', undefined, [404, 422]);
  }

  async closePullRequest(input: { name: string; number: number }): Promise<void> {
    await this.call('PATCH', `/repos/${this.options.owner}/${input.name}/pulls/${input.number}`, 'closing the pull request', { state: 'closed' });
  }

  /**
   * Phase 6 (REQ-27, A-31, A-39): a lightweight tag through the refs API (Contents write). A 422 means it exists: the same
   * sha is reused, another sha is refused (not retryable).
   */
  async createTag(input: { name: string; tag: string; sha: string; signal?: AbortSignal }): Promise<{ created: boolean }> {
    if (!RELEASE_TAG_PATTERN.test(input.tag) || !SHA_PATTERN.test(input.sha)) throw new Error('Invalid tag or commit.');
    const route = `/repos/${this.options.owner}/${input.name}`;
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
    const route = `/repos/${this.options.owner}/${input.name}`;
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
