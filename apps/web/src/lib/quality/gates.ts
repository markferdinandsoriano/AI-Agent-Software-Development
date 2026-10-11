import { AGENT_ROLE_LABELS, type CheckRun, type Gate, type PullRequestDetail, QUALITY_GATES, severityAtLeast, type Severity, SEVERITIES } from '@aico/shared';
import { checkExplanation, formatStepDuration, groupChecksByHead, shortSha } from '../repositories/format';
import {
  ALWAYS_REQUIRED_GATES,
  blockScope,
  gateFailureVerb,
  gateLabel,
  gateResult,
  type GateResult,
  isStoppingStatus,
  orderGates,
  plural,
  REVIEW_GATES,
  reviewKindWord,
  roundLabel,
  severityWord,
} from './format';

/**
 * The pull request page's quality gate (Phase 5 ux §3.2): one row per gate in the fixed order, the summary sentence,
 * the explanations under the table and the running line. Computed from recorded data only (§0.10).
 */

export type GatePr = Pick<
  PullRequestDetail,
  'status' | 'mergeState' | 'mergeReady' | 'acceptedGate' | 'gates' | 'gatePolicy' | 'remediationRounds' | 'defectCounts' | 'checkRuns' | 'reviews' | 'headSha' | 'reviewedHeadSha' | 'agent'
>;

export interface GateRow {
  gate: Gate;
  label: string;
  /** "Required", "Always required" or "Off by policy". */
  required: string;
  /** Counted in "{k} of {required} required gates" (the policy wanted it, even when it was skipped as not applicable). */
  wanted: boolean;
  result: GateResult;
  /** "First check", "Round {r}", "Round {r}, commit {sha7}"; null when no row. */
  round: string | null;
  duration: string | null;
  checkRun: CheckRun | null;
  review: PullRequestDetail['reviews'][number] | null;
}

const isReviewGate = (gate: string) => REVIEW_GATES.includes(gate);
/** A gate word inside a sentence: lower case, "QA" kept. */
const lowerGate = (label: string) => label.toLowerCase().replace(/\bqa\b/, 'QA');
const SCANNED_ON_REVIEWED_HEAD = new Set(['audit', 'secrets', 'security_review', 'qa_review']);

/** The fix round each check head belongs to: 0 until the first remediation commit, then 1, 2… (rebases keep theirs). */
export function checkRoundsByHead(checkRuns: readonly CheckRun[]): Map<string, number> {
  const rounds = new Map<string, number>();
  let round = 0;
  for (const group of [...groupChecksByHead(checkRuns)].reverse()) {
    if (group.trigger === 'remediation') round += 1;
    rounds.set(group.headSha, round);
  }
  return rounds;
}

/** All eight rows, the fixed order first (U-1 "8 rows"); a gate missing from the response reads as not run. */
export function gateRows(pr: GatePr): GateRow[] {
  const byGate = new Map(pr.gates.map((gate) => [gate.gate, gate]));
  const gates = orderGates([
    ...QUALITY_GATES.map(
      (name): Gate => byGate.get(name) ?? { gate: name, required: true, status: 'pending', round: null, checkRunId: null, reviewId: null, durationMs: null, skipReason: null },
    ),
    ...pr.gates.filter((gate) => !(QUALITY_GATES as readonly string[]).includes(gate.gate)),
  ]);
  const runsById = new Map(pr.checkRuns.map((run) => [run.id, run]));
  const reviewsById = new Map(pr.reviews.map((review) => [review.id, review]));
  const roundsByHead = checkRoundsByHead(pr.checkRuns);
  const rebased = pr.reviewedHeadSha !== null && pr.reviewedHeadSha !== pr.headSha;
  const firstStop = gates.findIndex((gate) => isStoppingStatus(gate.status));
  return gates.map((gate, index) => {
    const checkRun = gate.checkRunId ? (runsById.get(gate.checkRunId) ?? null) : null;
    const review = gate.reviewId ? (reviewsById.get(gate.reviewId) ?? null) : null;
    const stoppedBy = firstStop >= 0 && index > firstStop && !isReviewGate(gate.gate) ? (gates[firstStop]?.gate ?? null) : null;
    const result = gateResult(gate, { prStatus: pr.status, stoppedBy });
    const recorded = result.family === 'result' || (result.family === 'skipped' && (checkRun !== null || review !== null));
    let round: string | null = null;
    if (recorded) {
      const r = review ? review.round : checkRun ? (roundsByHead.get(checkRun.headSha) ?? 0) : (gate.round ?? 0);
      const base = review || isReviewGate(gate.gate) ? roundLabel(r) : r === 0 ? 'First check' : `Round ${r}`;
      round = rebased && SCANNED_ON_REVIEWED_HEAD.has(gate.gate) && pr.reviewedHeadSha ? `${base}, commit ${shortSha(pr.reviewedHeadSha)}` : base;
    }
    const required =
      gate.skipReason === 'policy_off' ? 'Off by policy' : ALWAYS_REQUIRED_GATES.includes(gate.gate) ? 'Always required' : 'Required';
    return {
      gate,
      label: gateLabel(gate.gate),
      required,
      wanted: gate.required || gate.skipReason === 'template_v1' || gate.skipReason === 'script_missing' || gate.skipReason === 'docs_only',
      result,
      round,
      duration: gate.durationMs !== null ? formatStepDuration(gate.durationMs) : null,
      checkRun,
      review,
    };
  });
}

