import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@aico/database';
import {
  type CredentialKey,
  CredentialDecryptError,
  decryptSecret,
  GitHubClient,
  GitHubClientError,
  type BranchProtectionKind,
  type GitHubBranch,
  type GitHubFetch,
  parseCredentialKey,
  resolveGitHubApiUrl,
} from '@aico/git-provider/github';
import { GITHUB_CONNECT_LIMIT_PER_HOUR, GITHUB_PROXY_READS_PER_MINUTE, type GitHubStatusDetail, type MemberRole } from '@aico/shared';
import type { Env } from '../env.ts';
import type { OrgContext } from '../plugins/auth.ts';
import { requireOrg } from '../plugins/auth.ts';
import { AppError } from './errors.ts';

/**
 * The API's GitHub access (ADR 0020): interactive calls only (verify, list repositories and branches, create a branch),
 * with an 8 s deadline (A-7). Every pipeline write stays in the worker. This module is the API's only decrypt call
 * site: token columns are selected here and nowhere else.
 */
export interface GitHubAccess {
  /** Null when INTEGRATION_CREDENTIALS_KEY is not set: connecting answers 503 (A-11). */
  credentialKey: CredentialKey | null;
  /** S6: INTEGRATION_CREDENTIALS_KEY_PREVIOUS during a rotation, decrypt-only (verify re-encrypts under the current key). */
  previousKey: CredentialKey | null;
  /** F1: GitHub branch pages with their protection kinds, per organization, repository and page, for 30 s. */
  branchPages: BranchPageCache;
  client(token: string): GitHubClient;
}

export interface GitHubAccessOptions {
  /** Tests inject a fake GitHub at the fetch layer. */
  fetch?: GitHubFetch;
  requestTimeoutMs?: number;
}

export function createGitHubAccess(
  env: Pick<Env, 'NODE_ENV' | 'GITHUB_API_URL' | 'INTEGRATION_CREDENTIALS_KEY' | 'INTEGRATION_CREDENTIALS_KEY_VERSION'> &
    Partial<Pick<Env, 'INTEGRATION_CREDENTIALS_KEY_PREVIOUS' | 'INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION'>>,
  options: GitHubAccessOptions = {},
): GitHubAccess {
  const apiUrl = resolveGitHubApiUrl(env);
  return {
    credentialKey: parseCredentialKey(env.INTEGRATION_CREDENTIALS_KEY, env.INTEGRATION_CREDENTIALS_KEY_VERSION),
    previousKey:
      env.INTEGRATION_CREDENTIALS_KEY_PREVIOUS && env.INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION ? parseCredentialKey(env.INTEGRATION_CREDENTIALS_KEY_PREVIOUS, env.INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION) : null,
    branchPages: new BranchPageCache(),
    client: (token) =>
      new GitHubClient({ token, apiUrl, requestTimeoutMs: options.requestTimeoutMs ?? 8_000, userAgent: 'ai-company-api', ...(options.fetch ? { fetch: options.fetch } : {}) }),
  };
}

/**
 * REQ-9: in production the API refuses to start without a valid key while any connection exists (the worker checks the
 * same). Elsewhere a missing key only disables connecting.
 */
export async function assertCredentialKeyConfigured(env: Pick<Env, 'NODE_ENV' | 'INTEGRATION_CREDENTIALS_KEY'>, countConnections: () => Promise<number>): Promise<void> {
  if (env.NODE_ENV !== 'production' || env.INTEGRATION_CREDENTIALS_KEY !== undefined) return;
  if ((await countConnections()) > 0) {
    throw new Error('INTEGRATION_CREDENTIALS_KEY is required in production: organizations have GitHub connections whose tokens it decrypts.');
  }
}

export const credentialsKeyMissing = () =>
  new AppError(503, 'SERVICE_UNAVAILABLE', 'GitHub tokens can’t be stored or used: the server has no credentials key (INTEGRATION_CREDENTIALS_KEY).', {
    reason: 'credentials_key_missing',
  });

