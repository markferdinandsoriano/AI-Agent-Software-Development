import type { EnvironmentReleaseRef, EnvironmentSummary } from '@aico/shared';
import { isReleaseStop } from './format';

/** "v0.1.0" once released, the candidate tag otherwise. */
export const servedTag = (release: EnvironmentReleaseRef | null): string | null =>
  release ? (release.status === 'released' ? `v${release.version}` : release.tag) : null;

export interface ProjectEnvironments {
  project: EnvironmentSummary['project'];
  staging: EnvironmentSummary | null;
  production: EnvironmentSummary | null;
  /** The newest deployment of either environment (the list orders projects by it, V-11). */
  lastActivity: string;
}

/** Environments grouped per project, most recently deployed first (Phase 6 ux §8.1 item 8, V-11). */
export function groupByProject(items: readonly EnvironmentSummary[]): ProjectEnvironments[] {
  const groups = new Map<string, ProjectEnvironments>();
  for (const env of items) {
    const group = groups.get(env.project.id) ?? { project: env.project, staging: null, production: null, lastActivity: '' };
    group[env.name] = env;
    const at = env.lastDeployment?.createdAt ?? env.updatedAt;
    if (at > group.lastActivity) group.lastActivity = at;
    groups.set(env.project.id, group);
  }
  return [...groups.values()].sort((a, b) => b.lastActivity.localeCompare(a.lastActivity) || a.project.name.localeCompare(b.project.name));
}

/** The released tag behind a REQ-130 staging stop: what the project's production serves. */
export function releaseStopTag(group: ProjectEnvironments): string | null {
  if (!group.staging || !isReleaseStop('staging', group.staging.lastDeployment)) return null;
  return servedTag(group.production?.currentRelease ?? null);
}
