'use client';

import { useEffect, useState } from 'react';
import {
  type ActivitySnapshot,
  type ApprovalsSnapshot,
  type ArtifactsSnapshot,
  type BoardSnapshot,
  type ConversationsSnapshot,
  type DefectSnapshot,
  type DefectsSnapshot,
  type UsageSnapshot,
  describeActivityChanges,
  describeDefectChanges,
  describeDefectListChanges,
  describeApprovalChanges,
  describeArtifactChanges,
  describeBoardChanges,
  describeUsageChanges,
  describeHandoffChanges,
} from '@/lib/live/announcements';
import {
  describeEnvironmentChanges,
  describeEnvironmentListChanges,
  describeReleaseChanges,
  describeReleaseListChanges,
  type EnvironmentSnapshot,
  type EnvironmentsSnapshot,
  type ReleaseSnapshot,
  type ReleasesSnapshot,
} from '@/lib/live/delivery-announcements';
import {
  describeImportChanges,
  describeMcpConnectionChanges,
  describeMcpListChanges,
  type ImportSnapshot,
  type McpConnectionSnapshot,
  type McpListSnapshot,
} from '@/lib/live/mcp-announcements';
import { describeStatusChanges, type StatusSnapshot } from '@/lib/projects/announce';
import {
  describePullRequestChanges,
  describeRepositoryChanges,
  describeRepositoryListChanges,
  type PullRequestSnapshot,
  type RepositoryListSnapshot,
  type RepositorySnapshot,
} from '@/lib/repositories/announce';
import { type LiveOptions, useLiveConnection, useLiveEvents } from './live-events';

/** Cleared afterwards so a screen reader user moving through the page doesn't find a stale message. */
export const MESSAGE_CLEAR_MS = 5000;
export const STOPPED_MESSAGE = 'Updates stopped: the page couldn’t refresh.';
export const FALLBACK_MESSAGE = 'Live updates are unavailable. The page refreshes every 10 seconds.';
/** A page that doesn't poll (`live.poll` false) says so instead of promising refreshes. */
export const FALLBACK_NO_POLL_MESSAGE = 'Live updates are unavailable. Reload the page to see the latest figures.';
export const RESTORED_MESSAGE = 'Live updates restored.';

interface Reset {
  /**
   * Identifies the user's filters (or page). When it changes the content was replaced on purpose, so nothing is
   * diffed; `resetMessage` (the filter result, e.g. "12 tasks.") is announced instead.
   */
  resetKey?: string;
  resetMessage?: string;
  /** How the page follows the stream (default: polls while the stream is down, 300 ms / 2 s refreshes). */
  live?: LiveOptions | undefined;
}

export type LiveRegionProps = Reset &
  (
    | { scope: 'project'; projectId: string; snapshot: StatusSnapshot | null }
    | { scope: 'tasks'; snapshot: BoardSnapshot | null }
    | { scope: 'activity'; snapshot: ActivitySnapshot | null }
    | { scope: 'approvals'; snapshot: ApprovalsSnapshot | null }
    | { scope: 'usage'; snapshot: UsageSnapshot | null }
    | { scope: 'artifacts'; snapshot: ArtifactsSnapshot | null }
    | { scope: 'conversations'; projectId: string | undefined; snapshot: ConversationsSnapshot | null }
    | { scope: 'repositories'; snapshot: RepositoryListSnapshot | null }
    | { scope: 'repository'; repositoryId: string; snapshot: RepositorySnapshot | null }
    | { scope: 'pullRequest'; pullRequestId: string; taskIds: readonly string[]; projectId?: string; snapshot: PullRequestSnapshot | null }
    | { scope: 'defects'; filters: { projectId?: string | undefined; pullRequestId?: string | undefined; taskId?: string | undefined }; snapshot: DefectsSnapshot | null }
    | { scope: 'defect'; defectId: string; projectId: string | undefined; snapshot: DefectSnapshot | null }
    | { scope: 'releases'; projectId: string | undefined; snapshot: ReleasesSnapshot | null }
    | { scope: 'release'; releaseId: string; projectId: string | undefined; snapshot: ReleaseSnapshot | null }
    | { scope: 'environments'; projectId: string | undefined; snapshot: EnvironmentsSnapshot | null }
    | { scope: 'environment'; environmentId: string; projectId: string | undefined; snapshot: EnvironmentSnapshot | null }
    | { scope: 'mcp'; snapshot: McpListSnapshot | null }
    | { scope: 'mcpConnection'; connectionId: string; snapshot: McpConnectionSnapshot | null }
    | { scope: 'importBoard'; connectionId: string | undefined; boardId: string | undefined; snapshot: ImportSnapshot | null }
  );

