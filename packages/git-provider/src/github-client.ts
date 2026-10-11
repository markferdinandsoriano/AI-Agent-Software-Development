/**
 * GitHub REST client for interactive calls (ADR 0018): verify a token, list repositories and branches, read a branch's
 * protection, create a branch. The API uses it; every pipeline write stays in the worker's GitHubGitProvider.
 *
 * - The base URL is fixed to https://api.github.com; `resolveGitHubApiUrl` honours GITHUB_API_URL under NODE_ENV=test
 *   only (no SSRF surface in other environments).
 * - Every request has a deadline (default 8 s, A-7).
 * - Owner, repository and branch path segments are validated, then `encodeURIComponent`-encoded.
 * - Errors carry fixed messages: never a GitHub response body, never the token.
 */

export const GITHUB_API_URL = 'https://api.github.com';
export const GITHUB_API_VERSION = '2022-11-28';
/** The token permissions the platform needs beyond Metadata (read): each is probed with a read (C-22). */
export const GITHUB_PERMISSIONS = ['administration', 'contents', 'pull_requests', 'statuses'] as const;
export type GitHubPermission = (typeof GITHUB_PERMISSIONS)[number];
export type GitHubOwnerType = 'User' | 'Organization';
/** The required status context the platform publishes and protects target branches with. */
export const AICO_CHECKS_CONTEXT = 'aico/checks';
export const GITHUB_PAGE_SIZE = 30;

export type GitHubFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

export type GitHubClientFailure =
  | 'token_rejected'
  | 'permission_missing'
  | 'not_found'
  | 'rate_limited'
  | 'unavailable'
  | 'branch_exists'
  | 'invalid_input'
  | 'rejected';

const MESSAGES: Record<GitHubClientFailure, string> = {
  token_rejected: 'GitHub rejected the token.',
  permission_missing: 'The token is missing a permission GitHub requires for this request.',
  not_found: 'GitHub could not find it, or the token cannot see it.',
  rate_limited: 'GitHub asked to slow down.',
  unavailable: 'GitHub did not answer in time or failed.',
  branch_exists: 'A branch with this name or a conflicting name already exists.',
  invalid_input: 'The owner, repository or branch name is not valid for GitHub.',
  rejected: 'GitHub rejected the request.',
};

/** A categorized GitHub failure with a fixed message (no response body, no token). */
export class GitHubClientError extends Error {
  readonly failure: GitHubClientFailure;
  readonly status: number | null;
  readonly retryAfterSeconds: number | null;
  readonly permission: GitHubPermission | null;
  constructor(failure: GitHubClientFailure, options: { status?: number | null; retryAfterSeconds?: number | null; permission?: GitHubPermission | null } = {}) {
    super(MESSAGES[failure]);
    this.name = 'GitHubClientError';
    this.failure = failure;
    this.status = options.status ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
    this.permission = options.permission ?? null;
  }
}

export interface GitHubClientOptions {
  token: string;
  apiUrl?: string;
  fetch?: GitHubFetch;
  /** Deadline of one request (default 8 s). */
  requestTimeoutMs?: number;
  userAgent?: string;
}

export interface GitHubRepository {
  /** GitHub's numeric id as a decimal string (stable across renames). */
  id: string;
  ownerLogin: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  htmlUrl: string;
}

export interface GitHubBranch {
  name: string;
  sha: string;
  protected: boolean;
  /**
   * The required status check contexts GitHub reported inline with the branch (`protection.required_status_checks`);
   * null when it reported none (unprotected, or not visible to the token: read them with `requiredStatusChecks`).
   */
  requiredChecks: string[] | null;
}

/**
 * C-23, S2: `none`, `platform` (protection exactly as the platform applies it) or `other` (any rule the platform didn't
 * set: another required check, required approvals, code owners, push restrictions, bypass allowances, linear history,
 * signatures, conversation resolution, a lock). The platform never replaces `other` protection.
 */
export type BranchProtectionKind = 'none' | 'platform' | 'other';
export function protectionKindOf(isProtected: boolean, protection: unknown): BranchProtectionKind {
  if (!isProtected || protection === null || protection === undefined) return 'none';
  return isPlatformProtection(protection) ? 'platform' : 'other';
}

