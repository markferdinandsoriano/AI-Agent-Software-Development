import { RELEASE_STATUSES } from '@aico/shared';

/** The Releases list filters (Phase 6 ux §4.1): single-select project and status, and the cursor. */
export interface ReleaseFilters {
  projectId?: string | undefined;
  status?: string | undefined;
  cursor?: string | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pick = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Unknown values are dropped before the API call (§4.3, Phase 5 U-9). */
export function parseReleaseFilters(params: Record<string, string | string[] | undefined>): ReleaseFilters {
  const uuid = (key: string) => {
    const value = pick(params[key]);
    return value && UUID.test(value) ? value : undefined;
  };
  const status = pick(params.status);
  return {
    projectId: uuid('projectId'),
    status: status && (RELEASE_STATUSES as readonly string[]).includes(status) ? status : undefined,
    cursor: uuid('cursor'),
  };
}

export function releasesHref(filters: ReleaseFilters): string {
  const query = new URLSearchParams();
  for (const key of ['projectId', 'status', 'cursor'] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  const text = query.toString();
  return text ? `/releases?${text}` : '/releases';
}

/** A valid UUID or undefined (environment filters, cursors). */
export const uuidParam = (value: string | string[] | undefined): string | undefined => {
  const one = pick(value);
  return one && UUID.test(one) ? one : undefined;
};
