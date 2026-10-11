import 'server-only';
import { cache } from 'react';
import { type Agent, agentListResponseSchema, type Department, departmentListResponseSchema, organizationSettingsSchema } from '@aico/shared';
import { apiGet } from '../api/client';
import type { ApiResult } from '../api/request';

export const MAX_AGENT_PAGES = 10;
export const AGENT_PAGE_SIZE = 100;

export async function loadAllAgents(departmentId?: string): Promise<ApiResult<{ agents: Agent[]; truncated: boolean }>> {
  const agents: Agent[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_AGENT_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: String(AGENT_PAGE_SIZE) });
    if (cursor) query.set('cursor', cursor);
    if (departmentId) query.set('departmentId', departmentId);
    const result = await apiGet(`/api/v1/agents?${query.toString()}`, agentListResponseSchema);
    if (!result.ok) return result;
    agents.push(...result.data.items);
    cursor = result.data.nextCursor;
    if (!cursor) break;
  }
  return { ok: true, data: { agents, truncated: cursor !== null }, sessionToken: null };
}

export async function loadOrganization(): Promise<
  ApiResult<{ departments: Department[]; agents: Agent[]; agentsTruncated: boolean }>
> {
  const [departments, agents] = await Promise.all([
    apiGet('/api/v1/departments', departmentListResponseSchema),
    loadAllAgents(),
  ]);
  if (!departments.ok) return departments;
  if (!agents.ok) return agents;
  return {
    ok: true,
    data: { departments: departments.data.items, agents: agents.data.agents, agentsTruncated: agents.data.truncated },
    sessionToken: null,
  };
}

/** The organization's settings (limits, plan approval and, from Phase 5, the quality policy); every member may read them. */
export const getOrganizationSettings = cache(() => apiGet('/api/v1/organization/settings', organizationSettingsSchema));