const EXTRA_RULE_FLAGS = ['required_linear_history', 'required_conversation_resolution', 'lock_branch', 'required_signatures', 'block_creations'] as const;

function hasEntries(value: unknown): boolean {
  const object = record(value);
  if (!object) return false;
  return Object.values(object).some((entry) => (Array.isArray(entry) ? entry.length > 0 : false));
}

/**
 * S2: a branch protection (GET /branches/{b}/protection) counts as the platform's only when its required status checks
 * are exactly `aico/checks` and it has no rule beyond the platform's: no push restrictions, no required approvals, code
 * owner or last-push review, no review bypass allowances, and none of the extra rule flags.
 */
export function isPlatformProtection(value: unknown): boolean {
  const protection = record(value);
  if (!protection) return false;
  const checks = checksOf(protection.required_status_checks);
  if (!checks || checks.length !== 1 || checks[0] !== AICO_CHECKS_CONTEXT) return false;
  if (record(protection.restrictions)) return false;
  const reviews = record(protection.required_pull_request_reviews);
  if (reviews) {
    if (Number(reviews.required_approving_review_count ?? 0) !== 0) return false;
    if (reviews.require_code_owner_reviews === true || reviews.require_last_push_approval === true) return false;
    if (hasEntries(reviews.bypass_pull_request_allowances)) return false;
  }
  return EXTRA_RULE_FLAGS.every((flag) => record(protection[flag])?.enabled !== true);
}

function checksOf(value: unknown): string[] | null {
  const checks = record(value);
  if (!checks) return null;
  const contexts = Array.isArray(checks.contexts) ? checks.contexts.filter((c): c is string => typeof c === 'string') : [];
  const named = Array.isArray(checks.checks) ? checks.checks.map((c) => record(c)?.context).filter((c): c is string => typeof c === 'string') : [];
  return [...new Set([...contexts, ...named])];
}

export interface GitHubPage<T> {
  items: T[];
  hasNext: boolean;
}

export type GitHubVerification =
  | { ok: true; ownerLogin: string; ownerType: GitHubOwnerType; tokenLogin: string; tokenExpiresAt: Date | null }
  | { ok: false; reason: 'token_rejected' }
  | { ok: false; reason: 'owner_not_found' | 'not_token_user'; tokenExpiresAt: Date | null }
  | { ok: false; reason: 'permission_missing'; permission: GitHubPermission; ownerLogin: string; ownerType: GitHubOwnerType; tokenExpiresAt: Date | null };

export const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
export const GITHUB_REPOSITORY_NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;

function segment(value: string, kind: 'owner' | 'repo' | 'branch' | 'sha'): string {
  const valid =
    kind === 'owner'
      ? GITHUB_OWNER_PATTERN.test(value)
      : kind === 'repo'
        ? GITHUB_REPOSITORY_NAME_PATTERN.test(value) && value !== '.' && value !== '..'
        : kind === 'sha'
          ? SHA.test(value)
          : value.length > 0 && value.length <= 255 && ![...value].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);
  if (!valid) throw new GitHubClientError('invalid_input');
  return encodeURIComponent(value);
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
function text(value: unknown): string {
  if (typeof value !== 'string') throw new GitHubClientError('unavailable');
  return value;
}

/**
 * `github-authentication-token-expiration`: `2026-12-01 00:00:00 UTC` (or with a `+hhmm` offset). Null when absent or
 * unreadable (no expiry).
 */