/** Maps a GitHub client failure to the one error shape (REQ-41). `connect`: the PUT /github/connection wording. */
export function gitHubError(error: unknown, context: 'connect' | 'use' = 'use'): unknown {
  if (!(error instanceof GitHubClientError)) return error;
  switch (error.failure) {
    case 'rate_limited':
      return new AppError(429, 'RATE_LIMITED', 'GitHub asked to slow down. Try again later.', { reason: 'github_rate_limited', retryAfterSeconds: error.retryAfterSeconds ?? 60 });
    case 'token_rejected':
      return context === 'connect'
        ? new AppError(400, 'GITHUB_TOKEN_REJECTED', 'GitHub rejected the token.')
        : new AppError(409, 'GITHUB_CONNECTION_INVALID', 'The GitHub connection is not working.', { statusDetail: 'token_rejected' });
    case 'permission_missing':
      return new AppError(context === 'connect' ? 400 : 409, 'GITHUB_PERMISSION_MISSING', 'The GitHub token is missing a permission.', { permission: error.permission });
    case 'not_found':
      return new AppError(404, 'NOT_FOUND', 'GitHub could not find it, or the token cannot see it.', { reason: 'github_not_found' });
    case 'branch_exists':
      return new AppError(409, 'CONFLICT', 'A branch with this name or a conflicting name already exists.', { reason: 'branch_exists' });
    case 'invalid_input':
      return new AppError(400, 'VALIDATION_FAILED', 'The owner, repository or branch name is not valid for GitHub.');
    case 'unavailable':
    case 'rejected':
      return new AppError(503, 'SERVICE_UNAVAILABLE', 'GitHub did not respond. Try again.', { reason: 'github_unavailable' });
  }
}

/** The connection columns any API response may use: never the token columns. */
export const connectionPublicSelect = {
  id: true,
  organizationId: true,
  ownerLogin: true,
  ownerType: true,
  status: true,
  statusDetail: true,
  verifiedAt: true,
  tokenLast4: true,
  tokenExpiresAt: true,
  updatedAt: true,
} as const;

export interface ConnectionRow {
  id: string;
  organizationId: string;
  ownerLogin: string;
  ownerType: 'User' | 'Organization';
  status: 'active' | 'invalid';
  statusDetail: string | null;
  verifiedAt: Date;
  tokenLast4: string;
  tokenExpiresAt: Date | null;
  updatedAt: Date;
}

/**
 * The connection with its decrypted token, or a decrypt failure. The only API code that selects token columns (REQ-1)
 * or calls `decryptSecret`.
 */
export async function loadConnectionToken(
  prisma: PrismaClient,
  access: GitHubAccess,
  organizationId: string,
): Promise<{ connection: ConnectionRow; token: string | null; decryptFailed: boolean; underPreviousKey: boolean } | null> {
  const row = await prisma.gitHubConnection.findUnique({
    where: { organizationId },
    select: { ...connectionPublicSelect, tokenCiphertext: true, tokenIv: true, tokenTag: true, keyVersion: true },
  });
  if (!row) return null;
  const { tokenCiphertext, tokenIv, tokenTag, keyVersion, ...connection } = row;
  if (!access.credentialKey) return { connection, token: null, decryptFailed: false, underPreviousKey: false };
  // S6: a token still under the previous key (rotation in progress) is decrypted with it.
  const underPreviousKey = keyVersion !== access.credentialKey.version && access.previousKey?.version === keyVersion;
  const key = underPreviousKey && access.previousKey ? access.previousKey : access.credentialKey;
  try {
    return { connection, token: decryptSecret({ ciphertext: tokenCiphertext, iv: tokenIv, tag: tokenTag, keyVersion }, key, organizationId), decryptFailed: false, underPreviousKey };
  } catch (error) {
    if (error instanceof CredentialDecryptError) return { connection, token: null, decryptFailed: true, underPreviousKey: false };
    throw error;
  }
}

/** Marks a connection invalid unless it changed since `updatedAt` (a newer token is never invalidated, REQ-26). */
export async function markConnectionInvalid(prisma: PrismaClient, connection: Pick<ConnectionRow, 'id' | 'updatedAt'>, detail: GitHubStatusDetail): Promise<void> {
  await prisma.gitHubConnection.updateMany({ where: { id: connection.id, updatedAt: connection.updatedAt }, data: { status: 'invalid', statusDetail: detail } });
}

