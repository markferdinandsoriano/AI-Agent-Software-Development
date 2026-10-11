import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@aico/database';
import type { GitHubBranch, GitHubClient } from '@aico/git-provider/github';
import {
  AUDIT_ACTIONS,
  type CreateBranchBody,
  type CreateBranchResponse,
  type LinkRepositoryBody,
  REPOSITORY_JOB_MAX_ATTEMPTS,
  type RepositoryGitHubBranchListResponse,
  type RepositoryJobPayload,
  type RepositorySummary,
  type SetTargetBranchBody,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { AppError, conflict, notFound } from '../../lib/errors.ts';
import { type ActiveGitHub, activeGitHub, branchPageWithProtection, type GitHubAccess, NO_CHARGE, type ProxyCharge } from '../../lib/github.ts';
import { lockProject } from '../../lib/locks.ts';
import { isUniqueConstraintError } from '../../lib/prisma-errors.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { type LinkIneligibility, linkIneligibility } from '../github/eligibility.ts';
import { loadRepositorySummary, repositoryInclude } from './service.ts';
import { targetChangeBlockedReason } from './target-branch.ts';

/**
 * Linked repositories, GitHub branches and the target branch (ADR 0018). Order in every write: organization-scoped
 * lookup (404 before any GitHub call), unlocked pre-checks, GitHub calls outside any transaction (REQ-58), then one
 * transaction: project lock → re-checks → write → job → audit. The unique indexes on `projectId` and
 * `(organizationId, githubRepositoryId)` decide concurrent links.
 */

const INELIGIBLE: Record<LinkIneligibility, string> = {
  project_not_open: 'Only active or paused projects can be linked.',
  project_repository_exists: 'This project already has a repository.',
  project_coding_started: 'Engineering work on this project has started, so its repository is being created.',
};

const reasonError = (status: 404 | 409, message: string, reason: string) =>
  new AppError(status, status === 404 ? 'NOT_FOUND' : 'CONFLICT', message, { reason });
const branchNotFound = () => reasonError(404, 'This branch does not exist on GitHub.', 'branch_not_found');
const githubNotFound = () => reasonError(404, 'GitHub could not find this repository under the connected owner.', 'github_not_found');
const branchesUnavailable = (status: 404 | 409) => reasonError(status, 'Branches can be managed for GitHub repositories only.', 'branches_unavailable');
const repositoryUpdating = () => conflict('The repository is being checked or switched. Try again when it is ready.', { reason: 'repository_updating' });

async function enqueueRepositoryJob(
  tx: Prisma.TransactionClient,
  queue: string,
  repository: { id: string; organizationId: string; projectId: string },
  payload: RepositoryJobPayload,
): Promise<void> {
  await tx.job.create({
    data: {
      organizationId: repository.organizationId,
      queue,
      kind: 'repository',
      payload,
      projectId: repository.projectId,
      idempotencyKey: `repository:${repository.id}:${payload.operation}:${randomUUID()}`,
      maxAttempts: REPOSITORY_JOB_MAX_ATTEMPTS,
    },
  });
}

type RepositoryRow = Prisma.RepositoryGetPayload<{ include: typeof repositoryInclude }>;

async function findRepository(prisma: PrismaClient | Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<RepositoryRow> {
  const row = await prisma.repository.findFirst({ where: { id, organizationId: ctx.organizationId }, include: repositoryInclude });
  if (!row) throw notFound('Repository');
  return row;
}

interface ResolvedGitHubRepository {
  owner: string;
  name: string;
  defaultBranch: string;
}

/**
 * The repository on GitHub: by its GitHub id when recorded (renames and transfers are followed; another owner than
 * the connection's is not found), else by the recorded owner and name.
 */
async function resolveOnGitHub(client: GitHubClient, github: ActiveGitHub, row: RepositoryRow): Promise<ResolvedGitHubRepository> {
  if (row.githubRepositoryId !== null) {
    const found = await client.repositoryById(String(row.githubRepositoryId));
    if (!found || found.ownerLogin.toLowerCase() !== github.connection.ownerLogin.toLowerCase()) throw githubNotFound();
    return { owner: found.ownerLogin, name: found.name, defaultBranch: found.defaultBranch };
  }
  return { owner: github.connection.ownerLogin, name: row.name, defaultBranch: row.defaultBranch };
}

/** F1: the branch-page cache key of a repository: its GitHub id (stable across renames), else owner/name. */
function repositoryCacheKey(row: RepositoryRow, repository: ResolvedGitHubRepository): string {
  return row.githubRepositoryId !== null ? row.githubRepositoryId.toString() : `${repository.owner.toLowerCase()}/${repository.name}`;
}

/** The connection for a GitHub repository's owner (C-17): 404 `branches_unavailable` for local repositories. */
async function githubFor(prisma: PrismaClient, access: GitHubAccess, ctx: OrgContext, row: RepositoryRow, localStatus: 404 | 409): Promise<ActiveGitHub> {
  if (row.provider !== 'github') throw branchesUnavailable(localStatus);
  return activeGitHub(prisma, access, ctx, row.githubOwner ?? '');
}

/** A target branch must not carry protection the platform didn't set (C-23, A-3). */
async function assertTargetable(client: GitHubClient, owner: string, repo: string, branch: GitHubBranch): Promise<void> {
  if ((await client.protectionKind(owner, repo, branch)) === 'other') {
    throw conflict('This branch is protected on GitHub by rules AI Company did not set; it will not replace them.', { reason: 'target_branch_protected' });
  }
}

/**
 * POST /projects/:id/repository/link (ADMIN, REQ-14): links a GitHub repository under the connected owner to a project
 * that has no repository and no coding run yet, creating the target branch when asked. The repository starts
 * `provisioning` with a `link` job (the worker checks compatibility and protects the target branch).
 */
export async function linkRepository(
  prisma: PrismaClient,
  access: GitHubAccess,
  queue: string,
  ctx: OrgContext,
  projectId: string,
  body: LinkRepositoryBody,
  ip: string | null,
): Promise<RepositorySummary> {
  const project = await prisma.project.findFirst({ where: { id: projectId, organizationId: ctx.organizationId }, select: { id: true, name: true, status: true } });
  if (!project) throw notFound('Project');
  const ineligible = await linkIneligibility(prisma, ctx.organizationId, project);
  if (ineligible) throw conflict(INELIGIBLE[ineligible], { reason: ineligible });
  const github = await activeGitHub(prisma, access, ctx);
  const alreadyLinked = () => conflict('This GitHub repository is already linked to another project in this organization.', { reason: 'repository_already_linked' });
  if (await prisma.repository.findFirst({ where: { organizationId: ctx.organizationId, githubRepositoryId: BigInt(body.githubRepositoryId) }, select: { id: true } })) {
    throw alreadyLinked();
  }
  const target = body.targetBranch;
  const { repository, targetBranch, createdBranch } = await github.call(async (client) => {
    const found = await client.repositoryById(body.githubRepositoryId);
    if (!found || found.ownerLogin.toLowerCase() !== github.connection.ownerLogin.toLowerCase()) throw githubNotFound();
    if ('existing' in target) {
      const branch = await client.branch(found.ownerLogin, found.name, target.existing);
      if (!branch) throw branchNotFound();
      await assertTargetable(client, found.ownerLogin, found.name, branch);
      return { repository: found, targetBranch: branch.name, createdBranch: false };
    }
    const from = await client.branch(found.ownerLogin, found.name, target.create.from);
    if (!from) throw branchNotFound();
    // A branch that loses a concurrent link stays on GitHub (edge case 13, documented).
    await client.createBranch(found.ownerLogin, found.name, target.create.name, from.sha);
    access.branchPages.invalidate(ctx.organizationId, found.id);
    return { repository: found, targetBranch: target.create.name, createdBranch: true };
  });
  const externalUrl = repository.htmlUrl.startsWith('https://') ? repository.htmlUrl : null;
  try {
    return await prisma.$transaction(async (tx) => {
      if (!(await lockProject(tx, ctx.organizationId, project.id))) throw notFound('Project');
      const current = await tx.project.findUniqueOrThrow({ where: { id: project.id }, select: { id: true, status: true } });
      const again = await linkIneligibility(tx, ctx.organizationId, current);
      if (again) throw conflict(INELIGIBLE[again], { reason: again });
      const row = await tx.repository.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: project.id,
          provider: 'github',
          origin: 'linked',
          status: 'provisioning',
          githubRepositoryId: BigInt(repository.id),
          githubOwner: repository.ownerLogin,
          name: repository.name,
          defaultBranch: repository.defaultBranch,
          targetBranch,
          createdTargetBranch: createdBranch,
          externalUrl,
          templateVersion: null,
        },
        select: { id: true, organizationId: true, projectId: true },
      });
      await enqueueRepositoryJob(tx, queue, row, { repositoryId: row.id, operation: 'link' });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.REPOSITORY_LINKED,
        targetType: 'repository',
        targetId: row.id,
        metadata: { projectId: project.id, projectName: project.name, fullName: repository.fullName, targetBranch, createdBranch },
        ip,
      });
      return loadRepositorySummary(tx, ctx.organizationId, row.id);
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    // The unique indexes are the final arbiter: name the one this request lost on.
    const sameProject = await prisma.repository.findFirst({ where: { organizationId: ctx.organizationId, projectId: project.id }, select: { id: true } });
    throw sameProject ? conflict(INELIGIBLE.project_repository_exists, { reason: 'project_repository_exists' }) : alreadyLinked();
  }
}

