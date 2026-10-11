import { branchOr, shortSha, stepLabel } from './format';

/**
 * Live announcements for the Phase 4 pages (ux spec §3.4, §4.5, §5.8): what changed between two renders, once, in a
 * fixed order and capped. Check results and merge steps are only ever spoken on the pull request page.
 */

const MAX_SENTENCES = 3;

function capped(changes: string[], max: number, more: (n: number) => string): string[] {
  const rest = changes.length - max;
  return rest > 0 ? [...changes.slice(0, max), more(rest)] : changes;
}

// Repositories list -------------------------------------------------------------------------------------------

export interface RepositoryListSnapshot {
  /** Only the newest page announces: rows never move on an older (cursor) page. */
  newest: boolean;
  items: { id: string; project: string; status: string }[];
}

export function describeRepositoryListChanges(previous: RepositoryListSnapshot, next: RepositoryListSnapshot): string {
  if (!next.newest) return '';
  const before = new Map(previous.items.map((item) => [item.id, item.status]));
  const changes: string[] = [];
  for (const item of next.items) {
    const old = before.get(item.id);
    if (old === undefined) changes.push(`New repository for “${item.project}”.`);
    else if (old !== item.status && item.status === 'ready') changes.push(`Repository for “${item.project}” is ready.`);
    else if (old !== item.status && item.status === 'failed') changes.push(`Repository for “${item.project}” couldn’t be set up.`);
  }
  return capped(changes, MAX_SENTENCES, (n) => `${n} more ${n === 1 ? 'repository' : 'repositories'} changed.`).join(' ');
}

// Repository detail -------------------------------------------------------------------------------------------

export interface RepositorySnapshot {
  status: string;
  pullRequests: { id: string; number: number; title: string; status: string }[];
}

export function describeRepositoryChanges(previous: RepositorySnapshot, next: RepositorySnapshot): string {
  const before = new Map(previous.pullRequests.map((pr) => [pr.id, pr.status]));
  const opened: string[] = [];
  const changed: string[] = [];
  for (const pr of next.pullRequests) {
    const old = before.get(pr.id);
    if (old === undefined) {
      opened.push(`Pull request #${pr.number} opened: “${pr.title}”.`);
      continue;
    }
    if (old === pr.status) continue;
    if (pr.status === 'merged') changed.push(`Pull request #${pr.number} merged.`);
    else if (pr.status === 'closed') changed.push(`Pull request #${pr.number} closed.`);
  }
  const sentences = [
    ...opened.slice(0, MAX_SENTENCES),
    ...capped(changed, MAX_SENTENCES, (n) => `${n} more ${n === 1 ? 'pull request' : 'pull requests'} changed.`),
  ];
  if (previous.status !== next.status) {
    if (next.status === 'ready') sentences.push('The repository is ready.');
    else if (next.status === 'failed') sentences.push('The repository couldn’t be set up.');
  }
  return sentences.join(' ');
}

// Pull request ------------------------------------------------------------------------------------------------

export interface PullRequestSnapshot {
  mergeState: string;
  checks: { id: string; step: string; status: string; headSha: string }[];
  /** The number of the task's newest pull request when it is newer than this one; null otherwise. */
  newestAttempt: number | null;
  // Phase 5 (ux §3.6); absent on pre-Phase-5 snapshots.
  reviews?: { id: string; kind: string; round: number; verdict: string; blocking: number }[];
  blockingOpen?: number;
  remediationRounds?: number;
  maxRounds?: number | null;
  acceptedBy?: string | null;
  rejectedBy?: string | null;
  /** ADR 0018: the branch the pull request targets; "the target branch" when absent. */
  baseBranch?: string | null;
}

const kindWord = (kind: string) => (kind === 'security' ? 'security' : kind === 'qa' ? 'QA' : kind);
const roundWord = (round: number) => (round === 0 ? 'first review' : `round ${round}`);

function decisionSentence(previous: PullRequestSnapshot, next: PullRequestSnapshot): string | null {
  if (next.mergeState === 'awaiting_decision' && previous.mergeState !== 'awaiting_decision') {
    const n = next.blockingOpen ?? 0;
    return `Waiting for an owner or admin decision: ${n} blocking ${n === 1 ? 'defect' : 'defects'}.`;
  }
  if (next.acceptedBy && !previous.acceptedBy) return `Quality gate accepted by ${next.acceptedBy}.`;
  if (next.mergeState === 'closed_gate_rejected' && previous.mergeState !== 'closed_gate_rejected') {
    return `Quality gate rejected by ${next.rejectedBy ?? 'an owner or admin'}. Pull request closed.`;
  }
  return null;
}

