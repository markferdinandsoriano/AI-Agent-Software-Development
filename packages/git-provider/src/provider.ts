import type { CheckCapabilities, IncompatibleReason } from './compatibility.ts';
import type { GitProtocol } from './git.ts';
import type { GitHubPermission } from './github-client.ts';
import type { GitWorkspace } from './workspace.ts';

/**
 * Why a provider call failed, for the run's `failureDetail` (mirrors RUN_FAILURE_DETAILS in @aico/shared). Messages
 * are user-safe: no token, no response body, no local path.
 */
export type GitProviderFailure =
  | 'provider_unavailable'
  | 'provider_refused'
  | 'provider_not_found'
  | 'branch_protection_unavailable'
  /** A same-named repository exists without the template marker (S-L5): never adopted. */
  | 'repository_not_adopted'
  /** ADR 0020: the repository's target branch does not exist on the remote (a fetch, a link or a retarget). */
  | 'target_branch_missing';

/**
 * A finer reason inside a failure, for callers that must tell refusals apart (the run's `failureDetail` stays the
 * failure unless the caller maps the reason). `tag_conflict`: createTag found the tag already at another commit (a
 * `provider_refused`, not retryable). ADR 0020 (C-16, C-18, C-23):
 * - `token_rejected`: GitHub answered 401 (the connection's token is revoked or expired);
 * - `permission_missing`: GitHub answered 403 for a missing token permission (`permission` names it when known);
 * - `branch_exists`: a task branch already exists on the remote and this run did not create it (never overwritten);
 * - `target_branch_protected`: the branch carries protection the platform did not set (never replaced);
 * - `link_incompatible`: the linked repository failed its npm compatibility check (`incompatibleReason`).
 */
export type GitProviderFailureReason = 'tag_conflict' | 'token_rejected' | 'permission_missing' | 'branch_exists' | 'target_branch_protected' | 'link_incompatible';

export class GitProviderError extends Error {
  constructor(
    readonly failure: GitProviderFailure,
    message: string,
    readonly retryable: boolean,
    /** Seconds the provider asked us to wait (rate limits). */
    readonly retryAfterSeconds: number | null = null,
    /** Set only where a caller must distinguish this refusal from others. */
    readonly reason: GitProviderFailureReason | null = null,
    readonly extra: { permission?: GitHubPermission | null; incompatibleReason?: IncompatibleReason | null } = {},
  ) {
    super(message);
    this.name = 'GitProviderError';
  }

  /** `permission_missing`: the token permission GitHub named (x-accepted-github-permissions), when known. */
  get permission(): GitHubPermission | null {
    return this.extra.permission ?? null;
  }

  /** `link_incompatible`: which compatibility rule failed. */
  get incompatibleReason(): IncompatibleReason | null {
    return this.extra.incompatibleReason ?? null;
  }
}

export interface RepositoryInfo {
  name: string;
  /** The provider's default branch (display only, ADR 0020); `main` for created repositories. */
  defaultBranch: string;
  /** The branch agents work against (ADR 0020); `main` for created repositories. */
  targetBranch: string;
  externalUrl: string | null;
  /** The target branch's commit after provisioning. */
  mainSha: string;
  /** False when an existing repository was adopted (idempotent provisioning after a crash, A-8). */
  created: boolean;
  /** GitHub only: the repository's numeric id (stable across renames) and its owner's login (REQ-35); null for local. */
  githubRepositoryId: string | null;
  githubOwner: string | null;
}

/** A linked repository after its check (ADR 0020): the optional steps it has scripts for, and its root scripts. */
export interface LinkedRepositoryInfo extends RepositoryInfo {
  capabilities: CheckCapabilities;
  /** The root package.json `scripts` (names and commands), for the agents' linked-repository description (REQ-32). */
  scripts: Record<string, string>;
}

/** Where a GitHub repository is now (resolved by its id: renames and transfers are followed, REQ-35). */
export interface ResolvedRepository {
  name: string;
  owner: string;
  defaultBranch: string;
  externalUrl: string | null;
}

export type CommitStatusState = 'pending' | 'success' | 'failure' | 'error';

/** The commit status context the GitHub driver requires on the target branch (branch protection). */
export const CHECKS_STATUS_CONTEXT = 'aico/checks';

/**
 * Where the project's code lives (ADR 0011). The worker alone uses it; the API reads repository state from the database.
 * Git itself runs through `GitWorkspace` (argument arrays, hardened config) with the provider's remote URL and auth env.
 */
