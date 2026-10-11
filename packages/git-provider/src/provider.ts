import type { GitProtocol } from './git.ts';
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
  | 'repository_not_adopted';

/**
 * A finer reason inside a failure, for callers that must tell refusals apart (the run's `failureDetail` stays the
 * failure). `tag_conflict`: createTag found the tag already at another commit (a `provider_refused`, not retryable).
 */
export type GitProviderFailureReason = 'tag_conflict';

export class GitProviderError extends Error {
  constructor(
    readonly failure: GitProviderFailure,
    message: string,
    readonly retryable: boolean,
    /** Seconds the provider asked us to wait (rate limits). */
    readonly retryAfterSeconds: number | null = null,
    /** Set only where a caller must distinguish this refusal from others (a token refusal has none). */
    readonly reason: GitProviderFailureReason | null = null,
  ) {
    super(message);
    this.name = 'GitProviderError';
  }
}

export interface RepositoryInfo {
  name: string;
  defaultBranch: string;
  externalUrl: string | null;
  /** The default branch's commit after provisioning. */
  mainSha: string;
  /** False when an existing repository was adopted (idempotent provisioning after a crash, A-8). */
  created: boolean;
}

export type CommitStatusState = 'pending' | 'success' | 'failure' | 'error';

/** The commit status context the GitHub driver requires on main (branch protection). */
export const CHECKS_STATUS_CONTEXT = 'aico/checks';

/**
 * Where the project's code lives (ADR 0011). The worker alone uses it; the API reads repository state from the database.
 * Git itself runs through `GitWorkspace` (argument arrays, hardened config) with the provider's remote URL and auth env.
 */
export interface GitProvider {
  readonly kind: 'local' | 'github';
  readonly protocol: GitProtocol;
  /** Creates the project's repository from the template, or adopts it when it already exists. */
  ensureRepository(input: { projectId: string; projectName: string; signal?: AbortSignal }): Promise<RepositoryInfo>;
  remoteUrl(name: string): string;
  /** Environment that authenticates git to the remote (never argv, URL or config files). */
  gitAuthEnv(): Record<string, string>;
  /** Opens the pull request. `number` is null when the caller assigns it (local: a database row). */
  openPullRequest(input: { name: string; branch: string; title: string; body: string; defaultBranch: string }): Promise<{ number: number | null; externalUrl: string | null }>;
  /**
   * Replaces the pull request's body once its check results are known, rendered as at open (GitHub: the body is
   * escaped the same way; local: nothing, the database row holds the body).
   */
  updatePullRequestBody(input: { name: string; number: number; body: string; signal?: AbortSignal }): Promise<void>;
  /** Publishes the check result on a commit (GitHub commit status `aico/checks`; local: nothing). */
  publishStatus(input: { name: string; sha: string; state: CommitStatusState; description: string }): Promise<void>;
  /**
   * Updates the default branch to `squashSha`, only if it is still `expectedMainSha` (local: compare-and-swap with
   * update-ref; GitHub: the merge API with `sha = headSha`, which GitHub squashes). Returns the new default-branch commit.
   */
  merge(input: {
    name: string;
    number: number;
    headSha: string;
    squashSha: string;
    expectedMainSha: string;
    title: string;
    message: string;
    defaultBranch: string;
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
