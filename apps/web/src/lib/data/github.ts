import 'server-only';
import { cache } from 'react';
import { githubConnectionSchema, repositoryGitHubBranchListResponseSchema } from '@aico/shared';
import { apiGet } from '../api/client';
import { GITHUB_TIMEOUT_MS } from '../api/request';

/** GET /github/connection (any member; database only, so the default timeout). Memoized per request. */
export const getGitHubConnection = cache(() => apiGet('/api/v1/github/connection', githubConnectionSchema));

/** GET /repositories/:id/branches (any member, GitHub-proxied: 30 s, REQ-53). `cursor` is a page number from 2. */
export function loadRepositoryGitHubBranches(repositoryId: string, cursor: string | undefined) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  return apiGet(`/api/v1/repositories/${repositoryId}/branches${query}`, repositoryGitHubBranchListResponseSchema, { timeoutMs: GITHUB_TIMEOUT_MS });
}