export function parseTokenExpiration(header: string | null): Date | null {
  if (!header) return null;
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*(UTC|Z|[+-]\d{2}:?\d{2})?$/.exec(header.trim());
  if (!match) return null;
  const zone = !match[3] || match[3] === 'UTC' || match[3] === 'Z' ? 'Z' : `${match[3].slice(0, 3)}:${match[3].slice(-2)}`;
  const date = new Date(`${match[1]}T${match[2]}${zone}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function hasNextPage(link: string | null): boolean {
  return link !== null && /rel="next"/.test(link);
}

const PERMISSION_NAMES: Record<string, GitHubPermission> = {
  administration: 'administration',
  contents: 'contents',
  pull_requests: 'pull_requests',
  statuses: 'statuses',
};

/** `x-accepted-github-permissions: contents=read; administration=read` → the first permission the platform knows. */
function acceptedPermission(header: string | null): GitHubPermission | null {
  if (!header) return null;
  for (const part of header.split(/[;,]/)) {
    const name = part.split('=')[0]?.trim().toLowerCase() ?? '';
    if (PERMISSION_NAMES[name]) return PERMISSION_NAMES[name];
  }
  return null;
}

/** Fails closed outside tests: GITHUB_API_URL is a test-only override (fake GitHub server). */
export function resolveGitHubApiUrl(env: { NODE_ENV?: string; GITHUB_API_URL?: string }): string {
  if (env.GITHUB_API_URL === undefined || env.GITHUB_API_URL === '') return GITHUB_API_URL;
  if (env.NODE_ENV !== 'test') throw new Error('GITHUB_API_URL is honoured only when NODE_ENV=test.');
  const url = new URL(env.GITHUB_API_URL);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('GITHUB_API_URL must be an http(s) URL.');
  return url.toString().replace(/\/$/, '');
}

export class GitHubClient {
  /** A true private field: the token never appears when the client is logged or serialized. */
  readonly #token: string;
  private readonly apiUrl: string;
  private readonly fetchImpl: GitHubFetch;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(options: GitHubClientOptions) {
    if (!options.token) throw new Error('A GitHub token is required.');
    this.#token = options.token;
    this.apiUrl = (options.apiUrl ?? GITHUB_API_URL).replace(/\/$/, '');
    this.fetchImpl = options.fetch ?? (globalThis.fetch as unknown as GitHubFetch);
    this.timeoutMs = options.requestTimeoutMs ?? 8_000;
    this.userAgent = options.userAgent ?? 'ai-company';
  }

  toJSON(): Record<string, string> {
    return { apiUrl: this.apiUrl };
  }

  private failure(status: number, headers: { get(name: string): string | null }): never {
    const retryAfterHeader = Number(headers.get('retry-after') ?? '');
    const resetHeader = Number(headers.get('x-ratelimit-reset') ?? '');
    const remaining = headers.get('x-ratelimit-remaining');
    // A secondary rate limit is a 403 with retry-after (edge case 26): never a missing permission.
    if (status === 429 || (status === 403 && (remaining === '0' || (Number.isFinite(retryAfterHeader) && retryAfterHeader > 0)))) {
      const retryAfterSeconds =
        Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
          ? Math.ceil(retryAfterHeader)
          : Number.isFinite(resetHeader) && resetHeader > 0
            ? Math.max(1, Math.ceil(resetHeader - Date.now() / 1000))
            : 60;
      throw new GitHubClientError('rate_limited', { status, retryAfterSeconds });
    }
    if (status === 401) throw new GitHubClientError('token_rejected', { status });
    if (status === 403) throw new GitHubClientError('permission_missing', { status, permission: acceptedPermission(headers.get('x-accepted-github-permissions')) });
    if (status === 404) throw new GitHubClientError('not_found', { status });
    if (status >= 500) throw new GitHubClientError('unavailable', { status });
    throw new GitHubClientError('rejected', { status });
  }

  private async request(
    method: string,
    route: string,
    options: { body?: unknown; ok?: number[] } = {},
  ): Promise<{ status: number; headers: { get(name: string): string | null }; data: unknown }> {
    let response;
    try {
      response = await this.fetchImpl(`${this.apiUrl}${route}`, {
        method,
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.#token}`,
          'x-github-api-version': GITHUB_API_VERSION,
          'user-agent': this.userAgent,
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch {
      throw new GitHubClientError('unavailable');
    }
    if ((response.status >= 200 && response.status < 300) || options.ok?.includes(response.status)) {
      const data = response.status === 204 || response.status >= 300 ? null : await response.json().catch(() => null);
      return { status: response.status, headers: response.headers, data };
    }
    return this.failure(response.status, response.headers);
  }

  private toRepository(value: unknown): GitHubRepository {
    const row = record(value);
    const owner = record(row?.owner);
    const id = row?.id;
    if (!row || !owner || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw new GitHubClientError('unavailable');
    return {
      id: String(id),
      ownerLogin: text(owner.login),
      name: text(row.name),
      fullName: text(row.full_name),
      defaultBranch: text(row.default_branch),
      private: row.private === true,
      htmlUrl: text(row.html_url),
    };
  }

  private toBranch(value: unknown): GitHubBranch {
    const row = record(value);
    const commit = record(row?.commit);
    const sha = commit?.sha;
    if (!row || typeof sha !== 'string' || !SHA.test(sha)) throw new GitHubClientError('unavailable');
    return { name: text(row.name), sha, protected: row.protected === true, requiredChecks: checksOf(record(row.protection)?.required_status_checks) };
  }

  /** The token's user and its expiry (`github-authentication-token-expiration`). */
  async authenticatedUser(): Promise<{ login: string; tokenExpiresAt: Date | null }> {
    const { data, headers } = await this.request('GET', '/user');
    return { login: text(record(data)?.login), tokenExpiresAt: parseTokenExpiration(headers.get('github-authentication-token-expiration')) };
  }

  /** The owner's canonical login and type; null when GitHub has no such user or organization. */
  async owner(login: string): Promise<{ login: string; type: GitHubOwnerType } | null> {
    const { status, data } = await this.request('GET', `/users/${segment(login, 'owner')}`, { ok: [404] });
    if (status === 404) return null;
    const row = record(data);
    const type = row?.type;
    return { login: text(row?.login), type: type === 'Organization' ? 'Organization' : 'User' };
  }

  /** Repositories under the owner the token reaches, 30 per page (`page` from 1). */
  async listRepositories(owner: string, ownerType: GitHubOwnerType, page: number, perPage = GITHUB_PAGE_SIZE): Promise<GitHubPage<GitHubRepository>> {
    const query = `per_page=${perPage}&page=${page}&sort=full_name`;
    const route = ownerType === 'Organization' ? `/orgs/${segment(owner, 'owner')}/repos?type=all&${query}` : `/user/repos?affiliation=owner&${query}`;
    const { data, headers } = await this.request('GET', route);
    if (!Array.isArray(data)) throw new GitHubClientError('unavailable');
    return { items: data.map((item) => this.toRepository(item)), hasNext: hasNextPage(headers.get('link')) };
  }

  /** A repository by GitHub id (stable across renames and transfers); null when gone or not visible to the token. */
  async repositoryById(id: string): Promise<GitHubRepository | null> {
    if (!/^[1-9][0-9]{0,18}$/.test(id)) throw new GitHubClientError('invalid_input');
    const { status, data } = await this.request('GET', `/repositories/${id}`, { ok: [404] });
    return status === 404 ? null : this.toRepository(data);
  }

  async listBranches(owner: string, repo: string, page: number, perPage = GITHUB_PAGE_SIZE): Promise<GitHubPage<GitHubBranch>> {
    const { data, headers } = await this.request('GET', `/repos/${segment(owner, 'owner')}/${segment(repo, 'repo')}/branches?per_page=${perPage}&page=${page}`);
    if (!Array.isArray(data)) throw new GitHubClientError('unavailable');
    return { items: data.map((item) => this.toBranch(item)), hasNext: hasNextPage(headers.get('link')) };
  }

  /**
   * The protection kind of a branch (C-23, S2). Unprotected: no call. Protected with inline checks other than exactly
   * `aico/checks`: `other` without a call. Otherwise the full protection is read (needs Administration read).
   */
  async protectionKind(owner: string, repo: string, branch: GitHubBranch): Promise<BranchProtectionKind> {
    if (!branch.protected) return 'none';
    if (branch.requiredChecks !== null && (branch.requiredChecks.length !== 1 || branch.requiredChecks[0] !== AICO_CHECKS_CONTEXT)) return 'other';
    return protectionKindOf(true, await this.branchProtection(owner, repo, branch.name));
  }

  /** A branch and its head; null when it does not exist. */
  async branch(owner: string, repo: string, branch: string): Promise<GitHubBranch | null> {
    const { status, data } = await this.request('GET', `/repos/${segment(owner, 'owner')}/${segment(repo, 'repo')}/branches/${segment(branch, 'branch')}`, { ok: [404] });
    return status === 404 ? null : this.toBranch(data);
  }

  /** A branch's full protection object; null when the branch has no protection. Needs Administration (read). */
  async branchProtection(owner: string, repo: string, branch: string): Promise<Record<string, unknown> | null> {
    const { status, data } = await this.request('GET', `/repos/${segment(owner, 'owner')}/${segment(repo, 'repo')}/branches/${segment(branch, 'branch')}/protection`, { ok: [404] });
    if (status === 404) return null;
    return record(data) ?? {};
  }

  /** The full sha of a commit; null when the repository has no such commit. */
  async commit(owner: string, repo: string, sha: string): Promise<string | null> {
    const { status, data } = await this.request('GET', `/repos/${segment(owner, 'owner')}/${segment(repo, 'repo')}/commits/${segment(sha, 'sha')}`, { ok: [404, 422] });
    if (status === 404 || status === 422) return null;
    const found = record(data)?.sha;
    return typeof found === 'string' && SHA.test(found) ? found : null;
  }

  /** Creates `refs/heads/<name>` at `sha`; an existing (or conflicting) name is `branch_exists`. */
  async createBranch(owner: string, repo: string, name: string, sha: string): Promise<void> {
    segment(name, 'branch');
    segment(sha, 'sha');
    const { status } = await this.request('POST', `/repos/${segment(owner, 'owner')}/${segment(repo, 'repo')}/git/refs`, { body: { ref: `refs/heads/${name}`, sha }, ok: [422] });
    if (status === 422) throw new GitHubClientError('branch_exists', { status });
  }

  /**
   * Fine-grained tokens can't list their permissions, so read access is probed per permission on one reachable
   * repository (C-22): Administration (branch protection), Contents, Pull requests, Commit statuses. A 403 that is not
   * a rate limit means the permission is missing. Null when nothing is missing or no repository is reachable.
   */
  async missingPermission(owner: string, ownerType: GitHubOwnerType): Promise<GitHubPermission | null> {
    const first = (await this.listRepositories(owner, ownerType, 1, 1)).items[0];
    if (!first) return null;
    const base = `/repos/${segment(first.ownerLogin, 'owner')}/${segment(first.name, 'repo')}`;
    const branch = segment(first.defaultBranch, 'branch');
    const probes: [GitHubPermission, string][] = [
      ['administration', `${base}/branches/${branch}/protection`],
      ['contents', `${base}/contents/`],
      ['pull_requests', `${base}/pulls?per_page=1&state=all`],
      ['statuses', `${base}/commits/${branch}/statuses?per_page=1`],
    ];
    const results = await Promise.all(
      probes.map(async ([permission, route]) => {
        try {
          // 404 (no protection, empty repository), 409 (empty repository) and 422 (no such ref) still prove access.
          await this.request('GET', route, { ok: [404, 409, 422] });
          return null;
        } catch (error) {
          if (error instanceof GitHubClientError && error.failure === 'permission_missing') return permission;
          throw error;
        }
      }),
    );
    return results.find((permission) => permission !== null) ?? null;
  }

  /**
   * Verification before a connection is stored or re-checked (REQ-3): the token's user and expiry, the owner (canonical
   * login and type; a User owner must be the token's user), then the permission probe. Rate limits and outages throw.
   */
  async verify(owner: string): Promise<GitHubVerification> {
    let user;
    try {
      user = await this.authenticatedUser();
    } catch (error) {
      if (error instanceof GitHubClientError && error.failure === 'token_rejected') return { ok: false, reason: 'token_rejected' };
      throw error;
    }
    const found = await this.owner(owner);
    if (!found) return { ok: false, reason: 'owner_not_found', tokenExpiresAt: user.tokenExpiresAt };
    if (found.type === 'User' && found.login.toLowerCase() !== user.login.toLowerCase()) {
      return { ok: false, reason: 'not_token_user', tokenExpiresAt: user.tokenExpiresAt };
    }
    const missing = await this.missingPermission(found.login, found.type);
    if (missing) return { ok: false, reason: 'permission_missing', permission: missing, ownerLogin: found.login, ownerType: found.type, tokenExpiresAt: user.tokenExpiresAt };
    return { ok: true, ownerLogin: found.login, ownerType: found.type, tokenLogin: user.login, tokenExpiresAt: user.tokenExpiresAt };
  }
}