/** The status phrase in bold and the rest of the summary sentence (§3.2, first match wins). */
export function gateSummary(pr: GatePr, rows: readonly GateRow[]): { lead: string; rest: string } {
  if (pr.mergeReady && pr.acceptedGate) {
    const n = pr.acceptedGate.defectCount;
    return { lead: 'Ready to merge', rest: ` — accepted by an owner or admin with ${plural(n, 'blocking defect', 'blocking defects')}.` };
  }
  if (pr.mergeReady) return { lead: 'Ready to merge', rest: ' — every required gate passed and no blocking defect is open.' };
  if (pr.mergeState === 'awaiting_decision') {
    const n = pr.defectCounts.blockingOpen;
    return { lead: 'Blocked', rest: ` — ${plural(n, 'blocking defect needs', 'blocking defects need')} an owner or admin decision.` };
  }
  if (pr.status === 'closed') return { lead: 'Not merged', rest: '' };
  if (pr.status === 'merged') return { lead: 'Merged', rest: '.' };
  const stopped = rows.find((row) => row.wanted && isStoppingStatus(row.gate.status));
  if (stopped) {
    const tail = stopped.gate.status === 'error' ? 'The task is retried.' : 'The agent gets one chance to fix a failed check.';
    return { lead: 'Blocked', rest: ` — ${stopped.label} ${gateFailureVerb(stopped.gate.status)}. ${tail}` };
  }
  if (pr.mergeState === 'remediating') {
    const max = pr.gatePolicy?.maxRemediationRounds;
    return { lead: 'Fixing', rest: ` — round ${Math.max(pr.remediationRounds, 1)}${max ? ` of ${max}` : ''}.` };
  }
  const wanted = rows.filter((row) => row.wanted);
  const done = wanted.filter((row) => row.gate.status === 'passed' || row.gate.status === 'skipped').length;
  return { lead: 'In progress', rest: ` — ${done} of ${wanted.length} required gates passed.` };
}

/** "Fix rounds used: {r} of {max}." / "Fix rounds: off (set to 0 in the quality policy)."; null without a snapshot. */
export function fixRoundsLine(pr: Pick<GatePr, 'gatePolicy' | 'remediationRounds'>): string | null {
  if (!pr.gatePolicy) return null;
  if (pr.gatePolicy.maxRemediationRounds === 0) return 'Fix rounds: off (set to 0 in the quality policy).';
  return `Fix rounds used: ${pr.remediationRounds} of ${pr.gatePolicy.maxRemediationRounds}.`;
}

/** Findings at or above the snapshot's block severity in a review's counts. */
export function blockingCount(counts: Record<Severity, number>, blockSeverity: Severity | undefined): number {
  if (!blockSeverity) return 0;
  return SEVERITIES.filter((severity) => severityAtLeast(severity, blockSeverity)).reduce((sum, severity) => sum + counts[severity], 0);
}

export interface GateExplanation {
  key: string;
  label: string;
  text: string;
  /** "See {Security|QA} review, round {r}." links to the review. */
  reviewLink?: { id: string; text: string };
}

const SKIP_TEXT: Record<string, string> = {
  policy_off: 'Turned off in the quality policy when this run started.',
  template_v1: 'This repository was created from project template version 1, which has no linter. Projects created now use version 2.',
  docs_only: 'Only documentation changed, so no review was needed.',
  no_change: 'The agent made no change, so nothing was checked.',
  // ADR 0019: a linked repository whose package.json has no lint script.
  script_missing: 'This repository has no lint script in its package.json, so lint was skipped.',
};

/**
 * One explanation per non-passed row, in gate order (§1.3 column 4), plus the grouped "didn’t run" lines. `defects`
 * are this pull request's (for the secret-scan and audit counts).
 */
