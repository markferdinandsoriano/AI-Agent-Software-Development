import 'server-only';
import { cache } from 'react';
import { approvalListResponseSchema, defectDetailSchema, defectListResponseSchema, reviewDetailSchema } from '@aico/shared';
import { apiGet } from '../api/client';
import type { DefectFilters } from '../quality/defects';

/** 50 per page (Phase 5 ux §6.1), newest first. */
export const DEFECTS_PAGE = 50;

/** GET /defects with single-value filters (U-6); `counts` are the API's facets over the other filters. */
export function loadDefects(filters: DefectFilters, limit = DEFECTS_PAGE) {
  const query = new URLSearchParams({ limit: String(limit) });
  for (const key of ['projectId', 'pullRequestId', 'taskId', 'releaseId', 'status', 'severity', 'source', 'cursor'] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  return apiGet(`/api/v1/defects?${query.toString()}`, defectListResponseSchema);
}

/** Memoized per request so the page and its generateMetadata share one API call. */
export const getDefect = cache((id: string) => apiGet(`/api/v1/defects/${id}`, defectDetailSchema));

/** One review with its sha256-verified document (500 ARTIFACT_UNAVAILABLE when the document failed its check). */
export const getReview = cache((id: string) => apiGet(`/api/v1/reviews/${id}`, reviewDetailSchema));

/** Pending approvals (the quality-gate card on a pull request page is the one whose id the pull request names). */
export const getPendingApprovals = cache(() => apiGet('/api/v1/approvals?status=pending&limit=100', approvalListResponseSchema));

/** Recent rejected approvals: who rejected a pull request's quality gate (the pull request names no approval then). */
export const getRejectedApprovals = cache(() => apiGet('/api/v1/approvals?status=rejected&limit=100', approvalListResponseSchema));