function describe(props: LiveRegionProps, previous: unknown): string {
  if (!previous || !props.snapshot) return '';
  switch (props.scope) {
    case 'project':
      return describeStatusChanges(previous as StatusSnapshot, props.snapshot);
    case 'tasks':
      return describeBoardChanges(previous as BoardSnapshot, props.snapshot);
    case 'activity':
      return describeActivityChanges(previous as ActivitySnapshot, props.snapshot);
    case 'approvals':
      return describeApprovalChanges(previous as ApprovalsSnapshot, props.snapshot);
    case 'usage':
      return describeUsageChanges(previous as UsageSnapshot, props.snapshot);
    case 'artifacts':
      return describeArtifactChanges(previous as ArtifactsSnapshot, props.snapshot);
    case 'conversations':
      return describeHandoffChanges(previous as ConversationsSnapshot, props.snapshot);
    case 'repositories':
      return describeRepositoryListChanges(previous as RepositoryListSnapshot, props.snapshot);
    case 'repository':
      return describeRepositoryChanges(previous as RepositorySnapshot, props.snapshot);
    case 'pullRequest':
      return describePullRequestChanges(previous as PullRequestSnapshot, props.snapshot);
    case 'defects':
      return describeDefectListChanges(previous as DefectsSnapshot, props.snapshot);
    case 'defect':
      return describeDefectChanges(previous as DefectSnapshot, props.snapshot);
    case 'releases':
      return describeReleaseListChanges(previous as ReleasesSnapshot, props.snapshot);
    case 'release':
      return describeReleaseChanges(previous as ReleaseSnapshot, props.snapshot);
    case 'environments':
      return describeEnvironmentListChanges(previous as EnvironmentsSnapshot, props.snapshot);
    case 'environment':
      return describeEnvironmentChanges(previous as EnvironmentSnapshot, props.snapshot);
    case 'mcp':
      return describeMcpListChanges(previous as McpListSnapshot, props.snapshot);
    case 'mcpConnection':
      return describeMcpConnectionChanges(previous as McpConnectionSnapshot, props.snapshot);
    case 'importBoard':
      return describeImportChanges(previous as ImportSnapshot, props.snapshot);
  }
}

/**
 * A live page's single polite live region, and its live subscription. Pages render it as the first child of every
 * branch (including the error state, with `snapshot={null}`), so a refresh never remounts it. It announces only what
 * changed between two renders, once; never on first render, and never costs, tokens or times.
 */
export function LiveRegion(props: LiveRegionProps) {
  const projectId =
    props.scope === 'project' ||
    props.scope === 'conversations' ||
    props.scope === 'pullRequest' ||
    props.scope === 'defect' ||
    props.scope === 'releases' ||
    props.scope === 'release' ||
    props.scope === 'environments' ||
    props.scope === 'environment'
      ? props.projectId
      : props.scope === 'defects'
        ? props.filters.projectId
        : undefined;
  const defectsFilters = props.scope === 'defects' ? props.filters : null;
  useLiveEvents(props.scope, {
    ...(projectId ? { projectId } : {}),
    ...(props.scope === 'repository' ? { repositoryId: props.repositoryId } : {}),
    ...(props.scope === 'pullRequest' ? { pullRequestId: props.pullRequestId, taskIds: props.taskIds } : {}),
    ...(defectsFilters?.pullRequestId ? { pullRequestId: defectsFilters.pullRequestId } : {}),
    ...(defectsFilters?.taskId ? { taskIds: [defectsFilters.taskId] } : {}),
    ...(props.scope === 'defect' ? { defectId: props.defectId } : {}),
    ...(props.scope === 'release' ? { releaseId: props.releaseId } : {}),
    ...(props.scope === 'environment' ? { environmentId: props.environmentId } : {}),
    ...(props.scope === 'mcpConnection' ? { connectionId: props.connectionId } : {}),
    ...(props.scope === 'importBoard' && props.connectionId ? { connectionId: props.connectionId } : {}),
    ...(props.scope === 'importBoard' && props.boardId ? { boardId: props.boardId } : {}),
    ...props.live,
  });
  const signature = JSON.stringify(props.snapshot);
  const resetKey = props.resetKey ?? '';
  const [seen, setSeen] = useState({ signature, resetKey, snapshot: props.snapshot as unknown });
  const [message, setMessage] = useState('');
  // A second message inside the clear window is appended, so the first one is not lost.
  const announce = (next: string) => setMessage((current) => (current ? `${current} ${next}` : next));
  if (seen.signature !== signature || seen.resetKey !== resetKey) {
    setSeen({ signature, resetKey, snapshot: props.snapshot });
    if (seen.resetKey !== resetKey) {
      if (props.snapshot && props.resetMessage) announce(props.resetMessage);
    } else if (seen.snapshot && props.snapshot) {
      const changes = describe(props, seen.snapshot);
      if (changes) announce(changes);
    } else if (seen.snapshot && !props.snapshot && props.scope === 'project') {
      announce(STOPPED_MESSAGE);
    }
  }

  const { state } = useLiveConnection();
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    if (state === 'fallback') announce(props.live?.poll === false ? FALLBACK_NO_POLL_MESSAGE : FALLBACK_MESSAGE);
    else if (state === 'live' && seenState === 'fallback') announce(RESTORED_MESSAGE);
  }

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), MESSAGE_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [message]);

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  );
}
