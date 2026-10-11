import 'server-only';
import { cache } from 'react';
import { type ArtifactKind, artifactDetailSchema, artifactListResponseSchema, handoffListResponseSchema } from '@aico/shared';
import { apiGet } from '../api/client';

export const ARTIFACTS_PAGE = 25;

/** Newest first, the latest version per task (A-23, U-3). */
export function loadArtifacts(filters: { projectId?: string | undefined; kind?: ArtifactKind | undefined; cursor?: string | undefined }) {
  const query = new URLSearchParams({ limit: String(ARTIFACTS_PAGE) });
  if (filters.projectId) query.set('projectId', filters.projectId);
  if (filters.kind) query.set('kind', filters.kind);
  if (filters.cursor) query.set('cursor', filters.cursor);
  return apiGet(`/api/v1/artifacts?${query.toString()}`, artifactListResponseSchema);
}

/** Memoized per request so the page and its generateMetadata share one API call (one verified store read). */
export const getArtifact = cache((id: string) => apiGet(`/api/v1/artifacts/${id}`, artifactDetailSchema));

export function loadHandoffs(projectId: string) {
  return apiGet(`/api/v1/projects/${projectId}/handoffs`, handoffListResponseSchema);
}
