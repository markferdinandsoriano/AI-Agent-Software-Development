import type { GitProvider } from '@aico/git-provider';
import type { GitHubPermission, RepositoryProvider } from '@aico/shared';

/**
 * Per-repository git provider resolution (ADR 0019, REQ-25, C-17, C-35). The worker's registry builds a GitHub provider
 * from the organization's connection whose owner matches the repository's `githubOwner`, else the deprecated env
 * configuration, else refuses; local repositories always get the local provider. Orchestration never holds one
 * process-wide provider.
 */
export interface GitProviderResolver {
  /** Provider for an existing repository row (its `provider` column decides local vs github; its owner picks the token). */
  forRepository(repository: { organizationId: string; provider: RepositoryProvider; githubOwner: string | null }): Promise<GitProvider>;
  /** Provider for a repository about to be created for this organization (connection → env GitHub → local). */
  forNewRepository(organizationId: string): Promise<GitProvider>;
}

/** Why no provider could be built: the run's failure detail. None is retried automatically (C-21). */
export type GitProviderResolutionFailure = 'github_not_connected' | 'github_connection_invalid' | 'provider_mismatch';

/** A provider could not be resolved for the repository. Fixed messages: no token, no key material. */
export class GitProviderResolutionError extends Error {
  constructor(
    readonly detail: GitProviderResolutionFailure,
    message: string,
    /** `github_connection_invalid`: the connection's status detail, e.g. `token_rejected`, `key_unavailable`. */
    readonly statusDetail: string | null = null,
  ) {
    super(message);
    this.name = 'GitProviderResolutionError';
  }
}

/**
 * One provider for every repository (tests, and embedders with a single provider): a repository whose `provider` is
 * another kind is refused with `provider_mismatch` (CR-3), as with the former single-provider option.
 */
export class StaticGitProviderResolver implements GitProviderResolver {
  constructor(readonly provider: GitProvider) {}

  async forRepository(repository: { provider: RepositoryProvider }): Promise<GitProvider> {
    if (repository.provider !== this.provider.kind) {
      throw new GitProviderResolutionError(
        'provider_mismatch',
        `This project's repository was created with the ${repository.provider} Git provider, but the worker now uses ${this.provider.kind}.`,
      );
    }
    return this.provider;
  }

  async forNewRepository(): Promise<GitProvider> {
    return this.provider;
  }
}

/** A GitHub permission named in a failure, when it is one the platform knows. */
export function knownPermission(value: string | null | undefined): GitHubPermission | null {
  return value === 'administration' || value === 'contents' || value === 'pull_requests' || value === 'statuses' ? value : null;
}
