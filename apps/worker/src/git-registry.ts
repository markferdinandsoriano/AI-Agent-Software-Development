import type { PrismaClient } from '@aico/database';
import {
  type CredentialKey,
  CredentialDecryptError,
  decryptSecret,
  type FetchLike,
  type GitHubPermission,
  type GitProvider,
  GitHubGitProvider,
  GitProviderError,
  LocalGitProvider,
} from '@aico/git-provider';
import { type GitProviderResolver, GitProviderResolutionError } from '@aico/orchestration';
import type { RepositoryProvider } from '@aico/shared';

/**
 * The worker's git providers per organization and GitHub owner (ADR 0018, REQ-25, REQ-26, C-17, C-33):
 * - a `local` repository gets the local provider;
 * - a `github` repository gets a provider built from its organization's connection when the connection's owner is the
 *   repository's `githubOwner` (case-insensitive), else the deprecated env configuration when `GITHUB_OWNER` matches
 *   (one warning per process), else `github_not_connected`;
 * - a new repository: the active connection, else the env configuration, else local.
 * The token is decrypted here (AES-256-GCM, AAD = organization id) and lives only in the provider's private field.
 * Providers are cached per organization under the connection's `updatedAt`, so a reconnect, replace or disconnect takes
 * effect at the next run. An invalid connection is never used. A 401 or a named missing permission marks the connection
 * invalid (compare-and-set on the `updatedAt` it was built from, so a newer token is never invalidated); a decrypt
 * failure marks it `key_unavailable`.
 */

export interface WorkerGitProviderRegistryOptions {
  prisma: PrismaClient;
  /** GIT_CREDENTIALS_KEY / GIT_CREDENTIALS_KEY_VERSION (null: connections can't be used). */
  credentialKey: CredentialKey | null;
  /** S6: GIT_CREDENTIALS_KEY_PREVIOUS during a rotation: decrypt-only (the API re-encrypts on verify; the worker never writes). */
  previousKey?: CredentialKey | null;
  /**
   * Deadline of one GitHub request made by these providers. Default 30 s (pipeline: pull requests, statuses, merges,
   * tags, releases; GitHub's merge API can be slow). The repository lane's registry uses LANE_REQUEST_TIMEOUT_MS (F3).
   */
  requestTimeoutMs?: number;
  reposDir: string;
  templateDir: string;
  /** resolveGitHubApiUrl(env): api.github.com, or the test-only fake (NODE_ENV=test). */
  apiUrl: string;
  /** NODE_ENV=test: a connection needs GITHUB_API_URL (a fake) and never gets git transport (C-33, REQ-37). */
  testMode: boolean;
  /** Whether GITHUB_API_URL points at a fake (test mode only). */
  fakeGitHub: boolean;
  /** WORKER_GITHUB_PUBLIC_REPOSITORIES. */
  privateRepositories: boolean;
  /** The deprecated env configuration (WORKER_GIT_PROVIDER=github with GITHUB_TOKEN and GITHUB_OWNER); null otherwise. */
  envGitHub: { token: string; owner: string } | null;
  logger: { warn: (data: Record<string, unknown>, message: string) => void };
  /** Tests inject a fake GitHub at the fetch layer. */
  fetch?: FetchLike;
}

type ConnectionRow = {
  id: string;
  organizationId: string;
  ownerLogin: string;
  status: 'active' | 'invalid';
  statusDetail: string | null;
  updatedAt: Date;
  tokenCiphertext: Uint8Array;
  tokenIv: Uint8Array;
  tokenTag: Uint8Array;
  keyVersion: number;
};

/** Deadline of one GitHub request of a run's pipeline (pull requests, statuses, merges, tags, releases). */
export const PIPELINE_REQUEST_TIMEOUT_MS = 30_000;
/** F3: deadline of one GitHub request of a repository job (link, retarget). */
export const LANE_REQUEST_TIMEOUT_MS = 10_000;

