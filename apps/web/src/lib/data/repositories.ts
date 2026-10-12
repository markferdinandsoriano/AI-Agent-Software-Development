import 'server-only';
import { cache } from 'react';
import { pullRequestDetailSchema, repositoryDetailSchema, repositoryListResponseSchema } from '@aico/shared';
import { apiGet } from '../api/client';

/** 50 per page (REQ-27): at one repository per project, enough to scan without filters (U-1). */
export const REPOSITORIES_PAGE = 50;
/** Pull requests per page on the repository detail; the API allows at most 100 (analysis §9). */
export const PULL_REQUESTS_PAGE = 100;

export function loadRepositories(cursor: string | undefined) {
  const query = new URLSearchParams({ limit: String(REPOSITORIES_PAGE) });
  if (cursor) query.set('cursor', cursor);
  return apiGet(`/api/v1/repositories?${query.toString()}`, repositoryListResponseSchema);
}

/** Memoized per request so the page and its generateMetadata share one API call. */
export const getRepository = cache((id: string, cursor: string | undefined) => {
  const query = new URLSearchParams({ limit: String(PULL_REQUESTS_PAGE) });
  if (cursor) query.set('cursor', cursor);
  return apiGet(`/api/v1/repositories/${id}?${query.toString()}`, repositoryDetailSchema);
});

export const getPullRequest = cache((id: string) => apiGet(`/api/v1/pull-requests/${id}`, pullRequestDetailSchema));