/** POST /repositories/:id/link/retry (ADMIN, REQ-19): "Check again" for a linked repository whose link failed. */
export async function retryLink(prisma: PrismaClient, queue: string, ctx: OrgContext, id: string, ip: string | null): Promise<RepositorySummary> {
  const found = await findRepository(prisma, ctx, id);
  return prisma.$transaction(async (tx) => {
    await lockProject(tx, ctx.organizationId, found.projectId);
    const row = await findRepository(tx, ctx, id);
    if (row.origin !== 'linked' || row.status !== 'failed') {
      throw conflict('Only a linked repository whose check failed can be checked again.', { reason: 'repository_not_failed' });
    }
    await tx.repository.update({ where: { id: row.id }, data: { status: 'provisioning', failureDetail: null, incompatibleReason: null } });
    await enqueueRepositoryJob(tx, queue, row, { repositoryId: row.id, operation: 'link' });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.REPOSITORY_LINK_RETRIED,
      targetType: 'repository',
      targetId: row.id,
      metadata: { projectId: row.projectId, projectName: row.project.name, fullName: `${row.githubOwner ?? ''}/${row.name}` },
      ip,
    });
    return loadRepositorySummary(tx, ctx.organizationId, row.id);
  });
}

/**
 * DELETE /projects/:id/repository/link (ADMIN, REQ-20, A-5): removes a failed linked repository nothing uses yet, so the
 * project can be linked again or get a created repository. Branches and protection on GitHub stay as they are.
 */