export function gateExplanations(pr: GatePr, rows: readonly GateRow[], defects: readonly { source: string; severity: string; blocking: boolean }[] = []): GateExplanation[] {
  const block = pr.gatePolicy?.blockSeverity;
  const blockWord = block ? blockScope(block) : 'the blocking severity';
  const out: GateExplanation[] = [];
  for (const row of rows) {
    const { gate } = row;
    const details = row.checkRun?.summary ? ` Details: ${row.checkRun.summary}` : '';
    if (gate.status === 'skipped') {
      out.push({ key: gate.gate, label: row.label, text: SKIP_TEXT[gate.skipReason ?? ''] ?? 'Skipped.' });
      continue;
    }
    if (gate.status === 'passed') {
      if (gate.gate === 'secrets') {
        const hits = defects.filter((defect) => defect.source === 'secrets');
        if (hits.length > 0) {
          const words = [...new Set(hits.map((hit) => severityWord(hit.severity)))].join(' or ');
          out.push({
            key: gate.gate,
            label: row.label,
            text: `Passed with ${hits.length} ${words}-severity ${hits.length === 1 ? 'finding' : 'findings'}, tracked as defects. Nothing at or above ${blockWord} was found.`,
          });
        }
      }
      continue;
    }
    if (gate.status === 'changes_requested' && row.review) {
      const n = blockingCount(row.review.counts, block);
      const kind = reviewKindWord(row.review.kind);
      out.push({
        key: gate.gate,
        label: row.label,
        text: `${plural(n, 'blocking finding', 'blocking findings')}.`,
        reviewLink: { id: row.review.id, text: `See ${kind} review, ${roundLabel(row.review.round).toLowerCase()}.` },
      });
      continue;
    }
    if (gate.gate === 'audit' && gate.status === 'failed') {
      const n = defects.filter((defect) => defect.source === 'audit' && defect.blocking).length;
      const count = n > 0 ? plural(n, 'advisory', 'advisories') : 'Advisories';
      const these = n === 1 ? 'this needs' : 'these need';
      out.push({
        key: gate.gate,
        label: row.label,
        text: `${count} at or above ${blockWord} in the template’s dependencies. Agents can’t change dependencies, so ${these} an owner or admin decision.${details}`,
      });
      continue;
    }
    if (gate.gate === 'audit' && gate.status === 'error') {
      out.push({
        key: gate.gate,
        label: row.label,
        text: 'The dependency audit couldn’t reach the package registry and no saved result from the last 7 days exists, so the gate fails closed. The task is retried.',
      });
      continue;
    }
    if (isStoppingStatus(gate.status)) {
      const text = row.checkRun ? (checkExplanation(row.checkRun) ?? '') : gate.status === 'error' ? 'The review couldn’t complete.' : '';
      out.push({ key: gate.gate, label: row.label, text: `${text}${details}`.trim() });
    }
  }
  // Grouped not-run lines (§1.3): after a stop, or before the pull request merged or closed.
  const stoppedRow = rows.find((row) => isStoppingStatus(row.gate.status));
  const notRun = rows.filter((row) => row.result.label === 'Didn’t run');
  if (notRun.length > 0) {
    const words = notRun.map((row) => lowerGate(row.label));
    const list = words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
    const subject = list.charAt(0).toUpperCase() + list.slice(1);
    const text =
      pr.status === 'open' && stoppedRow
        ? `${subject} didn’t run because ${lowerGate(stoppedRow.label)} ${gateFailureVerb(stoppedRow.gate.status)}.`
        : `${subject} didn’t run before this pull request ${pr.status === 'merged' ? 'merged' : 'closed'}.`;
    out.push({ key: 'not-run', label: '', text });
  }
  return out;
}

/** The muted running line (§3.2): what runs now, from the first required gate without a row; never a spinner. */
export function gateRunningLine(pr: GatePr, rows: readonly GateRow[], running: boolean): string | null {
  if (!running || pr.status !== 'open') return null;
  if (pr.mergeState === 'remediating') {
    const n = pr.defectCounts.blockingOpen;
    return `The ${AGENT_ROLE_LABELS[pr.agent.role]} agent is fixing ${plural(n, 'defect', 'defects')}.`;
  }
  if (rows.some((row) => isStoppingStatus(row.gate.status))) return null;
  if (rows.every((row) => row.result.family !== 'result' || row.gate.status === 'skipped') && pr.checkRuns.length === 0) return 'Checks are starting.';
  const next = rows.find((row) => row.wanted && row.result.label === 'Not run yet');
  if (!next) return null;
  switch (next.gate.gate) {
    case 'audit':
      return 'The dependency audit is running.';
    case 'secrets':
      return 'Recording the secret scan.';
    case 'security_review':
    case 'qa_review': {
      const pending = rows.filter((row) => isReviewGate(row.gate.gate) && row.wanted && row.result.label === 'Not run yet').map((row) => row.gate.gate);
      if (pending.length === 2) return 'The Security and QA reviews are running.';
      return pending[0] === 'security_review' ? 'The Security review is running.' : 'The QA review is running.';
    }
    default:
      return `${next.label} is running.`;
  }
}