export interface ActiveGitHub {
  connection: ConnectionRow;
  client: GitHubClient;
  /** Runs a GitHub call: a rejected token marks the connection invalid; every failure maps to the error shape. */
  call<T>(fn: (client: GitHubClient) => Promise<T>): Promise<T>;
}

/**
 * The organization's usable connection (REQ-12, REQ-21): 409 GITHUB_NOT_CONNECTED without one (or when `forOwner` is
 * another GitHub owner), 409 GITHUB_CONNECTION_INVALID when invalid or undecryptable, 503 without a credentials key.
 */
export async function activeGitHub(prisma: PrismaClient, access: GitHubAccess, ctx: Pick<OrgContext, 'organizationId'>, forOwner?: string | null): Promise<ActiveGitHub> {
  const loaded = await loadConnectionToken(prisma, access, ctx.organizationId);
  if (!loaded || (forOwner != null && loaded.connection.ownerLogin.toLowerCase() !== forOwner.toLowerCase())) {
    throw new AppError(409, 'GITHUB_NOT_CONNECTED', 'GitHub is not connected for this GitHub owner.', forOwner ? { githubOwner: forOwner } : undefined);
  }
  const { connection } = loaded;
  if (connection.status === 'invalid') {
    throw new AppError(409, 'GITHUB_CONNECTION_INVALID', 'The GitHub connection is not working.', { statusDetail: connection.statusDetail });
  }
  if (!access.credentialKey) throw credentialsKeyMissing();
  if (loaded.decryptFailed || loaded.token === null) {
    await markConnectionInvalid(prisma, connection, 'key_unavailable');
    throw new AppError(409, 'GITHUB_CONNECTION_INVALID', 'The GitHub connection is not working.', { statusDetail: 'key_unavailable' });
  }
  const client = access.client(loaded.token);
  return {
    connection,
    client,
    call: async (fn) => {
      try {
        return await fn(client);
      } catch (error) {
        if (error instanceof GitHubClientError && error.failure === 'token_rejected') await markConnectionInvalid(prisma, connection, 'token_rejected');
        throw gitHubError(error);
      }
    },
  };
}

type Limiter = (request: FastifyRequest) => Promise<{ isExceeded?: boolean; ttlInSeconds?: number }>;

declare module 'fastify' {
  interface FastifyInstance {
    github: GitHubAccess;
    githubLimits: { connect: Limiter; proxy: Limiter };
  }
}

/**
 * Per-organization limits keyed after authentication (C-32): PUT /github/connection 10 per hour (REQ-5), and
 * GitHub-proxied reads 120 per minute shared by every such route (REQ-60, A-6). In memory, per API process.
 */
export function registerGitHub(app: FastifyInstance, access: GitHubAccess): void {
  const orgKey = (prefix: string) => (request: FastifyRequest) => `${prefix}:${request.auth?.activeMembership?.organizationId ?? request.ip}`;
  app.decorate('github', access);
  app.decorate('githubLimits', {
    connect: app.createRateLimit({ max: GITHUB_CONNECT_LIMIT_PER_HOUR, timeWindow: 60 * 60 * 1000, keyGenerator: orgKey('github-connect') }) as Limiter,
    proxy: app.createRateLimit({ max: GITHUB_PROXY_READS_PER_MINUTE, timeWindow: 60 * 1000, keyGenerator: orgKey('github-proxy') }) as Limiter,
  });
}

/** preHandler: authorization first (a refused request never spends the organization's budget), then the limit. */
export function githubLimit(kind: 'connect' | 'proxy', minimumRole: MemberRole) {
  return async function limit(this: FastifyInstance, request: FastifyRequest): Promise<void> {
    requireOrg(request, minimumRole);
    const result = await this.githubLimits[kind](request);
    if (result.isExceeded) {
      const retryAfterSeconds = Math.max(1, result.ttlInSeconds ?? 60);
      throw kind === 'connect'
        ? new AppError(429, 'RATE_LIMITED', 'Too many GitHub connection attempts for this organization. Try again later.', { reason: 'github_connect_limit', retryAfterSeconds })
        : new AppError(429, 'RATE_LIMITED', 'GitHub was asked too often for this organization. Try again in a minute.', { reason: 'github_proxy_limit', retryAfterSeconds });
    }
  };
}