/** One sentence per round of new reviews (§3.6 item 2). */
function reviewSentences(previous: PullRequestSnapshot, next: PullRequestSnapshot): string[] {
  const seen = new Set((previous.reviews ?? []).map((review) => review.id));
  const fresh = (next.reviews ?? []).filter((review) => !seen.has(review.id) && review.verdict !== 'skipped');
  const rounds = [...new Set(fresh.map((review) => review.round))].sort((a, b) => a - b);
  return rounds.map((round) => {
    const inRound = fresh.filter((review) => review.round === round).sort((a, b) => (a.kind === 'security' ? -1 : b.kind === 'security' ? 1 : 0));
    if (inRound.length === 1 && inRound[0]) {
      const review = inRound[0];
      const word = kindWord(review.kind);
      const outcome = review.verdict === 'passed' ? 'passed' : review.verdict === 'error' ? 'output invalid' : `changes requested, ${review.blocking} blocking`;
      const label = word === 'security' ? 'Security' : word;
      return `${label} review, ${roundWord(round)}: ${outcome}.`;
    }
    const parts = inRound.map((review) => {
      const outcome = review.verdict === 'passed' ? 'passed' : review.verdict === 'error' ? 'output invalid' : `requested changes (${review.blocking} blocking)`;
      return `${kindWord(review.kind)} ${outcome}`;
    });
    return `Reviews, ${roundWord(round)}: ${parts.join(', ')}.`;
  });
}

const CHECK_WORDS: Record<string, string> = { passed: 'passed', failed: 'failed', timed_out: 'timed out', error: 'couldn’t run' };

const MERGE_SENTENCES: Record<string, string | ((base: string) => string)> = {
  waiting_for_dependencies: 'Waiting for dependencies.',
  waiting_for_merge: 'Waiting for another merge.',
  rebasing: (base) => `Updating with ${base}.`,
  rerunning_checks: 'Re-running checks.',
  merged: 'Pull request merged.',
  closed_conflict: (base) => `Pull request closed: conflicted with ${base}.`,
  closed_cancelled: 'Pull request closed: project cancelled.',
  closed_failed: 'Pull request closed: run failed.',
  closed: 'Pull request closed.',
};

/**
 * At most two sentences, in order (Phase 5 ux §3.6): the decision, finished reviews, a fix round, the new check rows (one
 * per commit), the merge-state change, then a newer attempt. Defect status changes are never spoken one by one.
 */
export function describePullRequestChanges(previous: PullRequestSnapshot, next: PullRequestSnapshot): string {
  const first: string[] = [];
  const decision = decisionSentence(previous, next);
  if (decision) first.push(decision);
  first.push(...reviewSentences(previous, next));
  if ((next.remediationRounds ?? 0) > (previous.remediationRounds ?? 0)) {
    const max = next.maxRounds;
    first.push(`Fix round ${next.remediationRounds} ${max ? `of ${max} ` : ''}started.`);
  }
  const seen = new Set(previous.checks.map((check) => check.id));
  const byHead = new Map<string, string[]>();
  for (const check of next.checks) {
    if (seen.has(check.id)) continue;
    const word = Object.hasOwn(CHECK_WORDS, check.status) ? CHECK_WORDS[check.status] : check.status;
    byHead.set(check.headSha, [...(byHead.get(check.headSha) ?? []), `${stepLabel(check.step).toLowerCase()} ${word}`]);
  }
  const sentences = [...first, ...[...byHead].map(([head, parts]) => `Checks on commit ${shortSha(head)}: ${parts.join(', ')}.`)];
  const decided = decision !== null && (next.mergeState === 'closed_gate_rejected' || next.mergeState === 'awaiting_decision');
  if (!decided && previous.mergeState !== next.mergeState && Object.hasOwn(MERGE_SENTENCES, next.mergeState)) {
    const sentence = MERGE_SENTENCES[next.mergeState] as string | ((base: string) => string);
    sentences.push(typeof sentence === 'function' ? sentence(branchOr(next.baseBranch)) : sentence);
  }
  if (next.newestAttempt !== null && next.newestAttempt !== previous.newestAttempt) {
    sentences.push(`The task opened a new pull request, #${next.newestAttempt}.`);
  }
  return sentences.slice(0, 2).join(' ');
}
