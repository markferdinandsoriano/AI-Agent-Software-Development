import 'server-only';
import { type Agent, agentListResponseSchema, type Department, departmentListResponseSchema } from '@aico/shared';
import { apiGet } from '../api/client';
import type { ApiResult } from '../api/request';

const MAX_AGENT_PAGES = 10;

export async function loadAllAgents(departmentId?: string): Promise<ApiResult<Agent[]>> {
  const agents: Agent[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_AGENT_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    if (departmentId) query.set('departmentId', departmentId);
    const result = await apiGet(`/api/v1/agents?${query.toString()}`, agentListResponseSchema);
    if (!result.ok) return result;
    agents.push(...result.data.items);
    cursor = result.data.nextCursor;
    if (!cursor) break;
  }
  return { ok: true, data: agents, sessionToken: null };
}

export async function loadOrganization(): Promise<ApiResult<{ departments: Department[]; agents: Agent[] }>> {
  const [departments, agents] = await Promise.all([
    apiGet('/api/v1/departments', departmentListResponseSchema),
    loadAllAgents(),
  ]);
  if (!departments.ok) return departments;
  if (!agents.ok) return agents;
  return { ok: true, data: { departments: departments.data.items, agents: agents.data }, sessionToken: null };
}