/** A branch of a GitHub branch page with its protection kind (C-23, S2). */
export type BranchWithProtection = GitHubBranch & { protection: BranchProtectionKind };
type BranchPage = { items: BranchWithProtection[]; hasNext: boolean };

export const BRANCH_PAGE_TTL_MS = 30_000;
const BRANCH_PAGE_MAX_ENTRIES = 1_000;
/** F1: protection reads of one page run at most this many at once. */
export const PROTECTION_READ_CONCURRENCY = 5;

/**
 * F1: an in-memory, per-process cache of GitHub branch pages (with protection kinds), keyed by organization, GitHub
 * repository and page, 30 s. A branch created through the API invalidates its repository's pages.
 */
export class BranchPageCache {
  private readonly entries = new Map<string, { expiresAt: number; page: BranchPage }>();

  static key(organizationId: string, repository: string, page: number): string {
    return `${organizationId}|${repository}|${page}`;
  }

  get(key: string): BranchPage | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.page;
  }

  set(key: string, page: BranchPage): void {
    if (this.entries.size >= BRANCH_PAGE_MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { expiresAt: Date.now() + BRANCH_PAGE_TTL_MS, page });
  }

  /** Drops every page of one repository of one organization. */
  invalidate(organizationId: string, repository: string): void {
    const prefix = `${organizationId}|${repository}|`;
    for (const key of [...this.entries.keys()]) if (key.startsWith(prefix)) this.entries.delete(key);
  }
}

/** Charges the organization's GitHub-proxy budget for GitHub calls about to be made (F1); 429 when it runs out. */
export type ProxyCharge = (calls: number) => Promise<void>;
export const NO_CHARGE: ProxyCharge = async () => undefined;

/** F1: a route's charge function: each extra GitHub call counts against the same per-organization proxy limit. */
export function proxyCharge(app: FastifyInstance, request: FastifyRequest): ProxyCharge {
  return async (calls) => {
    for (let i = 0; i < calls; i++) {
      const result = await app.githubLimits.proxy(request);
      if (result.isExceeded) {
        throw new AppError(429, 'RATE_LIMITED', 'GitHub was asked too often for this organization. Try again in a minute.', {
          reason: 'github_proxy_limit',
          retryAfterSeconds: Math.max(1, result.ttlInSeconds ?? 60),
        });
      }
    }
  };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) results[index] = await fn(items[index] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * F1: one page of a repository's branches with their protection kinds. The request's own charge covers one GitHub call
 * (the repository lookup); the branch list and each protection read are charged before they are made. Protection is
 * read only for protected branches the list can't classify (S2), at most PROTECTION_READ_CONCURRENCY at once. Pages are
 * cached 30 s.
 */
export async function branchPageWithProtection(
  access: GitHubAccess,
  client: GitHubClient,
  input: { organizationId: string; repositoryKey: string; owner: string; repo: string; page: number; charge: ProxyCharge },
): Promise<BranchPage> {
  const key = BranchPageCache.key(input.organizationId, input.repositoryKey, input.page);
  const cached = access.branchPages.get(key);
  if (cached) return cached;
  await input.charge(1);
  const branches = await client.listBranches(input.owner, input.repo, input.page);
  const needsRead = branches.items.filter((b) => b.protected && (b.requiredChecks === null || (b.requiredChecks.length === 1 && b.requiredChecks[0] === 'aico/checks')));
  await input.charge(needsRead.length);
  const items = await mapLimit(branches.items, PROTECTION_READ_CONCURRENCY, async (branch) => ({ ...branch, protection: await client.protectionKind(input.owner, input.repo, branch) }));
  const page = { items, hasNext: branches.hasNext };
  access.branchPages.set(key, page);
  return page;
}