const sameOwner = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class WorkerGitProviderRegistry implements GitProviderResolver {
  readonly local: LocalGitProvider;
  private envProvider: GitHubGitProvider | null = null;
  private warnedEnvFallback = false;
  /** One entry per organization: the provider built from the connection as of `updatedAt`. */
  private readonly cache = new Map<string, { connectionId: string; updatedAt: number; provider: GitHubGitProvider }>();

  constructor(private readonly options: WorkerGitProviderRegistryOptions) {
    this.local = new LocalGitProvider({ reposDir: options.reposDir, templateDir: options.templateDir });
  }

  /** Cached providers (tests and diagnostics). */
  get cachedOrganizations(): number {
    return this.cache.size;
  }

  async forRepository(repository: { organizationId: string; provider: RepositoryProvider; githubOwner: string | null }): Promise<GitProvider> {
    if (repository.provider === 'local') return this.local;
    const connection = await this.connection(repository.organizationId);
    // A row created before owners were recorded (null) is served by whichever configuration created it.
    if (connection && (repository.githubOwner === null || sameOwner(connection.ownerLogin, repository.githubOwner))) return this.fromConnection(connection);
    const env = this.options.envGitHub;
    if (env && (repository.githubOwner === null || sameOwner(env.owner, repository.githubOwner))) return this.envFallback();
    throw new GitProviderResolutionError(
      'github_not_connected',
      'GitHub is not connected for this repository’s owner: connect it in Settings → Integrations, then retry the task.',
    );
  }

  async forNewRepository(organizationId: string): Promise<GitProvider> {
    const connection = await this.connection(organizationId);
    if (connection) return this.fromConnection(connection);
    if (this.options.envGitHub) return this.envFallback();
    return this.local;
  }

  /** The organization's connection with its token columns (worker-only read). F6: a gone connection drops its provider. */
  private async connection(organizationId: string): Promise<ConnectionRow | null> {
    const row = await this.options.prisma.gitHubConnection.findUnique({
      where: { organizationId },
      select: { id: true, organizationId: true, ownerLogin: true, status: true, statusDetail: true, updatedAt: true, tokenCiphertext: true, tokenIv: true, tokenTag: true, keyVersion: true },
    });
    if (!row) this.cache.delete(organizationId);
    return row;
  }

  private envFallback(): GitHubGitProvider {
    const env = this.options.envGitHub as { token: string; owner: string };
    if (!this.warnedEnvFallback) {
      this.warnedEnvFallback = true;
      this.options.logger.warn(
        { gitProvider: 'github', owner: env.owner },
        'Using the deprecated WORKER_GIT_PROVIDER=github configuration (GITHUB_TOKEN, GITHUB_OWNER); connect GitHub per organization in Settings → Integrations instead.',
      );
    }
    this.envProvider ??= new GitHubGitProvider({
      token: env.token,
      owner: env.owner,
      templateDir: this.options.templateDir,
      privateRepositories: this.options.privateRepositories,
      requestTimeoutMs: this.options.requestTimeoutMs ?? PIPELINE_REQUEST_TIMEOUT_MS,
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    });
    return this.envProvider;
  }

  private async fromConnection(connection: ConnectionRow): Promise<GitHubGitProvider> {
    if (connection.status === 'invalid') {
      throw new GitProviderResolutionError('github_connection_invalid', 'The GitHub connection is not working; fix it in Settings → Integrations, then retry the task.', connection.statusDetail);
    }
    const cached = this.cache.get(connection.organizationId);
    if (cached && cached.connectionId === connection.id && cached.updatedAt === connection.updatedAt.getTime()) return cached.provider;
    if (this.options.testMode && !this.options.fakeGitHub) {
      // C-33: under NODE_ENV=test a connection only ever talks to a fake GitHub.
      throw new GitProviderError('provider_unavailable', 'GitHub connections need GITHUB_API_URL (a fake GitHub) under NODE_ENV=test.', false);
    }
    const key = this.options.credentialKey;
    if (!key) {
      throw new GitProviderResolutionError('github_connection_invalid', 'The worker has no credentials key (GIT_CREDENTIALS_KEY), so it can’t use the GitHub connection.', 'key_unavailable');
    }
    let token: string;
    const previous = this.options.previousKey;
    const decryptWith = connection.keyVersion !== key.version && previous && previous.version === connection.keyVersion ? previous : key;
    try {
      token = decryptSecret({ ciphertext: connection.tokenCiphertext, iv: connection.tokenIv, tag: connection.tokenTag, keyVersion: connection.keyVersion }, decryptWith, connection.organizationId);
    } catch (error) {
      if (!(error instanceof CredentialDecryptError)) throw error;
      await this.markInvalid(connection, 'key_unavailable');
      throw new GitProviderResolutionError('github_connection_invalid', 'The GitHub connection’s token can’t be decrypted; replace the token in Settings → Integrations.', 'key_unavailable');
    }
    const provider = new GitHubGitProvider({
      token,
      owner: connection.ownerLogin,
      apiUrl: this.options.apiUrl,
      templateDir: this.options.templateDir,
      privateRepositories: this.options.privateRepositories,
      gitTransport: !this.options.testMode,
      requestTimeoutMs: this.options.requestTimeoutMs ?? PIPELINE_REQUEST_TIMEOUT_MS,
      onTokenRejected: () => this.markInvalid(connection, 'token_rejected'),
      onPermissionMissing: (permission: GitHubPermission) => this.markInvalid(connection, `permission_missing:${permission}`),
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    });
    this.cache.set(connection.organizationId, { connectionId: connection.id, updatedAt: connection.updatedAt.getTime(), provider });
    return provider;
  }

  /** Compare-and-set on the `updatedAt` the provider was built from: a replaced token is never invalidated (REQ-26). */
  private async markInvalid(connection: Pick<ConnectionRow, 'id' | 'organizationId' | 'updatedAt'>, statusDetail: string): Promise<void> {
    await this.options.prisma.gitHubConnection
      .updateMany({ where: { id: connection.id, updatedAt: connection.updatedAt }, data: { status: 'invalid', statusDetail } })
      .catch((error: unknown) => this.options.logger.warn({ organizationId: connection.organizationId, error: error instanceof Error ? error.name : 'error' }, 'Could not mark the GitHub connection invalid'));
    this.cache.delete(connection.organizationId);
    this.options.logger.warn({ organizationId: connection.organizationId, connectionId: connection.id, statusDetail }, 'GitHub connection marked invalid');
  }
}

/**
 * REQ-9: in production the worker refuses to start without a valid GIT_CREDENTIALS_KEY while any connection exists (its
 * tokens could not be used). Elsewhere a missing key only makes connections unusable.
 */
export async function assertWorkerCredentialKey(
  env: { NODE_ENV: string; GIT_CREDENTIALS_KEY?: string | undefined },
  credentialKey: CredentialKey | null,
  countConnections: () => Promise<number>,
): Promise<void> {
  if (env.NODE_ENV !== 'production' || credentialKey) return;
  if ((await countConnections()) > 0) {
    throw new Error('GIT_CREDENTIALS_KEY is required in production: organizations have GitHub connections whose tokens it decrypts.');
  }
}
