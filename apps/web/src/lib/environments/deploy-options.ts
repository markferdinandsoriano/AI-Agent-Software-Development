import type { ReleaseSummary } from '@aico/shared';
import { formatDateTime } from '../format';
import { releaseStatusWord, releaseVerdictBadge } from '../releases/format';

export interface DeployOption {
  id: string;
  tag: string;
  statusWord: string;
  date: string;
  commitShort: string;
  verdictWord: string | null;
  current: boolean;
}

/**
 * The releases a deploy dialog offers (Phase 6 ux §9.5.1), newest first: staging takes any release of the project with
 * an image; production only verified or released ones. The environment's current release stays listed, marked
 * "(running now)" (and not selectable for production, H5).
 */
export function deployOptions(releases: readonly ReleaseSummary[], environment: 'staging' | 'production', currentReleaseId: string | null): DeployOption[] {
  return releases
    .filter((release) => release.imageAvailable && (environment === 'staging' || release.status === 'verified' || release.status === 'released'))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((release) => ({
      id: release.id,
      tag: release.finalTag ?? release.tag,
      statusWord: releaseStatusWord(release.status),
      date: formatDateTime(release.createdAt),
      commitShort: release.commitShort,
      verdictWord: release.verdict ? releaseVerdictBadge(release.verdict).label.toLowerCase() : null,
      current: release.id === currentReleaseId,
    }));
}
