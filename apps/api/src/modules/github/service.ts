import type { Prisma, PrismaClient } from '@aico/database';
import { encryptSecret, type GitHubVerification, tokenLast4 } from '@aico/git-provider/github';
import {
  AUDIT_ACTIONS,
  type ConnectGitHubBody,
  type GitHubConnection,
  type GitHubRepositoryBranchListResponse,
  type GitHubRepositoryListResponse,
  type GitHubStatusDetail,
  hasAtLeastRole,
  type LinkableProjectListResponse,
  projectSlug,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { AppError, conflict, notFound } from '../../lib/errors.ts';
import {
  activeGitHub,
  branchPageWithProtection,
  type ConnectionRow,
  connectionPublicSelect,
  credentialsKeyMissing,
  type GitHubAccess,
  gitHubError,
  loadConnectionToken,
  NO_CHARGE,
  type ProxyCharge,
} from '../../lib/github.ts';
import { lockedActorRole, lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { codingOrReleaseTaskWhere, LINKABLE_PROJECT_STATUSES } from './eligibility.ts';

/**
 * The organization's GitHub connection (ADR 0018): one per organization, the fine-grained token encrypted at rest
 * (AES-256-GCM, AAD = organizationId) and never returned. GitHub is called outside every transaction (REQ-58); writes
 * run under the organization lock with the actor's role re-read, and audit in the same transaction.
 */

function toView(row: ConnectionRow, role: OrgContext['role']): GitHubConnection {
  const manager = hasAtLeastRole(role, 'ADMIN');
  return {
    connected: true,
    ownerLogin: row.ownerLogin,
    ownerType: row.ownerType,
    status: row.status,
    statusDetail: row.statusDetail as GitHubStatusDetail | null,
    verifiedAt: row.verifiedAt.toISOString(),
    tokenLast4: manager ? row.tokenLast4 : null,
    tokenExpiresAt: manager ? (row.tokenExpiresAt?.toISOString() ?? null) : null,
  };
}

/** GET /github/connection (any member): `tokenLast4` and `tokenExpiresAt` only for Owners and Admins (REQ-1). */
export async function getConnection(prisma: PrismaClient, ctx: OrgContext): Promise<GitHubConnection> {
  const row = await prisma.gitHubConnection.findUnique({ where: { organizationId: ctx.organizationId }, select: connectionPublicSelect });
  return row ? toView(row, ctx.role) : { connected: false };
}

const ownerChangeBlocked = (current: string) =>
  conflict(`This organization has GitHub repositories under ${current}, so the GitHub owner can't change. Use a token for ${current}.`, {
    reason: 'github_owner_change_blocked',
    currentOwner: current,
  });

/** REQ-4 (C-17): the owner may change only while no GitHub repository of the organization lives under the current owner. */
async function assertOwnerChangeAllowed(db: Prisma.TransactionClient, organizationId: string, current: string, next: string): Promise<void> {
  if (current.toLowerCase() === next.toLowerCase()) return;
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Repository"
    WHERE "organizationId" = ${organizationId}::uuid AND provider = 'github' AND lower("githubOwner") = lower(${current})
    LIMIT 1`;
  if (rows.length > 0) throw ownerChangeBlocked(current);
}

function verificationRefusal(result: Exclude<GitHubVerification, { ok: true }>): AppError {
  switch (result.reason) {
    case 'token_rejected':
      return new AppError(400, 'GITHUB_TOKEN_REJECTED', 'GitHub rejected the token.');
    case 'owner_not_found':
      return new AppError(400, 'GITHUB_OWNER_INVALID', 'GitHub has no user or organization with this name.', { reason: 'not_found' });
    case 'not_token_user':
      return new AppError(400, 'GITHUB_OWNER_INVALID', 'A personal account can be connected only with its own token.', { reason: 'not_token_user' });
    case 'permission_missing':
      return new AppError(400, 'GITHUB_PERMISSION_MISSING', 'The token is missing a permission.', { permission: result.permission });
  }
}

/**
 * PUT /github/connection (ADMIN, REQ-2–REQ-5): verify with GitHub first (nothing is written when it fails), then upsert
 * the encrypted token under the organization lock. `github.connected` or `github.reconnected` (never the token).
 */
export async function connect(prisma: PrismaClient, access: GitHubAccess, ctx: OrgContext, body: ConnectGitHubBody, ip: string | null): Promise<GitHubConnection> {
  const key = access.credentialKey;
  if (!key) throw credentialsKeyMissing();
  const existing = await prisma.gitHubConnection.findUnique({ where: { organizationId: ctx.organizationId }, select: { ownerLogin: true } });
  // Refuse a blocked owner change before spending GitHub calls; re-checked under the lock below.
  if (existing) await assertOwnerChangeAllowed(prisma, ctx.organizationId, existing.ownerLogin, body.owner);
  let result: GitHubVerification;
  try {
    result = await access.client(body.token).verify(body.owner);
  } catch (error) {
    throw gitHubError(error, 'connect');
  }
  if (!result.ok) throw verificationRefusal(result);
  const verified = result;
  const secret = encryptSecret(body.token, key, ctx.organizationId);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    await lockedActorRole(tx, ctx);
    const current = await tx.gitHubConnection.findUnique({ where: { organizationId: ctx.organizationId }, select: { ownerLogin: true } });
    if (current) await assertOwnerChangeAllowed(tx, ctx.organizationId, current.ownerLogin, verified.ownerLogin);
    const data = {
      ownerLogin: verified.ownerLogin,
      ownerType: verified.ownerType,
      tokenCiphertext: secret.ciphertext,
      tokenIv: secret.iv,
      tokenTag: secret.tag,
      keyVersion: secret.keyVersion,
      tokenLast4: tokenLast4(body.token),
      tokenExpiresAt: verified.tokenExpiresAt,
      status: 'active' as const,
      statusDetail: null,
      verifiedAt: now,
      connectedById: ctx.userId,
    };
    const row = await tx.gitHubConnection.upsert({
      where: { organizationId: ctx.organizationId },
      create: { organizationId: ctx.organizationId, ...data },
      update: data,
      select: connectionPublicSelect,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: current ? AUDIT_ACTIONS.GITHUB_RECONNECTED : AUDIT_ACTIONS.GITHUB_CONNECTED,
      targetType: 'github_connection',
      targetId: row.id,
      metadata: { ownerLogin: row.ownerLogin, ownerType: row.ownerType, tokenLast4: row.tokenLast4 },
      ip,
    });
    return toView(row, ctx.role);
  });
}

/** GitHub calls of one verification: the token's user, the owner, one repository, four permission probes (C-22). */
export const VERIFY_GITHUB_CALLS = 7;

/**
 * POST /github/connection/verify (ADMIN, REQ-6): re-runs the checks with the stored token. A refusal or an undecryptable
 * token sets `invalid` with its detail and still answers 200; a GitHub outage or rate limit changes nothing. Written only
 * when the connection did not change meanwhile (409 otherwise).
 */
export async function verifyConnection(
  prisma: PrismaClient,
  access: GitHubAccess,
  ctx: OrgContext,
  ip: string | null,
  charge: ProxyCharge = NO_CHARGE,
): Promise<GitHubConnection> {
  const loaded = await loadConnectionToken(prisma, access, ctx.organizationId);
  if (!loaded) throw notFound('GitHub connection');
  if (!access.credentialKey) throw credentialsKeyMissing();
  const { connection } = loaded;
  const key = access.credentialKey;
  // S6: a token decrypted with the previous key is stored again under the current key.
  const reencrypted = loaded.token !== null && loaded.underPreviousKey ? encryptSecret(loaded.token, key, ctx.organizationId) : null;
  let detail: GitHubStatusDetail | null;
  let expiresAt: Date | null | undefined;
  if (loaded.token === null) {
    detail = 'key_unavailable';
  } else {
    let result: GitHubVerification;
    // S6: every GitHub call of the verification counts against the proxy limit (the request itself paid for one).
    await charge(VERIFY_GITHUB_CALLS - 1);
    try {
      result = await access.client(loaded.token).verify(connection.ownerLogin);
    } catch (error) {
      throw gitHubError(error, 'use');
    }
    detail = result.ok
      ? null
      : result.reason === 'token_rejected'
        ? 'token_rejected'
        : result.reason === 'permission_missing'
          ? `permission_missing:${result.permission}`
          : 'owner_not_found';
    expiresAt = result.ok || result.reason !== 'token_rejected' ? result.tokenExpiresAt : undefined;
  }
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    await lockedActorRole(tx, ctx);
    const updated = await tx.gitHubConnection.updateMany({
      where: { id: connection.id, updatedAt: connection.updatedAt },
      data: {
        status: detail === null ? 'active' : 'invalid',
        statusDetail: detail,
        ...(detail === null ? { verifiedAt: new Date() } : {}),
        ...(expiresAt !== undefined ? { tokenExpiresAt: expiresAt } : {}),
        ...(reencrypted ? { tokenCiphertext: reencrypted.ciphertext, tokenIv: reencrypted.iv, tokenTag: reencrypted.tag, keyVersion: reencrypted.keyVersion } : {}),
      },
    });
    if (updated.count === 0) throw conflict('The GitHub connection changed while it was being verified. Reload and try again.', { reason: 'concurrent_change' });
    const row = await tx.gitHubConnection.findUniqueOrThrow({ where: { id: connection.id }, select: connectionPublicSelect });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.GITHUB_VERIFIED,
      targetType: 'github_connection',
      targetId: row.id,
      metadata: { result: row.status, statusDetail: row.statusDetail },
      ip,
    });
    return toView(row, ctx.role);
  });
}

/** DELETE /github/connection (ADMIN, REQ-7): the row and its ciphertext go; repositories stay. */
export async function disconnect(prisma: PrismaClient, ctx: OrgContext, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    await lockedActorRole(tx, ctx);
    const row = await tx.gitHubConnection.findUnique({ where: { organizationId: ctx.organizationId }, select: { id: true, ownerLogin: true } });
    if (!row) throw notFound('GitHub connection');
    await tx.gitHubConnection.delete({ where: { id: row.id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.GITHUB_DISCONNECTED,
      targetType: 'github_connection',
      targetId: row.id,
      metadata: { ownerLogin: row.ownerLogin },
      ip,
    });
  });
}

function nextCursor(page: number, hasNext: boolean): string | null {
  return hasNext && page < 9999 ? String(page + 1) : null;
}

/** GET /github/repositories (ADMIN, REQ-12): repositories under the connected owner, with the project each is linked to. */
export async function listGitHubRepositories(prisma: PrismaClient, access: GitHubAccess, ctx: OrgContext, cursor: string | undefined): Promise<GitHubRepositoryListResponse> {
  const github = await activeGitHub(prisma, access, ctx);
  const page = Number(cursor ?? '1');
  const result = await github.call((client) => client.listRepositories(github.connection.ownerLogin, github.connection.ownerType, page));
  const ids = result.items.map((item) => BigInt(item.id));
  const linked =
    ids.length === 0
      ? []
      : await prisma.repository.findMany({
          where: { organizationId: ctx.organizationId, githubRepositoryId: { in: ids } },
          select: { githubRepositoryId: true, project: { select: { id: true, name: true } } },
        });
  const byId = new Map(linked.map((row) => [String(row.githubRepositoryId), row.project]));
  return {
    items: result.items.map((item) => {
      const project = byId.get(item.id) ?? null;
      return { id: item.id, fullName: item.fullName, name: item.name, defaultBranch: item.defaultBranch, private: item.private, linkedProject: project, linkedProjectId: project?.id ?? null };
    }),
    nextCursor: nextCursor(page, result.hasNext),
  };
}

/**
 * GET /github/repositories/:githubRepositoryId/branches (ADMIN): branches of a repository to link, with their
 * protection kind (C-23). The repository must be under the connected owner (404 `github_not_found` otherwise).
 */
export async function listGitHubRepositoryBranches(
  prisma: PrismaClient,
  access: GitHubAccess,
  ctx: OrgContext,
  githubRepositoryId: string,
  cursor: string | undefined,
  charge: ProxyCharge = NO_CHARGE,
): Promise<GitHubRepositoryBranchListResponse> {
  const github = await activeGitHub(prisma, access, ctx);
  const page = Number(cursor ?? '1');
  return github.call(async (client) => {
    const repository = await client.repositoryById(githubRepositoryId);
    if (!repository || repository.ownerLogin.toLowerCase() !== github.connection.ownerLogin.toLowerCase()) {
      throw new AppError(404, 'NOT_FOUND', 'GitHub could not find this repository under the connected owner.', { reason: 'github_not_found' });
    }
    // F1: protection read only where needed, at most 5 at once, every call charged, the page cached 30 s.
    const branches = await branchPageWithProtection(access, client, {
      organizationId: ctx.organizationId,
      repositoryKey: githubRepositoryId,
      owner: repository.ownerLogin,
      repo: repository.name,
      page,
      charge,
    });
    const items = branches.items.map((branch) => ({
      name: branch.name,
      sha: branch.sha,
      protected: branch.protected,
      protection: branch.protection,
      isDefault: branch.name === repository.defaultBranch,
    }));
    return { items, nextCursor: nextCursor(page, branches.hasNext) };
  });
}

/**
 * GET /github/linkable-projects (ADMIN, REQ-13): active or paused projects without a repository and without a coding or
 * release run, newest first, at most 100.
 */
export async function listLinkableProjects(prisma: PrismaClient, ctx: OrgContext): Promise<LinkableProjectListResponse> {
  const rows = await prisma.project.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: { in: [...LINKABLE_PROJECT_STATUSES] },
      repository: null,
      runs: { none: { task: codingOrReleaseTaskWhere } },
    },
    select: { id: true, name: true, status: true },
    orderBy: { id: 'desc' },
    take: 100,
  });
  return { items: rows.map((row) => ({ ...row, slug: projectSlug(row.name) })) };
}