export async function removeLink(prisma: PrismaClient, ctx: OrgContext, projectId: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (!(await lockProject(tx, ctx.organizationId, projectId))) throw notFound('Project');
    const row = await tx.repository.findFirst({ where: { organizationId: ctx.organizationId, projectId }, include: repositoryInclude });
    if (!row) throw notFound('Repository');
    if (row.origin !== 'linked' || row.status !== 'failed') {
      throw conflict('Only a linked repository whose check failed can be removed.', { reason: 'repository_not_failed' });
    }
    const where = { organizationId: ctx.organizationId, repositoryId: row.id };
    // One connection in a transaction: these run one after another.
    const pullRequests = await tx.pullRequest.count({ where });
    const defects = await tx.defect.count({ where });
    const audits = await tx.dependencyAudit.count({ where });
    const releases = await tx.release.count({ where });
    const jobs = await tx.job.count({
      where: { organizationId: ctx.organizationId, kind: 'repository', status: { in: ['queued', 'leased'] }, payload: { path: ['repositoryId'], equals: row.id } },
    });
    if (pullRequests + defects + audits + releases + jobs > 0) {
      throw conflict('This repository is already in use, so its link can no longer be removed.', { reason: 'repository_in_use' });
    }
    await tx.repository.delete({ where: { id: row.id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.REPOSITORY_LINK_REMOVED,
      targetType: 'repository',
      targetId: row.id,
      metadata: { projectId, projectName: row.project.name, fullName: `${row.githubOwner ?? ''}/${row.name}` },
      ip,
    });
  });
}

/** GET /repositories/:id/branches (any member, REQ-21): the repository's GitHub branches, 30 per page. */
export async function listRepositoryBranches(
  prisma: PrismaClient,
  access: GitHubAccess,
  ctx: OrgContext,
  id: string,
  cursor: string | undefined,
  charge: ProxyCharge = NO_CHARGE,
): Promise<RepositoryGitHubBranchListResponse> {
  const row = await findRepository(prisma, ctx, id);
  const github = await githubFor(prisma, access, ctx, row, 404);
  const page = Number(cursor ?? '1');
  return github.call(async (client) => {
    const repository = await resolveOnGitHub(client, github, row);
    // F1: protection read only where needed, at most 5 at once, every call charged, the page cached 30 s.
    const branches = await branchPageWithProtection(access, client, {
      organizationId: ctx.organizationId,
      repositoryKey: repositoryCacheKey(row, repository),
      owner: repository.owner,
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
      isTarget: branch.name === row.targetBranch,
    }));
    return { items, nextCursor: branches.hasNext && page < 9999 ? String(page + 1) : null };
  });
}

