import { deploymentActionWord, deploymentPhaseWord, environmentLower } from '../environments/format';
import { phaseShort, releaseStatusWord } from '../releases/format';

/**
 * Live announcements of the Phase 6 pages (ux spec §4.3, §5.12, §8.3, §9.7): what changed between two renders, at most
 * two sentences, never costs or times, and never a focus move.
 */

const MAX = 2;
const cap = (sentences: string[]) => sentences.slice(0, MAX).join(' ');

// Releases list -----------------------------------------------------------------------------------------------------

export interface ReleasesSnapshot {
  /** Only the first cursor page announces. */
  newest: boolean;
  items: { id: string; tag: string; finalTag: string | null; project: string; status: string }[];
}

export function describeReleaseListChanges(previous: ReleasesSnapshot, next: ReleasesSnapshot): string {
  if (!next.newest) return '';
  const before = new Map(previous.items.map((item) => [item.id, item.status]));
  const sentences: string[] = [];
  for (const item of next.items) {
    const old = before.get(item.id);
    if (old === undefined) sentences.push(`New release candidate: ${item.tag} of “${item.project}”.`);
    else if (old !== item.status) {
      sentences.push(item.status === 'released' ? `${item.finalTag ?? item.tag} of “${item.project}” is in production.` : `${item.tag} of “${item.project}” is now ${releaseStatusWord(item.status)}.`);
    }
  }
  return cap(sentences);
}

// Release detail ----------------------------------------------------------------------------------------------------

export interface ReleaseSnapshot {
  tag: string;
  finalTag: string | null;
  status: string;
  phase: string | null;
  approval: { status: string; decidedBy: string | null } | null;
  reviews: { security: string | null; qa: string | null };
  securityBlocking?: number;
  qaBlocking?: number;
  inProduction: boolean;
  /** The tag production went back to after a failed production deploy of this release, if any. */
  rolledBackTo: string | null;
  freezeActive?: boolean;
}

const reviewWord = (verdict: string | null, blocking: number | undefined) =>
  verdict === 'changes_requested' ? `${blocking ?? 'some'} blocking` : verdict === 'skipped' ? 'off' : verdict === 'error' ? 'couldn’t complete' : (verdict ?? 'not run');

export function describeReleaseChanges(previous: ReleaseSnapshot, next: ReleaseSnapshot): string {
  const sentences: string[] = [];
  const oldApproval = previous.approval?.status ?? null;
  const newApproval = next.approval?.status ?? null;
  if (newApproval !== oldApproval) {
    if (newApproval === 'pending') sentences.push(`${next.tag} waits for a production decision.`);
    else if (newApproval === 'approved') sentences.push(`Production release approved by ${next.approval?.decidedBy ?? 'someone'}.`);
    else if (newApproval === 'rejected') sentences.push(`Production release rejected by ${next.approval?.decidedBy ?? 'someone'}.`);
  }
  const productionNow = next.inProduction && !previous.inProduction;
  if (next.phase !== null && next.phase !== previous.phase && !(newApproval === 'pending' && next.phase === 'awaiting_approval' && oldApproval !== 'pending')) {
    sentences.push(`${next.tag}: ${phaseShort(next.phase, { freezeActive: next.freezeActive ?? false })}.`);
  }
  const reviewsDone = (s: ReleaseSnapshot) => s.reviews.security !== null || s.reviews.qa !== null;
  if (reviewsDone(next) && !reviewsDone(previous)) {
    sentences.push(`Release reviews: security ${reviewWord(next.reviews.security, next.securityBlocking)}, QA ${reviewWord(next.reviews.qa, next.qaBlocking)}.`);
  }
  if (productionNow) sentences.push(`${next.finalTag ?? next.tag} is in production.`);
  if (next.rolledBackTo !== null && previous.rolledBackTo === null) sentences.push(`Production deploy failed and rolled back to ${next.rolledBackTo}.`);
  return cap(sentences);
}

// Environments ------------------------------------------------------------------------------------------------------

export interface EnvironmentsSnapshot {
  items: {
    id: string;
    project: string;
    name: string;
    health: string;
    status: string;
    last: { id: string; action: string; status: string } | null;
    /** The released tag when the last deployment is the REQ-130 staging stop. */
    releaseStopTag: string | null;
  }[];
}

const FINAL_WORDS: Record<string, string> = { succeeded: 'succeeded', failed: 'failed', rolled_back: 'rolled back automatically', cancelled: 'cancelled', rejected: 'rejected' };

export function describeEnvironmentListChanges(previous: EnvironmentsSnapshot, next: EnvironmentsSnapshot): string {
  const before = new Map(previous.items.map((item) => [item.id, item]));
  const sentences: string[] = [];
  for (const item of next.items) {
    const old = before.get(item.id);
    if (!old) continue;
    const where = `${item.project} ${environmentLower(item.name)}`;
    if (item.status === 'running' && old.health !== item.health) {
      if (item.health === 'unhealthy') sentences.push(`${where} is unhealthy.`);
      else if (item.health === 'healthy' && old.health === 'unhealthy') sentences.push(`${where} is healthy again.`);
    }
    const last = item.last;
    const changed = last && FINAL_WORDS[last.status] && (old.last?.id !== last.id || old.last.status !== last.status);
    if (changed && last) {
      if (item.releaseStopTag) sentences.push(`${item.project} staging stopped after ${item.releaseStopTag} reached production.`);
      else sentences.push(`${where}: ${deploymentActionWord(last.action).toLowerCase()} ${FINAL_WORDS[last.status]}.`);
    }
  }
  return cap(sentences);
}

export interface EnvironmentSnapshot {
  health: string;
  active: { id: string; action: string; tag: string | null; status: string; phase: string | null } | null;
  last: { id: string; action: string; tag: string | null; status: string } | null;
}

const what = (entry: { action: string; tag: string | null }) => `${deploymentActionWord(entry.action)}${entry.tag ? ` ${entry.tag}` : ''}`;

export function describeEnvironmentChanges(previous: EnvironmentSnapshot, next: EnvironmentSnapshot): string {
  const sentences: string[] = [];
  if (next.active && next.active.status === 'running' && next.active.phase && (previous.active?.id !== next.active.id || previous.active.phase !== next.active.phase)) {
    sentences.push(`${what(next.active)}: ${deploymentPhaseWord(next.active.phase)}.`);
  }
  const last = next.last;
  if (last && FINAL_WORDS[last.status] && (previous.last?.id !== last.id || previous.last.status !== last.status) && last.status !== 'cancelled') {
    sentences.push(`${what(last)} ${FINAL_WORDS[last.status]}.`);
  }
  if (previous.health !== next.health && next.health !== 'unknown') sentences.push(`Health: ${next.health}.`);
  return sentences.slice(0, MAX).join(' ');
}
