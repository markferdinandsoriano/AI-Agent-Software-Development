import 'server-only';
import { cache } from 'react';
import {
  environmentDetailSchema,
  environmentListResponseSchema,
  type MemberRole,
  memberListResponseSchema,
  releaseDetailSchema,
  releaseListResponseSchema,
  releaseReviewDetailSchema,
} from '@aico/shared';
import { apiGet } from '../api/client';
import type { ApiResult } from '../api/request';
import type { ReleaseFilters } from '../releases/filters';

/** 50 per page, newest first (Phase 6 ux §4.1 item 6). */
export const RELEASES_PAGE = 50;
/** Deployment history page on the environment detail (§9.6). */
export const DEPLOYMENTS_PAGE = 50;

export function loadReleases(filters: ReleaseFilters, limit = RELEASES_PAGE) {
  const query = new URLSearchParams({ limit: String(limit) });
  for (const key of ['projectId', 'status', 'cursor'] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  return apiGet(`/api/v1/releases?${query.toString()}`, releaseListResponseSchema);
}

/** Memoized per request so the page and its generateMetadata share one API call. */
export const getRelease = cache((id: string) => apiGet(`/api/v1/releases/${id}`, releaseDetailSchema));

/** One release review with its sha256-verified document (500 ARTIFACT_UNAVAILABLE when the document failed its check). */
export const getReleaseReview = cache((id: string) => apiGet(`/api/v1/release-reviews/${id}`, releaseReviewDetailSchema));

/** Every environment of the organization (or one project's), with the host capacity, the freeze and the next window. */
export const loadEnvironments = cache((projectId?: string) => {
  const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
  return apiGet(`/api/v1/environments${query}`, environmentListResponseSchema);
});

export const getEnvironment = cache((id: string, cursor: string | undefined) => {
  const query = new URLSearchParams({ limit: String(DEPLOYMENTS_PAGE) });
  if (cursor) query.set('cursor', cursor);
  return apiGet(`/api/v1/environments/${id}?${query.toString()}`, environmentDetailSchema);
});

const MEMBER_PAGES = 5;

/**
 * Member roles (GET /members is readable by every role): the separation-of-duties readiness note counts the members
 * who can approve (Phase 6 ux §14.2 item 7). At most 500 members are read; that is far more than an organization has.
 */
export const loadMemberRoles = cache(async (): Promise<ApiResult<MemberRole[]>> => {
  const roles: MemberRole[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MEMBER_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const result = await apiGet(`/api/v1/members?${query.toString()}`, memberListResponseSchema);
    if (!result.ok) return result;
    roles.push(...result.data.items.map((member) => member.role));
    cursor = result.data.nextCursor;
    if (!cursor) break;
  }
  return { ok: true, data: roles, sessionToken: null };
});