export interface GitProvider {
  readonly kind: 'local' | 'github';
  readonly protocol: GitProtocol;
  /** GitHub: the owner the provider acts for (recorded as a created repository's `githubOwner`, C-17). */
  readonly owner?: string;
  /**
   * Creates the project's repository from the template, or adopts it when it already exists (`created` repositories
   * only: never called for a linked one, C-8). `githubRepositoryId`, when recorded, finds it again after a rename.
   */
  ensureRepository(input: { projectId: string; projectName: string; githubRepositoryId?: string | null; signal?: AbortSignal }): Promise<RepositoryInfo>;
  /**
   * ADR 0020 (REQ-18): checks an existing repository picked by its GitHub id (owner must be this provider's; npm
   * compatibility at the target head), protects the target branch and returns it with its capabilities. Local: refused.
   */
  linkRepository(input: { githubRepositoryId: string; targetBranch: string; signal?: AbortSignal }): Promise<LinkedRepositoryInfo>;
  /**
   * Requires a pull request and `aico/checks` on `branch` (enforced for admins, no force pushes or deletions). Refuses
   * (`target_branch_protected`) to replace protection the platform did not set (C-23). Local: `main` only (the hook).
   */
  protectBranch(input: { name: string; branch: string; signal?: AbortSignal }): Promise<void>;
  /** A branch's head commit; null when the branch does not exist. */
  branchHead(input: { name: string; branch: string; signal?: AbortSignal }): Promise<string | null>;
  /** GitHub: where the repository with this id lives now (null when gone or not visible to the token). Local: null. */
  resolveRepository(input: { githubRepositoryId: string; signal?: AbortSignal }): Promise<ResolvedRepository | null>;
  remoteUrl(name: string): string;
  /** Environment that authenticates git to the remote (never argv, URL or config files). */
  gitAuthEnv(): Record<string, string>;
  /** Opens the pull request. `number` is null when the caller assigns it (local: a database row). */
  openPullRequest(input: { name: string; branch: string; title: string; body: string; baseBranch: string }): Promise<{ number: number | null; externalUrl: string | null }>;
  /**
   * Replaces the pull request's body once its check results are known, rendered as at open (GitHub: the body is
   * escaped the same way; local: nothing, the database row holds the body).
   */
  updatePullRequestBody(input: { name: string; number: number; body: string; signal?: AbortSignal }): Promise<void>;
  /** Publishes the check result on a commit (GitHub commit status `aico/checks`; local: nothing). */
  publishStatus(input: { name: string; sha: string; state: CommitStatusState; description: string }): Promise<void>;
  /**
   * Updates the target branch `baseBranch` to `squashSha`, only if it is still `expectedMainSha` (local: compare-and-swap
   * with update-ref on main; GitHub: the merge API with `sha = headSha`, which GitHub squashes into the pull request's
   * base). Returns the new target-branch commit.
   */
  merge(input: {
    name: string;
    number: number;
    headSha: string;
    squashSha: string;
    expectedMainSha: string;
    title: string;
    message: string;
    baseBranch: string;
    workspace: GitWorkspace;
  }): Promise<{ mergedSha: string }>;
  /** Whether the pull request is already merged on the provider (GitHub crash recovery); local: always null. */
  mergedState(input: { name: string; number: number }): Promise<{ merged: boolean; mergedSha: string | null } | null>;
  /** Best effort; local: nothing (the row is the pull request). */
  closePullRequest(input: { name: string; number: number }): Promise<void>;
  /** Deletes a merged task branch (best effort; P7). Local: a ref delete push; GitHub: the refs API. */
  deleteBranch(input: { name: string; branch: string; workspace: GitWorkspace }): Promise<void>;
  /**
   * Phase 6 (REQ-27, A-39): creates the lightweight tag `tag` at `sha`, create-only. An existing tag at the same sha is
   * reused (`created: false`); at another sha it is a `provider_refused` error (not retryable) with `reason:
   * 'tag_conflict'`; any other refusal (a token refused) has no reason. Local: `update-ref` with the zero old value in the
   * bare repository (pushes to refs/tags are refused by the hook); GitHub: the refs API.
   */
  createTag(input: { name: string; tag: string; sha: string; signal?: AbortSignal }): Promise<{ created: boolean }>;
  /**
   * Phase 6 (REQ-70, REQ-71): the GitHub release of a final tag, whose body is the changelog only (escaped). Idempotent:
   * an existing release of the tag is reused. Local: nothing (`created: false`, no URL).
   */
  publishRelease(input: { name: string; tag: string; title: string; body: string; signal?: AbortSignal }): Promise<{ created: boolean; externalUrl: string | null }>;
}

/** A release tag: `v<semver>` or `v<semver>-rc.<n>` (Phase 6). */
export const RELEASE_TAG_PATTERN = /^v(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})(-rc\.[1-9][0-9]{0,3})?$/;
