import type { Prisma } from '@aico/database';
import { type AgentRole, CODING_ROLES, isCodingRole, type ProjectStatus } from '@aico/shared';

/** Projects that may get a linked repository (A-16). */
export const LINKABLE_PROJECT_STATUSES: readonly ProjectStatus[] = ['active', 'paused'];

/** Tasks whose first run creates (or needs) the repository: coding roles and the release task (C-5). */
export function isCodingOrReleaseTask(task: { assigneeRole: AgentRole; kind: 'work' | 'release' }): boolean {
  return isCodingRole(task.assigneeRole) || task.kind === 'release';
}

export const codingOrReleaseTaskWhere = {
  OR: [{ assigneeRole: { in: [...CODING_ROLES] } }, { kind: 'release' }],
} satisfies Prisma.TaskWhereInput;

export type LinkIneligibility = 'project_not_open' | 'project_repository_exists' | 'project_coding_started';

/**
 * Why a project can't be linked now (REQ-13, REQ-14): not active or paused; it has a repository; a coding or release
 * run started (the first one creates the repository). Run inside the link transaction under the project lock too.
 */
export async function linkIneligibility(
  db: Prisma.TransactionClient,
  organizationId: string,
  project: { id: string; status: ProjectStatus },
): Promise<LinkIneligibility | null> {
  if (!LINKABLE_PROJECT_STATUSES.includes(project.status)) return 'project_not_open';
  const repository = await db.repository.findFirst({ where: { organizationId, projectId: project.id }, select: { id: true } });
  if (repository) return 'project_repository_exists';
  const run = await db.agentRun.findFirst({ where: { organizationId, projectId: project.id, task: codingOrReleaseTaskWhere }, select: { id: true } });
  return run ? 'project_coding_started' : null;
}