/** POST /repositories/:id/branches (ADMIN, REQ-22): a branch from a branch's head or a commit. */
export async function createRepositoryBranch(
  prisma: PrismaClient,
  access: GitHubAccess,
  ctx: OrgContext,
  id: string,
  body: CreateBranchBody,
  ip: string | null,
): Promise<CreateBranchResponse> {
  const row = await findRepository(prisma, ctx, id);
  const github = await githubFor(prisma, access, ctx, row, 404);
  if (row.status === 'provisioning') throw repositoryUpdating();
  const sha = await github.call(async (client) => {
    const repository = await resolveOnGitHub(client, github, row);
    const head = 'branch' in body.from ? (await client.branch(repository.owner, repository.name, body.from.branch))?.sha : await client.commit(repository.owner, repository.name, body.from.sha);
    if (!head) throw branchNotFound();
    await client.createBranch(repository.owner, repository.name, body.name, head);
    // The new branch shows at once: this repository's cached branch pages are dropped (F1).
    access.branchPages.invalidate(ctx.organizationId, repositoryCacheKey(row, repository));
    return head;
  });
  await prisma.$transaction((tx) =>
    recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.REPOSITORY_BRANCH_CREATED,
      targetType: 'repository',
      targetId: row.id,
      metadata: { projectId: row.projectId, branch: body.name, from: 'branch' in body.from ? body.from.branch : body.from.sha },
      ip,
    }),
  );
  return { name: body.name, sha };
}

function blockedError(reason: Awaited<ReturnType<typeof targetChangeBlockedReason>>): AppError | null {
  switch (reason) {
    case null:
      return null;
    case 'updating':
      return repositoryUpdating();
    case 'link_failed':
      return conflict('The link check of this repository failed: check it again or remove the link first.', { reason: 'link_failed' });
    case 'open_pull_request':
    case 'run_in_progress':
      return conflict('The target branch can’t change while an agent pull request is open or an engineering task is running.', {
        reason: 'target_branch_busy',
        blockedReason: reason,
      });
  }
}

/**
 * PUT /repositories/:id/target-branch (ADMIN, REQ-23): asks the worker to switch agents to an existing branch. Refused
 * (no state change, no job) when unchanged, busy, updating, link failed, missing on GitHub or protected by other rules.
 */
export async function setTargetBranch(
  prisma: PrismaClient,
  access: GitHubAccess,
  queue: string,
  ctx: OrgContext,
  id: string,
  body: SetTargetBranchBody,
  ip: string | null,
): Promise<RepositorySummary> {
  const row = await findRepository(prisma, ctx, id);
  if (row.provider !== 'github') throw branchesUnavailable(409);
  if (body.branch === row.targetBranch) throw conflict('This branch is already the target branch.', { reason: 'target_branch_unchanged' });
  const blocked = blockedError(await targetChangeBlockedReason(prisma, ctx.organizationId, row));
  if (blocked) throw blocked;
  const github = await githubFor(prisma, access, ctx, row, 409);
  await github.call(async (client) => {
    const repository = await resolveOnGitHub(client, github, row);
    const branch = await client.branch(repository.owner, repository.name, body.branch);
    if (!branch) throw branchNotFound();
    await assertTargetable(client, repository.owner, repository.name, branch);
  });
  return prisma.$transaction(async (tx) => {
    await lockProject(tx, ctx.organizationId, row.projectId);
    const current = await findRepository(tx, ctx, id);
    if (body.branch === current.targetBranch) throw conflict('This branch is already the target branch.', { reason: 'target_branch_unchanged' });
    const again = blockedError(await targetChangeBlockedReason(tx, ctx.organizationId, current));
    if (again) throw again;
    await tx.repository.update({ where: { id: current.id }, data: { status: 'provisioning', pendingTargetBranch: body.branch } });
    await enqueueRepositoryJob(tx, queue, current, { repositoryId: current.id, operation: 'retarget', branch: body.branch });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.REPOSITORY_TARGET_BRANCH_CHANGED,
      targetType: 'repository',
      targetId: current.id,
      metadata: { projectId: current.projectId, from: current.targetBranch, to: body.branch },
      ip,
    });
    return loadRepositorySummary(tx, ctx.organizationId, current.id);
  });
}

