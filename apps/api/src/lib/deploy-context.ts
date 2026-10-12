import { type Env, maxEnvironmentsPerOrganization } from '../env.ts';

/**
 * Phase 6: where deploy jobs go and the environment limits the API checks before the worker does (WORKER_DEPLOY_QUEUE,
 * WORKER_MAX_RUNNING_ENVIRONMENTS, WORKER_MAX_ENVIRONMENTS_PER_ORG; all must match the worker's).
 */
export interface DeployContext {
  deployQueue: string;
  maxRunningEnvironments: number;
  maxEnvironmentsPerOrganization: number;
}

export function deployContextOf(env: Pick<Env, 'WORKER_DEPLOY_QUEUE' | 'WORKER_MAX_RUNNING_ENVIRONMENTS' | 'WORKER_MAX_ENVIRONMENTS_PER_ORG'>): DeployContext {
  return { deployQueue: env.WORKER_DEPLOY_QUEUE, maxRunningEnvironments: env.WORKER_MAX_RUNNING_ENVIRONMENTS, maxEnvironmentsPerOrganization: maxEnvironmentsPerOrganization(env) };
}
