import type { Prisma } from '@aico/database';
import { CODING_ROLES, type TargetChangeBlockedReason } from '@aico/shared';
import { codingOrReleaseTaskWhere } from '../github/eligibility.ts';

/**
 * Why the target branch can't change now (REQ-23, G-11). Busy = an open agent pull request, a coding or release run
 * queued or running (or its `run_task` job queued or leased), or the repository updating (`provisioning`, or a created
 * repository whose provisioning failed and is set up again by its next run). A linked
 * repository whose link check failed is fixed with retry or remove first. Local repositories never retarget (null:
 * the route refuses them with `branches_unavailable`).
 */
export async function targetChangeBlockedReason(
  db: Prisma.TransactionClient,
  organizationId: string,
  repository: { id: string; projectId: string; provider: 'local' | 'github'; origin: 'created' | 'linked'; status: 'provisioning' | 'ready' | 'failed' },
): Promise<TargetChangeBlockedReason | null> {
  if (repository.provider === 'local') return null;
  if (repository.status === 'provisioning') return 'updating';
  if (repository.origin === 'linked' && repository.status === 'failed') return 'link_failed';
  // A created repository whose provisioning failed is set up again by its next coding run: no target change meanwhile
  // (the retarget job would otherwise mark a repository that never reached GitHub ready).
  if (repository.status === 'failed') return 'updating';
  const open = await db.pullRequest.findFirst({ where: { organizationId, repositoryId: repository.id, status: 'open' }, select: { id: true } });
  if (open) return 'open_pull_request';
  const run = await db.agentRun.findFirst({
    where: { organizationId, projectId: repository.projectId, status: { in: ['queued', 'running'] }, task: codingOrReleaseTaskWhere },
    select: { id: true },
  });
  if (run) return 'run_in_progress';
  const roles = [...CODING_ROLES];
  // Materialized first: only this project's queued run_task jobs reach the uuid cast (their payload is { taskId }).
  const jobs = await db.$queryRaw<{ id: string }[]>`
    WITH due AS MATERIALIZED (
      SELECT j.payload->>'taskId' AS "taskId" FROM "Job" j
      WHERE j."projectId" = ${repository.projectId}::uuid AND j."organizationId" = ${organizationId}::uuid
        AND j.kind = 'run_task' AND j.status IN ('queued', 'leased')
    )
    SELECT t.id FROM due JOIN "Task" t ON t.id = due."taskId"::uuid
    WHERE t."assigneeRole"::text = ANY(${roles}) OR t.kind = 'release'
    LIMIT 1`;
  return jobs.length > 0 ? 'run_in_progress' : null;
}
